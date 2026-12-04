"use client";

import React, { useState, useEffect } from 'react';
import { supabase } from '@/lib/supabase';
import TuyaQuotaWidget from './TuyaQuotaWidget';
import {
  TuyaAccountItem,
  TuyaDeviceGroup,
  buildTuyaSettingsPayload,
  computeAccountLifecycle,
  createAccountId,
  formatThaiShortDate,
  getActiveAccountForGroup,
  normalizeTuyaGroups,
} from '@/lib/tuyaAccounts';

export default function TuyaApiSettings() {
  const [groups, setGroups] = useState<TuyaDeviceGroup[]>(normalizeTuyaGroups(null));
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [message, setMessage] = useState({ text: '', type: '' });
  const [syncResult, setSyncResult] = useState<{ text: string; type: 'success' | 'warning' | 'error' } | null>(null);

  useEffect(() => {
    fetchKeys();
  }, []);

  const fetchKeys = async () => {
    setLoading(true);
    const { data } = await supabase
      .from('system_settings')
      .select('key, value')
      .in('key', ['tuya_api_keys', 'tuya_api_quota']);

    const keysVal = data?.find((r) => r.key === 'tuya_api_keys')?.value;
    const quotaVal = data?.find((r) => r.key === 'tuya_api_quota')?.value;
    setGroups(normalizeTuyaGroups(keysVal, quotaVal?.key_start_date));
    setLoading(false);
  };

  const persistGroups = async (nextGroups: TuyaDeviceGroup[]) => {
    const payload = buildTuyaSettingsPayload(nextGroups);
    const { error } = await supabase
      .from('system_settings')
      .upsert({ key: 'tuya_api_keys', value: payload }, { onConflict: 'key' });
    return error;
  };

  const clearDeviceMapForAccessIds = async (accessIdsToClear: string[]) => {
    const clearSet = new Set(accessIdsToClear.filter(Boolean));
    if (clearSet.size === 0) return;
    const { data: mapRow } = await supabase
      .from('system_settings')
      .select('value')
      .eq('key', 'tuya_device_key_map')
      .maybeSingle();
    if (mapRow?.value && typeof mapRow.value === 'object') {
      const cleaned: Record<string, string> = {};
      Object.entries(mapRow.value).forEach(([devId, ownerId]) => {
        if (!clearSet.has(String(ownerId))) cleaned[devId] = String(ownerId);
      });
      await supabase
        .from('system_settings')
        .upsert({ key: 'tuya_device_key_map', value: cleaned }, { onConflict: 'key' });
    }
  };

  const runTestSync = async () => {
    setTesting(true);
    setSyncResult(null);
    try {
      const res = await fetch('/api/cron/tuya-sync?force=1');
      const data = await res.json();
      setRefreshKey((k) => k + 1);
      if (res.ok && data?.success) {
        const activeList =
          Array.isArray(data.active_key_indices) && data.active_key_indices.length > 0
            ? ` (วงที่ ${data.active_key_indices.join(', ')})`
            : '';
        const switched =
          Array.isArray(data.auto_switched_from_keys) && data.auto_switched_from_keys.length > 0;
        setSyncResult({
          type: switched ? 'warning' : 'success',
          text: switched
            ? `⚡ ซิงค์สำเร็จ ${data.processed_devices || 0} อุปกรณ์${activeList} — คีย์หลักของวงที่ ${data.auto_switched_from_keys.join(', ')} ขัดข้อง ระบบสลับไปใช้บัญชีสำรองในวงเดียวกันให้อัตโนมัติแล้ว`
            : `✅ เชื่อมต่อ Tuya Cloud สำเร็จ! ซิงค์ได้ ${data.processed_devices || 0} อุปกรณ์${activeList}`,
        });
      } else {
        const errCode = data?.error_code ? `Code ${data.error_code}` : 'Error';
        const errMsg = data?.error_msg || data?.error || 'ไม่สามารถเชื่อมต่อ Tuya API ได้';
        setSyncResult({
          type: 'error',
          text: `❌ ทดสอบเชื่อมต่อไม่สำเร็จ (${errCode}: ${errMsg}) — กรุณาตรวจสอบสิทธิ์ IoT Core Trial บน iot.tuya.com หรือเลือกสลับไปใช้บัญชีสำรองในวงเดียวกัน`,
        });
      }
    } catch (e: any) {
      setSyncResult({
        type: 'error',
        text: `❌ เกิดข้อผิดพลาดในการเชื่อมต่อ: ${e?.message || 'Network error'}`,
      });
    } finally {
      setTesting(false);
    }
  };

  const handleGroupNameChange = (gIdx: number, name: string) => {
    setGroups((prev) => {
      const next = [...prev];
      next[gIdx] = { ...next[gIdx], groupName: name };
      return next;
    });
  };

  const handleAccountFieldChange = <K extends keyof TuyaAccountItem>(
    gIdx: number,
    accId: string,
    field: K,
    value: TuyaAccountItem[K]
  ) => {
    setGroups((prev) => {
      const next = [...prev];
      const g = next[gIdx];
      next[gIdx] = {
        ...g,
        accounts: g.accounts.map((a) => (a.id === accId ? { ...a, [field]: value } : a)),
      };
      return next;
    });
  };

  const handleAddAccountToGroup = (gIdx: number) => {
    const todayYmd = new Date().toISOString().slice(0, 10);
    setGroups((prev) => {
      const next = [...prev];
      const g = next[gIdx];
      const newAcc: TuyaAccountItem = {
        id: createAccountId(g.groupIndex),
        label: g.accounts.length === 0 ? `บัญชีหลัก ${g.groupName}` : `บัญชีสำรองชุดที่ ${g.accounts.length}`,
        accessId: '',
        accessSecret: '',
        startDate: todayYmd,
        extended6Months: false,
      };
      next[gIdx] = {
        ...g,
        activeAccountId: g.accounts.length === 0 ? newAcc.id : g.activeAccountId,
        accounts: [...g.accounts, newAcc],
      };
      return next;
    });
  };

  const handleDeleteAccount = async (gIdx: number, accId: string) => {
    const g = groups[gIdx];
    const target = g.accounts.find((a) => a.id === accId);
    if (!target) return;
    if (
      !confirm(
        `ต้องการลบบัญชี "${target.label || target.accessId || 'บัญชีนี้'}" ออกจาก ${g.groupName} ใช่หรือไม่?`
      )
    ) {
      return;
    }

    const remaining = g.accounts.filter((a) => a.id !== accId);
    const nextActiveId =
      g.activeAccountId === accId ? remaining[0]?.id || '' : g.activeAccountId;

    const nextGroups = [...groups];
    nextGroups[gIdx] = { ...g, accounts: remaining, activeAccountId: nextActiveId };
    setGroups(nextGroups);

    setSaving(true);
    if (target.accessId) {
      await clearDeviceMapForAccessIds([target.accessId]);
    }
    const err = await persistGroups(nextGroups);
    setSaving(false);
    if (err) {
      setMessage({ text: 'ลบไม่สำเร็จ: ' + err.message, type: 'error' });
    } else {
      setRefreshKey((k) => k + 1);
      setMessage({ text: `🗑️ ลบบัญชีออกจาก ${g.groupName} เรียบร้อยแล้ว`, type: 'success' });
    }
  };

  const handleSwitchActiveAccount = async (gIdx: number, targetAccId: string) => {
    const g = groups[gIdx];
    const target = g.accounts.find((a) => a.id === targetAccId);
    if (!target || !target.accessId.trim() || !target.accessSecret.trim()) {
      alert('กรุณากรอก Access ID และ Access Secret ของบัญชีนี้ให้ครบก่อนสลับใช้งาน');
      return;
    }
    if (g.activeAccountId === targetAccId) return;

    if (
      !confirm(
        `ต้องการสลับให้ "${g.groupName}" เปลี่ยนไปใช้บัญชี "${target.label || target.accessId.slice(0, 8)}" เป็นบัญชีหลักทันทีใช่หรือไม่?\n(บัญชีเดิมจะยังคงถูกเก็บไว้ในวงนี้ สามารถสลับกลับมาได้ตลอด)`
      )
    ) {
      return;
    }

    const oldIdsInGroup = g.accounts.map((a) => a.accessId.trim()).filter(Boolean);
    const nextGroups = [...groups];
    nextGroups[gIdx] = { ...g, activeAccountId: targetAccId };
    setGroups(nextGroups);

    setSaving(true);
    setMessage({ text: '', type: '' });

    // ล้าง mapping เดิมของวงนี้ เพื่อให้ Auto-Discovery ผูกอุปกรณ์ในวงนี้เข้ากับบัญชีที่เพิ่งเลือกทันที
    await clearDeviceMapForAccessIds(oldIdsInGroup);
    const err = await persistGroups(nextGroups);
    setSaving(false);

    if (err) {
      setMessage({ text: 'สลับบัญชีไม่สำเร็จ: ' + err.message, type: 'error' });
    } else {
      setMessage({
        text: `🔄 สลับ ${g.groupName} ไปใช้บัญชี "${target.label || target.accessId.slice(0, 8)}" เรียบร้อย กำลังซิงค์อุปกรณ์ทันที...`,
        type: 'success',
      });
      await runTestSync();
    }
  };

  const handleConfirmExtended6Months = async (gIdx: number, accId: string) => {
    const nextGroups = [...groups];
    const g = nextGroups[gIdx];
    const target = g.accounts.find((a) => a.id === accId);
    nextGroups[gIdx] = {
      ...g,
      accounts: g.accounts.map((a) => (a.id === accId ? { ...a, extended6Months: true } : a)),
    };
    setGroups(nextGroups);

    setSaving(true);
    const err = await persistGroups(nextGroups);
    setSaving(false);
    if (!err) {
      setRefreshKey((k) => k + 1);
      setMessage({
        text: `✅ ยืนยันการขยายเวลา +6 เดือน ให้บัญชี "${target?.label || target?.accessId.slice(0, 8) || ''}" ใน ${g.groupName} เรียบร้อยแล้ว`,
        type: 'success',
      });
    }
  };

  const handleSaveAll = async () => {
    setSaving(true);
    setMessage({ text: '', type: '' });

    const error = await persistGroups(groups);
    setSaving(false);
    if (error) {
      setMessage({ text: 'บันทึกไม่สำเร็จ: ' + error.message, type: 'error' });
    } else {
      setMessage({
        text: 'บันทึกการตั้งค่าทุกวงเรียบร้อย กำลังทดสอบการเชื่อมต่อและซิงค์อุปกรณ์ทันที...',
        type: 'success',
      });
      await runTestSync();
    }
  };

  return (
    <>
      <TuyaQuotaWidget refreshKey={refreshKey} />

      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
        <div className="p-6 border-b border-slate-100 bg-slate-50">
          <h2 className="text-xl font-bold text-slate-800">
            จัดการบัญชี Tuya แยกตามวงอุปกรณ์ / สถานที่ (เลือกสลับบัญชีภายในวงเดียวกันได้ทันที)
          </h2>
          <p className="text-sm text-slate-500 mt-1">
            รองรับสูงสุด 3 วง (วงละ 50 เครื่อง รวม 150 เครื่อง) — ภายในวงเดียวกันสามารถเก็บไว้ได้หลายบัญชี (เช่น บัญชีเดิมที่เหลือเวลา + บัญชีใหม่ที่ผูกแอป Smart Life เดียวกันไว้แล้ว) เพื่อเลือกสลับใช้งานได้ทันทีโดยไม่ลบของเดิม และระบบจะแจ้งเตือนวันกดขยายเวลาจาก 1 เดือนเป็น +6 เดือนให้ครบทุกบัญชี
          </p>
        </div>

        <div className="p-6 space-y-6">
          {loading ? (
            <div className="text-center py-4 text-slate-500">กำลังโหลดข้อมูล...</div>
          ) : (
            <>
              {groups.map((grp, gIdx) => {
                const activeAcc = getActiveAccountForGroup(grp);
                return (
                  <div
                    key={grp.groupIndex}
                    className="rounded-2xl border-2 border-slate-200 bg-slate-50/70 overflow-hidden"
                  >
                    {/* Group Header Bar */}
                    <div className="px-5 py-3.5 bg-slate-100/90 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 flex-1 min-w-[220px]">
                        <span className="bg-slate-800 text-white text-xs font-black px-2.5 py-1 rounded-lg shrink-0">
                          วงที่ {grp.groupIndex}
                        </span>
                        <input
                          type="text"
                          value={grp.groupName}
                          onChange={(e) => handleGroupNameChange(gIdx, e.target.value)}
                          className="bg-white border border-slate-300 rounded-lg px-3 py-1.5 text-sm font-bold text-slate-800 w-full max-w-sm focus:ring-2 focus:ring-blue-500 outline-none"
                          placeholder={`ตั้งชื่อวง/สถานที่ เช่น วงที่ ${grp.groupIndex} (ซามีญ่า)`}
                        />
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-slate-500">
                          รองรับ 50 เครื่อง • มี {grp.accounts.length} บัญชีในวงนี้
                        </span>
                        <button
                          type="button"
                          onClick={() => handleAddAccountToGroup(gIdx)}
                          className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold px-3 py-1.5 rounded-lg transition-colors"
                        >
                          ➕ เพิ่มบัญชีใหม่ในวงนี้
                        </button>
                      </div>
                    </div>

                    {/* Accounts List Inside This Group */}
                    <div className="p-4 space-y-4">
                      {grp.accounts.length === 0 ? (
                        <div className="bg-white border border-dashed border-slate-300 rounded-xl p-5 text-center space-y-2">
                          <p className="text-xs text-slate-500">
                            ยังไม่มีบัญชีใน <strong>{grp.groupName}</strong> — กดปุ่มด้านบนเพื่อเพิ่มบัญชี Tuya สำหรับวงนี้
                          </p>
                        </div>
                      ) : (
                        grp.accounts.map((acc, aIdx) => {
                          const isActive = activeAcc?.id === acc.id;
                          const life = computeAccountLifecycle(acc.startDate, acc.extended6Months);

                          return (
                            <div
                              key={acc.id}
                              className={`rounded-xl border-2 p-4 space-y-3 transition-all ${
                                isActive
                                  ? 'bg-white border-emerald-400 shadow-xs'
                                  : 'bg-white/80 border-slate-200 hover:border-indigo-300'
                              }`}
                            >
                              {/* Top Action Row: Select Active Account within Same Group */}
                              <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-100">
                                <div className="flex items-center gap-2 flex-wrap">
                                  {isActive ? (
                                    <span className="inline-flex items-center gap-1.5 bg-emerald-600 text-white text-xs font-black px-3 py-1 rounded-full">
                                      <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
                                      กำลังใช้งานเป็นบัญชีหลักของวงนี้
                                    </span>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={saving || testing}
                                      onClick={() => handleSwitchActiveAccount(gIdx, acc.id)}
                                      className="inline-flex items-center gap-1.5 bg-indigo-50 hover:bg-indigo-600 text-indigo-700 hover:text-white border border-indigo-300 text-xs font-bold px-3 py-1 rounded-full transition-colors disabled:opacity-50"
                                    >
                                      🔄 เลือกสลับมาใช้บัญชีนี้แทน
                                    </button>
                                  )}

                                  {!isActive && (
                                    <span className="text-[11px] font-bold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full">
                                      🛡️ บัญชีสำรองชุดที่ {aIdx + 1} (วงเดียวกัน)
                                    </span>
                                  )}
                                </div>

                                <div className="flex items-center gap-2 flex-wrap">
                                  {acc.accessId && life.hasStartDate && (
                                    <span
                                      className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full ${
                                        life.severity === 'critical'
                                          ? 'bg-rose-100 text-rose-700'
                                          : life.severity === 'warning'
                                          ? 'bg-amber-100 text-amber-800'
                                          : 'bg-indigo-50 text-indigo-700'
                                      }`}
                                    >
                                      {life.phaseLabel} • เหลือ {life.daysLeft} วัน (ครบ{' '}
                                      {formatThaiShortDate(life.expiryDate)})
                                    </span>
                                  )}

                                  <button
                                    type="button"
                                    disabled={saving || testing}
                                    onClick={() => handleDeleteAccount(gIdx, acc.id)}
                                    className="text-xs font-semibold text-rose-500 hover:text-rose-700 hover:bg-rose-50 px-2 py-1 rounded-lg transition-colors"
                                    title="ลบบัญชีนี้ออกจากวง"
                                  >
                                    🗑️ ลบ
                                  </button>
                                </div>
                              </div>

                              {/* Account Metadata Row */}
                              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                                <div>
                                  <label className="block text-xs font-bold text-slate-600 mb-1">
                                    ชื่อเรียก / อีเมลบัญชี
                                  </label>
                                  <input
                                    type="text"
                                    value={acc.label}
                                    onChange={(e) =>
                                      handleAccountFieldChange(gIdx, acc.id, 'label', e.target.value)
                                    }
                                    className="w-full bg-slate-50 focus:bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                                    placeholder="เช่น อีเมลหลัก / บัญชีรอบ 2"
                                  />
                                </div>

                                <div>
                                  <label className="block text-xs font-bold text-slate-600 mb-1">
                                    วันเริ่มสร้างโปรเจกต์ Tuya
                                  </label>
                                  <input
                                    type="date"
                                    value={acc.startDate}
                                    onChange={(e) =>
                                      handleAccountFieldChange(gIdx, acc.id, 'startDate', e.target.value)
                                    }
                                    className="w-full bg-slate-50 focus:bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                                  />
                                </div>

                                <div>
                                  <label className="block text-xs font-bold text-slate-600 mb-1">
                                    สถานะการขยายเวลา (1 → +6 เดือน)
                                  </label>
                                  <div className="flex items-center gap-1.5">
                                    <select
                                      value={life.isExtended ? 'extended' : 'trial'}
                                      onChange={(e) =>
                                        handleAccountFieldChange(
                                          gIdx,
                                          acc.id,
                                          'extended6Months',
                                          e.target.value === 'extended'
                                        )
                                      }
                                      className="w-full bg-slate-50 focus:bg-white border border-slate-300 rounded-lg px-2.5 py-2 text-xs font-semibold text-slate-700 focus:ring-2 focus:ring-blue-500 outline-none"
                                    >
                                      <option value="trial">⏳ เดือนที่ 1 (รอกดขยาย +6 เดือน)</option>
                                      <option value="extended">✅ ขยายเวลา +6 เดือนแล้ว (รวม 7 เดือน)</option>
                                    </select>

                                    {!life.isExtended && acc.accessId && (
                                      <button
                                        type="button"
                                        disabled={saving}
                                        onClick={() => handleConfirmExtended6Months(gIdx, acc.id)}
                                        className="shrink-0 bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold px-2.5 py-2 rounded-lg transition-colors"
                                        title="กดปุ่มนี้เมื่อคุณเข้า iot.tuya.com ไปกด Extend Trial +6 เดือนเรียบร้อยแล้ว"
                                      >
                                        กดขยาย +6 ด. แล้ว
                                      </button>
                                    )}
                                  </div>
                                </div>
                              </div>

                              {/* Access ID & Secret Row */}
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                <div>
                                  <label className="block text-xs font-bold text-slate-600 mb-1">
                                    Access ID / Client ID
                                  </label>
                                  <input
                                    type="text"
                                    value={acc.accessId}
                                    onChange={(e) =>
                                      handleAccountFieldChange(gIdx, acc.id, 'accessId', e.target.value)
                                    }
                                    className="w-full bg-slate-50 focus:bg-white border border-slate-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 outline-none font-mono text-sm"
                                    placeholder="ex. ufwyd4cdwh7u4psn43pr"
                                  />
                                </div>
                                <div>
                                  <label className="block text-xs font-bold text-slate-600 mb-1">
                                    Access Secret
                                  </label>
                                  <input
                                    type="text"
                                    value={acc.accessSecret}
                                    onChange={(e) =>
                                      handleAccountFieldChange(gIdx, acc.id, 'accessSecret', e.target.value)
                                    }
                                    className="w-full bg-slate-50 focus:bg-white border border-slate-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 outline-none font-mono text-sm"
                                    placeholder="ex. 6ee85f3f3f254227a1f1b624e443b064"
                                  />
                                </div>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                );
              })}

              {message.text && (
                <div
                  className={`p-3 rounded-lg text-sm font-medium ${
                    message.type === 'success'
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : 'bg-red-50 text-red-700 border border-red-200'
                  }`}
                >
                  {message.text}
                </div>
              )}

              {syncResult && (
                <div
                  className={`p-3 rounded-lg text-sm font-semibold border ${
                    syncResult.type === 'success'
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : syncResult.type === 'warning'
                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                      : 'bg-rose-50 text-rose-800 border-rose-200'
                  }`}
                >
                  {syncResult.text}
                </div>
              )}

              <div className="flex flex-wrap gap-3">
                <button
                  onClick={handleSaveAll}
                  disabled={saving || testing}
                  className="w-full sm:w-auto bg-blue-600 text-white font-bold py-2.5 px-6 rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex justify-center items-center gap-2"
                >
                  {saving ? 'กำลังบันทึก...' : '💾 บันทึกการตั้งค่าทั้งหมดและทดสอบซิงค์ทันที'}
                </button>
                <button
                  type="button"
                  onClick={runTestSync}
                  disabled={testing || saving}
                  className="w-full sm:w-auto bg-slate-800 text-white font-bold py-2.5 px-5 rounded-lg hover:bg-slate-900 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex justify-center items-center gap-2"
                >
                  {testing ? 'กำลังทดสอบเชื่อมต่อ...' : '🔄 ทดสอบและซิงค์คีย์ทันที'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
