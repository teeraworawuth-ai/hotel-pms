import { supabase } from './supabase';
import { inferPrimaryRoomType, PrimaryRoomType } from './earlyCheckin';

export const DEFAULT_CLEAN_LIMIT_MINS = 15;
export const HOUSE_CLEAN_LIMIT_MINS = 30;
export const HK_RETENTION_DAYS = 90; // เก็บข้อมูลและรูปถ่าย 3 เดือน (90 วัน)

export type DamagePreset = {
  label: string;
  defaultAmount: number;
};

export const DEFAULT_DAMAGE_PRESETS: DamagePreset[] = [
  { label: 'กุญแจ / คีย์การ์ดหาย', defaultAmount: 200 },
  { label: 'แก้วน้ำ / ถ้วยแตก', defaultAmount: 100 },
  { label: 'ผ้าเช็ดตัวเปื้อนหนัก / ขาด', defaultAmount: 250 },
  { label: 'ผ้าปูที่นอนเปื้อน / ไหม้ / ขาด', defaultAmount: 500 },
  { label: 'ปลอกหมอน / ผ้านวมเปื้อนหนัก', defaultAmount: 400 },
  { label: 'รีโมตแอร์ / ทีวีหายหรือเสีย', defaultAmount: 300 },
  { label: 'ไดร์เป่าผม / กาต้มน้ำชำรุด', defaultAmount: 500 },
  { label: 'สูบบุหรี่ในห้อง / กลิ่นแรง', defaultAmount: 500 },
];

export const OVERTIME_REASONS = [
  'ห้องสกปรกมาก / ขยะเยอะ',
  'คราบเปื้อนหนัก / เปลี่ยนเครื่องนอนทั้งหมด',
  'รอผ้าซัก / อุปกรณ์ทำความสะอาด',
  'ตรวจเช็กของชำรุด / แจ้งซ่อม',
  'ลูกค้าลืมของ / รอประสานงานฟรอนต์',
];

export type HousekeepingConfig = {
  defaultLimitMins: number;
  houseLimitMins: number;
  retentionDays: number;
  requirePhotoAllRooms: boolean;
  damagePresets: DamagePreset[];
};

export const DEFAULT_HOUSEKEEPING_CONFIG: HousekeepingConfig = {
  defaultLimitMins: DEFAULT_CLEAN_LIMIT_MINS,
  houseLimitMins: HOUSE_CLEAN_LIMIT_MINS,
  retentionDays: HK_RETENTION_DAYS,
  requirePhotoAllRooms: false,
  damagePresets: DEFAULT_DAMAGE_PRESETS,
};

export type RoomInspectionIssueItem = {
  label: string;
  amount: number;
};

export type RoomInspection = {
  id: string;
  room_id: string;
  room_no: string | null;
  location: string | null;
  booking_id: string | null;
  status: 'pending' | 'ok' | 'issue' | 'skipped_ok' | 'cancelled';
  requested_by: string | null;
  requested_at: string;
  inspector_name: string | null;
  inspected_at: string | null;
  issue_items: RoomInspectionIssueItem[];
  damage_amount: number;
  note: string | null;
  lost_found_note: string | null;
  photo_urls: string[];
  settled_at: string | null;
  settled_by: string | null;
  deposit_deducted: number;
  extra_charged: number;
  extra_pay_method: string | null;
  created_at: string;
};

export type HousekeepingLogRow = {
  id: string;
  room_id: string;
  room_no: string | null;
  location: string | null;
  staff_name: string | null;
  finished_by?: string | null;
  started_at: string;
  finished_at: string | null;
  dirty_at?: string | null;
  status: 'cleaning' | 'done' | 'cancelled';
  clean_type?: 'checkout' | 'stayover' | 'reclean' | null;
  booking_id?: string | null;
  inspection_id?: string | null;
  room_primary_type?: string | null;
  limit_mins?: number | null;
  overtime_reason?: string | null;
  lost_found_note?: string | null;
  note: string | null;
  photo_urls: string[];
  created_at: string;
};

