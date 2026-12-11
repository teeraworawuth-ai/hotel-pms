"use client";

import React, { useState, useEffect } from 'react';
import { inferShiftLocation } from '@/lib/cashHandover';
import { UserPermissions, resolveEffectivePermissions, canAccessPath } from '@/lib/permissions';
import {
  changeOwnPinRpc,
  formatPinRetryMessage,
  generateRandomSafePin,
  loginWithPinRpc,
  stripSensitiveStaffFields,
  validateNewPinPattern,
} from '@/lib/staffAuth';
import { logActivity } from '@/lib/activityLog';

export interface AuthUser {
  id: string;
  name: string;
  role: string;
  read_only?: boolean;
  locations?: string[];
  primary_location?: string | null;
  can_clean?: boolean;
  permissions?: UserPermissions;
}

type ScreenMode = 'login' | 'self_change' | 'force_change' | 'change_done';

export default function AuthGuard({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  // สถานะหน้าล็อกอิน / เปลี่ยน PIN
  const [screenMode, setScreenMode] = useState<ScreenMode>('login');
  const [pinInput, setPinInput] = useState('');
  const [oldPinInput, setOldPinInput] = useState('');
  const [newPinInput, setNewPinInput] = useState('');
  const [confirmPinInput, setConfirmPinInput] = useState('');
  const [pendingStaff, setPendingStaff] = useState<AuthUser | null>(null);
  const [suggestedPin, setSuggestedPin] = useState('');
  const [rejectStreak, setRejectStreak] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    // ป้องกันปัญหา ChunkLoadError เมื่อเปิดหน้าเว็บค้างไว้ระหว่างที่มีการอัปเดตเวอร์ชันใหม่บน Vercel
    const handleChunkError = (event: ErrorEvent | PromiseRejectionEvent) => {
      const msg =
        (event as ErrorEvent)?.message ||
        String((event as PromiseRejectionEvent)?.reason?.message || (event as PromiseRejectionEvent)?.reason || '');
      if (
        msg.includes('ChunkLoadError') ||
        msg.includes('Loading chunk') ||
        msg.includes('Failed to fetch dynamically imported module')
      ) {
        const lastReload = sessionStorage.getItem('chunk_reload_ts');
        const now = Date.now();
        if (!lastReload || now - Number(lastReload) > 15000) {
          sessionStorage.setItem('chunk_reload_ts', String(now));
          window.location.reload();
        }
      }
    };
    window.addEventListener('error', handleChunkError);
    window.addEventListener('unhandledrejection', handleChunkError);

    try {
      const saved = localStorage.getItem('auth_user');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object' && parsed.role) {
          // ลบ field pin / pin_hash เก่าออกจาก localStorage อัตโนมัติ (โดยไม่เด้งผู้ใช้ที่ล็อกอินอยู่)
          const hadSensitive = 'pin' in parsed || 'pin_hash' in parsed;
          const cleaned = stripSensitiveStaffFields(parsed);
          const normalizedRole = String(cleaned.role).toLowerCase();
          const normalizedUser: AuthUser = { ...(cleaned as AuthUser), role: normalizedRole };
          if (hadSensitive) {
            try {
              localStorage.setItem('auth_user', JSON.stringify(normalizedUser));
            } catch {}
          }
          setUser(normalizedUser);
          // ผู้ใช้งานระดับ staff / housekeeper เข้าหน้า /checkin ได้ และหากเป็นแม่บ้านหรือพนักงานที่เปิดสิทธิ์ can_clean ให้เข้า /housekeeping ได้ด้วย
          const canOpenHousekeeping =
            normalizedRole === 'housekeeper' || (normalizedRole === 'staff' && Boolean(normalizedUser.can_clean));
          if (
            (normalizedRole === 'staff' || normalizedRole === 'housekeeper') &&
            !window.location.pathname.startsWith('/checkin') &&
            !(canOpenHousekeeping && window.location.pathname.startsWith('/housekeeping'))
          ) {
            setLoading(false);
            window.location.replace('/checkin');
            return;
          }

          // สิทธิ์ผู้บริหาร (Executive) จำกัดเข้าได้เฉพาะ 3 หน้าหลัก: Dashboard (/), Audit (/audit), Check-in (/checkin)
          if (
            normalizedRole === 'executive' &&
            window.location.pathname !== '/' &&
            !window.location.pathname.startsWith('/audit') &&
            !window.location.pathname.startsWith('/checkin')
          ) {
            setLoading(false);
            window.location.replace('/');
            return;
          }

          // ตรวจสิทธิ์เข้าถึงหน้าตาม Permissions ที่กำหนด (เช่น supervisor ที่ปรับสิทธิ์เอง)
          const effPerms = resolveEffectivePermissions(normalizedRole, normalizedUser.permissions);
          if (
            normalizedRole !== 'admin' &&
            normalizedRole !== 'staff' &&
            normalizedRole !== 'housekeeper' &&
            !canAccessPath(window.location.pathname, normalizedRole, effPerms)
          ) {
            setLoading(false);
            const fallbackPath = effPerms.pageDashboard
              ? '/'
              : (effPerms.auditDaily || effPerms.auditConsolidation || effPerms.auditOtherReports)
              ? '/audit'
              : '/checkin';
            if (window.location.pathname !== fallbackPath) {
              window.location.replace(fallbackPath);
              return;
            }
          }
        } else {
          localStorage.removeItem('auth_user');
        }
      }
    } catch {
      localStorage.removeItem('auth_user');
    } finally {
      setLoading(false);
    }

    return () => {
      window.removeEventListener('error', handleChunkError);
      window.removeEventListener('unhandledrejection', handleChunkError);
    };
  }, []);

  const completeSessionLogin = (staffUser: AuthUser) => {
    const safeUser: AuthUser = {
      id: staffUser.id,
      name: staffUser.name,
      role: String(staffUser.role || 'staff').toLowerCase(),
      read_only: Boolean(staffUser.read_only),
      locations: staffUser.locations || [],
      primary_location: staffUser.primary_location ?? null,
      can_clean: Boolean(staffUser.can_clean),
      permissions: staffUser.permissions,
    };
    localStorage.setItem('auth_user', JSON.stringify(safeUser));
    setPinInput('');
    setOldPinInput('');
    setNewPinInput('');
    setConfirmPinInput('');
    setPendingStaff(null);
    setScreenMode('login');
    setUser(safeUser);

    if (safeUser.role === 'staff' || safeUser.role === 'housekeeper') {
      window.location.replace('/checkin');
    } else if (
      safeUser.role === 'executive' &&
      window.location.pathname !== '/' &&
      !window.location.pathname.startsWith('/audit') &&
      !window.location.pathname.startsWith('/checkin')
    ) {
      window.location.replace('/');
    }
  };

  const resetToLogin = () => {
    setScreenMode('login');
    setPinInput('');
    setOldPinInput('');
    setNewPinInput('');
    setConfirmPinInput('');
    setPendingStaff(null);
    setSuggestedPin('');
    setRejectStreak(0);
    setErrorMsg('');
  };

  const handleLogin = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (pinInput.length !== 4 || submitting) return;
    setSubmitting(true);
    setErrorMsg('');

    try {
      const result = await loginWithPinRpc(pinInput, (name, locations) =>
        inferShiftLocation(name, null, locations ?? undefined)
      );

      if (!result.ok || !result.staff) {
        if (result.error === 'RATE_LIMITED') {
          setErrorMsg(formatPinRetryMessage(result.retry_after));
        } else if (result.error === 'RPC_ERROR') {
          setErrorMsg('ไม่สามารถเชื่อมต่อระบบยืนยันตัวตนได้ กรุณาลองใหม่อีกครั้ง');
        } else {
          setErrorMsg('รหัส PIN ไม่ถูกต้อง');
        }
        setPinInput('');
        setSubmitting(false);
        return;
      }

      // หากแอดมินสั่งให้เปลี่ยน PIN ใหม่รอบถัดไป → ให้ตั้งรหัสใหม่ 4 หลักก่อนเข้าใช้งานทันที
      if (result.must_change_pin) {
        setOldPinInput(pinInput);
        setPinInput('');
        setNewPinInput('');
        setConfirmPinInput('');
        setPendingStaff(result.staff);
        setScreenMode('force_change');
        setSubmitting(false);
        return;
      }

      setSubmitting(false);
      completeSessionLogin(result.staff);
    } catch {
      setErrorMsg('เกิดข้อผิดพลาดในการเชื่อมต่อ กรุณาลองใหม่อีกครั้ง');
      setSubmitting(false);
    }
  };

  const handleSubmitChangePin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setErrorMsg('');

    if (oldPinInput.length !== 4) {
      setErrorMsg('กรุณากรอกรหัส PIN เดิม 4 หลัก');
      return;
    }
    if (newPinInput.length !== 4) {
      setErrorMsg('กรุณากรอกรหัส PIN ใหม่ 4 หลัก');
      return;
    }
    if (newPinInput === oldPinInput) {
      setErrorMsg('รหัส PIN ใหม่ต้องไม่ซ้ำกับรหัสเดิม');
      return;
    }
    const patternErr = validateNewPinPattern(newPinInput);
    if (patternErr) {
      setErrorMsg(patternErr);
      setSuggestedPin('');
      return;
    }
    if (newPinInput !== confirmPinInput) {
      setErrorMsg('ยืนยันรหัส PIN ใหม่ไม่ตรงกัน กรุณากรอกอีกครั้ง');
      setConfirmPinInput('');
      return;
    }

    setSubmitting(true);
    try {
      const isForced = screenMode === 'force_change';
      const result = await changeOwnPinRpc(oldPinInput, newPinInput, (name, locations) =>
        inferShiftLocation(name, null, locations ?? undefined)
      );
      if (!result.ok || !result.staff) {
        setErrorMsg(result.message || 'เปลี่ยนรหัส PIN ไม่สำเร็จ');
        setSuggestedPin('');
        if (result.error === 'INVALID_OLD_PIN') {
          setOldPinInput('');
        } else if (
          result.error === 'DUPLICATE_PIN' ||
          result.error === 'PIN_NOT_ALLOWED' ||
          result.error === 'SAME_PIN' ||
          result.error === 'WEAK_PIN'
        ) {
          setNewPinInput('');
          setConfirmPinInput('');
          if (result.error === 'DUPLICATE_PIN' || result.error === 'PIN_NOT_ALLOWED') {
            const nextStreak = rejectStreak + 1;
            setRejectStreak(nextStreak);
            if (nextStreak >= 3) {
              const actorLabel = result.staff_name || pendingStaff?.name || 'ไม่ระบุชื่อ';
              logActivity({
                category: 'settings',
                action: 'ACTION',
                target: 'แจ้งเตือนการเปลี่ยน PIN',
                staffName: actorLabel,
                details: `${actorLabel} พยายามตั้งรหัส PIN ใหม่ที่ไม่ผ่านเงื่อนไขติดต่อกัน ${nextStreak} ครั้ง`,
              }).catch(() => {});
            }
          }
        } else if (result.error === 'RATE_LIMITED') {
          const actorLabel = result.staff_name || pendingStaff?.name || 'ไม่ระบุชื่อ';
          logActivity({
            category: 'settings',
            action: 'ACTION',
            target: 'ล็อกชั่วคราว: เปลี่ยน PIN',
            staffName: actorLabel,
            details: `${actorLabel} ถูกล็อกการเปลี่ยนรหัส PIN ชั่วคราวเนื่องจากทำรายการไม่ผ่านหลายครั้งติดกัน`,
          }).catch(() => {});
        }
        setSubmitting(false);
        return;
      }

      // บันทึกประวัติการเปลี่ยนรหัส (ห้ามบันทึกรหัส PIN ลง log เด็ดขาด)
      setSuggestedPin('');
      setRejectStreak(0);
      logActivity({
        category: 'settings',
        action: 'UPDATE',
        target: 'เปลี่ยนรหัส PIN',
        staffName: result.staff.name,
        details: isForced
          ? `${result.staff.name} ตั้งรหัส PIN ใหม่ 4 หลักตามรอบบังคับเปลี่ยนเรียบร้อยแล้ว`
          : `${result.staff.name} เปลี่ยนรหัส PIN 4 หลักด้วยตนเองที่หน้าเข้าสู่ระบบ`,
      }).catch(() => {});

      setOldPinInput('');
      setNewPinInput('');
      setConfirmPinInput('');
      setSubmitting(false);

      if (isForced) {
        completeSessionLogin(result.staff);
      } else {
        setPendingStaff(result.staff);
        setScreenMode('change_done');
      }
    } catch {
      setErrorMsg('เกิดข้อผิดพลาดในการเชื่อมต่อ กรุณาลองใหม่อีกครั้ง');
      setSubmitting(false);
    }
  };

  if (loading) {
    return <div className="min-h-screen flex items-center justify-center bg-slate-50">กำลังตรวจสอบสิทธิ์...</div>;
  }

  if (!user) {
    if (screenMode === 'change_done' && pendingStaff) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-slate-50 p-4">
          <div className="bg-white p-8 rounded-3xl shadow-xl border border-slate-100 w-full max-w-sm text-center space-y-5">
            <div className="w-20 h-20 bg-emerald-50 rounded-full flex items-center justify-center mx-auto border border-emerald-200 text-4xl">
              ✅
            </div>
            <div>
              <h1 className="text-xl font-black text-slate-800">เปลี่ยนรหัส PIN สำเร็จ!</h1>
              <p className="text-sm text-slate-500 mt-1">
                บัญชี <b className="text-slate-800">{pendingStaff.name}</b> พร้อมใช้งานรหัส PIN ใหม่ 4 หลักแล้ว
              </p>
            </div>
            <div className="space-y-2.5 pt-1">
              <button
                type="button"
                onClick={() => completeSessionLogin(pendingStaff)}
                className="w-full py-3.5 bg-emerald-600 text-white font-bold rounded-2xl hover:bg-emerald-700 transition-all shadow-md active:scale-[0.98] cursor-pointer"
              >
                เข้าสู่ระบบทันที ▶
              </button>
              <button
                type="button"
                onClick={resetToLogin}
                className="w-full py-3 bg-slate-100 text-slate-700 font-bold rounded-2xl hover:bg-slate-200 transition-all text-sm cursor-pointer"
              >
                กลับหน้าเข้าสู่ระบบ
              </button>
            </div>
          </div>
        </div>
      );
    }

    if (screenMode === 'self_change' || screenMode === 'force_change') {
      const isForced = screenMode === 'force_change';
      return (
        <div className="min-h-screen flex items-center justify-center bg-slate-50 p-4">
          <form
            onSubmit={handleSubmitChangePin}
            className="bg-white p-7 sm:p-8 rounded-3xl shadow-xl border border-slate-100 w-full max-w-sm text-center"
          >
            <div
              className={`w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4 border text-3xl ${
                isForced ? 'bg-amber-50 border-amber-200' : 'bg-indigo-50 border-indigo-200'
              }`}
            >
              🔑
            </div>
            <h1 className="text-xl font-black text-slate-800">
              {isForced ? 'ตั้งรหัส PIN ใหม่ 4 หลัก' : 'เปลี่ยนรหัส PIN ของตัวเอง'}
            </h1>
            <p className="text-slate-500 text-xs sm:text-sm mt-1 mb-5">
              {isForced && pendingStaff ? (
                <>
                  สวัสดีคุณ <b className="text-slate-800">{pendingStaff.name}</b> เพื่อความปลอดภัย กรุณาตั้งรหัสใหม่ 4 หลักก่อนเข้าใช้งาน
                </>
              ) : (
                'กรอกรหัส PIN เดิมเพื่อยืนยัน จากนั้นตั้งรหัสใหม่ 4 หลักที่ไม่เดาง่าย'
              )}
            </p>

            <div className="space-y-3.5 text-left mb-5">
              {!isForced && (
                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">1. รหัส PIN เดิม (4 หลัก)</label>
                  <input
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={4}
                    value={oldPinInput}
                    onChange={e => setOldPinInput(e.target.value.replace(/\D/g, ''))}
                    className="w-full text-center tracking-[0.8em] text-2xl py-3 px-2 rounded-2xl border-2 border-slate-200 focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/15 outline-none font-mono transition-all"
                    placeholder="••••"
                    autoFocus
                  />
                </div>
              )}

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-bold text-slate-600">
                    {isForced ? '1. รหัส PIN ใหม่ (4 หลัก)' : '2. รหัส PIN ใหม่ (4 หลัก)'}
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      let picked = generateRandomSafePin();
                      for (let i = 0; i < 10 && picked === oldPinInput; i++) {
                        picked = generateRandomSafePin();
                      }
                      setNewPinInput(picked);
                      setConfirmPinInput(picked);
                      setSuggestedPin(picked);
                      setErrorMsg('');
                    }}
                    className="text-[11px] font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 px-2 py-0.5 rounded-lg transition-colors cursor-pointer"
                  >
                    🎲 สุ่มรหัส 4 หลัก
                  </button>
                </div>
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="new-password"
                  maxLength={4}
                  value={newPinInput}
                  onChange={e => {
                    setNewPinInput(e.target.value.replace(/\D/g, ''));
                    setSuggestedPin('');
                  }}
                  className="w-full text-center tracking-[0.8em] text-2xl py-3 px-2 rounded-2xl border-2 border-slate-200 focus:border-blue-500 focus:ring-4 focus:ring-blue-500/15 outline-none font-mono transition-all"
                  placeholder="••••"
                  autoFocus={isForced}
                />
                {suggestedPin && (
                  <div className="mt-1.5 px-3 py-1.5 rounded-xl bg-amber-50 border border-amber-300 text-center text-xs text-amber-950 font-bold">
                    รหัสที่สุ่มให้:{' '}
                    <span className="font-mono text-base tracking-[0.25em] font-black">{suggestedPin}</span>
                    <span className="block text-[10px] font-medium text-amber-800">
                      กรุณาจดจำไว้ก่อนกดปุ่มยืนยันด้านล่าง
                    </span>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">
                  {isForced ? '2. ยืนยันรหัส PIN ใหม่ (อีกครั้ง)' : '3. ยืนยันรหัส PIN ใหม่ (อีกครั้ง)'}
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="new-password"
                  maxLength={4}
                  value={confirmPinInput}
                  onChange={e => {
                    setConfirmPinInput(e.target.value.replace(/\D/g, ''));
                    setSuggestedPin('');
                  }}
                  className="w-full text-center tracking-[0.8em] text-2xl py-3 px-2 rounded-2xl border-2 border-slate-200 focus:border-blue-500 focus:ring-4 focus:ring-blue-500/15 outline-none font-mono transition-all"
                  placeholder="••••"
                />
              </div>
              <p className="text-[11px] text-slate-400 text-center">
                ห้ามมีตัวเลขเหมือนกันตั้งแต่ 3 หลักขึ้นไป (เช่น 1112, 1211) และห้ามเลขเรียง 4 หลัก (เช่น 1234, 9876)
              </p>
            </div>

            {errorMsg && (
              <p className="text-red-600 bg-red-50 border border-red-200 rounded-xl px-3 py-2 text-xs sm:text-sm mb-4 font-bold">
                {errorMsg}
              </p>
            )}

            <button
              type="submit"
              disabled={
                submitting ||
                oldPinInput.length !== 4 ||
                newPinInput.length !== 4 ||
                confirmPinInput.length !== 4
              }
              className="w-full py-3.5 bg-blue-600 text-white font-bold rounded-2xl hover:bg-blue-700 disabled:opacity-50 transition-all shadow-md active:scale-[0.98] cursor-pointer"
            >
              {submitting
                ? 'กำลังบันทึก...'
                : isForced
                ? '✅ บันทึก PIN ใหม่และเข้าสู่ระบบ'
                : '✅ ยืนยันเปลี่ยนรหัส PIN'}
            </button>

            <button
              type="button"
              disabled={submitting}
              onClick={resetToLogin}
              className="w-full mt-2.5 py-2.5 text-slate-500 hover:text-slate-800 font-bold text-xs sm:text-sm transition-colors cursor-pointer"
            >
              ← กลับหน้าเข้าสู่ระบบ
            </button>
          </form>
        </div>
      );
    }

    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-4">
        <form onSubmit={handleLogin} className="bg-white p-8 rounded-3xl shadow-xl border border-slate-100 w-full max-w-sm text-center">
          <div className="w-20 h-20 bg-blue-50 rounded-full flex items-center justify-center mx-auto mb-6 border border-blue-100">
            <svg className="w-10 h-10 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8V7z"></path></svg>
          </div>
          <h1 className="text-2xl font-black text-slate-800 mb-2">เข้าสู่ระบบ</h1>
          <p className="text-slate-500 mb-8 text-sm">Hotel PMS</p>

          <input
            type="password"
            inputMode="numeric"
            autoComplete="off"
            maxLength={4}
            value={pinInput}
            onChange={e => setPinInput(e.target.value.replace(/\D/g, ''))}
            className="w-full text-center tracking-[1em] text-4xl py-4 px-2 rounded-2xl border-2 border-slate-200 focus:border-blue-500 focus:ring-4 focus:ring-blue-500/20 outline-none mb-6 font-mono transition-all"
            placeholder="••••"
            autoFocus
          />

          {errorMsg && (
            <p className="text-red-500 text-sm mb-5 font-bold">{errorMsg}</p>
          )}

          <button
            type="submit"
            disabled={pinInput.length !== 4 || submitting}
            className="w-full py-4 bg-blue-600 text-white font-bold rounded-2xl hover:bg-blue-700 disabled:opacity-50 disabled:hover:bg-blue-600 transition-all shadow-md active:scale-[0.98] cursor-pointer"
          >
            {submitting ? 'กำลังตรวจสอบ...' : 'เข้าสู่ระบบ'}
          </button>

          <button
            type="button"
            disabled={submitting}
            onClick={() => {
              setErrorMsg('');
              setOldPinInput(pinInput);
              setNewPinInput('');
              setConfirmPinInput('');
              setScreenMode('self_change');
            }}
            className="w-full mt-4 py-2.5 px-3 rounded-xl text-xs sm:text-sm font-bold text-indigo-700 bg-indigo-50/70 hover:bg-indigo-100 border border-indigo-200/80 transition-colors cursor-pointer"
          >
            🔑 เปลี่ยนรหัส PIN ของตัวเอง
          </button>
        </form>
      </div>
    );
  }

  return <>{children}</>;
}
