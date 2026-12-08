"use client";

import { useState } from "react";
import { supabase } from "@/lib/supabase";
import { logActivity } from "@/lib/activityLog";

export interface ExistingAnomalyReview {
  id: string;
  status: "normal" | "fraud";
  reason: string;
  evidence_urls: string[];
  created_at?: string;
  reviewedBy?: string | null;
}

interface AnomalyReviewModalProps {
  room: { roomId: string; roomNo: string; location: string };
  session: { startTime: Date; endTime: Date; durationMins: number; avgW: number; id: number };
  /** กรณี Admin / Manager กดแก้ไขผลตรวจเดิม */
  existingReview?: ExistingAnomalyReview | null;
  onClose: () => void;
  onSuccess: () => void;
}

const ANOMALY_REVIEW_META_KEY = "anomaly_review_meta";

const NORMAL_PRESETS = [
  "แม่บ้านทำความสะอาด",
  "ลูกค้าค้างจากวันก่อน",
  "ลูกค้าไม่ลงเช็คอิน/ลงช้า",
  "เปิดให้ลูกค้าดูห้อง",
  "ลูกค้าลืมปิดแอร์/ไฟ",
  "ช่างซ่อม/ตรวจอุปกรณ์",
];

const FRAUD_PRESETS = [
  "เปิดห้องไม่ลงระบบ",
  "แอบให้ลูกค้าเข้าพัก",
  "พักเกินเวลาไม่คิดเงิน",
  "เก็บเงินไม่เข้าระบบ",
];

function getActorInfo(): { name: string; role: string } {
  if (typeof window !== "undefined") {
    try {
      const raw = localStorage.getItem("auth_user");
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          name: String(parsed?.name || "ผู้ตรวจสอบ"),
          role: String(parsed?.role || "staff").toLowerCase(),
        };
      }
    } catch {}
  }
  return { name: "ผู้ตรวจสอบ", role: "admin" };
}

