"use client";

import { useState } from "react";
import { supabase } from "@/lib/supabase";
import {
  DEFAULT_DAMAGE_PRESETS,
  getLoggedInStaffName,
  RoomInspection,
  RoomInspectionIssueItem,
  uploadHousekeepingPhoto,
} from "@/lib/housekeeping";

interface Props {
  inspection: RoomInspection;
  staffName?: string | null;
  onClose: () => void;
  onSaved: () => void;
}

/**
 * หน้าต่างแม่บ้านตรวจห้องก่อนเช็คเอาท์ (Pre-Checkout Inspection)
 * - แยกบันทึก "ผู้ตรวจห้อง (inspector_name)" ออกจาก "ผู้ทำความสะอาด (staff_name)"
 * - ตรวจเสร็จแล้วห้องยังไม่จำเป็นต้องเริ่มทำความสะอาดทันที (คนอื่นมาทำต่อได้)
 * - กรณีพบของเสียหาย / ของหาย / ของลืม: บังคับแนบรูปหลักฐานอย่างน้อย 1 รูป (ย่อขนาดอัตโนมัติ)
 */
export default function RoomInspectionModal({ inspection, staffName, onClose, onSaved }: Props) {
  const [mode, setMode] = useState<"choose" | "issue">("choose");
  const [selectedItems, setSelectedItems] = useState<RoomInspectionIssueItem[]>([]);
  const [customLabel, setCustomLabel] = useState("");
  const [customAmount, setCustomAmount] = useState<number | "">("");
  const [note, setNote] = useState("");
  const [lostFound, setLostFound] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const inspector = getLoggedInStaffName(staffName) || "แม่บ้าน";
  const totalDamage = selectedItems.reduce((s, it) => s + (Number(it.amount) || 0), 0);

  const togglePreset = (label: string, defaultAmount: number) => {
    setSelectedItems(prev => {
      const exists = prev.some(i => i.label === label);
      if (exists) return prev.filter(i => i.label !== label);
      return [...prev, { label, amount: defaultAmount }];
    });
  };

  const updateItemAmount = (idx: number, amount: number) => {
    setSelectedItems(prev => prev.map((it, i) => (i === idx ? { ...it, amount: Math.max(0, amount) } : it)));
  };

  const addCustomItem = () => {
    const lbl = customLabel.trim();
    const amt = Number(customAmount) || 0;
    if (!lbl) return;
    setSelectedItems(prev => [...prev, { label: lbl, amount: Math.max(0, amt) }]);
    setCustomLabel("");
    setCustomAmount("");
  };

  const handleSubmitOk = async () => {
    setSaving(true);
    setError("");
    try {
      const urls: string[] = [...(inspection.photo_urls || [])];
      for (const f of files) {
        urls.push(await uploadHousekeepingPhoto(inspection.room_id, f, "inspect"));
      }
      if (lostFound.trim() && urls.length === 0) {
        setError("พบของลูกค้าลืมไว้ กรุณาแนบรูปถ่ายอย่างน้อย 1 รูป");
        setSaving(false);
        return;
      }
      const { error: upErr } = await supabase
        .from("room_inspections")
        .update({
          status: "ok",
          inspector_name: inspector,
          inspected_at: new Date().toISOString(),
          issue_items: [],
          damage_amount: 0,
          note: note.trim() || null,
          lost_found_note: lostFound.trim() || null,
          photo_urls: urls,
        })
        .eq("id", inspection.id);
      if (upErr) throw upErr;
      onSaved();
    } catch (e: any) {
      setError("บันทึกไม่สำเร็จ: " + (e?.message || "ไม่ทราบสาเหตุ"));
      setSaving(false);
    }
  };

  const handleSubmitIssue = async () => {
    if (selectedItems.length === 0 && !note.trim() && !lostFound.trim()) {
      setError("กรุณาเลือกรายการเสียหาย หรือกรอกหมายเหตุปัญหาที่พบ");
      return;
    }
    const existingCount = (inspection.photo_urls || []).length;
    if (files.length === 0 && existingCount === 0) {
      setError("บังคับถ่าย/แนบรูปหลักฐานอย่างน้อย 1 รูป เมื่อพบปัญหาหรือค่าเสียหาย");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const urls: string[] = [...(inspection.photo_urls || [])];
      for (const f of files) {
        urls.push(await uploadHousekeepingPhoto(inspection.room_id, f, "damage"));
      }
      const { error: upErr } = await supabase
        .from("room_inspections")
        .update({
          status: "issue",
          inspector_name: inspector,
          inspected_at: new Date().toISOString(),
          issue_items: selectedItems,
          damage_amount: totalDamage,
          note: note.trim() || null,
          lost_found_note: lostFound.trim() || null,
          photo_urls: urls,
        })
        .eq("id", inspection.id);
      if (upErr) throw upErr;
      onSaved();
    } catch (e: any) {
      setError("บันทึกไม่สำเร็จ: " + (e?.message || "ไม่ทราบสาเหตุ"));
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/70 backdrop-blur-xs z-[110] flex items-center justify-center p-3 sm:p-4" onClick={onClose}>
      <div
        className="bg-white rounded-2xl w-full max-w-md max-h-[92vh] overflow-y-auto shadow-2xl border border-purple-200"
        onClick={e => e.stopPropagation()}
      >
        <div className="px-5 py-4 bg-purple-700 text-white flex items-center justify-between rounded-t-2xl">
          <div>
            <div className="text-[11px] font-bold text-purple-200 uppercase tracking-wide">
              ด่านตรวจห้องก่อนเช็คเอาท์
            </div>
            <h3 className="text-xl font-black leading-tight">
              🔍 ห้อง {inspection.room_no} {inspection.location ? `(${inspection.location})` : ""}
            </h3>
          </div>
          <button type="button" onClick={onClose} className="px-2.5 py-1 rounded-full bg-white/20 hover:bg-white/30 font-bold text-sm">
            ✕
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="flex items-center justify-between text-xs bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-slate-600">
            <span>ผู้ตรวจ: <b className="text-slate-900">{inspector}</b></span>
            <span>เรียกเมื่อ: <b>{new Date(inspection.requested_at).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" })} น.</b></span>
          </div>

          <p className="text-[11px] text-slate-500 bg-blue-50/70 border border-blue-100 rounded-lg px-2.5 py-1.5">
            💡 ระบบบันทึกชื่อ <b>ผู้ตรวจ</b> แยกจาก <b>ผู้ทำความสะอาด</b> — ตรวจส่งผลเสร็จแล้วให้คนอื่นเข้าทำห้องภายหลังได้ครับ
          </p>

          {mode === "choose" ? (
            <div className="space-y-3">
              <button
                type="button"
                disabled={saving}
                onClick={handleSubmitOk}
                className="w-full py-4 px-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-lg shadow-lg shadow-emerald-600/20 active:scale-98 transition-all disabled:opacity-50"
              >
                {saving ? "กำลังบันทึก..." : "✅ ห้องปกติ / ของครบ (ไม่มีปัญหา)"}
              </button>

              <button
                type="button"
                disabled={saving}
                onClick={() => { setError(""); setMode("issue"); }}
                className="w-full py-3.5 px-4 rounded-2xl bg-rose-50 hover:bg-rose-100 text-rose-700 border-2 border-rose-300 font-black text-base active:scale-98 transition-all"
              >
                🚨 พบของเสียหาย / ของหาย / ต้องเรียกเก็บเงิน
              </button>

              <div className="pt-2 border-t border-slate-100 space-y-2">
                <label className="block text-xs font-bold text-amber-800">
                  🎒 พบของลูกค้าลืมไว้ (ถ้าไม่มีให้เว้นว่าง)
                </label>
                <input
                  type="text"
                  value={lostFound}
                  onChange={e => setLostFound(e.target.value)}
                  placeholder="เช่น สายชาร์จ, แว่นตา (ถ้ากรอกต้องแนบรูปด้วย)"
                  className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs outline-none focus:border-amber-500"
                />
                {lostFound.trim() && (
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    onChange={e => setFiles(Array.from(e.target.files || []))}
                    className="block w-full text-xs text-slate-600"
                  />
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-3.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black text-rose-700">1. แตะเลือกรายการที่เสียหาย / ของหาย</span>
                <button
                  type="button"
                  onClick={() => { setMode("choose"); setError(""); }}
                  className="text-xs font-bold text-slate-500 hover:text-slate-800 underline"
                >
                  ◀ กลับ
                </button>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {DEFAULT_DAMAGE_PRESETS.map(p => {
                  const active = selectedItems.some(i => i.label === p.label);
                  return (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => togglePreset(p.label, p.defaultAmount)}
                      className={`px-2.5 py-1.5 rounded-xl text-xs font-bold border transition-all ${
                        active
                          ? "bg-rose-600 text-white border-rose-600 shadow-xs"
                          : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-rose-50 hover:border-rose-300"
                      }`}
                    >
                      {active ? "✓ " : "+ "}{p.label} (฿{p.defaultAmount})
                    </button>
                  );
                })}
              </div>

              {/* เพิ่มรายการเอง */}
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={customLabel}
                  onChange={e => setCustomLabel(e.target.value)}
                  placeholder="รายการอื่นๆ เช่น กระจกร้าว..."
                  className="flex-1 min-w-0 border border-slate-200 rounded-xl px-2.5 py-1.5 text-xs"
                />
                <input
                  type="number"
                  min={0}
                  value={customAmount}
                  onChange={e => setCustomAmount(e.target.value === "" ? "" : Number(e.target.value))}
                  placeholder="บาท"
                  className="w-20 border border-slate-200 rounded-xl px-2 py-1.5 text-xs text-right font-bold"
                />
                <button
                  type="button"
                  onClick={addCustomItem}
                  className="px-3 py-1.5 rounded-xl bg-slate-800 text-white text-xs font-bold shrink-0"
                >
                  เพิ่ม
                </button>
              </div>

              {/* รายการที่เลือก (แก้จำนวนเงินได้) */}
              {selectedItems.length > 0 && (
                <div className="bg-rose-50/70 border border-rose-200 rounded-xl p-2.5 space-y-1.5">
                  {selectedItems.map((it, idx) => (
                    <div key={`${it.label}-${idx}`} className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-bold text-slate-800 truncate">{it.label}</span>
                      <div className="flex items-center gap-1 shrink-0">
                        <span className="text-slate-500">฿</span>
                        <input
                          type="number"
                          min={0}
                          value={it.amount}
                          onChange={e => updateItemAmount(idx, Number(e.target.value) || 0)}
                          className="w-20 border border-rose-300 bg-white rounded-lg px-1.5 py-0.5 text-right font-black text-rose-700"
                        />
                        <button
                          type="button"
                          onClick={() => setSelectedItems(prev => prev.filter((_, i) => i !== idx))}
                          className="text-rose-500 font-bold px-1"
                        >
                          ✕
                        </button>
                      </div>
                    </div>
                  ))}
                  <div className="pt-1.5 border-t border-rose-200 flex justify-between items-center text-sm font-black text-rose-700">
                    <span>ยอดค่าเสียหายรวมที่เสนอเก็บ</span>
                    <span>฿{totalDamage.toLocaleString()}</span>
                  </div>
                </div>
              )}

              {/* บังคับแนบรูปหลักฐาน */}
              <label className="block bg-rose-50 border-2 border-dashed border-rose-300 rounded-xl p-3 cursor-pointer">
                <span className="text-xs font-black text-rose-800 block">
                  📷 2. ถ่าย / แนบรูปหลักฐาน (บังคับอย่างน้อย 1 รูป • ย่อขนาดอัตโนมัติ)
                </span>
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={e => setFiles(Array.from(e.target.files || []))}
                  className="mt-1.5 block w-full text-xs text-slate-600"
                />
                {files.length > 0 && (
                  <span className="mt-1 inline-block text-[11px] font-bold text-emerald-700">
                    ✓ เลือกแล้ว {files.length} รูป
                  </span>
                )}
              </label>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">📝 รายละเอียดเพิ่มเติม</label>
                <textarea
                  value={note}
                  onChange={e => setNote(e.target.value)}
                  rows={2}
                  placeholder="อธิบายตำแหน่งหรือสภาพความเสียหาย..."
                  className="w-full border border-slate-200 rounded-xl p-2.5 text-xs outline-none focus:border-rose-400"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-amber-800 mb-1">🎒 ของลูกค้าลืมไว้ (ถ้ามี)</label>
                <input
                  type="text"
                  value={lostFound}
                  onChange={e => setLostFound(e.target.value)}
                  placeholder="เช่น โทรศัพท์, กุญแจรถ..."
                  className="w-full border border-amber-200 bg-amber-50/40 rounded-xl px-3 py-1.5 text-xs"
                />
              </div>

              <button
                type="button"
                disabled={saving}
                onClick={handleSubmitIssue}
                className="w-full py-3.5 rounded-2xl bg-rose-600 hover:bg-rose-700 text-white font-black text-base shadow-lg shadow-rose-600/20 disabled:opacity-50"
              >
                {saving ? "กำลังย่อรูป & ส่งผลตรวจ..." : `📤 ส่งรายงานปัญหาให้ฟรอนต์ (฿${totalDamage.toLocaleString()})`}
              </button>
            </div>
          )}

          {error && (
            <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold">
              ⚠️ {error}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
