"use client";

import { useEffect, useState } from "react";
import { useSimulatedTime } from "@/contexts/SimulatedTimeContext";
import { useShift } from "@/contexts/ShiftContext";
import { resolveEffectivePermissions } from "@/lib/permissions";
import DailyReport from "./DailyReport";
import CashConsolidationView from "./CashConsolidationView";
import BookingAdvanceReportView from "./BookingAdvanceReportView";
import GuestReport from "./GuestReport";
import AnomalyReport from "./AnomalyReport";
import AnomalyHistory from "./AnomalyHistory";
import HousekeepingOvertime from "./HousekeepingOvertime";
import HousekeepingReport from "./HousekeepingReport";
import ActivityLogView from "./ActivityLogView";

type AuditTab = "daily" | "consolidation" | "booking" | "guest" | "housekeeping" | "anomaly" | "history" | "activity_log";

const SECONDARY_TABS: { id: AuditTab; label: string }[] = [
  { id: "housekeeping", label: "🧹 รายงานทำความสะอาดแม่บ้าน" },
  { id: "booking", label: "📅 รายงานการจอง" },
  { id: "guest", label: "👤 รายงานผู้เข้าพัก" },
  { id: "anomaly", label: "🚨 ความผิดปกติ" },
  { id: "history", label: "✅ ประวัติการตรวจสอบ" },
  { id: "activity_log", label: "📜 ประวัติการใช้งาน (Log 30 วัน)" },
];

