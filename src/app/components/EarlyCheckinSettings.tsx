"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { logActivity } from "@/lib/activityLog";
import {
  EARLY_CHECKIN_BANDS,
  DEFAULT_EARLY_CHECKIN_RATES,
  EarlyCheckinRates,
  getCurrentEarlyCheckinBand,
} from "@/lib/earlyCheckin";

interface AuditHistoryEntry {
  id: string;
  timestamp: string;
  by: string;
  role?: string;
  notes?: string;
  changesSummary: string[];
}

export default function EarlyCheckinSettings() {
  const [rates, setRates] = useState<EarlyCheckinRates>(DEFAULT_EARLY_CHECKIN_RATES);
  const [initialRates, setInitialRates] = useState<EarlyCheckinRates>(DEFAULT_EARLY_CHECKIN_RATES);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState<AuditHistoryEntry[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [currentActor, setCurrentActor] = useState<{ name: string; role: string }>({ name: "Admin", role: "admin" });
  const [activeBandKey, setActiveBandKey] = useState<string | null>(null);

  useEffect(() => {
    // Check current actor
    try {
      const saved = localStorage.getItem("auth_user");
      if (saved) {
        const parsed = JSON.parse(saved);
        setCurrentActor({
          name: parsed?.name || parsed?.username || "เจ้าหน้าที่",
          role: parsed?.role || "admin",
        });
      }
    } catch {}

    // Check active band
    const currentBand = getCurrentEarlyCheckinBand();
    setActiveBandKey(currentBand?.key || null);
    const interval = setInterval(() => {
      const b = getCurrentEarlyCheckinBand();
      setActiveBandKey(b?.key || null);
    }, 30000);

    fetchSettings();
    return () => clearInterval(interval);
  }, []);

  async function fetchSettings() {
    setLoading(true);
    try {
      const { data } = await supabase
        .from("system_settings")
        .select("key, value")
        .in("key", ["early_checkin_rates", "early_checkin_rates_history"]);

      if (data) {
        const ratesSetting = data.find((s) => s.key === "early_checkin_rates");
        if (ratesSetting && ratesSetting.value) {
          const merged: EarlyCheckinRates = {
            ...DEFAULT_EARLY_CHECKIN_RATES,
            ...(ratesSetting.value as EarlyCheckinRates),
          };
          setRates(merged);
          setInitialRates(merged);
        }

        const historySetting = data.find((s) => s.key === "early_checkin_rates_history");
        if (historySetting && Array.isArray(historySetting.value)) {
          setHistory(historySetting.value);
        }
      }
    } catch (err) {
      console.error("Error fetching early check-in rates:", err);
    } finally {
      setLoading(false);
    }
  }

  function handleRateChange(
    bandKey: keyof EarlyCheckinRates,
    typeKey: "single" | "double" | "house",
    valueStr: string
  ) {
    const val = valueStr === "" ? 0 : Math.max(0, Number(valueStr) || 0);
    setRates((prev) => ({
      ...prev,
      [bandKey]: {
        ...prev[bandKey],
        [typeKey]: val,
      },
    }));
  }

  async function handleSave() {
    setSaving(true);
    try {
      // Find diffs for audit trail
      const changes: string[] = [];
      const typeLabels = { single: "เตียงเดี่ยว", double: "เตียงคู่", house: "บ้าน" };

      EARLY_CHECKIN_BANDS.forEach((band) => {
        const oldBand = initialRates[band.key] || DEFAULT_EARLY_CHECKIN_RATES[band.key];
        const newBand = rates[band.key];
        (["single", "double", "house"] as const).forEach((t) => {
          if (oldBand[t] !== newBand[t]) {
            changes.push(
              `${band.timeRange} [${typeLabels[t]}]: ฿${oldBand[t].toLocaleString()} ➔ ฿${newBand[t].toLocaleString()}`
            );
          }
        });
      });

      // 1. Save rates
      await supabase
        .from("system_settings")
        .upsert({ key: "early_checkin_rates", value: rates }, { onConflict: "key" });

      // 2. If changes exist, update history
      if (changes.length > 0) {
        const newEntry: AuditHistoryEntry = {
          id: Date.now().toString(),
          timestamp: new Date().toISOString(),
          by: currentActor.name,
          role: currentActor.role,
          changesSummary: changes,
        };
        const updatedHistory = [newEntry, ...history].slice(0, 50); // keep last 50 edits
        setHistory(updatedHistory);
        await supabase
          .from("system_settings")
          .upsert({ key: "early_checkin_rates_history", value: updatedHistory }, { onConflict: "key" });

        // 3. Log to activity logs
        await logActivity({
          category: "settings",
          action: "UPDATE",
          target: "อัตราค่าบริการ Early Check-in",
          details: `แก้ไขราคาเช็คอินก่อนเวลา (${changes.join(", ")}) โดย ${currentActor.name}`,
        });
      }

      setInitialRates(rates);
      alert("✅ บันทึกอัตราค่าบริการ Early Check-in เรียบร้อยแล้ว");
    } catch (err: any) {
      alert("เกิดข้อผิดพลาดในการบันทึก: " + err.message);
    } finally {
      setSaving(false);
    }
  }

  function handleResetDefaults() {
    if (confirm("คุณต้องการรีเซ็ตอัตราค่าบริการทั้งหมดกลับเป็นค่าเริ่มต้นใช่หรือไม่?")) {
      setRates(DEFAULT_EARLY_CHECKIN_RATES);
    }
  }

  if (loading) {
    return <div className="p-8 text-center text-slate-500">กำลังโหลดข้อมูลอัตราค่าบริการ...</div>;
  }

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-amber-500/10 via-amber-500/5 to-transparent border border-amber-200/80 rounded-2xl p-5 shadow-xs">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-2xl">⏱️</span>
              <h2 className="text-xl font-bold text-slate-800">
                กำหนดอัตราค่าบริการเช็คอินก่อนเวลา (Early Check-in)
              </h2>
            </div>
            <p className="text-slate-600 text-xs sm:text-sm mt-1">
              ระบบจะคิดค่าบริการเสริมอัตโนมัติเฉพาะ<b>แบบค้างคืน</b>เมื่อทำรายการเช็คอินจริงในช่วงเวลา <b>06:45 – 10:44:59 น.</b>{" "}
              โดยคิดแยกจากค่าห้องพักปกติของวันนั้น (หากเป็นการจองล่วงหน้า หรือการเข้าพัก<b>แบบชั่วคราว</b>จะไม่ถูกคิดค่าบริการนี้)
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleResetDefaults}
              className="px-3.5 py-2 text-xs font-semibold text-slate-600 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl transition-all shadow-2xs"
            >
              🔄 คืนค่าเริ่มต้น
            </button>
            <button
              type="button"
              onClick={() => setShowHistory(!showHistory)}
              className="px-3.5 py-2 text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-xl transition-all"
            >
              📜 ร่องรอยการแก้ไข ({history.length})
            </button>
          </div>
        </div>
      </div>

      {/* Pricing Matrix Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex justify-between items-center bg-slate-50/70">
          <div>
            <h3 className="font-bold text-slate-800 text-sm sm:text-base">
              ตารางราคา 5 ช่วงเวลา แยกตามประเภทหลัก (Primary Room Type)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              กำหนดราคาค่าบริการเสริม (บาท) สำหรับ เตียงเดี่ยว, เตียงคู่, และ บ้าน ในแต่ละช่วงเวลา
            </p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="bg-slate-100/70 border-b border-slate-200 text-slate-700 font-bold text-xs uppercase tracking-wider">
                <th className="py-3.5 px-4 w-44">ช่วงเวลา (06:45 - 10:44)</th>
                <th className="py-3.5 px-4 text-center bg-blue-50/50 text-blue-900 border-x border-slate-200">
                  <div className="flex items-center justify-center gap-1.5">
                    <span>🛏️</span>
                    <span>เตียงเดี่ยว</span>
                  </div>
                </th>
                <th className="py-3.5 px-4 text-center bg-purple-50/50 text-purple-900 border-r border-slate-200">
                  <div className="flex items-center justify-center gap-1.5">
                    <span>👥</span>
                    <span>เตียงคู่</span>
                  </div>
                </th>
                <th className="py-3.5 px-4 text-center bg-emerald-50/50 text-emerald-900">
                  <div className="flex items-center justify-center gap-1.5">
                    <span>🏡</span>
                    <span>บ้าน</span>
                  </div>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {EARLY_CHECKIN_BANDS.map((band, idx) => {
                const isCurrentActive = activeBandKey === band.key;
                const bandRates = rates[band.key] || DEFAULT_EARLY_CHECKIN_RATES[band.key];

                return (
                  <tr
                    key={band.key}
                    className={`transition-colors ${
                      isCurrentActive
                        ? "bg-amber-50/60 font-semibold"
                        : idx % 2 === 0
                        ? "bg-white"
                        : "bg-slate-50/30"
                    } hover:bg-slate-50/80`}
                  >
                    <td className="py-3.5 px-4">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-slate-800 text-sm">{band.timeRange}</span>
                        {isCurrentActive && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500 text-white animate-pulse">
                            ● เวลาขณะนี้
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] text-slate-400 font-normal">{band.name}</span>
                    </td>

                    {/* เตียงเดี่ยว */}
                    <td className="py-2.5 px-4 border-x border-slate-100 bg-blue-50/10">
                      <div className="flex items-center justify-center">
                        <div className="relative w-36">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-xs">
                            ฿
                          </span>
                          <input
                            type="number"
                            min="0"
                            step="10"
                            value={bandRates.single === 0 ? "" : bandRates.single}
                            onChange={(e) => handleRateChange(band.key, "single", e.target.value)}
                            placeholder="0"
                            className="w-full pl-7 pr-3 py-1.5 text-right font-bold text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/40 text-blue-900"
                          />
                        </div>
                      </div>
                    </td>

                    {/* เตียงคู่ */}
                    <td className="py-2.5 px-4 border-r border-slate-100 bg-purple-50/10">
                      <div className="flex items-center justify-center">
                        <div className="relative w-36">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-xs">
                            ฿
                          </span>
                          <input
                            type="number"
                            min="0"
                            step="10"
                            value={bandRates.double === 0 ? "" : bandRates.double}
                            onChange={(e) => handleRateChange(band.key, "double", e.target.value)}
                            placeholder="0"
                            className="w-full pl-7 pr-3 py-1.5 text-right font-bold text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500/40 text-purple-900"
                          />
                        </div>
                      </div>
                    </td>

                    {/* บ้าน */}
                    <td className="py-2.5 px-4 bg-emerald-50/10">
                      <div className="flex items-center justify-center">
                        <div className="relative w-36">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-xs">
                            ฿
                          </span>
                          <input
                            type="number"
                            min="0"
                            step="10"
                            value={bandRates.house === 0 ? "" : bandRates.house}
                            onChange={(e) => handleRateChange(band.key, "house", e.target.value)}
                            placeholder="0"
                            className="w-full pl-7 pr-3 py-1.5 text-right font-bold text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/40 text-emerald-900"
                          />
                        </div>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Action Footer */}
        <div className="px-5 py-4 border-t border-slate-100 bg-slate-50/70 flex flex-col sm:flex-row justify-between items-center gap-3">
          <p className="text-xs text-slate-500">
            💡 เมื่อบันทึกแล้ว ระบบจะอัปเดตราคาคิดค่า Early Check-in หน้าเคาน์เตอร์ทันที
          </p>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="w-full sm:w-auto px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl shadow-sm transition-all active:scale-95 disabled:bg-slate-300 flex items-center justify-center gap-2"
          >
            {saving ? "กำลังบันทึก..." : "💾 บันทึกอัตราค่าบริการ"}
          </button>
        </div>
      </div>

      {/* Audit Trail Modal / Section */}
      {showHistory && (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-3 animate-in fade-in duration-200">
          <div className="flex justify-between items-center border-b border-slate-100 pb-3">
            <h4 className="font-bold text-slate-800 text-sm flex items-center gap-2">
              <span>📜</span> ประวัติร่องรอยการแก้ไขอัตราค่าบริการ (Audit Trail)
            </h4>
            <button
              onClick={() => setShowHistory(false)}
              className="text-xs font-semibold text-slate-400 hover:text-slate-600"
            >
              ปิด ✕
            </button>
          </div>

          {history.length === 0 ? (
            <p className="text-xs text-slate-400 py-4 text-center">ยังไม่มีประวัติการแก้ไขราคา</p>
          ) : (
            <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
              {history.map((item) => (
                <div key={item.id} className="py-2.5 text-xs flex flex-col sm:flex-row sm:justify-between gap-1">
                  <div>
                    <span className="font-bold text-slate-700">แก้ไขโดย: {item.by}</span>{" "}
                    {item.role && (
                      <span className="text-[10px] bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded ml-1">
                        {item.role}
                      </span>
                    )}
                    <ul className="list-disc list-inside mt-1 space-y-0.5 text-slate-600 pl-1">
                      {item.changesSummary?.map((ch, idx) => (
                        <li key={idx} className="text-[11px]">
                          {ch}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <span className="text-slate-400 text-[11px] whitespace-nowrap self-start sm:self-auto">
                    {new Date(item.timestamp).toLocaleString("th-TH")}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
