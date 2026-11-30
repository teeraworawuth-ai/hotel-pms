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
  netShifts: number;
  outExp: number;
  bankDeposit: number;
  carried: number;
  note?: string;
};

const LOCATIONS = ["ซอย1", "ซอย2", "ซามีญ่า"];

function addDays(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + delta);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
}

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

  // ฟอร์มแก้ไขค่าใช้จ่ายนอกกะ / ฝากธนาคารรวม
  const [editLoc, setEditLoc] = useState<string>("ซอย1");
  const [editOutExp, setEditOutExp] = useState<string>("");
  const [editBankDep, setEditBankDep] = useState<string>("");
  const [editNote, setEditNote] = useState<string>("");
  const [statusMsg, setStatusMsg] = useState<string>("");

  // ฟอร์มฝากธนาคารรวมก้อนเดียวทั้ง 3 สาขา
  const [bulkDepositTotal, setBulkDepositTotal] = useState<string>("");
  const [bulkMode, setBulkMode] = useState<"proportional" | "custom">("proportional");
  const [customSplits, setCustomSplits] = useState<Record<string, string>>({
    ซอย1: "",
    ซอย2: "",
    ซามีญ่า: "",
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
            if (!mgrBoxMap[m[1]]) mgrBoxMap[m[1]] = {};
            mgrBoxMap[m[1]][m[2]] = row.value;
          }
        });

        const computeForLoc = (loc: string): LocBox => {
          const matchLocShift = (s: any) => {
            const sLoc = s.shift_location || shiftMeta[s.id]?.shift_location || inferShiftLocation(s.staff_name, null);
            return sLoc === loc;
          };
          const locShiftIds = new Set(allShifts.filter(matchLocShift).map((s: any) => s.id));
          const matchLocHandover = (h: any) =>
            h.shift_location ? h.shift_location === loc : locShiftIds.has(h.shift_id);

          // สะสมยอดยกมาตั้งแต่วันที่เริ่มใช้งานจริง 2026-11-24 ถึงวันก่อนหน้า (ตรงกับ DailyReport.tsx 100%)
          const locMgrBoxByDate = mgrBoxMap[loc] || {};
          const todaySaved = locMgrBoxByDate[businessDateStr] || {};
          const locPriorHandovers = allHandovers.filter(
            (h) => matchLocHandover(h) && h.business_date >= "2026-11-24" && h.business_date < businessDateStr
          );

          let brought = 0;
          if (todaySaved.broughtOverride != null) {
            brought = Number(todaySaved.broughtOverride);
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
              const dayNet = locPriorHandovers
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
          const netShifts = todayHandovers.reduce((sum, h) => sum + Number(h.actual_amount || 0), 0);

          const outExp = Number(todaySaved.outExpOverride ?? 0);
          const bankDeposit = Number(todaySaved.bankDeposit ?? 0);
          const carried = brought + netShifts - outExp - bankDeposit;

          return {
            location: loc,
            brought,
            netShifts,
            outExp,
            bankDeposit,
            carried,
            note: todaySaved.note || "",
          };
        };

        const result = LOCATIONS.map((loc) => computeForLoc(loc));
        if (!cancelled) {
          setBoxes(result);
          const first = result.find((b) => b.location === editLoc) || result[0];
          if (first) {
            setEditOutExp(String(first.outExp));
            setEditBankDep(String(first.bankDeposit));
            setEditNote(first.note || "");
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

      await supabase.from("system_settings").upsert(
        {
          key: `mgr_cash_box_${editLoc}_${businessDateStr}`,
          value: {
            ...(existing?.value || {}),
            broughtOverride: existing?.value?.broughtOverride ?? target.brought,
            outExpOverride: newOutExp,
            bankDeposit: newBankDep,
            note: editNote.trim() || undefined,
            updatedBy: editorName,
            updatedAt: nowIso,
          },
        },
        { onConflict: "key" }
      );

      await logActivity({
        category: "billing",
        action: "update",
        staffName: editorName,
        target: `อัปเดตกล่องเงินสด (${editLoc} • ${businessDateStr})`,
        details: `บันทึกจากหน้ารวม 3 สาขา: จ่ายนอกกะ ฿${newOutExp.toLocaleString()}, ฝากธนาคาร ฿${newBankDep.toLocaleString()}${editNote.trim() ? ` (${editNote.trim()})` : ""}`,
      });

      setStatusMsg(`✅ บันทึกยอดของ "${editLoc}" เรียบร้อยแล้ว และเชื่อมเข้าหน้ารายงานการเงินอัตโนมัติ`);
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
      for (const b of boxes) {
        const depAmt = splits[b.location] || 0;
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
              broughtOverride: existing?.value?.broughtOverride ?? b.brought,
              outExpOverride: existing?.value?.outExpOverride ?? b.outExp,
              bankDeposit: depAmt,
              updatedBy: editorName,
              updatedAt: nowIso,
            },
          },
          { onConflict: "key" }
        );
      }

      const totalDep = Object.values(splits).reduce((s, v) => s + v, 0);
      await logActivity({
        category: "billing",
        action: "update",
        staffName: editorName,
        target: `นำฝากธนาคารรวม 3 สาขา (${businessDateStr})`,
        details: `นำฝากธนาคารรวม ฿${totalDep.toLocaleString()} (ซอย1: ฿${(splits["ซอย1"] || 0).toLocaleString()}, ซอย2: ฿${(splits["ซอย2"] || 0).toLocaleString()}, ซามีญ่า: ฿${(splits["ซามีญ่า"] || 0).toLocaleString()})`,
      });

      setStatusMsg(`✅ บันทึกยอดฝากธนาคารรวม ฿${totalDep.toLocaleString()} และหักออกจากยอดยกไปของทั้ง 3 สาขาเรียบร้อยแล้ว`);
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
            <span>💼 รวมเงินสดผู้จัดการ 3 สาขา &amp; บริหารเงินฝากธนาคาร</span>
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            รอบบัญชี: <b className="text-slate-800">{dateLabel}</b> • เปรียบเทียบกล่อง 1–5 (ซอย 1, ซอย 2, ซามีญ่า) และบันทึกจ่ายนอกกะ / ฝากธนาคารเชื่อมตรงรายงานการเงินแต่ละสาขาอัตโนมัติ
          </p>
        </div>
        <button
          type="button"
          onClick={() => window.print()}
          className="no-print px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold whitespace-nowrap cursor-pointer"
        >
          🖨️ พิมพ์สรุป 3 สาขา
        </button>
      </div>

      {statusMsg && (
        <div className="bg-emerald-50 border border-emerald-300 text-emerald-900 px-4 py-3 rounded-xl text-xs font-bold">
          {statusMsg}
        </div>
      )}

      {/* ตารางเปรียบเทียบกล่อง 1-5 ของ 3 สาขา + รวม */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead className="bg-slate-900 text-white text-xs">
              <tr>
                <th className="py-3 px-4 text-left font-black">รายการกล่องเงินสดผู้จัดการ (1–5)</th>
                {boxes.map((b) => (
                  <th key={b.location} className="py-3 px-4 text-right font-black">
                    📍 {b.location}
                  </th>
                ))}
                <th className="py-3 px-4 text-right font-black bg-indigo-950 text-amber-300">
                  รวมทั้งหมด (3 สาขา)
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs sm:text-sm">
              {loading ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-slate-400 font-bold">
                    กำลังคำนวณยอดเงินสดทั้ง 3 สาขา...
                  </td>
                </tr>
              ) : (
                <>
                  <tr className="hover:bg-slate-50">
                    <td className="py-3 px-4 font-bold text-slate-800">1. เงินสดสะสมยกมา</td>
                    {boxes.map((b) => (
                      <td key={b.location} className="py-3 px-4 text-right font-bold text-slate-700">
                        {fmt(b.brought)}
                      </td>
                    ))}
                    <td className="py-3 px-4 text-right font-black bg-indigo-50/40 text-slate-900">
                      {fmt(grand.brought)}
                    </td>
                  </tr>

                  <tr className="hover:bg-slate-50">
                    <td className="py-3 px-4 font-bold text-emerald-800">2. (+) รับสุทธิจากพนักงานวันนี้</td>
                    {boxes.map((b) => (
                      <td key={b.location} className="py-3 px-4 text-right font-bold text-emerald-700">
                        +{fmt(b.netShifts)}
                      </td>
                    ))}
                    <td className="py-3 px-4 text-right font-black bg-indigo-50/40 text-emerald-800">
                      +{fmt(grand.netShifts)}
                    </td>
                  </tr>

                  <tr className="hover:bg-slate-50">
                    <td className="py-3 px-4 font-bold text-rose-800">3. (-) หัก ค่าใช้จ่ายนอกกะ</td>
                    {boxes.map((b) => (
                      <td key={b.location} className="py-3 px-4 text-right font-bold text-rose-700">
                        -{fmt(b.outExp)}
                      </td>
                    ))}
                    <td className="py-3 px-4 text-right font-black bg-indigo-50/40 text-rose-800">
                      -{fmt(grand.outExp)}
                    </td>
                  </tr>

                  <tr className="hover:bg-slate-50">
                    <td className="py-3 px-4 font-bold text-blue-800">4. (-) หัก นำฝากธนาคารวันนี้</td>
                    {boxes.map((b) => (
                      <td key={b.location} className="py-3 px-4 text-right font-bold text-blue-700">
                        -{fmt(b.bankDeposit)}
                      </td>
                    ))}
                    <td className="py-3 px-4 text-right font-black bg-indigo-50/40 text-blue-800">
                      -{fmt(grand.bankDeposit)}
                    </td>
                  </tr>

                  <tr className="bg-amber-50/80 border-t-2 border-slate-400">
                    <td className="py-3.5 px-4 font-black text-slate-900">5. (=) เงินสดคงเหลือยกไปวันถัดไป</td>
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

      {/* เครื่องมือจัดการ 2 ฝั่ง: บันทึกฝากธนาคารรวมก้อนเดียว vs แก้ไขค่าใช้จ่ายนอกกะแยกสาขา */}
      <div className="no-print grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* ฝั่งซ้าย: นำฝากธนาคารรวมก้อนเดียว */}
        <div className="bg-white rounded-2xl border border-blue-200 p-4 sm:p-5 shadow-xs space-y-3">
          <div>
            <h3 className="text-sm sm:text-base font-black text-blue-950 flex items-center gap-1.5">
              <span>🏦 บันทึกนำฝากธนาคารรวมก้อนเดียว (วันนี้)</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              กรอกยอดเงินสดที่รวบรวมจาก 3 สาขาไปฝากธนาคาร ระบบจะตัดยอดข้อ 4 และอัปเดตยอดยกไปข้อ 5 ของแต่ละสาขาอัตโนมัติ
            </p>
          </div>

          <div className="flex gap-2 text-xs font-bold">
            <button
              type="button"
              onClick={() => setBulkMode("proportional")}
              className={`flex-1 py-2 rounded-xl border ${
                bulkMode === "proportional" ? "bg-blue-600 text-white border-blue-600" : "bg-slate-50 text-slate-700 border-slate-200"
              }`}
            >
              ⚡ แบ่งตัดตามสัดส่วนอัตโนมัติ
            </button>
            <button
              type="button"
              onClick={() => setBulkMode("custom")}
              className={`flex-1 py-2 rounded-xl border ${
                bulkMode === "custom" ? "bg-blue-600 text-white border-blue-600" : "bg-slate-50 text-slate-700 border-slate-200"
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
            <div className="grid grid-cols-3 gap-2">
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
            className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-black text-xs shadow-xs disabled:opacity-50 cursor-pointer"
          >
            {saving ? "กำลังบันทึก..." : "💾 ยืนยันนำฝากธนาคารรวม 3 สาขา"}
          </button>
        </div>

        {/* ฝั่งขวา: เพิ่ม/แก้ไข ค่าใช้จ่ายนอกกะ & ฝากธนาคารเฉพาะสาขา */}
        <div className="bg-white rounded-2xl border border-rose-200 p-4 sm:p-5 shadow-xs space-y-3">
          <div>
            <h3 className="text-sm sm:text-base font-black text-rose-950 flex items-center gap-1.5">
              <span>🧾 แก้ไขค่าใช้จ่ายนอกกะ / ฝากธนาคาร (รายสาขา)</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              ปรับแก้ยอดข้อ 3 และข้อ 4 ของสาขาที่เลือก มีผลต่อหน้ารายงานการเงินของสาขานั้นทันที
            </p>
          </div>

          <div className="flex gap-1.5">
            {LOCATIONS.map((loc) => (
              <button
                key={loc}
                type="button"
                onClick={() => handleSelectEditLoc(loc)}
                className={`flex-1 py-1.5 rounded-xl text-xs font-black border cursor-pointer ${
                  editLoc === loc ? "bg-rose-600 text-white border-rose-600" : "bg-slate-50 text-slate-700 border-slate-200"
                }`}
              >
                📍 {loc}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-bold text-rose-900 mb-1">3. ค่าใช้จ่ายนอกกะ (฿)</label>
              <input
                type="number"
                inputMode="numeric"
                value={editOutExp}
                onChange={(e) => setEditOutExp(e.target.value)}
                className="w-full p-2 rounded-xl border border-rose-300 font-black text-rose-900 text-sm outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-blue-900 mb-1">4. นำฝากธนาคาร (฿)</label>
              <input
                type="number"
                inputMode="numeric"
                value={editBankDep}
                onChange={(e) => setEditBankDep(e.target.value)}
                className="w-full p-2 rounded-xl border border-blue-300 font-black text-blue-900 text-sm outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">หมายเหตุ / รายละเอียดค่าใช้จ่ายนอกกะ</label>
            <input
              type="text"
              value={editNote}
              onChange={(e) => setEditNote(e.target.value)}
              placeholder="เช่น ค่าซ่อมแอร์ / ค่าไฟ / ฝากเข้า SCB..."
              className="w-full p-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-800 outline-none"
            />
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={handleSaveSingleLoc}
            className="w-full py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-black text-xs shadow-xs disabled:opacity-50 cursor-pointer"
          >
            {saving ? "กำลังบันทึก..." : `💾 บันทึกยอดสาขา "${editLoc}"`}
          </button>
        </div>
      </div>
    </div>
  );
}
