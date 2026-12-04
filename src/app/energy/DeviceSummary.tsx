"use client";

import type { DeviceOnlineMap, TuyaSyncStatus } from "./page";

type Room = {
  id: string;
  room_no: string;
  room_type: string;
  tuya_device_id: string | null;
  location: string | null;
  last_active_at: string | null;
  latest_wattage: number | null;
  sort_order: number;
};

export default function DeviceSummary({
  rooms,
  dateOffset,
  tuyaSyncStatus,
  tuyaDeviceOnlineMap = {},
}: {
  rooms: Room[];
  dateOffset: number;
  tuyaSyncStatus?: TuyaSyncStatus | null;
  tuyaDeviceOnlineMap?: DeviceOnlineMap;
}) {
  const isApiDown = dateOffset === 0 && Boolean(tuyaSyncStatus && !tuyaSyncStatus.ok);

  const isOnline = (room: Room) => {
    if (dateOffset !== 0) return true;
    const mapped = tuyaDeviceOnlineMap[room.id];
    if (mapped && mapped.checked_at) {
      const age = Date.now() - new Date(mapped.checked_at).getTime();
      if (age < 20 * 60 * 1000) return Boolean(mapped.online);
    }
    if (!room.last_active_at) return false;
    const diff = new Date().getTime() - new Date(room.last_active_at).getTime();
    return diff < 15 * 60 * 1000;
  };

  const stats = rooms.reduce((acc, room) => {
    const loc = room.location || "ไม่ได้ระบุสถานที่";
    if (!acc[loc]) {
      acc[loc] = { total: 0, online: 0, offline: 0, unknown: 0, inUse: 0, standby: 0 };
    }
    acc[loc].total += 1;
    if (isApiDown) {
      acc[loc].unknown += 1;
      return acc;
    }

    const online = isOnline(room);
    const wattage = room.latest_wattage || 0;
    
    if (online) {
      acc[loc].online += 1;
      if (wattage > 0) acc[loc].inUse += 1;
      else acc[loc].standby += 1;
    } else {
      acc[loc].offline += 1;
    }
    return acc;
  }, {} as Record<string, { total: number; online: number; offline: number; unknown: number; inUse: number; standby: number }>);

  
  const totalStats = Object.values(stats).reduce((acc, curr) => {
    acc.total += curr.total;
    acc.online += curr.online;
    acc.offline += curr.offline;
    acc.unknown += curr.unknown;
    acc.inUse += curr.inUse;
    acc.standby += curr.standby;
    return acc;
  }, { total: 0, online: 0, offline: 0, unknown: 0, inUse: 0, standby: 0 });

  stats["รวม"] = totalStats;

const sortedLocations = Object.keys(stats).sort((a, b) => {
    if (a === "รวม") return -1;
    if (b === "รวม") return 1;
    if (a === "ไม่ได้ระบุสถานที่") return 1;
    if (b === "ไม่ได้ระบุสถานที่") return -1;
    return a.localeCompare(b, 'th');
  });

  return (
    <div className="space-y-4">
      {isApiDown && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl p-3.5 text-xs text-amber-900">
          <strong>⚠️ ยังไม่สามารถยืนยันสถานะออนไลน์/ออฟไลน์ของตัววัดไฟได้</strong> เนื่องจาก Tuya Cloud API ส่งค่าผิดพลาดกลับมา
          {tuyaSyncStatus?.error_code ? ` (Code ${tuyaSyncStatus.error_code}: ${tuyaSyncStatus.error_msg || ""})` : ""} — ตัววัดไฟในห้องพักอาจยังเชื่อมต่อ Wi-Fi ปกติอยู่ ไม่ถือว่าออฟไลน์
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
        {sortedLocations.map((loc) => {
          const data = stats[loc];
          return (
            <div key={loc} className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden flex flex-col">
              <div className="bg-slate-50 px-4 py-3 border-b border-slate-100 flex justify-between items-center">
                <h3 className="font-bold text-slate-800">{loc}</h3>
                <span className="bg-slate-200 text-slate-700 text-xs font-bold px-2 py-1 rounded-full">
                  รวม {data.total}
                </span>
              </div>
              
              {isApiDown ? (
                <div className="p-4 flex flex-col items-center justify-center text-center flex-1">
                  <div className="w-full bg-amber-50 border border-amber-200 rounded-lg p-4">
                    <div className="text-amber-600 text-xs font-bold mb-1">⚠️ ไม่สามารถเช็คสถานะได้ (API ขัดข้อง)</div>
                    <div className="text-2xl font-black text-amber-700 leading-none">{data.unknown} เครื่อง</div>
                    <div className="text-[11px] text-amber-600 mt-1.5">กรุณาตรวจสอบคีย์ Tuya Cloud ก่อน</div>
                  </div>
                </div>
              ) : (
                <div className="p-4 grid grid-cols-2 gap-3 flex-1">
                  <div className="bg-emerald-50 rounded-lg p-3 flex flex-col items-center justify-center text-center">
                    <span className="text-emerald-500 text-[10px] font-bold mb-1 uppercase tracking-wider">ออนไลน์</span>
                    <span className="text-2xl font-black text-emerald-600 leading-none">{data.online}</span>
                  </div>
                  
                  <div className="bg-red-50 rounded-lg p-3 flex flex-col items-center justify-center text-center">
                    <span className="text-red-500 text-[10px] font-bold mb-1 uppercase tracking-wider">ออฟไลน์</span>
                    <span className="text-2xl font-black text-red-600 leading-none">{data.offline}</span>
                  </div>
                  
                  <div className="bg-amber-50 rounded-lg p-3 flex flex-col items-center justify-center text-center">
                    <span className="text-amber-500 text-[10px] font-bold mb-1 uppercase tracking-wider">ใช้งานอยู่</span>
                    <span className="text-xl font-black text-amber-600 leading-none">{data.inUse}</span>
                  </div>
                  
                  <div className="bg-slate-50 rounded-lg p-3 flex flex-col items-center justify-center text-center border border-slate-100">
                    <span className="text-slate-400 text-[10px] font-bold mb-1 uppercase tracking-wider">สแตนด์บาย</span>
                    <span className="text-xl font-black text-slate-500 leading-none">{data.standby}</span>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
