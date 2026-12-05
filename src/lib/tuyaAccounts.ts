export interface TuyaAccountItem {
  id: string;
  label: string;
  accessId: string;
  accessSecret: string;
  startDate: string; // YYYY-MM-DD
  extended6Months?: boolean;
  /** 'active' = ดึงข้อมูลจริงพร้อมกันได้หลายบัญชีในวงเดียว | 'standby' = สำรองรอสลับรอบ 1+6 เดือน (ไม่ใช้โควตาจนกว่าจะสลับ/failover) */
  status: 'active' | 'standby';
  /** สถานที่ที่กำหนดให้บัญชีนี้รับผิดชอบ (เช่น ['ซามีญ่า'], ['ซอย1']) */
  assignedLocations?: string[];
}

export interface TuyaDeviceGroup {
  groupIndex: number; // 1, 2, 3, 4 (รองรับครบแผนระยะยาว 4 วง)
  groupName: string;
  targetPlan: string; // ผังเป้าหมายระยะยาวกำกับไว้บนการ์ด
  activeAccountId: string; // คงไว้เพื่อความเข้ากันได้ย้อนหลัง (ชี้ไปยังบัญชี active ตัวแรกของวง)
  accounts: TuyaAccountItem[];
}

export interface TuyaAccountQuotaEntry {
  calls_used_this_month: number;
  last_reset_date: string;
  last_call_at?: string;
}

export type TuyaQuotaByAccountMap = Record<string, TuyaAccountQuotaEntry>;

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

export const TUYA_TOTAL_GROUPS = 4;
export const TUYA_MAX_DEVICES_PER_ACCOUNT = 50;
export const TUYA_MONTHLY_QUOTA_PER_ACCOUNT = 53909; // 0.2 USD / 3.71 USD * 1,000,000 calls/month
export const TUYA_ONLINE_CHECK_INTERVAL_MINUTES = 7.5; // 7 นาที 30 วินาที
export const TUYA_TRIAL_DAYS = 30;
export const TUYA_EXTENSION_DAYS = 180;
export const TUYA_TOTAL_DAYS = TUYA_TRIAL_DAYS + TUYA_EXTENSION_DAYS;

export const ALL_HOTEL_LOCATIONS = [
  'ซอย1',
  'ซอย2',
  'ซามีญ่า',
  'โรงแรม 3 ชั้น',
  'โรงแรม 8 ชั้น',
] as const;

export const DEFAULT_GROUP_CONFIGS: { groupIndex: number; defaultName: string; targetPlan: string }[] = [
  {
    groupIndex: 1,
    defaultName: 'วงที่ 1',
    targetPlan: 'เป้าหมายระยะยาว: ซอย 1 (≤40) + โรงแรม 8 ชั้น (8 ห้อง) • ≤48 เครื่อง',
  },
  {
    groupIndex: 2,
    defaultName: 'วงที่ 2',
    targetPlan: 'เป้าหมายระยะยาว: ซอย 2 (≤40) + โรงแรม 8 ชั้น (8 ห้อง) • ≤48 เครื่อง',
  },
  {
    groupIndex: 3,
    defaultName: 'วงที่ 3',
    targetPlan: 'เป้าหมายระยะยาว: ซามีญ่า (~19) + โรงแรม 3 ชั้น (<30) • ≤49 เครื่อง',
  },
  {
    groupIndex: 4,
    defaultName: 'วงที่ 4',
    targetPlan: 'เป้าหมายระยะยาว: โรงแรม 8 ชั้น ส่วนที่เหลือ • <44 เครื่อง',
  },
];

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

/** คืนค่าบัญชีทั้งหมดในวงที่เปิดสถานะ 'active' (ทำงานคู่ขนานพร้อมกันได้หลายบัญชี เช่น 2 บัญชี = 100 เครื่อง) */
export function getActiveAccountsForGroup(group: TuyaDeviceGroup): TuyaAccountItem[] {
  if (!group.accounts || group.accounts.length === 0) return [];
  return group.accounts.filter((a) => a.status !== 'standby' && a.accessId && a.accessSecret);
}

/** คืนค่าบัญชีสำรอง ('standby') ในวงเดียวกัน */
export function getStandbyAccountsForGroup(group: TuyaDeviceGroup): TuyaAccountItem[] {
  if (!group.accounts || group.accounts.length === 0) return [];
  return group.accounts.filter((a) => a.status === 'standby' && a.accessId && a.accessSecret);
}

/** คืนค่าบัญชี Active ตัวแรกของวง (เพื่อความเข้ากันได้ย้อนหลัง) */
export function getActiveAccountForGroup(group: TuyaDeviceGroup): TuyaAccountItem | null {
  const actives = getActiveAccountsForGroup(group);
  if (actives.length > 0) {
    return actives.find((a) => a.id === group.activeAccountId) || actives[0];
  }
  return group.accounts.find((a) => a.accessId && a.accessSecret) || group.accounts[0] || null;
}

/**
 * แปลงข้อมูล tuya_api_keys (รองรับทั้งรูปแบบ groups 3/4 วง และ keys เดิม) ให้เป็น 4 วงตามแผนระยะยาว
 */
