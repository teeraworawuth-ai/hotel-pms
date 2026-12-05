import { NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { getActiveAccountsForGroup, getStandbyAccountsForGroup, normalizeTuyaGroups } from '@/lib/tuyaAccounts';
const { TuyaContext } = require('@tuya/tuya-connector-nodejs');

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const specificRoomId = url.searchParams.get('room_id');
    const specificDeviceId = url.searchParams.get('device_id');

    // 1. ตรวจสอบและเตรียม Tuya Contexts (รองรับโครงสร้าง 4 วง Multi-Active ใหม่ทั้งหมด)
    const contexts: any[] = [];
    const seenAccessIds = new Set<string>();

    const { data: tuyaSettings } = await supabase
      .from('system_settings')
      .select('value')
      .eq('key', 'tuya_api_keys')
      .maybeSingle();

    const groups = normalizeTuyaGroups(tuyaSettings?.value);
    groups.forEach((grp) => {
      getActiveAccountsForGroup(grp).forEach((acc) => {
        if (acc.accessId && acc.accessSecret && !seenAccessIds.has(acc.accessId)) {
          seenAccessIds.add(acc.accessId);
          contexts.push(
            new TuyaContext({
              baseUrl: 'https://openapi-sg.iotbing.com',
              accessKey: acc.accessId,
              secretKey: acc.accessSecret,
            })
          );
        }
      });
    });
    groups.forEach((grp) => {
      getStandbyAccountsForGroup(grp).forEach((acc) => {
        if (acc.accessId && acc.accessSecret && !seenAccessIds.has(acc.accessId)) {
          seenAccessIds.add(acc.accessId);
          contexts.push(
            new TuyaContext({
              baseUrl: 'https://openapi-sg.iotbing.com',
              accessKey: acc.accessId,
              secretKey: acc.accessSecret,
            })
          );
        }
      });
    });

    if (contexts.length === 0) {
      if (process.env.TUYA_ACCESS_ID && process.env.TUYA_ACCESS_SECRET) {
        contexts.push(
          new TuyaContext({
            baseUrl: 'https://openapi-sg.iotbing.com',
            accessKey: process.env.TUYA_ACCESS_ID,
            secretKey: process.env.TUYA_ACCESS_SECRET,
          })
        );
      } else {
        return NextResponse.json({ error: 'Missing Tuya credentials.' }, { status: 400 });
      }
    }

    // ดึงข้อมูลการจับคู่
    const { data: mappingsData } = await supabase.from('system_settings').select('value').eq('key', 'tuya_device_mappings').single();
    let deviceMappings = mappingsData?.value || {};
    let mappingsChanged = false;

    let roomsToSync = [];
    if (specificRoomId && specificDeviceId) {
      roomsToSync = [{ id: specificRoomId, tuya_device_id: specificDeviceId }];
    } else {
      const { data: rooms, error: dbError } = await supabase
        .from('rooms')
        .select('id, room_no, tuya_device_id')
        .not('tuya_device_id', 'is', null)
        .neq('tuya_device_id', '');
      if (dbError) throw dbError;
      roomsToSync = rooms || [];
    }

    if (roomsToSync.length === 0) {
      return NextResponse.json({ message: 'No devices to sync.' });
    }

    const deviceIds = roomsToSync.map(r => r.tuya_device_id).filter(Boolean);
    const tuyaData = [];
    const failedDevices = [];
    const CHUNK_SIZE = 5;
    
    for (let i = 0; i < deviceIds.length; i += CHUNK_SIZE) {
      const chunk = deviceIds.slice(i, i + CHUNK_SIZE);
      
      const promises = chunk.map(async (deviceId) => {
        let lastError = null;
        
        const cachedIndex = deviceMappings[deviceId];
        if (cachedIndex !== undefined && cachedIndex < contexts.length) {
          try {
            const response = await contexts[cachedIndex].request({ method: 'GET', path: `/v1.0/iot-03/devices/${deviceId}/status` });
            if (response.success && response.result) return { deviceId, response };
          } catch (err) { lastError = err; }
        }

        for (let idx = 0; idx < contexts.length; idx++) {
          if (cachedIndex !== undefined && idx === cachedIndex && lastError) continue;
          try {
            const response = await contexts[idx].request({ method: 'GET', path: `/v1.0/iot-03/devices/${deviceId}/status` });
            if (response.success && response.result) {
              deviceMappings[deviceId] = idx;
              mappingsChanged = true;
              return { deviceId, response };
            }
          } catch (err) { lastError = err; }
        }

        return { deviceId, error: lastError || new Error('Device not found') };
      });

      const results = await Promise.all(promises);

      for (const res of results) {
        if (res.error) {
          failedDevices.push({ id: res.deviceId, error: (res.error as any).message });
        } else if (res.response && res.response.result) {
          tuyaData.push({ id: res.deviceId, status: res.response.result });
        }
      }
    }

    if (mappingsChanged) {
      const { data: existingMap } = await supabase.from('system_settings').select('key').eq('key', 'tuya_device_mappings').single();
      if (existingMap) {
        await supabase.from('system_settings').update({ value: deviceMappings }).eq('key', 'tuya_device_mappings');
      } else {
        await supabase.from('system_settings').insert({ key: 'tuya_device_mappings', value: deviceMappings });
      }
    }

    const logs = [];
    for (const device of tuyaData) {
      const room = roomsToSync.find(r => r.tuya_device_id === device.id);
      if (!room) continue;

      const powerStatus = device.status?.find((s: any) => s.code === 'cur_power');
      let wattage: number | null = null;
      if (powerStatus && powerStatus.value !== undefined) {
         wattage = Number(powerStatus.value) / 10;
      } else {
         const anyPower = device.status?.find((s: any) => s.code.includes('power') || s.code.includes('watt'));
         if (anyPower && anyPower.value !== undefined) wattage = Number(anyPower.value) / 10;
      }
      logs.push({ room_id: room.id, wattage: wattage });
    }

    if (logs.length > 0) {
      await supabase.from('energy_logs').insert(logs);
      for (const log of logs) {
        await supabase.from('rooms').update({
          last_active_at: new Date().toISOString(),
          latest_wattage: log.wattage
        }).eq('id', log.room_id);
      }
    }

    return NextResponse.json({ success: true, processed: logs.length, failed: failedDevices.length });

  } catch (error: any) {
    return NextResponse.json({ error: 'Internal Server Error', message: error.message }, { status: 500 });
  }
}
