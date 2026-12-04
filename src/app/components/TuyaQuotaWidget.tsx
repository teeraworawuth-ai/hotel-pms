"use client";

import React, { useState, useEffect } from 'react';
import { supabase } from '@/lib/supabase';

type TuyaSyncStatus = {
  ok: boolean;
  checked_at?: string;
  last_success_at?: string | null;
  error_code?: string | number | null;
  error_msg?: string | null;
  is_permission_error?: boolean;
  processed_devices?: number;
  failed_count?: number;
  active_key_indices?: number[];
  failed_key_errors?: { keyIndex: number; accessIdPrefix: string; code: string | number; msg: string }[];
  auto_switched_from_keys?: number[];
};

const formatThaiDateTime = (iso?: string | null) => {
  if (!iso) return 'ไม่พบประวัติ';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'ไม่พบประวัติ';
  return d.toLocaleString('th-TH', {
    day: 'numeric',
    month: 'short',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }) + ' น.';
};

export default function TuyaQuotaWidget({ refreshKey = 0 }: { refreshKey?: number }) {
  const [quota, setQuota] = useState<any>(null);
  const [syncStatus, setSyncStatus] = useState<TuyaSyncStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [isEditingReset, setIsEditingReset] = useState(false);
  const [resetDay, setResetDay] = useState(18);
  const [isEditingStartDate, setIsEditingStartDate] = useState(false);
  const [startDateInput, setStartDateInput] = useState('');

  const fetchQuota = async () => {
    setLoading(true);
    const { data } = await supabase
      .from('system_settings')
      .select('key, value')
      .in('key', ['tuya_api_quota', 'tuya_sync_status']);

    const quotaRow = data?.find((r) => r.key === 'tuya_api_quota')?.value;
    const statusRow = data?.find((r) => r.key === 'tuya_sync_status')?.value as TuyaSyncStatus | undefined;

    if (quotaRow) {
      setQuota(quotaRow);
      const lastResetDate = new Date(quotaRow.last_reset_date || new Date().toISOString());
      setResetDay(lastResetDate.getDate());
      const startDate = new Date(quotaRow.key_start_date || new Date().toISOString());
      if (!Number.isNaN(startDate.getTime())) {
        setStartDateInput(startDate.toISOString().slice(0, 10));
      }
    }
    if (statusRow) {
      setSyncStatus(statusRow);
    }
    setLoading(false);
  };

  useEffect(() => {
    fetchQuota();
    // Auto refresh every 5 mins
    const intv = setInterval(fetchQuota, 5 * 60 * 1000);
    return () => clearInterval(intv);
  }, [refreshKey]);

  const handleSaveStartDate = async () => {
    if (!quota || !startDateInput) return;
    setIsEditingStartDate(false);
    const parsed = new Date(`${startDateInput}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime())) return;
    const newQuota = {
      ...quota,
      key_start_date: parsed.toISOString(),
    };
    await supabase.from('system_settings').update({ value: newQuota }).eq('key', 'tuya_api_quota');
    setQuota(newQuota);
  };

  const handleSaveResetDay = async () => {
    if (!quota) return;
    setIsEditingReset(false);
    
    // adjust last_reset_date to match this day of the current month (or previous month if day hasn't passed yet)
    const now = new Date();
    let newResetDate = new Date(now.getFullYear(), now.getMonth(), resetDay, 0, 0, 0);
    if (now.getDate() < resetDay) {
       // It hasn't happened this month yet, so the last reset was last month
       newResetDate.setMonth(newResetDate.getMonth() - 1);
    }
    
    const newQuota = {
      ...quota,
      last_reset_date: newResetDate.toISOString(),
      // Optionally could reset calls_used_this_month if needed, but we'll leave it
    };
    
    await supabase.from('system_settings').update({ value: newQuota }).eq('key', 'tuya_api_quota');
    setQuota(newQuota);
  };

  if (loading && !quota) {
    return <div className="animate-pulse bg-slate-100 h-48 rounded-xl w-full"></div>;
  }

  if (!quota) return null;

  const totalQuota = 53909;
  const used = Number(quota.calls_used_this_month) || 0;
  const remaining = totalQuota - used;
  
  // Package math
  const keyStartDate = new Date(quota.key_start_date || new Date().toISOString());
  const now = new Date();
  
  const trialDays = 30;
  const extensionDays = 180;
  const totalDays = trialDays + extensionDays;
  const packageDaysUsed = Math.floor((now.getTime() - keyStartDate.getTime()) / (1000 * 3600 * 24));
  
  let currentPhase = "";
  let phaseDaysUsed = 0;
  let phaseTotalDays = 0;
  
  if (packageDaysUsed <= trialDays) {
     currentPhase = "ช่วงทดลองใช้ฟรี (1 เดือนแรก)";
     phaseDaysUsed = packageDaysUsed;
     phaseTotalDays = trialDays;
  } else if (packageDaysUsed <= totalDays) {
     currentPhase = "ช่วงขยายเวลา (6 เดือน)";
     phaseDaysUsed = packageDaysUsed - trialDays;
     phaseTotalDays = extensionDays;
  } else {
     currentPhase = "หมดอายุ (ครบ 7 เดือน)";
     phaseDaysUsed = extensionDays;
     phaseTotalDays = extensionDays;
  }
  
  const phaseDaysLeft = Math.max(0, phaseTotalDays - phaseDaysUsed);
  const phasePercent = Math.min(100, (phaseDaysUsed / phaseTotalDays) * 100);
  const totalDaysLeft = Math.max(0, totalDays - packageDaysUsed);

  // Monthly math
  const lastResetDate = new Date(quota.last_reset_date || new Date().toISOString());
  const monthDaysUsed = Math.floor((now.getTime() - lastResetDate.getTime()) / (1000 * 3600 * 24));
  
  const dailyExpectedCalls120 = 1728; 
  const monthlyRemainingDaysExpected = Math.floor(remaining / dailyExpectedCalls120);

  const quotaPercent = Math.min(100, (used / totalQuota) * 100);
  
  let progressColor = "bg-emerald-500";
  if (quotaPercent > 75) progressColor = "bg-amber-400";
  if (quotaPercent > 90) progressColor = "bg-rose-500";

  return (
    <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-5 mb-6 font-sans">
      <div className="flex justify-between items-center mb-4">
         <h3 className="text-lg font-black text-slate-800 flex items-center gap-2">
            📊 ระบบติดตามโควตาและสถานะเชื่อมต่อ Tuya Cloud
         </h3>
         <button onClick={fetchQuota} className="text-sm bg-slate-100 hover:bg-slate-200 text-slate-600 px-3 py-1.5 rounded-lg font-semibold flex items-center gap-1 transition-colors">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"></path></svg>
            รีเฟรช
         </button>
      </div>

      {/* Live Tuya API Connection Status Banner */}
      {syncStatus && !syncStatus.ok && (
        <div className="mb-5 bg-rose-50 border-2 border-rose-300 rounded-xl p-4 text-sm text-rose-900">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
            <div className="font-black text-rose-800 flex items-center gap-2">
              <span>🚨 การเชื่อมต่อ Tuya Cloud API ขัดข้อง</span>
              {syncStatus.error_code && (
                <span className="bg-rose-600 text-white text-xs px-2 py-0.5 rounded font-mono">
                  Code {syncStatus.error_code}: {syncStatus.error_msg || 'API Error'}
                </span>
              )}
            </div>
            <span className="text-xs text-rose-600 font-semibold">
              ซิงค์สำเร็จล่าสุด: {formatThaiDateTime(syncStatus.last_success_at)}
            </span>
          </div>
          {syncStatus.failed_key_errors && syncStatus.failed_key_errors.length > 0 && (
            <div className="text-xs text-rose-800 mb-2 space-y-0.5">
              {syncStatus.failed_key_errors.map((e) => (
                <div key={e.keyIndex} className="font-mono">
                  • บัญชีที่ {e.keyIndex} ({e.accessIdPrefix}): Code {e.code} — {e.msg}
                </div>
              ))}
            </div>
          )}
          <p className="text-xs text-rose-700 leading-relaxed">
            <strong>สาเหตุ:</strong> {syncStatus.is_permission_error
              ? 'แพ็กเกจ IoT Core Trial บน Tuya IoT Platform หมดอายุหรือถูกระงับสิทธิ์ (ไม่ใช่ปัญหา Wi-Fi หรือตัววัดไฟในห้องพัก)'
              : 'ไม่สามารถดึงข้อมูลจากเซิร์ฟเวอร์ Tuya Cloud ได้ในขณะนี้'}
            <br />
            <strong>วิธีแก้ไข:</strong> เข้าไปที่ <code className="bg-rose-100 px-1 rounded">iot.tuya.com</code> → Cloud → Cloud Services → กด <strong>Extend Trial Period</strong> (ต่ออายุ 6 เดือน) หรือสร้างบัญชี/โปรเจกต์ใหม่แล้วนำ Access ID / Secret มาวางในช่องด้านล่าง จากนั้นกด <strong>&quot;บันทึกและทดสอบซิงค์ทันที&quot;</strong>
          </p>
        </div>
      )}

      {syncStatus && syncStatus.ok && (syncStatus.auto_switched_from_keys?.length || 0) > 0 && (
        <div className="mb-5 bg-amber-50 border border-amber-300 rounded-xl p-3.5 text-xs text-amber-900">
          <div className="font-bold text-amber-800 mb-1">
            ⚡ ระบบสลับไปใช้คีย์สำรองอัตโนมัติ (Auto-Failover)
          </div>
          <p className="text-amber-800 leading-relaxed">
            บัญชีที่ {syncStatus.auto_switched_from_keys?.join(', ')} ใช้งานไม่ได้ ({syncStatus.error_code ? `Code ${syncStatus.error_code}: ${syncStatus.error_msg}` : 'สิทธิ์หมดอายุ'}) ระบบจึงสลับไปดึงข้อมูลผ่านบัญชีที่ {syncStatus.active_key_indices?.join(', ')} แทนให้โดยอัตโนมัติ (ซิงค์สำเร็จ {syncStatus.processed_devices || 0} อุปกรณ์ เมื่อ {formatThaiDateTime(syncStatus.checked_at)}) — แนะนำเปลี่ยนคีย์ที่หมดอายุเพื่อเก็บไว้เป็นคีย์สำรองรอบถัดไป
          </p>
        </div>
      )}

      {syncStatus && syncStatus.ok && !(syncStatus.auto_switched_from_keys?.length) && (
        <div className="mb-5 bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-2.5 text-xs text-emerald-800 flex flex-wrap items-center justify-between gap-2">
          <span className="font-bold flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
            เชื่อมต่อ Tuya Cloud ปกติ • ซิงค์สำเร็จ {syncStatus.processed_devices || 0} อุปกรณ์
            {syncStatus.active_key_indices && syncStatus.active_key_indices.length > 0 && (
              <span className="text-emerald-700 font-normal">(ใช้บัญชีที่ {syncStatus.active_key_indices.join(', ')})</span>
            )}
          </span>
          <span className="text-emerald-600">อัปเดตล่าสุด: {formatThaiDateTime(syncStatus.checked_at)}</span>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
         
         {/* Package Lifetime */}
           <div className="bg-slate-50 p-5 rounded-xl border border-slate-100 flex flex-col justify-between">
              <div>
                  <div className="flex items-center gap-2 mb-3">
                     <span className="text-xl">📅</span>
                     <h4 className="font-bold text-slate-700">อายุอีเมล (คีย์ Tuya — 1+6 เดือน)</h4>
                  </div>
                  
                  <div className={`border px-3 py-2 rounded-lg text-sm font-semibold flex items-center justify-between mb-4 mt-2 ${syncStatus && !syncStatus.ok && syncStatus.is_permission_error ? 'bg-rose-50 border-rose-200 text-rose-700' : 'bg-indigo-50 border-indigo-100 text-indigo-700'}`}>
                     <span>สถานะปัจจุบัน:</span>
                     <span className={`${syncStatus && !syncStatus.ok && syncStatus.is_permission_error ? 'bg-rose-600' : 'bg-indigo-600'} text-white px-2 py-0.5 rounded-md text-xs`}>
                       {syncStatus && !syncStatus.ok && syncStatus.is_permission_error ? 'ถูกปฏิเสธสิทธิ์ (ต้องต่ออายุ/เปลี่ยนคีย์)' : currentPhase}
                     </span>
                  </div>
                  
                  <div className="flex justify-between text-sm mb-1 mt-2 font-medium">
                     <span className="text-slate-500">ใช้มาแล้ว (รอบนี้): {phaseDaysUsed} วัน</span>
                     <span className={`${phaseDaysLeft <= 7 ? 'text-rose-600' : 'text-indigo-600'} font-bold`}>เหลืออีก: {phaseDaysLeft} วัน</span>
                  </div>
                  <div className="w-full bg-slate-200 rounded-full h-2.5 overflow-hidden">
                     <div className={`${phaseDaysLeft <= 7 ? 'bg-rose-500' : 'bg-indigo-500'} h-2.5 rounded-full transition-all duration-1000`} style={{ width: `${phasePercent}%` }}></div>
                  </div>
              </div>
              <div className="text-xs text-slate-400 mt-4 flex justify-between items-center border-t border-slate-200 pt-3 gap-2">
                 <span>รวมเหลือตามปฏิทิน: <strong className="text-slate-500">{totalDaysLeft} วัน</strong></span>
                 {isEditingStartDate ? (
                   <div className="flex items-center gap-1">
                     <input
                       type="date"
                       value={startDateInput}
                       onChange={(e) => setStartDateInput(e.target.value)}
                       className="border rounded px-1.5 py-0.5 text-xs text-slate-700"
                     />
                     <button onClick={handleSaveStartDate} className="bg-blue-600 text-white px-2 py-0.5 rounded text-[10px] font-bold">
                       บันทึก
                     </button>
                   </div>
                 ) : (
                   <button
                     type="button"
                     onClick={() => setIsEditingStartDate(true)}
                     className="underline decoration-dotted hover:text-slate-600"
                     title="คลิกเพื่อแก้ให้ตรงกับวันเริ่มโปรเจกต์ Tuya จริง"
                   >
                     เริ่ม: {keyStartDate.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit'})} (แก้ไข)
                   </button>
                 )}
              </div>
           </div>

           {/* Monthly Quota */}
         <div className="bg-slate-50 p-5 rounded-xl border border-slate-100">
            <div className="flex items-center justify-between mb-3">
               <div className="flex items-center gap-2">
                 <span className="text-xl">⚡</span>
                 <h4 className="font-bold text-slate-700">โควตารายเดือน</h4>
               </div>
               
               {isEditingReset ? (
                  <div className="flex items-center gap-1">
                     <span className="text-[10px] text-slate-500">รีเซ็ตทุกวันที่:</span>
                     <input type="number" min="1" max="31" value={resetDay} onChange={e => setResetDay(Number(e.target.value))} className="w-12 h-6 text-xs text-center border rounded" />
                     <button onClick={handleSaveResetDay} className="text-[10px] bg-blue-500 text-white px-2 py-0.5 rounded">Save</button>
                  </div>
               ) : (
                  <div 
                     className="text-[10px] text-slate-400 cursor-pointer hover:text-slate-600 underline decoration-dotted"
                     onClick={() => setIsEditingReset(true)}
                  >
                     (รอบบิลตัดทุกวันที่ {resetDay})
                  </div>
               )}
            </div>
            
            <div className="flex justify-between text-sm mb-1 mt-4 font-medium">
               <span className="text-slate-500">ใช้ไปแล้ว: {used.toLocaleString()} ครั้ง</span>
               <span className="text-emerald-600 font-bold">เหลือ: {remaining.toLocaleString()} ครั้ง</span>
            </div>
            <div className="w-full bg-slate-200 rounded-full h-2.5 overflow-hidden">
               <div className={`${progressColor} h-2.5 rounded-full transition-all duration-1000`} style={{ width: `${quotaPercent}%` }}></div>
            </div>
            <div className="mt-3 bg-white border border-slate-200 rounded-lg p-2 flex justify-between items-center text-xs">
               <span className="text-slate-500 font-medium ml-1">หากมี 120 อุปกรณ์, ดึงทุก 5 นาที</span>
               <span className="bg-slate-100 px-2 py-1 rounded text-slate-700 font-bold shadow-sm">
                  ใช้ได้อีกประมาณ {monthlyRemainingDaysExpected} วัน
               </span>
            </div>
         </div>
      </div>

      {(totalDaysLeft <= 14 || phaseDaysLeft <= 7 || quotaPercent >= 85) && (
        <div className={`mt-4 border rounded-xl p-3.5 text-xs ${phaseDaysLeft <= 1 || totalDaysLeft <= 1 ? 'bg-rose-50 border-rose-300 text-rose-900' : 'bg-amber-50 border-amber-200 text-amber-900'}`}>
          <div className={`font-bold flex items-center gap-1.5 mb-1 ${phaseDaysLeft <= 1 || totalDaysLeft <= 1 ? 'text-rose-800' : 'text-amber-800'}`}>
            <span>{phaseDaysLeft <= 1 || totalDaysLeft <= 1 ? '🚨 เตือนด่วนแผน Tuya IoT Core (1+6 เดือน):' : '⚠️ แจ้งเตือนแผน Tuya IoT Core (1+6 เดือน):'}</span>
            {totalDaysLeft <= 14 ? (
              <span className="bg-rose-100 text-rose-700 px-2 py-0.5 rounded font-black">ใกล้ครบกำหนด 7 เดือน (เหลือ {totalDaysLeft} วัน)</span>
            ) : phaseDaysLeft <= 7 ? (
              <span className="bg-amber-200 text-amber-900 px-2 py-0.5 rounded font-black">ใกล้ครบรอบเฟสปัจจุบัน (เหลือ {phaseDaysLeft} วัน)</span>
            ) : (
              <span className="bg-amber-200 text-amber-900 px-2 py-0.5 rounded font-black">โควตาเดือนนี้ใช้ไป {quotaPercent.toFixed(0)}%</span>
            )}
          </div>
          <p className={`${phaseDaysLeft <= 1 || totalDaysLeft <= 1 ? 'text-rose-700' : 'text-amber-700'} leading-relaxed`}>
            • แนะนำใส่คีย์สำรอง (บัญชีใหม่ที่ผูกแอป Smart Life แล้ว) เตรียมไว้ใน <strong>บัญชีที่ 3</strong> เพื่อที่หากคีย์หลักหมดอายุ ระบบจะสลับไปใช้คีย์สำรองให้อัตโนมัติทันทีโดยกราฟไฟไม่ขาดช่วง<br />
            • หากอยู่ช่วงเดือนที่ 1: กดขอต่ออายุ 6 เดือน (Extend Trial Period) ในหน้า Tuya IoT Platform → Cloud → Cloud Services<br />
            • หากครบ 7 เดือนแล้ว: สมัครบัญชี Tuya Developer ใหม่ → สร้าง Cloud Project (Singapore) → ใช้แอป Smart Life เดิมบนมือถือสแกน QR Code ผูกเข้ากับโปรเจกต์ใหม่ (ไม่ต้องถอดหรือรีเซ็ตตัววัดไฟ Device ID เดิมใช้ต่อได้ทันที) แล้วนำ Access ID / Secret ใหม่มาใส่ในหน้าตั้งค่า และอย่าลืมปรับวันที่เริ่มคีย์ด้านบนให้ตรงกับวันเปิดบัญชีใหม่
          </p>
        </div>
      )}
    </div>
  );
}
