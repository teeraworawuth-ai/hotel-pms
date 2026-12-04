import { NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
const { TuyaContext } = require('@tuya/tuya-connector-nodejs');

const PERMISSION_ERROR_CODES = new Set([1106, 1010, 1011, 28841002, 28841001, 2406]);

export async function GET(request: Request) {
    const reqUrl = new URL(request.url);
    const forceSync = reqUrl.searchParams.get('force') === '1';

    // 1. Rate Limiting Check (Prevent calls more frequent than 4.5 minutes unless ?force=1)
    const { data: lastSyncData } = await supabase.from('system_settings').select('value').eq('key', 'last_tuya_sync_time').maybeSingle();
    if (!forceSync && lastSyncData && lastSyncData.value) {
       const lastSync = new Date(lastSyncData.value);
       const now = new Date();
       const diffMins = (now.getTime() - lastSync.getTime()) / 60000;
       
       if (diffMins < 4.5) {
          console.log('Skipping sync: ' + diffMins + ' mins since last sync');
          return NextResponse.json({ message: 'Skipped - Rate Limited to 5 mins', api_calls_used: 0 });
       }
    }
    
    const checkedAtIso = new Date().toISOString();
    await supabase.from('system_settings').upsert({ key: 'last_tuya_sync_time', value: checkedAtIso }, { onConflict: 'key' });

    // ดึง tuya_sync_status เดิมเพื่อเก็บ last_success_at ไว้กรณีรอบนี้ล้มเหลว
    const { data: prevStatusRow } = await supabase.from('system_settings').select('value').eq('key', 'tuya_sync_status').maybeSingle();
    const prevLastSuccessAt: string | null = prevStatusRow?.value?.last_success_at || null;

  try {
    type KeyEntry = { keyIndex: number; accessIdPrefix: string; ctx: any };
    let keyEntries: KeyEntry[] = [];
    const { data: tuyaSettings } = await supabase.from('system_settings').select('value').eq('key', 'tuya_api_keys').maybeSingle();

    if (tuyaSettings?.value?.keys && Array.isArray(tuyaSettings.value.keys)) {
      tuyaSettings.value.keys.forEach((k: any, idx: number) => {
        if (k?.accessId && k?.accessSecret) {
          keyEntries.push({
            keyIndex: idx + 1,
            accessIdPrefix: String(k.accessId).slice(0, 6),
            ctx: new TuyaContext({
              baseUrl: 'https://openapi-sg.iotbing.com',
              accessKey: k.accessId,
              secretKey: k.accessSecret,
            }),
          });
        }
      });
    } else if (tuyaSettings?.value?.accessId && tuyaSettings?.value?.accessSecret) {
      keyEntries.push({
        keyIndex: 1,
        accessIdPrefix: String(tuyaSettings.value.accessId).slice(0, 6),
        ctx: new TuyaContext({
          baseUrl: 'https://openapi-sg.iotbing.com',
          accessKey: tuyaSettings.value.accessId,
          secretKey: tuyaSettings.value.accessSecret,
        }),
      });
    }

    if (keyEntries.length === 0) {
      if (process.env.TUYA_ACCESS_ID && process.env.TUYA_ACCESS_SECRET) {
        keyEntries.push({
          keyIndex: 1,
          accessIdPrefix: String(process.env.TUYA_ACCESS_ID).slice(0, 6),
          ctx: new TuyaContext({
            baseUrl: 'https://openapi-sg.iotbing.com',
            accessKey: process.env.TUYA_ACCESS_ID,
            secretKey: process.env.TUYA_ACCESS_SECRET,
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
          },
        }, { onConflict: 'key' });
        return NextResponse.json({ error: 'Missing Tuya credentials.' }, { status: 400 });
      }
    }

    const { data: rooms, error: dbError } = await supabase
      .from('rooms')
      .select('id, room_no, tuya_device_id')
      .not('tuya_device_id', 'is', null)
      .neq('tuya_device_id', '');

    if (dbError) throw dbError;
    if (!rooms || rooms.length === 0) return NextResponse.json({ message: 'No devices to sync.' });

    const deviceIds: string[] = rooms.map(r => r.tuya_device_id).filter(Boolean);

    const CHUNK_SIZE = 20; 
    const tuyaData: any[] = [];
    const deviceOnlineByTuyaId: Record<string, boolean> = {};
    const failedDevices: { id: any; error: string }[] = [];
    const activeKeySet = new Set<number>();
    const failedKeyMap = new Map<number, { keyIndex: number; accessIdPrefix: string; code: any; msg: string }>();
    let apiCallsMade = 0;
    
    for (let i = 0; i < deviceIds.length; i += CHUNK_SIZE) {
      let remainingChunkIds: string[] = deviceIds.slice(i, i + CHUNK_SIZE);
      let lastErrorMsg: string | null = null;

      for (let idx = 0; idx < keyEntries.length && remainingChunkIds.length > 0; idx++) {
        const entry = keyEntries[idx];
        try {
          apiCallsMade++;
          const deviceIdsString = remainingChunkIds.join(',');
          const response = await entry.ctx.request({
            method: 'GET',
            path: '/v1.0/iot-03/devices/status?device_ids=' + deviceIdsString,
          });
          
          if (response.success && Array.isArray(response.result)) {
            if (response.result.length > 0) {
              activeKeySet.add(entry.keyIndex);
              tuyaData.push(...response.result);
              const returnedIds = new Set(response.result.map((d: any) => d.id));
              const matchedIds = remainingChunkIds.filter(id => returnedIds.has(id));
              remainingChunkIds = remainingChunkIds.filter(id => !returnedIds.has(id));

              // ดึงสถานะออนไลน์จริงของอุปกรณ์จาก Tuya (online: true/false) เพื่อแยกสถานะ Wi-Fi จริงออกจากสถานะ API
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
            }
          } else {
            const errCode = response?.code ?? 'API_ERROR';
            const errMsg = response?.msg || 'Tuya API returned success=false';
            lastErrorMsg = `code ${errCode}: ${errMsg}`;
            if (!failedKeyMap.has(entry.keyIndex)) {
              failedKeyMap.set(entry.keyIndex, {
                keyIndex: entry.keyIndex,
                accessIdPrefix: entry.accessIdPrefix,
                code: errCode,
                msg: errMsg,
              });
            }
          }
        } catch (err: any) {
          lastErrorMsg = err?.message || String(err);
          if (!failedKeyMap.has(entry.keyIndex)) {
            failedKeyMap.set(entry.keyIndex, {
              keyIndex: entry.keyIndex,
              accessIdPrefix: entry.accessIdPrefix,
              code: 'NETWORK_ERROR',
              msg: lastErrorMsg || 'Network error',
            });
          }
        }
      }

      if (remainingChunkIds.length > 0) {
        console.error('Unresolved devices in chunk:', remainingChunkIds, lastErrorMsg);
        remainingChunkIds.forEach(id => failedDevices.push({ id, error: lastErrorMsg || 'Device not returned in any configured Tuya account' }));
      }
    }

    const failedKeyErrors = Array.from(failedKeyMap.values());
    const activeKeyIndices = Array.from(activeKeySet).sort((a, b) => a - b);
    const primaryError = failedKeyErrors[0] || null;
    const isPermissionError = failedKeyErrors.some(
      (e) => PERMISSION_ERROR_CODES.has(Number(e.code)) || String(e.msg || '').toLowerCase().includes('permission')
    );

    if (tuyaData.length === 0 && failedDevices.length > 0) {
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

    const logs: { room_id: any; wattage: number; online?: boolean }[] = [];
    const onlineMapUpdates: Record<string, { online: boolean; checked_at: string }> = {};
    for (const device of tuyaData) {
      const room = rooms.find(r => r.tuya_device_id === device.id);
      if (!room) continue;

      const powerStatus = device.status?.find((s: any) => s.code === 'cur_power');
      let wattage: number | null = null;
      if (powerStatus && powerStatus.value !== undefined) {
         wattage = Number(powerStatus.value) / 10;
      } else {
         const anyPower = device.status?.find((s: any) => s.code.includes('power') || s.code.includes('watt'));
         if (anyPower && anyPower.value !== undefined) wattage = Number(anyPower.value) / 10;
      }

      const realOnline = typeof deviceOnlineByTuyaId[device.id] === 'boolean' ? deviceOnlineByTuyaId[device.id] : true;
      onlineMapUpdates[room.id] = { online: realOnline, checked_at: checkedAtIso };
      
      if (wattage !== null) {
        logs.push({ room_id: room.id, wattage: wattage, online: realOnline });
      }
    }

    if (logs.length > 0) {
      const nowIso = new Date().toISOString();
      await supabase.from('energy_logs').insert(logs.map(({ room_id, wattage }) => ({ room_id, wattage })));
      await Promise.all(
        logs.map(log =>
          supabase.from('rooms').update({
            ...(log.online !== false ? { last_active_at: nowIso } : {}),
            latest_wattage: log.wattage
          }).eq('id', log.room_id)
        )
      );
    }

    // บันทึกแผนที่สถานะออนไลน์จริงของแต่ละอุปกรณ์ + สถานะการซิงค์ล่าสุด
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
         let quota = quotaSetting.value;
         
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
      data: tuyaData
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