export function resolveRoomPrimaryType(
  roomId: string,
  roomType?: string | null,
  roomMainTypesMap?: Record<string, PrimaryRoomType>
): PrimaryRoomType {
  if (roomMainTypesMap && roomMainTypesMap[roomId]) {
    return roomMainTypesMap[roomId];
  }
  return inferPrimaryRoomType(roomType || '');
}

export function isHousePrimaryType(primaryType?: string | null): boolean {
  if (!primaryType) return false;
  const s = String(primaryType).trim().toLowerCase();
  return s === 'บ้าน' || s === 'house' || s.includes('บ้าน');
}

export function getCleanLimitMins(
  primaryType?: string | null,
  config?: Partial<HousekeepingConfig>
): number {
  const defMins = Number(config?.defaultLimitMins) || DEFAULT_CLEAN_LIMIT_MINS;
  const houseMins = Number(config?.houseLimitMins) || HOUSE_CLEAN_LIMIT_MINS;
  if (isHousePrimaryType(primaryType)) return houseMins;
  return defMins;
}

export function getPrimaryTypeLabel(primaryType?: string | null): string {
  if (isHousePrimaryType(primaryType)) return 'บ้าน';
  if (primaryType === 'double' || primaryType === 'เตียงคู่') return 'เตียงคู่';
  if (primaryType === 'single' || primaryType === 'เตียงเดี่ยว') return 'เตียงเดี่ยว';
  return primaryType || 'ห้องปกติ';
}

export function getLoggedInStaffName(fallback?: string | null): string | null {
  if (fallback && fallback.trim()) return fallback.trim();
  if (typeof window !== 'undefined') {
    try {
      const raw = localStorage.getItem('auth_user');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.name && String(parsed.name).trim()) return String(parsed.name).trim();
      }
    } catch {}
  }
  return null;
}

/**
 * ย่อขนาดรูปถ่ายในเบราว์เซอร์ก่อนอัปโหลด (ลดพื้นที่ Supabase Storage และอัปโหลดไวบนมือถือ)
 * ค่าเริ่มต้น: ด้านยาวสุด 1280px, JPEG quality 0.72 (~120–250 KB/รูป)
 */
export async function compressImageFile(
  file: File,
  maxDim = 1280,
  quality = 0.72
): Promise<{ blob: Blob; ext: string; contentType: string }> {
  if (typeof window === 'undefined' || !file.type.startsWith('image/')) {
    const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
    return { blob: file, ext, contentType: file.type || 'image/jpeg' };
  }
  try {
    const imgUrl = URL.createObjectURL(file);
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = (err) => reject(err);
      i.src = imgUrl;
    });
    URL.revokeObjectURL(imgUrl);

    let { width, height } = img;
    if (width > maxDim || height > maxDim) {
      const ratio = Math.min(maxDim / width, maxDim / height);
      width = Math.max(1, Math.round(width * ratio));
      height = Math.max(1, Math.round(height * ratio));
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
      return { blob: file, ext, contentType: file.type || 'image/jpeg' };
    }
    ctx.drawImage(img, 0, 0, width, height);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/jpeg', quality)
    );
    if (!blob || blob.size >= file.size) {
      const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
      return { blob: file, ext, contentType: file.type || 'image/jpeg' };
    }
    return { blob, ext: 'jpg', contentType: 'image/jpeg' };
  } catch {
    const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
    return { blob: file, ext, contentType: file.type || 'image/jpeg' };
  }
}

export async function uploadHousekeepingPhoto(roomId: string, file: File, prefix = 'clean'): Promise<string> {
  const { blob, ext, contentType } = await compressImageFile(file);
  const path = `${roomId}/${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.${ext}`;
  const { error: upErr } = await supabase.storage
    .from('housekeeping-photos')
    .upload(path, blob, { contentType });
  if (upErr) throw upErr;
  return supabase.storage.from('housekeeping-photos').getPublicUrl(path).data.publicUrl;
}

/**
 * บันทึกประวัติการทำความสะอาดแม่บ้าน (ฟังก์ชันกลาง ใช้ร่วมกันทุกหน้า)
 * มี fallback อัตโนมัติกรณีฐานข้อมูลยังไม่ได้รัน upgrade_housekeeping_v2.sql
 */
