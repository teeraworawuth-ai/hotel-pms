"use client";

import React, { useState, useEffect } from 'react';
import { supabase } from '@/lib/supabase';
import {
  TUYA_MAX_DEVICES_PER_ACCOUNT,
  TuyaDeviceGroup,
  computeAccountLifecycle,
  formatThaiShortDate,
  getActiveAccountForGroup,
  normalizeTuyaGroups,
} from '@/lib/tuyaAccounts';

type TuyaSyncStatus = {
  ok: boolean;
  checked_at?: string;
  last_success_at?: string | null;
  error_code?: string | number | null;
  error_msg?: string | null;
  is_permission_error?: boolean;
  processed_devices?: number;
  failed_count?: number;
  active_key_indices?: number[];
  failed_key_errors?: { keyIndex: number; accessIdPrefix: string; code: string | number; msg: string }[];
  auto_switched_from_keys?: number[];
};

type MeteredRoom = {
  id: string;
  room_no: string;
  location: string | null;
  tuya_device_id: string | null;
  sort_order: number | null;
  last_active_at: string | null;
};

type OnlineMap = Record<string, { online: boolean; checked_at: string }>;

const formatThaiDateTime = (iso?: string | null) => {
  if (!iso) return 'ไม่พบประวัติ';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'ไม่พบประวัติ';
  return (
    d.toLocaleString('th-TH', {
      day: 'numeric',
      month: 'short',
      year: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }) + ' น.'
  );
};

