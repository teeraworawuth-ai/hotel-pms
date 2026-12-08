"use client";

import { useEffect, useState } from "react";
import {
  DEFAULT_HOUSEKEEPING_CONFIG,
  fetchHousekeepingConfig,
  HousekeepingConfig,
  saveHousekeepingConfig,
} from "@/lib/housekeeping";
import { logActivity } from "@/lib/activityLog";

export default function HousekeepingSettings() {
  const [cfg, setCfg] = useState<HousekeepingConfig>(DEFAULT_HOUSEKEEPING_CONFIG);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState("");

  useEffect(() => {
    fetchHousekeepingConfig().then((data) => {
      setCfg(data);
      setLoading(false);
    });
  }, []);

  const handleSave = async () => {
    setSaving(true);
    setSavedMsg("");
    const cleaned: HousekeepingConfig = {
      ...cfg,
      defaultLimitMins: Math.max(5, Math.min(180, Number(cfg.defaultLimitMins) || 15)),
      houseLimitMins: Math.max(5, Math.min(240, Number(cfg.houseLimitMins) || 30)),
      retentionDays: Math.max(30, Math.min(365, Number(cfg.retentionDays) || 90)),
    };
    const ok = await saveHousekeepingConfig(cleaned);
    setSaving(false);
    if (ok) {
      setCfg(cleaned);
      setSavedMsg("บันทึกการตั้งค่าแม่บ้านเรียบร้อยแล้ว");
      await logActivity({
        category: "settings",
        action: "update",
        target: "ตั้งค่าระบบแม่บ้าน",
        details: `เกณฑ์ปกติ ${cleaned.defaultLimitMins} น. | บ้าน ${cleaned.houseLimitMins} น. | เก็บประวัติ ${cleaned.retentionDays} วัน | บังคับถ่ายรูปทุกห้อง: ${cleaned.requirePhotoAllRooms ? "เปิด" : "ปิด"}`,
      });
      setTimeout(() => setSavedMsg(""), 3000);
    } else {
      alert("บันทึกไม่สำเร็จ กรุณาลองใหม่");
    }
  };

  if (loading) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-slate-400">
        กำลังโหลดการตั้งค่าแม่บ้าน...
      </div>
    );
  }

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
      <div className="p-6 border-b border-slate-100 bg-slate-50">
        <h2 className="text-xl font-bold text-slate-800 flex items-center gap-2">
          <span>🧹</span>
          <span>ตั้งค่าระบบแม่บ้าน &amp; การถ่ายรูปหลักฐาน</span>
        </h2>
        <p className="text-sm text-slate-500 mt-1">
          ปรับเกณฑ์เวลาทำความสะอาด ระยะเวลาเก็บรายงาน และเปิด/ปิดการบังคับถ่ายรูปหลังทำเสร็จทุกห้อง
        </p>
      </div>

      <div className="p-6 space-y-6">
        {/* สวิตช์บังคับถ่ายรูปทุกห้อง */}
        <div
          className={`p-4 rounded-2xl border-2 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-colors ${
            cfg.requirePhotoAllRooms
              ? "bg-blue-50 border-blue-400"
              : "bg-slate-50 border-slate-200"
          }`}
        >
          <div className="space-y-1">
            <div className="font-black text-slate-900 flex items-center gap-2 text-base">
              <span>📷 บังคับถ่ายรูปหลังทำความสะอาดเสร็จ &ldquo;ทุกห้อง&rdquo;</span>
              <span
                className={`text-[11px] px-2 py-0.5 rounded-full font-black ${
                  cfg.requirePhotoAllRooms
                    ? "bg-blue-600 text-white"
                    : "bg-slate-200 text-slate-600"
                }`}
              >
                {cfg.requirePhotoAllRooms ? "เปิดใช้งาน" : "ปิดอยู่ (เฉพาะมีปัญหา)"}
              </span>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              • <b>ปิดอยู่ (แนะนำช่วงเริ่มต้น):</b> แม่บ้านแตะ 2 ครั้งจบงานได้ทันที บังคับถ่ายรูปเฉพาะตอน <b>พบของเสียหาย / ของหาย / ของลูกค้าลืม</b>
              <br />• <b>เปิดใช้งาน:</b> ก่อนแม่บ้านจะกดทำห้องเสร็จ (ทั้งห้องเช็คเอาท์และระหว่างพัก) ระบบจะตรวจว่าแนบรูปถ่ายอย่างน้อย 1 รูปแล้วหรือยัง (ย่อขนาดอัตโนมัติ)
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              setCfg((prev) => ({
                ...prev,
                requirePhotoAllRooms: !prev.requirePhotoAllRooms,
              }))
            }
            className={`relative inline-flex h-8 w-16 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
              cfg.requirePhotoAllRooms ? "bg-blue-600" : "bg-slate-300"
            }`}
            aria-label="สลับโหมดบังคับถ่ายรูปทุกห้อง"
          >
            <span
              className={`inline-block h-6 w-6 transform rounded-full bg-white shadow transition-transform ${
                cfg.requirePhotoAllRooms ? "translate-x-9" : "translate-x-1"
              }`}
            />
          </button>
        </div>

        {/* เกณฑ์เวลาและอายุเก็บข้อมูล */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="p-4 rounded-xl border border-slate-200 bg-white space-y-1.5">
            <label className="block text-xs font-black text-slate-700">
              ⏱️ เกณฑ์เวลาห้องปกติ (นาที)
            </label>
            <input
              type="number"
              min={5}
              max={180}
              value={cfg.defaultLimitMins}
              onChange={(e) =>
                setCfg((prev) => ({ ...prev, defaultLimitMins: Number(e.target.value) || 0 }))
              }
              className="w-full border border-slate-300 rounded-xl px-3 py-2 text-lg font-black text-slate-900 text-right"
            />
            <p className="text-[11px] text-slate-400">เตียงเดี่ยว / เตียงคู่ (ค่าเริ่มต้น 15 นาที)</p>
          </div>

          <div className="p-4 rounded-xl border border-indigo-200 bg-indigo-50/30 space-y-1.5">
            <label className="block text-xs font-black text-indigo-900">
              🏠 เกณฑ์เวลาประเภท &ldquo;บ้าน&rdquo; (นาที)
            </label>
            <input
              type="number"
              min={5}
              max={240}
              value={cfg.houseLimitMins}
              onChange={(e) =>
                setCfg((prev) => ({ ...prev, houseLimitMins: Number(e.target.value) || 0 }))
              }
              className="w-full border border-indigo-300 rounded-xl px-3 py-2 text-lg font-black text-indigo-900 text-right bg-white"
            />
            <p className="text-[11px] text-slate-500">ห้องที่ตั้งประเภทหลักเป็น &ldquo;บ้าน&rdquo; (ค่าเริ่มต้น 30 นาที)</p>
          </div>

          <div className="p-4 rounded-xl border border-slate-200 bg-white space-y-1.5">
            <label className="block text-xs font-black text-slate-700">
              🗄️ เก็บประวัติ &amp; รูปถ่าย (วัน)
            </label>
            <input
              type="number"
              min={30}
              max={365}
              value={cfg.retentionDays}
              onChange={(e) =>
                setCfg((prev) => ({ ...prev, retentionDays: Number(e.target.value) || 0 }))
              }
              className="w-full border border-slate-300 rounded-xl px-3 py-2 text-lg font-black text-slate-900 text-right"
            />
            <p className="text-[11px] text-slate-400">ลบอัตโนมัติเมื่อเกินกำหนด (90 วัน = 3 เดือน)</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
          {savedMsg ? (
            <span className="text-sm font-bold text-emerald-700">✅ {savedMsg}</span>
          ) : (
            <span className="text-xs text-slate-400">
              รูปถ่ายทุกใบจะถูกย่อขนาดอัตโนมัติ (กว้างสุด 1,280px) ก่อนอัปโหลดเพื่อประหยัดพื้นที่
            </span>
          )}
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="px-6 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-black text-sm shadow-sm disabled:opacity-50 cursor-pointer"
          >
            {saving ? "กำลังบันทึก..." : "💾 บันทึกการตั้งค่า"}
          </button>
        </div>
      </div>
    </div>
  );
}