export async function logHousekeepingAction(params: {
  roomId: string;
  roomNo: string;
  location?: string | null;
  roomType?: string | null;
  roomPrimaryType?: PrimaryRoomType;
  action: 'start' | 'done' | 'cancel';
  staffName?: string | null;
  bookingId?: string | null;
  dirtyAt?: string | null;
  cleanType?: 'checkout' | 'stayover' | 'reclean';
  limitMins?: number;
  inspectionId?: string | null;
  overtimeReason?: string | null;
}): Promise<void> {
  const actor = getLoggedInStaffName(params.staffName);
  try {
    if (params.action === 'start') {
      const primaryType: PrimaryRoomType =
        params.roomPrimaryType || inferPrimaryRoomType(params.roomType || '');
      const limitMins = params.limitMins || getCleanLimitMins(primaryType);

      // ดึง dirty_at / ล่าสุดจาก room_inspections เพื่อผูกคนตรวจห้องกับรอบทำความสะอาดอัตโนมัติ (ไม่บล็อกหากไม่มีตาราง)
      let dirtyAtVal = params.dirtyAt || null;
      let inspectionIdVal = params.inspectionId || null;
      let bookingIdVal = params.bookingId || null;
      try {
        const { data: roomRow } = await supabase
          .from('rooms')
          .select('dirty_at')
          .eq('id', params.roomId)
          .maybeSingle();
        if (!dirtyAtVal && roomRow && (roomRow as any).dirty_at) {
          dirtyAtVal = (roomRow as any).dirty_at;
        }
      } catch {}
      if (!inspectionIdVal) {
        try {
          const cutoff = new Date(Date.now() - 12 * 3600 * 1000).toISOString();
          const { data: inspRows } = await supabase
            .from('room_inspections')
            .select('id, booking_id')
            .eq('room_id', params.roomId)
            .gte('created_at', cutoff)
            .in('status', ['ok', 'issue', 'skipped_ok'])
            .order('created_at', { ascending: false })
            .limit(1);
          if (inspRows && inspRows[0]) {
            inspectionIdVal = inspRows[0].id;
            if (!bookingIdVal && inspRows[0].booking_id) bookingIdVal = inspRows[0].booking_id;
          }
        } catch {}
      }

      const fullPayload: Record<string, any> = {
        room_id: params.roomId,
        room_no: params.roomNo,
        location: params.location || null,
        staff_name: actor,
        status: 'cleaning',
        clean_type: params.cleanType || 'checkout',
        booking_id: bookingIdVal,
        dirty_at: dirtyAtVal,
        room_primary_type: primaryType,
        limit_mins: limitMins,
        inspection_id: inspectionIdVal,
      };
      const { error } = await supabase.from('housekeeping_logs').insert(fullPayload);
      if (error) {
        // Fallback กรณียังไม่ได้รัน upgrade_housekeeping_v2.sql (คอลัมน์ใหม่ยังไม่มี)
        await supabase.from('housekeeping_logs').insert({
          room_id: params.roomId,
          room_no: params.roomNo,
          location: params.location || null,
          staff_name: actor,
          status: 'cleaning',
        });
      }
    } else {
      const { data } = await supabase
        .from('housekeeping_logs')
        .select('id, staff_name')
        .eq('room_id', params.roomId)
        .eq('status', 'cleaning')
        .order('started_at', { ascending: false })
        .limit(1);
      if (data && data[0]) {
        const nextStatus = params.action === 'done' ? 'done' : 'cancelled';
        const nowIso = new Date().toISOString();
        const updatePayload: Record<string, any> = {
          status: nextStatus,
          finished_at: nowIso,
          finished_by: actor,
          ...(params.overtimeReason ? { overtime_reason: params.overtimeReason } : {}),
          ...(!data[0].staff_name && actor ? { staff_name: actor } : {}),
        };
        const { error } = await supabase
          .from('housekeeping_logs')
          .update(updatePayload)
          .eq('id', data[0].id);
        if (error) {
          await supabase
            .from('housekeeping_logs')
            .update({
              status: nextStatus,
              finished_at: nowIso,
              ...(!data[0].staff_name && actor ? { staff_name: actor } : {}),
            })
            .eq('id', data[0].id);
        }
      }
    }
  } catch (e) {
    console.warn('housekeeping log failed', e);
  }
}

