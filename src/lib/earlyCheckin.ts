export type PrimaryRoomType = 'เตียงเดี่ยว' | 'เตียงคู่' | 'บ้าน';

export interface EarlyCheckinBandRates {
  single: number; // เตียงเดี่ยว
  double: number; // เตียงคู่
  house: number;  // บ้าน
}

export interface EarlyCheckinRates {
  band1_0645_0914: EarlyCheckinBandRates;
  band2_0915_0944: EarlyCheckinBandRates;
  band3_0945_1014: EarlyCheckinBandRates;
  band4_1015_1029: EarlyCheckinBandRates;
  band5_1030_1044: EarlyCheckinBandRates;
}

export interface EarlyCheckinBandConfig {
  key: keyof EarlyCheckinRates;
  name: string;
  timeRange: string;
  startMinutes: number; // รวม
  endMinutes: number;   // รวม (เช่น 09:14 = 554)
}

export const EARLY_CHECKIN_BANDS: EarlyCheckinBandConfig[] = [
  {
    key: 'band1_0645_0914',
    name: 'ช่วงที่ 1',
    timeRange: '06:45 – 09:14',
    startMinutes: 6 * 60 + 45, // 405
    endMinutes: 9 * 60 + 14,   // 554
  },
  {
    key: 'band2_0915_0944',
    name: 'ช่วงที่ 2',
    timeRange: '09:15 – 09:44',
    startMinutes: 9 * 60 + 15, // 555
    endMinutes: 9 * 60 + 44,   // 584
  },
  {
    key: 'band3_0945_1014',
    name: 'ช่วงที่ 3',
    timeRange: '09:45 – 10:14',
    startMinutes: 9 * 60 + 45, // 585
    endMinutes: 10 * 60 + 14,  // 614
  },
  {
    key: 'band4_1015_1029',
    name: 'ช่วงที่ 4',
    timeRange: '10:15 – 10:29',
    startMinutes: 10 * 60 + 15, // 615
    endMinutes: 10 * 60 + 29,   // 629
  },
  {
    key: 'band5_1030_1044',
    name: 'ช่วงที่ 5',
    timeRange: '10:30 – 10:44',
    startMinutes: 10 * 60 + 30, // 630
    endMinutes: 10 * 60 + 44,   // 644
  },
];

export const DEFAULT_EARLY_CHECKIN_RATES: EarlyCheckinRates = {
  band1_0645_0914: { single: 300, double: 350, house: 450 },
  band2_0915_0944: { single: 250, double: 300, house: 400 },
  band3_0945_1014: { single: 200, double: 250, house: 350 },
  band4_1015_1029: { single: 150, double: 200, house: 250 },
  band5_1030_1044: { single: 100, double: 150, house: 200 },
};

/**
 * อนุมานประเภทหลักจากชื่อประเภทห้องเดิม
 * - มีคำว่า 'บ้าน' -> 'บ้าน'
 * - มีคำว่า 'คู่' -> 'เตียงคู่'
 * - อื่นๆ หรือมีคำว่า 'เดี่ยว' -> 'เตียงเดี่ยว'
 */
export function inferPrimaryRoomType(roomTypeStr?: string | null): PrimaryRoomType {
  const str = String(roomTypeStr || '').trim();
  if (str.includes('บ้าน')) return 'บ้าน';
  if (str.includes('คู่')) return 'เตียงคู่';
  return 'เตียงเดี่ยว';
}

/**
 * ตรวจสอบว่าเวลาปัจจุบันอยู่ในช่วง Early Check-in (06:45:00 - 10:44:59) หรือไม่
 * คืนค่า config ของช่วงเวลานั้น หรือ null ถ้าอยู่นอกช่วง
 */
export function getCurrentEarlyCheckinBand(date: Date = new Date()): EarlyCheckinBandConfig | null {
  const totalMinutes = date.getHours() * 60 + date.getMinutes();
  for (const band of EARLY_CHECKIN_BANDS) {
    if (totalMinutes >= band.startMinutes && totalMinutes <= band.endMinutes) {
      return band;
    }
  }
  return null;
}

/**
 * คำนวณราคา Early Check-in ตามช่วงเวลา และประเภทหลักของห้อง
 */
export function calculateEarlyCheckinFee(
  band: EarlyCheckinBandConfig,
  primaryType: PrimaryRoomType,
  rates?: EarlyCheckinRates | null
): number {
  const effectiveRates = rates || DEFAULT_EARLY_CHECKIN_RATES;
  const bandRates = effectiveRates[band.key] || DEFAULT_EARLY_CHECKIN_RATES[band.key];
  if (!bandRates) return 0;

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
