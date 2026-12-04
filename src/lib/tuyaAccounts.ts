export interface TuyaKeyAccount {
  accessId: string;
  accessSecret: string;
  label?: string;
  role?: 'active' | 'standby';
  startDate?: string; // YYYY-MM-DD
  extended6Months?: boolean;
  standbyAccessId?: string;
  standbyAccessSecret?: string;
  standbyLabel?: string;
  standbyStartDate?: string; // YYYY-MM-DD
}

export interface TuyaAccountLifecycle {
  hasStartDate: boolean;
  startDateStr: string;
  phaseLabel: string;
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
  const daysUsed = Math.max(0, Math.floor((now.getTime() - start.getTime()) / (1000 * 3600 * 24)));

  // หากผู้ใช้ยังไม่ได้ระบุ extended6Months แต่ใช้งานเกิน 30 วันแล้ว ให้ตีความว่าขยาย 6 เดือนแล้วโดยอัตโนมัติ (แก้ไขได้ตลอด)
  const isExtended = extended6Months !== undefined ? extended6Months : daysUsed > TUYA_TRIAL_DAYS;

  if (!isExtended) {
    const daysLeft = Math.max(0, TUYA_TRIAL_DAYS - daysUsed);
    const totalDaysLeft = Math.max(0, TUYA_TOTAL_DAYS - daysUsed);
    const expiryDate = new Date(start.getTime() + TUYA_TRIAL_DAYS * 86400000);
    const progressPercent = Math.min(100, (daysUsed / TUYA_TRIAL_DAYS) * 100);
    const severity: TuyaAccountLifecycle['severity'] =
      daysLeft <= 1 ? 'critical' : daysLeft <= 7 ? 'warning' : 'ok';

    return {
      hasStartDate: true,
      startDateStr: ymd,
      phaseLabel: daysLeft === 0 ? 'ครบ 1 เดือน (ต้องกดต่ออายุ 6 เดือน)' : 'ช่วงทดลองฟรี (เดือนที่ 1)',
      daysUsed,
      phaseTotalDays: TUYA_TRIAL_DAYS,
      daysLeft,
      totalDaysLeft,
      progressPercent,
      expiryDate,
      needsExtend6Months: daysLeft <= 7,
      needsKeyReplacement: false,
      severity,
    };
  }

  // ขยายเวลา 6 เดือนแล้ว (นับรวม 1+6 = 210 วัน)
  const totalDaysLeft = Math.max(0, TUYA_TOTAL_DAYS - daysUsed);
  const expiryDate = new Date(start.getTime() + TUYA_TOTAL_DAYS * 86400000);
  const progressPercent = Math.min(100, (daysUsed / TUYA_TOTAL_DAYS) * 100);
  const severity: TuyaAccountLifecycle['severity'] =
    totalDaysLeft <= 1 ? 'critical' : totalDaysLeft <= 14 ? 'warning' : 'ok';

  return {
    hasStartDate: true,
    startDateStr: ymd,
    phaseLabel: totalDaysLeft === 0 ? 'ครบกำหนด 7 เดือน (ควรเปลี่ยนคีย์ใหม่)' : 'ขยายเวลาแล้ว (1+6 เดือน)',
    daysUsed,
    phaseTotalDays: TUYA_TOTAL_DAYS,
    daysLeft: totalDaysLeft,
    totalDaysLeft,
    progressPercent,
    expiryDate,
    needsExtend6Months: false,
    needsKeyReplacement: totalDaysLeft <= 14,
    severity,
  };
}

export function normalizeTuyaKeys(rawValue: any, legacyKeyStartDate?: string | null): TuyaKeyAccount[] {
  const empty = (idx: number): TuyaKeyAccount => ({
    accessId: '',
    accessSecret: '',
    label: '',
    role: idx === 2 ? 'standby' : 'active',
    startDate: '',
    extended6Months: undefined,
    standbyAccessId: '',
    standbyAccessSecret: '',
    standbyLabel: '',
    standbyStartDate: '',
  });

  const out: TuyaKeyAccount[] = [empty(0), empty(1), empty(2)];

  if (rawValue && Array.isArray(rawValue.keys)) {
    rawValue.keys.forEach((k: any, i: number) => {
      if (i < 3 && k) {
        out[i] = {
          accessId: String(k.accessId || '').trim(),
          accessSecret: String(k.accessSecret || '').trim(),
          label: String(k.label || ''),
          role: k.role === 'standby' || k.role === 'active' ? k.role : (i === 2 && !k.accessId ? 'standby' : 'active'),
          startDate: toDateInputStr(k.startDate) || (i === 0 ? toDateInputStr(legacyKeyStartDate) : ''),
          extended6Months: typeof k.extended6Months === 'boolean' ? k.extended6Months : undefined,
          standbyAccessId: String(k.standbyAccessId || '').trim(),
          standbyAccessSecret: String(k.standbyAccessSecret || '').trim(),
          standbyLabel: String(k.standbyLabel || ''),
          standbyStartDate: toDateInputStr(k.standbyStartDate),
        };
      }
    });
  } else if (rawValue?.accessId) {
    out[0] = {
      ...out[0],
      accessId: String(rawValue.accessId || '').trim(),
      accessSecret: String(rawValue.accessSecret || '').trim(),
      startDate: toDateInputStr(legacyKeyStartDate),
    };
  }

  return out;
}