// ============================================================================
// ระบบเสียงแจ้งเตือน + สั่น (Web Audio API + Vibration API) สำหรับแม่บ้าน
// ============================================================================
let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AC = (window as any).AudioContext || (window as any).webkitAudioContext;
  if (!AC) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new AC();
  }
  return sharedAudioCtx;
}

export async function unlockHousekeepingAudio(): Promise<boolean> {
  try {
    const ctx = getAudioContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    return ctx.state === 'running';
  } catch {
    return false;
  }
}

/**
 * เล่นเสียงกระดิ่งแจ้งเตือน + สั่นเครื่อง (Android สั่น+เสียง, iOS เสียงหลังกดปลดล็อก 1 ครั้ง)
 * @param kind 'inspect' (ตรวจห้องก่อนเช็คเอาท์ — เสียง 3 จังหวะเด่นชัด) | 'urgent' (ห้องด่วนมีจองวันนี้ — 2 จังหวะ)
 */
export function playHousekeepingAlert(kind: 'inspect' | 'urgent' = 'inspect'): void {
  if (typeof window === 'undefined') return;
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(
        kind === 'inspect' ? [250, 100, 250, 100, 350] : [200, 100, 250]
      );
    }
  } catch {}

  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    const now = ctx.currentTime;
    const notes = kind === 'inspect'
      ? [
          { freq: 880, start: 0, dur: 0.16 },
          { freq: 1174.66, start: 0.19, dur: 0.16 },
          { freq: 1567.98, start: 0.38, dur: 0.32 },
        ]
      : [
          { freq: 784, start: 0, dur: 0.16 },
          { freq: 1046.5, start: 0.2, dur: 0.28 },
        ];

    for (const n of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(n.freq, now + n.start);
      gain.gain.setValueAtTime(0.001, now + n.start);
      gain.gain.exponentialRampToValueAtTime(0.32, now + n.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + n.start + n.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + n.start);
      osc.stop(now + n.start + n.dur + 0.02);
    }
  } catch {}
}

/**
 * ลบข้อมูลประวัติทำความสะอาด, ผลตรวจห้อง และไฟล์รูปภาพที่เก่ากว่า retentionDays (ค่าเริ่มต้น 90 วัน = 3 เดือน)
 */
export async function cleanupOldHousekeepingData(
  retentionDays = HK_RETENTION_DAYS
): Promise<{ deletedLogs: number; deletedInspections: number; deletedPhotos: number }> {
  const cutoffIso = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
  const storagePaths = new Set<string>();

  const extractPath = (url: string) => {
    const marker = '/housekeeping-photos/';
    const idx = url.indexOf(marker);
    if (idx !== -1) {
      storagePaths.add(decodeURIComponent(url.slice(idx + marker.length).split('?')[0]));
    }
  };

  let deletedLogs = 0;
  let deletedInspections = 0;

  try {
    const { data: oldLogs } = await supabase
      .from('housekeeping_logs')
      .select('id, photo_urls')
      .lt('created_at', cutoffIso);
    if (oldLogs && oldLogs.length > 0) {
      oldLogs.forEach((r: any) => (r.photo_urls || []).forEach(extractPath));
      const ids = oldLogs.map((r: any) => r.id);
      const { error } = await supabase.from('housekeeping_logs').delete().in('id', ids);
      if (!error) deletedLogs = ids.length;
    }
  } catch {}

  try {
    const { data: oldInsps } = await supabase
      .from('room_inspections')
      .select('id, photo_urls')
      .lt('created_at', cutoffIso);
    if (oldInsps && oldInsps.length > 0) {
      oldInsps.forEach((r: any) => (r.photo_urls || []).forEach(extractPath));
      const ids = oldInsps.map((r: any) => r.id);
      const { error } = await supabase.from('room_inspections').delete().in('id', ids);
      if (!error) deletedInspections = ids.length;
    }
  } catch {}

  let deletedPhotos = 0;
  const pathList = Array.from(storagePaths);
  if (pathList.length > 0) {
    for (let i = 0; i < pathList.length; i += 100) {
      const chunk = pathList.slice(i, i + 100);
      try {
        const { error } = await supabase.storage.from('housekeeping-photos').remove(chunk);
        if (!error) deletedPhotos += chunk.length;
      } catch {}
    }
  }

  return { deletedLogs, deletedInspections, deletedPhotos };
}

