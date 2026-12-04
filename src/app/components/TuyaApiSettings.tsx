"use client";

import React, { useState, useEffect } from 'react';
import { supabase } from '@/lib/supabase';
import TuyaQuotaWidget from './TuyaQuotaWidget';

export default function TuyaApiSettings() {
  const [keys, setKeys] = useState([
    { accessId: "", accessSecret: "" },
    { accessId: "", accessSecret: "" },
    { accessId: "", accessSecret: "" }
  ]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [message, setMessage] = useState({ text: "", type: "" });
  const [syncResult, setSyncResult] = useState<{ text: string; type: "success" | "warning" | "error" } | null>(null);

  useEffect(() => {
    fetchKeys();
  }, []);

  const fetchKeys = async () => {
    setLoading(true);
    const { data } = await supabase
      .from('system_settings')
      .select('value')
      .eq('key', 'tuya_api_keys')
      .single();

    if (data?.value) {
      if (Array.isArray(data.value.keys)) {
        // อัปเดต state ด้วยค่าที่มีในฐานข้อมูล (สูงสุด 3 ชุด)
        const loadedKeys = [...keys];
        data.value.keys.forEach((k: any, i: number) => {
          if (i < 3) {
            loadedKeys[i] = { accessId: k.accessId || "", accessSecret: k.accessSecret || "" };
          }
        });
        setKeys(loadedKeys);
      } else if (data.value.accessId) {
        // จัดการกรณีข้อมูลเก่าที่เป็นชุดเดียว
        const loadedKeys = [...keys];
        loadedKeys[0] = { accessId: data.value.accessId, accessSecret: data.value.accessSecret };
        setKeys(loadedKeys);
      }
    }
    setLoading(false);
  };

  const handleKeyChange = (index: number, field: "accessId" | "accessSecret", value: string) => {
    const newKeys = [...keys];
    newKeys[index][field] = value;
    setKeys(newKeys);
  };

  const runTestSync = async () => {
    setTesting(true);
    setSyncResult(null);
    try {
      const res = await fetch('/api/cron/tuya-sync?force=1');
      const data = await res.json();
      setRefreshKey((k) => k + 1);
      if (res.ok && data?.success) {
        const activeList = Array.isArray(data.active_key_indices) && data.active_key_indices.length > 0
          ? ` (ใช้บัญชีที่ ${data.active_key_indices.join(', ')})`
          : '';
        const switched = Array.isArray(data.auto_switched_from_keys) && data.auto_switched_from_keys.length > 0;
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
    setMessage({ text: "", type: "" });

    const payload = {
      keys: keys.map(k => ({
        accessId: k.accessId.trim(),
        accessSecret: k.accessSecret.trim()
      }))
    };

    const { data: existingData } = await supabase
      .from('system_settings')
      .select('key')
      .eq('key', 'tuya_api_keys')
      .single();

    let error;
    if (existingData) {
      const res = await supabase.from('system_settings').update({ value: payload }).eq('key', 'tuya_api_keys');
      error = res.error;
    } else {
      const res = await supabase.from('system_settings').insert({ key: 'tuya_api_keys', value: payload });
      error = res.error;
    }

    setSaving(false);
    if (error) {
      setMessage({ text: "บันทึกไม่สำเร็จ: " + error.message, type: "error" });
    } else {
      setMessage({ text: "บันทึกคีย์สำเร็จ กำลังทดสอบการเชื่อมต่อและซิงค์อุปกรณ์ทันที...", type: "success" });
      await runTestSync();
    }
  };

  return (
    <>
      <TuyaQuotaWidget refreshKey={refreshKey} />
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
      <div className="p-6 border-b border-slate-100 bg-slate-50">
        <h2 className="text-xl font-bold text-slate-800">ตั้งค่า Tuya API Keys (รองรับ 150 อุปกรณ์ + สลับคีย์สำรองอัตโนมัติ)</h2>
        <p className="text-sm text-slate-500 mt-1">ใส่คีย์ได้สูงสุด 3 บัญชี หากบัญชีหลักหมดอายุหรือสิทธิ์ถูกปฏิเสธ ระบบจะสลับไปลองใช้บัญชีสำรองที่ใส่ไว้ให้โดยอัตโนมัติ</p>
      </div>
      
      <div className="p-6 space-y-6">
        {loading ? (
          <div className="text-center py-4 text-slate-500">กำลังโหลดข้อมูล...</div>
        ) : (
          <>
            {keys.map((key, index) => (
              <div key={index} className="bg-slate-50 p-4 rounded-xl border border-slate-200">
                <h3 className="font-bold text-slate-700 mb-3">
                  บัญชีที่ {index + 1} {index === 2 ? '(รองรับ 50 อุปกรณ์ / แนะนำใส่คีย์สำรองเพื่อสลับอัตโนมัติ)' : '(รองรับ 50 อุปกรณ์)'}
                </h3>
                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">Access ID / Client ID</label>
                    <input
                      type="text"
                      value={key.accessId}
                      onChange={(e) => handleKeyChange(index, "accessId", e.target.value)}
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 outline-none transition-shadow font-mono text-sm"
                      placeholder="ex. ufwyd4cdwh7u4psn43pr"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">Access Secret</label>
                    <input
                      type="text"
                      value={key.accessSecret}
                      onChange={(e) => handleKeyChange(index, "accessSecret", e.target.value)}
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 outline-none transition-shadow font-mono text-sm"
                      placeholder="ex. 6ee85f3f3f254227a1f1b624e443b064"
                    />
                  </div>
                </div>
              </div>
            ))}

            {message.text && (
              <div className={`p-3 rounded-lg text-sm font-medium ${message.type === 'success' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-red-50 text-red-700 border border-red-200'}`}>
                {message.text}
              </div>
            )}

            {syncResult && (
              <div className={`p-3 rounded-lg text-sm font-semibold border ${
                syncResult.type === 'success'
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : syncResult.type === 'warning'
                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                  : 'bg-rose-50 text-rose-800 border-rose-200'
              }`}>
                {syncResult.text}
              </div>
            )}

            <div className="flex flex-wrap gap-3">
              <button
                onClick={handleSave}
                disabled={saving || testing}
                className="w-full sm:w-auto bg-blue-600 text-white font-bold py-2.5 px-6 rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex justify-center items-center gap-2"
              >
                {saving ? "กำลังบันทึก..." : "💾 บันทึกและทดสอบซิงค์ทันที"}
              </button>
              <button
                type="button"
                onClick={runTestSync}
                disabled={testing || saving}
                className="w-full sm:w-auto bg-slate-800 text-white font-bold py-2.5 px-5 rounded-lg hover:bg-slate-900 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex justify-center items-center gap-2"
              >
                {testing ? "กำลังทดสอบเชื่อมต่อ..." : "🔄 ทดสอบและซิงค์คีย์ทันที"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
    </>
  );
}
