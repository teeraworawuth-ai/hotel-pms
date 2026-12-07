"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { businessWindow } from "@/lib/stayWindow";
import { PrimaryRoomType } from "@/lib/earlyCheckin";
import { getCleanLimitMins, isHousePrimaryType, resolveRoomPrimaryType } from "@/lib/housekeeping";

interface Props {
  dateOffset: number;
}

// แม่บ้านทำความสะอาดห้องเกินเกณฑ์ (ห้องปกติ 15 นาที / ประเภทบ้าน 30 นาที) — ตัดรอบตามวันธุรกิจ 06:45 - 06:44
export default function HousekeepingOvertime({ dateOffset }: Props) {
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      try {
        const { start, end } = businessWindow(dateOffset);
        const [logRes, roomRes, mainTypeRes] = await Promise.all([
          supabase
            .from("housekeeping_logs")
            .select("*")
            .gte("started_at", start.toISOString())
            .lte("started_at", end.toISOString())
            .neq("status", "cancelled")
            .order("started_at", { ascending: false }),
          supabase.from("rooms").select("id, room_type"),
          supabase.from("system_settings").select("value").eq("key", "room_main_types").maybeSingle(),
        ]);

        if (logRes.error) { setRows([]); return; }
        const roomTypeMap = new Map<string, string>((roomRes.data || []).map((r: any) => [r.id, r.room_type]));
        const mainTypesMap = (mainTypeRes.data?.value as Record<string, PrimaryRoomType>) || {};

        const now = Date.now();
        const over = (logRes.data || [])
          .map((r: any) => {
            const s = new Date(r.started_at).getTime();
            const e = r.finished_at ? new Date(r.finished_at).getTime() : now;
            const pType = r.room_primary_type || resolveRoomPrimaryType(r.room_id, roomTypeMap.get(r.room_id), mainTypesMap);
            const limit = Number(r.limit_mins) > 0 ? Number(r.limit_mins) : getCleanLimitMins(pType);
            return {
              ...r,
              mins: Math.max(0, Math.round((e - s) / 60000)),
              ongoing: !r.finished_at,
              limitMins: limit,
              isHouse: isHousePrimaryType(pType),
            };
          })
          .filter((r: any) => r.mins > r.limitMins);
        setRows(over);
      } finally {
        setLoading(false);
      }
    };
    load();
  }, [dateOffset]);

  if (loading || rows.length === 0) return null;

  const fmt = (iso: string) =>
    new Date(iso).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" });

  return (
    <div className="mb-6 bg-white rounded-xl shadow-sm border border-amber-200 overflow-hidden">
      <div className="bg-amber-50 px-4 py-2 border-b border-amber-200 text-sm font-bold text-amber-800">
        🧹 แม่บ้านทำความสะอาดเกินเกณฑ์ (ห้องปกติ 15 น. / บ้าน 30 น.) — {rows.length} รายการ
      </div>
      <div className="divide-y divide-slate-100">
        {rows.map(r => (
          <div key={r.id} className="px-4 py-2 flex flex-wrap items-center gap-2.5 text-sm">
            <span className="font-black text-slate-800">
              {r.room_no}
              {r.isHouse && <span className="ml-1 text-[10px] bg-indigo-50 text-indigo-700 px-1 py-0.5 rounded font-bold">🏠บ้าน</span>}
            </span>
            {r.location && (
              <span className="text-[11px] bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded font-bold">{r.location}</span>
            )}
            {r.staff_name && (
              <span className="text-xs bg-blue-50 text-blue-700 px-1.5 py-0.5 rounded font-bold">👤 {r.staff_name}</span>
            )}
            <span className="text-slate-500">
              {fmt(r.started_at)} - {r.ongoing ? "ยังไม่กดเสร็จ" : fmt(r.finished_at)}
            </span>
            <span className="font-bold text-red-600">
              {r.mins} นาที <span className="text-xs font-normal text-slate-400">(เกณฑ์ ≤{r.limitMins} น.)</span>
            </span>
            {r.overtime_reason && <span className="text-amber-700 text-xs font-semibold">⏱️ {r.overtime_reason}</span>}
            {r.note && <span className="text-slate-500 text-xs">📝 {r.note}</span>}
            {(r.photo_urls || []).map((u: string, i: number) => (
              <a key={u} href={u} target="_blank" rel="noreferrer" className="text-blue-600 text-xs underline">
                📷 รูป{i + 1}
              </a>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
