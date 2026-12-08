"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import EnergyRangeChart, { ChartArea } from "./EnergyRangeChart";
import AnomalyReviewModal, { ExistingAnomalyReview } from "./AnomalyReviewModal";
import { businessWindow } from "@/lib/stayWindow";

export interface AnomalySessionReview {
  id: string;
  status: "normal" | "fraud";
  reason: string;
  evidence_urls: string[];
  created_at: string;
  updated_at?: string;
  reviewedBy?: string | null;
  editedBy?: string | null;
  editedAt?: string | null;
  editHistory?: {
    by: string;
    at: string;
    oldStatus: string;
    newStatus: string;
    oldReason: string;
    newReason: string;
  }[];
}

export interface AnomalySessionItem {
  id: number;
  startTime: Date;
  endTime: Date;
  startTs: number;
  endTs: number;
  durationMins: number;
  avgW: number;
  kwhStr: string;
  estimatedCost: string;
  isOngoing: boolean;
  isLegacyReview?: boolean;
  review: AnomalySessionReview | null;
}

export interface AnomalyRoomData {
  roomId: string;
  roomNo: string;
  location: string;
  sortOrder?: number;
  totalCount: number;
  reviewedCount: number;
  pendingCount: number;
  fraudCount: number;
  normalCount: number;
  lastReviewedAt: string | null;
  sessions: AnomalySessionItem[];
  stayWindows: { inTime: Date; outTime: Date; guestName: string }[];
}

export function parseAnomalyRoomFromApi(raw: any): AnomalyRoomData {
  const sessions: AnomalySessionItem[] = (raw.sessions || []).map((s: any, idx: number) => {
    const startTime = new Date(s.startTime);
    const endTime = new Date(s.endTime);
    return {
      ...s,
      id: s.id ?? idx + 1,
      startTime,
      endTime,
      startTs: s.startTs ?? startTime.getTime(),
      endTs: s.endTs ?? endTime.getTime(),
      review: s.review || null,
    };
  });
  const stayWindows = (raw.stayWindows || []).map((w: any) => ({
    inTime: new Date(w.in),
    outTime: new Date(w.out),
    guestName: w.guestName || "ผู้เข้าพัก",
  }));
  const reviewedCount = raw.reviewedCount ?? sessions.filter((s) => Boolean(s.review)).length;
  const fraudCount = raw.fraudCount ?? sessions.filter((s) => s.review?.status === "fraud").length;
  const normalCount = raw.normalCount ?? sessions.filter((s) => s.review?.status === "normal").length;
  const totalCount = raw.totalCount ?? sessions.length;
  const pendingCount = raw.pendingCount ?? totalCount - reviewedCount;
  return {
    roomId: raw.roomId,
    roomNo: raw.roomNo,
    location: raw.location || "ไม่มีสถานที่",
    sortOrder: raw.sortOrder || 0,
    totalCount,
    reviewedCount,
    pendingCount,
    fraudCount,
    normalCount,
    lastReviewedAt: raw.lastReviewedAt || null,
    sessions,
    stayWindows,
  };
}

export function getAuditViewerRole(): { role: string; canReview: boolean; canEditReviewed: boolean } {
  if (typeof window !== "undefined") {
    try {
      const raw = localStorage.getItem("auth_user");
      if (raw) {
        const role = String(JSON.parse(raw)?.role || "staff").toLowerCase();
        const isExec = role === "executive";
        const canEditReviewed = role === "admin" || role === "manager";
        const canReview = !isExec && (canEditReviewed || role === "supervisor");
        return { role, canReview, canEditReviewed };
      }
    } catch {}
  }
  return { role: "admin", canReview: true, canEditReviewed: true };
}

function getShortHeadline(reason?: string | null, maxLen = 34): string {
  const firstLine = String(reason || "")
    .split(/\r?\n/)[0]
    .trim();
  if (!firstLine) return "ระบุเหตุผลแล้ว";
  return firstLine.length > maxLen ? `${firstLine.slice(0, maxLen)}…` : firstLine;
}

