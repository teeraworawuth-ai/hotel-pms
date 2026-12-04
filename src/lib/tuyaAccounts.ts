export interface TuyaAccountItem {
  id: string;
  label: string;
  accessId: string;
  accessSecret: string;
  startDate: string; // YYYY-MM-DD
  extended6Months?: boolean;
}

export interface TuyaDeviceGroup {
  groupIndex: number; // 1, 2, 3 (รองรับวงละ 50 เครื่อง รวม 150 เครื่อง)
  groupName: string;
  activeAccountId: string;
  accounts: TuyaAccountItem[];
}

// โครงสร้างเดิม (คงไว้เพื่อความเข้ากันได้ย้อนหลัง)
export interface TuyaKeyAccount {
  accessId: string;
  accessSecret: string;
  label?: string;
  role?: 'active' | 'standby';
  startDate?: string;
  extended6Months?: boolean;
  standbyAccessId?: string;
  standbyAccessSecret?: string;
  standbyLabel?: string;
  standbyStartDate?: string;
}

export interface TuyaAccountLifecycle {
  hasStartDate: boolean;
  startDateStr: string;
  phaseLabel: string;
  isExtended: boolean;
  daysUsed: number;
  phaseTotalDays: number;
  daysLeft: number | null;
  totalDaysLeft: number | null;
  progressPercent: number;
  expiryDate: Date | null;
  needsExtend6Months: boolean;
  needsKeyReplacement: boolean;
  severity: 'ok' | 'warning' | 'critical' | 'unknown';
}

export const TUYA_MAX_DEVICES_PER_ACCOUNT = 50;
export const TUYA_TRIAL_DAYS = 30;
export const TUYA_EXTENSION_DAYS = 180;
export const TUYA_TOTAL_DAYS = TUYA_TRIAL_DAYS + TUYA_EXTENSION_DAYS; // 210 วัน (1+6 เดือน)

export function createAccountId(groupIndex: number, suffix?: string): string {
  return `g${groupIndex}_${suffix || `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`}`;
}

export function toDateInputStr(isoOrYmd?: string | null): string {
  if (!isoOrYmd) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoOrYmd)) return isoOrYmd;
  const d = new Date(isoOrYmd);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

export function formatThaiShortDate(d?: Date | string | null): string {
  if (!d) return '-';
  const dt = typeof d === 'string' ? new Date(d) : d;
  if (Number.isNaN(dt.getTime())) return '-';
  return dt.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' });
}

function addCalendarMonths(base: Date, months: number): Date {
  const targetMonth = base.getMonth() + months;
  const result = new Date(base.getFullYear(), targetMonth, base.getDate());
  // กรณีวันที่ปลายเดือนเกินจำนวนวันของเดือนปลายทาง (เช่น 31 ม.ค. + 1 เดือน) ให้ปัดเป็นวันสุดท้ายของเดือนนั้น
  if (result.getMonth() !== ((targetMonth % 12) + 12) % 12) {
    return new Date(base.getFullYear(), targetMonth + 1, 0);
  }
  return result;
}

