"use client";
import React, { useState, useEffect } from 'react';
import { supabase } from '@/lib/supabase';
import { logActivity } from '@/lib/activityLog';
import {
  BANK_PROFILES_SETTING_KEY,
  BankAccountProfile,
  DEFAULT_SLIP_VERIFY_CONFIG,
  inferBankCodeFromText,
  SLIP_CONFIG_SETTING_KEY,
  SlipVerifyConfig,
  SlipVerifyProvider,
  THAI_BANKS,
} from '@/lib/thaiSlip';

export type PosReportCategory = 'minibar' | 'addon' | 'fine' | 'other';

export const REPORT_CATEGORY_LABELS: Record<PosReportCategory, string> = {
  minibar: 'ค่ามินิบาร์',
  addon: 'ค่าส่วนเสริม',
  fine: 'ค่าปรับ',
  other: 'ค่าบริการอื่นๆ',
};

export default function PosSettings() {
  const [loading, setLoading] = useState(true);
  const [bankAccounts, setBankAccounts] = useState<string[]>(['SCB', 'KBANK']);
  const [profiles, setProfiles] = useState<Record<string, BankAccountProfile>>({});
  const [newBankName, setNewBankName] = useState('');
  const [savingProfiles, setSavingProfiles] = useState(false);
  const [profileMsg, setProfileMsg] = useState('');

  const [slipCfg, setSlipCfg] = useState<SlipVerifyConfig>(DEFAULT_SLIP_VERIFY_CONFIG);
  const [showApiKey, setShowApiKey] = useState(false);
  const [savingSlipCfg, setSavingSlipCfg] = useState(false);
  const [slipCfgMsg, setSlipCfgMsg] = useState('');

  useEffect(() => {
    fetchAll();
  }, []);

  const fetchAll = async () => {
    setLoading(true);
    const { data } = await supabase
      .from('system_settings')
      .select('key, value')
      .in('key', ['bank_accounts', BANK_PROFILES_SETTING_KEY, SLIP_CONFIG_SETTING_KEY]);

    let loadedBanks: string[] = ['SCB', 'KBANK'];
    const bankRow = data?.find((r) => r.key === 'bank_accounts');
    if (bankRow?.value && Array.isArray(bankRow.value) && bankRow.value.length > 0) {
      loadedBanks = bankRow.value as string[];
    }
    setBankAccounts(loadedBanks);

    const profRow = data?.find((r) => r.key === BANK_PROFILES_SETTING_KEY);
    const profMap: Record<string, BankAccountProfile> = {};
    if (profRow?.value && Array.isArray(profRow.value)) {
      (profRow.value as BankAccountProfile[]).forEach((p) => {
        if (p?.label) profMap[p.label] = p;
      });
    }
    loadedBanks.forEach((b) => {
      if (!profMap[b]) {
        profMap[b] = {
          label: b,
          bankCode: inferBankCodeFromText(b) || '',
          accountLast4: '',
          accountNameTh: '',
          accountNameEn: '',
          promptPayId: '',
          branch: '',
        };
      }
    });
    setProfiles(profMap);

    const cfgRow = data?.find((r) => r.key === SLIP_CONFIG_SETTING_KEY);
    if (cfgRow?.value && typeof cfgRow.value === 'object') {
      setSlipCfg({ ...DEFAULT_SLIP_VERIFY_CONFIG, ...(cfgRow.value as Partial<SlipVerifyConfig>) });
    }
    setLoading(false);
  };

  const handleAddBank = async () => {
    const bank = newBankName.trim().toUpperCase();
    if (!bank || bankAccounts.includes(bank)) return;
    const next = [...bankAccounts, bank];
    setBankAccounts(next);
    setProfiles((prev) => ({
      ...prev,
      [bank]: {
        label: bank,
        bankCode: inferBankCodeFromText(bank) || '',
        accountLast4: '',
        accountNameTh: '',
        accountNameEn: '',
        promptPayId: '',
        branch: '',
      },
    }));
    setNewBankName('');
    await supabase.from('system_settings').upsert({ key: 'bank_accounts', value: next }, { onConflict: 'key' });
    await logActivity({
      category: 'settings',
      action: 'create',
      target: `บัญชีธนาคาร ${bank}`,
      details: `เพิ่มบัญชีธนาคารสำหรับรับเงินโอน "${bank}"`,
    });
  };

  const handleRemoveBank = async (bank: string) => {
    if (bankAccounts.length <= 1) {
      alert('ต้องมีบัญชีธนาคารอย่างน้อย 1 บัญชี');
      return;
    }
    if (!confirm(`ยืนยันการลบบัญชีธนาคาร "${bank}" หรือไม่?`)) return;
    const next = bankAccounts.filter((b) => b !== bank);
    setBankAccounts(next);
    const nextProfMap = { ...profiles };
    delete nextProfMap[bank];
    setProfiles(nextProfMap);
    await Promise.all([
      supabase.from('system_settings').upsert({ key: 'bank_accounts', value: next }, { onConflict: 'key' }),
      supabase.from('system_settings').upsert(
        { key: BANK_PROFILES_SETTING_KEY, value: next.map((k) => nextProfMap[k]).filter(Boolean) },
        { onConflict: 'key' }
      ),
    ]);
    await logActivity({
      category: 'settings',
      action: 'delete',
      target: `บัญชีธนาคาร ${bank}`,
      details: `ลบบัญชีธนาคารสำหรับรับเงินโอน "${bank}"`,
    });
  };

  const updateProfileField = (label: string, field: keyof BankAccountProfile, value: string) => {
    setProfiles((prev) => ({
      ...prev,
      [label]: {
        ...(prev[label] || {
          label,
          bankCode: inferBankCodeFromText(label) || '',
          accountLast4: '',
          accountNameTh: '',
          accountNameEn: '',
          promptPayId: '',
          branch: '',
        }),
        [field]: value,
      },
    }));
  };

  const handleSaveProfiles = async () => {
    setSavingProfiles(true);
    setProfileMsg('');
    const list = bankAccounts.map((b) => ({
      ...(profiles[b] || {
        label: b,
        bankCode: inferBankCodeFromText(b) || '',
        accountLast4: '',
        accountNameTh: '',
        accountNameEn: '',
      }),
      label: b,
      accountLast4: (profiles[b]?.accountLast4 || '').replace(/\D/g, '').slice(-4),
    }));
    const { error } = await supabase
      .from('system_settings')
      .upsert({ key: BANK_PROFILES_SETTING_KEY, value: list }, { onConflict: 'key' });
    setSavingProfiles(false);
    if (error) {
      alert('บันทึกไม่สำเร็จ: ' + error.message);
    } else {
      setProfileMsg('บันทึกรายละเอียดบัญชีรับโอนเรียบร้อยแล้ว (ใช้จับคู่ตอนสแกนสลิปอัตโนมัติ)');
      await logActivity({
        category: 'settings',
        action: 'update',
        target: 'รายละเอียดบัญชีรับโอน (ตรวจสลิป)',
        details: `อัปเดตข้อมูลจับคู่สลิป ${list.length} บัญชี (${list.map((p) => `${p.label}${p.accountLast4 ? ` …${p.accountLast4}` : ''}`).join(', ')})`,
      });
      setTimeout(() => setProfileMsg(''), 3500);
    }
  };

  const handleSaveSlipConfig = async () => {
    setSavingSlipCfg(true);
    setSlipCfgMsg('');
    const cleaned: SlipVerifyConfig = {
      provider: slipCfg.provider,
      apiKey: slipCfg.apiKey.trim(),
      branchId: (slipCfg.branchId || '').trim(),
      maxSlipAgeHours: Math.max(1, Math.min(720, Number(slipCfg.maxSlipAgeHours) || 24)),
    };
    const { error } = await supabase
      .from('system_settings')
      .upsert({ key: SLIP_CONFIG_SETTING_KEY, value: cleaned }, { onConflict: 'key' });
    setSavingSlipCfg(false);
    if (error) {
      alert('บันทึกไม่สำเร็จ: ' + error.message);
    } else {
      setSlipCfg(cleaned);
      setSlipCfgMsg('บันทึกการตั้งค่าตรวจสลิปเรียบร้อยแล้ว');
      await logActivity({
        category: 'settings',
        action: 'update',
        target: 'ตั้งค่า API ตรวจสลิปธนาคาร',
        details: `ผู้ให้บริการชั้น 2: ${cleaned.provider} | เตือนสลิปเก่าเกิน ${cleaned.maxSlipAgeHours} ชม.`,
      });
      setTimeout(() => setSlipCfgMsg(''), 3500);
    }
  };

  return (
    <div className="space-y-6">
      {/* 1. จัดการบัญชีธนาคารรับโอน + รายละเอียดสำหรับจับคู่ตรวจสลิป */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
        <div className="p-6 border-b border-slate-100 bg-slate-50">
          <h2 className="text-xl font-bold text-slate-800">🏦 บัญชีธนาคารสำหรับรับเงินโอน &amp; ข้อมูลจับคู่สลิป</h2>
          <p className="text-sm text-slate-500 mt-1">
            กรอกเลขท้าย 4 หลัก และชื่อบัญชีเพื่อให้ระบบ <b>เลือกธนาคารให้อัตโนมัติ</b> และ <b>แจ้งเตือนสีแดงหากลูกค้าโอนผิดบัญชี</b> (เว้นว่างไว้แล้วมากรอกทีหลังได้ครับ)
          </p>
        </div>
        <div className="p-6 space-y-5">
          {loading ? (
            <p className="text-sm text-slate-400">กำลังโหลดข้อมูลบัญชีธนาคาร...</p>
          ) : (
            <>
              <div className="space-y-3">
                {bankAccounts.map((bank) => {
                  const p = profiles[bank] || {
                    label: bank,
                    bankCode: inferBankCodeFromText(bank) || '',
                    accountLast4: '',
                    accountNameTh: '',
                    accountNameEn: '',
                    promptPayId: '',
                    branch: '',
                  };
                  return (
                    <div key={bank} className="border border-blue-200 bg-blue-50/30 rounded-2xl p-4 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="px-3 py-1 rounded-xl bg-blue-600 text-white font-black text-sm">
                            🏦 {bank}
                          </span>
                          {p.accountLast4 && (
                            <span className="text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-lg">
                              ✓ พร้อมจับคู่ (…{p.accountLast4})
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveBank(bank)}
                          className="text-xs text-rose-600 hover:bg-rose-50 px-2.5 py-1 rounded-lg font-bold border border-rose-200"
                        >
                          🗑️ ลบบัญชี
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
                        <div>
                          <label className="block font-bold text-slate-600 mb-1">ธนาคาร (รหัส ธปท.)</label>
                          <select
                            value={p.bankCode}
                            onChange={(e) => updateProfileField(bank, 'bankCode', e.target.value)}
                            className="w-full border border-slate-300 bg-white rounded-lg px-2.5 py-1.5 font-semibold"
                          >
                            <option value="">-- เลือกธนาคาร --</option>
                            {THAI_BANKS.map((tb) => (
                              <option key={tb.code} value={tb.code}>
                                {tb.short} ({tb.code}) - {tb.nameTh}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block font-bold text-slate-600 mb-1">เลขบัญชี 4 หลักท้าย</label>
                          <input
                            type="text"
                            inputMode="numeric"
                            maxLength={4}
                            value={p.accountLast4}
                            onChange={(e) => updateProfileField(bank, 'accountLast4', e.target.value.replace(/\D/g, '').slice(0, 4))}
                            placeholder="เช่น 1234"
                            className="w-full border border-slate-300 bg-white rounded-lg px-2.5 py-1.5 font-mono font-bold"
                          />
                        </div>
                        <div>
                          <label className="block font-bold text-slate-600 mb-1">เลข PromptPay (ถ้ามี)</label>
                          <input
                            type="text"
                            value={p.promptPayId || ''}
                            onChange={(e) => updateProfileField(bank, 'promptPayId', e.target.value)}
                            placeholder="เบอร์โทร / เลขนิติบุคคล"
                            className="w-full border border-slate-300 bg-white rounded-lg px-2.5 py-1.5 font-mono"
                          />
                        </div>
                        <div>
                          <label className="block font-bold text-slate-600 mb-1">ชื่อบัญชี (ภาษาไทย)</label>
                          <input
                            type="text"
                            value={p.accountNameTh}
                            onChange={(e) => updateProfileField(bank, 'accountNameTh', e.target.value)}
                            placeholder="เช่น นายสมชาย ใจดี / บจก. เบิร์ด..."
                            className="w-full border border-slate-300 bg-white rounded-lg px-2.5 py-1.5"
                          />
                        </div>
                        <div>
                          <label className="block font-bold text-slate-600 mb-1">ชื่อบัญชี (ภาษาอังกฤษ)</label>
                          <input
                            type="text"
                            value={p.accountNameEn}
                            onChange={(e) => updateProfileField(bank, 'accountNameEn', e.target.value)}
                            placeholder="เช่น SOMCHAI JAIDEE"
                            className="w-full border border-slate-300 bg-white rounded-lg px-2.5 py-1.5"
                          />
                        </div>
                        <div>
                          <label className="block font-bold text-slate-600 mb-1">สาขาที่ผูก (ไม่บังคับ)</label>
                          <input
                            type="text"
                            value={p.branch || ''}
                            onChange={(e) => updateProfileField(bank, 'branch', e.target.value)}
                            placeholder="เช่น ซอย1, ซอย2, ทุกสาขา"
                            className="w-full border border-slate-300 bg-white rounded-lg px-2.5 py-1.5"
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
                <div className="flex gap-2 max-w-md flex-1">
                  <input
                    type="text"
                    value={newBankName}
                    onChange={(e) => setNewBankName(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleAddBank()}
                    placeholder="เพิ่มชื่อย่อบัญชีใหม่ เช่น KTB, BBL, GSB..."
                    className="flex-1 border border-slate-300 rounded-xl px-3.5 py-2 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleAddBank}
                    className="px-4 py-2 bg-slate-800 hover:bg-slate-900 text-white font-bold rounded-xl text-sm shrink-0"
                  >
                    + เพิ่มบัญชี
                  </button>
                </div>
                <button
                  type="button"
                  onClick={handleSaveProfiles}
                  disabled={savingProfiles}
                  className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-black rounded-xl text-sm shadow-sm disabled:opacity-50"
                >
                  {savingProfiles ? 'กำลังบันทึก...' : '💾 บันทึกข้อมูลจับคู่สลิป'}
                </button>
              </div>
              {profileMsg && <p className="text-xs font-bold text-emerald-700">✅ {profileMsg}</p>}
            </>
          )}
        </div>
      </div>

      {/* 2. ตั้งค่า API ตรวจสลิปจริงกับธนาคาร (ชั้น 2 — กรอกทีหลังได้ทุกเมื่อ) */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
        <div className="p-6 border-b border-slate-100 bg-slate-50">
          <h2 className="text-xl font-bold text-slate-800">🔐 ตรวจสลิป QR Code (ชั้น 1 ฟรี + ช่องเสียบ API ธนาคารชั้น 2)</h2>
          <p className="text-sm text-slate-500 mt-1">
            <b>ชั้น 1 เปิดใช้งานอัตโนมัติฟรีแล้ว:</b> ถอด MiniQR มาตรฐาน ธปท., กันสลิปซ้ำ (`transRef`), เทียบธนาคารใน QR และจับคู่บัญชีผู้รับด้วย AI
            <br />
            <b>ชั้น 2 (ไม่บังคับ — กรอกทีหลังได้ทุกเมื่อ):</b> ใส่ API Key ของ SlipOK / EasySlip / Slip2Go เพื่อยืนยันยอดจริงกับระบบธนาคารโดยตรง (กันสลิปตัดต่อ 100%)
          </p>
        </div>
        <div className="p-6 space-y-4 text-sm">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-black text-slate-700 mb-1">
                ผู้ให้บริการตรวจสลิปธนาคาร (ชั้น 2)
              </label>
              <select
                value={slipCfg.provider}
                onChange={(e) => setSlipCfg((prev) => ({ ...prev, provider: e.target.value as SlipVerifyProvider }))}
                className="w-full border border-slate-300 rounded-xl px-3 py-2.5 text-sm font-bold bg-white"
              >
                <option value="none">ปิดไว้ก่อน (ใช้ชั้น 1 ฟรี: QR กันซ้ำ + AI OCR)</option>
                <option value="slipok">SlipOK (ต้องใช้ Branch ID + API Key)</option>
                <option value="easyslip">EasySlip (ใช้ Access Token)</option>
                <option value="slip2go">Slip2Go (ใช้ Secret Key)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-black text-slate-700 mb-1">
                ⏰ แจ้งเตือนเมื่อสลิปเก่าเกิน (ชั่วโมง)
              </label>
              <input
                type="number"
                min={1}
                max={720}
                value={slipCfg.maxSlipAgeHours}
                onChange={(e) => setSlipCfg((prev) => ({ ...prev, maxSlipAgeHours: Number(e.target.value) || 24 }))}
                className="w-full border border-slate-300 rounded-xl px-3 py-2.5 text-sm font-bold text-right"
              />
            </div>
          </div>

          {slipCfg.provider !== 'none' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 rounded-xl bg-indigo-50/50 border border-indigo-200">
              {slipCfg.provider === 'slipok' && (
                <div>
                  <label className="block text-xs font-black text-indigo-900 mb-1">SlipOK Branch ID</label>
                  <input
                    type="text"
                    value={slipCfg.branchId || ''}
                    onChange={(e) => setSlipCfg((prev) => ({ ...prev, branchId: e.target.value }))}
                    placeholder="เช่น 12345"
                    className="w-full border border-indigo-300 bg-white rounded-xl px-3 py-2 text-sm font-mono"
                  />
                </div>
              )}
              <div className={slipCfg.provider === 'slipok' ? '' : 'sm:col-span-2'}>
                <label className="block text-xs font-black text-indigo-900 mb-1">
                  API Key / Secret Token (เก็บไว้กรอกเมื่อสมัครเสร็จได้)
                </label>
                <div className="flex gap-2">
                  <input
                    type={showApiKey ? 'text' : 'password'}
                    value={slipCfg.apiKey}
                    onChange={(e) => setSlipCfg((prev) => ({ ...prev, apiKey: e.target.value }))}
                    placeholder="วาง API Key ที่นี่..."
                    className="flex-1 border border-indigo-300 bg-white rounded-xl px-3 py-2 text-sm font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowApiKey((v) => !v)}
                    className="px-3 py-2 rounded-xl bg-white border border-indigo-200 text-xs font-bold text-indigo-800"
                  >
                    {showApiKey ? '🙈 ซ่อน' : '👁️ ดู'}
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
            {slipCfgMsg ? (
              <span className="text-xs font-bold text-emerald-700">✅ {slipCfgMsg}</span>
            ) : (
              <span className="text-xs text-slate-400">
                สามารถกลับมาเปลี่ยนหรือเพิ่ม API Key ได้ทุกเมื่อโดยไม่ต้องแก้โค้ด (หรือใส่ผ่าน Vercel Env ก็ได้)
              </span>
            )}
            <button
              type="button"
              onClick={handleSaveSlipConfig}
              disabled={savingSlipCfg}
              className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-black rounded-xl text-sm shadow-sm disabled:opacity-50"
            >
              {savingSlipCfg ? 'กำลังบันทึก...' : '💾 บันทึกการตั้งค่าตรวจสลิป'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
