import { supabase } from '@/lib/supabase';
import { UserPermissions, UserRole, resolveEffectivePermissions } from '@/lib/permissions';

export interface SanitizedAuthUser {
  id: string;
  name: string;
  role: string;
  read_only?: boolean;
  locations?: string[];
  primary_location?: string | null;
  can_clean?: boolean;
  permissions?: UserPermissions;
}

export interface StaffPublicSummary {
  id: string;
  name: string;
  role: UserRole;
  rawRole: string;
  is_active: boolean;
  has_pin: boolean;
  must_change_pin: boolean;
  pin_updated_at: string | null;
  created_at?: string | null;
}

export interface StaffBasicInfo {
  id: string;
  name: string;
  role: string;
}

export interface LoginWithPinResult {
  ok: boolean;
  must_change_pin?: boolean;
  staff?: SanitizedAuthUser;
  error?: string;
  retry_after?: number;
}

export interface ChangePinResult {
  ok: boolean;
  staff?: SanitizedAuthUser;
  staff_name?: string;
  error?: string;
  retry_after?: number;
  message?: string;
}

/** ตรวจรูปแบบรหัส PIN ใหม่ฝั่งหน้าเว็บ (ตรงกับฝั่งเซิร์ฟเวอร์): ต้องเป็นเลข 4 หลัก, ห้ามมีเลขเหมือนกัน ≥ 3 หลัก, ห้ามเลขเรียง 4 หลัก */
export function validateNewPinPattern(pin: string): string | null {
  const clean = String(pin || '').trim();
  if (!/^[0-9]{4}$/.test(clean)) {
    return 'กรุณากรอกรหัส PIN ใหม่เป็นตัวเลข 4 หลัก';
  }
  const counts: Record<string, number> = {};
  for (const ch of clean) {
    counts[ch] = (counts[ch] || 0) + 1;
    if (counts[ch] >= 3) {
      return 'ไม่สามารถใช้รหัสนี้ได้ (ห้ามมีตัวเลขเหมือนกันตั้งแต่ 3 หลักขึ้นไป เช่น 1112, 1211)';
    }
  }
  if ('0123456789'.includes(clean) || '9876543210'.includes(clean)) {
    return 'ไม่สามารถใช้รหัสนี้ได้ (ห้ามเลขเรียงต่อเนื่อง 4 หลัก เช่น 1234, 9876)';
  }
  return null;
}

/** สุ่มรหัส PIN 4 หลักที่ปลอดภัยบนฝั่งเบราว์เซอร์ (ไม่ยิง API จนกว่าผู้ใช้จะกดยืนยัน) */
export function generateRandomSafePin(): string {
  const buf = new Uint32Array(1);
  for (let i = 0; i < 100; i++) {
    let num: number;
    if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
      window.crypto.getRandomValues(buf);
      num = buf[0] % 10000;
    } else {
      num = Math.floor(Math.random() * 10000);
    }
    const candidate = String(num).padStart(4, '0');
    if (!validateNewPinPattern(candidate)) {
      return candidate;
    }
  }
  return '4829';
}

function formatRpcFailure(error: { code?: string; message?: string } | null, fallback: string): string {
  if (!error) return fallback;
  const code = String(error.code || '');
  const msg = String(error.message || '');
  if (code === '57014' || msg.toLowerCase().includes('timeout')) {
    return 'ระบบใช้เวลาตรวจสอบนานเกินกำหนด (timeout) กรุณาลองใหม่อีกครั้ง';
  }
  return msg ? `${fallback} (${code ? `${code}: ` : ''}${msg})` : fallback;
}

export interface AdminStaffActionResult {
  ok: boolean;
  id?: string;
  updated_count?: number;
  actor_name?: string;
  error?: string;
  retry_after?: number;
  message?: string;
}

/** ลบ field `pin` / `pin_hash` ออกจากอ็อบเจกต์ผู้ใช้ก่อนเก็บลง state หรือ localStorage เสมอ */
export function stripSensitiveStaffFields<T extends Record<string, any>>(obj: T): Omit<T, 'pin' | 'pin_hash'> {
  const { pin: _pin, pin_hash: _pinHash, ...safe } = obj || ({} as T);
  return safe;
}

