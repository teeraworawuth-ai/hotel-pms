import { PrimaryRoomType } from './earlyCheckin';

export interface LateCheckoutBandRates {
  single: number; // เตียงเดี่ยว
  double: number; // เตียงคู่
  house: number;  // บ้าน
}

export interface OvernightLateCheckoutRates {
  band1_1330_1429: LateCheckoutBandRates;
  band2_1430_1529: LateCheckoutBandRates;
}

export interface ShortStayLateCheckoutRates {
  band1_030_114: LateCheckoutBandRates;
  band2_115_214: LateCheckoutBandRates;
  band3_215_244: LateCheckoutBandRates;
}

export interface LateCheckoutRates {
  overnight: OvernightLateCheckoutRates;
  shortStay: ShortStayLateCheckoutRates;
}

export interface OvernightLateBandConfig {
  key: keyof OvernightLateCheckoutRates;
  name: string;
  timeRange: string;
  clockRange: string;
  minOverdueMinutes: number; // รวม (นับจากเวลาเช็คเอาท์ 12:00 น.)
  maxOverdueMinutes: number; // ไม่รวม (เช่น < 150 คือถึง 14:29:59)
  startClockMinutes: number; // 13:30 = 810
  endClockMinutes: number;   // 14:29 = 869
}

export interface ShortStayLateBandConfig {
  key: keyof ShortStayLateCheckoutRates;
  name: string;
  offsetRange: string;
  minOverdueMinutes: number; // รวม (นับจาก check_out_time ของห้องชั่วคราว)
  maxOverdueMinutes: number | null; // null = ไม่มีเพดานบน (บังคับออกตั้งแต่ช่วงนี้เป็นต้นไป)
  isMandatoryCheckout: boolean;
}

// ค้างคืน (อิงเช็คเอาท์มาตรฐาน 12:00 น.)
// - 12:00:00 - 13:29:59 (0 - 89.99 นาที): ผ่อนผัน ฟรี
// - 13:30:00 - 14:29:59 (90 - 149.99 นาที): ช่วงที่ 1
// - 14:30:00 - 15:29:59 (150 - 209.99 นาที): ช่วงที่ 2 (ชั่วโมงสุดท้ายก่อนบังคับพักต่อ)
// - 15:30:00+ (>= 210 นาที): บังคับพักต่อ +1 คืน (เว้นแต่มีคิวจองห้องเดียวกันวันนี้ -> ห้ามบังคับพักต่อ และตรึงค่าปรับที่ช่วงที่ 2)
export const OVERNIGHT_GRACE_MINUTES = 90;
export const OVERNIGHT_FORCE_EXTEND_MINUTES = 210; // 15:30 น.
export const OVERNIGHT_URGENT_WARNING_MINUTES = 180; // 15:00 น. (30 นาทีก่อนบังคับพักต่อ)

export const OVERNIGHT_LATE_BANDS: OvernightLateBandConfig[] = [
  {
    key: 'band1_1330_1429',
    name: 'ช่วงที่ 1',
    timeRange: '13:30 – 14:29:59 น.',
    clockRange: '13:30 – 14:29',
    minOverdueMinutes: 90,
    maxOverdueMinutes: 150,
    startClockMinutes: 13 * 60 + 30,
    endClockMinutes: 14 * 60 + 29,
  },
  {
    key: 'band2_1430_1529',
    name: 'ช่วงที่ 2 (ชม.สุดท้ายก่อนบังคับพักต่อ)',
    timeRange: '14:30 – 15:29:59 น.',
    clockRange: '14:30 – 15:29',
    minOverdueMinutes: 150,
    maxOverdueMinutes: 210,
    startClockMinutes: 14 * 60 + 30,
    endClockMinutes: 15 * 60 + 29,
  },
];

// ชั่วคราว (อิงจากเวลาครบกำหนดเช็คเอาท์ของห้องนั้น)
// - +0:00:00 - +0:29:59 (0 - 29.99 นาที): ผ่อนผัน ฟรี
// - +0:30:00 - +1:14:59 (30 - 74.99 นาที): ช่วงที่ 1
// - +1:15:00 - +2:14:59 (75 - 134.99 นาที): ช่วงที่ 2
// - +2:15:00 - +2:44:59 (>= 135 นาที): ช่วงที่ 3 (บังคับให้ออกทันที + คิดค่าปรับช่วงที่ 3)
export const SHORT_STAY_GRACE_MINUTES = 30;
export const SHORT_STAY_MANDATORY_CHECKOUT_MINUTES = 135; // +2:15:00

