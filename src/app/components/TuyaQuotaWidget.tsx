"use client";

import React, { useState, useEffect } from 'react';
import { supabase } from '@/lib/supabase';
import {
  TUYA_MAX_DEVICES_PER_ACCOUNT,
  TUYA_MONTHLY_QUOTA_PER_ACCOUNT,
  TUYA_ONLINE_CHECK_INTERVAL_MINUTES,
  TuyaDeviceGroup,
  TuyaQuotaByAccountMap,
  computeAccountLifecycle,
  formatThaiShortDate,
  getActiveAccountsForGroup,
  getStandbyAccountsForGroup,
  normalizeTuyaGroups,
} from '@/lib/tuyaAccounts';

type TuyaSyncStatus = {
  ok: boolean;
  checked_at?: string;
  last_success_at?: string | null;
  last_online_check_at?: string | null;
  online_check_interval_mins?: number;
  error_code?: string | number | null;
  error_msg?: string | null;
  is_permission_error?: boolean;
  processed_devices?: number;
  failed_count?: number;
  active_key_indices?: number[];
  active_access_ids?: string[];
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
  const [quotaByAccount, setQuotaByAccount] = useState<TuyaQuotaByAccountMap>({});
  const [syncStatus, setSyncStatus] = useState<TuyaSyncStatus | null>(null);
  const [groups, setGroups] = useState<TuyaDeviceGroup[]>([]);
  const [deviceKeyMap, setDeviceKeyMap] = useState<Record<string, string>>({});
  const [onlineMap, setOnlineMap] = useState<OnlineMap>({});
  const [locationsOrder, setLocationsOrder] = useState<string[]>([]);
  const [rooms, setRooms] = useState<MeteredRoom[]>([]);
  const [loading, setLoading] = useState(true);
  const [editingAccId, setEditingAccId] = useState<string | null>(null);
  const [editAccCalls, setEditAccCalls] = useState<string>('0');
  const [editAccResetDay, setEditAccResetDay] = useState<string>('1');
  const [savingAccQuota, setSavingAccQuota] = useState(false);

  const fetchQuota = async () => {
    setLoading(true);
    const [settingsRes, roomsRes] = await Promise.all([
      supabase
        .from('system_settings')
        .select('key, value')
        .in('key', [
          'tuya_api_quota',
          'tuya_api_quota_by_account',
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
    const quotaByAccRow = data.find((r) => r.key === 'tuya_api_quota_by_account')?.value;
    const statusRow = data.find((r) => r.key === 'tuya_sync_status')?.value as TuyaSyncStatus | undefined;
    const keysRow = data.find((r) => r.key === 'tuya_api_keys')?.value;
    const mapRow = data.find((r) => r.key === 'tuya_device_key_map')?.value;
    const onlineRow = data.find((r) => r.key === 'tuya_device_online_map')?.value;
    const locOrderRow = data.find((r) => r.key === 'locations_order')?.value;

    if (quotaRow) {
      setQuota(quotaRow);
    }
    if (quotaByAccRow && typeof quotaByAccRow === 'object') {
      setQuotaByAccount(quotaByAccRow as TuyaQuotaByAccountMap);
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

  const getAccountResetDay = (accessId: string, startDate?: string): number => {
    const entry = quotaByAccount[accessId];
    if (entry?.last_reset_date) {
      const dt = new Date(entry.last_reset_date);
      if (!Number.isNaN(dt.getTime())) return dt.getDate();
    }
    if (startDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
      return Number(startDate.slice(8, 10)) || 1;
    }
    if (quota?.last_reset_date) {
      const dt = new Date(quota.last_reset_date);
      if (!Number.isNaN(dt.getTime())) return dt.getDate();
    }
    return 1;
  };

  const openEditAccountQuota = (accessId: string, startDate?: string) => {
    const currCalls = Number(quotaByAccount[accessId]?.calls_used_this_month || 0);
    const currDay = getAccountResetDay(accessId, startDate);
    setEditingAccId(accessId);
    setEditAccCalls(String(currCalls));
    setEditAccResetDay(String(currDay));
  };

  const handleSaveAccountQuota = async (accessId: string) => {
    const parsedCalls = Math.max(0, Math.round(Number(editAccCalls) || 0));
    const parsedDay = Math.max(1, Math.min(31, Math.round(Number(editAccResetDay) || 1)));
    setSavingAccQuota(true);
    try {
      const now = new Date();
      const maxThisMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
      let anchor = new Date(now.getFullYear(), now.getMonth(), Math.min(parsedDay, maxThisMonth), 0, 0, 0, 0);
      if (now.getTime() < anchor.getTime()) {
        const maxPrevMonth = new Date(now.getFullYear(), now.getMonth(), 0).getDate();
        anchor = new Date(now.getFullYear(), now.getMonth() - 1, Math.min(parsedDay, maxPrevMonth), 0, 0, 0, 0);
      }

      const nextByAcc: TuyaQuotaByAccountMap = {
        ...quotaByAccount,
        [accessId]: {
          ...(quotaByAccount[accessId] || {}),
          calls_used_this_month: parsedCalls,
          last_reset_date: anchor.toISOString(),
          last_call_at: quotaByAccount[accessId]?.last_call_at || now.toISOString(),
        },
      };

      const activeAccountsList = groups.flatMap((g) => getActiveAccountsForGroup(g));
      const newGlobalSum = activeAccountsList.reduce(
        (sum, acc) => sum + (Number(nextByAcc[acc.accessId]?.calls_used_this_month) || 0),
        0
      );

      const nextGlobalQuota = {
        ...(quota && typeof quota === 'object' ? quota : {}),
        calls_used_this_month: newGlobalSum,
      };

      await Promise.all([
        supabase
          .from('system_settings')
          .upsert({ key: 'tuya_api_quota_by_account', value: nextByAcc }, { onConflict: 'key' }),
        supabase
          .from('system_settings')
          .upsert({ key: 'tuya_api_quota', value: nextGlobalQuota }, { onConflict: 'key' }),
      ]);

      setQuotaByAccount(nextByAcc);
      setQuota(nextGlobalQuota);
      setEditingAccId(null);
    } finally {
      setSavingAccQuota(false);
    }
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

  // จับคู่ห้องพักเข้ากับแต่ละ accessId โดยตรง (รองรับหลายบัญชี Active พร้อมกันในวงเดียวกัน)
  const knownAccessIds = new Set<string>();
  groups.forEach((g) => g.accounts.forEach((a) => a.accessId && knownAccessIds.add(a.accessId)));

  const roomsByAccessId: Record<string, MeteredRoom[]> = {};
  const unmappedRooms: MeteredRoom[] = [];

  rooms.forEach((r) => {
    const devId = String(r.tuya_device_id || '').trim();
    const ownerAccessId = deviceKeyMap[devId];
    if (ownerAccessId && knownAccessIds.has(ownerAccessId)) {
      if (!roomsByAccessId[ownerAccessId]) roomsByAccessId[ownerAccessId] = [];
      roomsByAccessId[ownerAccessId].push(r);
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

  // สแกนแจ้งเตือนทุกบัญชี (วันหมดอายุ 1+6 เดือน และโควตารายเดือน > 80%)
  const lifecycleAlerts: {
    key: string;
    groupName: string;
    accountLabel: string;
    isActive: boolean;
    life: ReturnType<typeof computeAccountLifecycle>;
    locations: string[];
  }[] = [];

  const quotaAlerts: {
    key: string;
    groupName: string;
    accountLabel: string;
    used: number;
    pct: number;
  }[] = [];

  groups.forEach((g) => {
    g.accounts.forEach((acc) => {
      if (!acc.accessId) return;
      const life = computeAccountLifecycle(acc.startDate, acc.extended6Months);
      const accRooms = roomsByAccessId[acc.accessId] || [];
      const locs = Array.from(new Set(accRooms.map((r) => r.location || 'ไม่ระบุสถานที่')));
      if (life.severity === 'warning' || life.severity === 'critical') {
        lifecycleAlerts.push({
          key: `${g.groupIndex}_${acc.id}`,
          groupName: g.groupName,
          accountLabel: acc.label || `${acc.accessId.slice(0, 8)}...`,
          isActive: acc.status !== 'standby',
          life,
          locations: locs,
        });
      }

      const accQuota = quotaByAccount[acc.accessId];
      if (accQuota) {
        const pct = (Number(accQuota.calls_used_this_month || 0) / TUYA_MONTHLY_QUOTA_PER_ACCOUNT) * 100;
        if (pct >= 80) {
          quotaAlerts.push({
            key: `q_${g.groupIndex}_${acc.id}`,
            groupName: g.groupName,
            accountLabel: acc.label || `${acc.accessId.slice(0, 8)}...`,
            used: Number(accQuota.calls_used_this_month || 0),
            pct,
          });
        }
      }
    });
  });

  if (loading && !quota && groups.length === 0) {
    return <div className="animate-pulse bg-slate-100 h-56 rounded-xl w-full mb-6"></div>;
  }

  const allActiveAccounts = groups.flatMap((g) => getActiveAccountsForGroup(g));
  const allStandbyAccounts = groups.flatMap((g) => getStandbyAccountsForGroup(g));
  const totalActiveCapacity = allActiveAccounts.length * TUYA_MAX_DEVICES_PER_ACCOUNT;
  const hasPerAccountQuota = allActiveAccounts.some(
    (acc) => acc.accessId && quotaByAccount[acc.accessId] !== undefined
  );
  const totalGlobalUsed = hasPerAccountQuota
    ? allActiveAccounts.reduce(
        (sum, acc) => sum + (Number(quotaByAccount[acc.accessId]?.calls_used_this_month) || 0),
        0
      )
    : Number(quota?.calls_used_this_month) || 0;
  const totalGlobalQuota = Math.max(1, allActiveAccounts.length) * TUYA_MONTHLY_QUOTA_PER_ACCOUNT;
  const globalQuotaPct = Math.min(100, (totalGlobalUsed / totalGlobalQuota) * 100);

  return (
    <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-5 mb-6 font-sans space-y-5">
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div>
          <h3 className="text-lg font-black text-slate-800 flex items-center gap-2">
            📊 ศูนย์ควบคุมผัง Tuya Cloud 4 วง (แผนระยะสั้น &amp; แผนระยะยาว)
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            เชื่อมต่อแล้ว <b>{rooms.length} ห้อง</b> จากโควตาบัญชี Active ทั้งหมด <b>{totalActiveCapacity} เครื่อง</b> ({allActiveAccounts.length} บัญชี Active • {allStandbyAccounts.length} บัญชี Standby) • ดึงค่าไฟทุก <b>5 นาที</b> / เช็คออนไลน์จริงทุก <b>{TUYA_ONLINE_CHECK_INTERVAL_MINUTES} นาที (7 นาที 30 วิ)</b>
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
            กรุณาตรวจสอบสิทธิ์ IoT Core Trial บน <code className="bg-rose-100 px-1 rounded">iot.tuya.com</code> หรือสลับไปใช้บัญชีสำรองด้านล่าง แล้วกด <strong>&quot;ทดสอบและซิงค์คีย์ทันที&quot;</strong>
          </p>
        </div>
      )}

      {syncStatus && syncStatus.ok && (syncStatus.auto_switched_from_keys?.length || 0) > 0 && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl p-3.5 text-xs text-amber-900">
          <div className="font-bold text-amber-800 mb-1">⚡ ระบบสลับไปใช้บัญชีสำรองอัตโนมัติ</div>
          <p className="text-amber-800 leading-relaxed">
            คีย์หลักของวงที่ {syncStatus.auto_switched_from_keys?.join(', ')} ขัดข้อง ระบบจึงสลับไปดึงข้อมูลผ่านบัญชีสำรองแทนให้โดยอัตโนมัติ (ซิงค์สำเร็จ {syncStatus.processed_devices || 0} อุปกรณ์ เมื่อ {formatThaiDateTime(syncStatus.checked_at)})
          </p>
        </div>
      )}

      {syncStatus && syncStatus.ok && !(syncStatus.auto_switched_from_keys?.length) && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-2.5 text-xs text-emerald-800 flex flex-wrap items-center justify-between gap-2">
          <span className="font-bold flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
            เชื่อมต่อ Tuya Cloud ปกติ • ซิงค์สำเร็จ {syncStatus.processed_devices || 0} ห้อง
            {syncStatus.active_key_indices && syncStatus.active_key_indices.length > 0 && (
              <span className="text-emerald-700 font-normal">
                (กำลังทำงานที่วงที่ {syncStatus.active_key_indices.join(', ')})
              </span>
            )}
          </span>
          <span className="text-emerald-600">
            ค่าไฟล่าสุด: {formatThaiDateTime(syncStatus.checked_at)}
            {syncStatus.last_online_check_at && (
              <> • เช็คออนไลน์ล่าสุด: {formatThaiDateTime(syncStatus.last_online_check_at)}</>
            )}
          </span>
        </div>
      )}

      {/* Alerts: Lifecycle & Per-Account Quota */}
      {(lifecycleAlerts.length > 0 || quotaAlerts.length > 0) && (
        <div className="bg-amber-50 border-2 border-amber-300 rounded-xl p-3.5 text-xs text-amber-950 space-y-1.5">
          <div className="font-black text-amber-900">⚠️ แจ้งเตือนสำคัญ (วันหมดอายุ 1+6 เดือน / โควตารายบัญชี):</div>
          {lifecycleAlerts.map((al) => (
            <div key={al.key} className="leading-relaxed">
              • <strong>{al.groupName}</strong> → บัญชี <strong>&quot;{al.accountLabel}&quot;</strong>{' '}
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-white border border-amber-200 font-bold">
                {al.isActive ? '🟢 Active' : '🛡️ Standby'}
              </span>
              {al.locations.length > 0 && <span className="text-amber-800"> ({al.locations.join(', ')})</span>}:{' '}
              <span className={al.life.severity === 'critical' ? 'text-rose-700 font-black' : 'text-amber-900 font-bold'}>
                {al.life.needsExtend6Months
                  ? `ใกล้ครบเดือนที่ 1 (เหลือ ${al.life.daysLeft} วัน • ครบ ${formatThaiShortDate(al.life.expiryDate)}) — เตรียมกดขยาย +6 เดือนบน iot.tuya.com`
                  : `ใกล้ครบ 7 เดือน (เหลือ ${al.life.daysLeft} วัน • ครบ ${formatThaiShortDate(al.life.expiryDate)}) — เตรียมสร้างบัญชีใหม่ในวงเดียวกัน`}
              </span>
            </div>
          ))}
          {quotaAlerts.map((qa) => (
            <div key={qa.key} className="leading-relaxed text-rose-800 font-bold">
              • ⚡ โควตารายเดือนใกล้เต็ม: {qa.groupName} → &quot;{qa.accountLabel}&quot; ใช้ไปแล้ว {qa.used.toLocaleString()} / {TUYA_MONTHLY_QUOTA_PER_ACCOUNT.toLocaleString()} ครั้ง ({qa.pct.toFixed(0)}%) — แนะนำแบ่งอุปกรณ์ออกไปยังบัญชี/วงอื่น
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
          — สามารถแก้ Device ID ได้ทันทีที่แผง <strong>&quot;🔀 จัดการ / ย้ายห้องและอุปกรณ์&quot;</strong> ด้านล่าง
        </div>
      )}

      {/* 4-Ring Overview Grid (2x2) */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {groups.map((grp) => {
          const activeAccounts = getActiveAccountsForGroup(grp);
          const standbyAccounts = getStandbyAccountsForGroup(grp);
          const hasActive = activeAccounts.length > 0;
          const ringMaxCapacity = Math.max(1, activeAccounts.length) * TUYA_MAX_DEVICES_PER_ACCOUNT;
          const ringRooms = grp.accounts.flatMap((a) => (a.accessId ? roomsByAccessId[a.accessId] || [] : []));
          const uniqueRingDevCount = new Set(ringRooms.map((r) => r.tuya_device_id)).size;
          const keyError = syncStatus?.failed_key_errors?.find((e) => e.keyIndex === grp.groupIndex);

          const isLongTermWaiting = !hasActive && standbyAccounts.length === 0;
          let cardStyle = 'border-slate-200 bg-slate-50/70';
          if (keyError) cardStyle = 'border-rose-300 bg-rose-50/40';
          else if (hasActive) cardStyle = 'border-emerald-200 bg-emerald-50/20';
          else if (isLongTermWaiting) cardStyle = 'border-dashed border-slate-300 bg-slate-50/40';

          return (
            <div key={grp.groupIndex} className={`rounded-2xl border-2 p-4 flex flex-col gap-3 ${cardStyle}`}>
              {/* Ring Header */}
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="bg-slate-800 text-white text-xs font-black px-2 py-0.5 rounded-md">
                      วงที่ {grp.groupIndex}
                    </span>
                    <span className="font-black text-slate-800 text-sm">{grp.groupName}</span>
                    {hasActive ? (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-600 text-white">
                        🟢 กำลังใช้งาน ({activeAccounts.length} บัญชี Active • รองรับ {ringMaxCapacity} เครื่อง)
                      </span>
                    ) : grp.groupIndex === 2 ? (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 border border-indigo-200">
                        🗓️ สเต็ป 2 (รอโรงแรม 3 ชั้น) / แผนระยะยาว
                      </span>
                    ) : (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-200 text-slate-600">
                        🗓️ แผนระยะยาว — รอเปิดใช้งาน
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-indigo-700 font-semibold">🎯 {grp.targetPlan}</div>
                </div>

                {hasActive && (
                  <div className="text-right text-xs">
                    <div className="font-black text-slate-800">
                      {ringRooms.length} ห้อง{' '}
                      <span className="text-[10px] font-semibold text-slate-400">
                        ({uniqueRingDevCount}/{ringMaxCapacity} เครื่อง)
                      </span>
                    </div>
                    <div className="text-[10px] text-emerald-700 font-semibold">
                      รับเพิ่มได้อีก {Math.max(0, ringMaxCapacity - uniqueRingDevCount)} เครื่อง
                    </div>
                  </div>
                )}
              </div>

              {/* Active Accounts inside this Ring */}
              {hasActive ? (
                <div className="space-y-2.5">
                  {activeAccounts.map((acc, aIdx) => {
                    const accRooms = roomsByAccessId[acc.accessId] || [];
                    const accUniqueDevs = new Set(accRooms.map((r) => r.tuya_device_id)).size;
                    const accCapPct = Math.min(100, (accUniqueDevs / TUYA_MAX_DEVICES_PER_ACCOUNT) * 100);
                    const accOnline = accRooms.filter((r) => isRoomOnline(r) === true).length;
                    const accOffline = accRooms.filter((r) => isRoomOnline(r) === false).length;
                    const groupedLocs = groupRoomsByLocation(accRooms);
                    const life = computeAccountLifecycle(acc.startDate, acc.extended6Months);

                    // Per-account monthly quota
                    const accQuota = quotaByAccount[acc.accessId];
                    const accUsed = Number(accQuota?.calls_used_this_month || 0);
                    const accRem = Math.max(0, TUYA_MONTHLY_QUOTA_PER_ACCOUNT - accUsed);
                    const accQuotaPct = Math.min(100, (accUsed / TUYA_MONTHLY_QUOTA_PER_ACCOUNT) * 100);
                    const chunks = Math.max(1, Math.ceil(Math.max(1, accUniqueDevs) / 20));
                    // 288 status cycles/day + ~144 online cycles/day (at 7.5 min cooldown) = 432 * chunks calls/day
                    const estDailyCalls = chunks * 432;
                    const estDaysLeftQuota = Math.floor(accRem / Math.max(1, estDailyCalls));

                    return (
                      <div key={acc.id} className="bg-white rounded-xl border border-slate-200 p-3 space-y-2.5">
                        {/* Account Title + Locations */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-[10px] font-black bg-emerald-100 text-emerald-800 px-1.5 py-0.5 rounded">
                                บัญชีที่ {aIdx + 1} (Active)
                              </span>
                              <span className="text-xs font-bold text-slate-800 truncate">
                                {acc.label || `ID ${acc.accessId.slice(0, 8)}...`}
                              </span>
                              <span className="text-[10px] font-mono text-slate-400">({acc.accessId.slice(0, 8)}...)</span>
                            </div>
                            {acc.assignedLocations && acc.assignedLocations.length > 0 && (
                              <div className="text-[10px] text-indigo-600 font-semibold mt-0.5">
                                รับผิดชอบ: {acc.assignedLocations.join(' • ')}
                              </div>
                            )}
                          </div>

                          {/* Expiry Pill */}
                          {life.hasStartDate ? (
                            <span
                              className={`text-[10px] font-black px-2 py-0.5 rounded-full ${
                                life.severity === 'critical'
                                  ? 'bg-rose-100 text-rose-700'
                                  : life.severity === 'warning'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-indigo-100 text-indigo-700'
                              }`}
                            >
                              {life.isExtended ? '+6 ด.' : 'เดือน 1'} • เหลือ {life.daysLeft} วัน (ครบ {formatThaiShortDate(life.expiryDate)})
                            </span>
                          ) : (
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
                              ยังไม่ระบุวันเริ่ม
                            </span>
                          )}
                        </div>

                        {/* Device Capacity + Per-Account Monthly API Quota Side-by-Side */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div className="bg-slate-50 rounded-lg p-2 border border-slate-100 space-y-1">
                            <div className="flex justify-between text-[11px]">
                              <span className="text-slate-500 font-semibold">🔌 ความจุอุปกรณ์</span>
                              <span className="font-black text-slate-800">
                                {accUniqueDevs}/{TUYA_MAX_DEVICES_PER_ACCOUNT} เครื่อง
                              </span>
                            </div>
                            <div className="w-full bg-slate-200 rounded-full h-1.5 overflow-hidden">
                              <div
                                className={`h-1.5 rounded-full ${
                                  accCapPct >= 90 ? 'bg-rose-500' : accCapPct >= 75 ? 'bg-amber-500' : 'bg-emerald-500'
                                }`}
                                style={{ width: `${accCapPct}%` }}
                              />
                            </div>
                            <div className="flex justify-between text-[10px] text-slate-500">
                              <span>เหลืออีก {Math.max(0, TUYA_MAX_DEVICES_PER_ACCOUNT - accUniqueDevs)} เครื่อง</span>
                              <span>
                                <span className="text-emerald-600 font-bold">🟢 {accOnline}</span>
                                {accOffline > 0 && <span className="text-rose-600 font-bold ml-1">🔴 {accOffline}</span>}
                              </span>
                            </div>
                          </div>

                          <div className="bg-slate-50 rounded-lg p-2 border border-slate-100 space-y-1">
                            <div className="flex justify-between items-center gap-1 text-[11px]">
                              <span className="text-slate-500 font-semibold flex items-center gap-1">
                                ⚡ โควตา API บัญชีนี้
                                {editingAccId !== acc.accessId && (
                                  <button
                                    type="button"
                                    onClick={() => openEditAccountQuota(acc.accessId, acc.startDate)}
                                    className="text-[9px] font-bold text-indigo-600 hover:text-indigo-800 underline decoration-dotted ml-0.5"
                                    title="ปรับเทียบยอดเรียก API จริงและวันตัดรอบบิลของบัญชีนี้"
                                  >
                                    ✏️ ปรับเทียบ
                                  </button>
                                )}
                              </span>
                              <span className="font-black text-slate-800">
                                {accUsed.toLocaleString()}/{TUYA_MONTHLY_QUOTA_PER_ACCOUNT.toLocaleString()}
                              </span>
                            </div>
                            {editingAccId === acc.accessId ? (
                              <div className="bg-white rounded-md border border-indigo-200 p-1.5 space-y-1.5 text-[10px]">
                                <div className="grid grid-cols-2 gap-1.5">
                                  <label className="space-y-0.5">
                                    <span className="text-slate-500 font-semibold block">ใช้ไปแล้ว (ครั้ง)</span>
                                    <input
                                      type="number"
                                      min="0"
                                      value={editAccCalls}
                                      onChange={(e) => setEditAccCalls(e.target.value)}
                                      className="w-full px-1.5 py-0.5 border border-slate-300 rounded text-[11px] font-bold text-slate-800"
                                    />
                                  </label>
                                  <label className="space-y-0.5">
                                    <span className="text-slate-500 font-semibold block">ตัดรอบทุกวันที่</span>
                                    <input
                                      type="number"
                                      min="1"
                                      max="31"
                                      value={editAccResetDay}
                                      onChange={(e) => setEditAccResetDay(e.target.value)}
                                      className="w-full px-1.5 py-0.5 border border-slate-300 rounded text-[11px] font-bold text-slate-800"
                                    />
                                  </label>
                                </div>
                                <div className="flex justify-end gap-1">
                                  <button
                                    type="button"
                                    onClick={() => setEditingAccId(null)}
                                    className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-600 font-bold"
                                  >
                                    ยกเลิก
                                  </button>
                                  <button
                                    type="button"
                                    disabled={savingAccQuota}
                                    onClick={() => handleSaveAccountQuota(acc.accessId)}
                                    className="px-2 py-0.5 rounded bg-indigo-600 hover:bg-indigo-700 text-white font-bold disabled:opacity-50"
                                  >
                                    {savingAccQuota ? 'กำลังบันทึก...' : 'บันทึก'}
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <>
                                <div className="w-full bg-slate-200 rounded-full h-1.5 overflow-hidden">
                                  <div
                                    className={`h-1.5 rounded-full ${
                                      accQuotaPct >= 85 ? 'bg-rose-500' : accQuotaPct >= 65 ? 'bg-amber-500' : 'bg-blue-500'
                                    }`}
                                    style={{ width: `${accQuotaPct}%` }}
                                  />
                                </div>
                                <div className="flex justify-between text-[10px] text-slate-500 gap-1">
                                  <span>
                                    ใช้ไป {accQuotaPct.toFixed(1)}% • ตัดรอบวันที่ {getAccountResetDay(acc.accessId, acc.startDate)}
                                  </span>
                                  <span>พอใช้อีก ~{Math.min(99, estDaysLeftQuota)} วัน</span>
                                </div>
                              </>
                            )}
                          </div>
                        </div>

                        {/* Rooms grouped by location */}
                        {groupedLocs.length > 0 ? (
                          <div className="pt-1.5 border-t border-slate-100 space-y-1.5 max-h-36 overflow-y-auto pr-1">
                            {groupedLocs.map((locGrp) => (
                              <div key={locGrp.location} className="space-y-1">
                                <div className="text-[10px] font-bold text-slate-600 flex items-center justify-between">
                                  <span>📍 {locGrp.location}</span>
                                  <span className="text-slate-400">{locGrp.rooms.length} ห้อง</span>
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
                          <div className="text-[11px] text-slate-400 pt-1 border-t border-slate-100">
                            ยังไม่มีห้องพักผูกกับบัญชีนี้ (พร้อมรับเพิ่มได้ 50 เครื่อง)
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="bg-white rounded-xl border border-dashed border-slate-300 p-3.5 text-xs text-slate-500 leading-relaxed">
                  ยังไม่มีบัญชี Active ในวงนี้ — สามารถกด <strong>&quot;➕ เพิ่มบัญชีใหม่ในวงนี้&quot;</strong> หรือกด <strong>&quot;📦 ย้ายไปวงที่ {grp.groupIndex}&quot;</strong> จากบัญชีที่มีอยู่ด้านล่างได้ทันทีเมื่อพร้อมขยายตามแผน
                </div>
              )}

              {/* Standby Accounts inside this Ring */}
              {standbyAccounts.length > 0 && (
                <div className="bg-indigo-50/60 border border-indigo-200 rounded-xl p-2.5 space-y-1.5">
                  <div className="text-[11px] font-bold text-indigo-900">
                    🛡️ บัญชีสำรองรอสลับในวงนี้ ({standbyAccounts.length} บัญชี)
                  </div>
                  {standbyAccounts.map((st) => {
                    const stLife = computeAccountLifecycle(st.startDate, st.extended6Months);
                    return (
                      <div
                        key={st.id}
                        className="bg-white rounded-lg px-2.5 py-1.5 border border-indigo-100 flex items-center justify-between text-[11px]"
                      >
                        <div className="min-w-0">
                          <span className="font-bold text-indigo-950">{st.label || st.accessId.slice(0, 8)}</span>
                          <span className="text-[10px] font-mono text-slate-400 ml-1.5">({st.accessId.slice(0, 8)}...)</span>
                        </div>
                        <span className="font-bold text-indigo-700 shrink-0">
                          {stLife.hasStartDate ? `เหลือ ${stLife.daysLeft} วัน (${stLife.isExtended ? '+6 ด.' : 'เดือน 1'})` : 'ยังไม่ระบุวันเริ่ม'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Unmapped rooms notice */}
      {unmappedRooms.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900">
          <strong>ℹ️ ห้องที่มี Tuya Device ID แต่ยังรอการจับคู่บัญชี ({unmappedRooms.length} ห้อง):</strong>{' '}
          {unmappedRooms.map((r) => `${r.location || ''} ห้อง ${r.room_no}`).join(', ')} — กดปุ่ม{' '}
          <strong>&quot;🔄 ทดสอบและซิงค์คีย์ทันที&quot;</strong> ด้านล่างเพื่อให้ระบบจับคู่บัญชีเจ้าของอัตโนมัติ
        </div>
      )}

      {/* Global Monthly Quota Summary (คำนวณตรงจากผลรวมทุกบัญชี Active ด้านบนเสมอ) */}
      {(quota || hasPerAccountQuota) && (
        <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-100">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-700">
              <span>⚡ สรุปการเรียก API สะสมเดือนนี้ (รวมทุกบัญชี Active: {allActiveAccounts.length} บัญชี)</span>
            </div>
            <span className="text-[11px] text-slate-400">
              (ตัดรอบแยกตามแต่ละบัญชี • กด &quot;✏️ ปรับเทียบ&quot; ที่การ์ดบัญชีด้านบนได้)
            </span>
          </div>
          <div className="flex flex-wrap justify-between items-baseline gap-2 text-xs mb-1.5 font-medium">
            <span className="text-slate-600">
              ใช้รวมแล้ว: <strong className="text-slate-900">{totalGlobalUsed.toLocaleString()} ครั้ง</strong>
              {allActiveAccounts.length > 0 && hasPerAccountQuota && (
                <span className="text-[11px] text-slate-400 ml-1.5">
                  (
                  {allActiveAccounts
                    .map((acc, idx) => {
                      const u = Number(quotaByAccount[acc.accessId]?.calls_used_this_month) || 0;
                      return `บัญชี ${idx + 1}: ${u.toLocaleString()}`;
                    })
                    .join(' + ')}
                  )
                </span>
              )}
            </span>
            <span className="text-emerald-700 font-bold">
              เพดานรวม {totalGlobalQuota.toLocaleString()} ครั้ง/เดือน ({allActiveAccounts.length} × 53,909)
            </span>
          </div>
          <div className="w-full bg-slate-200 rounded-full h-1.5 overflow-hidden">
            <div
              className={`h-1.5 rounded-full transition-all ${
                globalQuotaPct >= 85 ? 'bg-rose-500' : globalQuotaPct >= 65 ? 'bg-amber-500' : 'bg-emerald-500'
              }`}
              style={{ width: `${globalQuotaPct}%` }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