// ============================================================================
// ตั้งค่าระบบแม่บ้าน (housekeeping_config) + ทำความสะอาดระหว่างพัก (Stayover)
// เก็บใน system_settings เพื่อรีเซ็ตอัตโนมัติตามวันธุรกิจ 06:45 โดยไม่ต้องเพิ่มตาราง SQL
// ============================================================================
export const HK_CONFIG_KEY = 'housekeeping_config';

export async function fetchHousekeepingConfig(): Promise<HousekeepingConfig> {
  try {
    const { data } = await supabase
      .from('system_settings')
      .select('value')
      .eq('key', HK_CONFIG_KEY)
      .maybeSingle();
    if (data?.value && typeof data.value === 'object') {
      return {
        ...DEFAULT_HOUSEKEEPING_CONFIG,
        ...(data.value as Partial<HousekeepingConfig>),
      };
    }
  } catch {}
  return { ...DEFAULT_HOUSEKEEPING_CONFIG };
}

export async function saveHousekeepingConfig(cfg: HousekeepingConfig): Promise<boolean> {
  try {
    const { error } = await supabase
      .from('system_settings')
      .upsert({ key: HK_CONFIG_KEY, value: cfg }, { onConflict: 'key' });
    return !error;
  } catch {
    return false;
  }
}

export type StayoverRoomState = {
  status: 'requested' | 'cleaning' | 'done';
  roomNo: string;
  location?: string | null;
  bookingId?: string | null;
  requestedBy?: string | null;
  requestedAt: string;
  startedBy?: string | null;
  startedAt?: string | null;
  doneBy?: string | null;
  doneAt?: string | null;
  note?: string | null;
  count: number;
};

export type StayoverMap = Record<string, StayoverRoomState>;

export function stayoverSettingKey(bizDateStr: string): string {
  return `stayover_requests_${bizDateStr}`;
}

export async function fetchStayoverMap(bizDateStr: string): Promise<StayoverMap> {
  try {
    const { data } = await supabase
      .from('system_settings')
      .select('value')
      .eq('key', stayoverSettingKey(bizDateStr))
      .maybeSingle();
    if (data?.value && typeof data.value === 'object') {
      return data.value as StayoverMap;
    }
  } catch {}
  return {};
}

export async function updateStayoverRoom(
  bizDateStr: string,
  roomId: string,
  nextState: StayoverRoomState | null
): Promise<StayoverMap> {
  const current = await fetchStayoverMap(bizDateStr);
  const updated: StayoverMap = { ...current };
  if (nextState === null) {
    delete updated[roomId];
  } else {
    updated[roomId] = nextState;
  }
  await supabase
    .from('system_settings')
    .upsert({ key: stayoverSettingKey(bizDateStr), value: updated }, { onConflict: 'key' });
  return updated;
}

/** ตรวจว่ารอบทำความสะอาดที่กำลังทำอยู่ของห้องนี้มีรูปแนบอย่างน้อย 1 รูปแล้วหรือไม่ */
export async function hasActiveCleaningPhoto(roomId: string): Promise<boolean> {
  try {
    const { data } = await supabase
      .from('housekeeping_logs')
      .select('id, photo_urls')
      .eq('room_id', roomId)
      .eq('status', 'cleaning')
      .order('started_at', { ascending: false })
      .limit(1);
    const urls = data?.[0]?.photo_urls;
    return Array.isArray(urls) && urls.length > 0;
  } catch {
    return true; // ไม่บล็อกหาก query ขัดข้อง
  }
}
