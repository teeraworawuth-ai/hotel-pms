/**
 * แหล่งคำนวณรอบการใช้ไฟผิดปกติเพียงแหล่งเดียว (Single Source of Truth)
 * ใช้ร่วมกันทั้งใน:
 *   1) /api/audit/anomalies (หน้ารายงานความผิดปกติแบบการ์ด — AnomalyReport.tsx)
 *   2) DailyReport.tsx (แถบสีแดง "⚠️ ไม่มีเช็คอิน" ในหน้ารายงานการเงินประจำวัน)
 *
 * กติกามาตรฐานเดียวกัน 100%:
 * - ขอบเขตวันธุรกิจ: 06:45:00 – 06:44:59 ของวันถัดไป
 * - เกณฑ์วัตต์: ไฟ > 0W ถือว่ายังเปิดต่อเนื่อง (ป้องกันแอร์ตัดคอมเพรสเซอร์เหลือ 7–12W แล้วหั่นรอบขาดกลางคัน)
 *   แต่ทั้งรอบต้องมียอดวัตต์สูงสุด > 15W (กันมิเตอร์สแตนด์บายร้าง 1–5W ทั้งคืนโดยไม่ได้ใช้ไฟจริง)
 * - ตัดรอบใหม่เมื่อไฟดับ (<= 0W) หรือขาดช่วงเกิน 15 นาที
 * - แยกไฟก่อนเช็คอิน/หลังเช็คเอาท์เกิน 15 นาที:
 *     • เปิดไฟต่อเนื่องชนเวลาเช็คอิน -> ตัดจบรอบที่เวลาเช็คอินพอดี
 *     • ปิดไฟจริงก่อนเวลาเช็คอิน -> จบรอบตามเวลาปิดไฟจริง
 *     • เปิดไฟต่อเนื่องข้ามเวลาเช็คเอาท์ -> เริ่มรอบที่เวลาเช็คเอาท์จริง
 * - ระยะเวลาขั้นต่ำ: ต้องเกิน 15 นาที (> 15 นาที; <= 15 นาทีถือเป็นช่วงผ่อนผันปกติ ไม่แสดงเป็นความผิดปกติ)
 * - กรองรายการที่ตรวจรับรองแล้ว (anomaly_reviews): เทียบทั้งเวลาเริ่มตรงกัน (< 1 นาที) และช่วงเวลาทับซ้อน
 */

export interface AnomalyEnergyLog {
  wattage: number;
  recorded_at: string;
  ts: number;
}

export interface AnomalyStayWindow {
  bookingId: string;
  inMs: number;
  inIso: string;
  outMs: number;
  outIso: string;
  ended: boolean;
}

export interface AnomalyReviewRecord {
  id?: string;
  room_id: string;
  session_start_time: string;
  session_end_time?: string | null;
  duration_mins?: number | null;
  avg_watt?: number | null;
  status?: string | null;
  reason?: string | null;
  evidence_urls?: string[] | null;
  created_at?: string | null;
}

export interface DetectedAnomalySession {
  startTs: number;
  endTs: number;
  startIso: string;
  endIso: string;
  durationMs: number;
  durationMins: number;
  isOngoing: boolean;
  avgW: number;
  maxW: number;
  kwh: number;
  kwhStr: string;
  estimatedCost: string;
  endedAtCheckinBookingId?: string;
  anchoredFromBookingId?: string;
  reviewStatus?: 'normal' | 'fraud' | null;
  reviewReason?: string | null;
  matchedReview?: AnomalyReviewRecord | null;
  logs: { ts: number; wattage: number }[];
}

export const ANOMALY_MIN_DURATION_MINS = 15;           // ต้องเกิน 15 นาที (> 15 นาที -> ตั้งแต่ 16 นาทีขึ้นไป)
export const ANOMALY_MIN_DURATION_MS = 15 * 60 * 1000; // อ้างอิงหน่วย ms
export const ANOMALY_MAX_GAP_MS = 15 * 60 * 1000;      // ขาดช่วงเกิน 15 นาทีถือเป็นรอบใหม่
export const ANOMALY_PEAK_WATTAGE_THRESHOLD = 15;      // ต้องมีช่วงกินไฟจริง > 15W อย่างน้อย 1 จุดในรอบนั้น