/** แปลงข้อมูลโปรไฟล์ที่คืนจาก RPC (login_with_pin / change_own_pin) ให้พร้อมเก็บใน localStorage โดยไม่มี PIN */
export function buildSanitizedAuthUser(
  raw: any,
  inferPrimaryFallback?: (name?: string | null, locations?: string[] | null) => string | null
): SanitizedAuthUser {
  const normalizedRole = String(raw?.role || 'staff').toLowerCase();
  const isReadOnly = Boolean(raw?.read_only) || normalizedRole === 'executive';
  const finalRole = isReadOnly ? 'executive' : normalizedRole;
  const locations: string[] = Array.isArray(raw?.locations)
    ? raw.locations.filter((x: any) => typeof x === 'string' && x.length > 0)
    : [];
  const savedPrimary = typeof raw?.primary_location === 'string' && raw.primary_location ? raw.primary_location : null;
  const primary_location =
    finalRole === 'staff' || finalRole === 'housekeeper'
      ? (savedPrimary && (locations.length === 0 || locations.includes(savedPrimary)) ? savedPrimary : null) ||
        locations[0] ||
        (inferPrimaryFallback ? inferPrimaryFallback(raw?.name, locations) : null)
      : null;

  return {
    id: String(raw?.id || ''),
    name: String(raw?.name || ''),
    role: finalRole,
    read_only: isReadOnly,
    locations,
    primary_location,
    can_clean: finalRole === 'staff' ? Boolean(raw?.can_clean) : false,
    permissions: resolveEffectivePermissions(finalRole, raw?.permissions || undefined),
  };
}

/** แปลงวินาทีที่ถูกล็อกจาก rate limit เป็นข้อความภาษาไทยที่อ่านง่าย */
export function formatPinRetryMessage(retryAfterSeconds?: number): string {
  const secs = Math.max(1, Number(retryAfterSeconds || 60));
  if (secs >= 60) {
    const mins = Math.ceil(secs / 60);
    return `กรอกรหัส PIN ผิดหลายครั้งเกินไป กรุณารอประมาณ ${mins} นาทีแล้วลองใหม่อีกครั้ง`;
  }
  return `กรอกรหัส PIN ผิดหลายครั้งเกินไป กรุณารอ ${secs} วินาทีแล้วลองใหม่อีกครั้ง`;
}

/** 1) เข้าสู่ระบบด้วย PIN ผ่าน RPC ฝั่งเซิร์ฟเวอร์ */
export async function loginWithPinRpc(
  pin: string,
  inferPrimaryFallback?: (name?: string | null, locations?: string[] | null) => string | null
): Promise<LoginWithPinResult> {
  const { data, error } = await supabase.rpc('login_with_pin', { p_pin: pin.trim() });
  if (error || !data || typeof data !== 'object') {
    return { ok: false, error: 'RPC_ERROR' };
  }
  const payload = data as any;
  if (!payload.ok || !payload.staff) {
    return {
      ok: false,
      error: String(payload.error || 'INVALID_PIN'),
      retry_after: typeof payload.retry_after === 'number' ? payload.retry_after : undefined,
    };
  }
  return {
    ok: true,
    must_change_pin: Boolean(payload.must_change_pin || payload.staff?.must_change_pin),
    staff: buildSanitizedAuthUser(payload.staff, inferPrimaryFallback),
  };
}

/** 2) เปลี่ยนรหัส PIN ของตัวเอง (ยืนยัน PIN เดิมก่อนตั้ง PIN ใหม่ 4 หลัก) */
export async function changeOwnPinRpc(
  oldPin: string,
  newPin: string,
  inferPrimaryFallback?: (name?: string | null, locations?: string[] | null) => string | null
): Promise<ChangePinResult> {
  const { data, error } = await supabase.rpc('change_own_pin', {
    p_old_pin: oldPin.trim(),
    p_new_pin: newPin.trim(),
  });
  if (error || !data || typeof data !== 'object') {
    return {
      ok: false,
      error: error?.code === '57014' ? 'TIMEOUT' : 'RPC_ERROR',
      message: formatRpcFailure(error, 'ไม่สามารถเปลี่ยนรหัส PIN ได้'),
    };
  }
  const payload = data as any;
  if (!payload.ok) {
    return {
      ok: false,
      staff_name: payload.staff_name ? String(payload.staff_name) : undefined,
      error: String(payload.error || 'FAILED'),
      retry_after: typeof payload.retry_after === 'number' ? payload.retry_after : undefined,
      message:
        payload.error === 'RATE_LIMITED'
          ? formatPinRetryMessage(payload.retry_after)
          : payload.error === 'DUPLICATE_PIN' || payload.error === 'PIN_NOT_ALLOWED'
          ? 'ไม่สามารถใช้รหัส PIN นี้ได้ กรุณาเลือกรหัสอื่น'
          : String(payload.message || 'เปลี่ยนรหัส PIN ไม่สำเร็จ'),
    };
  }
  return {
    ok: true,
    staff: payload.staff ? buildSanitizedAuthUser(payload.staff, inferPrimaryFallback) : undefined,
  };
}

