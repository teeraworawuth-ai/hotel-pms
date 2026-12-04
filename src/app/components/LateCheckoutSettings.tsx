"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { logActivity } from "@/lib/activityLog";
import {
  DEFAULT_LATE_CHECKOUT_RATES,
  LateCheckoutRates,
  OVERNIGHT_LATE_BANDS,
  OvernightLateCheckoutRates,
  SHORT_STAY_LATE_BANDS,
  ShortStayLateCheckoutRates,
  getCurrentOvernightLateClockBand,
  mergeLateCheckoutRates,
} from "@/lib/lateCheckout";

interface AuditHistoryEntry {
  id: string;
  timestamp: string;
  by: string;
  role?: string;
  changesSummary: string[];
}

export default function LateCheckoutSettings() {
  const [rates, setRates] = useState<LateCheckoutRates>(DEFAULT_LATE_CHECKOUT_RATES);
  const [initialRates, setInitialRates] = useState<LateCheckoutRates>(DEFAULT_LATE_CHECKOUT_RATES);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState<AuditHistoryEntry[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [currentActor, setCurrentActor] = useState<{ name: string; role: string }>({
    name: "Admin",
    role: "admin",
  });
  const [activeOvernightBandKey, setActiveOvernightBandKey] = useState<string | null>(null);

  useEffect(() => {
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

    const updateBand = () => {
      const b = getCurrentOvernightLateClockBand();
      setActiveOvernightBandKey(b?.key || null);
    };
    updateBand();
    const interval = setInterval(updateBand, 30000);
    fetchSettings();
    return () => clearInterval(interval);
  }, []);

  async function fetchSettings() {
    setLoading(true);
    try {
      const { data } = await supabase
        .from("system_settings")
        .select("key, value")
        .in("key", ["late_checkout_rates", "late_checkout_rates_history"]);

      if (data) {
        const ratesSetting = data.find((s) => s.key === "late_checkout_rates");
        if (ratesSetting && ratesSetting.value) {
          const merged = mergeLateCheckoutRates(ratesSetting.value);
          setRates(merged);
          setInitialRates(merged);
        }

        const historySetting = data.find((s) => s.key === "late_checkout_rates_history");
        if (historySetting && Array.isArray(historySetting.value)) {
          setHistory(historySetting.value);
        }
      }
    } catch (err) {
      console.error("Error fetching late check-out rates:", err);
    } finally {
      setLoading(false);
    }
  }

  function handleOvernightRateChange(
    bandKey: keyof OvernightLateCheckoutRates,
    typeKey: "single" | "double" | "house",
    valueStr: string
  ) {
    const val = valueStr === "" ? 0 : Math.max(0, Number(valueStr) || 0);
    setRates((prev) => ({
      ...prev,
      overnight: {
        ...prev.overnight,
        [bandKey]: {
          ...prev.overnight[bandKey],
          [typeKey]: val,
        },
      },
    }));
  }

  function handleShortStayRateChange(
    bandKey: keyof ShortStayLateCheckoutRates,
    typeKey: "single" | "double" | "house",
    valueStr: string
  ) {
    const val = valueStr === "" ? 0 : Math.max(0, Number(valueStr) || 0);
    setRates((prev) => ({
      ...prev,
      shortStay: {
        ...prev.shortStay,
        [bandKey]: {
          ...prev.shortStay[bandKey],
          [typeKey]: val,
        },
      },
    }));
  }

  async function handleSave() {
    setSaving(true);
    try {
      const changes: string[] = [];
      const typeLabels = { single: "เตียงเดี่ยว", double: "เตียงคู่", house: "บ้าน" };

      OVERNIGHT_LATE_BANDS.forEach((band) => {
        const oldBand = initialRates.overnight[band.key] || DEFAULT_LATE_CHECKOUT_RATES.overnight[band.key];
        const newBand = rates.overnight[band.key];
        (["single", "double", "house"] as const).forEach((t) => {
          if (oldBand[t] !== newBand[t]) {
            changes.push(
              `[ค้างคืน ${band.timeRange} / ${typeLabels[t]}]: ฿${oldBand[t].toLocaleString()} ➔ ฿${newBand[t].toLocaleString()}`
            );
          }
        });
      });

      SHORT_STAY_LATE_BANDS.forEach((band) => {
        const oldBand = initialRates.shortStay[band.key] || DEFAULT_LATE_CHECKOUT_RATES.shortStay[band.key];
        const newBand = rates.shortStay[band.key];
        (["single", "double", "house"] as const).forEach((t) => {
          if (oldBand[t] !== newBand[t]) {
            changes.push(
              `[ชั่วคราว ${band.offsetRange} / ${typeLabels[t]}]: ฿${oldBand[t].toLocaleString()} ➔ ฿${newBand[t].toLocaleString()}`
            );
          }
        });
      });

      await supabase
        .from("system_settings")
        .upsert({ key: "late_checkout_rates", value: rates }, { onConflict: "key" });

      if (changes.length > 0) {
        const newEntry: AuditHistoryEntry = {
          id: Date.now().toString(),
          timestamp: new Date().toISOString(),
          by: currentActor.name,
          role: currentActor.role,
          changesSummary: changes,
        };
        const updatedHistory = [newEntry, ...history].slice(0, 50);
        setHistory(updatedHistory);
        await supabase
          .from("system_settings")
          .upsert({ key: "late_checkout_rates_history", value: updatedHistory }, { onConflict: "key" });

        await logActivity({
          category: "settings",
          action: "UPDATE",
          target: "อัตราค่าบริการ Late Check-out",
          details: `แก้ไขราคาเช็คเอาท์เกินเวลา (${changes.join(", ")}) โดย ${currentActor.name}`,
        });
      }

      setInitialRates(rates);
      alert("✅ บันทึกอัตราค่าบริการ Late Check-out เรียบร้อยแล้ว");
    } catch (err: any) {
      alert("เกิดข้อผิดพลาดในการบันทึก: " + err.message);
    } finally {
      setSaving(false);
    }
  }

  function handleResetDefaults() {
    if (confirm("คุณต้องการรีเซ็ตอัตราค่าบริการ Late Check-out ทั้งหมดกลับเป็นค่าเริ่มต้นใช่หรือไม่?")) {
      setRates(DEFAULT_LATE_CHECKOUT_RATES);
    }
  }

  if (loading) {
    return <div className="p-8 text-center text-slate-500">กำลังโหลดข้อมูลอัตราค่าบริการ Late Check-out...</div>;
  }

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-rose-500/10 via-orange-500/5 to-transparent border border-rose-200/80 rounded-2xl p-5 shadow-xs">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-2xl">⏳</span>
              <h2 className="text-xl font-bold text-slate-800">
                กำหนดอัตราค่าบริการเช็คเอาท์เกินเวลา (Late Check-out)
              </h2>
            </div>
            <p className="text-slate-600 text-xs sm:text-sm mt-1">
              กรอกเป็น <b>ยอดรวมสุทธิที่เรียกเก็บ ณ ช่วงเวลานั้น</b> แยกตามประเภทหลักของห้องพัก (เตียงเดี่ยว / เตียงคู่ / บ้าน) ทั้งแบบค้างคืนและแบบชั่วคราว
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

      {/* Table 1: Overnight Late Check-out */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 bg-slate-50/70">
          <h3 className="font-bold text-slate-800 text-sm sm:text-base flex items-center gap-2">
            <span>🌙</span>
            <span>1. แบบค้างคืน (Overnight • อิงเวลาเช็คเอาท์ปกติ 12:00 น.)</span>
          </h3>
          <p className="text-xs text-slate-500 mt-1">
            • <b>12:00:00 – 13:29:59 น.</b>: ช่วงผ่อนผัน (ฟรี ฿0) • <b>ตั้งแต่ 15:30:00 น. เป็นต้นไป</b>: บังคับพักต่อ +1 คืนอัตโนมัติ (ยกเลิกค่าปรับออกช้าเดิม) — <b>ยกเว้นห้องที่มีคิวจองวันเดียวกัน</b> จะห้ามบังคับพักต่อและตรึงค่าปรับที่ช่วงที่ 2 (เว้นแต่ย้ายห้องให้คิวจองได้)
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="bg-slate-100/70 border-b border-slate-200 text-slate-700 font-bold text-xs uppercase tracking-wider">
                <th className="py-3.5 px-4 w-56">ช่วงเวลาค้างคืน</th>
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
              <tr className="bg-emerald-50/30">
                <td className="py-3 px-4">
                  <div className="font-bold text-emerald-800 text-sm">12:00 – 13:29:59 น.</div>
                  <span className="text-[11px] text-emerald-600">ช่วงผ่อนผัน (ฟรี)</span>
                </td>
                <td colSpan={3} className="py-3 px-4 text-center text-xs font-bold text-emerald-700 border-l border-slate-100">
                  ฿0 (ไม่มีค่าปรับ)
                </td>
              </tr>

              {OVERNIGHT_LATE_BANDS.map((band, idx) => {
                const isCurrentActive = activeOvernightBandKey === band.key;
                const bandRates = rates.overnight[band.key] || DEFAULT_LATE_CHECKOUT_RATES.overnight[band.key];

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
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-slate-800 text-sm">{band.timeRange}</span>
                        {isCurrentActive && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500 text-white animate-pulse">
                            ● เวลาขณะนี้
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] text-slate-400 font-normal">{band.name}</span>
                    </td>

                    <td className="py-2.5 px-4 border-x border-slate-100 bg-blue-50/10">
                      <div className="flex items-center justify-center">
                        <div className="relative w-36">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-xs">฿</span>
                          <input
                            type="number"
                            min="0"
                            step="10"
                            value={bandRates.single === 0 ? "" : bandRates.single}
                            onChange={(e) => handleOvernightRateChange(band.key, "single", e.target.value)}
                            placeholder="0"
                            className="w-full pl-7 pr-3 py-1.5 text-right font-bold text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/40 text-blue-900"
                          />
                        </div>
                      </div>
                    </td>

                    <td className="py-2.5 px-4 border-r border-slate-100 bg-purple-50/10">
                      <div className="flex items-center justify-center">
                        <div className="relative w-36">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-xs">฿</span>
                          <input
                            type="number"
                            min="0"
                            step="10"
                            value={bandRates.double === 0 ? "" : bandRates.double}
                            onChange={(e) => handleOvernightRateChange(band.key, "double", e.target.value)}
                            placeholder="0"
                            className="w-full pl-7 pr-3 py-1.5 text-right font-bold text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500/40 text-purple-900"
                          />
                        </div>
                      </div>
                    </td>

                    <td className="py-2.5 px-4 bg-emerald-50/10">
                      <div className="flex items-center justify-center">
                        <div className="relative w-36">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-xs">฿</span>
                          <input
                            type="number"
                            min="0"
                            step="10"
                            value={bandRates.house === 0 ? "" : bandRates.house}
                            onChange={(e) => handleOvernightRateChange(band.key, "house", e.target.value)}
                            placeholder="0"
                            className="w-full pl-7 pr-3 py-1.5 text-right font-bold text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/40 text-emerald-900"
                          />
                        </div>
                      </div>
                    </td>
                  </tr>
                );
              })}

              <tr className="bg-rose-50/50">
                <td className="py-3 px-4">
                  <div className="font-bold text-rose-800 text-sm">ตั้งแต่ 15:30:00 น. เป็นต้นไป</div>
                  <span className="text-[11px] text-rose-600">จุดตัดบังคับพักต่อ +1 คืน</span>
                </td>
                <td colSpan={3} className="py-3 px-4 text-center text-xs font-bold text-rose-700 border-l border-slate-100">
                  บังคับพักต่อ +1 คืนอัตโนมัติ (คิดราคาห้องคืนนั้นตาม Smart Pricing) • หากมีคิวจองห้องเดียวกันวันนี้ ห้ามพักต่อ (บังคับเช็คเอาท์ + ค่าปรับช่วงที่ 2)
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Table 2: Short-Stay Late Check-out */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 bg-slate-50/70">
          <h3 className="font-bold text-slate-800 text-sm sm:text-base flex items-center gap-2">
            <span>🕒</span>
            <span>2. แบบชั่วคราว (Short Stay • นับต่อจากเวลาครบกำหนดเช็คเอาท์ของห้องนั้น)</span>
          </h3>
          <p className="text-xs text-slate-500 mt-1">
            • <b>+0:00:00 – +0:29:59</b>: ช่วงผ่อนผัน (ฟรี ฿0) • <b>ช่วงที่ 3 (+2:15:00 – +2:44:59)</b>: <b>บังคับเช็คเอาท์ทันทีตั้งแต่เข้าสู่ช่วงที่ 3 พร้อมคิดค่าปรับช่วงที่ 3</b> (ไม่บังคับพักต่อ หากต้องการอยู่ต่อต้องเช็คเอาท์และเช็คอินใหม่)
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="bg-slate-100/70 border-b border-slate-200 text-slate-700 font-bold text-xs uppercase tracking-wider">
                <th className="py-3.5 px-4 w-56">ระยะเวลาที่เกินกำหนดออก</th>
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
              <tr className="bg-emerald-50/30">
                <td className="py-3 px-4">
                  <div className="font-bold text-emerald-800 text-sm">+0:00:00 – +0:29:59</div>
                  <span className="text-[11px] text-emerald-600">ช่วงผ่อนผัน (29 นาที 59 วินาทีแรก)</span>
                </td>
                <td colSpan={3} className="py-3 px-4 text-center text-xs font-bold text-emerald-700 border-l border-slate-100">
                  ฿0 (ไม่มีค่าปรับ)
                </td>
              </tr>

              {SHORT_STAY_LATE_BANDS.map((band, idx) => {
                const bandRates = rates.shortStay[band.key] || DEFAULT_LATE_CHECKOUT_RATES.shortStay[band.key];

                return (
                  <tr
                    key={band.key}
                    className={`transition-colors ${
                      band.isMandatoryCheckout
                        ? "bg-rose-50/40"
                        : idx % 2 === 0
                        ? "bg-white"
                        : "bg-slate-50/30"
                    } hover:bg-slate-50/80`}
                  >
                    <td className="py-3.5 px-4">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className={`font-bold text-sm ${band.isMandatoryCheckout ? "text-rose-800" : "text-slate-800"}`}>
                          {band.offsetRange}
                        </span>
                      </div>
                      <span className={`text-[11px] font-normal ${band.isMandatoryCheckout ? "text-rose-600 font-semibold" : "text-slate-400"}`}>
                        {band.name}
                      </span>
                    </td>

                    <td className="py-2.5 px-4 border-x border-slate-100 bg-blue-50/10">
                      <div className="flex items-center justify-center">
                        <div className="relative w-36">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-xs">฿</span>
                          <input
                            type="number"
                            min="0"
                            step="10"
                            value={bandRates.single === 0 ? "" : bandRates.single}
                            onChange={(e) => handleShortStayRateChange(band.key, "single", e.target.value)}
                            placeholder="0"
                            className="w-full pl-7 pr-3 py-1.5 text-right font-bold text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/40 text-blue-900"
                          />
                        </div>
                      </div>
                    </td>

                    <td className="py-2.5 px-4 border-r border-slate-100 bg-purple-50/10">
                      <div className="flex items-center justify-center">
                        <div className="relative w-36">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-xs">฿</span>
                          <input
                            type="number"
                            min="0"
                            step="10"
                            value={bandRates.double === 0 ? "" : bandRates.double}
                            onChange={(e) => handleShortStayRateChange(band.key, "double", e.target.value)}
                            placeholder="0"
                            className="w-full pl-7 pr-3 py-1.5 text-right font-bold text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500/40 text-purple-900"
                          />
                        </div>
                      </div>
                    </td>

                    <td className="py-2.5 px-4 bg-emerald-50/10">
                      <div className="flex items-center justify-center">
                        <div className="relative w-36">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-xs">฿</span>
                          <input
                            type="number"
                            min="0"
                            step="10"
                            value={bandRates.house === 0 ? "" : bandRates.house}
                            onChange={(e) => handleShortStayRateChange(band.key, "house", e.target.value)}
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
            💡 เมื่อบันทึกแล้ว ระบบจะอัปเดตการคิดค่าปรับ Late Check-out ทั้งแบบค้างคืนและชั่วคราวหน้าเคาน์เตอร์ทันที
          </p>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="w-full sm:w-auto px-6 py-2.5 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-xl shadow-sm transition-all active:scale-95 disabled:bg-slate-300 flex items-center justify-center gap-2"
          >
            {saving ? "กำลังบันทึก..." : "💾 บันทึกอัตรา Late Check-out"}
          </button>
        </div>
      </div>

      {/* Audit Trail */}
      {showHistory && (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-3 animate-in fade-in duration-200">
          <div className="flex justify-between items-center border-b border-slate-100 pb-3">
            <h4 className="font-bold text-slate-800 text-sm flex items-center gap-2">
              <span>📜</span> ประวัติร่องรอยการแก้ไขอัตรา Late Check-out (Audit Trail)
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
