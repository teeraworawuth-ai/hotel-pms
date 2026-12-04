"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import EnergyGraph from "@/app/components/EnergyGraph";

export default function OfflineSensors({
  dateOffset = 0,
  tuyaSyncStatus: externalSyncStatus,
}: {
  dateOffset?: number;
  tuyaSyncStatus?: any;
}) {
  const [data, setData] = useState<any[]>([]);
  const [internalSyncStatus, setInternalSyncStatus] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  const effectiveSyncStatus = externalSyncStatus !== undefined ? externalSyncStatus : internalSyncStatus;

  const fetchData = async () => {
    setLoading(true);
    if (externalSyncStatus === undefined) {
      const { data: statusRow } = await supabase
        .from("system_settings")
        .select("value")
        .eq("key", "tuya_sync_status")
        .maybeSingle();
      if (statusRow?.value) setInternalSyncStatus(statusRow.value);
    }

    const { data: rooms } = await supabase
      .from("rooms")
      .select("id, room_no, location, last_active_at, tuya_device_id, sort_order")
      .not("tuya_device_id", "is", null)
      .neq("tuya_device_id", "");

    if (rooms && rooms.length > 0) {
      const targetDate = new Date();
      targetDate.setDate(targetDate.getDate() + dateOffset);
      const startOfDay = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate(), 6, 45, 0);
      const nextDate = new Date(targetDate);
      nextDate.setDate(nextDate.getDate() + 1);
      const endOfDay = new Date(nextDate.getFullYear(), nextDate.getMonth(), nextDate.getDate(), 6, 44, 59);

      const startIso = startOfDay.toISOString();
      const endIso = endOfDay.toISOString();

      // ดึง log แบบขนานตาม room_id เพื่อใช้ Index room_id (เร็วขึ้น ~50 เท่า)
      const logsByRoom: Record<string, number[]> = {};
      await Promise.all(
        rooms.map(async (room) => {
          const { data: rLogs } = await supabase
            .from("energy_logs")
            .select("recorded_at")
            .eq("room_id", room.id)
            .gte("recorded_at", startIso)
            .lte("recorded_at", endIso)
            .limit(1000);
          logsByRoom[room.id] = (rLogs || [])
            .map((l: any) => new Date(l.recorded_at).getTime())
            .filter(Number.isFinite)
            .sort((a, b) => a - b);
        })
      );

      const offlineRooms = [];
      const now = new Date();
      const checkEndTime = dateOffset === 0 ? Math.min(now.getTime(), endOfDay.getTime()) : endOfDay.getTime();
      const GAP_THRESHOLD_MS = 25 * 60 * 1000;

      for (const room of rooms) {
        const roomLogs = logsByRoom[room.id] || [];
        let hasGap = false;

        if (roomLogs.length === 0) {
          hasGap = true;
        } else {
          for (let i = 1; i < roomLogs.length; i++) {
            if (roomLogs[i] - roomLogs[i - 1] > GAP_THRESHOLD_MS) {
              hasGap = true;
              break;
            }
          }
          if (!hasGap) {
            const lastLogTime = roomLogs[roomLogs.length - 1];
            if (checkEndTime - lastLogTime > GAP_THRESHOLD_MS) {
              hasGap = true;
            }
          }
        }

        if (hasGap) {
          offlineRooms.push(room);
        }
      }

      offlineRooms.sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
      setData(offlineRooms);
    }
    setLoading(false);
  };

  useEffect(() => {
    fetchData();
    let interval: any;
    if (dateOffset === 0) {
      interval = setInterval(fetchData, 60000);
    }
    return () => {
      if (interval) clearInterval(interval);
    }
  }, [dateOffset]);

  if (loading && data.length === 0) return <div className="py-10 text-center text-slate-500">กำลังตรวจสอบสถานะอุปกรณ์...</div>;

  if (data.length === 0) return (
    <div className="py-20 text-center bg-white rounded-xl shadow-sm border border-slate-200 flex flex-col items-center justify-center">
      <div className="text-4xl mb-3">🟢</div>
      <h3 className="text-lg font-bold text-slate-700">ไม่มีอุปกรณ์ออฟไลน์</h3>
      <p className="text-slate-500 text-sm mt-1">ทุกห้องเชื่อมต่อปกติและไม่มีประวัติการขาดสัญญาณเกิน 25 นาที</p>
    </div>
  );

  const isApiDown = dateOffset === 0 && Boolean(effectiveSyncStatus && !effectiveSyncStatus.ok);

  return (
    <div className="space-y-4">
      {isApiDown && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 text-xs text-amber-900">
          <strong>⚠️ ข้อมูลที่ขาดหายด้านล่างอาจไม่ได้เกิดจากตัววัดไฟหรือ Wi-Fi ในห้องพักหลุด</strong> — ขณะนี้ Tuya Cloud API ขัดข้อง
          {effectiveSyncStatus?.error_code ? ` (Code ${effectiveSyncStatus.error_code}: ${effectiveSyncStatus.error_msg || ""})` : ""} ทำให้ระบบดึงบันทึกไฟฟ้าไม่ได้ชั่วคราว กรุณาตรวจสอบคีย์ที่ <strong>ตั้งค่า → ตั้งค่าคีย์ Tuya</strong> ก่อนตรวจสอบอุปกรณ์จริง
        </div>
      )}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
        {data.map(room => (
          <div key={room.id} className="bg-white rounded-2xl shadow-sm border-slate-200 overflow-hidden flex flex-col h-full border">
            <div className="bg-slate-100 px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-lg font-black text-slate-800">{room.room_no}</span>
                {room.location && <span className="bg-slate-200 text-slate-600 px-2 py-0.5 rounded text-[10px] font-bold">{room.location}</span>}
              </div>
              <div className={`${isApiDown ? "bg-amber-50 text-amber-700 border-amber-200" : "bg-red-50 text-red-600 border-red-200"} px-2 py-1 rounded text-xs font-bold border`}>
                {isApiDown ? "API ขัดข้อง" : "พบปัญหาการเชื่อมต่อ"}
              </div>
            </div>
            <div className="p-4 flex-1">
              <EnergyGraph roomId={room.id} dateOffset={dateOffset} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