/** 3) ตรวจ PIN ผู้จัดการ/แอดมิน (ไม่รวมบัญชี executive read-only) */
export async function verifyManagerPinRpc(pin: string): Promise<{ name: string; role: string } | null> {
  const clean = String(pin || '').trim();
  if (!clean) return null;
  const { data, error } = await supabase.rpc('verify_manager_pin', { p_pin: clean });
  if (error || !data || typeof data !== 'object') return null;
  const row = data as any;
  const role = String(row.role || '').toLowerCase();
  if (role !== 'admin' && role !== 'manager') return null;
  return { name: String(row.name || role), role };
}

/** 4) ค้นหาพนักงานด้วย PIN (ยืนยันผู้รับกะต่อ / ผู้รับเงินสด) */
export async function findStaffByPinRpc(pin: string): Promise<StaffBasicInfo | null> {
  const clean = String(pin || '').trim();
  if (!clean) return null;
  const { data, error } = await supabase.rpc('find_staff_by_pin', { p_pin: clean });
  if (error || !data || typeof data !== 'object') return null;
  const row = data as any;
  if (!row.id || !row.name) return null;
  return { id: String(row.id), name: String(row.name), role: String(row.role || 'staff').toLowerCase() };
}

/** 5) ค้นหาพนักงานด้วยชื่อ + PIN (ยืนยันเปิดกะ / ปิดกะ) */
export async function findStaffByNameAndPinRpc(name: string, pin: string): Promise<StaffBasicInfo | null> {
  const cleanName = String(name || '').trim();
  const cleanPin = String(pin || '').trim();
  if (!cleanName || !cleanPin) return null;
  const { data, error } = await supabase.rpc('find_staff_by_name_and_pin', {
    p_name: cleanName,
    p_pin: cleanPin,
  });
  if (error || !data || typeof data !== 'object') return null;
  const row = data as any;
  if (!row.id || !row.name) return null;
  return { id: String(row.id), name: String(row.name), role: String(row.role || 'staff').toLowerCase() };
}

/** 6) ดึงข้อมูลสาธารณะของพนักงานรายคน (ไม่มี PIN) */
export async function getStaffPublicRpc(staffId: string): Promise<StaffBasicInfo | null> {
  if (!staffId) return null;
  const { data, error } = await supabase.rpc('get_staff_public', { p_id: staffId });
  if (error || !data || typeof data !== 'object') return null;
  const row = data as any;
  if (!row.id) return null;
  return { id: String(row.id), name: String(row.name || ''), role: String(row.role || 'staff').toLowerCase() };
}

/** 7) ดึงรายชื่อพนักงานสำหรับหน้า Settings (ไม่มี pin / pin_hash) */
export async function listStaffPublicRpc(): Promise<{ data: StaffPublicSummary[]; error: string | null }> {
  const { data, error } = await supabase.rpc('list_staff_public');
  if (error) {
    return { data: [], error: error.message || 'ไม่สามารถโหลดรายชื่อผู้ใช้งานได้' };
  }
  const rows = Array.isArray(data) ? data : [];
  return {
    data: rows.map((s: any) => ({
      id: String(s.id),
      name: String(s.name || ''),
      role: String(s.role || 'staff').toLowerCase() as UserRole,
      rawRole: String(s.role || 'staff').toLowerCase(),
      is_active: s.is_active !== false,
      has_pin: Boolean(s.has_pin),
      must_change_pin: Boolean(s.must_change_pin),
      pin_updated_at: typeof s.pin_updated_at === 'string' ? s.pin_updated_at : null,
      created_at: typeof s.created_at === 'string' ? s.created_at : null,
    })),
    error: null,
  };
}