export default function AuditPage() {
  const { getNow } = useSimulatedTime();
  const { getActiveBusinessDate } = useShift();
  const [activeTab, setActiveTab] = useState<AuditTab>("daily");
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  // ตั้งค่าเริ่มต้นเป็นเมื่อวาน (-1 = 24 พ.ย. 2569) เมื่อวันนี้ยังไม่มีการปิดกะ
  const [dateOffset, setDateOffset] = useState<number>(-1);
  const [canViewDaily, setCanViewDaily] = useState<boolean>(true);
  const [canViewConsolidation, setCanViewConsolidation] = useState<boolean>(true);
  const [canViewOthers, setCanViewOthers] = useState<boolean>(true);
  const [isSupervisorCheckinOnly, setIsSupervisorCheckinOnly] = useState<boolean>(false);

  useEffect(() => {
    if (typeof window !== "undefined") {
      let allowDaily = true;
      let allowConsol = true;
      let allowOthers = true;
      let supCheckinOnly = false;
      try {
        const saved = localStorage.getItem("auth_user");
        if (saved) {
          const parsed = JSON.parse(saved);
          const role = String(parsed?.role || "staff").toLowerCase();
          const perms = resolveEffectivePermissions(role, parsed?.permissions);
          if (role === "supervisor") {
            // ผู้ดูแล / ผู้ตรวจสอบ: ดูรายงานการเงินได้เฉพาะ "ตารางเช็คอิน" (ซ่อนสรุป/ส่งเงินสด) และห้ามเห็น "รวมเงินสด 4 สาขา & ฝากธนาคาร"
            allowDaily = true;
            allowConsol = false;
            supCheckinOnly = true;
          } else {
            allowDaily = perms.auditDaily;
            allowConsol = perms.auditConsolidation;
          }
          allowOthers = perms.auditOtherReports;
        }
      } catch {}

      setCanViewDaily(allowDaily);
      setCanViewConsolidation(allowConsol);
      setCanViewOthers(allowOthers);
      setIsSupervisorCheckinOnly(supCheckinOnly);

      const params = new URLSearchParams(window.location.search);
      const tabParam = params.get("tab") as AuditTab | null;

      const isAllowedTab = (t: AuditTab) => {
        if (t === "daily") return allowDaily;
        if (t === "consolidation") return allowConsol;
        if (t === "booking" && supCheckinOnly) return false;
        return allowOthers;
      };

      const pickFallback = (): AuditTab => {
        if (allowDaily) return "daily";
        if (allowConsol) return "consolidation";
        return supCheckinOnly ? "anomaly" : "booking";
      };

      if (
        tabParam &&
        (tabParam === "daily" ||
          tabParam === "consolidation" ||
          tabParam === "booking" ||
          tabParam === "housekeeping" ||
          tabParam === "activity_log" ||
          tabParam === "guest" ||
          tabParam === "anomaly" ||
          tabParam === "history") &&
        isAllowedTab(tabParam)
      ) {
        setActiveTab(tabParam);
      } else if (!isAllowedTab("daily")) {
        setActiveTab(pickFallback());
      }
    }
  }, []);

  // สร้างตัวเลือก Dropdown 15 วัน (อิงวันธุรกิจปัจจุบัน — หากปิดกะสุดท้ายตั้งแต่ 05:30 น. แล้ว จะเริ่มวันใหม่ทันที)
  const dateOptions = Array.from({ length: 16 }, (_, i) => {
    const d = getActiveBusinessDate();
    d.setDate(d.getDate() - i);
    const labelStr = d.toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" });
    return {
      offset: -i,
      label: i === 0 ? `วันนี้ (${labelStr})` : labelStr,
    };
  });

  return (
    <div id="audit-page-root" className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500 pb-20 print:space-y-0 print:pb-0 print:m-0">
      <header className="no-print flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <h1 className="text-3xl font-bold text-slate-800 tracking-tight">รายงานประจำวัน &amp; ตรวจสอบ (Daily Report &amp; Audit)</h1>
          <p className="text-slate-500 mt-2">สรุปรายได้-รับชำระเงินประจำวัน ตรวจสอบความผิดปกติ วิเคราะห์การใช้พลังงาน และดูประวัติการใช้งานย้อนหลัง 30 วัน</p>
        </div>
        <a
          href="/simulation-5-days.html"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-xs font-bold shadow-xs transition-all whitespace-nowrap"
        >
          🖨️ เปิดเอกสารจำลองสถานการณ์ 5 วัน (พิมพ์ A4)
        </a>
      </header>

      {/* Tabs (แบบที่ 1: 2 ปุ่มหลัก + 1 ดรอปดาวน์รายงานอื่นๆ — ซ่อนปุ่มตามสิทธิ์ผู้ใช้งาน) */}
      <div className="no-print flex flex-wrap sm:flex-nowrap items-center gap-1.5 bg-white rounded-xl shadow-sm border border-slate-200 p-1.5 relative">
        {canViewDaily && (
          <button
            onClick={() => {
              setActiveTab("daily");
              setMoreMenuOpen(false);
            }}
            className={`flex-1 py-2.5 px-4 rounded-lg text-sm font-bold whitespace-nowrap transition-colors cursor-pointer ${
              activeTab === "daily" ? "bg-emerald-600 text-white shadow-xs" : "text-slate-700 hover:bg-slate-50"
            }`}
          >
            {isSupervisorCheckinOnly ? "📋 รายงานการเงิน (ตารางเช็คอิน)" : "📊 รายงานเงินสดประจำวัน"}
          </button>
        )}

        {canViewConsolidation && (
          <button
            onClick={() => {
              setActiveTab("consolidation");
              setMoreMenuOpen(false);
            }}
            className={`flex-1 py-2.5 px-4 rounded-lg text-sm font-bold whitespace-nowrap transition-colors cursor-pointer ${
              activeTab === "consolidation" ? "bg-indigo-600 text-white shadow-xs" : "text-slate-700 hover:bg-slate-50"
            }`}
          >
            💼 รวมเงินสด 4 สาขา &amp; ฝากธนาคาร
          </button>
        )}

        {canViewOthers && (
          <div className="relative flex-1">
          <button
            type="button"
            onClick={() => setMoreMenuOpen((o) => !o)}
            className={`w-full py-2.5 px-4 rounded-lg text-sm font-bold whitespace-nowrap transition-colors flex items-center justify-center gap-1.5 cursor-pointer ${
              SECONDARY_TABS.some((t) => t.id === activeTab)
                ? "bg-slate-900 text-white shadow-xs"
                : "bg-slate-100 text-slate-700 hover:bg-slate-200"
            }`}
          >
            <span>
              {SECONDARY_TABS.find((t) => t.id === activeTab)?.label || "📂 รายงาน & ตรวจสอบอื่นๆ"}
            </span>
            <span className="text-xs opacity-80">▾</span>
          </button>

          {moreMenuOpen && (
            <div className="absolute right-0 mt-2 w-full sm:w-72 bg-white rounded-xl shadow-xl border border-slate-200 py-1.5 z-50">
              {SECONDARY_TABS.filter((item) => !(isSupervisorCheckinOnly && item.id === "booking")).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(item.id);
                    setMoreMenuOpen(false);
                  }}
                  className={`w-full text-left px-4 py-2.5 text-sm font-bold transition-colors flex items-center justify-between cursor-pointer ${
                    activeTab === item.id
                      ? "bg-indigo-50 text-indigo-800"
                      : "text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  <span>{item.label}</span>
                  {activeTab === item.id && <span className="text-xs text-indigo-600">●</span>}
                </button>
              ))}
            </div>
          )}
          </div>
        )}
      </div>

      {/* Date Dropdown (เฉพาะแท็บรายงานรายวัน) */}
      {activeTab !== "activity_log" && (
        <div className="no-print flex flex-wrap items-center gap-2 bg-white px-3 py-2.5 sm:p-4 rounded-xl shadow-sm border border-slate-200 w-full sm:w-fit">
          <label className="text-xs sm:text-sm font-bold text-slate-700 mr-1 whitespace-nowrap">เลือกวันที่ตรวจสอบ:</label>
          <div className="flex items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => setDateOffset((d) => Math.max(-15, d - 1))}
              disabled={dateOffset <= -15}
              className="px-2.5 py-1.5 sm:px-3 sm:py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-black disabled:opacity-40"
            >
              ◀
            </button>
            <select
              value={dateOffset}
              onChange={(e) => setDateOffset(Number(e.target.value))}
              className="border border-slate-300 rounded-lg px-2.5 py-1.5 sm:px-3 sm:py-2 text-xs sm:text-sm font-medium focus:ring-2 focus:ring-blue-500 outline-none whitespace-nowrap"
            >
              {dateOptions.map((opt) => (
                <option key={opt.offset} value={opt.offset}>
                  {opt.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setDateOffset((d) => Math.min(0, d + 1))}
              disabled={dateOffset >= 0}
              className="px-2.5 py-1.5 sm:px-3 sm:py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-black disabled:opacity-40"
            >
              ▶
            </button>
          </div>
        </div>
      )}

      {/* Content (ตรวจสิทธิ์ก่อนเรนเดอร์ทุกครั้ง) */}
      <div id="audit-page-content" className="mt-6 print:mt-0">
        {activeTab === "daily" && canViewDaily && <DailyReport dateOffset={dateOffset} onChangeDateOffset={setDateOffset} />}
        {activeTab === "consolidation" && canViewConsolidation && <CashConsolidationView dateOffset={dateOffset} />}
        {activeTab === "booking" && canViewOthers && !isSupervisorCheckinOnly && <BookingAdvanceReportView dateOffset={dateOffset} />}
        {activeTab === "housekeeping" && canViewOthers && <HousekeepingReport dateOffset={dateOffset} />}
        {activeTab === "guest" && canViewOthers && <GuestReport dateOffset={dateOffset} />}
        {activeTab === "anomaly" && canViewOthers && <HousekeepingOvertime dateOffset={dateOffset} />}
        {activeTab === "anomaly" && canViewOthers && <AnomalyReport dateOffset={dateOffset} />}
        {activeTab === "history" && canViewOthers && <AnomalyHistory dateOffset={dateOffset} />}
        {activeTab === "activity_log" && canViewOthers && <ActivityLogView />}
      </div>
    </div>
  );
}
