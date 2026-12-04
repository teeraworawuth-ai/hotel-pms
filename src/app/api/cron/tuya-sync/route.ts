import { NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { getActiveAccountForGroup, normalizeTuyaGroups } from '@/lib/tuyaAccounts';
const { TuyaContext } = require('@tuya/tuya-connector-nodejs');

const PERMISSION_ERROR_CODES = new Set([1106, 1010, 1011, 28841002, 28841001, 2406]);
const CHUNK_SIZE = 20;

type KeyEntry = {
  keyIndex: number;
  accessId: string;
  accessIdPrefix: string;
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

  // 1. Rate Limiting Check (Prevent calls more frequent than 4.5 minutes unless ?force=1)
  const { data: settingsRows } = await supabase
    .from('system_settings')
    .select('key, value')
    .in('key', ['last_tuya_sync_time', 'tuya_sync_status', 'tuya_api_keys', 'tuya_device_key_map']);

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

  try {
    const keyEntries: KeyEntry[] = [];
    const tuyaSettingsVal = getSetting('tuya_api_keys');

    const normalizedGroups = normalizeTuyaGroups(tuyaSettingsVal);
    const seenIds = new Set<string>();

    // 1) เพิ่ม "บัญชีหลักที่เลือกใช้งานอยู่" ของแต่ละวงก่อนเสมอ (isPrimary = true)
    normalizedGroups.forEach((grp) => {
      const activeAcc = getActiveAccountForGroup(grp);
      if (activeAcc?.accessId && activeAcc?.accessSecret && !seenIds.has(activeAcc.accessId)) {
        seenIds.add(activeAcc.accessId);
        keyEntries.push({
          keyIndex: grp.groupIndex,
          accessId: activeAcc.accessId,
          accessIdPrefix: activeAcc.accessId.slice(0, 6),
          isPrimary: true,
          ctx: new TuyaContext({
            baseUrl: 'https://openapi-sg.iotbing.com',
            accessKey: activeAcc.accessId,
            secretKey: activeAcc.accessSecret,
          }),
        });
      }
    });

    // 2) เพิ่ม "บัญชีสำรองทั้งหมดภายในวงเดียวกัน" ต่อท้าย (isPrimary = false — ใช้เฉพาะตอนคีย์หลักล้มเหลวหรือตกหล่น)
    normalizedGroups.forEach((grp) => {
      grp.accounts.forEach((acc) => {
        if (acc.accessId && acc.accessSecret && !seenIds.has(acc.accessId)) {
          seenIds.add(acc.accessId);
          keyEntries.push({
            keyIndex: grp.groupIndex,
            accessId: acc.accessId,
            accessIdPrefix: acc.accessId.slice(0, 6),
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

    // โหลดแผนที่จับคู่ device_id -> accessId เพื่อแยกกลุ่มยิง API ตามบัญชีเจ้าของ (ป้องกันส่งข้ามบัญชีแล้ว Tuya ตีกลับ 1106 ทั้งชุด)
    const savedMapRaw = getSetting('tuya_device_key_map');
    const deviceKeyMap: Record<string, string> =
      savedMapRaw && typeof savedMapRaw === 'object' ? { ...savedMapRaw } : {};
    let deviceKeyMapDirty = false;

    const tuyaDataByDeviceId = new Map<string, any>();
    const deviceOnlineByTuyaId: Record<string, boolean> = {};
    const failedDevices: { id: string; error: string }[] = [];
    const activeKeySet = new Set<number>();
    const failedKeyMap = new Map<number, KeyErrorInfo>();
    let apiCallsMade = 0;

    // ฟังก์ชันช่วยดึงสถานะ + ออนไลน์จริงสำหรับชุด device_id ที่อยู่ใต้บัญชีเดียวกัน
    const fetchGroupedBatch = async (entry: KeyEntry, ids: string[]): Promise<{ ok: boolean; unreturned: string[]; err?: KeyErrorInfo }> => {
      const unreturned: string[] = [];
      for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
        const chunk = ids.slice(i, i + CHUNK_SIZE);
        try {
          apiCallsMade++;
          const response = await entry.ctx.request({
            method: 'GET',
            path: '/v1.0/iot-03/devices/status?device_ids=' + chunk.join(','),
          });

          if (response?.success && Array.isArray(response.result)) {
            activeKeySet.add(entry.keyIndex);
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

            // ดึงสถานะออนไลน์จริงของกลุ่มอุปกรณ์ในบัญชีเดียวกันนี้
            if (matchedIds.length > 0) {
              try {
                apiCallsMade++;
                const infoResp = await entry.ctx.request({
                  method: 'GET',
                  path: '/v1.0/iot-03/devices?device_ids=' + matchedIds.join(','),
                });
                const infoList = Array.isArray(infoResp?.result?.list)
                  ? infoResp.result.list
                  : Array.isArray(infoResp?.result)
                  ? infoResp.result
                  : [];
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

    // ขั้นที่ 1: จัดกลุ่มอุปกรณ์ที่รู้จักบัญชีเจ้าของอยู่แล้ว
    const groupedByAccessId = new Map<string, string[]>();
    const unmappedIds: string[] = [];

    for (const devId of uniqueDeviceIds) {
      const mappedAccessId = deviceKeyMap[devId];
      if (mappedAccessId && entryByAccessId.has(mappedAccessId)) {
        if (!groupedByAccessId.has(mappedAccessId)) groupedByAccessId.set(mappedAccessId, []);
        groupedByAccessId.get(mappedAccessId)!.push(devId);
      } else {
        unmappedIds.push(devId);
      }
    }

    // ขั้นที่ 2: ยิงดึงข้อมูลเฉพาะกลุ่มที่มีแผนที่แล้ว (เร็วและประหยัดโควตาที่สุด)
    const needsDiscoveryIds = new Set<string>(unmappedIds);

    for (const [accessId, ids] of groupedByAccessId.entries()) {
      const entry = entryByAccessId.get(accessId)!;
      const res = await fetchGroupedBatch(entry, ids);
      if (!res.ok) {
        // หากกลุ่มนี้ล้มเหลว (อาจเกิดจากอุปกรณ์ย้ายบัญชี หรือคีย์นี้หมดอายุ) -> ส่งเข้า Auto-Discovery เพื่อแยกแยะให้ชัดเจน
        res.unreturned.forEach((id) => needsDiscoveryIds.add(id));
      } else {
        res.unreturned.forEach((id) => needsDiscoveryIds.add(id));
      }
    }

    // ขั้นที่ 3: Auto-Discovery (ทำงานเฉพาะเมื่อมีห้องใหม่ / สลับบัญชี / มี batch ล้มเหลว)
    // ค้นหาจากบัญชีหลัก (isPrimary) ก่อนเสมอ — จะเรียกบัญชีสำรอง (standby) เฉพาะกรณีมีอุปกรณ์ที่ยังจับคู่ไม่ได้หรือบัญชีหลักหมดอายุ
    if (needsDiscoveryIds.size > 0) {
      const discoveredByAccessId = new Map<string, Set<string>>();
      const primaryEntries = keyEntries.filter((e) => e.isPrimary);
      const standbyEntries = keyEntries.filter((e) => !e.isPrimary);

      const runDiscoveryList = async (list: KeyEntry[]) => {
        for (const entry of list) {
          const disc = await discoverAccountDevices(entry);
          apiCallsMade += disc.apiCalls;
          if (disc.ok) {
            discoveredByAccessId.set(entry.accessId, new Set(disc.deviceIds));
            Object.entries(disc.onlineById).forEach(([devId, isOn]) => {
              if (deviceOnlineByTuyaId[devId] === undefined) {
                deviceOnlineByTuyaId[devId] = isOn;
              }
            });
          } else if (disc.error && entry.isPrimary) {
            failedKeyMap.set(entry.keyIndex, disc.error);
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

      // จับคู่อุปกรณ์ที่ค้างอยู่กับบัญชีเจ้าของที่แท้จริง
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

      // ยิงดึงข้อมูลตามกลุ่มใหม่ที่แยกบัญชีเจ้าของเรียบร้อยแล้ว
      for (const [accessId, ids] of retryGroups.entries()) {
        const entry = entryByAccessId.get(accessId)!;
        const res = await fetchGroupedBatch(entry, ids);
        if (!res.ok && res.err) {
          failedKeyMap.set(entry.keyIndex, res.err);
          res.unreturned.forEach((id) =>
            failedDevices.push({ id, error: `code ${res.err!.code}: ${res.err!.msg}` })
          );
        }
      }

      // กรณีอุปกรณ์ไม่ได้อยู่ในรายการ v2.0 ของบัญชีใดเลย (เช่น ถูกลบจากแอป หรือ device_id ผิด) -> ลองยิงเดี่ยวทีละบัญชีเป็นด่านสุดท้าย
      for (const devId of stillUnknownIds) {
        let resolved = false;
        let lastErr = 'Device not found in any configured Tuya account';
        for (const entry of keyEntries) {
          if (failedKeyMap.has(entry.keyIndex)) continue;
          try {
            apiCallsMade++;
            const singleResp = await entry.ctx.request({
              method: 'GET',
              path: '/v1.0/iot-03/devices/status?device_ids=' + devId,
            });
            if (singleResp?.success && Array.isArray(singleResp.result) && singleResp.result.length > 0) {
              activeKeySet.add(entry.keyIndex);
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
    const activeKeyIndices = Array.from(activeKeySet).sort((a, b) => a - b);
    const primaryError = failedKeyErrors[0] || null;
    const isPermissionError = failedKeyErrors.some(
      (e) => PERMISSION_ERROR_CODES.has(Number(e.code)) || String(e.msg || '').toLowerCase().includes('permission')
    );

    if (tuyaData.length === 0 && (failedDevices.length > 0 || failedKeyErrors.length > 0)) {
      await supabase.from('system_settings').upsert({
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
          failed_key_errors: failedKeyErrors,
          auto_switched_from_keys: [],
        },
      }, { onConflict: 'key' });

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
    const onlineMapUpdates: Record<string, { online: boolean; checked_at: string }> = {};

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

      const realOnline = typeof deviceOnlineByTuyaId[devId] === 'boolean' ? deviceOnlineByTuyaId[devId] : true;
      onlineMapUpdates[room.id] = { online: realOnline, checked_at: checkedAtIso };

      if (wattage !== null) {
        logs.push({ room_id: room.id, wattage: realOnline ? wattage : 0, online: realOnline });
      }
    }

    if (logs.length > 0) {
      const nowIso = new Date().toISOString();
      // บันทึก energy_logs เฉพาะเครื่องที่ออนไลน์จริง (ป้องกันค่าวัตต์ค้างของเครื่องที่หลุด Wi-Fi ไปทำให้เกิดแถวแดงปลอม และให้หน้าอุปกรณ์ออฟไลน์จับช่องว่างได้ตรงจริง)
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

    const autoSwitchedFromKeys = failedKeyErrors
      .filter((e) => !activeKeySet.has(e.keyIndex))
      .map((e) => e.keyIndex);

    await Promise.all([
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
          error_code: autoSwitchedFromKeys.length > 0 ? primaryError?.code ?? null : null,
          error_msg: autoSwitchedFromKeys.length > 0 ? primaryError?.msg ?? null : null,
          is_permission_error: autoSwitchedFromKeys.length > 0 ? isPermissionError : false,
          processed_devices: logs.length,
          failed_count: failedDevices.length,
          active_key_indices: activeKeyIndices,
          failed_key_errors: failedKeyErrors,
          auto_switched_from_keys: autoSwitchedFromKeys,
        },
      }, { onConflict: 'key' }),
    ]);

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

    if (apiCallsMade > 0) {
      const { data: quotaSetting } = await supabase.from('system_settings').select('value').eq('key', 'tuya_api_quota').maybeSingle();
      if (quotaSetting && quotaSetting.value) {
        const quota = quotaSetting.value;
        const lastReset = new Date(quota.last_reset_date || new Date().toISOString());
        const now = new Date();
        const daysSinceReset = (now.getTime() - lastReset.getTime()) / (1000 * 3600 * 24);

        if (daysSinceReset >= 30) {
          quota.calls_used_this_month = apiCallsMade;
          quota.last_reset_date = now.toISOString();
        } else {
          quota.calls_used_this_month = (Number(quota.calls_used_this_month) || 0) + apiCallsMade;
        }

        await supabase.from('system_settings').update({ value: quota }).eq('key', 'tuya_api_quota');
      }
    }

    return NextResponse.json({
      success: true,
      processed_devices: logs.length,
      api_calls_used: apiCallsMade,
      active_key_indices: activeKeyIndices,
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