export const SHORT_STAY_LATE_BANDS: ShortStayLateBandConfig[] = [
  {
    key: 'band1_030_114',
    name: 'ช่วงที่ 1',
    offsetRange: '+0:30:00 – +1:14:59',
    minOverdueMinutes: 30,
    maxOverdueMinutes: 75,
    isMandatoryCheckout: false,
  },
  {
    key: 'band2_115_214',
    name: 'ช่วงที่ 2',
    offsetRange: '+1:15:00 – +2:14:59',
    minOverdueMinutes: 75,
    maxOverdueMinutes: 135,
    isMandatoryCheckout: false,
  },
  {
    key: 'band3_215_244',
    name: 'ช่วงที่ 3 (บังคับเช็คเอาท์ทันที)',
    offsetRange: '+2:15:00 – +2:44:59 (บังคับออกทันที)',
    minOverdueMinutes: 135,
    maxOverdueMinutes: null,
    isMandatoryCheckout: true,
  },
];

export const DEFAULT_LATE_CHECKOUT_RATES: LateCheckoutRates = {
  overnight: {
    band1_1330_1429: { single: 150, double: 250, house: 400 },
    band2_1430_1529: { single: 250, double: 450, house: 700 },
  },
  shortStay: {
    band1_030_114: { single: 100, double: 150, house: 200 },
    band2_115_214: { single: 200, double: 300, house: 400 },
    band3_215_244: { single: 300, double: 450, house: 600 },
  },
};

export function mergeLateCheckoutRates(raw?: any): LateCheckoutRates {
  return {
    overnight: {
      band1_1330_1429: {
        ...DEFAULT_LATE_CHECKOUT_RATES.overnight.band1_1330_1429,
        ...(raw?.overnight?.band1_1330_1429 || {}),
      },
      band2_1430_1529: {
        ...DEFAULT_LATE_CHECKOUT_RATES.overnight.band2_1430_1529,
        ...(raw?.overnight?.band2_1430_1529 || {}),
      },
    },
    shortStay: {
      band1_030_114: {
        ...DEFAULT_LATE_CHECKOUT_RATES.shortStay.band1_030_114,
        ...(raw?.shortStay?.band1_030_114 || {}),
      },
      band2_115_214: {
        ...DEFAULT_LATE_CHECKOUT_RATES.shortStay.band2_115_214,
        ...(raw?.shortStay?.band2_115_214 || {}),
      },
      band3_215_244: {
        ...DEFAULT_LATE_CHECKOUT_RATES.shortStay.band3_215_244,
        ...(raw?.shortStay?.band3_215_244 || {}),
      },
    },
  };
}

export function pickBandFeeByPrimaryType(
  bandRates: LateCheckoutBandRates,
  primaryType: PrimaryRoomType
): number {
  switch (primaryType) {
    case 'บ้าน':
      return Number(bandRates.house) || 0;
    case 'เตียงคู่':
      return Number(bandRates.double) || 0;
    case 'เตียงเดี่ยว':
    default:
      return Number(bandRates.single) || 0;
  }
}

export function getCurrentOvernightLateClockBand(date: Date = new Date()): OvernightLateBandConfig | null {
  const totalMinutes = date.getHours() * 60 + date.getMinutes();
  for (const band of OVERNIGHT_LATE_BANDS) {
    if (totalMinutes >= band.startClockMinutes && totalMinutes <= band.endClockMinutes) {
      return band;
    }
  }
  return null;
}

export interface LateCheckoutEvaluation {
  stayKind: 'overnight' | 'short_stay';
  overdueMinutes: number;
  status:
    | 'on_time'
    | 'grace'
    | 'band1'
    | 'band2'
    | 'band3_mandatory_checkout'
    | 'force_extend'
    | 'blocked_force_extend_must_checkout';
  fee: number;
  bandLabel: string;
  shouldForceExtend: boolean;
  isMandatoryCheckout: boolean;
}

/**
 * ประเมินสถานะและค่าปรับ Late Check-out สำหรับทั้งค้างคืนและชั่วคราว
 */
