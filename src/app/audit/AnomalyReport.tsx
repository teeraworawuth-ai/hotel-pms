"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import RoomAnomalyDetailModal, {
  AnomalyRoomData,
  getAuditViewerRole,
  parseAnomalyRoomFromApi,
} from "./RoomAnomalyDetailModal";

interface AnomalyReportProps {
  dateOffset: number;
}

/**
 * แท็บ "🚨 ความผิดปกติ"
 * - แสดงการ์ดห้องที่ยังตรวจสอบไม่ครบทุกรอบ (pendingCount > 0)
 * - การ์ดจะยังคงค้างอยู่จนกว่าจะตรวจสอบครบทุกรอบในห้องนั้น (ภายใน Modal เห็นทั้งรอบที่ตรวจแล้วและยังไม่ตรวจ ไม่หายระหว่างทาง)
 * - เมื่อตรวจครบทุกรอบ การ์ดจะย้ายไปอยู่หน้า "✅ ประวัติการตรวจสอบ" อัตโนมัติ
 */
export default function AnomalyReport({ dateOffset }: AnomalyReportProps) {
  const [allRoomsData, setAllRoomsData] = useState<AnomalyRoomData[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
  const [filter, setFilter] = useState<string | null>(null);
  const [allLocations, setAllLocations] = useState<string[]>([]);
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

  const fetchData = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      const res = await fetch(`/api/audit/anomalies?dateOffset=${dateOffset}&includeReviewed=1`, {
        cache: "no-store",
        headers: { "Cache-Control": "no-cache" },
      });
      if (!res.ok) {
        console.error("Failed to fetch anomalies");
        setAllRoomsData([]);
        return;
      }
      const json = await res.json();
      const parsed: AnomalyRoomData[] = (json.anomalies || []).map(parseAnomalyRoomFromApi);
      setAllRoomsData(parsed);
    } catch (err) {
      console.error(err);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [dateOffset]);

  useEffect(() => {
    fetchData(false);
  }, [fetchData]);

  // แสดงเฉพาะห้องที่ "ยังตรวจไม่ครบทุกรอบ" (pendingCount > 0)
  const pendingRooms = allRoomsData.filter((r) => r.pendingCount > 0);
  const visibleRooms = pendingRooms.filter((r) => !filter || r.location === filter);

  // สำหรับ Modal: ค้นหาจาก allRoomsData เพื่อให้แม้วินาทีที่เพิ่งกดตรวจรอบสุดท้ายครบ ก็ยังดูผลครบใน Modal ได้ก่อนกดปิด (แล้วการ์ดจะย้ายไปหน้าประวัติ)
  const selectedRoom = selectedRoomId
    ? allRoomsData.find((r) => r.roomId === selectedRoomId) || null
    : null;

  if (loading) {
    return <div className="py-10 text-center text-slate-500">กำลังประมวลผลข้อมูลความผิดปกติ...</div>;
  }

  return (
    <>
      {pendingRooms.length === 0 ? (
        <div className="py-20 text-center bg-white rounded-xl shadow-sm border border-slate-200 flex flex-col items-center justify-center">
          <div className="text-4xl mb-3">🎉</div>
          <h3 className="text-lg font-bold text-slate-700">ไม่พบความผิดปกติที่รอตรวจสอบ</h3>
          <p className="text-slate-500 text-sm mt-1">
            ไม่มีการเปิดใช้ไฟฟ้าเกินเวลา หรือ ตรวจสอบครบทุกรอบแล้ว (ดูย้อนหลังได้ที่แท็บ &ldquo;✅ ประวัติการตรวจสอบ&rdquo;)
          </p>
        </div>
      ) : (
        <>
          {/* ตัวกรองสถานที่ เหมือนหน้า Check-in */}
          <div className="flex flex-wrap gap-2 mb-4">
            <button
              type="button"
              onClick={() => setFilter(null)}
              className={`px-4 py-2 rounded-full text-sm font-bold transition-colors cursor-pointer ${
                filter === null
                  ? "bg-blue-600 text-white shadow-sm"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              ทั้งหมด ({pendingRooms.length})
            </button>
            {allLocations.map((loc) => {
              const cnt = pendingRooms.filter((r) => r.location === loc).length;
              return (
                <button
                  key={loc}
                  type="button"
                  onClick={() => setFilter(loc)}
                  className={`px-4 py-2 rounded-full text-sm font-bold transition-colors cursor-pointer ${
                    filter === loc
                      ? "bg-blue-600 text-white shadow-sm"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                  }`}
                >
                  {loc} {cnt > 0 ? `(${cnt})` : ""}
                </button>
              );
            })}
          </div>

          {visibleRooms.length === 0 ? (
            <div className="py-12 text-center bg-white rounded-xl border border-slate-200 text-slate-500 text-sm font-medium">
              🎉 สาขา <b>{filter}</b> ตรวจสอบครบทุกรอบแล้ว
            </div>
          ) : (
            <div className="grid grid-cols-4 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8 xl:grid-cols-10 2xl:grid-cols-12 gap-1.5 sm:gap-2 lg:gap-2.5">
              {visibleRooms.map((room) => {
                const totalWastedMins = room.sessions.reduce((acc, s) => acc + s.durationMins, 0);
                const totalCost = room.sessions
                  .reduce((acc, s) => acc + Number(s.estimatedCost), 0)
                  .toFixed(0);
                const hours = Math.floor(totalWastedMins / 60);
                const mins = totalWastedMins % 60;
                const totalStr = hours > 0 ? `${hours}ชม.${mins}น.` : `${mins}น.`;
                const hasOngoing = room.sessions.some((s) => s.isOngoing);
                const isPartialReviewed = room.reviewedCount > 0;

                return (
                  <button
                    key={room.roomId}
                    type="button"
                    onClick={() => setSelectedRoomId(room.roomId)}
                    title={
                      isPartialReviewed
                        ? `ตรวจแล้ว ${room.reviewedCount}/${room.totalCount} รอบ (เหลือรอตรวจ ${room.pendingCount} รอบ)`
                        : `รอตรวจสอบ ${room.totalCount} รอบ`
                    }
                    className={`relative aspect-[16/14] w-full flex flex-col items-center justify-start rounded-xl border-2 transition-all active:scale-95 overflow-hidden shadow-sm cursor-pointer ${
                      isPartialReviewed
                        ? "bg-amber-50 border-amber-400 text-amber-900 hover:bg-amber-100"
                        : "bg-red-50 border-red-300 text-red-800 hover:bg-red-100 hover:border-red-400"
                    }`}
                  >
                    {isPartialReviewed && (
                      <span className="absolute top-[2px] right-[2px] bg-amber-500 text-white text-[6.5px] sm:text-[7.5px] font-black px-1 rounded leading-tight">
                        {room.reviewedCount}/{room.totalCount}
                      </span>
                    )}
                    <div className="pt-[1px] sm:pt-1 flex items-center justify-center gap-0.5">
                      <span className="text-[15px] sm:text-xl font-black text-red-900 leading-none">
                        {room.roomNo}
                      </span>
                      {hasOngoing && (
                        <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse" />
                      )}
                    </div>
                    {room.location && (
                      <span className="text-[7px] sm:text-[9px] font-bold text-red-700/75 leading-none mt-[2px] truncate max-w-full px-0.5">
                        {room.location}
                      </span>
                    )}
                    <div className="mt-[2px] text-[7.5px] sm:text-[9.5px] font-bold text-red-700 leading-tight text-center">
                      {isPartialReviewed ? (
                        <>
                          <div className="text-amber-800">รอตรวจ {room.pendingCount}</div>
                          <div>{totalStr}</div>
                        </>
                      ) : (
                        <>
                          <div>{room.totalCount} รอบ</div>
                          <div>{totalStr}</div>
                        </>
                      )}
                    </div>
                    <div className="absolute bottom-0 left-0 right-0 h-[14px] sm:h-[18px] flex items-center justify-center text-[8px] sm:text-[10px] font-black text-rose-600 bg-white/70 border-t border-red-200">
                      ⚡ {totalCost}฿
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}

      {selectedRoom && (
        <RoomAnomalyDetailModal
          room={selectedRoom}
          dateOffset={dateOffset}
          canReview={viewerPerm.canReview}
          canEditReviewed={viewerPerm.canEditReviewed}
          onClose={() => setSelectedRoomId(null)}
          onReviewed={async () => {
            await fetchData(true);
          }}
        />
      )}
    </>
  );
}
