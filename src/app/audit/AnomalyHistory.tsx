"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import RoomAnomalyDetailModal, {
  AnomalyRoomData,
  getAuditViewerRole,
  parseAnomalyRoomFromApi,
} from "./RoomAnomalyDetailModal";

interface AnomalyHistoryProps {
  dateOffset: number;
}

const fmtShortTime = (iso?: string | null) =>
  iso
    ? new Date(iso).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" })
    : "-";

/**
 * แท็บ "✅ ประวัติการตรวจสอบ" (รูปแบบการ์ดห้อง)
 * - แสดงเฉพาะห้องที่ตรวจสอบ "ครบทุกรอบ" ในวันนั้นแล้ว (pendingCount === 0 && reviewedCount > 0)
 * - เรียงลำดับตามเวลาที่ตรวจ / แก้ไขล่าสุด (ใหม่ → เก่า)
 * - กรองได้ทั้ง "สถานที่" (รวมทั้งหมด / แยกสาขา) และ "สถานะ" (ทั้งหมด / มีทุจริต / ปกติทั้งหมด)
 * - แตะการ์ดเพื่อเปิด RoomAnomalyDetailModal ดูกราฟ 24 ชม. + รายละเอียด + รูป/วิดีโอ (Admin/Manager แก้ไขได้)
 */
