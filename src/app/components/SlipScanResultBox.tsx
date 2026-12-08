"use client";

import React from "react";
import { supabase } from "@/lib/supabase";
import { compressImageFile } from "@/lib/housekeeping";
import {
  decodeQrFromImageFile,
  SlipScanResult,
  USED_SLIP_REFS_SETTING_KEY,
  UsedSlipRecord,
} from "@/lib/thaiSlip";

/** อ่าน QR Code ในเบราว์เซอร์ + ย่อรูปถ้าใหญ่เกิน 2 MB + ส่งตรวจที่ /api/ocr-slip */
export async function scanSlipFile(file: File): Promise<SlipScanResult> {
  // 1. ถอดรหัส QR Code จากภาพต้นฉบับก่อน (ความคมชัดสูงสุด)
  const qrPayload = await decodeQrFromImageFile(file);

  // 2. ย่อรูปเฉพาะถ้าไฟล์ใหญ่กว่า 2 MB เพื่อให้ส่งขึ้น server ไวขึ้น
  let uploadBlob: Blob = file;
  let uploadName = file.name || "slip.jpg";
  if (file.size > 2 * 1024 * 1024) {
    const comp = await compressImageFile(file, 1600, 0.82);
    uploadBlob = comp.blob;
    uploadName = `slip.${comp.ext}`;
  }

  const formData = new FormData();
  formData.append("slip", uploadBlob, uploadName);
  if (qrPayload) formData.append("qrPayload", qrPayload);

  const res = await fetch("/api/ocr-slip", { method: "POST", body: formData });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data as SlipScanResult;
}

/** บันทึกรหัสอ้างอิงสลิป (transRef / ref_no) ลง system_settings เพื่อกันสลิปซ้ำ (เก็บสูงสุด 600 รายการ / 90 วัน) */
export async function recordUsedSlipRef(entry: {
  ref?: string | null;
  amount: number;
  bank?: string;
  roomNo?: string;
  staffName?: string;
}): Promise<void> {
  const cleanRef = String(entry.ref || "").trim();
  if (cleanRef.length < 6) return;
  try {
    const { data } = await supabase
      .from("system_settings")
      .select("value")
      .eq("key", USED_SLIP_REFS_SETTING_KEY)
      .maybeSingle();
    const existing: UsedSlipRecord[] = Array.isArray(data?.value) ? (data.value as UsedSlipRecord[]) : [];
    if (existing.some((u) => String(u.ref || "").toLowerCase() === cleanRef.toLowerCase())) return;
    const cutoff = Date.now() - 90 * 24 * 3600 * 1000;
    const pruned = existing.filter((u) => {
      const t = new Date(u.at || 0).getTime();
      return !Number.isNaN(t) && t >= cutoff;
    });
    const next: UsedSlipRecord[] = [
      {
        ref: cleanRef,
        amount: Number(entry.amount || 0),
        bank: entry.bank,
        roomNo: entry.roomNo,
        staffName: entry.staffName,
        at: new Date().toISOString(),
      },
      ...pruned,
    ].slice(0, 600);
    await supabase
      .from("system_settings")
      .upsert({ key: USED_SLIP_REFS_SETTING_KEY, value: next }, { onConflict: "key" });
  } catch (e) {
    console.warn("recordUsedSlipRef failed", e);
  }
}

export default function SlipScanResultBox({
  result,
  onClear,
}: {
  result: SlipScanResult | null;
  onClear?: () => void;
}) {
  if (!result) return null;
  const isDanger = Boolean(
    result.duplicateOf || result.receiverStatus === "mismatch" || result.qrBankMismatch
  );
  const isVerifiedOk = !isDanger && (result.bankVerified || (result.qr?.validFormat && result.receiverStatus === "matched"));

  const boxCls = isDanger
    ? "bg-rose-50 border-rose-400 text-rose-900"
    : isVerifiedOk
    ? "bg-emerald-50 border-emerald-300 text-emerald-900"
    : "bg-amber-50 border-amber-300 text-amber-900";

  return (
    <div className={`rounded-xl border-2 p-2 text-[11px] space-y-1 ${boxCls}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="font-black leading-snug">
          {result.duplicateOf
            ? "🚨 เตือนภัย: สลิปนี้เคยถูกใช้งานแล้ว!"
            : result.receiverStatus === "mismatch"
            ? "🚨 เตือนภัย: บัญชีผู้รับไม่ตรงกับบัญชีโรงแรม!"
            : result.qrBankMismatch
            ? "🚨 เตือนภัย: ธนาคารใน QR ไม่ตรงข้อความบนสลิป!"
            : result.bankVerified
            ? `✅ ยืนยันสลิปจริงจากธนาคารแล้ว (${result.verifyProvider.toUpperCase()})`
            : result.qr?.validFormat && result.receiverStatus === "matched"
            ? "✅ ผ่านชั้น 1: QR ธปท. ถูกต้อง + บัญชีตรง + ไม่ซ้ำ"
            : "⚠️ อ่านสลิปแล้ว (กรุณาตรวจยอดเข้าแอปธนาคารประกอบด้วย)"}
        </div>
        {onClear && (
          <button type="button" onClick={onClear} className="text-[10px] font-bold opacity-70 hover:opacity-100 shrink-0">
            ✕
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[10.5px] opacity-90">
        <div>ยอดอ่านได้: <b>{result.amount != null ? `฿${result.amount.toLocaleString()}` : "-"}</b></div>
        <div>เวลาโอน: <b>{result.date && result.time ? `${result.date} ${result.time}` : "-"}</b></div>
        <div className="truncate">ผู้โอน: <b>{result.sender_bank || "-"}{result.sender_name ? ` (${result.sender_name})` : ""}</b></div>
        <div className="truncate">ผู้รับ: <b>{result.matchedBankLabel || result.receiver_bank || "-"}{result.receiver_account ? ` ${result.receiver_account}` : ""}</b></div>
        {result.receiver_name && (
          <div className="col-span-2 truncate">ชื่อบัญชีผู้รับ: <b>{result.receiver_name}</b></div>
        )}
        {result.ref_no && (
          <div className="col-span-2 truncate font-mono text-[10px]">
            Ref: {result.ref_no} {result.qr?.validFormat ? (result.qr.crcValid ? "(QR ✓ CRC ✓)" : "(QR ✓)") : ""}
          </div>
        )}
      </div>

      {result.warnings.length > 0 && (
        <ul className="space-y-0.5 pt-1 border-t border-current/15 text-[10.5px] font-bold">
          {result.warnings.map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