export function findMatchingAnomalyReview(
  roomId: string,
  sessStartTs: number,
  sessEndTs: number,
  reviews: AnomalyReviewRecord[]
): AnomalyReviewRecord | null {
  const sessDur = Math.max(1, sessEndTs - sessStartTs);
  const found = reviews.find((rv) => {
    if (rv.room_id !== roomId || !rv.session_start_time) return false;
    const rvStart = new Date(rv.session_start_time).getTime();
    if (!Number.isFinite(rvStart)) return false;

    // 1. เวลาเริ่มตรงกันภายใน 1 นาที
    if (Math.abs(rvStart - sessStartTs) < 60_000) return true;

    // 2. กรณีมี session_end_time: ตรวจการทับซ้อน (รองรับรายการที่ตรวจรับรองไว้แล้วไม่ให้โผล่ซ้ำ)
    if (rv.session_end_time) {
      const rvEnd = new Date(rv.session_end_time).getTime();
      if (Number.isFinite(rvEnd) && rvEnd > rvStart) {
        const overlap = Math.min(sessEndTs, rvEnd) - Math.max(sessStartTs, rvStart);
        if (overlap > 0) {
          const minDur = Math.min(sessDur, rvEnd - rvStart);
          // ทับซ้อน >= 50% ของช่วงที่สั้นกว่า หรือเวลาเริ่มใกล้กันไม่เกิน 10 นาทีและทับซ้อนกัน
          if (overlap >= minDur * 0.5 || (Math.abs(rvStart - sessStartTs) <= 10 * 60_000 && overlap > 0)) {
            return true;
          }
        }
      }
    }
    return false;
  });
  return found || null;
}

export function isAnomalySessionReviewed(
  roomId: string,
  sessStartTs: number,
  sessEndTs: number,
  reviews: AnomalyReviewRecord[]
): boolean {
  return Boolean(findMatchingAnomalyReview(roomId, sessStartTs, sessEndTs, reviews));
}

