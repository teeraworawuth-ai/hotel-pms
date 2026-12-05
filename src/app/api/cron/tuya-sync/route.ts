import { NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import {
  TUYA_ONLINE_CHECK_INTERVAL_MINUTES,
  TuyaQuotaByAccountMap,
  getActiveAccountsForGroup,
  getStandbyAccountsForGroup,
  normalizeTuyaGroups,
} from '@/lib/tuyaAccounts';
const { TuyaContext } = require('@tuya/tuya-connector-nodejs');

const PERMISSION_ERROR_CODES = new Set([1106, 1010, 1011, 28841002, 28841001, 2406]);
const CHUNK_SIZE = 20;

type KeyEntry = {
  keyIndex: number; // groupIndex (1..4)
  accessId: string;
  accessIdPrefix: string;
  label: string;
  isPrimary: boolean;
  ctx: any;
};

type KeyErrorInfo = {
  keyIndex: number;
  accessIdPrefix: string;
  code: any;
  msg: string;
};

/**
 * ดึงรายการ device_id ทั้งหมดที่อยู่ใต้บัญชี Tuya นี้ผ่าน /v2.0/cloud/thing/device
 * พร้อมเช็คสิทธิ์จริงของบัญชี (แยกแยะระหว่าง "คีย์หมดอายุจริง" กับ "ส่ง device_id ข้ามบัญชี")
 */
async function discoverAccountDevices(entry: KeyEntry): Promise<{
  ok: boolean;
  deviceIds: string[];
  onlineById: Record<string, boolean>;
  apiCalls: number;
  error?: KeyErrorInfo;
}> {
  const deviceIds: string[] = [];
  const onlineById: Record<string, boolean> = {};
  let apiCalls = 0;
  let lastId = '';

  for (let page = 0; page < 15; page++) {
    apiCalls++;
    const queryPath = lastId
      ? `/v2.0/cloud/thing/device?page_size=20&last_id=${encodeURIComponent(lastId)}`
      : '/v2.0/cloud/thing/device?page_size=20';

    try {
      const resp = await entry.ctx.request({ method: 'GET', path: queryPath });
      if (!resp?.success) {
        return {
          ok: false,
          deviceIds,
          onlineById,
          apiCalls,
          error: {
            keyIndex: entry.keyIndex,
            accessIdPrefix: entry.accessIdPrefix,
            code: resp?.code ?? 'API_ERROR',
            msg: resp?.msg || 'Tuya API returned success=false',
          },
        };
      }

      const list = Array.isArray(resp.result)
        ? resp.result
        : Array.isArray(resp.result?.list)
        ? resp.result.list
        : [];

      for (const dev of list) {
        if (dev?.id) {
          deviceIds.push(dev.id);
          if (typeof dev.isOnline === 'boolean') {
            onlineById[dev.id] = dev.isOnline;
          } else if (typeof dev.online === 'boolean') {
            onlineById[dev.id] = dev.online;
          }
        }
      }

      if (list.length < 20) break;
      lastId = list[list.length - 1]?.id || '';
      if (!lastId) break;
    } catch (err: any) {
      return {
        ok: false,
        deviceIds,
        onlineById,
        apiCalls,
        error: {
          keyIndex: entry.keyIndex,
          accessIdPrefix: entry.accessIdPrefix,
          code: 'NETWORK_ERROR',
          msg: err?.message || String(err),
        },
      };
    }
  }

  return { ok: true, deviceIds, onlineById, apiCalls };
}

export async function GET(request: Request) {
  const reqUrl = new URL(request.url);
  const forceSync = reqUrl.searchParams.get('force') === '1';

  // 1. โหลดการตั้งค่าที่เกี่ยวข้องทั้งหมดในคำสั่งเดียว
  const { data: settingsRows } = await supabase
    .from('system_settings')
    .select('key, value')
    .in('key', [
      'last_tuya_sync_time',
      'last_tuya_online_check_at',
      'tuya_sync_status',
      'tuya_api_keys',
      'tuya_device_key_map',
      'tuya_device_online_map',
      'tuya_api_quota',
      'tuya_api_quota_by_account',
    ]);

  const getSetting = (k: string) => settingsRows?.find((r) => r.key === k)?.value;

  const lastSyncVal = getSetting('last_tuya_sync_time');
  if (!forceSync && lastSyncVal) {
    const lastSync = new Date(lastSyncVal);
    const now = new Date();
    const diffMins = (now.getTime() - lastSync.getTime()) / 60000;

    if (diffMins < 4.5) {
      console.log('Skipping sync: ' + diffMins + ' mins since last sync');
      return NextResponse.json({ message: 'Skipped - Rate Limited to 5 mins', api_calls_used: 0 });
    }
  }

  const checkedAtIso = new Date().toISOString();
  await supabase.from('system_settings').upsert({ key: 'last_tuya_sync_time', value: checkedAtIso }, { onConflict: 'key' });

  const prevStatus = getSetting('tuya_sync_status');
  const prevLastSuccessAt: string | null = prevStatus?.last_success_at || null;
  const prevOnlineMap: Record<string, { online: boolean; checked_at: string }> =
    getSetting('tuya_device_online_map') && typeof getSetting('tuya_device_online_map') === 'object'
      ? { ...getSetting('tuya_device_online_map') }
      : {};

  // รอบเช็คสถานะออนไลน์จริง (/v1.0/iot-03/devices): ทุก 7 นาที 30 วินาที (หรือเมื่อกด force=1)
  // ช่วยลดการใช้โควตา API ลง ~33% เมื่อเข้าใกล้ 50 เครื่อง/บัญชี โดยไม่กระทบการเก็บค่าไฟทุก 5 นาที (energy_logs)
  const lastOnlineCheckVal = getSetting('last_tuya_online_check_at');
  const minsSinceOnlineCheck = lastOnlineCheckVal
    ? (Date.now() - new Date(lastOnlineCheckVal).getTime()) / 60000
    : Infinity;
  const shouldRefreshOnlineStatus =
    forceSync || !lastOnlineCheckVal || minsSinceOnlineCheck >= TUYA_ONLINE_CHECK_INTERVAL_MINUTES;

  try {
    const keyEntries: KeyEntry[] = [];
    const tuyaSettingsVal = getSetting('tuya_api_keys');
    const normalizedGroups = normalizeTuyaGroups(tuyaSettingsVal);
    const seenIds = new Set<string>();

    // 1) เพิ่ม "บัญชี Active ทั้งหมด" จากทุกวง (รองรับหลายบัญชีทำงานพร้อมกันในวงเดียว เช่น วง 1 มี 2 บัญชี = 100 เครื่อง)
    normalizedGroups.forEach((grp) => {
      getActiveAccountsForGroup(grp).forEach((acc) => {
        if (acc.accessId && acc.accessSecret && !seenIds.has(acc.accessId)) {
          seenIds.add(acc.accessId);
          keyEntries.push({
            keyIndex: grp.groupIndex,
            accessId: acc.accessId,
            accessIdPrefix: acc.accessId.slice(0, 6),
            label: acc.label || grp.groupName,
            isPrimary: true,
            ctx: new TuyaContext({
              baseUrl: 'https://openapi-sg.iotbing.com',
              accessKey: acc.accessId,
              secretKey: acc.accessSecret,
            }),
          });
        }
      });
    });

    // 2) เพิ่ม "บัญชี Standby" จากทุกวงต่อท้าย (ใช้เฉพาะตอนคีย์หลักหมดอายุ/ล้มเหลว)
    normalizedGroups.forEach((grp) => {
      getStandbyAccountsForGroup(grp).forEach((acc) => {
        if (acc.accessId && acc.accessSecret && !seenIds.has(acc.accessId)) {
          seenIds.add(acc.accessId);
          keyEntries.push({
            keyIndex: grp.groupIndex,
            accessId: acc.accessId,
            accessIdPrefix: acc.accessId.slice(0, 6),
            label: acc.label || grp.groupName,
            isPrimary: false,
            ctx: new TuyaContext({
              baseUrl: 'https://openapi-sg.iotbing.com',
              accessKey: acc.accessId,
              secretKey: acc.accessSecret,
            }),
          });
        }
      });
    });

    if (keyEntries.length === 0) {
      if (process.env.TUYA_ACCESS_ID && process.env.TUYA_ACCESS_SECRET) {
        const accessId = process.env.TUYA_ACCESS_ID.trim();
        keyEntries.push({
          keyIndex: 1,
          accessId,
          accessIdPrefix: accessId.slice(0, 6),
          label: 'ENV',
          isPrimary: true,
          ctx: new TuyaContext({
            baseUrl: 'https://openapi-sg.iotbing.com',
            accessKey: accessId,
            secretKey: process.env.TUYA_ACCESS_SECRET.trim(),
          }),
        });
      } else {
        await supabase.from('system_settings').upsert({
          key: 'tuya_sync_status',
          value: {
            ok: false,
            checked_at: checkedAtIso,
            last_success_at: prevLastSuccessAt,
            error_code: 'NO_KEYS',
            error_msg: 'ยังไม่ได้ตั้งค่า Tuya API Keys',
            is_permission_error: true,
            processed_devices: 0,
            failed_count: 0,
            active_key_indices: [],
            failed_key_errors: [],
            auto_switched_from_keys: [],
          },
        }, { onConflict: 'key' });
        return NextResponse.json({ error: 'Missing Tuya credentials.' }, { status: 400 });
      }
    }

    const entryByAccessId = new Map<string, KeyEntry>();
    keyEntries.forEach((e) => entryByAccessId.set(e.accessId, e));

    const { data: rooms, error: dbError } = await supabase
      .from('rooms')
      .select('id, room_no, tuya_device_id')
      .not('tuya_device_id', 'is', null)
      .neq('tuya_device_id', '');

    if (dbError) throw dbError;
    if (!rooms || rooms.length === 0) return NextResponse.json({ message: 'No devices to sync.' });

    const uniqueDeviceIds: string[] = Array.from(
      new Set(rooms.map((r) => String(r.tuya_device_id || '').trim()).filter(Boolean))
    );

    const savedMapRaw = getSetting('tuya_device_key_map');
    const deviceKeyMap: Record<string, string> =
      savedMapRaw && typeof savedMapRaw === 'object' ? { ...savedMapRaw } : {};
    let deviceKeyMapDirty = false;

    const tuyaDataByDeviceId = new Map<string, any>();
    const deviceOnlineByTuyaId: Record<string, boolean> = {};
    const failedDevices: { id: string; error: string }[] = [];
    const activeGroupSet = new Set<number>();
    const activeAccessIdSet = new Set<string>();
    const failedKeyMap = new Map<string, KeyErrorInfo>();
    let apiCallsMade = 0;
    const apiCallsByAccessId: Record<string, number> = {};
    const recordCalls = (accessId: string, count = 1) => {
      apiCallsMade += count;
      apiCallsByAccessId[accessId] = (apiCallsByAccessId[accessId] || 0) + count;
    };

    let didRefreshOnlineThisRun = false;

    const fetchGroupedBatch = async (
      entry: KeyEntry,
      ids: string[]
    ): Promise<{ ok: boolean; unreturned: string[]; err?: KeyErrorInfo }> => {
      const unreturned: string[] = [];
      for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
        const chunk = ids.slice(i, i + CHUNK_SIZE);
        try {
          recordCalls(entry.accessId, 1);
          const response = await entry.ctx.request({
            method: 'GET',
            path: '/v1.0/iot-03/devices/status?device_ids=' + chunk.join(','),
          });

          if (response?.success && Array.isArray(response.result)) {
            activeGroupSet.add(entry.keyIndex);
            activeAccessIdSet.add(entry.accessId);
            const returnedSet = new Set<string>();
            for (const item of response.result) {
              if (item?.id) {
                tuyaDataByDeviceId.set(item.id, item);
                returnedSet.add(item.id);
              }
            }
            const matchedIds = chunk.filter((id) => returnedSet.has(id));
            chunk.forEach((id) => {
              if (!returnedSet.has(id)) unreturned.push(id);
            });

            // เช็คสถานะออนไลน์จริงทุก 7 นาที 30 วินาที (หรือเมื่อกด force=1)
            if (matchedIds.length > 0 && shouldRefreshOnlineStatus) {
              try {
                recordCalls(entry.accessId, 1);
                const infoResp = await entry.ctx.request({
                  method: 'GET',
                  path: '/v1.0/iot-03/devices?device_ids=' + matchedIds.join(','),
                });
                const infoList = Array.isArray(infoResp?.result?.list)
                  ? infoResp.result.list
                  : Array.isArray(infoResp?.result)
                  ? infoResp.result
                  : [];
                if (infoList.length > 0) didRefreshOnlineThisRun = true;
                infoList.forEach((dev: any) => {
                  if (dev?.id && typeof dev.online === 'boolean') {
                    deviceOnlineByTuyaId[dev.id] = dev.online;
                  }
                });
              } catch {}
            }
          } else {
            return {
              ok: false,
              unreturned: ids.slice(i),
              err: {
                keyIndex: entry.keyIndex,
                accessIdPrefix: entry.accessIdPrefix,
                code: response?.code ?? 'API_ERROR',
                msg: response?.msg || 'Tuya API returned success=false',
              },
            };
          }
        } catch (err: any) {
          return {
            ok: false,
            unreturned: ids.slice(i),
            err: {
              keyIndex: entry.keyIndex,
              accessIdPrefix: entry.accessIdPrefix,
              code: 'NETWORK_ERROR',
              msg: err?.message || String(err),
            },
          };
        }
      }
      return { ok: true, unreturned };
    };

    // ขั้นที่ 1: จัดกลุ่มอุปกรณ์ที่รู้จักบัญชีเจ้าของ (และบัญชีนั้นยังเป็น Active)
    const groupedByAccessId = new Map<string, string[]>();
    const unmappedIds: string[] = [];

    for (const devId of uniqueDeviceIds) {
      const mappedAccessId = deviceKeyMap[devId];
      const mappedEntry = mappedAccessId ? entryByAccessId.get(mappedAccessId) : undefined;
      if (mappedAccessId && mappedEntry && mappedEntry.isPrimary) {
        if (!groupedByAccessId.has(mappedAccessId)) groupedByAccessId.set(mappedAccessId, []);
        groupedByAccessId.get(mappedAccessId)!.push(devId);
      } else {
        unmappedIds.push(devId);
      }
    }

    // ขั้นที่ 2: ยิงดึงข้อมูลแยกตามบัญชีเจ้าของ (Batch ทีละ 20)
    const needsDiscoveryIds = new Set<string>(unmappedIds);

    for (const [accessId, ids] of groupedByAccessId.entries()) {
      const entry = entryByAccessId.get(accessId)!;
      const res = await fetchGroupedBatch(entry, ids);
      if (!res.ok) {
        res.unreturned.forEach((id) => needsDiscoveryIds.add(id));
      } else {
        res.unreturned.forEach((id) => needsDiscoveryIds.add(id));
      }
    }

    // ขั้นที่ 3: Auto-Discovery (ทำงานเมื่อมีห้องใหม่ / ย้ายบัญชี / เปลี่ยนคีย์ / มี batch ล้มเหลว)
    if (needsDiscoveryIds.size > 0) {
      const discoveredByAccessId = new Map<string, Set<string>>();
      const primaryEntries = keyEntries.filter((e) => e.isPrimary);
      const standbyEntries = keyEntries.filter((e) => !e.isPrimary);

      const runDiscoveryList = async (list: KeyEntry[]) => {
        for (const entry of list) {
          const disc = await discoverAccountDevices(entry);
          recordCalls(entry.accessId, disc.apiCalls);
          if (disc.ok) {
            discoveredByAccessId.set(entry.accessId, new Set(disc.deviceIds));
            Object.entries(disc.onlineById).forEach(([devId, isOn]) => {
              if (deviceOnlineByTuyaId[devId] === undefined) {
                deviceOnlineByTuyaId[devId] = isOn;
                didRefreshOnlineThisRun = true;
              }
            });
          } else if (disc.error && entry.isPrimary) {
            failedKeyMap.set(entry.accessId, disc.error);
          }
        }
      };

      await runDiscoveryList(primaryEntries);

      const hasUnmatchedAfterPrimary = Array.from(needsDiscoveryIds).some((devId) => {
        for (const entry of primaryEntries) {
          if (discoveredByAccessId.get(entry.accessId)?.has(devId)) return false;
        }
        return true;
      });

      if (hasUnmatchedAfterPrimary && standbyEntries.length > 0) {
        await runDiscoveryList(standbyEntries);
      }

      const retryGroups = new Map<string, string[]>();
      const stillUnknownIds: string[] = [];

      for (const devId of Array.from(needsDiscoveryIds)) {
        let matchedEntry: KeyEntry | null = null;
        for (const entry of keyEntries) {
          const ownSet = discoveredByAccessId.get(entry.accessId);
          if (ownSet && ownSet.has(devId)) {
            matchedEntry = entry;
            break;
          }
        }
        if (matchedEntry) {
          if (deviceKeyMap[devId] !== matchedEntry.accessId) {
            deviceKeyMap[devId] = matchedEntry.accessId;
            deviceKeyMapDirty = true;
          }
          if (!retryGroups.has(matchedEntry.accessId)) retryGroups.set(matchedEntry.accessId, []);
          retryGroups.get(matchedEntry.accessId)!.push(devId);
        } else {
          stillUnknownIds.push(devId);
        }
      }

      for (const [accessId, ids] of retryGroups.entries()) {
        const entry = entryByAccessId.get(accessId)!;
        const res = await fetchGroupedBatch(entry, ids);
        if (!res.ok && res.err) {
          failedKeyMap.set(entry.accessId, res.err);
          res.unreturned.forEach((id) =>
            failedDevices.push({ id, error: `code ${res.err!.code}: ${res.err!.msg}` })
          );
        }
      }

      for (const devId of stillUnknownIds) {
        let resolved = false;
        let lastErr = 'Device not found in any configured Tuya account';
        for (const entry of keyEntries) {
          if (failedKeyMap.has(entry.accessId)) continue;
          try {
            recordCalls(entry.accessId, 1);
            const singleResp = await entry.ctx.request({
              method: 'GET',
              path: '/v1.0/iot-03/devices/status?device_ids=' + devId,
            });
            if (singleResp?.success && Array.isArray(singleResp.result) && singleResp.result.length > 0) {
              activeGroupSet.add(entry.keyIndex);
              activeAccessIdSet.add(entry.accessId);
              tuyaDataByDeviceId.set(devId, singleResp.result[0]);
              deviceKeyMap[devId] = entry.accessId;
              deviceKeyMapDirty = true;
              resolved = true;
              break;
            } else if (singleResp && !singleResp.success) {
              lastErr = `code ${singleResp.code}: ${singleResp.msg}`;
            }
          } catch (e: any) {
            lastErr = e?.message || String(e);
          }
        }
        if (!resolved) {
          if (deviceKeyMap[devId]) {
            delete deviceKeyMap[devId];
            deviceKeyMapDirty = true;
          }
          failedDevices.push({ id: devId, error: lastErr });
        }
      }
    }

    if (deviceKeyMapDirty) {
      await supabase.from('system_settings').upsert(
        { key: 'tuya_device_key_map', value: deviceKeyMap },
        { onConflict: 'key' }
      );
    }

    const tuyaData = Array.from(tuyaDataByDeviceId.values());
    const failedKeyErrors = Array.from(failedKeyMap.values());
    const activeKeyIndices = Array.from(activeGroupSet).sort((a, b) => a - b);
    const primaryError = failedKeyErrors[0] || null;
    const isPermissionError = failedKeyErrors.some(
      (e) => PERMISSION_ERROR_CODES.has(Number(e.code)) || String(e.msg || '').toLowerCase().includes('permission')
    );

    // บันทึกโควตาแยกตามแต่ละบัญชีเป็นแหล่งความจริงหลัก (Single Source of Truth) แล้วซิงค์ยอดรวมไปยัง tuya_api_quota ให้ตรงกันเสมอ
    const updateQuotas = async () => {
      if (apiCallsMade <= 0) return;
      const now = new Date();
      const globalQuotaRaw = getSetting('tuya_api_quota');
      const defaultResetIso = globalQuotaRaw?.last_reset_date || now.toISOString();

      // แผนที่วันเริ่มบัญชี เพื่อกำหนดวันตัดรอบเริ่มต้นแยกตามแต่ละบัญชี (เช่น บัญชี 1 วันที่ 13 / บัญชี 2 วันที่ 25)
      const startDateByAccessId = new Map<string, string>();
      const activePrimaryAccessIds = new Set<string>();
      normalizedGroups.forEach((grp) => {
        grp.accounts.forEach((acc) => {
          if (acc.accessId && acc.startDate) {
            startDateByAccessId.set(acc.accessId, acc.startDate);
          }
          if (acc.accessId && acc.status !== 'standby') {
            activePrimaryAccessIds.add(acc.accessId);
          }
        });
      });

      const computeCycleAnchor = (dayOfMonth: number): Date => {
        const clampedDay = Math.max(1, Math.min(31, dayOfMonth));
        const y = now.getFullYear();
        const m = now.getMonth();
        const maxDayThisMonth = new Date(y, m + 1, 0).getDate();
        const thisMonthAnchor = new Date(y, m, Math.min(clampedDay, maxDayThisMonth), 0, 0, 0, 0);
        if (now.getTime() >= thisMonthAnchor.getTime()) return thisMonthAnchor;
        const prevMonthMax = new Date(y, m, 0).getDate();
        return new Date(y, m - 1, Math.min(clampedDay, prevMonthMax), 0, 0, 0, 0);
      };

      const nextCalendarMonth = (d: Date): Date => {
        const y = d.getFullYear();
        const m = d.getMonth() + 1;
        const maxDay = new Date(y, m + 1, 0).getDate();
        return new Date(y, m, Math.min(d.getDate(), maxDay), 0, 0, 0, 0);
      };

      // 1) โควตาแยกรายบัญชี (tuya_api_quota_by_account)
      const prevByAccRaw = getSetting('tuya_api_quota_by_account');
      const byAcc: TuyaQuotaByAccountMap =
        prevByAccRaw && typeof prevByAccRaw === 'object' ? { ...prevByAccRaw } : {};

      Object.entries(apiCallsByAccessId).forEach(([accId, count]) => {
        if (!accId || count <= 0) return;
        const existing = byAcc[accId];
        let baseResetIso = existing?.last_reset_date;
        if (!baseResetIso) {
          const accStart = startDateByAccessId.get(accId);
          if (accStart && /^\d{4}-\d{2}-\d{2}$/.test(accStart)) {
            const dayNum = Number(accStart.slice(8, 10));
            baseResetIso = computeCycleAnchor(dayNum).toISOString();
          } else {
            baseResetIso = defaultResetIso;
          }
        }
        const lastReset = new Date(baseResetIso);
        const nextReset = nextCalendarMonth(lastReset);
        if (now.getTime() >= nextReset.getTime()) {
          const freshAnchor = computeCycleAnchor(lastReset.getDate());
          byAcc[accId] = {
            calls_used_this_month: count,
            last_reset_date: freshAnchor.toISOString(),
            last_call_at: checkedAtIso,
          };
        } else {
          byAcc[accId] = {
            calls_used_this_month: (Number(existing?.calls_used_this_month) || 0) + count,
            last_reset_date: baseResetIso,
            last_call_at: checkedAtIso,
          };
        }
      });

      await supabase.from('system_settings').upsert(
        { key: 'tuya_api_quota_by_account', value: byAcc },
        { onConflict: 'key' }
      );

      // 2) ซิงค์โควตารวม (tuya_api_quota) ให้เท่ากับผลรวมของทุกบัญชี Active เสมอ เพื่อไม่ให้ตัวเลขขัดแย้งกัน
      const activeIdsToSum =
        activePrimaryAccessIds.size > 0
          ? Array.from(activePrimaryAccessIds)
          : Object.keys(byAcc);
      const syncedTotalUsed = activeIdsToSum.reduce(
        (sum, id) => sum + (Number(byAcc[id]?.calls_used_this_month) || 0),
        0
      );

      const updatedGlobal = {
        ...(globalQuotaRaw && typeof globalQuotaRaw === 'object' ? globalQuotaRaw : {}),
        calls_used_this_month: syncedTotalUsed,
        last_reset_date: defaultResetIso,
      };
      await supabase.from('system_settings').upsert(
        { key: 'tuya_api_quota', value: updatedGlobal },
        { onConflict: 'key' }
      );
    };

    if (tuyaData.length === 0 && (failedDevices.length > 0 || failedKeyErrors.length > 0)) {
      await Promise.all([
        updateQuotas(),
        supabase.from('system_settings').upsert({
          key: 'tuya_sync_status',
          value: {
            ok: false,
            checked_at: checkedAtIso,
            last_success_at: prevLastSuccessAt,
            error_code: primaryError?.code ?? 'SYNC_FAILED',
            error_msg: primaryError?.msg || failedDevices[0]?.error || 'All devices failed to sync',
            is_permission_error: isPermissionError,
            processed_devices: 0,
            failed_count: failedDevices.length,
            active_key_indices: [],
            active_access_ids: [],
            failed_key_errors: failedKeyErrors,
            auto_switched_from_keys: [],
            online_check_interval_mins: TUYA_ONLINE_CHECK_INTERVAL_MINUTES,
          },
        }, { onConflict: 'key' }),
      ]);

      return NextResponse.json(
        {
          error: 'All devices failed to sync',
          error_code: primaryError?.code ?? null,
          error_msg: primaryError?.msg ?? null,
          is_permission_error: isPermissionError,
          failed_key_errors: failedKeyErrors,
          failed_devices: failedDevices,
        },
        { status: 500 }
      );
    }

    const logs: { room_id: any; wattage: number; online: boolean }[] = [];
    const onlineMapUpdates: Record<string, { online: boolean; checked_at: string }> = { ...prevOnlineMap };

    for (const room of rooms) {
      const devId = String(room.tuya_device_id || '').trim();
      const device = tuyaDataByDeviceId.get(devId);
      if (!device) continue;

      const powerStatus = device.status?.find((s: any) => s.code === 'cur_power');
      let wattage: number | null = null;
      if (powerStatus && powerStatus.value !== undefined) {
        wattage = Number(powerStatus.value) / 10;
      } else {
        const anyPower = device.status?.find((s: any) => s.code.includes('power') || s.code.includes('watt'));
        if (anyPower && anyPower.value !== undefined) wattage = Number(anyPower.value) / 10;
      }

      // หากในรอบนี้ไม่ได้ยิงเช็ค /devices (ยังไม่ครบ 7.5 นาที) ให้ใช้สถานะออนไลน์ล่าสุดที่แคชไว้ (หรือ true หากยังไม่เคยมี)
      let realOnline = true;
      if (typeof deviceOnlineByTuyaId[devId] === 'boolean') {
        realOnline = deviceOnlineByTuyaId[devId];
        onlineMapUpdates[room.id] = { online: realOnline, checked_at: checkedAtIso };
      } else if (prevOnlineMap[room.id] && typeof prevOnlineMap[room.id].online === 'boolean') {
        realOnline = prevOnlineMap[room.id].online;
      } else {
        onlineMapUpdates[room.id] = { online: true, checked_at: checkedAtIso };
      }

      if (wattage !== null) {
        logs.push({ room_id: room.id, wattage: realOnline ? wattage : 0, online: realOnline });
      }
    }

    if (logs.length > 0) {
      const nowIso = new Date().toISOString();
      const onlineLogs = logs.filter((l) => l.online);
      if (onlineLogs.length > 0) {
        await supabase.from('energy_logs').insert(onlineLogs.map(({ room_id, wattage }) => ({ room_id, wattage })));
      }
      await Promise.all(
        logs.map((log) =>
          supabase.from('rooms').update({
            ...(log.online ? { last_active_at: nowIso } : {}),
            latest_wattage: log.wattage,
          }).eq('id', log.room_id)
        )
      );
    }

    const autoSwitchedFromKeys = Array.from(
      new Set(
        failedKeyErrors
          .filter((e) => !activeAccessIdSet.has(e.accessIdPrefix))
          .map((e) => e.keyIndex)
      )
    );

    const statusWrites: PromiseLike<any>[] = [
      supabase.from('system_settings').upsert({
        key: 'tuya_device_online_map',
        value: onlineMapUpdates,
      }, { onConflict: 'key' }),
      supabase.from('system_settings').upsert({
        key: 'tuya_sync_status',
        value: {
          ok: true,
          checked_at: checkedAtIso,
          last_success_at: checkedAtIso,
          last_online_check_at: didRefreshOnlineThisRun ? checkedAtIso : lastOnlineCheckVal || checkedAtIso,
          online_check_interval_mins: TUYA_ONLINE_CHECK_INTERVAL_MINUTES,
          error_code: autoSwitchedFromKeys.length > 0 ? primaryError?.code ?? null : null,
          error_msg: autoSwitchedFromKeys.length > 0 ? primaryError?.msg ?? null : null,
          is_permission_error: autoSwitchedFromKeys.length > 0 ? isPermissionError : false,
          processed_devices: logs.length,
          failed_count: failedDevices.length,
          active_key_indices: activeKeyIndices,
          active_access_ids: Array.from(activeAccessIdSet),
          failed_key_errors: failedKeyErrors,
          auto_switched_from_keys: autoSwitchedFromKeys,
        },
      }, { onConflict: 'key' }),
      updateQuotas(),
    ];

    if (didRefreshOnlineThisRun) {
      statusWrites.push(
        supabase.from('system_settings').upsert({
          key: 'last_tuya_online_check_at',
          value: checkedAtIso,
        }, { onConflict: 'key' })
      );
    }

    await Promise.all(statusWrites);

    // Auto-retention cleanup: remove energy_logs older than 45 days (at most once every 24h)
    try {
      const { data: lastCleanData } = await supabase.from('system_settings').select('value').eq('key', 'last_energy_logs_cleanup').maybeSingle();
      const lastCleanTime = lastCleanData?.value ? new Date(String(lastCleanData.value)).getTime() : 0;
      if (Date.now() - lastCleanTime > 24 * 3600 * 1000) {
        const cutoff45d = new Date(Date.now() - 45 * 24 * 3600 * 1000).toISOString();
        await supabase.from('energy_logs').delete().lt('recorded_at', cutoff45d);
        await supabase.from('system_settings').upsert({ key: 'last_energy_logs_cleanup', value: new Date().toISOString() }, { onConflict: 'key' });
      }
    } catch (cleanErr) {
      console.error('Energy log retention cleanup error:', cleanErr);
    }

    return NextResponse.json({
      success: true,
      processed_devices: logs.length,
      api_calls_used: apiCallsMade,
      api_calls_by_account: apiCallsByAccessId,
      online_refreshed: didRefreshOnlineThisRun,
      online_check_interval_mins: TUYA_ONLINE_CHECK_INTERVAL_MINUTES,
      active_key_indices: activeKeyIndices,
      active_access_ids: Array.from(activeAccessIdSet),
      auto_switched_from_keys: autoSwitchedFromKeys,
      failed_devices: failedDevices,
      data: tuyaData,
    });
  } catch (error: any) {
    console.error('Cron Error:', error);
    await supabase.from('system_settings').upsert({
      key: 'tuya_sync_status',
      value: {
        ok: false,
        checked_at: checkedAtIso,
        last_success_at: prevLastSuccessAt,
        error_code: 'INTERNAL_ERROR',
        error_msg: error?.message || 'Internal Server Error',
        is_permission_error: false,
        processed_devices: 0,
        failed_count: 0,
        active_key_indices: [],
        failed_key_errors: [],
        auto_switched_from_keys: [],
      },
    }, { onConflict: 'key' });
    return NextResponse.json(
      { error: 'Internal Server Error', message: error.message },
      { status: 500 }
    );
  }
}