export function evaluateLateCheckout(params: {
  stayType?: string | null;
  overdueMinutes: number;
  primaryType: PrimaryRoomType;
  rates?: LateCheckoutRates | null;
  hasSameDayBookingConflict?: boolean;
}): LateCheckoutEvaluation {
  const isShortStay = params.stayType === 'short_stay' || params.stayType === 'temporary';
  const stayKind: 'overnight' | 'short_stay' = isShortStay ? 'short_stay' : 'overnight';
  const overdueMinutes = params.overdueMinutes;
  const effectiveRates = mergeLateCheckoutRates(params.rates);

  if (overdueMinutes <= 0) {
    return {
      stayKind,
      overdueMinutes,
      status: 'on_time',
      fee: 0,
      bandLabel: 'ปกติ',
      shouldForceExtend: false,
      isMandatoryCheckout: false,
    };
  }

  if (isShortStay) {
    if (overdueMinutes < SHORT_STAY_GRACE_MINUTES) {
      return {
        stayKind,
        overdueMinutes,
        status: 'grace',
        fee: 0,
        bandLabel: 'ผ่อนผัน (+0:00 – +0:29:59)',
        shouldForceExtend: false,
        isMandatoryCheckout: false,
      };
    }
    if (overdueMinutes < 75) {
      const fee = pickBandFeeByPrimaryType(effectiveRates.shortStay.band1_030_114, params.primaryType);
      return {
        stayKind,
        overdueMinutes,
        status: 'band1',
        fee,
        bandLabel: 'ชั่วคราว ช่วงที่ 1 (+0:30 – +1:14:59)',
        shouldForceExtend: false,
        isMandatoryCheckout: false,
      };
    }
    if (overdueMinutes < SHORT_STAY_MANDATORY_CHECKOUT_MINUTES) {
      const fee = pickBandFeeByPrimaryType(effectiveRates.shortStay.band2_115_214, params.primaryType);
      return {
        stayKind,
        overdueMinutes,
        status: 'band2',
        fee,
        bandLabel: 'ชั่วคราว ช่วงที่ 2 (+1:15 – +2:14:59)',
        shouldForceExtend: false,
        isMandatoryCheckout: false,
      };
    }
    // >= 135 นาที (+2:15:00+): ช่วงที่ 3 บังคับให้ออกทันที + คิดค่าปรับช่วงที่ 3
    const fee = pickBandFeeByPrimaryType(effectiveRates.shortStay.band3_215_244, params.primaryType);
    return {
      stayKind,
      overdueMinutes,
      status: 'band3_mandatory_checkout',
      fee,
      bandLabel: 'ชั่วคราว ช่วงที่ 3 (+2:15:00+ • บังคับเช็คเอาท์ทันที)',
      shouldForceExtend: false,
      isMandatoryCheckout: true,
    };
  }

  // Overnight (ค้างคืน)
  if (overdueMinutes < OVERNIGHT_GRACE_MINUTES) {
    return {
      stayKind,
      overdueMinutes,
      status: 'grace',
      fee: 0,
      bandLabel: 'ผ่อนผัน (12:00 – 13:29:59 น.)',
      shouldForceExtend: false,
      isMandatoryCheckout: false,
    };
  }
  if (overdueMinutes < 150) {
    const fee = pickBandFeeByPrimaryType(effectiveRates.overnight.band1_1330_1429, params.primaryType);
    return {
      stayKind,
      overdueMinutes,
      status: 'band1',
      fee,
      bandLabel: 'ค้างคืน ช่วงที่ 1 (13:30 – 14:29:59 น.)',
      shouldForceExtend: false,
      isMandatoryCheckout: false,
    };
  }
  if (overdueMinutes < OVERNIGHT_FORCE_EXTEND_MINUTES) {
    const fee = pickBandFeeByPrimaryType(effectiveRates.overnight.band2_1430_1529, params.primaryType);
    return {
      stayKind,
      overdueMinutes,
      status: 'band2',
      fee,
      bandLabel: 'ค้างคืน ช่วงที่ 2 (14:30 – 15:29:59 น.)',
      shouldForceExtend: false,
      isMandatoryCheckout: false,
    };
  }

  // >= 210 นาที (15:30 น. เป็นต้นไป)
  if (params.hasSameDayBookingConflict) {
    // มีคิวจองห้องเดียวกันวันนี้ -> ห้ามบังคับพักต่อ ต้องเช็คเอาท์เท่านั้น พร้อมคิดค่าปรับถึงชั่วโมงสุดท้าย (ช่วงที่ 2)
    const fee = pickBandFeeByPrimaryType(effectiveRates.overnight.band2_1430_1529, params.primaryType);
    return {
      stayKind,
      overdueMinutes,
      status: 'blocked_force_extend_must_checkout',
      fee,
      bandLabel: 'เกิน 15:30 น. (มีคิวจองวันนี้ • บังคับเช็คเอาท์ + ค่าปรับช่วงที่ 2)',
      shouldForceExtend: false,
      isMandatoryCheckout: true,
    };
  }

  return {
    stayKind,
    overdueMinutes,
    status: 'force_extend',
    fee: 0,
    bandLabel: 'เกิน 15:30 น. (บังคับพักต่อ +1 คืน)',
    shouldForceExtend: true,
    isMandatoryCheckout: false,
  };
}
