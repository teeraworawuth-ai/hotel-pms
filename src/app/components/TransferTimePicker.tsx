"use client";

import { useEffect, useRef, useState } from "react";
import { useSimulatedTime } from "@/contexts/SimulatedTimeContext";

/**
 * ตัวเลือกวันที่-เวลาโอนเงินแบบกระชับ
 * - กรอกวันที่และเวลาปัจจุบันให้อัตโนมัติเมื่อเปิดใช้งาน (autoFillNow = true) และ "หยุดเวลาไว้ทันที"
 *   เพื่อให้พนักงานขยับนาทีขึ้น-ลง (-1 / +1) หรือเลือกวัน/ชั่วโมง/นาทีเองได้ง่ายและเร็ว
 * - value / onChange ใช้รูปแบบ "YYYY-MM-DDTHH:mm"
 */
interface Props {
  value: string;
  onChange: (v: string) => void;
  className?: string;
  /** หากเปิดแสดงผลแล้ว value ว่าง จะจับเวลาปัจจุบันใส่ให้ทันที 1 ครั้งแล้วหยุดเดิน (default: true) */
  autoFillNow?: boolean;
  /** ซ่อนปุ่มลัด -1 / +1 นาทีข้างกล่อง */
  hideQuickStep?: boolean;
}

const pad = (n: number) => String(n).padStart(2, "0");
export const formatDateTimeLocal = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const toDateStr = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function parseLocalDateTime(val: string, fallback: Date): Date {
  if (val && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(val)) {
    const [dp, tp] = val.split("T");
    const [y, mo, day] = dp.split("-").map(Number);
    const [h, mi] = tp.split(":").map(Number);
    const dt = new Date(y, mo - 1, day, h, mi, 0, 0);
    if (!Number.isNaN(dt.getTime())) return dt;
  }
  return new Date(fallback.getFullYear(), fallback.getMonth(), fallback.getDate(), fallback.getHours(), fallback.getMinutes(), 0, 0);
}