/** 8) แอดมิน/ผู้ดูแล เพิ่มหรือแก้ไขพนักงาน และตั้ง/รีเซ็ต PIN 4 หลัก */
export async function adminSaveStaffRpc(params: {
  actorPin: string;
  staffId?: string | null;
  name: string;
  role: UserRole;
  newPin?: string | null;
  mustChangePin?: boolean | null;
}): Promise<AdminStaffActionResult> {
  const { data, error } = await supabase.rpc('admin_save_staff', {
    p_actor_pin: params.actorPin.trim(),
    p_staff_id: params.staffId || null,
    p_name: params.name.trim(),
    p_role: params.role,
    p_new_pin: params.newPin && params.newPin.trim() ? params.newPin.trim() : null,
    p_must_change_pin: params.mustChangePin === undefined ? null : params.mustChangePin,
  });
  if (error || !data || typeof data !== 'object') {
    return {
      ok: false,
      error: error?.code === '57014' ? 'TIMEOUT' : 'RPC_ERROR',
      message: formatRpcFailure(error, 'บันทึกข้อมูลไม่สำเร็จ'),
    };
  }
  const payload = data as any;
  return {
    ok: Boolean(payload.ok),
    id: payload.id ? String(payload.id) : undefined,
    actor_name: payload.actor_name ? String(payload.actor_name) : undefined,
    error: payload.error ? String(payload.error) : undefined,
    retry_after: typeof payload.retry_after === 'number' ? payload.retry_after : undefined,
    message:
      payload.error === 'RATE_LIMITED'
        ? formatPinRetryMessage(payload.retry_after)
        : payload.error === 'DUPLICATE_PIN' || payload.error === 'PIN_NOT_ALLOWED'
        ? 'ไม่สามารถใช้รหัส PIN นี้ได้ กรุณาเลือกรหัสอื่น'
        : payload.message
        ? String(payload.message)
        : undefined,
  };
}

/** 9) แอดมิน/ผู้ดูแล ลบบัญชีพนักงาน */
export async function adminDeleteStaffRpc(actorPin: string, staffId: string): Promise<AdminStaffActionResult> {
  const { data, error } = await supabase.rpc('admin_delete_staff', {
    p_actor_pin: actorPin.trim(),
    p_staff_id: staffId,
  });
  if (error || !data || typeof data !== 'object') {
    return { ok: false, error: 'RPC_ERROR', message: error?.message || 'ลบข้อมูลไม่สำเร็จ' };
  }
  const payload = data as any;
  return {
    ok: Boolean(payload.ok),
    actor_name: payload.actor_name ? String(payload.actor_name) : undefined,
    error: payload.error ? String(payload.error) : undefined,
    message: payload.message ? String(payload.message) : undefined,
  };
}

/** 10) สั่งบังคับเปลี่ยน PIN ตอนล็อกอินรอบถัดไป (รายคน หรือทั้งระบบ) */
export async function adminRequirePinResetRpc(params: {
  actorPin: string;
  staffId?: string | null;
  includeSelf?: boolean;
  required?: boolean;
}): Promise<AdminStaffActionResult> {
  const { data, error } = await supabase.rpc('admin_require_pin_reset', {
    p_actor_pin: params.actorPin.trim(),
    p_staff_id: params.staffId || null,
    p_include_self: Boolean(params.includeSelf),
    p_required: params.required !== false,
  });
  if (error || !data || typeof data !== 'object') {
    return { ok: false, error: 'RPC_ERROR', message: error?.message || 'อัปเดตสถานะเปลี่ยน PIN ไม่สำเร็จ' };
  }
  const payload = data as any;
  return {
    ok: Boolean(payload.ok),
    updated_count: typeof payload.updated_count === 'number' ? payload.updated_count : 0,
    actor_name: payload.actor_name ? String(payload.actor_name) : undefined,
    error: payload.error ? String(payload.error) : undefined,
    message: payload.message ? String(payload.message) : undefined,
  };
}
