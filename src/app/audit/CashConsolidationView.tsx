"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { useShift } from "@/contexts/ShiftContext";
import { useSimulatedTime } from "@/contexts/SimulatedTimeContext";
import { fetchAllHandovers, fetchShiftMetadata, getShiftBusinessDateStr, inferShiftLocation } from "@/lib/cashHandover";
import { logActivity } from "@/lib/activityLog";

type LocBox = {
  location: string;
  brought: number;
  broughtIsOverride?: boolean;
  netShifts: number;
  netShiftsIsOverride?: boolean;
  rawNetShifts?: number;
  outExp: number;
  bankDeposit: number;
  carried: number;
  note?: string;
};

// 4 สาขา: ซอย 1, ซอย 2, ซามีญ่า, โรงแรม 3 ชั้น
const LOCATIONS = ["ซอย1", "ซอย2", "ซามีญ่า", "โรงแรม 3 ชั้น"];
const normalizeLegacyLocation = (loc?: string | null): string => {
  const s = String(loc || "").trim();
  if (s === "โรงแรม" || s === "โรงแรม3ชั้น") return "โรงแรม 3 ชั้น";
  return s;
};

export default function CashConsolidationView({ dateOffset }: { dateOffset: number }) {
  const { getActiveBusinessDate } = useShift();
  const { getNow } = useSimulatedTime();

  const targetDate = getActiveBusinessDate();
  targetDate.setDate(targetDate.getDate() + dateOffset);
  const businessDateStr = `${targetDate.getFullYear()}-${String(targetDate.getMonth() + 1).padStart(2, "0")}-${String(targetDate.getDate()).padStart(2, "0")}`;
  const dateLabel = targetDate.toLocaleDateString("th-TH", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

  const [loading, setLoading] = useState(true);
  const [boxes, setBoxes] = useState<LocBox[]>([]);
  const [saving, setSaving] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  // ฟอร์มแก้ไขรายสาขา (ข้อ 1-4 และหมายเหตุ)
  const [editLoc, setEditLoc] = useState<string>("ซอย1");
  const [editBrought, setEditBrought] = useState<string>("");
  const [isBroughtCustom, setIsBroughtCustom] = useState<boolean>(false);
  const [editNetShifts, setEditNetShifts] = useState<string>("");
  const [isNetShiftsCustom, setIsNetShiftsCustom] = useState<boolean>(false);
  const [editOutExp, setEditOutExp] = useState<string>("");
  const [editBankDep, setEditBankDep] = useState<string>("");
  const [editNote, setEditNote] = useState<string>("");
  const [statusMsg, setStatusMsg] = useState<string>("");

  // ฟอร์มฝากธนาคารรวมก้อนเดียวทั้ง 4 สาขา
  const [bulkDepositTotal, setBulkDepositTotal] = useState<string>("");
  const [bulkMode, setBulkMode] = useState<"proportional" | "custom">("proportional");
  const [customSplits, setCustomSplits] = useState<Record<string, string>>({
    ซอย1: "",
    ซอย2: "",
    ซามีญ่า: "",
    "โรงแรม 3 ชั้น": "",
  });

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      try {
        const [{ data: shiftsData }, allHandovers, { data: settingsData }] = await Promise.all([
          supabase.from("shifts").select("*").order("start_time", { ascending: true }),
          fetchAllHandovers(),
          supabase.from("system_settings").select("key, value").like("key", "mgr_cash_box_%"),
        ]);

        const allShifts = shiftsData || [];
        const shiftMeta = await fetchShiftMetadata(allShifts);

        const mgrBoxMap: Record<string, Record<string, any>> = {};
        (settingsData || []).forEach((row: any) => {
          const m = String(row.key || "").match(/^mgr_cash_box_(.+)_(\d{4}-\d{2}-\d{2})$/);
          if (m && row.value) {
            const normLoc = normalizeLegacyLocation(m[1]);
            if (!mgrBoxMap[normLoc]) mgrBoxMap[normLoc] = {};
            // หากมีคีย์ใหม่ "โรงแรม 3 ชั้น" อยู่แล้ว ให้ใช้คีย์ใหม่เป็นหลัก (คีย์เก่า "โรงแรม" ใช้เป็นค่าสำรอง)
            if (!mgrBoxMap[normLoc][m[2]] || m[1] === normLoc) {
              mgrBoxMap[normLoc][m[2]] = row.value;
            }
          }
        });

        const computeForLoc = (loc: string): LocBox => {
          const matchLocShift = (s: any) => {
            const rawLoc = s.shift_location || shiftMeta[s.id]?.shift_location || inferShiftLocation(s.staff_name, null);
            return normalizeLegacyLocation(rawLoc) === loc;
          };
          const locShiftIds = new Set(allShifts.filter(matchLocShift).map((s: any) => s.id));
          const matchLocHandover = (h: any) =>
            h.shift_location ? normalizeLegacyLocation(h.shift_location) === loc : locShiftIds.has(h.shift_id);

          // สะสมยอดยกมาตั้งแต่วันที่เริ่มใช้งานจริง 2026-11-24 ถึงวันก่อนหน้า (ตรงกับ DailyReport.tsx 100%)
          const locMgrBoxByDate = mgrBoxMap[loc] || {};
          const todaySaved = locMgrBoxByDate[businessDateStr] || {};
          const locPriorHandovers = allHandovers.filter(
            (h) => matchLocHandover(h) && h.business_date >= "2026-11-24" && h.business_date < businessDateStr
          );

          let brought = 0;
          let broughtIsOverride = false;
          if (todaySaved.broughtOverride != null) {
            brought = Number(todaySaved.broughtOverride);
            broughtIsOverride = true;
          } else {
            const priorDatesSet = new Set<string>();
            locPriorHandovers.forEach((h) => priorDatesSet.add(h.business_date));
            Object.keys(locMgrBoxByDate).forEach((d) => {
              if (d >= "2026-11-24" && d < businessDateStr) priorDatesSet.add(d);
            });
            const sortedPriorDates = Array.from(priorDatesSet).sort();
            let running = 0;
            sortedPriorDates.forEach((d) => {
              const boxD = locMgrBoxByDate[d];
              if (boxD?.broughtOverride != null) {
                running = Number(boxD.broughtOverride);
              }
              const dayNet = boxD?.netShiftsOverride != null
                ? Number(boxD.netShiftsOverride)
                : locPriorHandovers
                    .filter((h) => h.business_date === d)
                    .reduce((s, h) => s + Number(h.actual_amount || 0), 0);
              const dayOut = Number(boxD?.outExpOverride ?? 0);
              const dayBank = Number(boxD?.bankDeposit ?? 0);
              running = running + dayNet - dayOut - dayBank;
            });
            brought = running;
          }

          const dayShiftIds = new Set(
            allShifts
              .filter((s: any) => {
                const sBd = shiftMeta[s.id]?.business_date || getShiftBusinessDateStr(s.start_time);
                return matchLocShift(s) && sBd === businessDateStr;
              })
              .map((s: any) => s.id)
          );
          const todayHandovers = allHandovers.filter(
            (h) => (h.business_date === businessDateStr || dayShiftIds.has(h.shift_id)) && matchLocHandover(h)
          );
          const rawNetShifts = todayHandovers.reduce((sum, h) => sum + Number(h.actual_amount || 0), 0);
          const netShiftsIsOverride = todaySaved.netShiftsOverride != null;
          const netShifts = netShiftsIsOverride ? Number(todaySaved.netShiftsOverride) : rawNetShifts;

          const outExp = Number(todaySaved.outExpOverride ?? 0);
          const bankDeposit = Number(todaySaved.bankDeposit ?? 0);
          const carried = brought + netShifts - outExp - bankDeposit;

          return {
            location: loc,
            brought,
            broughtIsOverride,
            netShifts,
            netShiftsIsOverride,
            rawNetShifts,
            outExp,
            bankDeposit,
            carried,
            note: todaySaved.note || "",
          };
        };

        const result = LOCATIONS.map((loc) => computeForLoc(loc));
        if (!cancelled) {
          setBoxes(result);
          const current = result.find((b) => b.location === editLoc) || result[0];
          if (current) {
            setEditBrought(String(current.brought));
            setIsBroughtCustom(Boolean(current.broughtIsOverride));
            setEditNetShifts(String(current.netShifts));
            setIsNetShiftsCustom(Boolean(current.netShiftsIsOverride));
            setEditOutExp(String(current.outExp));
            setEditBankDep(String(current.bankDeposit));
            setEditNote(current.note || "");
          }
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [businessDateStr, refreshKey]);

  const handleSelectEditLoc = (loc: string) => {
    setEditLoc(loc);
    const found = boxes.find((b) => b.location === loc);
    if (found) {
      setEditBrought(String(found.brought));
      setIsBroughtCustom(Boolean(found.broughtIsOverride));
      setEditNetShifts(String(found.netShifts));
      setIsNetShiftsCustom(Boolean(found.netShiftsIsOverride));
      setEditOutExp(String(found.outExp));
      setEditBankDep(String(found.bankDeposit));
      setEditNote(found.note || "");
    }
  };

  const getEditorName = () => {
    try {
      const u = JSON.parse(localStorage.getItem("auth_user") || "{}");
      return u?.name || "ADMIN";
    } catch {
      return "ADMIN";
    }
  };

  const persistAuditEdits = async (entries: Record<string, { oldDisplay: string; newDisplay: string; editorName: string; editedAt: string }>) => {
    if (Object.keys(entries).length === 0) return;
    const key = `audit_report_edits_${businessDateStr}`;
    const { data: existing } = await supabase.from("system_settings").select("value").eq("key", key).maybeSingle();
    const merged = { ...(existing?.value || {}), ...entries };
    await supabase.from("system_settings").upsert({ key, value: merged }, { onConflict: "key" });
  };

  const handleSaveSingleLoc = async () => {
    const target = boxes.find((b) => b.location === editLoc);
    if (!target) return;
    setSaving(true);
    setStatusMsg("");
    try {
      const editorName = getEditorName();
      const nowIso = getNow().toISOString();
      const newOutExp = Math.max(0, Number(editOutExp || 0));
      const newBankDep = Math.max(0, Number(editBankDep || 0));

      const { data: existing } = await supabase
        .from("system_settings")
        .select("value")
        .eq("key", `mgr_cash_box_${editLoc}_${businessDateStr}`)
        .maybeSingle();

      const updatedVal: any = {
        ...(existing?.value || {}),
        outExpOverride: newOutExp,
        bankDeposit: newBankDep,
        note: editNote.trim() || undefined,
        updatedBy: editorName,
        updatedAt: nowIso,
      };

      if (isBroughtCustom && editBrought.trim() !== "") {
        updatedVal.broughtOverride = Number(editBrought || 0);
      } else {
        delete updatedVal.broughtOverride;
      }

      if (isNetShiftsCustom && editNetShifts.trim() !== "") {
        updatedVal.netShiftsOverride = Number(editNetShifts || 0);
      } else {
        delete updatedVal.netShiftsOverride;
      }

      await supabase.from("system_settings").upsert(
        {
          key: `mgr_cash_box_${editLoc}_${businessDateStr}`,
          value: updatedVal,
        },
        { onConflict: "key" }
      );

      const newBroughtVal = isBroughtCustom && editBrought.trim() !== "" ? Number(editBrought || 0) : target.brought;
      const newNetVal = isNetShiftsCustom && editNetShifts.trim() !== "" ? Number(editNetShifts || 0) : target.netShifts;
      const auditEntries: Record<string, { oldDisplay: string; newDisplay: string; editorName: string; editedAt: string }> = {};
      if (newBroughtVal !== target.brought) {
        auditEntries[`mgr_${editLoc}_box1`] = {
          oldDisplay: `${target.brought.toLocaleString()}`,
          newDisplay: `${newBroughtVal.toLocaleString()}`,
          editorName,
          editedAt: nowIso,
        };
      }
      if (newNetVal !== target.netShifts) {
        auditEntries[`mgr_${editLoc}_box2`] = {
          oldDisplay: `+${target.netShifts.toLocaleString()}`,
          newDisplay: `+${newNetVal.toLocaleString()}`,
          editorName,
          editedAt: nowIso,
        };
      }
      if (newOutExp !== target.outExp) {
        auditEntries[`mgr_${editLoc}_box3`] = {
          oldDisplay: `-${target.outExp.toLocaleString()}`,
          newDisplay: `-${newOutExp.toLocaleString()}`,
          editorName,
          editedAt: nowIso,
        };
      }
      if (newBankDep !== target.bankDeposit) {
        auditEntries[`mgr_${editLoc}_box4`] = {
          oldDisplay: `-${target.bankDeposit.toLocaleString()}`,
          newDisplay: `-${newBankDep.toLocaleString()}`,
          editorName,
          editedAt: nowIso,
        };
      }
      await persistAuditEdits(auditEntries);

      await logActivity({
        category: "billing",
        action: "update",
        staffName: editorName,
        target: `อัปเดตกล่องเงินสด (${editLoc} • ${businessDateStr})`,
        details: `บันทึกจากหน้ารวมสาขา: ยกมา ฿${Number(editBrought || target.brought).toLocaleString()}, รับสุทธิ ฿${Number(editNetShifts || target.netShifts).toLocaleString()}, จ่ายนอกกะ ฿${newOutExp.toLocaleString()}, ฝากธนาคาร ฿${newBankDep.toLocaleString()}${editNote.trim() ? ` (${editNote.trim()})` : ""}`,
      });

      setStatusMsg(`✅ บันทึกยอดของ "${editLoc}" เรียบร้อยแล้ว (เชื่อมเข้าหน้ารายงานการเงินอัตโนมัติ)`);
      setRefreshKey((k) => k + 1);
    } finally {
      setSaving(false);
    }
  };

  const handleResetToAuto = async () => {
    setSaving(true);
    setStatusMsg("");
    try {
      const editorName = getEditorName();
      const nowIso = getNow().toISOString();
      const { data: existing } = await supabase
        .from("system_settings")
        .select("value")
        .eq("key", `mgr_cash_box_${editLoc}_${businessDateStr}`)
        .maybeSingle();

      const updatedVal: any = { ...(existing?.value || {}) };
      delete updatedVal.broughtOverride;
      delete updatedVal.netShiftsOverride;
      updatedVal.updatedBy = editorName;
      updatedVal.updatedAt = nowIso;

      await supabase.from("system_settings").upsert(
        {
          key: `mgr_cash_box_${editLoc}_${businessDateStr}`,
          value: updatedVal,
        },
        { onConflict: "key" }
      );

      setIsBroughtCustom(false);
      setIsNetShiftsCustom(false);
      setStatusMsg(`🔄 คืนค่ายกมาและรับสุทธิของสาขา "${editLoc}" เป็นระบบคำนวณอัตโนมัติเรียบร้อยแล้ว`);
      setRefreshKey((k) => k + 1);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveBulkDeposit = async () => {
    const editorName = getEditorName();
    const nowIso = getNow().toISOString();
    const splits: Record<string, number> = {};

    if (bulkMode === "custom") {
      LOCATIONS.forEach((loc) => {
        splits[loc] = Math.max(0, Number(customSplits[loc] || 0));
      });
    } else {
      let remainingToAllocate = Math.max(0, Number(bulkDepositTotal || 0));
      const availableTotal = boxes.reduce((s, b) => s + Math.max(0, b.brought + b.netShifts - b.outExp), 0);
      if (remainingToAllocate <= 0) return;

      boxes.forEach((b, idx) => {
        const avail = Math.max(0, b.brought + b.netShifts - b.outExp);
        if (idx === boxes.length - 1) {
          splits[b.location] = remainingToAllocate;
        } else {
          const share = availableTotal > 0 ? Math.min(avail, Math.round((avail / availableTotal) * Number(bulkDepositTotal || 0))) : 0;
          splits[b.location] = share;
          remainingToAllocate = Math.max(0, remainingToAllocate - share);
        }
      });
    }

    setSaving(true);
    setStatusMsg("");
    try {
      const bulkAuditEntries: Record<string, { oldDisplay: string; newDisplay: string; editorName: string; editedAt: string }> = {};
      for (const b of boxes) {
        const depAmt = splits[b.location] || 0;
        if (depAmt !== b.bankDeposit) {
          bulkAuditEntries[`mgr_${b.location}_box4`] = {
            oldDisplay: `-${b.bankDeposit.toLocaleString()}`,
            newDisplay: `-${depAmt.toLocaleString()}`,
            editorName,
            editedAt: nowIso,
          };
        }
        const { data: existing } = await supabase
          .from("system_settings")
          .select("value")
          .eq("key", `mgr_cash_box_${b.location}_${businessDateStr}`)
          .maybeSingle();

        await supabase.from("system_settings").upsert(
          {
            key: `mgr_cash_box_${b.location}_${businessDateStr}`,
            value: {
              ...(existing?.value || {}),
              broughtOverride: existing?.value?.broughtOverride ?? (b.broughtIsOverride ? b.brought : undefined),
              netShiftsOverride: existing?.value?.netShiftsOverride ?? (b.netShiftsIsOverride ? b.netShifts : undefined),
              outExpOverride: existing?.value?.outExpOverride ?? b.outExp,
              bankDeposit: depAmt,
              updatedBy: editorName,
              updatedAt: nowIso,
            },
          },
          { onConflict: "key" }
        );
      }

      await persistAuditEdits(bulkAuditEntries);
      const totalDep = Object.values(splits).reduce((s, v) => s + v, 0);
      await logActivity({
        category: "billing",
        action: "update",
        staffName: editorName,
        target: `นำฝากธนาคารรวมทุกสาขา (${businessDateStr})`,
        details: `นำฝากธนาคารรวม ฿${totalDep.toLocaleString()} (ซอย1: ฿${(splits["ซอย1"] || 0).toLocaleString()}, ซอย2: ฿${(splits["ซอย2"] || 0).toLocaleString()}, ซามีญ่า: ฿${(splits["ซามีญ่า"] || 0).toLocaleString()}, โรงแรม 3 ชั้น: ฿${(splits["โรงแรม 3 ชั้น"] || 0).toLocaleString()})`,
      });

      setStatusMsg(`✅ บันทึกยอดฝากธนาคารรวม ฿${totalDep.toLocaleString()} และหักออกจากยอดยกไปของทุกสาขาเรียบร้อยแล้ว`);
      setRefreshKey((k) => k + 1);
    } finally {
      setSaving(false);
    }
  };

  const grand = boxes.reduce(
    (acc, b) => ({
      brought: acc.brought + b.brought,
      netShifts: acc.netShifts + b.netShifts,
      outExp: acc.outExp + b.outExp,
      bankDeposit: acc.bankDeposit + b.bankDeposit,
      carried: acc.carried + b.carried,
    }),
    { brought: 0, netShifts: 0, outExp: 0, bankDeposit: 0, carried: 0 }
  );

  const fmt = (n: number) => `${n.toLocaleString()} ฿`;

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg sm:text-xl font-black text-slate-900 flex items-center gap-2">
            <span>💼 รวมเงินสดผู้จัดการ 4 สาขา &amp; บริหารเงินฝากธนาคาร</span>
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            รอบบัญชี: <b className="text-slate-800">{dateLabel}</b> • เปรียบเทียบกล่อง 1–5 (ซอย 1, ซอย 2, ซามีญ่า, โรงแรม 3 ชั้น) และบันทึกยกมา / รับสุทธิ / จ่ายนอกกะ / ฝากธนาคาร เชื่อมตรงกับรายงานประจำวันอัตโนมัติ
          </p>
        </div>
        <button
          type="button"
          onClick={() => window.print()}
          className="no-print px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold whitespace-nowrap cursor-pointer shadow-xs"
        >
          🖨️ พิมพ์สรุป 4 สาขา
        </button>
      </div>

      {statusMsg && (
        <div className="bg-emerald-50 border border-emerald-300 text-emerald-900 px-4 py-3 rounded-xl text-xs font-bold">
          {statusMsg}
        </div>
      )}

      {/* ตารางเปรียบเทียบกล่อง 1-5 ของ 4 สาขา + รวม */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead className="bg-slate-900 text-white text-xs">
              <tr>
                <th className="py-3 px-4 text-left font-black">รายการกล่องเงินสดผู้จัดการ (1–5)</th>
                {boxes.map((b) => (
                  <th
                    key={b.location}
                    onClick={() => handleSelectEditLoc(b.location)}
                    className="py-3 px-4 text-right font-black cursor-pointer hover:bg-slate-800 transition-colors"
                    title={`แตะเพื่อเลือกแก้ไขสาขา ${b.location}`}
                  >
                    📍 {b.location}
                  </th>
                ))}
                <th className="py-3 px-4 text-right font-black bg-indigo-950 text-amber-300">
                  รวมทั้งหมด (4 สาขา)
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs sm:text-sm">
              {loading ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-400 font-bold">
                    กำลังคำนวณยอดเงินสดทั้ง 4 สาขา...
                  </td>
                </tr>
              ) : (
                <>
                  <tr className="hover:bg-slate-50 transition-colors">
                    <td className="py-3 px-4 font-bold text-slate-800">
                      <div>1. เงินสดสะสมยกมา</div>
                      <div className="text-[10px] text-slate-400 font-normal">ยอดคงเหลือจากวันก่อนหน้า (แตะเพื่อแก้ไขได้)</div>
                    </td>
                    {boxes.map((b) => (
                      <td
                        key={b.location}
                        onClick={() => handleSelectEditLoc(b.location)}
                        className="py-3 px-4 text-right font-bold text-slate-700 cursor-pointer hover:bg-slate-100 transition-colors"
                        title="แตะเพื่อแก้ไขยอดยกมา"
                      >
                        <div>{fmt(b.brought)}</div>
                        {b.broughtIsOverride && (
                          <span className="inline-block px-1 py-0 rounded text-[9px] font-black bg-amber-100 text-amber-800 border border-amber-300">
                            กำหนดเอง
                          </span>
                        )}
                      </td>
                    ))}
                    <td className="py-3 px-4 text-right font-black bg-indigo-50/40 text-slate-900">
                      {fmt(grand.brought)}
                    </td>
                  </tr>

                  <tr className="hover:bg-slate-50 transition-colors">
                    <td className="py-3 px-4 font-bold text-emerald-800">
                      <div>2. (+) รับสุทธิจากพนักงานวันนี้</div>
                      <div className="text-[10px] text-emerald-600 font-normal">ยอดรวมเงินสดที่รับจากทุกกะ (แตะเพื่อแก้ไขได้)</div>
                    </td>
                    {boxes.map((b) => (
                      <td
                        key={b.location}
                        onClick={() => handleSelectEditLoc(b.location)}
                        className="py-3 px-4 text-right font-bold text-emerald-700 cursor-pointer hover:bg-emerald-50/50 transition-colors"
                        title="แตะเพื่อแก้ไขยอดรับสุทธิ"
                      >
                        <div>+{fmt(b.netShifts)}</div>
                        {b.netShiftsIsOverride && (
                          <span className="inline-block px-1 py-0 rounded text-[9px] font-black bg-amber-100 text-amber-800 border border-amber-300">
                            กำหนดเอง
                          </span>
                        )}
                      </td>
                    ))}
                    <td className="py-3 px-4 text-right font-black bg-indigo-50/40 text-emerald-800">
                      +{fmt(grand.netShifts)}
                    </td>
                  </tr>

                  <tr className="hover:bg-slate-50 transition-colors">
                    <td className="py-3 px-4 font-bold text-rose-800">
                      <div>3. (-) หัก ค่าใช้จ่ายนอกกะ</div>
                      <div className="text-[10px] text-rose-500 font-normal">ค่าใช้จ่ายส่วนกลางที่จ่ายนอกเวลากะ</div>
                    </td>
                    {boxes.map((b) => (
                      <td
                        key={b.location}
                        onClick={() => handleSelectEditLoc(b.location)}
                        className="py-3 px-4 text-right font-bold text-rose-700 cursor-pointer hover:bg-rose-50/50 transition-colors"
                        title="แตะเพื่อแก้ไขค่าใช้จ่ายนอกกะ"
                      >
                        -{fmt(b.outExp)}
                      </td>
                    ))}
                    <td className="py-3 px-4 text-right font-black bg-indigo-50/40 text-rose-800">
                      -{fmt(grand.outExp)}
                    </td>
                  </tr>

                  <tr className="hover:bg-slate-50 transition-colors">
                    <td className="py-3 px-4 font-bold text-blue-800">
                      <div>4. (-) หัก นำฝากธนาคารวันนี้</div>
                      <div className="text-[10px] text-blue-500 font-normal">เงินสดที่รวบรวมนำฝากเข้าบัญชีธนาคาร</div>
                    </td>
                    {boxes.map((b) => (
                      <td
                        key={b.location}
                        onClick={() => handleSelectEditLoc(b.location)}
                        className="py-3 px-4 text-right font-bold text-blue-700 cursor-pointer hover:bg-blue-50/50 transition-colors"
                        title="แตะเพื่อแก้ไขยอดนำฝากธนาคาร"
                      >
                        -{fmt(b.bankDeposit)}
                      </td>
                    ))}
                    <td className="py-3 px-4 text-right font-black bg-indigo-50/40 text-blue-800">
                      -{fmt(grand.bankDeposit)}
                    </td>
                  </tr>

                  <tr className="bg-amber-50/80 border-t-2 border-slate-400">
                    <td className="py-3.5 px-4 font-black text-slate-900">
                      <div>5. (=) เงินสดคงเหลือยกไปวันถัดไป</div>
                      <div className="text-[10px] text-slate-500 font-normal">= ข้อ 1 + ข้อ 2 - ข้อ 3 - ข้อ 4</div>
                    </td>
                    {boxes.map((b) => (
                      <td key={b.location} className="py-3.5 px-4 text-right font-black text-slate-900 text-base">
                        {fmt(b.carried)}
                      </td>
                    ))}
                    <td className="py-3.5 px-4 text-right font-black bg-amber-200/70 text-slate-950 text-base">
                      {fmt(grand.carried)}
                    </td>
                  </tr>
                </>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* เครื่องมือจัดการ 2 ฝั่ง: บันทึกฝากธนาคารรวมก้อนเดียว vs ปรับแก้ข้อ 1-4 รายสาขา */}
      <div className="no-print grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* ฝั่งซ้าย: นำฝากธนาคารรวมก้อนเดียว */}
        <div className="bg-white rounded-2xl border border-blue-200 p-4 sm:p-5 shadow-xs space-y-3">
          <div>
            <h3 className="text-sm sm:text-base font-black text-blue-950 flex items-center gap-1.5">
              <span>🏦 บันทึกนำฝากธนาคารรวมก้อนเดียว (วันนี้)</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              กรอกยอดเงินสดที่รวบรวมจากทุกสาขาไปฝากธนาคาร ระบบจะตัดยอดข้อ 4 และอัปเดตยอดยกไปข้อ 5 ของแต่ละสาขาอัตโนมัติ
            </p>
          </div>

          <div className="flex gap-2 text-xs font-bold">
            <button
              type="button"
              onClick={() => setBulkMode("proportional")}
              className={`flex-1 py-2 rounded-xl border cursor-pointer ${
                bulkMode === "proportional" ? "bg-blue-600 text-white border-blue-600 font-black" : "bg-slate-50 text-slate-700 border-slate-200"
              }`}
            >
              ⚡ แบ่งตัดตามสัดส่วนอัตโนมัติ
            </button>
            <button
              type="button"
              onClick={() => setBulkMode("custom")}
              className={`flex-1 py-2 rounded-xl border cursor-pointer ${
                bulkMode === "custom" ? "bg-blue-600 text-white border-blue-600 font-black" : "bg-slate-50 text-slate-700 border-slate-200"
              }`}
            >
              ✏️ ระบุยอดตัดแต่ละสาขาเอง
            </button>
          </div>

          {bulkMode === "proportional" ? (
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                ยอดเงินสดรวมที่นำไปฝากธนาคารวันนี้ (฿)
              </label>
              <input
                type="number"
                inputMode="numeric"
                value={bulkDepositTotal}
                onChange={(e) => setBulkDepositTotal(e.target.value)}
                placeholder="เช่น 50000"
                className="w-full p-2.5 rounded-xl border border-blue-300 font-black text-blue-950 text-sm outline-none focus:border-blue-600"
              />
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {LOCATIONS.map((loc) => (
                <div key={loc}>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">ฝากจาก {loc} (฿)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={customSplits[loc] || ""}
                    onChange={(e) => setCustomSplits((p) => ({ ...p, [loc]: e.target.value }))}
                    placeholder="0"
                    className="w-full p-2 rounded-xl border border-blue-300 font-black text-blue-950 text-xs outline-none"
                  />
                </div>
              ))}
            </div>
          )}

          <button
            type="button"
            disabled={saving}
            onClick={handleSaveBulkDeposit}
            className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-black text-xs shadow-xs disabled:opacity-50 cursor-pointer transition-all"
          >
            {saving ? "กำลังบันทึก..." : "💾 ยืนยันนำฝากธนาคารรวมทุกสาขา"}
          </button>
        </div>

        {/* ฝั่งขวา: เพิ่ม/แก้ไข ข้อมูลกล่องเงินสด 1-4 แยกตามสาขา */}
        <div className="bg-white rounded-2xl border border-slate-300 p-4 sm:p-5 shadow-xs space-y-3">
          <div>
            <h3 className="text-sm sm:text-base font-black text-slate-900 flex items-center justify-between">
              <span>🧾 แก้ไขข้อมูลกล่องเงินสด (รายสาขา)</span>
              <span className="text-xs px-2 py-0.5 rounded-lg bg-slate-100 border border-slate-300 text-slate-800">
                สาขา: <b className="text-blue-700 font-black">{editLoc}</b>
              </span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              สามารถปรับแก้ ข้อ 1 (ยกมา), ข้อ 2 (รับสุทธิ), ข้อ 3 (จ่ายนอกกะ), ข้อ 4 (ฝากเงิน) โดยเชื่อมตรงเข้าหน้ารายงานการเงินของสาขานั้นทันที
            </p>
          </div>

          <div className="flex gap-1.5 flex-wrap">
            {LOCATIONS.map((loc) => (
              <button
                key={loc}
                type="button"
                onClick={() => handleSelectEditLoc(loc)}
                className={`flex-1 py-1.5 rounded-xl text-xs font-black border cursor-pointer transition-all ${
                  editLoc === loc ? "bg-slate-900 text-white border-slate-900 shadow-2xs" : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                }`}
              >
                📍 {loc}
              </button>
            ))}
          </div>

          {/* กล่องข้อ 1 และ ข้อ 2 (พร้อมสลับโหมด อัตโนมัติ vs กำหนดเอง) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
            <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-xl space-y-1">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-black text-slate-700">1. เงินสดสะสมยกมา (฿)</label>
                <button
                  type="button"
                  onClick={() => setIsBroughtCustom(!isBroughtCustom)}
                  className={`text-[9.5px] px-1.5 py-0.5 rounded font-bold cursor-pointer border ${
                    isBroughtCustom ? "bg-amber-100 text-amber-900 border-amber-300" : "bg-slate-200 text-slate-600 border-slate-300"
                  }`}
                >
                  {isBroughtCustom ? "✏️ กำหนดเอง" : "⚡ อัตโนมัติ"}
                </button>
              </div>
              <input
                type="number"
                inputMode="numeric"
                disabled={!isBroughtCustom}
                value={editBrought}
                onChange={(e) => setEditBrought(e.target.value)}
                className={`w-full p-2 rounded-lg border font-black text-sm outline-none ${
                  isBroughtCustom ? "border-amber-400 bg-white text-slate-900" : "border-slate-200 bg-slate-100 text-slate-500 cursor-not-allowed"
                }`}
                placeholder="ยอดเงินสดยกมา"
              />
            </div>

            <div className="p-2.5 bg-emerald-50/50 border border-emerald-200 rounded-xl space-y-1">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-black text-emerald-900">2. รับสุทธิจากพนักงาน (฿)</label>
                <button
                  type="button"
                  onClick={() => setIsNetShiftsCustom(!isNetShiftsCustom)}
                  className={`text-[9.5px] px-1.5 py-0.5 rounded font-bold cursor-pointer border ${
                    isNetShiftsCustom ? "bg-amber-100 text-amber-900 border-amber-300" : "bg-emerald-200 text-emerald-800 border-emerald-300"
                  }`}
                >
                  {isNetShiftsCustom ? "✏️ กำหนดเอง" : "⚡ อัตโนมัติ"}
                </button>
              </div>
              <input
                type="number"
                inputMode="numeric"
                disabled={!isNetShiftsCustom}
                value={editNetShifts}
                onChange={(e) => setEditNetShifts(e.target.value)}
                className={`w-full p-2 rounded-lg border font-black text-sm outline-none ${
                  isNetShiftsCustom ? "border-amber-400 bg-white text-emerald-900" : "border-emerald-200 bg-emerald-50/50 text-emerald-700 cursor-not-allowed"
                }`}
                placeholder="ยอดรับสุทธิ"
              />
            </div>
          </div>

          {/* กล่องข้อ 3 และ ข้อ 4 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-bold text-rose-900 mb-1">3. (-) หัก ค่าใช้จ่ายนอกกะ (฿)</label>
              <input
                type="number"
                inputMode="numeric"
                value={editOutExp}
                onChange={(e) => setEditOutExp(e.target.value)}
                className="w-full p-2 rounded-xl border border-rose-300 font-black text-rose-900 text-sm outline-none focus:border-rose-600"
                placeholder="0"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-blue-900 mb-1">4. (-) หัก นำฝากธนาคาร (฿)</label>
              <input
                type="number"
                inputMode="numeric"
                value={editBankDep}
                onChange={(e) => setEditBankDep(e.target.value)}
                className="w-full p-2 rounded-xl border border-blue-300 font-black text-blue-900 text-sm outline-none focus:border-blue-600"
                placeholder="0"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">หมายเหตุ / รายละเอียดการปรับยอด</label>
            <input
              type="text"
              value={editNote}
              onChange={(e) => setEditNote(e.target.value)}
              placeholder="เช่น ปรับยอดยกมาตามสมุดบัญชีจริง / ค่าซ่อมแอร์ / โอนเข้า KBank..."
              className="w-full p-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-800 outline-none focus:border-slate-500"
            />
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={handleSaveSingleLoc}
              className="flex-1 py-2.5 rounded-xl bg-slate-900 hover:bg-black text-white font-black text-xs shadow-xs disabled:opacity-50 cursor-pointer transition-all"
            >
              {saving ? "กำลังบันทึก..." : `💾 บันทึกยอดสาขา "${editLoc}"`}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleResetToAuto}
              className="px-3 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs border border-slate-300 cursor-pointer transition-all"
              title="ยกเลิกการกำหนดเองข้อ 1 และ 2 คืนค่าคำนวณอัตโนมัติตามระบบ"
            >
              🔄 คืนค่าคำนวณอัตโนมัติ
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