export default function TransferTimePicker({
  value,
  onChange,
  className = "",
  autoFillNow = true,
  hideQuickStep = false,
}: Props) {
  const { getNow } = useSimulatedTime();
  const [open, setOpen] = useState(false);
  const [datePart, setDatePart] = useState("");
  const [hourPart, setHourPart] = useState<number>(0);
  const [minutePart, setMinutePart] = useState<number>(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const didAutoFillRef = useRef(false);

  // จับเวลาปัจจุบันอัตโนมัติ 1 ครั้งทันทีที่ช่องโอน/บัตรแสดงผล แล้วหยุดเวลาไว้ให้แก้ต่อได้ง่าย
  useEffect(() => {
    if (!autoFillNow) return;
    if (!value && !didAutoFillRef.current) {
      didAutoFillRef.current = true;
      onChange(formatDateTimeLocal(getNow()));
    } else if (value) {
      didAutoFillRef.current = true;
    }
  }, [autoFillNow, value, onChange, getNow]);

  // เปิดแผง: ใช้ค่าวัน/ชั่วโมง/นาทีเดิม (หรือปัจจุบัน) เพื่อเลื่อนแก้เฉพาะนาทีได้ทันทีไม่ต้องกดชั่วโมงใหม่
  const openPanel = () => {
    const dt = parseLocalDateTime(value, getNow());
    setDatePart(toDateStr(dt));
    setHourPart(dt.getHours());
    setMinutePart(dt.getMinutes());
    setOpen(true);
  };

  // คลิกนอกแผง = ปิด
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("touchstart", onDown);
    };
  }, [open]);

  const commit = (dStr: string, h: number, m: number, closeAfter = true) => {
    onChange(`${dStr}T${pad(h)}:${pad(m)}`);
    if (closeAfter) setOpen(false);
  };

  const shiftMinutes = (deltaMins: number) => {
    const base = parseLocalDateTime(value, getNow());
    base.setMinutes(base.getMinutes() + deltaMins);
    const nextStr = formatDateTimeLocal(base);
    onChange(nextStr);
    if (open) {
      setDatePart(toDateStr(base));
      setHourPart(base.getHours());
      setMinutePart(base.getMinutes());
    }
  };

  const setNow = () => {
    const n = getNow();
    onChange(formatDateTimeLocal(n));
    setDatePart(toDateStr(n));
    setHourPart(n.getHours());
    setMinutePart(n.getMinutes());
    setOpen(false);
  };

  const today = toDateStr(getNow());
  const yd = new Date(getNow());
  yd.setDate(yd.getDate() - 1);
  const yesterday = toDateStr(yd);

  const label = value
    ? `${new Date(`${value.slice(0, 10)}T00:00:00`).toLocaleDateString("th-TH", {
        day: "numeric",
        month: "short",
        year: "2-digit",
      })} • ${value.slice(11, 16)} น.`
    : "เลือกวัน-เวลาโอน";

  return (
    <div ref={wrapRef} className={`relative flex-1 min-w-0 ${className}`}>
      <div className="flex items-center gap-1">
        {!hideQuickStep && (
          <button
            type="button"
            onClick={() => shiftMinutes(-1)}
            title="ลดลง 1 นาที"
            className="px-1.5 py-1 rounded-lg border border-blue-200 bg-white hover:bg-blue-50 text-blue-700 font-black text-[11px] leading-none shrink-0 active:scale-95 transition-colors"
          >
            -1
          </button>
        )}
        <button
          type="button"
          onClick={() => (open ? setOpen(false) : openPanel())}
          title="แตะเพื่อเปลี่ยนวันที่/ชั่วโมง/นาที (เวลาหยุดอัตโนมัติแล้ว)"
          className={`flex-1 min-w-0 flex items-center justify-between gap-1 border rounded-lg px-2 py-1 text-xs bg-white transition-colors ${
            open ? "border-blue-500 ring-2 ring-blue-500/20" : "border-blue-200 hover:border-blue-400"
          } ${value ? "text-slate-800 font-bold" : "text-slate-400"}`}
        >
          <span className="truncate">🕒 {label}</span>
          <span className="text-[10px] text-blue-600 shrink-0">{open ? "▴" : "▾"}</span>
        </button>
        {!hideQuickStep && (
          <button
            type="button"
            onClick={() => shiftMinutes(1)}
            title="เพิ่มขึ้น 1 นาที"
            className="px-1.5 py-1 rounded-lg border border-blue-200 bg-white hover:bg-blue-50 text-blue-700 font-black text-[11px] leading-none shrink-0 active:scale-95 transition-colors"
          >
            +1
          </button>
        )}
      </div>

      {open && (
        <div className="absolute left-0 top-full mt-1 z-40 w-[300px] max-w-[88vw] bg-white border-2 border-blue-200 rounded-xl shadow-xl p-2.5 space-y-2 text-xs">
          {/* แถบปรับนาทีด่วน */}
          <div className="flex items-center justify-between gap-1 pb-1.5 border-b border-slate-100">
            <div className="flex items-center gap-1">
              {[-10, -5, -1, 1, 5].map((delta) => (
                <button
                  key={delta}
                  type="button"
                  onClick={() => shiftMinutes(delta)}
                  className="px-1.5 py-1 rounded-md bg-blue-50 hover:bg-blue-600 hover:text-white text-blue-700 font-bold text-[10.5px] transition-colors"
                >
                  {delta > 0 ? `+${delta}` : delta}น.
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={setNow}
              className="text-[10.5px] font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 px-2 py-1 rounded-md shrink-0"
            >
              ⚡ ตอนนี้
            </button>
          </div>

          {/* 1. วันที่ */}
          <div className="space-y-1">
            <span className="font-black text-slate-700">1. วันที่โอน</span>
            <div className="flex items-center gap-1">
              {[
                { k: today, t: "วันนี้" },
                { k: yesterday, t: "เมื่อวาน" },
              ].map((d) => (
                <button
                  key={d.k}
                  type="button"
                  onClick={() => {
                    setDatePart(d.k);
                    commit(d.k, hourPart, minutePart, false);
                  }}
                  className={`px-2 py-1 rounded-lg border font-bold transition-colors ${
                    datePart === d.k
                      ? "bg-blue-600 text-white border-blue-600"
                      : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-blue-50"
                  }`}
                >
                  {d.t}
                </button>
              ))}
              <input
                type="date"
                value={datePart}
                onChange={(e) => {
                  if (!e.target.value) return;
                  setDatePart(e.target.value);
                  commit(e.target.value, hourPart, minutePart, false);
                }}
                className="flex-1 min-w-0 border border-slate-200 rounded-lg px-1.5 py-1 text-xs bg-white text-slate-700"
              />
            </div>
          </div>

          {/* 2. ชั่วโมง */}
          <div className="space-y-1">
            <span className="font-black text-slate-700">2. ชั่วโมง ({pad(hourPart)}:__)</span>
            <div className="grid grid-cols-8 gap-0.5">
              {Array.from({ length: 24 }, (_, h) => (
                <button
                  key={h}
                  type="button"
                  onClick={() => {
                    setHourPart(h);
                    commit(datePart, h, minutePart, false);
                  }}
                  className={`py-1 rounded-md font-bold transition-colors ${
                    hourPart === h ? "bg-blue-600 text-white" : "bg-slate-50 hover:bg-blue-50 text-slate-700"
                  }`}
                >
                  {pad(h)}
                </button>
              ))}
            </div>
          </div>

          {/* 3. นาที (เลือกแล้วปิดแผงทันที) */}
          <div className="space-y-1">
            <span className="font-black text-slate-700">
              3. นาที — {pad(hourPart)}:{pad(minutePart)} (แตะเพื่อเลือกและปิด)
            </span>
            <div className="grid grid-cols-10 gap-0.5">
              {Array.from({ length: 60 }, (_, m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    setMinutePart(m);
                    commit(datePart, hourPart, m, true);
                  }}
                  className={`py-0.5 rounded text-[10px] font-bold transition-colors ${
                    minutePart === m
                      ? "bg-blue-600 text-white ring-1 ring-blue-400"
                      : "bg-slate-50 hover:bg-blue-600 hover:text-white text-slate-700"
                  }`}
                >
                  {pad(m)}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