const fmtTime = (d: Date) => d.toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" });
const fmtDateTime = (iso?: string | null) =>
  iso
    ? new Date(iso).toLocaleString("th-TH", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "-";

interface Props {
  room: AnomalyRoomData;
  dateOffset: number;
  /** เวลาเริ่ม (ms) ของรอบที่คลิกมาจากหน้ารายงานการเงิน เพื่อไฮไลท์และกางรายละเอียดอัตโนมัติ (กราฟยังเริ่มเต็มวัน 24 ชม.) */
  initialHighlightStartMs?: number | null;
  canReview?: boolean;
  canEditReviewed?: boolean;
  onClose: () => void;
  onReviewed: () => Promise<void> | void;
}

export default function RoomAnomalyDetailModal({
  room,
  dateOffset,
  initialHighlightStartMs = null,
  canReview = true,
  canEditReviewed = false,
  onClose,
  onReviewed,
}: Props) {
  const win = useMemo(() => businessWindow(dateOffset), [dateOffset]);

  // หารอบที่ตรงกับ initialHighlightStartMs (ยอมรับคลาดเคลื่อนไม่เกิน 10 นาที หรือเลือกใกล้สุด)
  const initialMatchedId = useMemo(() => {
    if (!initialHighlightStartMs || room.sessions.length === 0) return null;
    let bestId: number | null = null;
    let bestDiff = Infinity;
    for (const s of room.sessions) {
      const diff = Math.abs(s.startTs - initialHighlightStartMs);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestId = s.id;
      }
    }
    return bestDiff <= 15 * 60_000 ? bestId : null;
  }, [initialHighlightStartMs, room.sessions]);

  // เริ่มต้นแสดงกราฟ "เต็มวัน 24 ชม." (zoomedSessionId = null) แต่ไฮไลท์ + กางรายละเอียดรอบที่คลิกเข้ามา!
  const [highlightedSessionId, setHighlightedSessionId] = useState<number | null>(initialMatchedId);
  const [zoomedSessionId, setZoomedSessionId] = useState<number | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<number, boolean>>(() => {
    if (initialMatchedId !== null) {
      const hit = room.sessions.find((s) => s.id === initialMatchedId);
      if (hit?.review) return { [initialMatchedId]: true };
    }
    return {};
  });
  const [reviewTarget, setReviewTarget] = useState<{
    session: AnomalySessionItem;
    existingReview: ExistingAnomalyReview | null;
  } | null>(null);
  const [lightboxMedia, setLightboxMedia] = useState<{ url: string; isVideo: boolean } | null>(null);

  const rowRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const didScrollRef = useRef(false);

  useEffect(() => {
    if (initialMatchedId !== null) {
      setHighlightedSessionId(initialMatchedId);
      const hit = room.sessions.find((s) => s.id === initialMatchedId);
      if (hit?.review) {
        setExpandedIds((prev) => ({ ...prev, [initialMatchedId]: true }));
      }
      if (!didScrollRef.current) {
        didScrollRef.current = true;
        setTimeout(() => {
          rowRefs.current[initialMatchedId]?.scrollIntoView({ behavior: "smooth", block: "center" });
        }, 180);
      }
    }
  }, [initialMatchedId, room.sessions]);

  const zoomedSession =
    zoomedSessionId !== null
      ? room.sessions.find((s) => s.id === zoomedSessionId) || null
      : null;

  const focusStartMs = zoomedSession
    ? Math.max(win.start.getTime(), zoomedSession.startTime.getTime() - 45 * 60000)
    : win.start.getTime();
  const focusEndMs = zoomedSession
    ? Math.min(win.end.getTime(), zoomedSession.endTime.getTime() + 45 * 60000)
    : win.end.getTime();

  const chartAreas: ChartArea[] = useMemo(() => {
    return [
      ...(room.stayWindows || []).map((w) => ({
        start: w.inTime.getTime(),
        end: w.outTime.getTime(),
        label: `เข้าพัก (${w.guestName})`,
        color: "emerald" as const,
      })),
      ...room.sessions.map((s) => {
        const isHi = highlightedSessionId === s.id || zoomedSessionId === s.id;
        const rev = s.review;
        const color: ChartArea["color"] = rev
          ? rev.status === "fraud"
            ? "red"
            : "teal"
          : "amber";
        const statusIcon = rev ? (rev.status === "fraud" ? "🚨" : "✅") : "";
        const prefix = isHi ? "⭐ " : "";
        return {
          start: s.startTime.getTime(),
          end: s.endTime.getTime(),
          label: `${prefix}รอบ ${s.id}${statusIcon ? ` ${statusIcon}` : ""}`,
          color,
          highlighted: isHi,
        };
      }),
    ];
  }, [room.stayWindows, room.sessions, highlightedSessionId, zoomedSessionId]);

  const toggleExpand = (sessionId: number) => {
    setHighlightedSessionId(sessionId);
    setExpandedIds((prev) => ({ ...prev, [sessionId]: !prev[sessionId] }));
  };

  const allDone = room.pendingCount === 0 && room.reviewedCount > 0;

  return (
    <div
      className="fixed inset-0 bg-black/65 backdrop-blur-[1px] z-[110] flex items-center justify-center p-2.5 sm:p-4"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl w-full max-w-4xl max-h-[93vh] overflow-y-auto p-4 sm:p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex justify-between items-start gap-2 mb-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`text-2xl font-black ${room.fraudCount > 0 ? "text-rose-800" : allDone ? "text-emerald-800" : "text-red-900"}`}>
                ห้อง {room.roomNo}
              </span>
              {room.location && (
                <span className="bg-red-100 text-red-700 px-2 py-0.5 rounded text-xs font-bold">
                  {room.location}
                </span>
              )}
              <span className="text-xs sm:text-sm font-semibold text-rose-700 bg-rose-50 border border-rose-200 px-2.5 py-0.5 rounded-full">
                พบการใช้ไฟนอกเวลาเช็คอิน {room.totalCount} รอบ
              </span>
              <span
                className={`text-xs font-black px-2.5 py-0.5 rounded-full border ${
                  allDone
                    ? room.fraudCount > 0
                      ? "bg-rose-600 text-white border-rose-600"
                      : "bg-emerald-600 text-white border-emerald-600"
                    : "bg-amber-50 text-amber-800 border-amber-300"
                }`}
              >
                {allDone
                  ? `ตรวจครบแล้ว (${room.fraudCount > 0 ? `🚨 ทุจริต ${room.fraudCount}` : ""}${room.fraudCount > 0 && room.normalCount > 0 ? " • " : ""}${room.normalCount > 0 ? `✅ ปกติ ${room.normalCount}` : ""})`
                  : `ตรวจแล้ว ${room.reviewedCount}/${room.totalCount} รอบ (รอตรวจ ${room.pendingCount})`}
              </span>
            </div>

            {room.stayWindows && room.stayWindows.length > 0 && (
              <div className="text-xs text-emerald-700 font-medium flex flex-wrap items-center gap-1.5">
                <span>🟢 ช่วงที่มีแขกเข้าพักจริงในวันนี้:</span>
                {room.stayWindows.map((w, idx) => (
                  <span key={idx} className="bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded font-bold">
                    {fmtTime(w.inTime)} - {fmtTime(w.outTime)} น. ({w.guestName})
                  </span>
                ))}
              </div>
            )}

            {/* คำอธิบายสีบนกราฟ */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 pt-0.5">
              <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-xs bg-amber-400/50 border border-amber-500" /> รอตรวจสอบ</span>
              <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-xs bg-teal-400/50 border border-teal-500" /> ตรวจแล้ว (ปกติ)</span>
              <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-xs bg-red-500/50 border border-red-600" /> ตรวจแล้ว (ทุจริต)</span>
              <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-xs bg-blue-500/20 border-2 border-blue-600" /> ⭐ รอบที่กำลังดู</span>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 text-2xl leading-none p-1 shrink-0 cursor-pointer"
            aria-label="ปิดหน้าต่าง"
          >
            ×
          </button>
        </div>

        {/* กราฟการใช้ไฟฟ้า (เริ่มเต็มวัน 24 ชม. เสมอ พร้อมไฮไลท์รอบที่เลือก) */}
        <EnergyRangeChart
          roomId={room.roomId}
          startMs={win.start.getTime()}
          endMs={win.end.getTime()}
          maxBoundStartMs={win.start.getTime()}
          maxBoundEndMs={win.end.getTime()}
          focusStartMs={focusStartMs}
          focusEndMs={focusEndMs}
          activeNightLabel={zoomedSession ? `ซูมรอบที่ ${zoomedSession.id}` : "เต็มวัน (06:45 - 06:44)"}
          areas={chartAreas}
        />

        {/* รายการรอบทั้งหมดของห้องนี้ */}
        <div className="mt-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 px-1">
            <span className="font-bold text-slate-700">
              รายการรอบการใช้ไฟผิดปกติทั้งหมด ({room.sessions.length} รอบ — แตะป้ายที่ตรวจแล้วเพื่อดูรายละเอียด/รูป/วิดีโอ):
            </span>
            {zoomedSessionId !== null && (
              <button
                type="button"
                onClick={() => setZoomedSessionId(null)}
                className="text-blue-600 hover:underline font-bold cursor-pointer"
              >
                🔄 แสดงกราฟเต็มวัน (24 ชม.)
              </button>
            )}
          </div>

          {room.sessions.map((session) => {
            const rev = session.review;
            const isFraud = rev?.status === "fraud";
            const isNormal = rev?.status === "normal";
            const isHighlighted = highlightedSessionId === session.id;
            const isZoomed = zoomedSessionId === session.id;
            const isExpanded = Boolean(expandedIds[session.id]);
            const evidenceUrls = Array.isArray(rev?.evidence_urls) ? rev!.evidence_urls : [];

            const cardBorderCls = isHighlighted
              ? "border-blue-500 ring-2 ring-blue-300/80 shadow-md bg-blue-50/25"
              : isFraud
              ? "border-rose-300 bg-rose-50/40 hover:border-rose-400"
              : isNormal
              ? "border-emerald-200 bg-emerald-50/30 hover:border-emerald-300"
              : session.isOngoing
              ? "border-rose-300 bg-rose-50/70"
              : "border-slate-200 bg-white hover:bg-slate-50";

            return (
              <div
                key={session.id}
                ref={(el) => {
                  rowRefs.current[session.id] = el;
                }}
                className={`rounded-xl border-2 overflow-hidden transition-all ${cardBorderCls}`}
              >
                {/* แถวหัวของแต่ละรอบ */}
                <div
                  onClick={() => {
                    if (rev) {
                      toggleExpand(session.id);
                    } else {
                      setHighlightedSessionId(session.id);
                      setZoomedSessionId(isZoomed ? null : session.id);
                    }
                  }}
                  className="p-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 cursor-pointer"
                >
                  <span
                    className={`font-black text-sm flex items-center gap-1 ${
                      isFraud ? "text-rose-700" : isNormal ? "text-emerald-700" : "text-red-700"
                    }`}
                  >
                    🎯 รอบที่ {session.id}
                  </span>

                  {isHighlighted && (
                    <span className="text-[10px] font-black bg-blue-600 text-white px-2 py-0.5 rounded-full shadow-2xs">
                      👁️ กำลังดู
                    </span>
                  )}

                  {session.isOngoing && (
                    <span className="text-[10px] font-bold bg-rose-500 text-white px-2 py-0.5 rounded-full animate-pulse">
                      กำลังเปิดอยู่
                    </span>
                  )}

                  {session.isLegacyReview && (
                    <span
                      className="text-[10px] font-bold bg-slate-200 text-slate-700 px-1.5 py-0.5 rounded"
                      title="ประวัติการตรวจที่บันทึกไว้เดิม (ช่วงเวลาไม่ตรงกับรอบไฟปัจจุบัน เช่น มีการแก้เวลาเช็คอินภายหลัง)"
                    >
                      ประวัติเดิม
                    </span>
                  )}

                  <span className="text-xs font-semibold text-slate-700">
                    {fmtTime(session.startTime)} - {session.isOngoing ? "ปัจจุบัน" : fmtTime(session.endTime)} น.
                  </span>
                  <span className="text-xs font-bold text-slate-800 bg-slate-100 px-2 py-0.5 rounded">
                    {session.durationMins} นาที
                  </span>
                  <span className="text-xs text-slate-600">เฉลี่ย {session.avgW} W</span>
                  <span className="text-xs text-blue-600 font-bold">{session.kwhStr} kWh</span>
                  <span className="text-xs text-rose-600 font-bold">{session.estimatedCost} ฿</span>

                  {/* ปุ่มซูมกราฟเฉพาะรอบ */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setHighlightedSessionId(session.id);
                      setZoomedSessionId(isZoomed ? null : session.id);
                    }}
                    title="ซูมกราฟดูเฉพาะรอบนี้"
                    className={`px-2 py-1 rounded-lg text-[10.5px] font-bold border transition-colors cursor-pointer ${
                      isZoomed
                        ? "bg-blue-600 text-white border-blue-600"
                        : "bg-white hover:bg-blue-50 text-slate-600 border-slate-200"
                    }`}
                  >
                    {isZoomed ? "🔎 เต็มวัน" : "🔎 ซูม"}
                  </button>

                  {/* ปุ่ม/ป้ายขวาสุด: ถ้ายังไม่ตรวจ = ปุ่มตรวจสอบ | ถ้าตรวจแล้ว = ป้ายสรุปผล + หัวข้อสาเหตุสั้นๆ */}
                  {rev ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleExpand(session.id);
                      }}
                      title={rev.reason || "แตะเพื่อดูรายละเอียดการตรวจสอบ"}
                      className={`ml-auto px-3 py-1.5 text-xs font-black rounded-lg shadow-xs transition-colors flex items-center gap-1.5 max-w-full sm:max-w-[320px] cursor-pointer ${
                        isFraud
                          ? "bg-rose-600 hover:bg-rose-700 text-white"
                          : "bg-emerald-600 hover:bg-emerald-700 text-white"
                      }`}
                    >
                      <span className="truncate">
                        {isFraud ? "🚨 ทุจริต: " : "✅ ปกติ: "}
                        {getShortHeadline(rev.reason)}
                      </span>
                      {evidenceUrls.length > 0 && (
                        <span className="bg-white/25 px-1 rounded text-[10px] shrink-0">
                          📎{evidenceUrls.length}
                        </span>
                      )}
                      <span className="text-[10px] shrink-0">{isExpanded ? "▴" : "▾"}</span>
                    </button>
                  ) : canReview ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setHighlightedSessionId(session.id);
                        setReviewTarget({ session, existingReview: null });
                      }}
                      className="ml-auto px-3 py-1.5 text-xs font-bold bg-blue-600 text-white rounded-lg hover:bg-blue-700 shadow-xs transition-colors cursor-pointer"
                    >
                      🔍 ตรวจสอบ/ระบุสาเหตุ
                    </button>
                  ) : (
                    <span className="ml-auto px-2.5 py-1 text-xs font-bold bg-slate-100 text-slate-500 border border-slate-200 rounded-lg">
                      ⏳ รอตรวจสอบ
                    </span>
                  )}
                </div>

                {/* แผงรายละเอียดที่ซ่อนไว้ (กางเมื่อคลิกรอบที่ตรวจแล้ว) */}
                {rev && isExpanded && (
                  <div
                    className={`px-3.5 py-3 border-t text-xs space-y-2.5 ${
                      isFraud
                        ? "bg-rose-50/70 border-rose-200"
                        : "bg-emerald-50/60 border-emerald-200"
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1 flex-1 min-w-0">
                        <div className="font-black text-slate-700">
                          📝 รายละเอียดสาเหตุ / ข้อเท็จจริง ({isFraud ? "🚨 ทุจริต" : "✅ ปกติ"}):
                        </div>
                        <div className="bg-white border border-slate-200 rounded-xl p-2.5 text-slate-800 whitespace-pre-wrap leading-relaxed font-medium">
                          {rev.reason || "-"}
                        </div>
                      </div>

                      {canEditReviewed && rev.id && (
                        <button
                          type="button"
                          onClick={() =>
                            setReviewTarget({
                              session,
                              existingReview: {
                                id: rev.id,
                                status: rev.status,
                                reason: rev.reason,
                                evidence_urls: evidenceUrls,
                                created_at: rev.created_at,
                                reviewedBy: rev.reviewedBy,
                              },
                            })
                          }
                          className="shrink-0 px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-black text-xs shadow-xs cursor-pointer"
                        >
                          ✏️ แก้ไขผลตรวจ
                        </button>
                      )}
                    </div>

                    {/* หลักฐานรูปภาพ / วิดีโอ */}
                    {evidenceUrls.length > 0 ? (
                      <div className="space-y-1.5">
                        <div className="font-black text-slate-700">
                          📎 หลักฐานที่แนบ ({evidenceUrls.length} ไฟล์):
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {evidenceUrls.map((url, idx) => {
                            const isVideo = /\.(mp4|webm|ogg|mov)(\?|$)/i.test(url);
                            return (
                              <button
                                key={url + idx}
                                type="button"
                                onClick={() => setLightboxMedia({ url, isVideo })}
                                className="relative group overflow-hidden rounded-xl border-2 border-slate-200 hover:border-blue-500 w-24 h-24 bg-slate-100 cursor-pointer shadow-2xs"
                              >
                                {isVideo ? (
                                  <div className="w-full h-full flex flex-col items-center justify-center bg-slate-800 text-white gap-1">
                                    <span className="text-2xl">▶️</span>
                                    <span className="text-[10px] font-bold">วิดีโอ {idx + 1}</span>
                                  </div>
                                ) : (
                                  <img
                                    src={url}
                                    alt={`หลักฐาน ${idx + 1}`}
                                    className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                                  />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ) : (
                      <div className="text-[11px] text-slate-400 italic">ไม่มีรูปภาพหรือวิดีโอแนบ</div>
                    )}

                    {/* ข้อมูลผู้ตรวจ & ประวัติการแก้ไข */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/80 text-[11px] text-slate-500">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                        <span>
                          บันทึกเมื่อ: <b className="text-slate-700">{fmtDateTime(rev.created_at)}</b>
                        </span>
                        {rev.reviewedBy && (
                          <span>
                            ผู้ตรวจ: <b className="text-slate-700">{rev.reviewedBy}</b>
                          </span>
                        )}
                        {rev.editedBy && rev.editedAt && (
                          <span className="text-amber-700 font-semibold">
                            ✏️ แก้ไขล่าสุดโดย <b>{rev.editedBy}</b> ({fmtDateTime(rev.editedAt)})
                          </span>
                        )}
                      </div>
                      {!canEditReviewed && (
                        <span className="text-[10px] text-slate-400">🔒 แก้ไขได้เฉพาะแอดมิน/ผู้จัดการ</span>
                      )}
                    </div>

                    {Array.isArray(rev.editHistory) && rev.editHistory.length > 0 && (
                      <details className="text-[10.5px] text-slate-500">
                        <summary className="cursor-pointer font-bold text-amber-700 hover:underline">
                          📜 ดูประวัติการแก้ไข ({rev.editHistory.length} ครั้ง)
                        </summary>
                        <ul className="mt-1 space-y-1 pl-3 border-l-2 border-amber-300">
                          {rev.editHistory.map((h, i) => (
                            <li key={i}>
                              <b>{h.by}</b> ({fmtDateTime(h.at)}):{" "}
                              <span className="line-through text-slate-400">
                                {h.oldStatus === "fraud" ? "ทุจริต" : "ปกติ"}: {h.oldReason}
                              </span>{" "}
                              →{" "}
                              <b className="text-slate-700">
                                {h.newStatus === "fraud" ? "ทุจริต" : "ปกติ"}: {h.newReason}
                              </b>
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Modal ตรวจสอบ / แก้ไขผลตรวจ */}
      {reviewTarget && (
        <AnomalyReviewModal
          room={{ roomId: room.roomId, roomNo: room.roomNo, location: room.location }}
          session={reviewTarget.session}
          existingReview={reviewTarget.existingReview}
          onClose={() => setReviewTarget(null)}
          onSuccess={async () => {
            const targetId = reviewTarget.session.id;
            setReviewTarget(null);
            setExpandedIds((prev) => ({ ...prev, [targetId]: true }));
            await onReviewed();
          }}
        />
      )}

      {/* Lightbox ดูรูป/เล่นวิดีโอหลักฐานขยาย */}
      {lightboxMedia && (
        <div
          className="fixed inset-0 z-[140] bg-black/85 flex items-center justify-center p-4"
          onClick={() => setLightboxMedia(null)}
        >
          <div className="relative max-w-4xl max-h-[90vh] flex flex-col items-center" onClick={(e) => e.stopPropagation()}>
            {lightboxMedia.isVideo ? (
              <video
                src={lightboxMedia.url}
                controls
                autoPlay
                className="max-w-full max-h-[82vh] rounded-2xl shadow-2xl bg-black"
              />
            ) : (
              <img
                src={lightboxMedia.url}
                alt="หลักฐานขยาย"
                className="max-w-full max-h-[82vh] rounded-2xl shadow-2xl"
              />
            )}
            <div className="mt-2.5 flex items-center gap-4 text-white text-xs">
              <a href={lightboxMedia.url} target="_blank" rel="noopener noreferrer" className="underline font-bold">
                ↗ เปิดไฟล์เต็มในแท็บใหม่
              </a>
              <button
                type="button"
                onClick={() => setLightboxMedia(null)}
                className="px-3.5 py-1.5 rounded-lg bg-white/20 hover:bg-white/30 font-black cursor-pointer"
              >
                ✕ ปิด
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
