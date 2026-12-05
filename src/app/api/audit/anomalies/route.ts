import { NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { getStayWindow, STAY_STATUSES, businessWindow } from '@/lib/stayWindow';
import {
  AnomalyEnergyLog,
  AnomalyReviewRecord,
  AnomalyStayWindow,
  detectRoomAnomalySessions,
} from '@/lib/anomalySessions';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const dateOffsetStr = searchParams.get('dateOffset');

  if (dateOffsetStr === null) {
    return NextResponse.json({ error: 'Missing dateOffset' }, { status: 400 });
  }

  const dateOffset = parseInt(dateOffsetStr, 10);
  const { start: startOfDay, end: endOfDay } = businessWindow(dateOffset);
  const now = new Date();
  const DAY = 86400000;

  // ดึงข้อมูลพื้นฐานพร้อมกันทั้งหมด
  const [settingsRes, roomsRes, bookingsRes, reviewsRes] = await Promise.all([
    supabase
      .from('system_settings')
      .select('key, value')
      .in('key', ['locations_order', 'energy_unit_cost']),
    supabase
      .from('rooms')
      .select('id, room_no, location, sort_order, status, check_in_time, check_out_time, tuya_device_id, latest_wattage, last_active_at'),
    supabase
      .from('bookings')
      .select('*')
      .in('status', STAY_STATUSES)
      .lte('check_in_time', new Date(endOfDay.getTime() + DAY).toISOString())
      .or(`status.eq.checked_in,check_out_time.gte.${new Date(startOfDay.getTime() - DAY).toISOString()}`),
    supabase
      .from('anomaly_reviews')
      .select('room_id, session_start_time, session_end_time')
      .gte('session_start_time', startOfDay.toISOString())
      .lte('session_start_time', endOfDay.toISOString()),
  ]);

  const settingsList = settingsRes.data || [];
  const locationsOrder: string[] = (settingsList.find((s) => s.key === 'locations_order')?.value as string[]) || [];
  const unitCost = Number(settingsList.find((s) => s.key === 'energy_unit_cost')?.value) || 5;
  const roomsData = roomsRes.data || [];
  const bookingsData = bookingsRes.data || [];
  const reviewsData = (reviewsRes.data || []) as AnomalyReviewRecord[];

  if (roomsRes.error) {
    return NextResponse.json({ error: 'Failed to fetch rooms' }, { status: 500 });
  }

  const meteredRooms = roomsData.filter((r) => r.tuya_device_id && String(r.tuya_device_id).trim() !== '');
  const startIso = startOfDay.toISOString();
  const endIso = endOfDay.toISOString();

  const logsByRoomId: Record<string, AnomalyEnergyLog[]> = {};
  await Promise.all(
    meteredRooms.map(async (room) => {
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

  const anomalies = meteredRooms
    .map((room) => {
      const roomLogs = logsByRoomId[room.id] || [];
      if (roomLogs.length === 0) return null;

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

      const { sessions } = detectRoomAnomalySessions({
        roomId: room.id,
        logsInBizDay: roomLogs,
        stayWindows: stayWindowsForDetector,
        bizStartMs: startOfDay.getTime(),
        dateOffset,
        nowMs: now.getTime(),
        latestWattage: Number(room.latest_wattage || 0),
        reviews: reviewsData,
        unitCost,
      });

      if (sessions.length === 0) return null;

      return {
        roomId: room.id,
        roomNo: room.room_no,
        location: room.location || 'ไม่มีสถานที่',
        sortOrder: room.sort_order || 0,
        sessions: sessions.map((s, idx) => ({
          id: idx + 1,
          startTime: s.startIso,
          endTime: s.endIso,
          durationMins: s.durationMins,
          avgW: s.avgW,
          kwhStr: s.kwhStr,
          estimatedCost: s.estimatedCost,
          isOngoing: s.isOngoing,
        })),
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
