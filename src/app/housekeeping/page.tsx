"use client";

import { useEffect, useState, useRef, useCallback } from "react";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { PrimaryRoomType } from "@/lib/earlyCheckin";
import {
  DEFAULT_HOUSEKEEPING_CONFIG,
  fetchHousekeepingConfig,
  fetchStayoverMap,
  getCleanLimitMins,
  getLoggedInStaffName,
  hasActiveCleaningPhoto,
  HousekeepingConfig,
  isHousePrimaryType,
  logHousekeepingAction,
  playHousekeepingAlert,
  resolveRoomPrimaryType,
  RoomInspection,
  StayoverMap,
  stayoverSettingKey,
  unlockHousekeepingAudio,
  updateStayoverRoom,
} from "@/lib/housekeeping";
import { businessWindow } from "@/lib/stayWindow";
import CleaningNoteModal from "@/app/components/CleaningNoteModal";
import RoomInspectionModal from "@/app/components/RoomInspectionModal";

type Room = {
  id: string;
  room_no: string;
  room_type: string;
  location: string | null;
  status: "available" | "occupied" | "dirty" | "reserved" | "cleaning" | null;
  incoming_today?: boolean;
};

export default function HousekeepingPage() {
  const [rooms, setRooms] = useState<Room[]>([]);
  const [roomMainTypesMap, setRoomMainTypesMap] = useState<Record<string, PrimaryRoomType>>({});
  const [pendingInspections, setPendingInspections] = useState<RoomInspection[]>([]);
  const [activeInspection, setActiveInspection] = useState<RoomInspection | null>(null);
  const [noteRoom, setNoteRoom] = useState<{ id: string; room_no: string; requirePhoto?: boolean } | null>(null);
  const [hkConfig, setHkConfig] = useState<HousekeepingConfig>(DEFAULT_HOUSEKEEPING_CONFIG);
  const [stayoverMap, setStayoverMap] = useState<StayoverMap>({});
  const bizDateStr = businessWindow(0).dateStr;
  const [loading, setLoading] = useState(true);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [staffName, setStaffName] = useState<string | null>(null);
  const [allLocations, setAllLocations] = useState<string[]>([]);
  const [assignedLocations, setAssignedLocations] = useState<string[] | null>(null);
  const [canSeeAllLocations, setCanSeeAllLocations] = useState(true);
  const [selectedLocation, setSelectedLocation] = useState<string | null>(null);

  // สำหรับจับเวลา Double Tap
  const lastTapRef = useRef<{ [key: string]: number }>({});
  const tapTimeoutRef = useRef<{ [key: string]: NodeJS.Timeout }>({});
  const soundEnabledRef = useRef(false);
  const seenInspectionIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setStaffName(getLoggedInStaffName());
    try {
      const savedUser = localStorage.getItem("auth_user");
      if (savedUser) {
        const parsed = JSON.parse(savedUser);
        const r = String(parsed?.role || "").toLowerCase();
        const isAll = !r || r === "admin" || r === "manager" || r === "supervisor" || r === "executive";
        setCanSeeAllLocations(isAll);
        if (!isAll && Array.isArray(parsed?.locations) && parsed.locations.length > 0) {
          setAssignedLocations(parsed.locations.filter(Boolean));
        } else {
          setAssignedLocations(null);
        }
      }
      const saved = localStorage.getItem("hk_sound_enabled");
      if (saved === "1") {
        setSoundEnabled(true);
        soundEnabledRef.current = true;
      }
    } catch {}
  }, []);

  const fetchRooms = useCallback(async () => {
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayEnd = new Date(todayStart);
    todayEnd.setDate(todayEnd.getDate() + 1);

    const [roomRes, allLocRes, locOrderRes, mainTypesRes, bookingRes] = await Promise.all([
      supabase
        .from("rooms")
        .select("id, room_no, room_type, location, status")
        .in("status", ["dirty", "cleaning"])
        .order("room_no", { ascending: true }),
      supabase.from("rooms").select("location"),
      supabase.from("system_settings").select("value").eq("key", "locations_order").maybeSingle(),
      supabase.from("system_settings").select("value").eq("key", "room_main_types").maybeSingle(),
      supabase
        .from("bookings")
        .select("room_id")
        .eq("status", "reserved")
        .gte("check_in_time", todayStart.toISOString())
        .lt("check_in_time", todayEnd.toISOString()),
    ]);

    const order: string[] = Array.isArray(locOrderRes.data?.value) ? (locOrderRes.data.value as string[]) : [];
    const distinctLocs = Array.from(
      new Set((allLocRes.data || []).map((r: any) => r.location).filter(Boolean))
    ) as string[];
    distinctLocs.sort((a, b) => {
      const ia = order.indexOf(a);
      const ib = order.indexOf(b);
      return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
    });
    setAllLocations(distinctLocs);

    if (mainTypesRes.data?.value) {
      setRoomMainTypesMap(mainTypesRes.data.value as Record<string, PrimaryRoomType>);
    }
    const incomingSet = new Set((bookingRes.data || []).map((b: any) => b.room_id));
    if (!roomRes.error && roomRes.data) {
      setRooms(
        (roomRes.data as Room[]).map(r => ({
          ...r,
          incoming_today: incomingSet.has(r.id),
        }))
      );
    }
    setLoading(false);
  }, []);

  const fetchPendingInspections = useCallback(async (allowAlert = false) => {
    try {
      const { data, error } = await supabase
        .from("room_inspections")
        .select("*")
        .eq("status", "pending")
        .order("requested_at", { ascending: true });
      if (error || !data) return;
      const rows = data as RoomInspection[];
      if (allowAlert && soundEnabledRef.current) {
        const hasNew = rows.some(r => !seenInspectionIdsRef.current.has(r.id));
        if (hasNew) playHousekeepingAlert("inspect");
      }
      seenInspectionIdsRef.current = new Set(rows.map(r => r.id));
      setPendingInspections(rows);
    } catch {}
  }, []);

  useEffect(() => {
    fetchRooms();
    fetchPendingInspections(false);
    fetchHousekeepingConfig().then(setHkConfig);
    fetchStayoverMap(bizDateStr).then(setStayoverMap);

    const roomSub = supabase
      .channel("housekeeping-realtime-v2")
      .on("postgres_changes", { event: "*", schema: "public", table: "rooms" }, (payload: any) => {
        if (
          soundEnabledRef.current &&
          payload?.new?.status === "dirty" &&
          payload?.old?.status !== "dirty"
        ) {
          playHousekeepingAlert("urgent");
        }
        fetchRooms();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "bookings" }, () => {
        fetchRooms();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "room_inspections" }, (payload: any) => {
        const isNewPending = payload?.eventType === "INSERT" && payload?.new?.status === "pending";
        if (isNewPending && soundEnabledRef.current) {
          playHousekeepingAlert("inspect");
        }
        fetchPendingInspections(false);
      })
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "system_settings", filter: `key=eq.${stayoverSettingKey(bizDateStr)}` },
        (payload: any) => {
          if (payload?.new?.value && typeof payload.new.value === "object") {
            setStayoverMap(payload.new.value as StayoverMap);
          }
        }
      )
      .subscribe();

    // Poll สำรองทุก 20 วินาที เผื่อ Realtime หลุดบนมือถือ
    const poll = setInterval(() => {
      fetchPendingInspections(true);
      fetchStayoverMap(bizDateStr).then(setStayoverMap);
    }, 20000);

    return () => {
      clearInterval(poll);
      supabase.removeChannel(roomSub);
    };
  }, [fetchRooms, fetchPendingInspections, bizDateStr]);

  const toggleSound = async () => {
    const next = !soundEnabled;
    if (next) {
      await unlockHousekeepingAudio();
      playHousekeepingAlert("urgent");
    }
    setSoundEnabled(next);
    soundEnabledRef.current = next;
    try {
      localStorage.setItem("hk_sound_enabled", next ? "1" : "0");
    } catch {}
  };

  const updateStatus = async (room: Room, newStatus: "cleaning" | "dirty" | "available", action: "start" | "cancel" | "done") => {
    setRooms(prev =>
      prev
        .filter(r => !(r.id === room.id && newStatus === "available"))
        .map(r => (r.id === room.id ? { ...r, status: newStatus } : r))
    );

    const primaryType = resolveRoomPrimaryType(room.id, room.room_type, roomMainTypesMap);
    logHousekeepingAction({
      roomId: room.id,
      roomNo: room.room_no,
      location: room.location,
      roomType: room.room_type,
      roomPrimaryType: primaryType,
      action,
      staffName,
    });

    const currentStatusLabel =
      newStatus === "cleaning"
        ? "กำลังทำความสะอาด"
        : newStatus === "dirty"
        ? "รอทำความสะอาด"
        : "ว่าง";
    await supabase
      .from("rooms")
      .update({ status: newStatus, current_status: currentStatusLabel })
      .eq("id", room.id);
  };

  const handleTap = (room: Room) => {
    const now = Date.now();
    const lastTap = lastTapRef.current[room.id] || 0;
    const timeSinceLastTap = now - lastTap;
    lastTapRef.current[room.id] = now;

    if (timeSinceLastTap < 400 && timeSinceLastTap > 0) {
      if (tapTimeoutRef.current[room.id]) clearTimeout(tapTimeoutRef.current[room.id]);
      if (room.status === "cleaning") {
        (async () => {
          if (hkConfig.requirePhotoAllRooms) {
            const ok = await hasActiveCleaningPhoto(room.id);
            if (!ok) {
              setNoteRoom({ id: room.id, room_no: room.room_no, requirePhoto: true });
              return;
            }
          }
          updateStatus(room, "available", "done");
        })();
      }
      lastTapRef.current[room.id] = 0;
    } else {
      if (tapTimeoutRef.current[room.id]) clearTimeout(tapTimeoutRef.current[room.id]);
      tapTimeoutRef.current[room.id] = setTimeout(() => {
        if (room.status === "dirty") {
          const concurrentCount = rooms.filter(
            r => r.location === room.location && r.status === "cleaning"
          ).length;
          if (concurrentCount >= 3) {
            alert(
              `พื้นที่ ${room.location || "โซนนี้"} มีแม่บ้านกำลังทำความสะอาดครบ 3 ห้องแล้ว (โปรดกดเสร็จสิ้นห้องที่ทำเสร็จก่อน)`
            );
            return;
          }
          updateStatus(room, "cleaning", "start");
        } else if (room.status === "cleaning") {
          updateStatus(room, "dirty", "cancel");
        }
      }, 400);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen bg-slate-50">
        <p className="text-slate-500 font-bold">กำลังโหลดห้องพัก...</p>
      </div>
    );
  }

  // รายชื่อสถานที่ที่เข้าถึงได้ (ผู้ตรวจสอบขึ้นไปเห็นครบทุกสถานที่เสมอ โดยไม่ต้องกำหนดสถานที่ดูแล)
  const visibleLocations = canSeeAllLocations || !assignedLocations
    ? allLocations
    : allLocations.filter(loc => assignedLocations.includes(loc));

  const matchesLocationScope = (loc?: string | null) => {
    const label = loc || "ไม่มีสถานที่";
    if (!canSeeAllLocations && assignedLocations && !assignedLocations.includes(label)) {
      return false;
    }
    if (selectedLocation && label !== selectedLocation) {
      return false;
    }
    return true;
  };

  const scopedAllRooms = rooms.filter(r => {
    if (!canSeeAllLocations && assignedLocations) {
      return assignedLocations.includes(r.location || "ไม่มีสถานที่");
    }
    return true;
  });
  const filteredRooms = scopedAllRooms.filter(r => matchesLocationScope(r.location));
  const filteredPendingInspections = pendingInspections.filter(i => matchesLocationScope(i.location));

  // จัดกลุ่มตามสถานที่ เรียงตาม locations_order (และเรียงห้องด่วนขึ้นก่อน)
  const groupedRooms: { [key: string]: Room[] } = {};
  filteredRooms.forEach(room => {
    const loc = room.location || "ไม่มีสถานที่";
    if (!groupedRooms[loc]) groupedRooms[loc] = [];
    groupedRooms[loc].push(room);
  });
  Object.keys(groupedRooms).forEach(loc => {
    groupedRooms[loc].sort((a, b) => Number(Boolean(b.incoming_today)) - Number(Boolean(a.incoming_today)));
  });
  const orderedGroupLocations = Object.keys(groupedRooms).sort((a, b) => {
    const ia = visibleLocations.indexOf(a);
    const ib = visibleLocations.indexOf(b);
    return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
  });

  return (
    <div className="min-h-screen bg-slate-100 p-4 font-sans touch-manipulation pb-24">
      <div className="max-w-lg mx-auto space-y-4">
        <header className="text-center space-y-2">
          <h1 className="text-2xl font-black text-slate-800">จัดการทำความสะอาด 🧹</h1>
          <div className="flex items-center justify-center gap-2 flex-wrap">
            <Link
              href="/checkin"
              className="text-xs font-black bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 px-2.5 py-1 rounded-full text-indigo-800 transition-colors"
            >
              🚪 กลับหน้า Check-in
            </Link>
            {staffName && (
              <span className="text-xs font-bold bg-white border border-slate-200 px-2.5 py-1 rounded-full text-slate-700">
                👤 {staffName}
              </span>
            )}
            {canSeeAllLocations && visibleLocations.length > 0 && (
              <span className="text-xs font-black bg-teal-50 border border-teal-200 px-2.5 py-1 rounded-full text-teal-800">
                📍 ทุกสถานที่ ({visibleLocations.length})
              </span>
            )}
            <button
              type="button"
              onClick={toggleSound}
              className={`text-xs font-black px-3 py-1 rounded-full border transition-all active:scale-95 cursor-pointer ${
                soundEnabled
                  ? "bg-emerald-600 text-white border-emerald-600 shadow-xs"
                  : "bg-amber-50 text-amber-800 border-amber-300"
              }`}
            >
              {soundEnabled ? "🔔 เสียง+สั่นแจ้งเตือน: เปิดอยู่" : "🔕 แตะเพื่อเปิดเสียง+สั่นแจ้งเตือน"}
            </button>
          </div>
          <p className="text-xs text-slate-500">
            แตะ 1 ครั้ง: เริ่มทำ / ยกเลิก • แตะ 2 ครั้งติดกัน (สีเหลือง): เสร็จพร้อมขาย
          </p>

          {/* ตัวกรองสถานที่: รวมทุกสาขา / แยกทีละสาขา */}
          {visibleLocations.length > 1 && (
            <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1">
              <button
                type="button"
                onClick={() => setSelectedLocation(null)}
                className={`px-3 py-1 rounded-full text-xs font-black border transition-colors cursor-pointer ${
                  selectedLocation === null
                    ? "bg-teal-700 text-white border-teal-700 shadow-xs"
                    : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                }`}
              >
                รวมทุกสาขา ({scopedAllRooms.length})
              </button>
              {visibleLocations.map(loc => {
                const count = scopedAllRooms.filter(r => (r.location || "ไม่มีสถานที่") === loc).length;
                const isSelected = selectedLocation === loc;
                return (
                  <button
                    key={loc}
                    type="button"
                    onClick={() => setSelectedLocation(loc)}
                    className={`px-3 py-1 rounded-full text-xs font-bold border transition-colors cursor-pointer ${
                      isSelected
                        ? "bg-blue-600 text-white border-blue-600 shadow-xs"
                        : count > 0
                        ? "bg-orange-50 text-orange-800 border-orange-300 hover:bg-orange-100"
                        : "bg-white text-slate-500 border-slate-200 hover:bg-slate-50"
                    }`}
                  >
                    📍{loc} ({count})
                  </button>
                );
              })}
            </div>
          )}
        </header>

        {/* แถบด่วน: ห้องที่รอแม่บ้านตรวจก่อนเช็คเอาท์ */}
        {(() => {
          const activeStayovers = Object.entries(stayoverMap).filter(
            ([, st]) =>
              (st.status === "requested" || st.status === "cleaning") &&
              matchesLocationScope(st.location)
          );
          if (activeStayovers.length === 0) return null;
          return (
            <div className="bg-blue-50 border-2 border-blue-300 rounded-2xl p-3.5 shadow-sm space-y-2">
              <div className="font-black text-sm text-blue-900 flex items-center justify-between">
                <span>🛏️ ขอทำความสะอาดระหว่างพัก ({activeStayovers.length} ห้อง)</span>
                <span className="text-[10px] bg-blue-200 text-blue-900 px-2 py-0.5 rounded-full font-bold">
                  ยังมีแขกพักอยู่
                </span>
              </div>
              <div className="space-y-1.5">
                {activeStayovers.map(([roomId, st]) => (
                  <div
                    key={roomId}
                    className={`bg-white rounded-xl px-3 py-2.5 border-2 flex items-center justify-between gap-2 ${
                      st.status === "cleaning" ? "border-amber-400" : "border-dashed border-orange-400"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-black text-blue-950 text-sm">
                        ห้อง {st.roomNo} {st.location ? `(${st.location})` : ""}
                        <span
                          className={`ml-1.5 text-[10px] px-1.5 py-0.5 rounded font-black ${
                            st.status === "cleaning"
                              ? "bg-amber-300 text-amber-950"
                              : "bg-orange-500 text-white"
                          }`}
                        >
                          {st.status === "cleaning" ? "🧹กำลังทำ" : "🧹ขอทำ"}
                        </span>
                      </div>
                      {st.note && <div className="text-[11px] text-slate-600 truncate">📝 {st.note}</div>}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {st.status === "requested" ? (
                        <button
                          type="button"
                          onClick={async () => {
                            const pType = resolveRoomPrimaryType(roomId, "", roomMainTypesMap);
                            await logHousekeepingAction({
                              roomId,
                              roomNo: st.roomNo,
                              location: st.location || null,
                              roomPrimaryType: pType,
                              limitMins: getCleanLimitMins(pType, hkConfig),
                              cleanType: "stayover",
                              bookingId: st.bookingId || null,
                              action: "start",
                              staffName,
                            });
                            const next = await updateStayoverRoom(bizDateStr, roomId, {
                              ...st,
                              status: "cleaning",
                              startedBy: staffName || "แม่บ้าน",
                              startedAt: new Date().toISOString(),
                            });
                            setStayoverMap(next);
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-black text-xs"
                        >
                          ▶ เริ่มทำ
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => setNoteRoom({ id: roomId, room_no: st.roomNo })}
                            className="px-2 py-1.5 rounded-lg bg-slate-100 border border-slate-300 text-slate-800 font-bold text-xs"
                          >
                            📷
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              if (hkConfig.requirePhotoAllRooms) {
                                const ok = await hasActiveCleaningPhoto(roomId);
                                if (!ok) {
                                  setNoteRoom({ id: roomId, room_no: st.roomNo, requirePhoto: true });
                                  return;
                                }
                              }
                              await logHousekeepingAction({
                                roomId,
                                roomNo: st.roomNo,
                                location: st.location || null,
                                cleanType: "stayover",
                                action: "done",
                                staffName,
                              });
                              const next = await updateStayoverRoom(bizDateStr, roomId, {
                                ...st,
                                status: "done",
                                doneBy: staffName || "แม่บ้าน",
                                doneAt: new Date().toISOString(),
                              });
                              setStayoverMap(next);
                            }}
                            className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs"
                          >
                            ✅ เสร็จ
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          );
        })()}

        {filteredPendingInspections.length > 0 && (
          <div className="bg-purple-700 text-white rounded-2xl p-3.5 shadow-lg space-y-2 border-2 border-purple-300">
            <div className="flex items-center justify-between">
              <span className="font-black text-sm flex items-center gap-1.5">
                <span className="animate-bounce inline-block">🔔</span>
                รอตรวจห้องก่อนเช็คเอาท์ ({filteredPendingInspections.length} ห้อง)
              </span>
              <span className="text-[10px] bg-white/20 px-2 py-0.5 rounded-full font-bold">ด่วน</span>
            </div>
            <div className="space-y-1.5">
              {filteredPendingInspections.map(insp => (
                <button
                  key={insp.id}
                  type="button"
                  onClick={() => setActiveInspection(insp)}
                  className="w-full bg-white hover:bg-purple-50 text-slate-900 rounded-xl px-3.5 py-2.5 flex items-center justify-between shadow-xs active:scale-98 transition-all"
                >
                  <div className="text-left">
                    <div className="font-black text-base text-purple-900">
                      🔍 ห้อง {insp.room_no}
                      {insp.location && (
                        <span className="ml-1.5 text-xs font-bold text-slate-500">({insp.location})</span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      เรียกโดย {insp.requested_by || "ฟรอนต์"} •{" "}
                      {new Date(insp.requested_at).toLocaleTimeString("th-TH", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}{" "}
                      น.
                    </div>
                  </div>
                  <span className="px-3 py-1.5 rounded-lg bg-purple-600 text-white font-black text-xs shrink-0">
                    ส่งผลตรวจ ▶
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {filteredRooms.length === 0 ? (
          <div className="bg-white rounded-2xl p-8 text-center shadow-sm border border-slate-200">
            <div className="text-5xl mb-4">✨</div>
            <h3 className="text-xl font-bold text-slate-700">
              {selectedLocation
                ? `สาขา ${selectedLocation} ไม่มีห้องต้องทำความสะอาด`
                : "ไม่มีห้องต้องทำความสะอาด"}
            </h3>
            <p className="text-slate-500 mt-2">
              {selectedLocation && scopedAllRooms.length > 0
                ? `ทุกห้องใน ${selectedLocation} สะอาดแล้ว (ยังมีอีก ${scopedAllRooms.length} ห้องในสาขาอื่น)`
                : "ทุกห้องสะอาดเรียบร้อยแล้ว!"}
            </p>
          </div>
        ) : (
          <div className="space-y-5">
            {orderedGroupLocations.map(location => (
              <div key={location} className="bg-white rounded-2xl p-4 shadow-sm border border-slate-200">
                <h2 className="text-lg font-bold text-slate-800 mb-3 border-b pb-2">{location}</h2>
                <div className="grid grid-cols-2 gap-3">
                  {groupedRooms[location].map(room => {
                    const isHouse = isHousePrimaryType(resolveRoomPrimaryType(room.id, room.room_type, roomMainTypesMap));
                    return (
                      <button
                        key={room.id}
                        type="button"
                        onClick={() => handleTap(room)}
                        className={`relative w-full aspect-square flex flex-col items-center justify-center rounded-2xl border-4 transition-all active:scale-95 select-none ${
                          room.status === "dirty"
                            ? "bg-orange-50 border-orange-400 text-orange-700 shadow-md"
                            : "bg-yellow-100 border-yellow-400 text-yellow-800 shadow-md"
                        } ${room.incoming_today ? "ring-4 ring-rose-300 border-rose-500" : ""}`}
                      >
                        {room.incoming_today && (
                          <span className="absolute top-2 left-2 bg-rose-600 text-white text-[10px] font-black px-1.5 py-0.5 rounded animate-pulse">
                            🚨 ด่วน! มีจอง
                          </span>
                        )}
                        {isHouse && (
                          <span className="absolute bottom-2 left-2 bg-white/80 text-slate-700 text-[10px] font-bold px-1.5 py-0.5 rounded">
                            🏠 30 น.
                          </span>
                        )}
                        <span className="text-4xl font-black tracking-tighter mb-1">{room.room_no}</span>
                        <span className="text-sm font-bold opacity-85">
                          {room.status === "dirty" ? "รอทำความสะอาด" : "กำลังทำความสะอาด"}
                        </span>
                        {room.status === "cleaning" && (
                          <>
                            <div className="absolute top-2 right-2 flex gap-1">
                              <span className="w-2.5 h-2.5 rounded-full bg-yellow-500 animate-ping" />
                            </div>
                            <span
                              role="button"
                              onClick={e => {
                                e.stopPropagation();
                                setNoteRoom({ id: room.id, room_no: room.room_no });
                              }}
                              className="absolute bottom-2 right-2 bg-white/95 border border-slate-300 text-slate-800 text-xs font-bold px-2 py-1 rounded-lg shadow-xs"
                              title="ถ่ายรูป/หมายเหตุ/ของลืม"
                            >
                              📷 รูป
                            </span>
                          </>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {noteRoom && (
        <CleaningNoteModal
          roomId={noteRoom.id}
          roomNo={noteRoom.room_no}
          requirePhotoNotice={Boolean(noteRoom.requirePhoto)}
          onClose={() => setNoteRoom(null)}
        />
      )}

      {activeInspection && (
        <RoomInspectionModal
          inspection={activeInspection}
          staffName={staffName}
          onClose={() => setActiveInspection(null)}
          onSaved={() => {
            setActiveInspection(null);
            fetchPendingInspections(false);
          }}
        />
      )}
    </div>
  );
}
