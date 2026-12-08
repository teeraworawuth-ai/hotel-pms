import { NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { getStayWindow, STAY_STATUSES, businessWindow } from '@/lib/stayWindow';
import {
  AnomalyEnergyLog,
  AnomalyReviewRecord,
  AnomalyStayWindow,
  detectRoomAnomalySessions,
} from '@/lib/anomalySessions';

export const ANOMALY_REVIEW_META_KEY = 'anomaly_review_meta';

type ReviewMetaEntry = {
  reviewedBy?: string;
  editedBy?: string;
  editedAt?: string;
  overrideStatus?: 'normal' | 'fraud';
  overrideReason?: string;
  overrideEvidenceUrls?: string[];
  editHistory?: {
    by: string;
    at: string;
    oldStatus: string;
    newStatus: string;
    oldReason: string;
    newReason: string;
  }[];
};

function enrichReview(rv: AnomalyReviewRecord, metaMap: Record<string, ReviewMetaEntry>) {
  const m = rv.id ? metaMap[rv.id] : undefined;
  const effectiveStatus: 'normal' | 'fraud' =
    m?.overrideStatus || (rv.status === 'fraud' ? 'fraud' : 'normal');
  const effectiveReason =
    m?.overrideReason !== undefined ? m.overrideReason : rv.reason || '';
  const effectiveEvidence =
    m?.overrideEvidenceUrls !== undefined
      ? m.overrideEvidenceUrls
      : Array.isArray(rv.evidence_urls)
      ? rv.evidence_urls
      : [];
  const updatedAt = m?.editedAt || rv.created_at || rv.session_start_time;

  return {
    id: rv.id || '',
    status: effectiveStatus,
    reason: effectiveReason,
    evidence_urls: effectiveEvidence,
    created_at: rv.created_at || rv.session_start_time,
    updated_at: updatedAt,
    reviewedBy: m?.reviewedBy || null,
    editedBy: m?.editedBy || null,
    editedAt: m?.editedAt || null,
    editHistory: Array.isArray(m?.editHistory) ? m!.editHistory : [],
  };
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const dateOffsetStr = searchParams.get('dateOffset');
  const includeReviewedParam = searchParams.get('includeReviewed');
  const includeReviewed = includeReviewedParam === '1' || includeReviewedParam === 'true';
  const filterRoomId = searchParams.get('roomId')?.trim() || null;

  if (dateOffsetStr === null) {
    return NextResponse.json({ error: 'Missing dateOffset' }, { status: 400 });
  }

  const dateOffset = parseInt(dateOffsetStr, 10);
  const { start: startOfDay, end: endOfDay } = businessWindow(dateOffset);
  const now = new Date();
  const DAY = 86400000;

  let roomsQuery = supabase
    .from('rooms')
    .select('id, room_no, location, sort_order, status, check_in_time, check_out_time, tuya_device_id, latest_wattage, last_active_at');
  if (filterRoomId) {
    roomsQuery = roomsQuery.eq('id', filterRoomId);
  }

  let bookingsQuery = supabase
    .from('bookings')
    .select('*')
    .in('status', STAY_STATUSES)
    .lte('check_in_time', new Date(endOfDay.getTime() + DAY).toISOString())
    .or(`status.eq.checked_in,check_out_time.gte.${new Date(startOfDay.getTime() - DAY).toISOString()}`);
  if (filterRoomId) {
    bookingsQuery = bookingsQuery.eq('room_id', filterRoomId);
  }

  let reviewsQuery = supabase
    .from('anomaly_reviews')
    .select('id, room_id, session_start_time, session_end_time, duration_mins, avg_watt, status, reason, evidence_urls, created_at')
    .gte('session_start_time', startOfDay.toISOString())
    .lte('session_start_time', endOfDay.toISOString())
    .order('created_at', { ascending: false });
  if (filterRoomId) {
    reviewsQuery = reviewsQuery.eq('room_id', filterRoomId);
  }

  const [settingsRes, roomsRes, bookingsRes, reviewsRes] = await Promise.all([
    supabase
      .from('system_settings')
      .select('key, value')
      .in('key', ['locations_order', 'energy_unit_cost', ANOMALY_REVIEW_META_KEY]),
    roomsQuery,
    bookingsQuery,
    reviewsQuery,
  ]);

  const settingsList = settingsRes.data || [];
  const locationsOrder: string[] = (settingsList.find((s) => s.key === 'locations_order')?.value as string[]) || [];
  const unitCost = Number(settingsList.find((s) => s.key === 'energy_unit_cost')?.value) || 5;
  const reviewMetaMap: Record<string, ReviewMetaEntry> =
    (settingsList.find((s) => s.key === ANOMALY_REVIEW_META_KEY)?.value as Record<string, ReviewMetaEntry>) || {};

  const roomsData = roomsRes.data || [];
  const bookingsData = bookingsRes.data || [];
  const reviewsData = (reviewsRes.data || []) as AnomalyReviewRecord[];

  if (roomsRes.error) {
    return NextResponse.json({ error: 'Failed to fetch rooms' }, { status: 500 });
  }

  // รวมห้องที่มีมิเตอร์ (และกรณี includeReviewed ให้รวมห้องที่มี review เก่าในวันนั้นด้วย)
  const roomIdsWithReviews = new Set(reviewsData.map((r) => r.room_id));
  const targetRooms = roomsData.filter(
    (r) =>
      (r.tuya_device_id && String(r.tuya_device_id).trim() !== '') ||
      (includeReviewed && roomIdsWithReviews.has(r.id)) ||
      (filterRoomId && r.id === filterRoomId)
  );

  const startIso = startOfDay.toISOString();
  const endIso = endOfDay.toISOString();

  const logsByRoomId: Record<string, AnomalyEnergyLog[]> = {};
  await Promise.all(
    targetRooms.map(async (room) => {
      const { data } = await supabase
        .from('energy_logs')
        .select('wattage, recorded_at')
        .eq('room_id', room.id)
        .gte('recorded_at', startIso)
        .lte('recorded_at', endIso)
        .limit(1000);
      if (data && data.length > 0) {
        logsByRoomId[room.id] = data
          .map((l: any) => ({
            wattage: Number(l.wattage) || 0,
            recorded_at: l.recorded_at,
            ts: new Date(l.recorded_at).getTime(),
          }))
          .filter((l) => Number.isFinite(l.ts))
          .sort((a, b) => a.ts - b.ts);
      } else {
        logsByRoomId[room.id] = [];
      }
    })
  );

  const anomalies = targetRooms
    .map((room) => {
      const roomLogs = logsByRoomId[room.id] || [];
      const roomReviews = reviewsData.filter((rv) => rv.room_id === room.id);
      if (roomLogs.length === 0 && !(includeReviewed && roomReviews.length > 0)) return null;

      // ใช้สูตรการจองและการตรวจจับรอบความผิดปกติชุดเดียวกับ DailyReport.tsx 100%
      const roomBookingsRaw = bookingsData
        .filter((b) => b.room_id === room.id)
        .map((b) => {
          const w = getStayWindow(b, now, room);
          return {
            bookingId: b.id,
            inMs: w.checkIn.getTime(),
            inIso: w.checkIn.toISOString(),
            outMs: w.checkOut.getTime(),
            outIso: w.checkOut.toISOString(),
            ended: w.ended,
            guestName: b.guest_name || 'ผู้เข้าพัก',
          };
        })
        .filter(
          (w) =>
            w.outMs >= startOfDay.getTime() - 15 * 60 * 1000 &&
            w.inMs <= endOfDay.getTime() + 15 * 60 * 1000
        )
        .sort((a, b) => a.inMs - b.inMs);

      const stayWindowsForDetector: AnomalyStayWindow[] = roomBookingsRaw.map((w) => ({
        bookingId: w.bookingId,
        inMs: w.inMs,
        inIso: w.inIso,
        outMs: w.outMs,
        outIso: w.outIso,
        ended: w.ended,
      }));

      const { sessions } =
        roomLogs.length > 0
          ? detectRoomAnomalySessions({
              roomId: room.id,
              logsInBizDay: roomLogs,
              stayWindows: stayWindowsForDetector,
              bizStartMs: startOfDay.getTime(),
              dateOffset,
              nowMs: now.getTime(),
              latestWattage: Number(room.latest_wattage || 0),
              reviews: roomReviews,
              unitCost,
              includeReviewed,
            })
          : { sessions: [] };

      const matchedReviewIds = new Set<string>();
      const outSessions: any[] = sessions.map((s) => {
        if (s.matchedReview?.id) matchedReviewIds.add(s.matchedReview.id);
        const revObj = s.matchedReview ? enrichReview(s.matchedReview, reviewMetaMap) : null;
        return {
          startTime: s.startIso,
          endTime: s.endIso,
          startTs: s.startTs,
          endTs: s.endTs,
          durationMins: s.durationMins,
          avgW: s.avgW,
          kwhStr: s.kwhStr,
          estimatedCost: s.estimatedCost,
          isOngoing: s.isOngoing,
          isLegacyReview: false,
          review: revObj,
        };
      });

      // รวมประวัติเก่า (anomaly_reviews) ที่ไม่แมตช์กับ session ปัจจุบัน (เช่น กรณีแก้เวลาเช็คอินทีหลัง) เพื่อไม่ให้หลักฐานเก่าหาย
      if (includeReviewed) {
        const orphanReviews = roomReviews.filter((rv) => rv.id && !matchedReviewIds.has(rv.id));
        for (const rv of orphanReviews) {
          const stMs = new Date(rv.session_start_time).getTime();
          const enMs = rv.session_end_time
            ? new Date(rv.session_end_time).getTime()
            : stMs + (Number(rv.duration_mins) || 0) * 60000;
          const durMins = Number(rv.duration_mins) || Math.max(0, Math.round((enMs - stMs) / 60000));
          const avgW = Number(rv.avg_watt) || 0;
          const kwh = (avgW * (durMins / 60)) / 1000;
          outSessions.push({
            startTime: rv.session_start_time,
            endTime: rv.session_end_time || new Date(enMs).toISOString(),
            startTs: stMs,
            endTs: enMs,
            durationMins: durMins,
            avgW,
            kwhStr: kwh > 0.001 ? kwh.toFixed(3) : '0.000',
            estimatedCost: (kwh * unitCost).toFixed(2),
            isOngoing: false,
            isLegacyReview: true,
            review: enrichReview(rv, reviewMetaMap),
          });
        }
      }

      if (outSessions.length === 0) return null;

      // เรียงรอบตามเวลาเริ่มจากเช้าไปดึก แล้วกำหนดหมายเลขรอบ 1..N
      outSessions.sort((a, b) => a.startTs - b.startTs);
      const numberedSessions = outSessions.map((s, idx) => ({ ...s, id: idx + 1 }));

      let reviewedCount = 0;
      let fraudCount = 0;
      let normalCount = 0;
      let lastReviewedMs = 0;
      let lastReviewedAt: string | null = null;

      for (const s of numberedSessions) {
        if (s.review) {
          reviewedCount += 1;
          if (s.review.status === 'fraud') fraudCount += 1;
          else normalCount += 1;
          const t = new Date(s.review.updated_at || s.review.created_at || 0).getTime();
          if (Number.isFinite(t) && t > lastReviewedMs) {
            lastReviewedMs = t;
            lastReviewedAt = s.review.updated_at || s.review.created_at;
          }
        }
      }
      const totalCount = numberedSessions.length;
      const pendingCount = totalCount - reviewedCount;

      return {
        roomId: room.id,
        roomNo: room.room_no,
        location: room.location || 'ไม่มีสถานที่',
        sortOrder: room.sort_order || 0,
        totalCount,
        reviewedCount,
        pendingCount,
        fraudCount,
        normalCount,
        lastReviewedAt,
        sessions: numberedSessions,
        stayWindows: roomBookingsRaw
          .filter((b) => b.outMs >= startOfDay.getTime() && b.inMs <= endOfDay.getTime())
          .map((b) => ({
            in: b.inIso,
            out: b.outIso,
            guestName: b.guestName,
          })),
      };
    })
    .filter(Boolean);

  anomalies.sort((a: any, b: any) => {
    let indexA = locationsOrder.indexOf(a.location);
    let indexB = locationsOrder.indexOf(b.location);
    if (indexA === -1) indexA = 999;
    if (indexB === -1) indexB = 999;
    if (indexA !== indexB) return indexA - indexB;
    return a.sortOrder - b.sortOrder;
  });

  return NextResponse.json(
    { anomalies, locationsOrder },
    {
      headers: {
        'Cache-Control': 'no-store, max-age=0',
      },
    }
  );
}