export default function AnomalyHistory({ dateOffset }: AnomalyHistoryProps) {
  const [roomsData, setRoomsData] = useState<AnomalyRoomData[]>([]);
  const [loading, setLoading] = useState(true);
  const [filterStatus, setFilterStatus] = useState<"all" | "fraud" | "normal">("all");
  const [filterLocation, setFilterLocation] = useState<string | null>(null);
  const [allLocations, setAllLocations] = useState<string[]>([]);
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
  const [viewerPerm, setViewerPerm] = useState({ canReview: true, canEditReviewed: false });

  useEffect(() => {
    const p = getAuditViewerRole();
    setViewerPerm({ canReview: p.canReview, canEditReviewed: p.canEditReviewed });

    const loadLocations = async () => {
      const { data: rooms } = await supabase.from("rooms").select("location");
      const { data: ord } = await supabase
        .from("system_settings")
        .select("value")
        .eq("key", "locations_order")
        .maybeSingle();
      const order: string[] = (ord?.value as string[]) || [];
      const locs = Array.from(
        new Set((rooms || []).map((r: any) => r.location).filter(Boolean))
      ) as string[];
      locs.sort((a, b) => {
        let ia = order.indexOf(a);
        if (ia === -1) ia = 999;
        let ib = order.indexOf(b);
        if (ib === -1) ib = 999;
        return ia - ib;
      });
      setAllLocations(locs);
    };
    loadLocations();
  }, []);

  const fetchHistory = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      const res = await fetch(`/api/audit/anomalies?dateOffset=${dateOffset}&includeReviewed=1`, {
        cache: "no-store",
        headers: { "Cache-Control": "no-cache" },
      });
      if (!res.ok) {
        setRoomsData([]);
        return;
      }
      const json = await res.json();
      const parsed: AnomalyRoomData[] = (json.anomalies || []).map(parseAnomalyRoomFromApi);
      setRoomsData(parsed);
    } catch (err) {
      console.error(err);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [dateOffset]);

  useEffect(() => {
    fetchHistory(false);
  }, [fetchHistory]);

  // เฉพาะห้องที่ตรวจครบทุกรอบแล้ว (pendingCount === 0 && reviewedCount > 0) เรียงตามเวลาอัปเดตล่าสุด (ใหม่ → เก่า)
  const completedRooms = useMemo(() => {
    return roomsData
      .filter((r) => r.pendingCount === 0 && r.reviewedCount > 0)
      .sort((a, b) => {
        const ta = a.lastReviewedAt ? new Date(a.lastReviewedAt).getTime() : 0;
        const tb = b.lastReviewedAt ? new Date(b.lastReviewedAt).getTime() : 0;
        return tb - ta;
      });
  }, [roomsData]);

  // นับจำนวนห้องที่ยังค้างตรวจไม่ครบ (เพื่อแจ้งเตือนให้รู้)
  const inProgressCount = useMemo(
    () => roomsData.filter((r) => r.pendingCount > 0 && r.reviewedCount > 0).length,
    [roomsData]
  );

  // รายชื่อสาขาทั้งหมด (รวมสาขาที่อาจอยู่ใน completedRooms แต่ไม่ได้อยู่ใน rooms)
  const locationTabs = useMemo(() => {
    const set = new Set<string>(allLocations);
    completedRooms.forEach((r) => r.location && set.add(r.location));
    return Array.from(set);
  }, [allLocations, completedRooms]);

  const statusFilteredRooms = useMemo(() => {
    return completedRooms.filter((r) => {
      if (filterStatus === "fraud") return r.fraudCount > 0;
      if (filterStatus === "normal") return r.fraudCount === 0;
      return true;
    });
  }, [completedRooms, filterStatus]);

  const visibleRooms = useMemo(() => {
    if (!filterLocation) return statusFilteredRooms;
    return statusFilteredRooms.filter((r) => r.location === filterLocation);
  }, [statusFilteredRooms, filterLocation]);

  const totalFraudRooms = completedRooms.filter((r) => r.fraudCount > 0).length;
  const totalNormalRooms = completedRooms.filter((r) => r.fraudCount === 0).length;
  const totalFraudRounds = completedRooms.reduce((s, r) => s + r.fraudCount, 0);
  const totalNormalRounds = completedRooms.reduce((s, r) => s + r.normalCount, 0);

  const selectedRoom = selectedRoomId
    ? roomsData.find((r) => r.roomId === selectedRoomId) || null
    : null;

  if (loading) {
    return <div className="py-10 text-center text-slate-500">กำลังโหลดประวัติการตรวจสอบ...</div>;
  }

  return (
    <div className="space-y-4">
      {/* แถบหัว + กรองสถานะ + กรองสถานที่ (รวม / แยกสาขา) */}
      <div className="bg-white p-4 rounded-xl shadow-sm border border-slate-200 space-y-3">
        <div className="flex flex-wrap justify-between items-center gap-3">
          <div>
            <h2 className="text-lg font-black text-slate-800">
              ✅ ประวัติการตรวจสอบ (ตรวจครบทุกรอบแล้ว • {completedRooms.length} ห้อง)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              เรียงตามเวลาที่ตรวจ/แก้ไขล่าสุด (ใหม่ → เก่า) • รวม{" "}
              <b className="text-emerald-700">ปกติ {totalNormalRounds} รอบ</b>
              {totalFraudRounds > 0 && (
                <>
                  {" • "}
                  <b className="text-rose-600">ทุจริต {totalFraudRounds} รอบ</b>
                </>
              )}
              {inProgressCount > 0 && (
                <>
                  {" • "}
                  <span className="text-amber-700 font-bold">
                    (มีอีก {inProgressCount} ห้องที่ตรวจไปแล้วบางรอบ — ค้างอยู่ในแท็บ 🚨 ความผิดปกติ)
                  </span>
                </>
              )}
            </p>
          </div>

          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setFilterStatus("all")}
              className={`px-3 py-1.5 text-xs sm:text-sm font-bold rounded-lg transition-colors cursor-pointer ${
                filterStatus === "all"
                  ? "bg-slate-800 text-white"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              ทั้งหมด ({completedRooms.length})
            </button>
            <button
              type="button"
              onClick={() => setFilterStatus("fraud")}
              className={`px-3 py-1.5 text-xs sm:text-sm font-bold rounded-lg transition-colors cursor-pointer ${
                filterStatus === "fraud"
                  ? "bg-rose-600 text-white"
                  : "bg-rose-50 text-rose-700 hover:bg-rose-100 border border-rose-200"
              }`}
            >
              🚨 มีทุจริต ({totalFraudRooms})
            </button>
            <button
              type="button"
              onClick={() => setFilterStatus("normal")}
              className={`px-3 py-1.5 text-xs sm:text-sm font-bold rounded-lg transition-colors cursor-pointer ${
                filterStatus === "normal"
                  ? "bg-emerald-600 text-white"
                  : "bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200"
              }`}
            >
              ✅ ปกติทั้งหมด ({totalNormalRooms})
            </button>
          </div>
        </div>

        {/* ตัวกรองสถานที่: รวมทั้งหมด / แยกทีละสาขา */}
        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100">
          <span className="text-xs font-bold text-slate-500 mr-1">📍 สถานที่:</span>
          <button
            type="button"
            onClick={() => setFilterLocation(null)}
            className={`px-3.5 py-1.5 rounded-full text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
              filterLocation === null
                ? "bg-blue-600 text-white shadow-xs"
                : "bg-slate-100 text-slate-600 hover:bg-slate-200"
            }`}
          >
            รวมทุกสาขา ({statusFilteredRooms.length})
          </button>
          {locationTabs.map((loc) => {
            const cnt = statusFilteredRooms.filter((r) => r.location === loc).length;
            return (
              <button
                key={loc}
                type="button"
                onClick={() => setFilterLocation(loc)}
                className={`px-3.5 py-1.5 rounded-full text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
                  filterLocation === loc
                    ? "bg-blue-600 text-white shadow-xs"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                {loc} ({cnt})
              </button>
            );
          })}
        </div>
      </div>

      {/* กริดกล่องการ์ดห้อง (ขนาดเท่าหน้าความผิดปกติ / Check-in) */}
      {visibleRooms.length === 0 ? (
        <div className="py-16 text-center bg-white rounded-xl shadow-sm border border-slate-200 flex flex-col items-center justify-center">
          <div className="text-4xl mb-2">📭</div>
          <h3 className="text-base font-bold text-slate-700">ไม่มีประวัติการตรวจสอบที่ตรงกับตัวกรอง</h3>
          <p className="text-xs text-slate-400 mt-1">
            ห้องจะปรากฏที่นี่เมื่อตรวจสอบครบทุกรอบในวันนั้นแล้ว
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-4 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8 xl:grid-cols-10 2xl:grid-cols-12 gap-1.5 sm:gap-2 lg:gap-2.5">
          {visibleRooms.map((room) => {
            const hasFraud = room.fraudCount > 0;
            const hasEvidence = room.sessions.some((s) => (s.review?.evidence_urls || []).length > 0);
            const hasEdited = room.sessions.some((s) => Boolean(s.review?.editedAt));

            return (
              <button
                key={room.roomId}
                type="button"
                onClick={() => setSelectedRoomId(room.roomId)}
                title={`ห้อง ${room.roomNo} (${room.location}) • ทุจริต ${room.fraudCount} รอบ, ปกติ ${room.normalCount} รอบ • อัปเดตล่าสุด ${fmtShortTime(room.lastReviewedAt)} น.`}
                className={`relative aspect-[16/14] w-full flex flex-col items-center justify-start rounded-xl border-2 transition-all active:scale-95 overflow-hidden shadow-sm cursor-pointer ${
                  hasFraud
                    ? "bg-rose-50 border-rose-400 text-rose-900 hover:bg-rose-100 hover:border-rose-500"
                    : "bg-emerald-50 border-emerald-300 text-emerald-900 hover:bg-emerald-100 hover:border-emerald-400"
                }`}
              >
                {/* ไอคอนเล็กมุมบนขวา: มีรูป/วิดีโอ หรือเคยแก้ไข */}
                {(hasEvidence || hasEdited) && (
                  <span className="absolute top-[1px] right-[2px] text-[7px] sm:text-[8.5px] leading-none flex items-center gap-[1px]">
                    {hasEvidence && <span title="มีไฟล์หลักฐานแนบ">📎</span>}
                    {hasEdited && <span title="เคยแก้ไขผลตรวจ">✏️</span>}
                  </span>
                )}

                <div className="pt-[1px] sm:pt-1 flex items-center justify-center">
                  <span
                    className={`text-[15px] sm:text-xl font-black leading-none ${
                      hasFraud ? "text-rose-900" : "text-emerald-900"
                    }`}
                  >
                    {room.roomNo}
                  </span>
                </div>

                {room.location && (
                  <span className="text-[7px] sm:text-[9px] font-bold opacity-75 leading-none mt-[2px] truncate max-w-full px-0.5">
                    {room.location}
                  </span>
                )}

                <div className="mt-[2px] text-[7px] sm:text-[9px] font-black leading-tight text-center px-0.5">
                  {room.fraudCount > 0 && (
                    <div className="text-rose-700">🚨 ทุจริต {room.fraudCount}</div>
                  )}
                  {room.normalCount > 0 && (
                    <div className="text-emerald-700">✅ ปกติ {room.normalCount}</div>
                  )}
                </div>

                <div
                  className={`absolute bottom-0 left-0 right-0 h-[14px] sm:h-[17px] flex items-center justify-center text-[7px] sm:text-[8.5px] font-bold bg-white/75 border-t ${
                    hasFraud ? "border-rose-200 text-rose-700" : "border-emerald-200 text-emerald-700"
                  }`}
                >
                  🕒 {fmtShortTime(room.lastReviewedAt)}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {selectedRoom && (
        <RoomAnomalyDetailModal
          room={selectedRoom}
          dateOffset={dateOffset}
          canReview={viewerPerm.canReview}
          canEditReviewed={viewerPerm.canEditReviewed}
          onClose={() => setSelectedRoomId(null)}
          onReviewed={async () => {
            await fetchHistory(true);
          }}
        />
      )}
    </div>
  );
}