export default function TuyaQuotaWidget({ refreshKey = 0 }: { refreshKey?: number }) {
  const [quota, setQuota] = useState<any>(null);
  const [syncStatus, setSyncStatus] = useState<TuyaSyncStatus | null>(null);
  const [groups, setGroups] = useState<TuyaDeviceGroup[]>([]);
  const [deviceKeyMap, setDeviceKeyMap] = useState<Record<string, string>>({});
  const [onlineMap, setOnlineMap] = useState<OnlineMap>({});
  const [locationsOrder, setLocationsOrder] = useState<string[]>([]);
  const [rooms, setRooms] = useState<MeteredRoom[]>([]);
  const [loading, setLoading] = useState(true);
  const [isEditingReset, setIsEditingReset] = useState(false);
  const [resetDay, setResetDay] = useState(18);

  const fetchQuota = async () => {
    setLoading(true);
    const [settingsRes, roomsRes] = await Promise.all([
      supabase
        .from('system_settings')
        .select('key, value')
        .in('key', [
          'tuya_api_quota',
          'tuya_sync_status',
          'tuya_api_keys',
          'tuya_device_key_map',
          'tuya_device_online_map',
          'locations_order',
        ]),
      supabase
        .from('rooms')
        .select('id, room_no, location, tuya_device_id, sort_order, last_active_at')
        .not('tuya_device_id', 'is', null)
        .neq('tuya_device_id', '')
        .order('sort_order', { ascending: true }),
    ]);

    const data = settingsRes.data || [];
    const quotaRow = data.find((r) => r.key === 'tuya_api_quota')?.value;
    const statusRow = data.find((r) => r.key === 'tuya_sync_status')?.value as TuyaSyncStatus | undefined;
    const keysRow = data.find((r) => r.key === 'tuya_api_keys')?.value;
    const mapRow = data.find((r) => r.key === 'tuya_device_key_map')?.value;
    const onlineRow = data.find((r) => r.key === 'tuya_device_online_map')?.value;
    const locOrderRow = data.find((r) => r.key === 'locations_order')?.value;

    if (quotaRow) {
      setQuota(quotaRow);
      const lastResetDate = new Date(quotaRow.last_reset_date || new Date().toISOString());
      setResetDay(lastResetDate.getDate());
    }
    if (statusRow) setSyncStatus(statusRow);
    setGroups(normalizeTuyaGroups(keysRow, quotaRow?.key_start_date));
    if (mapRow && typeof mapRow === 'object') setDeviceKeyMap(mapRow);
    if (onlineRow && typeof onlineRow === 'object') setOnlineMap(onlineRow);
    if (Array.isArray(locOrderRow)) setLocationsOrder(locOrderRow);
    if (roomsRes.data) setRooms(roomsRes.data as MeteredRoom[]);

    setLoading(false);
  };

  useEffect(() => {
    fetchQuota();
    const intv = setInterval(fetchQuota, 5 * 60 * 1000);
    return () => clearInterval(intv);
  }, [refreshKey]);

  const handleSaveResetDay = async () => {
    if (!quota) return;
    setIsEditingReset(false);
    const now = new Date();
    const newResetDate = new Date(now.getFullYear(), now.getMonth(), resetDay, 0, 0, 0);
    if (now.getDate() < resetDay) {
      newResetDate.setMonth(newResetDate.getMonth() - 1);
    }
    const newQuota = {
      ...quota,
      last_reset_date: newResetDate.toISOString(),
    };
    await supabase.from('system_settings').update({ value: newQuota }).eq('key', 'tuya_api_quota');
    setQuota(newQuota);
  };

  const isRoomOnline = (room: MeteredRoom): boolean | null => {
    const mapped = onlineMap[room.id];
    if (mapped && mapped.checked_at) {
      const age = Date.now() - new Date(mapped.checked_at).getTime();
      if (age < 25 * 60 * 1000) return Boolean(mapped.online);
    }
    if (!room.last_active_at) return null;
    return Date.now() - new Date(room.last_active_at).getTime() < 15 * 60 * 1000;
  };

  // ตรวจหา Device ID ซ้ำระหว่างห้องพัก
  const roomsByDevId: Record<string, MeteredRoom[]> = {};
  rooms.forEach((r) => {
    const devId = String(r.tuya_device_id || '').trim();
    if (!devId) return;
    if (!roomsByDevId[devId]) roomsByDevId[devId] = [];
    roomsByDevId[devId].push(r);
  });
  const duplicateDeviceGroups = Object.entries(roomsByDevId).filter(([, list]) => list.length > 1);

  // จับคู่ห้องพักเข้ากับแต่ละวงอุปกรณ์ (เช็คจากทุกบัญชีในวงนั้น)
  const roomsByGroupIdx: Record<number, MeteredRoom[]> = { 0: [], 1: [], 2: [] };
  const unmappedRooms: MeteredRoom[] = [];

  rooms.forEach((r) => {
    const devId = String(r.tuya_device_id || '').trim();
    const ownerAccessId = deviceKeyMap[devId];
    const matchedGroupIdx = ownerAccessId
      ? groups.findIndex((g) => g.accounts.some((a) => a.accessId && a.accessId === ownerAccessId))
      : -1;
    if (matchedGroupIdx >= 0) {
      roomsByGroupIdx[matchedGroupIdx].push(r);
    } else {
      unmappedRooms.push(r);
    }
  });

  const groupRoomsByLocation = (roomList: MeteredRoom[]) => {
    const byLoc: Record<string, MeteredRoom[]> = {};
    roomList.forEach((r) => {
      const loc = r.location || 'ไม่ระบุสถานที่';
      if (!byLoc[loc]) byLoc[loc] = [];
      byLoc[loc].push(r);
    });
    const sortedLocs = Object.keys(byLoc).sort((a, b) => {
      const idxA = locationsOrder.indexOf(a);
      const idxB = locationsOrder.indexOf(b);
      if (idxA !== -1 && idxB !== -1) return idxA - idxB;
      if (idxA !== -1) return -1;
      if (idxB !== -1) return 1;
      return a.localeCompare(b, 'th');
    });
    return sortedLocs.map((loc) => ({
      location: loc,
      rooms: byLoc[loc].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)),
    }));
  };

  // สแกนแจ้งเตือนทุกบัญชีในทุกวง (ทั้งตัวหลักและตัวสำรอง — ไม่พลาดวันกดขยาย 1->6 เดือน และวันครบ 7 เดือน)
  const lifecycleAlerts: {
    key: string;
    groupIndex: number;
    groupName: string;
    accountLabel: string;
    isActive: boolean;
    life: ReturnType<typeof computeAccountLifecycle>;
    locations: string[];
  }[] = [];

  groups.forEach((g, gIdx) => {
    const activeAcc = getActiveAccountForGroup(g);
    const grpRooms = roomsByGroupIdx[gIdx] || [];
    const locs = Array.from(new Set(grpRooms.map((r) => r.location || 'ไม่ระบุสถานที่')));

    g.accounts.forEach((acc) => {
      if (!acc.accessId) return;
      const life = computeAccountLifecycle(acc.startDate, acc.extended6Months);
      if (life.severity === 'warning' || life.severity === 'critical') {
        lifecycleAlerts.push({
          key: `${g.groupIndex}_${acc.id}`,
          groupIndex: g.groupIndex,
          groupName: g.groupName,
          accountLabel: acc.label || `${acc.accessId.slice(0, 8)}...`,
          isActive: activeAcc?.id === acc.id,
          life,
          locations: locs,
        });
      }
    });
  });

  if (loading && !quota && groups.length === 0) {
    return <div className="animate-pulse bg-slate-100 h-56 rounded-xl w-full mb-6"></div>;
  }

  const totalQuota = 53909;
  const used = Number(quota?.calls_used_this_month) || 0;
  const remaining = Math.max(0, totalQuota - used);
  const dailyExpectedCalls120 = 1728;
  const monthlyRemainingDaysExpected = Math.floor(remaining / dailyExpectedCalls120);
  const quotaPercent = Math.min(100, (used / totalQuota) * 100);
  let progressColor = 'bg-emerald-500';
  if (quotaPercent > 75) progressColor = 'bg-amber-400';
  if (quotaPercent > 90) progressColor = 'bg-rose-500';

  const activeGroupsCount = groups.filter((g) => Boolean(getActiveAccountForGroup(g)?.accessId)).length;
  const totalStandbyCount = groups.reduce((sum, g) => {
    const active = getActiveAccountForGroup(g);
    return sum + g.accounts.filter((a) => a.accessId && a.accessSecret && a.id !== active?.id).length;
  }, 0);
  const totalCapacity = Math.max(1, activeGroupsCount) * TUYA_MAX_DEVICES_PER_ACCOUNT;

  return (
    <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-5 mb-6 font-sans space-y-5">
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div>
          <h3 className="text-lg font-black text-slate-800 flex items-center gap-2">
            📊 ศูนย์ควบคุมวงอุปกรณ์ Tuya Cloud, รอบต่ออายุ 1+6 เดือน และบัญชีสำรอง
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            เชื่อมต่อแล้ว <b>{rooms.length} ห้อง</b> จากโควตา {totalCapacity} เครื่อง ({activeGroupsCount} วงที่เปิดใช้งาน) • มีบัญชีสำรองในวงพร้อมสลับ <b>{totalStandbyCount} บัญชี</b>
          </p>
        </div>
        <button
          onClick={fetchQuota}
          className="text-sm bg-slate-100 hover:bg-slate-200 text-slate-600 px-3 py-1.5 rounded-lg font-semibold flex items-center gap-1 transition-colors"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="2"
              d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
            ></path>
          </svg>
          รีเฟรช
        </button>
      </div>

      {/* Live Tuya API Connection Status Banner */}
      {syncStatus && !syncStatus.ok && (
        <div className="bg-rose-50 border-2 border-rose-300 rounded-xl p-4 text-sm text-rose-900">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
            <div className="font-black text-rose-800 flex items-center gap-2">
              <span>🚨 การเชื่อมต่อ Tuya Cloud API ขัดข้อง</span>
              {syncStatus.error_code && (
                <span className="bg-rose-600 text-white text-xs px-2 py-0.5 rounded font-mono">
                  Code {syncStatus.error_code}: {syncStatus.error_msg || 'API Error'}
                </span>
              )}
            </div>
            <span className="text-xs text-rose-600 font-semibold">
              ซิงค์สำเร็จล่าสุด: {formatThaiDateTime(syncStatus.last_success_at)}
            </span>
          </div>
          {syncStatus.failed_key_errors && syncStatus.failed_key_errors.length > 0 && (
            <div className="text-xs text-rose-800 mb-2 space-y-0.5">
              {syncStatus.failed_key_errors.map((e, i) => (
                <div key={`${e.keyIndex}_${i}`} className="font-mono">
                  • วงที่ {e.keyIndex} ({e.accessIdPrefix}): Code {e.code} — {e.msg}
                </div>
              ))}
            </div>
          )}
          <p className="text-xs text-rose-700 leading-relaxed">
            กรุณาตรวจสอบสิทธิ์ IoT Core Trial บน <code className="bg-rose-100 px-1 rounded">iot.tuya.com</code> หรือกดเลือกสลับไปใช้บัญชีสำรองในวงเดียวกันด้านล่าง แล้วกด <strong>&quot;ทดสอบและซิงค์คีย์ทันที&quot;</strong>
          </p>
        </div>
      )}

      {syncStatus && syncStatus.ok && (syncStatus.auto_switched_from_keys?.length || 0) > 0 && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl p-3.5 text-xs text-amber-900">
          <div className="font-bold text-amber-800 mb-1">⚡ ระบบสลับไปใช้บัญชีสำรองภายในวงเดียวกันอัตโนมัติ</div>
          <p className="text-amber-800 leading-relaxed">
            คีย์หลักของวงที่ {syncStatus.auto_switched_from_keys?.join(', ')} ใช้งานไม่ได้ ระบบจึงสลับไปดึงข้อมูลผ่านบัญชีสำรองแทนให้โดยอัตโนมัติ (ซิงค์สำเร็จ {syncStatus.processed_devices || 0} อุปกรณ์ เมื่อ {formatThaiDateTime(syncStatus.checked_at)})
          </p>
        </div>
      )}

      {syncStatus && syncStatus.ok && !(syncStatus.auto_switched_from_keys?.length) && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-2.5 text-xs text-emerald-800 flex flex-wrap items-center justify-between gap-2">
          <span className="font-bold flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
            เชื่อมต่อ Tuya Cloud ปกติ • ซิงค์สำเร็จ {syncStatus.processed_devices || 0} อุปกรณ์
            {syncStatus.active_key_indices && syncStatus.active_key_indices.length > 0 && (
              <span className="text-emerald-700 font-normal">
                (ใช้งานวงที่ {syncStatus.active_key_indices.join(', ')})
              </span>
            )}
          </span>
          <span className="text-emerald-600">อัปเดตล่าสุด: {formatThaiDateTime(syncStatus.checked_at)}</span>
        </div>
      )}

      {/* Urgent Lifecycle Alerts (ทั้งใกล้ครบ 1 เดือนเพื่อกดขยาย +6 เดือน และใกล้ครบ 7 เดือนเพื่อสลับบัญชีใหม่) */}
      {lifecycleAlerts.length > 0 && (
        <div className="bg-amber-50 border-2 border-amber-300 rounded-xl p-3.5 text-xs text-amber-950 space-y-1.5">
          <div className="font-black text-amber-900">⚠️ แจ้งเตือนกำหนดกดขยายเวลา (+6 เดือน) / สลับบัญชีใหม่:</div>
          {lifecycleAlerts.map((al) => (
            <div key={al.key} className="leading-relaxed">
              • <strong>{al.groupName}</strong> → บัญชี <strong>&quot;{al.accountLabel}&quot;</strong>{' '}
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-white border border-amber-200 font-bold">
                {al.isActive ? '🟢 กำลังใช้งาน' : '🛡️ บัญชีสำรอง'}
              </span>
              {al.locations.length > 0 && <span className="text-amber-800"> ({al.locations.join(', ')})</span>}:{' '}
              <span className={al.life.severity === 'critical' ? 'text-rose-700 font-black' : 'text-amber-900 font-bold'}>
                {al.life.needsExtend6Months
                  ? `ใกล้ครบเดือนที่ 1 (เหลือ ${al.life.daysLeft} วัน • ครบ ${formatThaiShortDate(al.life.expiryDate)}) — เตรียมกดขยายเวลา +6 เดือน (Extend Trial) บน iot.tuya.com แล้วมากดปุ่ม "กดขยาย +6 ด. แล้ว"`
                  : `ใกล้ครบ 7 เดือน (เหลือ ${al.life.daysLeft} วัน • ครบ ${formatThaiShortDate(al.life.expiryDate)}) — เตรียมสร้างบัญชีใหม่ในวงเดียวกันและกดเลือกสลับใช้งาน`}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Duplicate Device ID Warning */}
      {duplicateDeviceGroups.length > 0 && (
        <div className="bg-orange-50 border border-orange-300 rounded-xl p-3 text-xs text-orange-900">
          <strong>⚠️ พบห้องพักที่ใช้ Tuya Device ID ซ้ำกัน:</strong>{' '}
          {duplicateDeviceGroups.map(([devId, list], i) => (
            <span key={devId}>
              {i > 0 ? ' • ' : ''}
              {list.map((r) => `${r.location || ''} ห้อง ${r.room_no}`).join(' กับ ')}{' '}
              <code className="bg-orange-100 px-1 rounded text-[11px]">({devId.slice(0, 10)}...)</code>
            </span>
          ))}{' '}
          — แนะนำตรวจแก้ในหน้า <strong>ตั้งค่าห้องพัก</strong>
        </div>
      )}

      {/* 3 Group Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {groups.map((grp, gIdx) => {
          const activeAcc = getActiveAccountForGroup(grp);
          const hasActiveKey = Boolean(activeAcc && activeAcc.accessId && activeAcc.accessSecret);
          const standbyAccounts = grp.accounts.filter(
            (a) => a.id !== activeAcc?.id && a.accessId && a.accessSecret
          );
          const grpRooms = roomsByGroupIdx[gIdx] || [];
          const uniqueDeviceCount = new Set(grpRooms.map((r) => r.tuya_device_id)).size;
          const remainingCap = Math.max(0, TUYA_MAX_DEVICES_PER_ACCOUNT - uniqueDeviceCount);
          const capPercent = Math.min(100, (uniqueDeviceCount / TUYA_MAX_DEVICES_PER_ACCOUNT) * 100);
          const groupedLocs = groupRoomsByLocation(grpRooms);
          const onlineCount = grpRooms.filter((r) => isRoomOnline(r) === true).length;
          const offlineCount = grpRooms.filter((r) => isRoomOnline(r) === false).length;

          const activeLife = activeAcc
            ? computeAccountLifecycle(activeAcc.startDate, activeAcc.extended6Months)
            : null;
          const keyError = syncStatus?.failed_key_errors?.find((e) => e.keyIndex === grp.groupIndex);

          let cardBorder = 'border-slate-200 bg-slate-50/70';
          if (keyError) cardBorder = 'border-rose-300 bg-rose-50/40';
          else if (!hasActiveKey) cardBorder = 'border-dashed border-slate-300 bg-slate-50/40';
          else if (activeLife?.severity === 'critical') cardBorder = 'border-rose-300 bg-rose-50/30';
          else if (activeLife?.severity === 'warning') cardBorder = 'border-amber-300 bg-amber-50/30';

          return (
            <div key={grp.groupIndex} className={`rounded-2xl border p-4 flex flex-col justify-between gap-3 ${cardBorder}`}>
              <div className="space-y-3">
                {/* Group Header */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-black text-slate-800 text-sm">{grp.groupName}</span>
                      {!hasActiveKey ? (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-200 text-slate-600">
                          🛡️ ยังว่าง (รองรับ 50 เครื่อง)
                        </span>
                      ) : keyError ? (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-600 text-white">
                          ❌ ขัดข้อง (Code {keyError.code})
                        </span>
                      ) : (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-600 text-white">
                          🟢 กำลังใช้งาน ({grp.accounts.filter((a) => a.accessId).length} บัญชีในวง)
                        </span>
                      )}
                    </div>
                    {hasActiveKey && activeAcc && (
                      <div className="text-xs font-semibold text-slate-700 truncate mt-1">
                        ใช้หลัก: {activeAcc.label || `ID ${activeAcc.accessId.slice(0, 8)}...`}
                        <span className="text-[10px] font-mono text-slate-400 ml-1.5">({activeAcc.accessId.slice(0, 8)}...)</span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Active Account Lifecycle + Standby Accounts in Same Group */}
                {hasActiveKey && activeLife ? (
                  <div className="bg-white rounded-xl border border-slate-200/80 p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-bold text-slate-600">📅 อายุบัญชีหลักปัจจุบัน</span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${
                          activeLife.severity === 'critical'
                            ? 'bg-rose-100 text-rose-700'
                            : activeLife.severity === 'warning'
                            ? 'bg-amber-100 text-amber-800'
                            : activeLife.severity === 'ok'
                            ? 'bg-indigo-100 text-indigo-700'
                            : 'bg-slate-100 text-slate-500'
                        }`}
                      >
                        {activeLife.phaseLabel}
                      </span>
                    </div>

                    {activeLife.hasStartDate ? (
                      <>
                        <div className="flex justify-between items-baseline text-xs">
                          <span className="text-slate-500">เริ่ม: {formatThaiShortDate(activeLife.startDateStr)}</span>
                          <span
                            className={`font-black ${
                              activeLife.severity === 'critical'
                                ? 'text-rose-600'
                                : activeLife.severity === 'warning'
                                ? 'text-amber-600'
                                : 'text-indigo-700'
                            }`}
                          >
                            เหลืออีก {activeLife.daysLeft} วัน
                          </span>
                        </div>
                        <div className="w-full bg-slate-200 rounded-full h-2 overflow-hidden">
                          <div
                            className={`h-2 rounded-full transition-all ${
                              activeLife.severity === 'critical'
                                ? 'bg-rose-500'
                                : activeLife.severity === 'warning'
                                ? 'bg-amber-500'
                                : 'bg-indigo-500'
                            }`}
                            style={{ width: `${activeLife.progressPercent}%` }}
                          />
                        </div>
                        <div className="flex justify-between text-[10px] text-slate-400">
                          <span>ใช้มาแล้ว {activeLife.daysUsed} วัน</span>
                          <span>ครบกำหนด: {formatThaiShortDate(activeLife.expiryDate)}</span>
                        </div>
                      </>
                    ) : (
                      <div className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                        ⏳ กรุณากรอก <strong>วันเริ่มสร้างคีย์</strong> ด้านล่าง เพื่อให้ระบบเตือนกดขยายเวลา +6 เดือนได้แม่นยำ
                      </div>
                    )}

                    {/* Standby Pool in Same Group */}
                    <div className="pt-2 border-t border-slate-100 space-y-1">
                      <div className="text-[11px] font-bold text-indigo-800 flex items-center justify-between">
                        <span>🛡️ บัญชีสำรองในวงเดียวกัน</span>
                        <span className="text-[10px] font-semibold text-indigo-600">
                          {standbyAccounts.length > 0 ? `${standbyAccounts.length} บัญชีพร้อมสลับ` : 'ยังไม่ได้เพิ่ม'}
                        </span>
                      </div>
                      {standbyAccounts.length > 0 ? (
                        <div className="space-y-1">
                          {standbyAccounts.map((st) => {
                            const stLife = computeAccountLifecycle(st.startDate, st.extended6Months);
                            return (
                              <div
                                key={st.id}
                                className="bg-indigo-50/70 border border-indigo-100 rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                              >
                                <div className="min-w-0">
                                  <div className="font-bold text-indigo-900 truncate">
                                    {st.label || `ID ${st.accessId.slice(0, 8)}...`}
                                  </div>
                                  <div className="text-[10px] text-indigo-600 font-mono truncate">
                                    {st.accessId.slice(0, 10)}...
                                  </div>
                                </div>
                                <div className="text-right shrink-0">
                                  {stLife.hasStartDate ? (
                                    <>
                                      <div
                                        className={`font-black text-[11px] ${
                                          stLife.severity === 'critical'
                                            ? 'text-rose-600'
                                            : stLife.severity === 'warning'
                                            ? 'text-amber-700'
                                            : 'text-indigo-700'
                                        }`}
                                      >
                                        เหลือ {stLife.daysLeft} วัน
                                      </div>
                                      <div className="text-[9px] text-slate-500">
                                        {stLife.isExtended ? 'ขยาย +6 ด. แล้ว' : 'เดือนที่ 1'}
                                      </div>
                                    </>
                                  ) : (
                                    <span className="text-[10px] text-slate-400">ยังไม่ระบุวันเริ่ม</span>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <p className="text-[10px] text-slate-400">
                          เมื่อใกล้ครบ 7 เดือน กด &quot;➕ เพิ่มบัญชีใหม่ในวงนี้&quot; ด้านล่างเพื่อเตรียมสลับ
                        </p>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="bg-white rounded-xl border border-dashed border-slate-200 p-3 text-xs text-slate-500 leading-relaxed">
                    วงนี้ยังไม่ได้เพิ่มบัญชี Tuya — กด <strong>&quot;➕ เพิ่มบัญชีใหม่ในวงนี้&quot;</strong> ด้านล่างเพื่อรองรับอุปกรณ์เพิ่มได้อีก 50 เครื่อง
                  </div>
                )}

                {/* Device Capacity & Mapped Rooms by Location */}
                {hasActiveKey && (
                  <div className="bg-white rounded-xl border border-slate-200/80 p-3 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-slate-700">🔌 สถานที่และห้องที่ใช้งานอยู่</span>
                      <span className="font-black text-slate-800">
                        {grpRooms.length} ห้อง{' '}
                        <span className="text-[10px] font-semibold text-slate-400">
                          ({uniqueDeviceCount}/{TUYA_MAX_DEVICES_PER_ACCOUNT})
                        </span>
                      </span>
                    </div>

                    <div className="w-full bg-slate-200 rounded-full h-1.5 overflow-hidden">
                      <div
                        className={`h-1.5 rounded-full ${
                          capPercent >= 90 ? 'bg-rose-500' : capPercent >= 75 ? 'bg-amber-500' : 'bg-emerald-500'
                        }`}
                        style={{ width: `${capPercent}%` }}
                      />
                    </div>

                    <div className="flex items-center justify-between text-[10px] text-slate-500">
                      <span>รับอุปกรณ์เพิ่มได้อีก <strong className="text-emerald-700">{remainingCap} เครื่อง</strong></span>
                      {grpRooms.length > 0 && (
                        <span>
                          <span className="text-emerald-600 font-bold">🟢 {onlineCount}</span>
                          {offlineCount > 0 && (
                            <span className="text-rose-600 font-bold ml-1.5">🔴 {offlineCount}</span>
                          )}
                        </span>
                      )}
                    </div>

                    {groupedLocs.length > 0 ? (
                      <div className="pt-2 border-t border-slate-100 space-y-2 max-h-44 overflow-y-auto pr-1">
                        {groupedLocs.map((locGrp) => (
                          <div key={locGrp.location} className="space-y-1">
                            <div className="text-[11px] font-bold text-slate-700 flex items-center justify-between">
                              <span>📍 {locGrp.location}</span>
                              <span className="text-[10px] text-slate-400 font-semibold">{locGrp.rooms.length} ห้อง</span>
                            </div>
                            <div className="flex flex-wrap gap-1">
                              {locGrp.rooms.map((rm) => {
                                const on = isRoomOnline(rm);
                                const isDup =
                                  rm.tuya_device_id && (roomsByDevId[rm.tuya_device_id]?.length || 0) > 1;
                                return (
                                  <span
                                    key={rm.id}
                                    title={`${locGrp.location} ห้อง ${rm.room_no} (${rm.tuya_device_id}) • ${
                                      on === true ? 'ออนไลน์' : on === false ? 'ออฟไลน์' : 'รอซิงค์'
                                    }${isDup ? ' • Device ID ซ้ำ!' : ''}`}
                                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                                      on === false
                                        ? 'bg-rose-50 text-rose-700 border-rose-200'
                                        : isDup
                                        ? 'bg-orange-50 text-orange-800 border-orange-300'
                                        : 'bg-slate-50 text-slate-700 border-slate-200'
                                    }`}
                                  >
                                    <span
                                      className={`w-1.5 h-1.5 rounded-full ${
                                        on === true
                                          ? 'bg-emerald-500'
                                          : on === false
                                          ? 'bg-rose-500'
                                          : 'bg-slate-300'
                                      }`}
                                    />
                                    {rm.room_no}
                                  </span>
                                );
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="pt-1.5 border-t border-slate-100 text-[11px] text-slate-400">
                        ยังไม่มีห้องพักผูกกับวงนี้ (กด &quot;🔄 ทดสอบและซิงค์คีย์ทันที&quot; เพื่อจับคู่อัตโนมัติ)
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Unmapped rooms notice if any */}
      {unmappedRooms.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900">
          <strong>ℹ️ ห้องที่มี Tuya Device ID แต่ยังรอการจับคู่วง ({unmappedRooms.length} ห้อง):</strong>{' '}
          {unmappedRooms.map((r) => `${r.location || ''} ห้อง ${r.room_no}`).join(', ')} — กดปุ่ม{' '}
          <strong>&quot;🔄 ทดสอบและซิงค์คีย์ทันที&quot;</strong> ด้านล่างเพื่อให้ระบบจับคู่ให้อัตโนมัติ
        </div>
      )}

      {/* Compact Monthly Quota Bar */}
      {quota && (
        <div className="bg-slate-50 p-4 rounded-xl border border-slate-100">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div className="flex items-center gap-2">
              <span className="text-base">⚡</span>
              <h4 className="font-bold text-slate-700 text-sm">โควตาการเรียก API รายเดือน (รวมทุกวง)</h4>
            </div>

            {isEditingReset ? (
              <div className="flex items-center gap-1">
                <span className="text-[11px] text-slate-500">รีเซ็ตทุกวันที่:</span>
                <input
                  type="number"
                  min="1"
                  max="31"
                  value={resetDay}
                  onChange={(e) => setResetDay(Number(e.target.value))}
                  className="w-12 h-6 text-xs text-center border rounded"
                />
                <button
                  onClick={handleSaveResetDay}
                  className="text-[11px] bg-blue-500 text-white px-2 py-0.5 rounded font-bold"
                >
                  Save
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="text-[11px] text-slate-400 hover:text-slate-600 underline decoration-dotted"
                onClick={() => setIsEditingReset(true)}
              >
                (รอบบิลตัดทุกวันที่ {resetDay})
              </button>
            )}
          </div>

          <div className="flex justify-between text-xs mb-1 font-medium">
            <span className="text-slate-500">ใช้ไปแล้ว: {used.toLocaleString()} ครั้ง</span>
            <span className="text-emerald-600 font-bold">
              เหลือ: {remaining.toLocaleString()} ครั้ง (กรณี 120 เครื่อง ดึงทุก 5 นาที ใช้ได้อีก ~{monthlyRemainingDaysExpected} วัน)
            </span>
          </div>
          <div className="w-full bg-slate-200 rounded-full h-2 overflow-hidden">
            <div
              className={`${progressColor} h-2 rounded-full transition-all duration-1000`}
              style={{ width: `${quotaPercent}%` }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