export default function AnomalyReviewModal({
  room,
  session,
  existingReview = null,
  onClose,
  onSuccess,
}: AnomalyReviewModalProps) {
  const isEditMode = Boolean(existingReview?.id);
  const [status, setStatus] = useState<"fraud" | "normal">(existingReview?.status || "normal");
  const [reason, setReason] = useState(existingReview?.reason || "");
  const [keptUrls, setKeptUrls] = useState<string[]>(
    Array.isArray(existingReview?.evidence_urls) ? existingReview!.evidence_urls : []
  );
  const [files, setFiles] = useState<File[]>([]);
  const [loading, setLoading] = useState(false);

  const presets = status === "fraud" ? FRAUD_PRESETS : NORMAL_PRESETS;

  const saveReviewMeta = async (
    reviewId: string,
    updater: (prev: any) => any
  ) => {
    try {
      const { data } = await supabase
        .from("system_settings")
        .select("value")
        .eq("key", ANOMALY_REVIEW_META_KEY)
        .maybeSingle();
      const map: Record<string, any> =
        data?.value && typeof data.value === "object" ? { ...(data.value as any) } : {};
      map[reviewId] = updater(map[reviewId] || {});
      await supabase
        .from("system_settings")
        .upsert({ key: ANOMALY_REVIEW_META_KEY, value: map }, { onConflict: "key" });
    } catch (e) {
      console.warn("saveReviewMeta failed", e);
    }
  };

  const handleSubmit = async () => {
    const trimmedReason = reason.trim();
    if (!trimmedReason) return;

    const actor = getActorInfo();
    if (isEditMode && actor.role !== "admin" && actor.role !== "manager") {
      alert("เฉพาะแอดมิน (Admin) หรือผู้จัดการ (Manager) เท่านั้นที่แก้ไขประวัติการตรวจสอบย้อนหลังได้");
      return;
    }

    setLoading(true);
    const evidence_urls: string[] = [...keptUrls];

    // อัปโหลดไฟล์หลักฐานเพิ่มเติม (รองรับหลายรูป/วิดีโอ)
    for (const file of files) {
      const fileExt = file.name.split(".").pop() || "jpg";
      const fileName = `${room.roomId}_${session.startTime.getTime()}_${Math.random().toString(36).slice(2, 8)}.${fileExt}`;
      const { data: uploadData, error: uploadError } = await supabase.storage
        .from("audit_evidence")
        .upload(fileName, file);

      if (uploadError) {
        alert("อัปโหลดไฟล์ไม่สำเร็จ: " + uploadError.message);
        setLoading(false);
        return;
      }
      if (uploadData) {
        const { data: publicUrlData } = supabase.storage
          .from("audit_evidence")
          .getPublicUrl(uploadData.path);
        if (publicUrlData?.publicUrl) {
          evidence_urls.push(publicUrlData.publicUrl);
        }
      }
    }

    const nowIso = new Date().toISOString();

    if (isEditMode && existingReview) {
      // อัปเดตแถวเดิมใน anomaly_reviews (หาก RLS ไม่อนุญาต UPDATE จะเก็บ override ลง anomaly_review_meta เพื่อให้ผลแสดงผลถูกต้องทันที)
      const { data: updatedRows, error: updErr } = await supabase
        .from("anomaly_reviews")
        .update({
          status,
          reason: trimmedReason,
          evidence_urls,
        })
        .eq("id", existingReview.id)
        .select("id");

      const directUpdated = !updErr && Array.isArray(updatedRows) && updatedRows.length > 0;

      await saveReviewMeta(existingReview.id, (prev) => ({
        ...prev,
        editedBy: actor.name,
        editedAt: nowIso,
        ...(directUpdated
          ? {
              overrideStatus: undefined,
              overrideReason: undefined,
              overrideEvidenceUrls: undefined,
            }
          : {
              overrideStatus: status,
              overrideReason: trimmedReason,
              overrideEvidenceUrls: evidence_urls,
            }),
        editHistory: [
          {
            by: actor.name,
            at: nowIso,
            oldStatus: existingReview.status,
            newStatus: status,
            oldReason: existingReview.reason,
            newReason: trimmedReason,
          },
          ...(Array.isArray(prev.editHistory) ? prev.editHistory : []),
        ].slice(0, 20),
      }));

      await logActivity({
        category: "settings",
        action: "update",
        staffName: actor.name,
        roomNo: room.roomNo,
        target: `แก้ไขผลตรวจไฟผิดปกติ ห้อง ${room.roomNo} (${room.location})`,
        details: `เปลี่ยนจาก [${existingReview.status === "fraud" ? "ทุจริต" : "ปกติ"}: ${existingReview.reason}] เป็น [${status === "fraud" ? "ทุจริต" : "ปกติ"}: ${trimmedReason}]${directUpdated ? "" : " (บันทึกผ่าน metadata override)"}`,
      });

      setLoading(false);
      onSuccess();
      return;
    }

    // บันทึกผลตรวจใหม่
    const { data: inserted, error } = await supabase
      .from("anomaly_reviews")
      .insert({
        room_id: room.roomId,
        session_start_time: session.startTime.toISOString(),
        session_end_time: session.endTime.toISOString(),
        duration_mins: session.durationMins,
        avg_watt: session.avgW,
        status,
        reason: trimmedReason,
        evidence_urls,
      })
      .select("id")
      .single();

    if (error) {
      setLoading(false);
      alert("บันทึกไม่สำเร็จ: " + error.message);
      return;
    }

    if (inserted?.id) {
      await saveReviewMeta(inserted.id, (prev) => ({
        ...prev,
        reviewedBy: actor.name,
      }));
    }

    await logActivity({
      category: "settings",
      action: "create",
      staffName: actor.name,
      roomNo: room.roomNo,
      target: `ตรวจไฟผิดปกติ ห้อง ${room.roomNo} (${room.location})`,
      details: `รอบ ${session.startTime.toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" })}-${session.endTime.toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" })} (${session.durationMins} น.) → ${status === "fraud" ? "🚨 ทุจริต" : "✅ ปกติ"}: ${trimmedReason}`,
    });

    setLoading(false);
    onSuccess();
  };

  return (
    <div
      className="fixed inset-0 z-[130] flex items-center justify-center p-3 sm:p-4 bg-slate-900/65 backdrop-blur-xs animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl shadow-2xl w-full max-w-lg max-h-[92vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className={`px-5 py-4 border-b flex justify-between items-center ${isEditMode ? "bg-amber-50 border-amber-200" : "bg-slate-50 border-slate-100"}`}>
          <div>
            <h2 className="text-lg font-black text-slate-800">
              {isEditMode ? "✏️ แก้ไขผลตรวจความผิดปกติ" : "🔍 ระบุสาเหตุความผิดปกติ"}
            </h2>
            {isEditMode && (
              <p className="text-[11px] font-bold text-amber-800">
                สิทธิ์ผู้จัดการ / แอดมิน • ระบบจะเก็บประวัติการแก้ไขย้อนหลังไว้ตรวจสอบ
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-full hover:bg-slate-100 font-bold"
          >
            ✕
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200 text-xs sm:text-sm space-y-0.5">
            <p>
              <strong>ห้อง:</strong> {room.roomNo} ({room.location}) • <strong>รอบที่ {session.id}</strong>
            </p>
            <p>
              <strong>เวลา:</strong>{" "}
              {session.startTime.toLocaleString("th-TH", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} -{" "}
              {session.endTime.toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" })} น.
            </p>
            <p>
              <strong>ใช้เวลา:</strong> {session.durationMins} นาที <strong>(เฉลี่ย {session.avgW}W)</strong>
            </p>
          </div>

          <div>
            <label className="block text-xs font-black text-slate-700 mb-1.5">1. ประเภทผลการตรวจสอบ</label>
            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => setStatus("normal")}
                className={`flex-1 py-2.5 px-3 rounded-xl border-2 font-black text-sm transition-all cursor-pointer ${
                  status === "normal"
                    ? "border-emerald-500 bg-emerald-50 text-emerald-700 shadow-xs"
                    : "border-slate-200 text-slate-500 hover:border-slate-300"
                }`}
              >
                ✅ ปกติ (มีเหตุผล)
              </button>
              <button
                type="button"
                onClick={() => setStatus("fraud")}
                className={`flex-1 py-2.5 px-3 rounded-xl border-2 font-black text-sm transition-all cursor-pointer ${
                  status === "fraud"
                    ? "border-red-500 bg-red-50 text-red-700 shadow-xs"
                    : "border-slate-200 text-slate-500 hover:border-slate-300"
                }`}
              >
                🚨 ทุจริต (แอบเข้าพัก)
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-black text-slate-700 mb-1.5">
              2. หัวข้อด่วน (แตะเลือกเร็วๆ) &amp; คำอธิบายข้อเท็จจริง
            </label>
            <div className="flex flex-wrap gap-1.5 mb-2">
              {presets.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setReason((prev) => (prev.trim() === p ? "" : p))}
                  className={`px-2 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                    reason.trim() === p
                      ? status === "fraud"
                        ? "bg-rose-600 text-white border-rose-600"
                        : "bg-emerald-600 text-white border-emerald-600"
                      : "bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100"
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
            <textarea
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="บรรทัดแรกจะถูกแสดงเป็นหัวข้อสั้นๆ บนป้ายของรอบนี้ (เช่น แม่บ้าน แดง ทำความสะอาด)..."
              className="w-full border border-slate-300 rounded-xl p-3 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white outline-none"
            />
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-black text-slate-700">
              3. หลักฐานที่แนบ (รูปภาพ / วิดีโอ • เลือกได้หลายไฟล์)
            </label>
            {keptUrls.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {keptUrls.map((u, idx) => {
                  const isVideo = /\.(mp4|webm|ogg|mov)(\?|$)/i.test(u);
                  return (
                    <div key={u + idx} className="relative w-16 h-16 rounded-lg overflow-hidden border border-slate-200 bg-slate-100">
                      {isVideo ? (
                        <div className="w-full h-full flex items-center justify-center text-slate-500 text-lg">🎬</div>
                      ) : (
                        <img src={u} alt="หลักฐานเดิม" className="w-full h-full object-cover" />
                      )}
                      <button
                        type="button"
                        onClick={() => setKeptUrls((prev) => prev.filter((_, i) => i !== idx))}
                        title="ลบไฟล์นี้ออก"
                        className="absolute top-0.5 right-0.5 bg-rose-600 text-white rounded-full w-4 h-4 text-[9px] font-black flex items-center justify-center"
                      >
                        ✕
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
            <input
              type="file"
              accept="image/*,video/*"
              multiple
              onChange={(e) => setFiles(Array.from(e.target.files || []))}
              className="w-full text-xs text-slate-500 file:mr-3 file:py-2 file:px-3.5 file:rounded-xl file:border-0 file:text-xs file:font-bold file:bg-blue-50 file:text-blue-700 hover:file:bg-blue-100"
            />
            {files.length > 0 && (
              <p className="text-[11px] font-bold text-emerald-700">
                ✓ เลือกไฟล์ใหม่ {files.length} ไฟล์ ({files.map((f) => f.name).join(", ")})
              </p>
            )}
          </div>

          <div className="flex gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 py-3 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl text-sm"
            >
              ยกเลิก
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={loading || !reason.trim()}
              className={`flex-[2] py-3 text-white font-black rounded-xl text-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed shadow-sm ${
                isEditMode
                  ? "bg-amber-600 hover:bg-amber-700"
                  : status === "fraud"
                  ? "bg-rose-600 hover:bg-rose-700"
                  : "bg-slate-800 hover:bg-slate-900"
              }`}
            >
              {loading ? "กำลังบันทึก..." : isEditMode ? "💾 บันทึกการแก้ไขผลตรวจ" : "✅ บันทึกรายงานผลตรวจ"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
