"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { businessWindow } from "@/lib/stayWindow";
import { PrimaryRoomType } from "@/lib/earlyCheckin";
import {
  cleanupOldHousekeepingData,
  DEFAULT_CLEAN_LIMIT_MINS,
  getCleanLimitMins,
  getPrimaryTypeLabel,
  HK_RETENTION_DAYS,
  HOUSE_CLEAN_LIMIT_MINS,
  HousekeepingLogRow,
  isHousePrimaryType,
  resolveRoomPrimaryType,
  RoomInspection,
} from "@/lib/housekeeping";

type RangeMode = "day" | "7d" | "30d" | "90d" | "month" | "custom";
type SubView = "logs" | "staff" | "issues" | "crosscheck";

interface Props {
  dateOffset: number;
}

const BKK_MS = 7 * 3600000;

function toBkkDateStr(d: Date): string {
  return new Date(d.getTime() + BKK_MS).toISOString().slice(0, 10);
}

function bizStartIso(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 6, 45, 0, 0) - BKK_MS).toISOString();
}

function bizEndIso(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1, 6, 44, 59, 999) - BKK_MS).toISOString();
}

function fmtDateTime(iso?: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  return d.toLocaleString("th-TH", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtTime(iso?: string | null): string {
  if (!iso) return "-";
  return new Date(iso).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" });
}

function csvCell(val: any): string {
  const s = String(val ?? "").replace(/"/g, '""');
  return `"${s}"`;
}

export default function HousekeepingReport({ dateOffset }: Props) {
  const [rangeMode, setRangeMode] = useState<RangeMode>("day");
  const [customFrom, setCustomFrom] = useState<string>(() => businessWindow(dateOffset).dateStr);
  const [customTo, setCustomTo] = useState<string>(() => businessWindow(dateOffset).dateStr);
  const [subView, setSubView] = useState<SubView>("logs");

  const [locationFilter, setLocationFilter] = useState<string>("ALL");
  const [staffFilter, setStaffFilter] = useState<string>("ALL");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [searchRoom, setSearchRoom] = useState<string>("");

  const [loading, setLoading] = useState(true);
  const [cleaningUp, setCleaningUp] = useState(false);
  const [sqlNotice, setSqlNotice] = useState<string>("");
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  const [logs, setLogs] = useState<HousekeepingLogRow[]>([]);
  const [inspections, setInspections] = useState<RoomInspection[]>([]);
  const [checkouts, setCheckouts] = useState<any[]>([]);
  const [anomalies, setAnomalies] = useState<any[]>([]);
  const [roomsMap, setRoomsMap] = useState<Map<string, { room_no: string; room_type: string; location: string | null }>>(new Map());
  const [roomMainTypesMap, setRoomMainTypesMap] = useState<Record<string, PrimaryRoomType>>({});

  // คำนวณช่วงวันธุรกิจ (06:45 - 06:44)
  const { startIso, endIso, fromYmd, toYmd, rangeLabel } = useMemo(() => {
    const todayBiz = businessWindow(0).dateStr;
    if (rangeMode === "day") {
      const w = businessWindow(dateOffset);
      return {
        startIso: w.start.toISOString(),
        endIso: w.end.toISOString(),
        fromYmd: w.dateStr,
        toYmd: w.dateStr,
        rangeLabel: `วันธุรกิจ ${new Date(`${w.dateStr}T00:00:00`).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" })} (06:45–06:44)`,
      };
    }
    if (rangeMode === "7d" || rangeMode === "30d" || rangeMode === "90d") {
      const days = rangeMode === "7d" ? 6 : rangeMode === "30d" ? 29 : 89;
      const fromW = businessWindow(-days);
      const toW = businessWindow(0);
      return {
        startIso: fromW.start.toISOString(),
        endIso: toW.end.toISOString(),
        fromYmd: fromW.dateStr,
        toYmd: toW.dateStr,
        rangeLabel: `ย้อนหลัง ${days + 1} วัน (${fromW.dateStr} ถึง ${toW.dateStr})`,
      };
    }
    if (rangeMode === "month") {
      const firstOfMonth = `${todayBiz.slice(0, 7)}-01`;
      return {
        startIso: bizStartIso(firstOfMonth),
        endIso: bizEndIso(todayBiz),
        fromYmd: firstOfMonth,
        toYmd: todayBiz,
        rangeLabel: `เดือนนี้ (${firstOfMonth} ถึง ${todayBiz})`,
      };
    }
    const f = customFrom <= customTo ? customFrom : customTo;
    const t = customFrom <= customTo ? customTo : customFrom;
    return {
      startIso: bizStartIso(f),
      endIso: bizEndIso(t),
      fromYmd: f,
      toYmd: t,
      rangeLabel: `กำหนดเอง (${f} ถึง ${t})`,
    };
  }, [rangeMode, dateOffset, customFrom, customTo]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setSqlNotice("");
    try {
      const [logRes, roomRes, mainTypeRes, checkoutRes, inspRes] = await Promise.all([
        supabase
          .from("housekeeping_logs")
          .select("*")
          .gte("started_at", startIso)
          .lte("started_at", endIso)
          .order("started_at", { ascending: false })
          .limit(2000),
        supabase.from("rooms").select("id, room_no, room_type, location"),
        supabase.from("system_settings").select("value").eq("key", "room_main_types").maybeSingle(),
        supabase
          .from("bookings")
          .select("id, room_id, guest_name, actual_check_out_time, check_out_time, status")
          .eq("status", "checked_out")
          .gte("actual_check_out_time", startIso)
          .lte("actual_check_out_time", endIso)
          .order("actual_check_out_time", { ascending: false })
          .limit(2000),
        supabase
          .from("room_inspections")
          .select("*")
          .gte("created_at", startIso)
          .lte("created_at", endIso)
          .order("created_at", { ascending: false })
          .limit(2000),
      ]);

      const rMap = new Map<string, { room_no: string; room_type: string; location: string | null }>();
      (roomRes.data || []).forEach((r: any) =>
        rMap.set(r.id, { room_no: r.room_no, room_type: r.room_type, location: r.location || null })
      );
      setRoomsMap(rMap);
      setRoomMainTypesMap((mainTypeRes.data?.value as Record<string, PrimaryRoomType>) || {});
      setLogs((logRes.data as HousekeepingLogRow[]) || []);
      setCheckouts(checkoutRes.data || []);

      if (inspRes.error) {
        setInspections([]);
        setSqlNotice(
          "ยังไม่ได้อัปเกรดตารางด่านตรวจห้อง (room_inspections) ใน Supabase — กรุณานำไฟล์ upgrade_housekeeping_v2.sql ไปวางรันใน Supabase SQL Editor เพื่อเปิดใช้งานด่านตรวจห้องและคอลัมน์เสริมครบ 100%"
        );
      } else {
        setInspections((inspRes.data as RoomInspection[]) || []);
      }

      // ดึงความผิดปกติมิเตอร์ไฟ (เฉพาะโหมดรายวันเพื่อไม่ให้ query หนักเกินไป)
      if (rangeMode === "day") {
        try {
          const res = await fetch(`/api/audit/anomalies?dateOffset=${dateOffset}&includeReviewed=true`);
          if (res.ok) {
            const json = await res.json();
            setAnomalies(Array.isArray(json?.anomalies) ? json.anomalies : []);
          } else {
            setAnomalies([]);
          }
        } catch {
          setAnomalies([]);
        }
      } else {
        setAnomalies([]);
      }
    } finally {
      setLoading(false);
    }
  }, [startIso, endIso, rangeMode, dateOffset]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // จับคู่ inspection ตาม id หรือ (room_id + เวลาใกล้เคียง)
  const inspectionById = useMemo(() => {
    const m = new Map<string, RoomInspection>();
    inspections.forEach(i => m.set(i.id, i));
    return m;
  }, [inspections]);

  // คำนวณ enriched logs
  const enrichedLogs = useMemo(() => {
    const nowMs = Date.now();
    return logs.map(l => {
      const rInfo = roomsMap.get(l.room_id);
      const roomNo = l.room_no || rInfo?.room_no || "-";
      const location = l.location || rInfo?.location || "ไม่ระบุสาขา";
      const pType =
        l.room_primary_type ||
        resolveRoomPrimaryType(l.room_id, rInfo?.room_type, roomMainTypesMap);
      const limitMins = Number(l.limit_mins) > 0 ? Number(l.limit_mins) : getCleanLimitMins(pType);
      const startMs = new Date(l.started_at).getTime();
      const endMs = l.finished_at ? new Date(l.finished_at).getTime() : nowMs;
      const durationMins = l.status === "cancelled" ? 0 : Math.max(0, Math.round((endMs - startMs) / 60000));
      const waitMins = l.dirty_at
        ? Math.max(0, Math.round((startMs - new Date(l.dirty_at).getTime()) / 60000))
        : null;
      const isOvertime = l.status !== "cancelled" && durationMins > limitMins;

      // หาผลตรวจห้องก่อนออก (ถ้ามี)
      let insp: RoomInspection | undefined = l.inspection_id ? inspectionById.get(l.inspection_id) : undefined;
      if (!insp) {
        insp = inspections.find(
          it =>
            it.room_id === l.room_id &&
            it.status !== "cancelled" &&
            Math.abs(new Date(it.created_at).getTime() - startMs) <= 4 * 3600000
        );
      }

      return {
        ...l,
        roomNo,
        location,
        primaryType: pType,
        isHouse: isHousePrimaryType(pType),
        limitMins,
        durationMins,
        waitMins,
        isOvertime,
        cleanerName: l.staff_name || "ไม่ระบุชื่อ",
        cleanType: l.clean_type || "checkout",
        inspection: insp || null,
      };
    });
  }, [logs, roomsMap, roomMainTypesMap, inspectionById, inspections]);

  // รายชื่อสาขาและแม่บ้านสำหรับ filter
  const allLocations = useMemo(() => {
    const s = new Set<string>();
    enrichedLogs.forEach(l => s.add(l.location));
    inspections.forEach(i => i.location && s.add(i.location));
    roomsMap.forEach(r => r.location && s.add(r.location));
    return Array.from(s).sort();
  }, [enrichedLogs, inspections, roomsMap]);

  const allStaff = useMemo(() => {
    const s = new Set<string>();
    enrichedLogs.forEach(l => s.add(l.cleanerName));
    inspections.forEach(i => i.inspector_name && s.add(i.inspector_name));
    return Array.from(s).sort();
  }, [enrichedLogs, inspections]);

  // กรองรายการ
  const filteredLogs = useMemo(() => {
    const q = searchRoom.trim().toLowerCase();
    return enrichedLogs.filter(l => {
      if (locationFilter !== "ALL" && l.location !== locationFilter) return false;
      if (staffFilter !== "ALL" && l.cleanerName !== staffFilter && l.inspection?.inspector_name !== staffFilter) return false;
      if (statusFilter === "done" && l.status !== "done") return false;
      if (statusFilter === "overtime" && !l.isOvertime) return false;
      if (statusFilter === "cleaning" && l.status !== "cleaning") return false;
      if (statusFilter === "cancelled" && l.status !== "cancelled") return false;
      if (statusFilter === "issue" && !(l.note || l.lost_found_note || (l.photo_urls || []).length > 0 || l.inspection?.status === "issue")) return false;
      if (q && !l.roomNo.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [enrichedLogs, locationFilter, staffFilter, statusFilter, searchRoom]);

  const filteredInspections = useMemo(() => {
    const q = searchRoom.trim().toLowerCase();
    return inspections.filter(i => {
      const loc = i.location || roomsMap.get(i.room_id)?.location || "ไม่ระบุสาขา";
      const rNo = i.room_no || roomsMap.get(i.room_id)?.room_no || "-";
      if (locationFilter !== "ALL" && loc !== locationFilter) return false;
      if (staffFilter !== "ALL" && (i.inspector_name || "ไม่ระบุชื่อ") !== staffFilter) return false;
      if (q && !rNo.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [inspections, locationFilter, staffFilter, searchRoom, roomsMap]);

  // KPI ด้านบน
  const kpi = useMemo(() => {
    const doneRows = filteredLogs.filter(l => l.status === "done");
    const houseDone = doneRows.filter(l => l.isHouse).length;
    const stayoverDone = doneRows.filter(l => l.cleanType === "stayover").length;
    const checkoutDone = doneRows.length - stayoverDone;
    const ongoing = filteredLogs.filter(l => l.status === "cleaning").length;
    const cancelled = filteredLogs.filter(l => l.status === "cancelled").length;
    const overtime = filteredLogs.filter(l => l.isOvertime).length;
    const avgDuration =
      doneRows.length > 0
        ? Math.round(doneRows.reduce((s, r) => s + r.durationMins, 0) / doneRows.length)
        : 0;
    const withWait = doneRows.filter(r => r.waitMins !== null);
    const avgWait =
      withWait.length > 0
        ? Math.round(withWait.reduce((s, r) => s + (r.waitMins || 0), 0) / withWait.length)
        : null;
    const totalDamage = filteredInspections
      .filter(i => i.status === "issue")
      .reduce((s, i) => s + Number(i.damage_amount || 0), 0);
    const issueCount =
      filteredInspections.filter(i => i.status === "issue" || i.lost_found_note).length +
      filteredLogs.filter(l => (l.note || l.lost_found_note || (l.photo_urls || []).length > 0) && l.inspection?.status !== "issue").length;
    return {
      totalDone: doneRows.length,
      checkoutDone,
      stayoverDone,
      houseDone,
      ongoing,
      cancelled,
      overtime,
      avgDuration,
      avgWait,
      inspectedCount: filteredInspections.filter(i => i.status === "ok" || i.status === "issue").length,
      skippedInspectCount: filteredInspections.filter(i => i.status === "skipped_ok").length,
      totalDamage,
      issueCount,
    };
  }, [filteredLogs, filteredInspections]);

  // สรุปรายแม่บ้าน (แยกจำนวนรอบทำความสะอาด และจำนวนรอบตรวจห้อง!)
  const staffSummary = useMemo(() => {
    type Row = {
      name: string;
      cleanNormal: number;
      cleanHouse: number;
      cleanStayover: number;
      totalDone: number;
      overtime: number;
      cancelled: number;
      totalMins: number;
      photosCount: number;
      inspectedOk: number;
      inspectedIssue: number;
      damageFound: number;
    };
    const map = new Map<string, Row>();
    const ensure = (name: string): Row => {
      const k = name || "ไม่ระบุชื่อ";
      if (!map.has(k)) {
        map.set(k, {
          name: k,
          cleanNormal: 0,
          cleanHouse: 0,
          cleanStayover: 0,
          totalDone: 0,
          overtime: 0,
          cancelled: 0,
          totalMins: 0,
          photosCount: 0,
          inspectedOk: 0,
          inspectedIssue: 0,
          damageFound: 0,
        });
      }
      return map.get(k)!;
    };

    filteredLogs.forEach(l => {
      const r = ensure(l.cleanerName);
      if (l.status === "done") {
        r.totalDone += 1;
        r.totalMins += l.durationMins;
        if (l.cleanType === "stayover") r.cleanStayover += 1;
        else if (l.isHouse) r.cleanHouse += 1;
        else r.cleanNormal += 1;
      } else if (l.status === "cancelled") {
        r.cancelled += 1;
      }
      if (l.isOvertime) r.overtime += 1;
      r.photosCount += (l.photo_urls || []).length;
    });

    filteredInspections.forEach(i => {
      if (i.status === "ok" || i.status === "issue") {
        const r = ensure(i.inspector_name || "ไม่ระบุชื่อ");
        if (i.status === "ok") r.inspectedOk += 1;
        if (i.status === "issue") {
          r.inspectedIssue += 1;
          r.damageFound += Number(i.damage_amount || 0);
        }
        r.photosCount += (i.photo_urls || []).length;
      }
    });

    return Array.from(map.values()).sort((a, b) => b.totalDone + b.inspectedOk + b.inspectedIssue - (a.totalDone + a.inspectedOk + a.inspectedIssue));
  }, [filteredLogs, filteredInspections]);

  // ตรวจชนกับเช็คเอาท์จริง (หาเช็คเอาท์ที่ไม่มี log แม่บ้านตามมาภายใน 6 ชม.)
  const crossCheckRows = useMemo(() => {
    const q = searchRoom.trim().toLowerCase();
    return checkouts
      .map((b: any) => {
        const rInfo = roomsMap.get(b.room_id);
        const roomNo = rInfo?.room_no || "-";
        const location = rInfo?.location || "ไม่ระบุสาขา";
        const coMs = new Date(b.actual_check_out_time || b.check_out_time).getTime();
        const matchedClean = enrichedLogs.find(
          l =>
            l.room_id === b.room_id &&
            l.status !== "cancelled" &&
            new Date(l.started_at).getTime() >= coMs - 15 * 60000 &&
            new Date(l.started_at).getTime() <= coMs + 8 * 3600000
        );
        const matchedInsp = inspections.find(
          i =>
            i.booking_id === b.id ||
            (i.room_id === b.room_id &&
              i.status !== "cancelled" &&
              Math.abs(new Date(i.created_at).getTime() - coMs) <= 2 * 3600000)
        );
        return {
          bookingId: b.id,
          roomId: b.room_id,
          roomNo,
          location,
          guestName: b.guest_name || "-",
          checkoutAt: b.actual_check_out_time || b.check_out_time,
          matchedClean: matchedClean || null,
          matchedInsp: matchedInsp || null,
        };
      })
      .filter(r => {
        if (locationFilter !== "ALL" && r.location !== locationFilter) return false;
        if (q && !r.roomNo.toLowerCase().includes(q)) return false;
        return true;
      });
  }, [checkouts, roomsMap, enrichedLogs, inspections, locationFilter, searchRoom]);

  const missingCleanCount = crossCheckRows.filter(r => !r.matchedClean).length;

  // รวมรายการปัญหา / ของเสียหาย / ของลืม / รูปถ่าย
  const issueCards = useMemo(() => {
    const items: {
      id: string;
      kind: "inspection" | "cleaning";
      time: string;
      roomNo: string;
      location: string;
      actor: string;
      badge: string;
      badgeCls: string;
      damage: number;
      depositDeducted: number;
      extraCharged: number;
      note: string;
      lostFound: string;
      itemsList: { label: string; amount: number }[];
      photos: string[];
    }[] = [];

    filteredInspections.forEach(i => {
      if (i.status === "issue" || i.lost_found_note || i.note || (i.photo_urls || []).length > 0) {
        const rInfo = roomsMap.get(i.room_id);
        items.push({
          id: `insp-${i.id}`,
          kind: "inspection",
          time: i.inspected_at || i.created_at,
          roomNo: i.room_no || rInfo?.room_no || "-",
          location: i.location || rInfo?.location || "-",
          actor: i.inspector_name || i.requested_by || "ไม่ระบุชื่อ",
          badge: i.status === "issue" ? "🚨 ตรวจพบเสียหายก่อนออก" : "🎒 บันทึกตรวจห้อง",
          badgeCls: i.status === "issue" ? "bg-rose-100 text-rose-700 border-rose-200" : "bg-amber-100 text-amber-800 border-amber-200",
          damage: Number(i.damage_amount || 0),
          depositDeducted: Number(i.deposit_deducted || 0),
          extraCharged: Number(i.extra_charged || 0),
          note: i.note || "",
          lostFound: i.lost_found_note || "",
          itemsList: Array.isArray(i.issue_items) ? i.issue_items : [],
          photos: i.photo_urls || [],
        });
      }
    });

    filteredLogs.forEach(l => {
      if (l.note || l.lost_found_note || l.overtime_reason || (l.photo_urls || []).length > 0) {
        items.push({
          id: `log-${l.id}`,
          kind: "cleaning",
          time: l.finished_at || l.started_at,
          roomNo: l.roomNo,
          location: l.location,
          actor: l.cleanerName,
          badge: l.lost_found_note ? "🎒 พบของลืมขณะทำห้อง" : l.isOvertime ? "⏱️ หมายเหตุ/เกินเวลา" : "🧹 รูป/หมายเหตุทำห้อง",
          badgeCls: l.lost_found_note ? "bg-amber-100 text-amber-800 border-amber-200" : "bg-blue-100 text-blue-700 border-blue-200",
          damage: 0,
          depositDeducted: 0,
          extraCharged: 0,
          note: [l.overtime_reason ? `[เกินเวลา] ${l.overtime_reason}` : "", l.note || ""].filter(Boolean).join(" • "),
          lostFound: l.lost_found_note || "",
          itemsList: [],
          photos: l.photo_urls || [],
        });
      }
    });

    return items.sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime());
  }, [filteredInspections, filteredLogs, roomsMap]);

  // Export Excel (CSV UTF-8 with BOM)
  const handleExportCsv = () => {
    const headers = [
      "วันที่เริ่มทำ",
      "สาขา",
      "ห้อง",
      "ประเภทห้อง",
      "รอบทำ",
      "ผู้ทำความสะอาด",
      "ผู้กดเสร็จ",
      "เวลารอ(นาที)",
      "เริ่มทำ",
      "เสร็จ",
      "ใช้เวลา(นาที)",
      "เกณฑ์(นาที)",
      "สถานะ",
      "ผู้ตรวจก่อนออก",
      "ผลตรวจก่อนออก",
      "ค่าเสียหาย(บาท)",
      "เหตุผลเกินเวลา",
      "ของลืม",
      "หมายเหตุ",
      "จำนวนรูป",
    ];
    const body = filteredLogs.map(l => [
      toBkkDateStr(new Date(l.started_at)),
      l.location,
      l.roomNo,
      getPrimaryTypeLabel(l.primaryType),
      l.cleanType === "stayover" ? "ระหว่างพัก" : l.cleanType === "reclean" ? "ทำซ้ำ" : "หลังเช็คเอาท์",
      l.cleanerName,
      l.finished_by || l.cleanerName,
      l.waitMins ?? "-",
      fmtTime(l.started_at),
      l.finished_at ? fmtTime(l.finished_at) : "ยังไม่เสร็จ",
      l.durationMins,
      l.limitMins,
      l.status === "cancelled" ? "ยกเลิก" : l.status === "cleaning" ? "กำลังทำ" : l.isOvertime ? "เกินเวลา" : "ปกติ",
      l.inspection?.inspector_name || "-",
      l.inspection
        ? l.inspection.status === "ok"
          ? "ปกติ"
          : l.inspection.status === "issue"
          ? "พบเสียหาย"
          : l.inspection.status === "skipped_ok"
          ? "ฟรอนต์ติ๊กผ่าน"
          : "รอตรวจ"
        : "-",
      l.inspection?.damage_amount || 0,
      l.overtime_reason || "",
      l.lost_found_note || l.inspection?.lost_found_note || "",
      l.note || "",
      (l.photo_urls || []).length + (l.inspection?.photo_urls || []).length,
    ]);
    const csv = "\uFEFF" + [headers, ...body].map(row => row.map(csvCell).join(",")).join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `housekeeping-report_${fromYmd}_to_${toYmd}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleManualCleanup = async () => {
    if (!confirm(`ยืนยันการลบประวัติการทำความสะอาด, ผลตรวจห้อง และไฟล์รูปถ่ายที่เก่ากว่า ${HK_RETENTION_DAYS} วัน (3 เดือน) หรือไม่?`)) {
      return;
    }
    setCleaningUp(true);
    try {
      const res = await cleanupOldHousekeepingData(HK_RETENTION_DAYS);
      alert(
        `ล้างข้อมูลเก่าเกิน ${HK_RETENTION_DAYS} วันเรียบร้อยแล้ว:\n• ลบประวัติทำความสะอาด: ${res.deletedLogs} รายการ\n• ลบประวัติตรวจห้อง: ${res.deletedInspections} รายการ\n• ลบไฟล์รูปภาพ: ${res.deletedPhotos} ไฟล์`
      );
      loadData();
    } finally {
      setCleaningUp(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header + Action Buttons */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-black text-slate-800 flex items-center gap-2">
              <span>🧹</span>
              <span>รายงานทำความสะอาด &amp; ตรวจห้องแม่บ้าน</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {rangeLabel} • เกณฑ์เวลา: ห้องปกติ ≤{DEFAULT_CLEAN_LIMIT_MINS} น. / ประเภทบ้าน ≤{HOUSE_CLEAN_LIMIT_MINS} น. • เก็บข้อมูล {HK_RETENTION_DAYS} วัน (3 เดือน)
            </p>
          </div>
          <div className="no-print flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={loadData}
              className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold"
            >
              🔄 รีเฟรช
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-2xs"
            >
              📥 Export Excel (CSV)
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-2xs"
            >
              🖨️ พิมพ์ A4 / PDF
            </button>
            <button
              type="button"
              onClick={handleManualCleanup}
              disabled={cleaningUp}
              title={`ลบประวัติและรูปที่เก่ากว่า ${HK_RETENTION_DAYS} วัน`}
              className="px-2.5 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold disabled:opacity-50"
            >
              {cleaningUp ? "⏳ กำลังล้าง..." : "🗑️ ล้างเกิน 90 วัน"}
            </button>
          </div>
        </div>

        {/* Range selector + Filters */}
        <div className="no-print flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 text-xs">
          <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-xl">
            {(
              [
                { k: "day", label: "รายวัน (ตามปฏิทิน)" },
                { k: "7d", label: "7 วัน" },
                { k: "30d", label: "30 วัน" },
                { k: "month", label: "เดือนนี้" },
                { k: "90d", label: "3 เดือน (90 วัน)" },
                { k: "custom", label: "กำหนดเอง" },
              ] as { k: RangeMode; label: string }[]
            ).map(item => (
              <button
                key={item.k}
                type="button"
                onClick={() => setRangeMode(item.k)}
                className={`px-2.5 py-1 rounded-lg font-bold transition-colors ${
                  rangeMode === item.k
                    ? "bg-white text-indigo-700 shadow-2xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          {rangeMode === "custom" && (
            <div className="flex items-center gap-1.5">
              <input
                type="date"
                value={customFrom}
                onChange={e => e.target.value && setCustomFrom(e.target.value)}
                className="border border-slate-300 rounded-lg px-2 py-1 text-xs font-bold"
              />
              <span className="text-slate-400">ถึง</span>
              <input
                type="date"
                value={customTo}
                onChange={e => e.target.value && setCustomTo(e.target.value)}
                className="border border-slate-300 rounded-lg px-2 py-1 text-xs font-bold"
              />
            </div>
          )}

          <select
            value={locationFilter}
            onChange={e => setLocationFilter(e.target.value)}
            className="border border-slate-300 rounded-lg px-2 py-1 text-xs font-bold bg-white"
          >
            <option value="ALL">ทุกสาขา</option>
            {allLocations.map(loc => (
              <option key={loc} value={loc}>{loc}</option>
            ))}
          </select>

          <select
            value={staffFilter}
            onChange={e => setStaffFilter(e.target.value)}
            className="border border-slate-300 rounded-lg px-2 py-1 text-xs font-bold bg-white"
          >
            <option value="ALL">แม่บ้านทุกคน</option>
            {allStaff.map(st => (
              <option key={st} value={st}>👤 {st}</option>
            ))}
          </select>

          {subView === "logs" && (
            <select
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value)}
              className="border border-slate-300 rounded-lg px-2 py-1 text-xs font-bold bg-white"
            >
              <option value="ALL">ทุกสถานะ</option>
              <option value="done">✅ เสร็จแล้ว</option>
              <option value="overtime">⏱️ เกินเกณฑ์เวลา</option>
              <option value="cleaning">🟡 กำลังทำอยู่</option>
              <option value="cancelled">↩️ ยกเลิก</option>
              <option value="issue">📷 มีรูป/หมายเหตุ/เสียหาย</option>
            </select>
          )}

          <input
            type="text"
            value={searchRoom}
            onChange={e => setSearchRoom(e.target.value)}
            placeholder="ค้นหาเลขห้อง..."
            className="border border-slate-300 rounded-lg px-2.5 py-1 text-xs w-32"
          />
        </div>

        {sqlNotice && (
          <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs font-bold">
            ⚠️ {sqlNotice}
          </div>
        )}
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
        <div className="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs">
          <div className="text-[11px] font-bold text-slate-500">ทำเสร็จทั้งหมด</div>
          <div className="text-2xl font-black text-slate-800 mt-0.5">{kpi.totalDone}</div>
          <div className="text-[10px] text-slate-400">
            ออก {kpi.checkoutDone} • บ้าน {kpi.houseDone}
            {kpi.stayoverDone > 0 ? ` • พัก ${kpi.stayoverDone}` : ""}
          </div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs">
          <div className="text-[11px] font-bold text-slate-500">เวลาทำเฉลี่ย</div>
          <div className="text-2xl font-black text-emerald-600 mt-0.5">{kpi.avgDuration} <span className="text-xs font-bold">น.</span></div>
          <div className="text-[10px] text-slate-400">
            รอเฉลี่ย: {kpi.avgWait !== null ? `${kpi.avgWait} น.` : "-"}
          </div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs">
          <div className="text-[11px] font-bold text-slate-500">เกินเกณฑ์ (15/30 น.)</div>
          <div className={`text-2xl font-black mt-0.5 ${kpi.overtime > 0 ? "text-rose-600" : "text-slate-700"}`}>{kpi.overtime}</div>
          <div className="text-[10px] text-slate-400">กำลังทำ {kpi.ongoing} • ยกเลิก {kpi.cancelled}</div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs">
          <div className="text-[11px] font-bold text-slate-500">ตรวจห้องก่อนออก</div>
          <div className="text-2xl font-black text-purple-700 mt-0.5">{kpi.inspectedCount}</div>
          <div className="text-[10px] text-slate-400">ฟรอนต์ติ๊กผ่านเอง: {kpi.skippedInspectCount}</div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs">
          <div className="text-[11px] font-bold text-slate-500">พบปัญหา / ค่าเสียหาย</div>
          <div className={`text-2xl font-black mt-0.5 ${kpi.totalDamage > 0 ? "text-rose-600" : "text-slate-700"}`}>
            ฿{kpi.totalDamage.toLocaleString()}
          </div>
          <div className="text-[10px] text-slate-400">{kpi.issueCount} รายการที่มีรูป/หมายเหตุ</div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs">
          <div className="text-[11px] font-bold text-slate-500">เช็คเอาท์ไม่มี Log ทำ</div>
          <div className={`text-2xl font-black mt-0.5 ${missingCleanCount > 0 ? "text-amber-600" : "text-emerald-600"}`}>
            {missingCleanCount}
          </div>
          <div className="text-[10px] text-slate-400">จากเช็คเอาท์ {crossCheckRows.length} รอบ</div>
        </div>
      </div>

      {/* Sub-View Tabs */}
      <div className="no-print flex flex-wrap gap-1.5 bg-white p-1.5 rounded-xl border border-slate-200 shadow-2xs">
        {(
          [
            { id: "logs", label: `📋 รายการทุกรอบ (${filteredLogs.length})` },
            { id: "staff", label: `👥 สรุปรายแม่บ้าน / คิดค่าแรง (${staffSummary.length})` },
            { id: "issues", label: `📷 ปัญหา / ของเสียหาย / ของลืม (${issueCards.length})` },
            { id: "crosscheck", label: `⚡ ตรวจชนเช็คเอาท์ & มิเตอร์ไฟ (${missingCleanCount > 0 ? `ขาด ${missingCleanCount}` : "ครบ"})` },
          ] as { id: SubView; label: string }[]
        ).map(t => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSubView(t.id)}
            className={`px-3.5 py-2 rounded-lg text-xs font-black transition-colors cursor-pointer ${
              subView === t.id
                ? "bg-slate-900 text-white shadow-2xs"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center text-slate-400 font-bold">
          ⏳ กำลังโหลดรายงานทำความสะอาด...
        </div>
      ) : (
        <>
          {/* 1) รายการทำความสะอาดทุกรอบ */}
          {subView === "logs" && (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-x-auto">
              {filteredLogs.length === 0 ? (
                <p className="p-10 text-center text-slate-400 font-medium">ไม่มีรายการทำความสะอาดในช่วงเวลาที่เลือก</p>
              ) : (
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-black">
                      <th className="px-3 py-2.5">วันที่ / เวลา</th>
                      <th className="px-3 py-2.5">สาขา</th>
                      <th className="px-3 py-2.5">ห้อง</th>
                      <th className="px-3 py-2.5">ผู้ทำความสะอาด</th>
                      <th className="px-3 py-2.5">ผู้ตรวจก่อนออก</th>
                      <th className="px-3 py-2.5 text-center">รอ / ทำจริง</th>
                      <th className="px-3 py-2.5 text-center">สถานะ</th>
                      <th className="px-3 py-2.5">หมายเหตุ / รูป</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredLogs.map(l => {
                      const allPhotos = Array.from(
                        new Set([...(l.photo_urls || []), ...(l.inspection?.photo_urls || [])])
                      );
                      return (
                        <tr key={l.id} className={l.isOvertime ? "bg-rose-50/40" : "hover:bg-slate-50/70"}>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <div className="font-bold text-slate-800">{fmtDateTime(l.started_at)}</div>
                            <div className="text-[10.5px] text-slate-400">
                              เสร็จ: {l.finished_at ? fmtTime(l.finished_at) : l.status === "cancelled" ? "ยกเลิก" : "กำลังทำ..."}
                            </div>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap text-slate-600 font-semibold">{l.location}</td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <span className="font-black text-slate-900 text-sm">{l.roomNo}</span>
                            {l.isHouse && (
                              <span className="ml-1 text-[10px] bg-indigo-50 text-indigo-700 border border-indigo-200 px-1 py-0.2 rounded font-bold">
                                🏠บ้าน
                              </span>
                            )}
                            {l.cleanType === "stayover" && (
                              <span className="ml-1 text-[10px] bg-blue-50 text-blue-700 px-1 py-0.2 rounded font-bold">
                                ระหว่างพัก
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <span className="font-bold text-slate-800">{l.cleanerName}</span>
                            {l.finished_by && l.finished_by !== l.cleanerName && (
                              <div className="text-[10px] text-slate-400">กดเสร็จ: {l.finished_by}</div>
                            )}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {l.inspection ? (
                              <div>
                                <span
                                  className={`font-bold ${
                                    l.inspection.status === "issue"
                                      ? "text-rose-600"
                                      : l.inspection.status === "ok"
                                      ? "text-emerald-700"
                                      : "text-slate-600"
                                  }`}
                                >
                                  {l.inspection.status === "issue"
                                    ? `🚨 ฿${Number(l.inspection.damage_amount || 0).toLocaleString()}`
                                    : l.inspection.status === "ok"
                                    ? "✅ ปกติ"
                                    : l.inspection.status === "skipped_ok"
                                    ? "☑️ ฟรอนต์ติ๊ก"
                                    : "⏳ รอตรวจ"}
                                </span>
                                <div className="text-[10px] text-slate-500">
                                  {l.inspection.inspector_name || l.inspection.settled_by || "-"}
                                </div>
                              </div>
                            ) : (
                              <span className="text-slate-300">-</span>
                            )}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap text-center">
                            <span className={`font-black ${l.isOvertime ? "text-rose-600" : "text-slate-800"}`}>
                              {l.status === "cancelled" ? "-" : `${l.durationMins} น.`}
                            </span>
                            <div className="text-[10px] text-slate-400">
                              เกณฑ์ ≤{l.limitMins} น.{l.waitMins !== null ? ` • รอ ${l.waitMins} น.` : ""}
                            </div>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap text-center">
                            {l.status === "cancelled" ? (
                              <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 font-bold text-[10.5px]">ยกเลิก</span>
                            ) : l.status === "cleaning" ? (
                              <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold text-[10.5px]">กำลังทำ</span>
                            ) : l.isOvertime ? (
                              <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 font-bold text-[10.5px]">เกินเวลา</span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 font-bold text-[10.5px]">ปกติ</span>
                            )}
                          </td>
                          <td className="px-3 py-2 max-w-[260px]">
                            {l.overtime_reason && (
                              <div className="text-[11px] text-rose-700 font-semibold">⏱️ {l.overtime_reason}</div>
                            )}
                            {l.lost_found_note && (
                              <div className="text-[11px] text-amber-800 font-bold">🎒 ของลืม: {l.lost_found_note}</div>
                            )}
                            {l.note && <div className="text-[11px] text-slate-600">📝 {l.note}</div>}
                            {l.inspection?.note && (
                              <div className="text-[11px] text-purple-700">🔍 {l.inspection.note}</div>
                            )}
                            {allPhotos.length > 0 && (
                              <div className="flex flex-wrap gap-1 mt-1">
                                {allPhotos.map((u, idx) => (
                                  <button
                                    key={u}
                                    type="button"
                                    onClick={() => setLightboxUrl(u)}
                                    className="px-1.5 py-0.5 rounded bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-[10px] font-bold cursor-pointer"
                                  >
                                    📷 รูป {idx + 1}
                                  </button>
                                ))}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {/* 2) สรุปรายแม่บ้าน (แยกคนทำความสะอาด vs คนตรวจห้อง ชัดเจน) */}
          {subView === "staff" && (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-x-auto">
              {staffSummary.length === 0 ? (
                <p className="p-10 text-center text-slate-400 font-medium">ยังไม่มีข้อมูลในช่วงเวลาที่เลือก</p>
              ) : (
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-black">
                      <th className="px-3 py-2.5">ชื่อแม่บ้าน</th>
                      <th className="px-3 py-2.5 text-center">ห้องปกติ (ออก)</th>
                      <th className="px-3 py-2.5 text-center">🏠 บ้าน (ออก)</th>
                      <th className="px-3 py-2.5 text-center">ระหว่างพัก</th>
                      <th className="px-3 py-2.5 text-center bg-indigo-50/70 text-indigo-900">รวมทำเสร็จ</th>
                      <th className="px-3 py-2.5 text-center">เฉลี่ย (น./ห้อง)</th>
                      <th className="px-3 py-2.5 text-center">เกินเวลา</th>
                      <th className="px-3 py-2.5 text-center">🔍 ตรวจห้องก่อนออก</th>
                      <th className="px-3 py-2.5 text-right">พบเสียหายรวม</th>
                      <th className="px-3 py-2.5 text-center">📷 รูปที่แนบ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {staffSummary.map(s => (
                      <tr key={s.name} className="hover:bg-slate-50">
                        <td className="px-3 py-2.5 font-black text-slate-900">👤 {s.name}</td>
                        <td className="px-3 py-2.5 text-center font-bold">{s.cleanNormal}</td>
                        <td className="px-3 py-2.5 text-center font-bold text-indigo-700">{s.cleanHouse}</td>
                        <td className="px-3 py-2.5 text-center font-bold text-blue-700">{s.cleanStayover}</td>
                        <td className="px-3 py-2.5 text-center font-black text-base text-indigo-900 bg-indigo-50/40">
                          {s.totalDone}
                        </td>
                        <td className="px-3 py-2.5 text-center font-bold text-emerald-700">
                          {s.totalDone > 0 ? Math.round(s.totalMins / s.totalDone) : "-"}
                        </td>
                        <td className={`px-3 py-2.5 text-center font-bold ${s.overtime > 0 ? "text-rose-600" : "text-slate-400"}`}>
                          {s.overtime}
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          <span className="font-bold text-purple-700">{s.inspectedOk + s.inspectedIssue}</span>
                          {s.inspectedIssue > 0 && (
                            <span className="ml-1 text-[10px] text-rose-600 font-bold">(พบ {s.inspectedIssue})</span>
                          )}
                        </td>
                        <td className={`px-3 py-2.5 text-right font-bold ${s.damageFound > 0 ? "text-rose-600" : "text-slate-400"}`}>
                          {s.damageFound > 0 ? `฿${s.damageFound.toLocaleString()}` : "-"}
                        </td>
                        <td className="px-3 py-2.5 text-center font-bold text-blue-700">{s.photosCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {/* 3) รวมปัญหา / ของเสียหาย / ของลืม + รูปถ่าย */}
          {subView === "issues" && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {issueCards.length === 0 ? (
                <div className="md:col-span-2 bg-white rounded-2xl border border-slate-200 p-10 text-center text-slate-400 font-medium">
                  ✨ ไม่มีรายงานปัญหา / ของเสียหาย / ของลืม ในช่วงเวลาที่เลือก
                </div>
              ) : (
                issueCards.map(card => (
                  <div key={card.id} className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className={`inline-block text-[10.5px] font-black px-2 py-0.5 rounded-full border ${card.badgeCls}`}>
                          {card.badge}
                        </span>
                        <h4 className="text-base font-black text-slate-900 mt-1">
                          ห้อง {card.roomNo}{" "}
                          <span className="text-xs font-bold text-slate-500">({card.location})</span>
                        </h4>
                        <div className="text-[11px] text-slate-400">
                          โดย <b>{card.actor}</b> • {fmtDateTime(card.time)}
                        </div>
                      </div>
                      {card.damage > 0 && (
                        <div className="text-right">
                          <div className="text-base font-black text-rose-600">฿{card.damage.toLocaleString()}</div>
                          {(card.depositDeducted > 0 || card.extraCharged > 0) && (
                            <div className="text-[10px] text-slate-500">
                              หักมัดจำ ฿{card.depositDeducted.toLocaleString()}
                              {card.extraCharged > 0 ? ` • เก็บเพิ่ม ฿${card.extraCharged.toLocaleString()}` : ""}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {card.itemsList.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {card.itemsList.map((it, idx) => (
                          <span key={idx} className="text-[11px] bg-rose-50 text-rose-700 border border-rose-200 px-2 py-0.5 rounded-lg font-bold">
                            {it.label}: ฿{Number(it.amount || 0).toLocaleString()}
                          </span>
                        ))}
                      </div>
                    )}

                    {card.lostFound && (
                      <div className="text-xs font-bold text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                        🎒 ของลูกค้าลืม: {card.lostFound}
                      </div>
                    )}
                    {card.note && <p className="text-xs text-slate-700">{card.note}</p>}

                    {card.photos.length > 0 && (
                      <div className="flex flex-wrap gap-2 pt-1">
                        {card.photos.map((u, idx) => (
                          <button
                            key={u}
                            type="button"
                            onClick={() => setLightboxUrl(u)}
                            className="w-20 h-20 rounded-xl overflow-hidden border border-slate-200 hover:ring-2 hover:ring-blue-500 transition-all cursor-pointer"
                          >
                            <img src={u} alt={`หลักฐาน ${idx + 1}`} className="w-full h-full object-cover" />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {/* 4) ตรวจชนเช็คเอาท์จริง & มิเตอร์ไฟ */}
          {subView === "crosscheck" && (
            <div className="space-y-4">
              <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-x-auto">
                <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                  <h3 className="text-sm font-black text-slate-800">
                    🚪 ตรวจชนรายการเช็คเอาท์จริง ({crossCheckRows.length} รอบ • ไม่มี Log ทำความสะอาด {missingCleanCount} รอบ)
                  </h3>
                </div>
                {crossCheckRows.length === 0 ? (
                  <p className="p-8 text-center text-slate-400 text-xs">ไม่มีรายการเช็คเอาท์ในช่วงเวลาที่เลือก</p>
                ) : (
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500 font-black">
                        <th className="px-3 py-2">เวลาเช็คเอาท์</th>
                        <th className="px-3 py-2">สาขา</th>
                        <th className="px-3 py-2">ห้อง</th>
                        <th className="px-3 py-2">แขก</th>
                        <th className="px-3 py-2">ตรวจก่อนออก</th>
                        <th className="px-3 py-2">Log ทำความสะอาด</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {crossCheckRows.map(r => (
                        <tr key={r.bookingId} className={!r.matchedClean ? "bg-amber-50/70" : ""}>
                          <td className="px-3 py-2 whitespace-nowrap font-semibold">{fmtDateTime(r.checkoutAt)}</td>
                          <td className="px-3 py-2 whitespace-nowrap text-slate-600">{r.location}</td>
                          <td className="px-3 py-2 font-black text-slate-900">{r.roomNo}</td>
                          <td className="px-3 py-2 text-slate-600">{r.guestName}</td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {r.matchedInsp ? (
                              <span className="font-bold text-purple-700">
                                {r.matchedInsp.status === "ok"
                                  ? `✅ ${r.matchedInsp.inspector_name || "ปกติ"}`
                                  : r.matchedInsp.status === "issue"
                                  ? `🚨 เสียหาย ฿${Number(r.matchedInsp.damage_amount || 0).toLocaleString()} (${r.matchedInsp.inspector_name || "-"})`
                                  : `☑️ ฟรอนต์ติ๊ก (${r.matchedInsp.settled_by || r.matchedInsp.inspector_name || "-"})`}
                              </span>
                            ) : (
                              <span className="text-slate-400">ไม่มีประวัติตรวจ</span>
                            )}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {r.matchedClean ? (
                              <span className="text-emerald-700 font-bold">
                                ✅ {r.matchedClean.cleanerName} ({fmtTime(r.matchedClean.started_at)} • {r.matchedClean.durationMins} น.)
                              </span>
                            ) : (
                              <span className="text-amber-700 font-black">⚠️ ยังไม่พบการกดทำความสะอาด</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              {/* ชนกับความผิดปกติมิเตอร์ไฟ (โหมดรายวัน) */}
              <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                <div className="px-4 py-3 bg-slate-50 border-b border-slate-200">
                  <h3 className="text-sm font-black text-slate-800">
                    ⚡ ตรวจชนการใช้ไฟผิดปกติ (มิเตอร์ไฟขึ้นโดยไม่เปิดห้อง)
                  </h3>
                </div>
                {rangeMode !== "day" ? (
                  <p className="p-5 text-xs text-slate-500">
                    💡 สลับเป็นโหมด <b>&ldquo;รายวัน (ตามปฏิทิน)&rdquo;</b> เพื่อเทียบช่วงเวลาไฟขึ้นกับ Log ทำความสะอาดของแม่บ้านในวันนั้น
                  </p>
                ) : anomalies.length === 0 ? (
                  <p className="p-6 text-center text-xs text-emerald-600 font-bold">
                    ✅ ไม่พบการใช้ไฟผิดปกติในวันธุรกิจนี้
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 text-xs">
                    {anomalies.map((a: any, idx: number) => {
                      const aRoomNo = String(a.room_no || a.roomNo || "-");
                      const aStart = a.start_time || a.startTime;
                      const aEnd = a.end_time || a.endTime;
                      const aStartMs = aStart ? new Date(aStart).getTime() : 0;
                      const matchedHk = aStartMs
                        ? enrichedLogs.find(l => {
                            if (l.roomNo !== aRoomNo) return false;
                            const ls = new Date(l.started_at).getTime();
                            const le = l.finished_at ? new Date(l.finished_at).getTime() : ls + 3600000;
                            return aStartMs <= le + 15 * 60000 && aStartMs >= ls - 15 * 60000;
                          })
                        : undefined;
                      return (
                        <div key={idx} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-black text-slate-900">ห้อง {aRoomNo}</span>
                            <span className="text-slate-500">
                              {fmtTime(aStart)} - {fmtTime(aEnd)} ({a.durationMins || a.duration_mins || "-"} น.)
                            </span>
                          </div>
                          <div>
                            {matchedHk ? (
                              <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 font-bold">
                                🧹 ตรงกับรอบแม่บ้าน {matchedHk.cleanerName}
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 font-black">
                                🚨 ไม่พบ Log แม่บ้านในช่วงเวลานี้
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {/* Lightbox ดูรูปขยาย */}
      {lightboxUrl && (
        <div
          className="fixed inset-0 z-[120] bg-black/80 flex items-center justify-center p-4"
          onClick={() => setLightboxUrl(null)}
        >
          <div className="relative max-w-3xl max-h-[90vh]" onClick={e => e.stopPropagation()}>
            <img src={lightboxUrl} alt="รูปขยาย" className="max-w-full max-h-[85vh] rounded-2xl shadow-2xl" />
            <div className="mt-2 flex justify-between items-center text-white text-xs">
              <a href={lightboxUrl} target="_blank" rel="noreferrer" className="underline font-bold">
                ↗ เปิดรูปเต็มในแท็บใหม่
              </a>
              <button
                type="button"
                onClick={() => setLightboxUrl(null)}
                className="px-3 py-1 rounded-lg bg-white/20 hover:bg-white/30 font-black"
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
