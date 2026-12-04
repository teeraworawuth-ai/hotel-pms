"use client";

import React, { useState, useEffect } from 'react';
import { supabase } from '@/lib/supabase';
import TuyaQuotaWidget from './TuyaQuotaWidget';
import {
  TuyaKeyAccount,
  computeAccountLifecycle,
  formatThaiShortDate,
  normalizeTuyaKeys,
} from '@/lib/tuyaAccounts';

export default function TuyaApiSettings() {
  const [keys, setKeys] = useState<TuyaKeyAccount[]>(normalizeTuyaKeys(null));
  const [expandedStandby, setExpandedStandby] = useState<Record<number, boolean>>({});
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
    const normalized = normalizeTuyaKeys(keysVal, quotaVal?.key_start_date);
    setKeys(normalized);

    const initExpand: Record<number, boolean> = {};
    normalized.forEach((k, i) => {
      if (k.standbyAccessId || k.standbyAccessSecret) initExpand[i] = true;
    });
    setExpandedStandby(initExpand);
    setLoading(false);
  };

  const handleFieldChange = <K extends keyof TuyaKeyAccount>(
    index: number,
    field: K,
    value: TuyaKeyAccount[K]
  ) => {
    setKeys((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], [field]: value };
      return next;
    });
  };

  const persistKeys = async (nextKeys: TuyaKeyAccount[]) => {
    const payload = {
      keys: nextKeys.map((k) => ({
        accessId: k.accessId.trim(),
        accessSecret: k.accessSecret.trim(),
        label: (k.label || '').trim(),
        role: k.role || 'active',
        startDate: k.startDate || '',
        ...(typeof k.extended6Months === 'boolean' ? { extended6Months: k.extended6Months } : {}),
        standbyAccessId: (k.standbyAccessId || '').trim(),
        standbyAccessSecret: (k.standbyAccessSecret || '').trim(),
        standbyLabel: (k.standbyLabel || '').trim(),
        standbyStartDate: k.standbyStartDate || '',
      })),
    };

    const { error } = await supabase
      .from('system_settings')
      .upsert({ key: 'tuya_api_keys', value: payload }, { onConflict: 'key' });

    return error;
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
            ? ` (ใช้บัญชีที่ ${data.active_key_indices.join(', ')})`
            : '';
        const switched =
          Array.isArray(data.auto_switched_from_keys) && data.auto_switched_from_keys.length > 0;
        setSyncResult({
          type: switched ? 'warning' : 'success',
          text: switched
            ? `⚡ ซิงค์สำเร็จ ${data.processed_devices || 0} อุปกรณ์${activeList} — แต่บัญชีที่ ${data.auto_switched_from_keys.join(', ')} ใช้งานไม่ได้ ระบบสลับไปใช้คีย์สำรองให้อัตโนมัติแล้ว`
            : `✅ เชื่อมต่อ Tuya Cloud สำเร็จ! ซิงค์ได้ ${data.processed_devices || 0} อุปกรณ์${activeList}`,
        });
      } else {
        const errCode = data?.error_code ? `Code ${data.error_code}` : 'Error';
        const errMsg = data?.error_msg || data?.error || 'ไม่สามารถเชื่อมต่อ Tuya API ได้';
        setSyncResult({
          type: 'error',
          text: `❌ ทดสอบเชื่อมต่อไม่สำเร็จ (${errCode}: ${errMsg}) — กรุณาตรวจสอบสิทธิ์ IoT Core Trial บน iot.tuya.com หรือเปลี่ยนคีย์ใหม่`,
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

  const handleSave = async () => {
    setSaving(true);
    setMessage({ text: '', type: '' });

    const error = await persistKeys(keys);
    setSaving(false);
    if (error) {
      setMessage({ text: 'บันทึกไม่สำเร็จ: ' + error.message, type: 'error' });
    } else {
      setMessage({
        text: 'บันทึกข้อมูลบัญชี Tuya สำเร็จ กำลังทดสอบการเชื่อมต่อและจับคู่อุปกรณ์ทันที...',
        type: 'success',
      });
      await runTestSync();
    }
  };

  const handleConfirmExtended6Months = async (index: number) => {
    const nextKeys = [...keys];
    nextKeys[index] = {
      ...nextKeys[index],
      extended6Months: true,
    };
    setKeys(nextKeys);
    setSaving(true);
    const error = await persistKeys(nextKeys);
    setSaving(false);
    if (!error) {
      setRefreshKey((k) => k + 1);
      setMessage({
        text: `✅ อัปเดตสถานะบัญชีที่ ${index + 1} เป็น "ขยายเวลา 6 เดือนแล้ว (1+6 เดือน)" เรียบร้อย`,
        type: 'success',
      });
    }
  };

  const handlePromoteStandbyKey = async (index: number) => {
    const acc = keys[index];
    if (!acc.standbyAccessId?.trim() || !acc.standbyAccessSecret?.trim()) {
      alert('กรุณากรอก Access ID และ Access Secret ของคีย์สำรองก่อนสลับใช้งาน');
      return;
    }
    if (
      !confirm(
        `ต้องการสลับนำคีย์สำรอง (${acc.standbyAccessId.trim().slice(0, 8)}...) ขึ้นมาใช้งานแทนคีย์หลักของบัญชีที่ ${index + 1} ทันทีใช่หรือไม่?`
      )
    ) {
      return;
    }

    const oldAccessId = acc.accessId.trim();
    const todayYmd = new Date().toISOString().slice(0, 10);
    const nextKeys = [...keys];
    nextKeys[index] = {
      ...acc,
      accessId: acc.standbyAccessId.trim(),
      accessSecret: acc.standbyAccessSecret.trim(),
      label: acc.standbyLabel?.trim() || acc.label || '',
      role: 'active',
      startDate: acc.standbyStartDate || todayYmd,
      extended6Months: false,
      standbyAccessId: '',
      standbyAccessSecret: '',
      standbyLabel: '',
      standbyStartDate: '',
    };

    setKeys(nextKeys);
    setSaving(true);
    setMessage({ text: '', type: '' });

    // ล้าง mapping เดิมของคีย์เก่าเพื่อให้ระบบ Auto-Discovery จับคู่กับคีย์ใหม่ทันที
    if (oldAccessId) {
      const { data: mapRow } = await supabase
        .from('system_settings')
        .select('value')
        .eq('key', 'tuya_device_key_map')
        .maybeSingle();
      if (mapRow?.value && typeof mapRow.value === 'object') {
        const cleanedMap: Record<string, string> = {};
        Object.entries(mapRow.value).forEach(([devId, ownerId]) => {
          if (ownerId !== oldAccessId) cleanedMap[devId] = String(ownerId);
        });
        await supabase
          .from('system_settings')
          .upsert({ key: 'tuya_device_key_map', value: cleanedMap }, { onConflict: 'key' });
      }
    }

    const error = await persistKeys(nextKeys);
    setSaving(false);
    if (error) {
      setMessage({ text: 'สลับคีย์ไม่สำเร็จ: ' + error.message, type: 'error' });
    } else {
      setMessage({
        text: `🔄 สลับนำคีย์สำรองขึ้นใช้งานแทนบัญชีที่ ${index + 1} เรียบร้อย กำลังซิงค์อุปกรณ์ทั้งหมดทันที...`,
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
            ตั้งค่าบัญชี Tuya API (รองรับสูงสุด 150 อุปกรณ์ • แยกวันหมดอายุ 1+6 เดือน &amp; คีย์สำรองรอสลับ)
          </h2>
          <p className="text-sm text-slate-500 mt-1">
            ตั้งค่าชื่อบัญชี, บทบาท (ใช้งานหลัก / สำรอง), วันเริ่มโปรเจกต์แยกแต่ละบัญชี และเตรียมคีย์สำรองรอสลับ 1 คลิกเมื่อใกล้ครบกำหนด 7 เดือน
          </p>
        </div>

        <div className="p-6 space-y-6">
          {loading ? (
            <div className="text-center py-4 text-slate-500">กำลังโหลดข้อมูล...</div>
          ) : (
            <>
              {keys.map((key, index) => {
                const slotNo = index + 1;
                const life = computeAccountLifecycle(key.startDate, key.extended6Months);
                const isStandby = key.role === 'standby';
                const showStandbyBox = Boolean(expandedStandby[index]);

                return (
                  <div
                    key={index}
                    className={`p-5 rounded-2xl border space-y-4 ${
                      isStandby ? 'bg-indigo-50/30 border-indigo-200' : 'bg-slate-50 border-slate-200'
                    }`}
                  >
                    {/* Header Row */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="font-black text-slate-800 text-base">
                          บัญชีที่ {slotNo} (รองรับ 50 อุปกรณ์)
                        </h3>
                        <select
                          value={key.role || 'active'}
                          onChange={(e) =>
                            handleFieldChange(index, 'role', e.target.value as 'active' | 'standby')
                          }
                          className={`text-xs font-bold px-2.5 py-1 rounded-lg border outline-none ${
                            isStandby
                              ? 'bg-indigo-100 text-indigo-800 border-indigo-300'
                              : 'bg-emerald-100 text-emerald-800 border-emerald-300'
                          }`}
                        >
                          <option value="active">🟢 บัญชีใช้งานหลัก</option>
                          <option value="standby">🛡️ บัญชีสำรอง (Standby)</option>
                        </select>
                      </div>

                      {key.accessId && life.hasStartDate && (
                        <span
                          className={`text-xs font-bold px-2.5 py-1 rounded-full ${
                            life.severity === 'critical'
                              ? 'bg-rose-100 text-rose-700'
                              : life.severity === 'warning'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-indigo-100 text-indigo-700'
                          }`}
                        >
                          {life.phaseLabel} • เหลือ {life.daysLeft} วัน (ครบ {formatThaiShortDate(life.expiryDate)})
                        </span>
                      )}
                    </div>

                    {/* Label + Start Date + 6-Month Extension Status */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-bold text-slate-600 mb-1">
                          ชื่อเรียก / อีเมลบัญชี (เพื่อจดจำง่าย)
                        </label>
                        <input
                          type="text"
                          value={key.label || ''}
                          onChange={(e) => handleFieldChange(index, 'label', e.target.value)}
                          className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                          placeholder={
                            slotNo === 1
                              ? 'เช่น บัญชีหลัก ซามีญ่า (อีเมล...)'
                              : slotNo === 2
                              ? 'เช่น บัญชี ซอย 1 (อีเมล...)'
                              : 'เช่น บัญชีสำรอง / ขยายสาขา'
                          }
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-600 mb-1">
                          วันเริ่มสร้างโปรเจกต์ Tuya (ใช้นับ 1+6 เดือน)
                        </label>
                        <input
                          type="date"
                          value={key.startDate || ''}
                          onChange={(e) => handleFieldChange(index, 'startDate', e.target.value)}
                          className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-600 mb-1">
                          สถานะรอบอายุ (1+6 เดือน)
                        </label>
                        <div className="flex items-center gap-2">
                          <select
                            value={
                              key.extended6Months === true
                                ? 'extended'
                                : key.extended6Months === false
                                ? 'trial'
                                : life.daysUsed > 30
                                ? 'extended'
                                : 'trial'
                            }
                            onChange={(e) =>
                              handleFieldChange(index, 'extended6Months', e.target.value === 'extended')
                            }
                            className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-2 text-xs font-semibold text-slate-700 focus:ring-2 focus:ring-blue-500 outline-none"
                          >
                            <option value="trial">⏳ เดือนที่ 1 (ทดลองฟรี 30 วัน)</option>
                            <option value="extended">✅ ขยายเวลา 6 เดือนแล้ว (รวม 7 เดือน)</option>
                          </select>
                          {key.accessId && key.extended6Months === false && (
                            <button
                              type="button"
                              onClick={() => handleConfirmExtended6Months(index)}
                              className="shrink-0 bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold px-2.5 py-2 rounded-lg"
                              title="กดเมื่อทำการ Extend Trial 6 เดือนบน iot.tuya.com เรียบร้อยแล้ว"
                            >
                              ต่อ 6 ด. แล้ว
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Access ID & Access Secret */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-bold text-slate-600 mb-1">Access ID / Client ID</label>
                        <input
                          type="text"
                          value={key.accessId}
                          onChange={(e) => handleFieldChange(index, 'accessId', e.target.value)}
                          className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 outline-none font-mono text-sm"
                          placeholder="ex. ufwyd4cdwh7u4psn43pr"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-slate-600 mb-1">Access Secret</label>
                        <input
                          type="text"
                          value={key.accessSecret}
                          onChange={(e) => handleFieldChange(index, 'accessSecret', e.target.value)}
                          className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 outline-none font-mono text-sm"
                          placeholder="ex. 6ee85f3f3f254227a1f1b624e443b064"
                        />
                      </div>
                    </div>

                    {/* Per-Account Standby Key (for 1-click rotation when nearing 7 months) */}
                    {key.accessId && (
                      <div className="pt-2 border-t border-slate-200/80">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedStandby((prev) => ({ ...prev, [index]: !prev[index] }))
                          }
                          className="text-xs font-bold text-indigo-700 hover:text-indigo-900 flex items-center gap-1.5"
                        >
                          <span>{showStandbyBox ? '▾' : '▸'}</span>
                          <span>
                            🛡️ คีย์สำรองรอสลับประจำบัญชีที่ {slotNo}
                            {key.standbyAccessId ? ` (ใส่รอไว้แล้ว: ${key.standbyAccessId.slice(0, 8)}...)` : ' (คลิกเพื่อใส่คีย์ใหม่รอไว้ก่อนครบ 7 เดือน)'}
                          </span>
                        </button>

                        {showStandbyBox && (
                          <div className="mt-3 bg-white border border-indigo-200 rounded-xl p-4 space-y-3">
                            <p className="text-[11px] text-slate-500 leading-relaxed">
                              💡 <strong>แนะนำ:</strong> เมื่อบัญชีที่ {slotNo} เหลืออายุประมาณ 3–7 วันก่อนครบ 7 เดือน ให้สร้างโปรเจกต์ใหม่บน Tuya (ผูกแอป Smart Life เดิม) แล้วนำคีย์ใหม่มาวางรอไว้ในช่องนี้ — ระบบจะสลับให้อัตโนมัติหากคีย์หลักหมดอายุ หรือคุณสามารถกดปุ่มสลับใช้งานได้เองทันที
                            </p>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                              <div>
                                <label className="block text-[11px] font-bold text-indigo-800 mb-1">
                                  Standby Access ID
                                </label>
                                <input
                                  type="text"
                                  value={key.standbyAccessId || ''}
                                  onChange={(e) => handleFieldChange(index, 'standbyAccessId', e.target.value)}
                                  className="w-full border border-indigo-200 rounded-lg px-3 py-1.5 font-mono text-xs focus:ring-2 focus:ring-indigo-400 outline-none"
                                  placeholder="วาง Access ID คีย์สำรองรอสลับ"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-bold text-indigo-800 mb-1">
                                  Standby Access Secret
                                </label>
                                <input
                                  type="text"
                                  value={key.standbyAccessSecret || ''}
                                  onChange={(e) => handleFieldChange(index, 'standbyAccessSecret', e.target.value)}
                                  className="w-full border border-indigo-200 rounded-lg px-3 py-1.5 font-mono text-xs focus:ring-2 focus:ring-indigo-400 outline-none"
                                  placeholder="วาง Access Secret คีย์สำรองรอสลับ"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-bold text-slate-600 mb-1">
                                  ชื่อ/อีเมลคีย์สำรอง (ไม่บังคับ)
                                </label>
                                <input
                                  type="text"
                                  value={key.standbyLabel || ''}
                                  onChange={(e) => handleFieldChange(index, 'standbyLabel', e.target.value)}
                                  className="w-full border border-slate-200 rounded-lg px-3 py-1.5 text-xs outline-none"
                                  placeholder="เช่น อีเมลใหม่รอบถัดไป"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-bold text-slate-600 mb-1">
                                  วันเริ่มโปรเจกต์ของคีย์สำรอง
                                </label>
                                <input
                                  type="date"
                                  value={key.standbyStartDate || ''}
                                  onChange={(e) => handleFieldChange(index, 'standbyStartDate', e.target.value)}
                                  className="w-full border border-slate-200 rounded-lg px-3 py-1.5 text-xs outline-none"
                                />
                              </div>
                            </div>

                            {key.standbyAccessId && key.standbyAccessSecret && (
                              <div className="pt-1 flex justify-end">
                                <button
                                  type="button"
                                  onClick={() => handlePromoteStandbyKey(index)}
                                  disabled={saving || testing}
                                  className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold px-4 py-2 rounded-lg transition-colors disabled:opacity-50"
                                >
                                  🔄 เปิดใช้งานคีย์สำรองชุดนี้แทนบัญชีที่ {slotNo} ทันที
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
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
                  onClick={handleSave}
                  disabled={saving || testing}
                  className="w-full sm:w-auto bg-blue-600 text-white font-bold py-2.5 px-6 rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex justify-center items-center gap-2"
                >
                  {saving ? 'กำลังบันทึก...' : '💾 บันทึกและทดสอบซิงค์ทันที'}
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