export function detectRoomAnomalySessions(params: {
  roomId: string;
  logsInBizDay: AnomalyEnergyLog[];
  stayWindows: AnomalyStayWindow[];
  bizStartMs: number;
  dateOffset: number;
  nowMs: number;
  latestWattage: number;
  reviews: AnomalyReviewRecord[];
  unitCost?: number;
  /** true = คงรายการที่ตรวจแล้วไว้ในผลลัพธ์พร้อมแนบสถานะ reviewStatus (ใช้ในรายงานการเงินประจำวัน) | false = ซ่อนรายการที่ตรวจแล้ว (ใช้ในหน้ารอตรวจแบบการ์ด) */
  includeReviewed?: boolean;
}): {
  sessions: DetectedAnomalySession[];
  preCheckinSplitBookingIds: string[];
  postCheckoutSplitBookingIds: string[];
} {
  const {
    roomId,
    logsInBizDay,
    stayWindows,
    bizStartMs,
    dateOffset,
    nowMs,
    latestWattage,
    reviews,
    unitCost = 5,
    includeReviewed = false,
  } = params;

  if (!logsInBizDay || logsInBizDay.length === 0) {
    return { sessions: [], preCheckinSplitBookingIds: [], postCheckoutSplitBookingIds: [] };
  }

  type RawSession = {
    startTs: number;
    endTs: number;
    startIso: string;
    endIso: string;
    isOngoing: boolean;
    maxW: number;
    logs: { ts: number; wattage: number }[];
    endedAtCheckinBookingId?: string;
    anchoredFromBookingId?: string;
  };

  const rawSessions: RawSession[] = [];
  let cur: Omit<RawSession, 'isOngoing'> | null = null;
  let lastInsidePowerBooking: AnomalyStayWindow | null = null;
  let lastInsidePowerTs = 0;

  for (const l of logsInBizDay) {
    const w = Number(l.wattage) || 0;
    const coveringBooking = stayWindows.find((bw) => l.ts >= bw.inMs && l.ts <= bw.outMs);

    if (coveringBooking) {
      if (cur) {
        // หากไฟยังเปิดต่อเนื่อง (>0W) ข้ามมาจนถึงเวลาเช็คอินของห้องนี้โดยไม่ดับก่อน -> ตัดจบรอบที่เวลาเช็คอินพอดี
        if (w > 0 && coveringBooking.inMs - cur.endTs <= ANOMALY_MAX_GAP_MS && coveringBooking.inMs > cur.startTs) {
          rawSessions.push({
            ...cur,
            endTs: coveringBooking.inMs,
            endIso: coveringBooking.inIso,
            isOngoing: false,
            endedAtCheckinBookingId: coveringBooking.bookingId,
          });
        } else {
          rawSessions.push({ ...cur, isOngoing: false });
        }
        cur = null;
      }
      if (w > 0) {
        lastInsidePowerBooking = coveringBooking;
        lastInsidePowerTs = l.ts;
      } else {
        lastInsidePowerBooking = null;
      }
      continue;
    }

    // นอกช่วงเวลาเข้าพักจริง
    if (w <= 0) {
      // ปิดไฟฟ้าจริง (0W) -> จบรอบตามเวลาปิดไฟจริง
      if (cur) {
        rawSessions.push({ ...cur, isOngoing: false });
        cur = null;
      }
      lastInsidePowerBooking = null;
      continue;
    }

    // นอกช่วงเข้าพักจริง และกำลังไฟ > 0W (รวมช่วงแอร์ตัดคอมเพรสเซอร์ 7–12W เพื่อไม่ให้หั่นรอบขาดกลางคัน)
    if (!cur) {
      const isContinuousPostCheckout =
        lastInsidePowerBooking &&
        lastInsidePowerBooking.ended &&
        l.ts > lastInsidePowerBooking.outMs &&
        l.ts - lastInsidePowerBooking.outMs <= ANOMALY_MAX_GAP_MS &&
        lastInsidePowerBooking.outMs - lastInsidePowerTs <= ANOMALY_MAX_GAP_MS &&
        lastInsidePowerBooking.outMs >= bizStartMs;

      if (isContinuousPostCheckout && lastInsidePowerBooking) {
        cur = {
          startTs: lastInsidePowerBooking.outMs,
          endTs: l.ts,
          startIso: lastInsidePowerBooking.outIso,
          endIso: l.recorded_at,
          maxW: w,
          logs: [{ ts: l.ts, wattage: w }],
          anchoredFromBookingId: lastInsidePowerBooking.bookingId,
        };
      } else {
        cur = {
          startTs: l.ts,
          endTs: l.ts,
          startIso: l.recorded_at,
          endIso: l.recorded_at,
          maxW: w,
          logs: [{ ts: l.ts, wattage: w }],
        };
      }
      lastInsidePowerBooking = null;
    } else if (l.ts - cur.endTs > ANOMALY_MAX_GAP_MS) {
      rawSessions.push({ ...cur, isOngoing: false });
      cur = {
        startTs: l.ts,
        endTs: l.ts,
        startIso: l.recorded_at,
        endIso: l.recorded_at,
        maxW: w,
        logs: [{ ts: l.ts, wattage: w }],
      };
    } else {
      cur.endTs = l.ts;
      cur.endIso = l.recorded_at;
      if (w > cur.maxW) cur.maxW = w;
      cur.logs.push({ ts: l.ts, wattage: w });
    }
  }

  if (cur) {
    let isOngoing = false;
    let endTs = cur.endTs;
    let endIso = cur.endIso;
    if (dateOffset === 0) {
      const timeSinceLastMin = (nowMs - cur.endTs) / 60_000;
      if (timeSinceLastMin <= 12 && Number(latestWattage || 0) > 0) {
        endTs = nowMs;
        endIso = new Date(nowMs).toISOString();
        isOngoing = true;
      }
    }
    rawSessions.push({ ...cur, endTs, endIso, isOngoing });
  }

  const sessions: DetectedAnomalySession[] = [];
  const preCheckinSplitBookingIds: string[] = [];
  const postCheckoutSplitBookingIds: string[] = [];

  for (const s of rawSessions) {
    const durationMs = s.endTs - s.startTs;
    const durationMinsExact = durationMs / 60_000;
    const durationMins = Math.round(durationMinsExact);
    const matchedReview = findMatchingAnomalyReview(roomId, s.startTs, s.endTs, reviews);

    // ถ้าไม่ได้ขอให้รวมรายการที่ตรวจแล้ว (เช่น หน้ารอตรวจแบบการ์ด) ให้ซ่อนรายการที่ตรวจรับรองแล้ว
    if (!includeReviewed && matchedReview) continue;

    // เงื่อนไขเดียวกันทุกหน้า:
    // 1) ต้องเกิน 15 นาที (> 15 นาที คือ 16 นาทีขึ้นไป; ใช้ค่านาทีปัดเศษเพื่อป้องกันเสี้ยววินาทีของ cron เช่น 14.99 vs 15.01 น. ทำให้ผลแกว่ง)
    //    ยกเว้นกรณี includeReviewed=true และมีประวัติตรวจรับรองเดิมบันทึกไว้แล้ว (เช่น รอบ 15 นาทีเก่า) ให้คงแสดงเพื่อให้รายงานการเงินตรงกับประวัติ 100%
    // 2) ต้องมีการใช้ไฟจริง > 15W อย่างน้อย 1 จุดในรอบ (ป้องกันมิเตอร์สแตนด์บายร้าง 1–5W ทั้งคืน)
    if (durationMins <= ANOMALY_MIN_DURATION_MINS && !(includeReviewed && matchedReview)) continue;
    if (s.maxW <= ANOMALY_PEAK_WATTAGE_THRESHOLD) continue;

    if (s.endedAtCheckinBookingId) preCheckinSplitBookingIds.push(s.endedAtCheckinBookingId);
    if (s.anchoredFromBookingId) postCheckoutSplitBookingIds.push(s.anchoredFromBookingId);

    const avgW =
      s.logs.length > 0
        ? Math.round(s.logs.reduce((acc, item) => acc + item.wattage, 0) / s.logs.length)
        : 0;

    let kwh = 0;
    if (s.logs.length > 1) {
      for (let i = 1; i < s.logs.length; i++) {
        const prev = s.logs[i - 1];
        const curr = s.logs[i];
        const diffHours = (curr.ts - prev.ts) / 3_600_000;
        const avgWInterval = (prev.wattage + curr.wattage) / 2;
        kwh += (avgWInterval * diffHours) / 1000;
      }
    }
    if (s.isOngoing && s.logs.length > 0) {
      const lastLog = s.logs[s.logs.length - 1];
      const diffHours = Math.max(0, (nowMs - lastLog.ts) / 3_600_000);
      kwh += (lastLog.wattage * diffHours) / 1000;
    }
    if (kwh === 0 && durationMinsExact > 0) {
      kwh = (avgW * (durationMinsExact / 60)) / 1000;
    }
    const estimatedCostNum = kwh * unitCost;

    const reviewStatus: 'normal' | 'fraud' | null = matchedReview
      ? matchedReview.status === 'fraud'
        ? 'fraud'
        : 'normal'
      : null;

    sessions.push({
      startTs: s.startTs,
      endTs: s.endTs,
      startIso: s.startIso,
      endIso: s.endIso,
      durationMs,
      durationMins,
      isOngoing: s.isOngoing,
      avgW,
      maxW: s.maxW,
      kwh,
      kwhStr: kwh > 0.001 ? kwh.toFixed(3) : '0.001',
      estimatedCost: estimatedCostNum > 0.01 ? estimatedCostNum.toFixed(2) : '0.01',
      endedAtCheckinBookingId: s.endedAtCheckinBookingId,
      anchoredFromBookingId: s.anchoredFromBookingId,
      reviewStatus,
      reviewReason: matchedReview?.reason || null,
      matchedReview: matchedReview || null,
      logs: s.logs,
    });
  }

  return { sessions, preCheckinSplitBookingIds, postCheckoutSplitBookingIds };
}