export function normalizeTuyaGroups(rawValue: any, legacyKeyStartDate?: string | null): TuyaDeviceGroup[] {
  if (rawValue && Array.isArray(rawValue.groups) && rawValue.groups.length > 0) {
    const out: TuyaDeviceGroup[] = [];
    for (let i = 0; i < TUYA_TOTAL_GROUPS; i++) {
      const def = DEFAULT_GROUP_CONFIGS[i];
      const g = rawValue.groups[i];
      if (g) {
        const accounts: TuyaAccountItem[] = Array.isArray(g.accounts)
          ? g.accounts.map((a: any, aIdx: number) => {
              // อัปเกรดข้อมูลเดิมที่ยังไม่มี field status: ตัวที่ตรง activeAccountId = active, อื่นๆ = standby
              const inferredStatus: 'active' | 'standby' =
                a.status === 'active' || a.status === 'standby'
                  ? a.status
                  : !g.activeAccountId || a.id === g.activeAccountId
                  ? 'active'
                  : 'standby';
              return {
                id: String(a.id || createAccountId(i + 1, `a${aIdx + 1}`)),
                label: String(a.label || ''),
                accessId: String(a.accessId || '').trim(),
                accessSecret: String(a.accessSecret || '').trim(),
                startDate: toDateInputStr(a.startDate),
                ...(typeof a.extended6Months === 'boolean' ? { extended6Months: a.extended6Months } : {}),
                status: inferredStatus,
                assignedLocations: Array.isArray(a.assignedLocations) ? a.assignedLocations : [],
              };
            })
          : [];
        const firstActive = accounts.find((a) => a.status === 'active') || accounts[0];
        out.push({
          groupIndex: i + 1,
          groupName: String(g.groupName || def.defaultName),
          targetPlan: String(g.targetPlan || def.targetPlan),
          activeAccountId: firstActive?.id || '',
          accounts,
        });
      } else {
        out.push({
          groupIndex: i + 1,
          groupName: def.defaultName,
          targetPlan: def.targetPlan,
          activeAccountId: '',
          accounts: [],
        });
      }
    }
    return out;
  }

  // แปลงจากรูปแบบเดิม (keys[] หรือ single accessId)
  const legacyKeys: any[] = Array.isArray(rawValue?.keys)
    ? rawValue.keys
    : rawValue?.accessId
    ? [{ accessId: rawValue.accessId, accessSecret: rawValue.accessSecret }]
    : [];

  return DEFAULT_GROUP_CONFIGS.map((def, i) => {
    const k = legacyKeys[i];
    const accounts: TuyaAccountItem[] = [];

    if (k && (k.accessId || k.accessSecret)) {
      accounts.push({
        id: createAccountId(def.groupIndex, 'main'),
        label: String(k.label || ''),
        accessId: String(k.accessId || '').trim(),
        accessSecret: String(k.accessSecret || '').trim(),
        startDate: toDateInputStr(k.startDate) || (i === 0 ? toDateInputStr(legacyKeyStartDate) : ''),
        ...(typeof k.extended6Months === 'boolean' ? { extended6Months: k.extended6Months } : {}),
        status: k.role === 'standby' ? 'standby' : 'active',
        assignedLocations: [],
      });
    }

    if (k && (k.standbyAccessId || k.standbyAccessSecret)) {
      accounts.push({
        id: createAccountId(def.groupIndex, 'standby'),
        label: String(k.standbyLabel || 'บัญชีสำรอง'),
        accessId: String(k.standbyAccessId || '').trim(),
        accessSecret: String(k.standbyAccessSecret || '').trim(),
        startDate: toDateInputStr(k.standbyStartDate),
        extended6Months: false,
        status: 'standby',
        assignedLocations: [],
      });
    }

    return {
      groupIndex: def.groupIndex,
      groupName: def.defaultName,
      targetPlan: def.targetPlan,
      activeAccountId: accounts[0]?.id || '',
      accounts,
    };
  });
}

/**
 * สร้าง payload สำหรับบันทึกลง system_settings.tuya_api_keys
 * เก็บทั้ง `groups` (4 วง Multi-Active) และ `keys` (รายการคีย์ Active ทั้งหมดเพื่อความเข้ากันได้ย้อนหลัง 100%)
 */
export function buildTuyaSettingsPayload(groups: TuyaDeviceGroup[]) {
  const cleanedGroups: TuyaDeviceGroup[] = DEFAULT_GROUP_CONFIGS.map((def, i) => {
    const g = groups[i];
    const accounts: TuyaAccountItem[] = (g?.accounts || []).map((a, aIdx) => ({
      id: a.id || createAccountId(def.groupIndex, `a${aIdx + 1}`),
      label: (a.label || '').trim(),
      accessId: (a.accessId || '').trim(),
      accessSecret: (a.accessSecret || '').trim(),
      startDate: toDateInputStr(a.startDate),
      ...(typeof a.extended6Months === 'boolean' ? { extended6Months: a.extended6Months } : {}),
      status: a.status === 'standby' ? 'standby' : 'active',
      assignedLocations: Array.isArray(a.assignedLocations) ? a.assignedLocations.filter(Boolean) : [],
    }));
    const firstActive = accounts.find((a) => a.status === 'active' && a.accessId && a.accessSecret) || accounts[0];
    return {
      groupIndex: def.groupIndex,
      groupName: (g?.groupName || def.defaultName).trim(),
      targetPlan: (g?.targetPlan || def.targetPlan).trim(),
      activeAccountId: firstActive?.id || '',
      accounts,
    };
  });

  // รวมบัญชี Active ทั้งหมดจากทุกวงลงใน keys[] เพื่อให้ API เก่าที่อ่านแค่ .keys ทำงานได้ครบทุกบัญชี
  const legacyKeys: TuyaKeyAccount[] = [];
  cleanedGroups.forEach((g) => {
    getActiveAccountsForGroup(g).forEach((acc) => {
      legacyKeys.push({
        accessId: acc.accessId,
        accessSecret: acc.accessSecret,
        label: acc.label || g.groupName,
        role: 'active',
        startDate: acc.startDate || '',
        ...(typeof acc.extended6Months === 'boolean' ? { extended6Months: acc.extended6Months } : {}),
      });
    });
  });

  return {
    groups: cleanedGroups,
    keys: legacyKeys,
  };
}
