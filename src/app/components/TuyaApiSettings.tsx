"use client";

import React, { useState, useEffect } from 'react';
import { supabase } from '@/lib/supabase';
import TuyaQuotaWidget from './TuyaQuotaWidget';
import {
  ALL_HOTEL_LOCATIONS,
  TuyaAccountItem,
  TuyaDeviceGroup,
  buildTuyaSettingsPayload,
  computeAccountLifecycle,
  createAccountId,
  formatThaiShortDate,
  getActiveAccountsForGroup,
  normalizeTuyaGroups,
} from '@/lib/tuyaAccounts';

type RoomRow = {
  id: string;
  room_no: string;
  location: string | null;
  tuya_device_id: string | null;
  sort_order: number | null;
};

export default function TuyaApiSettings() {
  const [groups, setGroups] = useState<TuyaDeviceGroup[]>(normalizeTuyaGroups(null));
  const [rooms, setRooms] = useState<RoomRow[]>([]);
  const [deviceKeyMap, setDeviceKeyMap] = useState<Record<string, string>>({});
  const [moveTargets, setMoveTargets] = useState<Record<string, number>>({});
  const [showRoomMapper, setShowRoomMapper] = useState(false);
  const [roomLocFilter, setRoomLocFilter] = useState<string>('ทั้งหมด');
  const [editingRoomDevId, setEditingRoomDevId] = useState<Record<string, string>>({});
  const [savingRoomId, setSavingRoomId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [message, setMessage] = useState({ text: '', type: '' });
  const [syncResult, setSyncResult] = useState<{ text: string; type: 'success' | 'warning' | 'error' } | null>(null);

  useEffect(() => {
    fetchKeysAndRooms();
  }, []);

  const fetchKeysAndRooms = async () => {
    setLoading(true);
    const [settingsRes, roomsRes] = await Promise.all([
      supabase
        .from('system_settings')
        .select('key, value')
        .in('key', ['tuya_api_keys', 'tuya_api_quota', 'tuya_device_key_map']),
      supabase
        .from('rooms')
        .select('id, room_no, location, tuya_device_id, sort_order')
        .order('sort_order', { ascending: true }),
    ]);

    const data = settingsRes.data || [];
    const keysVal = data.find((r) => r.key === 'tuya_api_keys')?.value;
    const quotaVal = data.find((r) => r.key === 'tuya_api_quota')?.value;
    const mapVal = data.find((r) => r.key === 'tuya_device_key_map')?.value;

    setGroups(normalizeTuyaGroups(keysVal, quotaVal?.key_start_date));
    if (mapVal && typeof mapVal === 'object') setDeviceKeyMap(mapVal);
    if (roomsRes.data) {
      const list = roomsRes.data as RoomRow[];
      setRooms(list);
      const initEdit: Record<string, string> = {};
      list.forEach((r) => {
        initEdit[r.id] = r.tuya_device_id || '';
      });
      setEditingRoomDevId(initEdit);
    }
    setLoading(false);
  };

  const persistGroups = async (nextGroups: TuyaDeviceGroup[]) => {
    const payload = buildTuyaSettingsPayload(nextGroups);
    const { error } = await supabase
      .from('system_settings')
      .upsert({ key: 'tuya_api_keys', value: payload }, { onConflict: 'key' });
    return error;
  };

  const clearDeviceMapForAccessIds = async (accessIdsToClear: string[]) => {
    const clearSet = new Set(accessIdsToClear.filter(Boolean));
    if (clearSet.size === 0) return;
    const { data: mapRow } = await supabase
      .from('system_settings')
      .select('value')
      .eq('key', 'tuya_device_key_map')
      .maybeSingle();
    if (mapRow?.value && typeof mapRow.value === 'object') {
      const cleaned: Record<string, string> = {};
      Object.entries(mapRow.value).forEach(([devId, ownerId]) => {
        if (!clearSet.has(String(ownerId))) cleaned[devId] = String(ownerId);
      });
      await supabase
        .from('system_settings')
        .upsert({ key: 'tuya_device_key_map', value: cleaned }, { onConflict: 'key' });
      setDeviceKeyMap(cleaned);
    }
  };

  const runTestSync = async () => {
    setTesting(true);
    setSyncResult(null);
    try {
      const res = await fetch('/api/cron/tuya-sync?force=1');
      const data = await res.json();
      setRefreshKey((k) => k + 1);
      await fetchKeysAndRooms();
      if (res.ok && data?.success) {
        const activeList =
          Array.isArray(data.active_key_indices) && data.active_key_indices.length > 0
            ? ` (วงที่ ${data.active_key_indices.join(', ')})`
            : '';
        const switched =
          Array.isArray(data.auto_switched_from_keys) && data.auto_switched_from_keys.length > 0;
        setSyncResult({
          type: switched ? 'warning' : 'success',
          text: switched
            ? `⚡ ซิงค์สำเร็จ ${data.processed_devices || 0} ห้อง${activeList} — คีย์หลักบางตัวขัดข้อง ระบบสลับไปใช้บัญชีสำรองให้อัตโนมัติแล้ว`
            : `✅ เชื่อมต่อ Tuya Cloud สำเร็จ! ซิงค์ได้ ${data.processed_devices || 0} ห้อง${activeList} (เช็คออนไลน์ทุก 7.5 นาที)`,
        });
      } else {
        const errCode = data?.error_code ? `Code ${data.error_code}` : 'Error';
        const errMsg = data?.error_msg || data?.error || 'ไม่สามารถเชื่อมต่อ Tuya API ได้';
        setSyncResult({
          type: 'error',
          text: `❌ ทดสอบเชื่อมต่อไม่สำเร็จ (${errCode}: ${errMsg}) — กรุณาตรวจสอบสิทธิ์ IoT Core Trial บน iot.tuya.com`,
        });
      }
    } catch (e: any) {
      setSyncResult({
        type: 'error',
        text: `❌ เกิดข้อผิดพลาดในการเชื่อมต่อ: ${e?.message || 'Network error'}`,
      });
    } finally {
      setTesting(false);
    }
  };

  const handleGroupNameChange = (gIdx: number, name: string) => {
    setGroups((prev) => {
      const next = [...prev];
      next[gIdx] = { ...next[gIdx], groupName: name };
      return next;
    });
  };

  const handleAccountFieldChange = <K extends keyof TuyaAccountItem>(
    gIdx: number,
    accId: string,
    field: K,
    value: TuyaAccountItem[K]
  ) => {
    setGroups((prev) => {
      const next = [...prev];
      const g = next[gIdx];
      next[gIdx] = {
        ...g,
        accounts: g.accounts.map((a) => (a.id === accId ? { ...a, [field]: value } : a)),
      };
      return next;
    });
  };

  const handleToggleAssignedLocation = (gIdx: number, accId: string, loc: string) => {
    setGroups((prev) => {
      const next = [...prev];
      const g = next[gIdx];
      next[gIdx] = {
        ...g,
        accounts: g.accounts.map((a) => {
          if (a.id !== accId) return a;
          const curr = new Set(a.assignedLocations || []);
          if (curr.has(loc)) curr.delete(loc);
          else curr.add(loc);
          return { ...a, assignedLocations: Array.from(curr) };
        }),
      };
      return next;
    });
  };

  const handleAddAccountToGroup = (gIdx: number, initialStatus: 'active' | 'standby') => {
    const todayYmd = new Date().toISOString().slice(0, 10);
    setGroups((prev) => {
      const next = [...prev];
      const g = next[gIdx];
      const newAcc: TuyaAccountItem = {
        id: createAccountId(g.groupIndex),
        label:
          initialStatus === 'active'
            ? `บัญชี Active #${g.accounts.filter((a) => a.status === 'active').length + 1} (${g.groupName})`
            : `บัญชีสำรอง (${g.groupName})`,
        accessId: '',
        accessSecret: '',
        startDate: todayYmd,
        extended6Months: false,
        status: initialStatus,
        assignedLocations: [],
      };
      next[gIdx] = {
        ...g,
        accounts: [...g.accounts, newAcc],
      };
      return next;
    });
  };

  const handleToggleAccountStatus = async (gIdx: number, accId: string, nextStatus: 'active' | 'standby') => {
    const g = groups[gIdx];
    const target = g.accounts.find((a) => a.id === accId);
    if (!target) return;
    if (nextStatus === 'active' && (!target.accessId.trim() || !target.accessSecret.trim())) {
      alert('กรุณากรอก Access ID และ Access Secret ให้ครบก่อนเปิดใช้งาน Active');
      return;
    }

    const nextGroups = [...groups];
    nextGroups[gIdx] = {
      ...g,
      accounts: g.accounts.map((a) => (a.id === accId ? { ...a, status: nextStatus } : a)),
    };
    setGroups(nextGroups);

    setSaving(true);
    if (nextStatus === 'standby' && target.accessId) {
      await clearDeviceMapForAccessIds([target.accessId]);
    }
    const err = await persistGroups(nextGroups);
    setSaving(false);
    if (err) {
      setMessage({ text: 'เปลี่ยนสถานะไม่สำเร็จ: ' + err.message, type: 'error' });
    } else {
      setMessage({
        text:
          nextStatus === 'active'
            ? `🟢 เปิดใช้งานบัญชี "${target.label || target.accessId.slice(0, 8)}" เป็น Active ใน ${g.groupName} เรียบร้อย กำลังซิงค์ทันที...`
            : `🛡️ ปรับบัญชี "${target.label || target.accessId.slice(0, 8)}" เป็น Standby (สำรองรอสลับ) เรียบร้อย`,
        type: 'success',
      });
      await runTestSync();
    }
  };

  /** ย้ายบัญชีทั้งชุดจากวงหนึ่งไปยังอีกวงหนึ่ง (วง 1..4) ใน 1 คลิก โดยไม่กระทบกราฟไฟหรือรายงานย้อนหลัง */
  const handleMoveAccountToGroup = async (fromGIdx: number, accId: string, explicitTargetGroupIndex?: number) => {
    const targetGroupIndex = explicitTargetGroupIndex ?? moveTargets[accId];
    if (!targetGroupIndex) return;
    const toGIdx = targetGroupIndex - 1;
    if (toGIdx === fromGIdx || toGIdx < 0 || toGIdx >= groups.length) return;

    const fromGroup = groups[fromGIdx];
    const toGroup = groups[toGIdx];
    const acc = fromGroup.accounts.find((a) => a.id === accId);
    if (!acc) return;

    if (
      !confirm(
        `ต้องการย้ายบัญชี "${acc.label || acc.accessId.slice(0, 8)}" จาก "${fromGroup.groupName}" ไปไว้ใน "${toGroup.groupName}" ทันทีใช่หรือไม่?\n(ข้อมูลวันเริ่ม, สถานะ +6 เดือน, กราฟไฟเก่า และรายงานการเงินจะอยู่ครบ 100%)`
      )
    ) {
      return;
    }

    const nextGroups = groups.map((g, idx) => {
      if (idx === fromGIdx) {
        return { ...g, accounts: g.accounts.filter((a) => a.id !== accId) };
      }
      if (idx === toGIdx) {
        return { ...g, accounts: [...g.accounts, acc] };
      }
      return g;
    });

    setGroups(nextGroups);
    setSaving(true);
    const err = await persistGroups(nextGroups);
    setSaving(false);
    if (err) {
      setMessage({ text: 'ย้ายวงไม่สำเร็จ: ' + err.message, type: 'error' });
    } else {
      setRefreshKey((k) => k + 1);
      setMessage({
        text: `📦 ย้ายบัญชี "${acc.label || acc.accessId.slice(0, 8)}" ไปยัง ${toGroup.groupName} เรียบร้อยแล้ว (ไม่กระทบข้อมูลย้อนหลัง)`,
        type: 'success',
      });
    }
  };

  const handleDeleteAccount = async (gIdx: number, accId: string) => {
    const g = groups[gIdx];
    const target = g.accounts.find((a) => a.id === accId);
    if (!target) return;
    if (
      !confirm(
        `ต้องการลบบัญชี "${target.label || target.accessId || 'บัญชีนี้'}" ออกจาก ${g.groupName} ใช่หรือไม่?`
      )
    ) {
      return;
    }

    const nextGroups = [...groups];
    nextGroups[gIdx] = { ...g, accounts: g.accounts.filter((a) => a.id !== accId) };
    setGroups(nextGroups);

    setSaving(true);
    if (target.accessId) {
      await clearDeviceMapForAccessIds([target.accessId]);
    }
    const err = await persistGroups(nextGroups);
    setSaving(false);
    if (err) {
      setMessage({ text: 'ลบไม่สำเร็จ: ' + err.message, type: 'error' });
    } else {
      setRefreshKey((k) => k + 1);
      setMessage({ text: `🗑️ ลบบัญชีออกจาก ${g.groupName} เรียบร้อยแล้ว`, type: 'success' });
    }
  };

  const handleConfirmExtended6Months = async (gIdx: number, accId: string) => {
    const nextGroups = [...groups];
    const g = nextGroups[gIdx];
    const target = g.accounts.find((a) => a.id === accId);
    nextGroups[gIdx] = {
      ...g,
      accounts: g.accounts.map((a) => (a.id === accId ? { ...a, extended6Months: true } : a)),
    };
    setGroups(nextGroups);

    setSaving(true);
    const err = await persistGroups(nextGroups);
    setSaving(false);
    if (!err) {
      setRefreshKey((k) => k + 1);
      setMessage({
        text: `✅ ยืนยันขยายเวลา +6 เดือน ให้บัญชี "${target?.label || target?.accessId.slice(0, 8) || ''}" เรียบร้อยแล้ว`,
        type: 'success',
      });
    }
  };

  const handleSaveAll = async () => {
    setSaving(true);
    setMessage({ text: '', type: '' });

    const error = await persistGroups(groups);
    setSaving(false);
    if (error) {
      setMessage({ text: 'บันทึกไม่สำเร็จ: ' + error.message, type: 'error' });
    } else {
      setMessage({
        text: 'บันทึกผังทั้ง 4 วงเรียบร้อย กำลังทดสอบเชื่อมต่อและซิงค์อุปกรณ์ทั้งหมดทันที...',
        type: 'success',
      });
      await runTestSync();
    }
  };

  /** อัปเดต Device ID ของห้องพักและ/หรือชี้ไปบัญชี Active ปลายทางโดยตรงจากหน้าเว็บ */
  const handleSaveRoomMapping = async (room: RoomRow, targetAccessId: string) => {
    const newDevId = (editingRoomDevId[room.id] || '').trim();
    setSavingRoomId(room.id);
    try {
      // 1) อัปเดต tuya_device_id ในตาราง rooms หากมีการแก้ไข
      if (newDevId !== (room.tuya_device_id || '')) {
        await supabase
          .from('rooms')
          .update({ tuya_device_id: newDevId || null })
          .eq('id', room.id);
      }

      // 2) อัปเดต tuya_device_key_map หากระบุบัญชี Active ปลายทาง (หรือล้างเพื่อให้ Auto-Discovery จับใหม่)
      if (newDevId) {
        const nextMap = { ...deviceKeyMap };
        if (targetAccessId === '__AUTO__') {
          delete nextMap[newDevId];
        } else if (targetAccessId) {
          nextMap[newDevId] = targetAccessId;
        }
        await supabase
          .from('system_settings')
          .upsert({ key: 'tuya_device_key_map', value: nextMap }, { onConflict: 'key' });
        setDeviceKeyMap(nextMap);
      }

      await runTestSync();
    } finally {
      setSavingRoomId(null);
    }
  };

  const allActiveAccountChoices = groups.flatMap((g) =>
    getActiveAccountsForGroup(g).map((acc) => ({
      groupIndex: g.groupIndex,
      groupName: g.groupName,
      accessId: acc.accessId,
      label: acc.label || acc.accessId.slice(0, 8),
    }))
  );

  const uniqueRoomLocations = Array.from(
    new Set(rooms.map((r) => r.location || 'ไม่ระบุสถานที่'))
  );
  const filteredRooms = rooms.filter(
    (r) => roomLocFilter === 'ทั้งหมด' || (r.location || 'ไม่ระบุสถานที่') === roomLocFilter
  );

  return (
    <>
      <TuyaQuotaWidget refreshKey={refreshKey} />

      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden mb-6">
        <div className="p-6 border-b border-slate-100 bg-slate-50">
          <h2 className="text-xl font-bold text-slate-800">
            ตั้งค่าผังบัญชี Tuya 4 วง (รองรับหลายบัญชี Active พร้อมกันในวงเดียว + ย้ายข้ามวงได้ใน 1 คลิก)
          </h2>
          <p className="text-sm text-slate-500 mt-1">
            • <b>แผนระยะสั้น สเต็ป 1:</b> ใส่ 2 บัญชี Active ใน <b>วงที่ 1</b> พร้อมกัน (= รองรับ 100 เครื่อง) • <b>สเต็ป 2:</b> เปิด <b>วงที่ 2</b> เพิ่มสำหรับโรงแรม 3 ชั้น • <b>แผนระยะยาว:</b> กดปุ่ม <b>📦 ย้ายไปวงที่...</b> กระจายออกเป็น 4 วงได้ทันทีโดยไม่กระทบกราฟไฟเก่า
          </p>
        </div>

        <div className="p-6 space-y-6">
          {loading ? (
            <div className="text-center py-4 text-slate-500">กำลังโหลดข้อมูล...</div>
          ) : (
            <>
              {groups.map((grp, gIdx) => {
                const activeCount = getActiveAccountsForGroup(grp).length;
                return (
                  <div
                    key={grp.groupIndex}
                    className={`rounded-2xl border-2 overflow-hidden ${
                      activeCount > 0
                        ? 'border-emerald-200 bg-emerald-50/15'
                        : 'border-slate-200 bg-slate-50/60'
                    }`}
                  >
                    {/* Ring Header Bar */}
                    <div className="px-5 py-3.5 bg-slate-100/90 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-col gap-1 flex-1 min-w-[240px]">
                        <div className="flex items-center gap-2">
                          <span className="bg-slate-800 text-white text-xs font-black px-2.5 py-1 rounded-lg shrink-0">
                            วงที่ {grp.groupIndex}
                          </span>
                          <input
                            type="text"
                            value={grp.groupName}
                            onChange={(e) => handleGroupNameChange(gIdx, e.target.value)}
                            className="bg-white border border-slate-300 rounded-lg px-3 py-1.5 text-sm font-bold text-slate-800 w-full max-w-md focus:ring-2 focus:ring-blue-500 outline-none"
                            placeholder={`ตั้งชื่อวงที่ ${grp.groupIndex}`}
                          />
                        </div>
                        <span className="text-[11px] font-semibold text-indigo-700 pl-1">
                          🎯 {grp.targetPlan}
                        </span>
                      </div>

                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-semibold text-slate-500">
                          Active {activeCount} บัญชี ({Math.max(1, activeCount) * 50} เครื่อง)
                        </span>
                        <button
                          type="button"
                          onClick={() => handleAddAccountToGroup(gIdx, 'active')}
                          className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold px-3 py-1.5 rounded-lg transition-colors"
                        >
                          ➕ เพิ่มบัญชี Active ในวงนี้
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAddAccountToGroup(gIdx, 'standby')}
                          className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold px-3 py-1.5 rounded-lg transition-colors"
                        >
                          🛡️ เพิ่มคีย์สำรอง (Standby)
                        </button>
                      </div>
                    </div>

                    {/* Accounts Inside Ring */}
                    <div className="p-4 space-y-4">
                      {grp.accounts.length === 0 ? (
                        <div className="bg-white border border-dashed border-slate-300 rounded-xl p-4 text-center text-xs text-slate-500">
                          ยังไม่มีบัญชีใน <strong>{grp.groupName}</strong> — รอเปิดใช้งานตามแผน หรือย้ายบัญชีจากวงอื่นมาไว้ที่นี่ได้ทันที
                        </div>
                      ) : (
                        grp.accounts.map((acc) => {
                          const isActive = acc.status !== 'standby';
                          const life = computeAccountLifecycle(acc.startDate, acc.extended6Months);
                          const selectedMoveTarget =
                            moveTargets[acc.id] ?? (grp.groupIndex < 4 ? grp.groupIndex + 1 : 1);

                          return (
                            <div
                              key={acc.id}
                              className={`rounded-xl border-2 p-4 space-y-3 transition-all ${
                                isActive
                                  ? 'bg-white border-emerald-400 shadow-xs'
                                  : 'bg-indigo-50/30 border-indigo-200'
                              }`}
                            >
                              {/* Top Action Row: Active/Standby Toggle + 1-Click Move Between Rings */}
                              <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-100">
                                <div className="flex items-center gap-2 flex-wrap">
                                  {isActive ? (
                                    <span className="inline-flex items-center gap-1.5 bg-emerald-600 text-white text-xs font-black px-3 py-1 rounded-full">
                                      <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
                                      🟢 Active (กำลังดึงไฟใช้งานอยู่)
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1.5 bg-indigo-600 text-white text-xs font-bold px-3 py-1 rounded-full">
                                      🛡️ Standby (สำรองรอสลับ 1+6 เดือน)
                                    </span>
                                  )}

                                  <button
                                    type="button"
                                    disabled={saving || testing}
                                    onClick={() =>
                                      handleToggleAccountStatus(gIdx, acc.id, isActive ? 'standby' : 'active')
                                    }
                                    className="text-xs font-bold px-2.5 py-1 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-200 text-slate-700 transition-colors disabled:opacity-50"
                                  >
                                    {isActive ? 'เปลี่ยนเป็น Standby' : '🟢 เปิดใช้งานเป็น Active ทันที'}
                                  </button>
                                </div>

                                <div className="flex items-center gap-2 flex-wrap">
                                  {/* 1-Click Move Account to Another Ring */}
                                  <div className="flex items-center gap-1 bg-slate-100 px-2 py-1 rounded-lg border border-slate-200">
                                    <span className="text-[11px] font-bold text-slate-600">📦 ย้ายไป:</span>
                                    <select
                                      value={selectedMoveTarget}
                                      onChange={(e) =>
                                        setMoveTargets((prev) => ({
                                          ...prev,
                                          [acc.id]: Number(e.target.value),
                                        }))
                                      }
                                      className="text-xs font-bold bg-white border border-slate-300 rounded px-1.5 py-0.5 text-slate-700 outline-none"
                                    >
                                      {groups
                                        .filter((other) => other.groupIndex !== grp.groupIndex)
                                        .map((other) => (
                                          <option key={other.groupIndex} value={other.groupIndex}>
                                            วงที่ {other.groupIndex}
                                          </option>
                                        ))}
                                    </select>
                                    <button
                                      type="button"
                                      disabled={saving || testing}
                                      onClick={() => handleMoveAccountToGroup(gIdx, acc.id, selectedMoveTarget)}
                                      className="text-[11px] font-bold bg-blue-600 hover:bg-blue-700 text-white px-2 py-0.5 rounded transition-colors disabled:opacity-50"
                                    >
                                      ย้ายเลย
                                    </button>
                                  </div>

                                  {acc.accessId && life.hasStartDate && (
                                    <span
                                      className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full ${
                                        life.severity === 'critical'
                                          ? 'bg-rose-100 text-rose-700'
                                          : life.severity === 'warning'
                                          ? 'bg-amber-100 text-amber-800'
                                          : 'bg-indigo-50 text-indigo-700'
                                      }`}
                                    >
                                      เหลือ {life.daysLeft} วัน (ครบ {formatThaiShortDate(life.expiryDate)})
                                    </span>
                                  )}

                                  <button
                                    type="button"
                                    disabled={saving || testing}
                                    onClick={() => handleDeleteAccount(gIdx, acc.id)}
                                    className="text-xs font-semibold text-rose-500 hover:text-rose-700 hover:bg-rose-50 px-2 py-1 rounded-lg transition-colors"
                                  >
                                    🗑️ ลบ
                                  </button>
                                </div>
                              </div>

                              {/* Assigned Locations Tag Picker */}
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-[11px] font-bold text-slate-500 mr-1">📍 สถานที่ที่รับผิดชอบ:</span>
                                {ALL_HOTEL_LOCATIONS.map((loc) => {
                                  const selected = (acc.assignedLocations || []).includes(loc);
                                  return (
                                    <button
                                      key={loc}
                                      type="button"
                                      onClick={() => handleToggleAssignedLocation(gIdx, acc.id, loc)}
                                      className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border transition-colors ${
                                        selected
                                          ? 'bg-indigo-600 text-white border-indigo-600'
                                          : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-100'
                                      }`}
                                    >
                                      {selected ? '✓ ' : '+ '}
                                      {loc}
                                    </button>
                                  );
                                })}
                              </div>

                              {/* Metadata Row */}
                              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                                <div>
                                  <label className="block text-xs font-bold text-slate-600 mb-1">
                                    ชื่อเรียก / อีเมลบัญชี
                                  </label>
                                  <input
                                    type="text"
                                    value={acc.label}
                                    onChange={(e) =>
                                      handleAccountFieldChange(gIdx, acc.id, 'label', e.target.value)
                                    }
                                    className="w-full bg-slate-50 focus:bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                                    placeholder="เช่น hotel.pms.mail@gmail.com"
                                  />
                                </div>

                                <div>
                                  <label className="block text-xs font-bold text-slate-600 mb-1">
                                    วันเริ่มสร้างโปรเจกต์ Tuya
                                  </label>
                                  <input
                                    type="date"
                                    value={acc.startDate}
                                    onChange={(e) =>
                                      handleAccountFieldChange(gIdx, acc.id, 'startDate', e.target.value)
                                    }
                                    className="w-full bg-slate-50 focus:bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                                  />
                                </div>

                                <div>
                                  <label className="block text-xs font-bold text-slate-600 mb-1">
                                    สถานะการขยายเวลา (1 → +6 เดือน)
                                  </label>
                                  <div className="flex items-center gap-1.5">
                                    <select
                                      value={life.isExtended ? 'extended' : 'trial'}
                                      onChange={(e) =>
                                        handleAccountFieldChange(
                                          gIdx,
                                          acc.id,
                                          'extended6Months',
                                          e.target.value === 'extended'
                                        )
                                      }
                                      className="w-full bg-slate-50 focus:bg-white border border-slate-300 rounded-lg px-2.5 py-2 text-xs font-semibold text-slate-700 focus:ring-2 focus:ring-blue-500 outline-none"
                                    >
                                      <option value="trial">⏳ เดือนที่ 1 (รอกดขยาย +6 เดือน)</option>
                                      <option value="extended">✅ ขยายเวลา +6 เดือนแล้ว (รวม 7 เดือน)</option>
                                    </select>

                                    {!life.isExtended && acc.accessId && (
                                      <button
                                        type="button"
                                        disabled={saving}
                                        onClick={() => handleConfirmExtended6Months(gIdx, acc.id)}
                                        className="shrink-0 bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold px-2.5 py-2 rounded-lg transition-colors"
                                      >
                                        กดขยาย +6 ด. แล้ว
                                      </button>
                                    )}
                                  </div>
                                </div>
                              </div>

                              {/* Access ID & Secret Row */}
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                <div>
                                  <label className="block text-xs font-bold text-slate-600 mb-1">
                                    Access ID / Client ID
                                  </label>
                                  <input
                                    type="text"
                                    value={acc.accessId}
                                    onChange={(e) =>
                                      handleAccountFieldChange(gIdx, acc.id, 'accessId', e.target.value)
                                    }
                                    className="w-full bg-slate-50 focus:bg-white border border-slate-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 outline-none font-mono text-sm"
                                    placeholder="ex. njqm3tmm58rwss9du733"
                                  />
                                </div>
                                <div>
                                  <label className="block text-xs font-bold text-slate-600 mb-1">
                                    Access Secret
                                  </label>
                                  <input
                                    type="text"
                                    value={acc.accessSecret}
                                    onChange={(e) =>
                                      handleAccountFieldChange(gIdx, acc.id, 'accessSecret', e.target.value)
                                    }
                                    className="w-full bg-slate-50 focus:bg-white border border-slate-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 outline-none font-mono text-sm"
                                    placeholder="ex. 4a475de4fa5a4fd5a5bb9b8720b30359"
                                  />
                                </div>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                );
              })}

              {message.text && (
                <div
                  className={`p-3 rounded-lg text-sm font-medium ${
                    message.type === 'success'
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : 'bg-red-50 text-red-700 border border-red-200'
                  }`}
                >
                  {message.text}
                </div>
              )}

              {syncResult && (
                <div
                  className={`p-3 rounded-lg text-sm font-semibold border ${
                    syncResult.type === 'success'
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : syncResult.type === 'warning'
                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                      : 'bg-rose-50 text-rose-800 border-rose-200'
                  }`}
                >
                  {syncResult.text}
                </div>
              )}

              <div className="flex flex-wrap gap-3">
                <button
                  onClick={handleSaveAll}
                  disabled={saving || testing}
                  className="w-full sm:w-auto bg-blue-600 text-white font-bold py-2.5 px-6 rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex justify-center items-center gap-2"
                >
                  {saving ? 'กำลังบันทึก...' : '💾 บันทึกผังทั้ง 4 วงและทดสอบซิงค์ทันที'}
                </button>
                <button
                  type="button"
                  onClick={runTestSync}
                  disabled={testing || saving}
                  className="w-full sm:w-auto bg-slate-800 text-white font-bold py-2.5 px-5 rounded-lg hover:bg-slate-900 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex justify-center items-center gap-2"
                >
                  {testing ? 'กำลังทดสอบเชื่อมต่อ...' : '🔄 ทดสอบและซิงค์คีย์ทันที'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Room <-> Active Tuya Account Assignment & Quick Device ID Editor */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
        <button
          type="button"
          onClick={() => setShowRoomMapper((v) => !v)}
          className="w-full px-6 py-4 bg-slate-50 hover:bg-slate-100 flex items-center justify-between gap-3 text-left transition-colors"
        >
          <div>
            <h3 className="text-base font-black text-slate-800 flex items-center gap-2">
              <span>🔀 จัดการ / ย้ายห้องและอุปกรณ์ระหว่างบัญชีที่ Active</span>
              <span className="text-xs font-bold bg-indigo-100 text-indigo-700 px-2 py-0.5 rounded-full">
                {rooms.filter((r) => r.tuya_device_id).length} / {rooms.length} ห้องมีมิเตอร์
              </span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              แก้ Tuya Device ID รายห้อง, ย้ายห้องชี้ไปบัญชี Active อื่นหลังย้ายในแอป Smart Life, หรือสั่งจับคู่บัญชีใหม่ทันที
            </p>
          </div>
          <span className="text-sm font-bold text-slate-600 shrink-0">
            {showRoomMapper ? 'ซ่อน ▲' : 'เปิดจัดการ ▼'}
          </span>
        </button>

        {showRoomMapper && (
          <div className="p-5 space-y-4 border-t border-slate-100">
            <div className="bg-blue-50 border border-blue-200 rounded-xl p-3 text-xs text-blue-900 leading-relaxed">
              💡 <strong>วิธีใช้งานให้ไม่กระทบข้อมูลย้อนหลัง:</strong>
              <br />
              1. หากต้องการ <b>ย้ายทั้งบัญชี Tuya ข้ามวง</b> (เช่น จากวง 1 → วง 3) ใช้ปุ่ม <b>📦 ย้ายไปวงที่...</b> ด้านบนได้เลย (ทำเสร็จในเว็บ 100%)
              <br />
              2. หากต้องการ <b>ย้ายตัววัดไฟบางห้องไปอยู่อีกบัญชี Tuya</b> ให้ผูก/ย้ายตัววัดไฟนั้นเข้าบัญชีปลายทางในแอป Smart Life ก่อน แล้วเลือกบัญชีปลายทาง (หรือเลือก &quot;ค้นหาอัตโนมัติ&quot;) ในตารางด้านล่างแล้วกด <b>บันทึก &amp; ซิงค์</b> — กราฟไฟเก่าและรายงานการเงินของห้องจะยังอยู่ครบทั้งหมดครับ
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {['ทั้งหมด', ...uniqueRoomLocations].map((loc) => (
                  <button
                    key={loc}
                    type="button"
                    onClick={() => setRoomLocFilter(loc)}
                    className={`px-3 py-1 rounded-lg text-xs font-bold border transition-colors ${
                      roomLocFilter === loc
                        ? 'bg-slate-800 text-white border-slate-800'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {loc}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={testing}
                onClick={async () => {
                  if (!confirm('ต้องการล้างแคชการจับคู่ทั้งหมดเพื่อให้ระบบค้นหาบัญชีเจ้าของใหม่ทุกห้องทันทีใช่หรือไม่?')) return;
                  await supabase
                    .from('system_settings')
                    .upsert({ key: 'tuya_device_key_map', value: {} }, { onConflict: 'key' });
                  setDeviceKeyMap({});
                  await runTestSync();
                }}
                className="text-xs font-bold bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 px-3 py-1.5 rounded-lg"
              >
                🔄 จับคู่บัญชีใหม่ทั้งหมด (Re-Discover)
              </button>
            </div>

            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-100 text-slate-700 font-bold border-b border-slate-200">
                  <tr>
                    <th className="py-2.5 px-3">สถานที่ / ห้อง</th>
                    <th className="py-2.5 px-3">Tuya Device ID</th>
                    <th className="py-2.5 px-3">บัญชี Active ที่ดูแล</th>
                    <th className="py-2.5 px-3 text-right">บันทึก</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredRooms.map((rm) => {
                    const devVal = editingRoomDevId[rm.id] ?? '';
                    const mappedAccId = devVal ? deviceKeyMap[devVal.trim()] || '__AUTO__' : '__AUTO__';
                    return (
                      <RoomMappingRow
                        key={rm.id}
                        room={rm}
                        devVal={devVal}
                        initialAccountId={mappedAccId}
                        activeChoices={allActiveAccountChoices}
                        busy={savingRoomId === rm.id || testing}
                        onDevChange={(v) => setEditingRoomDevId((prev) => ({ ...prev, [rm.id]: v }))}
                        onSave={(accId) => handleSaveRoomMapping(rm, accId)}
                      />
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </>
  );
}

function RoomMappingRow({
  room,
  devVal,
  initialAccountId,
  activeChoices,
  busy,
  onDevChange,
  onSave,
}: {
  room: RoomRow;
  devVal: string;
  initialAccountId: string;
  activeChoices: { groupIndex: number; groupName: string; accessId: string; label: string }[];
  busy: boolean;
  onDevChange: (val: string) => void;
  onSave: (targetAccessId: string) => void;
}) {
  const [selectedAcc, setSelectedAcc] = useState<string>(initialAccountId);

  useEffect(() => {
    setSelectedAcc(initialAccountId);
  }, [initialAccountId]);

  const isDirty = devVal.trim() !== (room.tuya_device_id || '') || selectedAcc !== initialAccountId;

  return (
    <tr className="hover:bg-slate-50/70">
      <td className="py-2 px-3 whitespace-nowrap">
        <span className="text-[10px] font-bold text-slate-400 mr-1.5">{room.location || '-'}</span>
        <span className="font-black text-slate-800">{room.room_no}</span>
      </td>
      <td className="py-2 px-3 min-w-[200px]">
        <input
          type="text"
          value={devVal}
          onChange={(e) => onDevChange(e.target.value)}
          placeholder="ยังไม่ได้ผูก Device ID"
          className="w-full font-mono text-xs border border-slate-200 rounded-md px-2 py-1 focus:ring-2 focus:ring-blue-400 outline-none bg-white"
        />
      </td>
      <td className="py-2 px-3 min-w-[210px]">
        <select
          value={selectedAcc}
          onChange={(e) => setSelectedAcc(e.target.value)}
          disabled={!devVal.trim()}
          className="w-full text-xs border border-slate-200 rounded-md px-2 py-1 bg-white text-slate-700 disabled:bg-slate-50 disabled:text-slate-400 outline-none"
        >
          <option value="__AUTO__">🔄 ค้นหาอัตโนมัติ (Auto-Discovery)</option>
          {activeChoices.map((ch) => (
            <option key={ch.accessId} value={ch.accessId}>
              วง {ch.groupIndex} • {ch.label} ({ch.accessId.slice(0, 6)}...)
            </option>
          ))}
        </select>
      </td>
      <td className="py-2 px-3 text-right whitespace-nowrap">
        <button
          type="button"
          disabled={busy || !isDirty}
          onClick={() => onSave(selectedAcc)}
          className="px-2.5 py-1 rounded-md text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white disabled:bg-slate-200 disabled:text-slate-400 transition-colors"
        >
          {busy ? '...' : 'บันทึก & ซิงค์'}
        </button>
      </td>
    </tr>
  );
}