export function computeAccountLifecycle(
  startDateStr?: string | null,
  extended6Months?: boolean
): TuyaAccountLifecycle {
  const ymd = toDateInputStr(startDateStr);
  if (!ymd) {
    return {
      hasStartDate: false,
      startDateStr: '',
      phaseLabel: 'ยังไม่ระบุวันเริ่มคีย์',
      isExtended: false,
      daysUsed: 0,
      phaseTotalDays: TUYA_TRIAL_DAYS,
      daysLeft: null,
      totalDaysLeft: null,
      progressPercent: 0,
      expiryDate: null,
      needsExtend6Months: false,
      needsKeyReplacement: false,
      severity: 'unknown',
    };
  }

  const start = new Date(`${ymd}T00:00:00`);
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const daysUsed = Math.max(0, Math.floor((todayStart.getTime() - start.getTime()) / 86400000));

  const trialExpiryDate = addCalendarMonths(start, 1);
  const fullExpiryDate = addCalendarMonths(start, 7);
  const trialTotalDays = Math.max(1, Math.round((trialExpiryDate.getTime() - start.getTime()) / 86400000));
  const fullTotalDays = Math.max(1, Math.round((fullExpiryDate.getTime() - start.getTime()) / 86400000));

  // หากยังไม่ได้ตั้งค่า extended6Months ชัดเจน และใช้งานเกินเดือนแรกแล้ว ให้ตีความว่าขยาย 6 เดือนแล้ว (แก้กลับได้เสมอ)
  const isExtended = extended6Months !== undefined ? extended6Months : daysUsed > trialTotalDays;

  if (!isExtended) {
    const daysLeft = Math.max(0, Math.ceil((trialExpiryDate.getTime() - todayStart.getTime()) / 86400000));
    const totalDaysLeft = Math.max(0, Math.ceil((fullExpiryDate.getTime() - todayStart.getTime()) / 86400000));
    const progressPercent = Math.min(100, (daysUsed / trialTotalDays) * 100);
    const severity: TuyaAccountLifecycle['severity'] =
      daysLeft <= 1 ? 'critical' : daysLeft <= 7 ? 'warning' : 'ok';

    return {
      hasStartDate: true,
      startDateStr: ymd,
      phaseLabel: daysLeft === 0 ? 'ครบ 1 เดือน (ต้องกดขยายเวลา +6 เดือน)' : 'ช่วงทดลองฟรี (เดือนที่ 1)',
      isExtended: false,
      daysUsed,
      phaseTotalDays: trialTotalDays,
      daysLeft,
      totalDaysLeft,
      progressPercent,
      expiryDate: trialExpiryDate,
      needsExtend6Months: daysLeft <= 7,
      needsKeyReplacement: false,
      severity,
    };
  }

  const totalDaysLeft = Math.max(0, Math.ceil((fullExpiryDate.getTime() - todayStart.getTime()) / 86400000));
  const progressPercent = Math.min(100, (daysUsed / fullTotalDays) * 100);
  const severity: TuyaAccountLifecycle['severity'] =
    totalDaysLeft <= 1 ? 'critical' : totalDaysLeft <= 14 ? 'warning' : 'ok';

  return {
    hasStartDate: true,
    startDateStr: ymd,
    phaseLabel: totalDaysLeft === 0 ? 'ครบกำหนด 7 เดือน (ควรสลับไปใช้บัญชีใหม่)' : 'ขยายเวลาแล้ว (+6 เดือน)',
    isExtended: true,
    daysUsed,
    phaseTotalDays: fullTotalDays,
    daysLeft: totalDaysLeft,
    totalDaysLeft,
    progressPercent,
    expiryDate: fullExpiryDate,
    needsExtend6Months: false,
    needsKeyReplacement: totalDaysLeft <= 14,
    severity,
  };
}

export function getActiveAccountForGroup(group: TuyaDeviceGroup): TuyaAccountItem | null {
  if (!group.accounts || group.accounts.length === 0) return null;
  const found = group.accounts.find((a) => a.id === group.activeAccountId && a.accessId && a.accessSecret);
  if (found) return found;
  return group.accounts.find((a) => a.accessId && a.accessSecret) || group.accounts[0] || null;
}

/**
 * แปลงข้อมูล tuya_api_keys (รองรับทั้งรูปแบบ groups ใหม่ และ keys เดิม) ให้เป็น 3 วงอุปกรณ์
 */
