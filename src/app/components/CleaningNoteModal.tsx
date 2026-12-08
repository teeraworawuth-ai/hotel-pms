"use client";

import { useState } from "react";
import { supabase } from "@/lib/supabase";
import { OVERTIME_REASONS, uploadHousekeepingPhoto } from "@/lib/housekeeping";

interface Props {
  roomId: string;
  roomNo: string;
  requirePhotoNotice?: boolean;
  onClose: () => void;
}

// เพิ่มรูป (ย่อขนาดอัตโนมัติ) / หมายเหตุ / ของลืม / เหตุผลเกินเวลา ให้รอบทำความสะอาดที่กำลังทำอยู่
export default function CleaningNoteModal({ roomId, roomNo, requirePhotoNotice = false, onClose }: Props) {
  const [note, setNote] = useState("");
  const [lostFound, setLostFound] = useState("");
  const [overtimeReason, setOvertimeReason] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");

  const handleSave = async () => {
    if (!note.trim() && !lostFound.trim() && !overtimeReason.trim() && files.length === 0) {
      onClose();
      return;
    }
    if (lostFound.trim() && files.length === 0) {
      setMsg("กรุณาแนบรูปถ่ายอย่างน้อย 1 รูป เมื่อพบของลูกค้าลืมไว้");
      return;
    }
    setSaving(true);
    setMsg("");
    try {
      const { data } = await supabase
        .from("housekeeping_logs")
        .select("*")
        .eq("room_id", roomId)
        .eq("status", "cleaning")
        .order("started_at", { ascending: false })
        .limit(1);
      const log: any = data && data[0];
      if (!log) {
        setMsg("ไม่พบรอบทำความสะอาดที่กำลังทำอยู่");
        setSaving(false);
        return;
      }

      const urls: string[] = [...(log.photo_urls || [])];
      for (const f of files) {
        const publicUrl = await uploadHousekeepingPhoto(roomId, f, "clean");
        urls.push(publicUrl);
      }

      const newNote = [log.note, note.trim()].filter(Boolean).join(" / ");
      const newLostFound = [log.lost_found_note, lostFound.trim()].filter(Boolean).join(" / ");
      const newOtReason = overtimeReason.trim() || log.overtime_reason || null;

      const { error } = await supabase
        .from("housekeeping_logs")
        .update({
          photo_urls: urls,
          note: newNote || null,
          lost_found_note: newLostFound || null,
          overtime_reason: newOtReason,
        })
        .eq("id", log.id);

      if (error) {
        // Fallback กรณียังไม่ได้รัน upgrade_housekeeping_v2.sql (รวมข้อความลง note)
        const mergedNote = [
          newNote,
          lostFound.trim() ? `[ของลืม] ${lostFound.trim()}` : "",
          overtimeReason.trim() ? `[เกินเวลา] ${overtimeReason.trim()}` : "",
        ]
          .filter(Boolean)
          .join(" / ");
        const { error: fbErr } = await supabase
          .from("housekeeping_logs")
          .update({ photo_urls: urls, note: mergedNote || null })
          .eq("id", log.id);
        if (fbErr) throw fbErr;
      }
      onClose();
    } catch (e: any) {
      setMsg("บันทึกไม่สำเร็จ: " + (e?.message || "ไม่ทราบสาเหตุ"));
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 z-[100] flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl w-full max-w-sm p-5 space-y-3.5 max-h-[90vh] overflow-y-auto shadow-xl" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-black text-slate-800">🧹 ห้อง {roomNo} • รูป / หมายเหตุ</h3>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700 font-bold px-2 py-0.5 rounded-lg">✕</button>
        </div>

        {requirePhotoNotice && (
          <div className="p-2.5 rounded-xl bg-blue-50 border-2 border-blue-300 text-blue-900 text-xs font-bold leading-snug">
            📷 ระบบเปิดโหมด <b>บังคับถ่ายรูปทุกห้อง</b> — กรุณาถ่าย/แนบรูปอย่างน้อย 1 รูป แล้วกดบันทึก จากนั้นแตะ 2 ครั้งที่การ์ดห้องอีกครั้งเพื่อปิดงานครับ
          </div>
        )}

        <label className="block bg-blue-50/70 border border-blue-200 rounded-xl p-3 cursor-pointer">
          <span className="text-xs font-black text-blue-900 block">📷 ถ่าย / เลือกรูป (ย่อขนาดอัตโนมัติ)</span>
          <input
            type="file"
            accept="image/*"
            multiple
            onChange={e => setFiles(Array.from(e.target.files || []))}
            className="mt-1.5 block w-full text-xs text-slate-600"
          />
          {files.length > 0 && (
            <span className="mt-1 inline-block text-[11px] font-bold text-emerald-700">✓ เลือกแล้ว {files.length} รูป</span>
          )}
        </label>

        <div>
          <label className="block text-xs font-bold text-slate-700 mb-1">📝 หมายเหตุสภาพห้อง / ชำรุด (ถ้ามี)</label>
          <textarea
            value={note}
            onChange={e => setNote(e.target.value)}
            placeholder="เช่น ผ้าปูเปื้อน, หลอดไฟเสีย, แอร์ไม่เย็น..."
            className="w-full border border-slate-200 rounded-xl p-2.5 text-sm outline-none focus:border-blue-500"
            rows={2}
          />
        </div>

        <div>
          <label className="block text-xs font-bold text-amber-800 mb-1">🎒 ของลูกค้าลืมไว้ (Lost &amp; Found — บังคับถ่ายรูป)</label>
          <input
            type="text"
            value={lostFound}
            onChange={e => setLostFound(e.target.value)}
            placeholder="เช่น สายชาร์จ iPhone, แหวน, เสื้อแจ็คเก็ต..."
            className="w-full border border-amber-200 bg-amber-50/40 rounded-xl px-3 py-2 text-sm outline-none focus:border-amber-500"
          />
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-600 mb-1">⏱️ เหตุผลหากทำเกินเวลา (แตะเลือกเร็วๆ)</label>
          <div className="flex flex-wrap gap-1">
            {OVERTIME_REASONS.map(r => (
              <button
                key={r}
                type="button"
                onClick={() => setOvertimeReason(prev => (prev === r ? "" : r))}
                className={`px-2 py-1 rounded-lg text-[11px] font-bold border transition-colors ${
                  overtimeReason === r
                    ? "bg-rose-600 text-white border-rose-600"
                    : "bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100"
                }`}
              >
                {r}
              </button>
            ))}
          </div>
        </div>

        {msg && <p className="text-rose-600 text-xs font-bold bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5">{msg}</p>}

        <div className="flex gap-2 justify-end pt-1">
          <button type="button" onClick={onClose} className="px-4 py-2 rounded-xl font-bold text-slate-600 hover:bg-slate-100 text-sm">ปิด</button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="px-5 py-2 rounded-xl font-black bg-blue-600 hover:bg-blue-700 text-white text-sm disabled:opacity-50 shadow-xs"
          >
            {saving ? "กำลังย่อรูป & บันทึก..." : "บันทึก"}
          </button>
        </div>
      </div>
    </div>
  );
}