export function normalizeTuyaGroups(rawValue: any, legacyKeyStartDate?: string | null): TuyaDeviceGroup[] {
  const defaultGroupNames = ['วงที่ 1', 'วงที่ 2', 'วงที่ 3 (รองรับขยายเพิ่ม / สำรอง)'];

  // 1. หากมีโครงสร้าง groups อยู่แล้ว
  if (rawValue && Array.isArray(rawValue.groups) && rawValue.groups.length > 0) {
    const out: TuyaDeviceGroup[] = [];
    for (let i = 0; i < 3; i++) {
      const g = rawValue.groups[i];
      if (g) {
        const accounts: TuyaAccountItem[] = Array.isArray(g.accounts)
          ? g.accounts.map((a: any, aIdx: number) => ({
              id: String(a.id || createAccountId(i + 1, `a${aIdx + 1}`)),
              label: String(a.label || ''),
              accessId: String(a.accessId || '').trim(),
              accessSecret: String(a.accessSecret || '').trim(),
              startDate: toDateInputStr(a.startDate),
              ...(typeof a.extended6Months === 'boolean' ? { extended6Months: a.extended6Months } : {}),
            }))
          : [];
        const activeId =
          accounts.some((a) => a.id === g.activeAccountId)
            ? String(g.activeAccountId)
            : accounts[0]?.id || '';
        out.push({
          groupIndex: i + 1,
          groupName: String(g.groupName || defaultGroupNames[i]),
          activeAccountId: activeId,
          accounts,
        });
      } else {
        out.push({
          groupIndex: i + 1,
          groupName: defaultGroupNames[i],
          activeAccountId: '',
          accounts: [],
        });
      }
    }
    return out;
  }

  // 2. แปลงจากรูปแบบเดิม (keys[0..2] หรือ single accessId)
  const legacyKeys: any[] = Array.isArray(rawValue?.keys)
    ? rawValue.keys
    : rawValue?.accessId
    ? [{ accessId: rawValue.accessId, accessSecret: rawValue.accessSecret }]
    : [];

  return [0, 1, 2].map((i) => {
    const k = legacyKeys[i];
    const accounts: TuyaAccountItem[] = [];

    if (k && (k.accessId || k.accessSecret)) {
      accounts.push({
        id: createAccountId(i + 1, 'main'),
        label: String(k.label || ''),
        accessId: String(k.accessId || '').trim(),
        accessSecret: String(k.accessSecret || '').trim(),
        startDate: toDateInputStr(k.startDate) || (i === 0 ? toDateInputStr(legacyKeyStartDate) : ''),
        ...(typeof k.extended6Months === 'boolean' ? { extended6Months: k.extended6Months } : {}),
      });
    }

    if (k && (k.standbyAccessId || k.standbyAccessSecret)) {
      accounts.push({
        id: createAccountId(i + 1, 'standby'),
        label: String(k.standbyLabel || 'บัญชีสำรอง'),
        accessId: String(k.standbyAccessId || '').trim(),
        accessSecret: String(k.standbyAccessSecret || '').trim(),
        startDate: toDateInputStr(k.standbyStartDate),
        extended6Months: false,
      });
    }

    return {
      groupIndex: i + 1,
      groupName: defaultGroupNames[i],
      activeAccountId: accounts[0]?.id || '',
      accounts,
    };
  });
}

/**
 * สร้าง payload สำหรับบันทึกลง system_settings.tuya_api_keys
 * เก็บทั้ง `groups` (โครงสร้างใหม่) และ `keys` (เพื่อความเข้ากันได้ย้อนหลัง 100%)
 */
export function buildTuyaSettingsPayload(groups: TuyaDeviceGroup[]) {
  const cleanedGroups: TuyaDeviceGroup[] = groups.slice(0, 3).map((g, i) => {
    const accounts = (g.accounts || []).map((a, aIdx) => ({
      id: a.id || createAccountId(i + 1, `a${aIdx + 1}`),
      label: (a.label || '').trim(),
      accessId: (a.accessId || '').trim(),
      accessSecret: (a.accessSecret || '').trim(),
      startDate: toDateInputStr(a.startDate),
      ...(typeof a.extended6Months === 'boolean' ? { extended6Months: a.extended6Months } : {}),
    }));
    const validActive = accounts.find((a) => a.id === g.activeAccountId && a.accessId && a.accessSecret);
    const fallbackActive = accounts.find((a) => a.accessId && a.accessSecret) || accounts[0];
    return {
      groupIndex: i + 1,
      groupName: (g.groupName || `วงที่ ${i + 1}`).trim(),
      activeAccountId: validActive?.id || fallbackActive?.id || '',
      accounts,
    };
  });

  const legacyKeys: TuyaKeyAccount[] = cleanedGroups.map((g, i) => {
    const active = getActiveAccountForGroup(g);
    const firstStandby = g.accounts.find(
      (a) => a.id !== active?.id && a.accessId && a.accessSecret
    );
    return {
      accessId: active?.accessId || '',
      accessSecret: active?.accessSecret || '',
      label: active?.label || g.groupName,
      role: i === 2 && !active?.accessId ? 'standby' : 'active',
      startDate: active?.startDate || '',
      ...(typeof active?.extended6Months === 'boolean' ? { extended6Months: active.extended6Months } : {}),
      standbyAccessId: firstStandby?.accessId || '',
      standbyAccessSecret: firstStandby?.accessSecret || '',
      standbyLabel: firstStandby?.label || '',
      standbyStartDate: firstStandby?.startDate || '',
    };
  });

  return {
    groups: cleanedGroups,
    keys: legacyKeys,
  };
}
