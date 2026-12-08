/**
 * ระบบตรวจสอบสลิปโอนเงินธนาคารไทย 2 ชั้น:
 * - ชั้น 1 (ฟรี): ถอดรหัส MiniQR มาตรฐาน ธปท. (EMVCo TLV + CRC-16) เพื่อดึง sendingBank & transRef กันสลิปซ้ำ
 *               + จับคู่บัญชีผู้รับกับข้อมูลบัญชีโรงแรม (ธนาคาร / เลขท้าย 4 หลัก / ชื่อไทย-อังกฤษ / PromptPay)
 * - ชั้น 2 (พร้อมเสียบ API Key ภายหลัง): รองรับ SlipOK / EasySlip / Slip2Go เพื่อยืนยันยอดจริงกับธนาคาร
 */

export const THAI_BANKS: { code: string; short: string; nameTh: string; aliases: string[] }[] = [
  { code: "002", short: "BBL", nameTh: "กรุงเทพ", aliases: ["bbl", "bangkok", "กรุงเทพ", "บัวหลวง"] },
  { code: "004", short: "KBANK", nameTh: "กสิกรไทย", aliases: ["kbank", "kasikorn", "k plus", "kplus", "กสิกร"] },
  { code: "006", short: "KTB", nameTh: "กรุงไทย", aliases: ["ktb", "krungthai", "krung thai", "กรุงไทย"] },
  { code: "011", short: "TTB", nameTh: "ทหารไทยธนชาต", aliases: ["ttb", "tmb", "thanachart", "ทหารไทย", "ธนชาต"] },
  { code: "014", short: "SCB", nameTh: "ไทยพาณิชย์", aliases: ["scb", "siam commercial", "ไทยพาณิชย์", "แม่มณี"] },
  { code: "022", short: "CIMB", nameTh: "ซีไอเอ็มบี", aliases: ["cimb", "ซีไอเอ็มบี"] },
  { code: "024", short: "UOB", nameTh: "ยูโอบี", aliases: ["uob", "ยูโอบี"] },
  { code: "025", short: "BAY", nameTh: "กรุงศรีอยุธยา", aliases: ["bay", "krungsri", "กรุงศรี"] },
  { code: "030", short: "GSB", nameTh: "ออมสิน", aliases: ["gsb", "mymo", "ออมสิน"] },
  { code: "033", short: "GHB", nameTh: "อาคารสงเคราะห์", aliases: ["ghb", "ธอส", "อาคารสงเคราะห์"] },
  { code: "034", short: "BAAC", nameTh: "ธ.ก.ส.", aliases: ["baac", "ธกส", "ธ.ก.ส."] },
  { code: "067", short: "TISCO", nameTh: "ทิสโก้", aliases: ["tisco", "ทิสโก้"] },
  { code: "069", short: "KKP", nameTh: "เกียรตินาคินภัทร", aliases: ["kkp", "kiatnakin", "เกียรตินาคิน"] },
  { code: "073", short: "LHBANK", nameTh: "แลนด์ แอนด์ เฮ้าส์", aliases: ["lhbank", "lh bank", "แลนด์"] },
];

export type BankAccountProfile = {
  /** ชื่อย่อที่ใช้ตรงกับ bank_accounts เช่น "SCB", "KBANK" */
  label: string;
  /** รหัสธนาคาร 3 หลัก เช่น "014", "004" */
  bankCode: string;
  /** เลขท้ายบัญชี 4 หลัก เช่น "1234" */
  accountLast4: string;
  /** ชื่อบัญชีภาษาไทย */
  accountNameTh: string;
  /** ชื่อบัญชีภาษาอังกฤษ */
  accountNameEn: string;
  /** เลข PromptPay / เบอร์โทร / เลขนิติบุคคล (ถ้ามี) */
  promptPayId?: string;
  /** สาขาที่ผูกไว้ (ถ้ามี) */
  branch?: string;
};

export type SlipVerifyProvider = "none" | "slipok" | "easyslip" | "slip2go";

export type SlipVerifyConfig = {
  provider: SlipVerifyProvider;
  apiKey: string;
  /** ใช้สำหรับ SlipOK (Branch ID) */
  branchId?: string;
  /** แจ้งเตือนหากเวลาบนสลิปเก่ากว่ากี่ชั่วโมง (default 24) */
  maxSlipAgeHours: number;
};

export const DEFAULT_SLIP_VERIFY_CONFIG: SlipVerifyConfig = {
  provider: "none",
  apiKey: "",
  branchId: "",
  maxSlipAgeHours: 24,
};

export type UsedSlipRecord = {
  ref: string;
  amount: number;
  bank?: string;
  roomNo?: string;
  staffName?: string;
  at: string;
};

export type ParsedMiniQr = {
  validFormat: boolean;
  crcValid: boolean;
  sendingBankCode: string | null;
  sendingBankShort: string | null;
  transRef: string | null;
  countryCode: string | null;
  raw: string;
};

export type SlipScanResult = {
  amount: number | null;
  date: string | null;
  time: string | null;
  sender_bank: string | null;
  sender_name: string | null;
  receiver_bank: string | null;
  receiver_name: string | null;
  receiver_account: string | null;
  ref_no: string | null;
  qr: ParsedMiniQr | null;
  bankVerified: boolean;
  verifyProvider: SlipVerifyProvider;
  verifyMessage?: string;
  matchedBankLabel: string | null;
  receiverStatus: "matched" | "mismatch" | "unconfigured" | "unknown";
  receiverReasons: string[];
  duplicateOf: UsedSlipRecord | null;
  qrBankMismatch: boolean;
  isOldSlip: boolean;
  slipAgeHours: number | null;
  warnings: string[];
};

export const BANK_PROFILES_SETTING_KEY = "bank_account_profiles";
export const SLIP_CONFIG_SETTING_KEY = "slip_verify_config";
export const USED_SLIP_REFS_SETTING_KEY = "used_slip_refs";

export function findBankByCode(code?: string | null) {
  if (!code) return null;
  const clean = String(code).trim().padStart(3, "0");
  return THAI_BANKS.find((b) => b.code === clean) || null;
}

export function inferBankCodeFromText(text?: string | null): string | null {
  if (!text) return null;
  const lower = String(text).toLowerCase().trim();
  for (const b of THAI_BANKS) {
    if (b.aliases.some((al) => lower.includes(al))) return b.code;
  }
  return null;
}

/** CRC-16/CCITT-FALSE ตามมาตรฐาน EMVCo / Thai QR */
export function computeCrc16Ccitt(str: string): string {
  let crc = 0xffff;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

function parseTlv(input: string): Record<string, string> {
  const result: Record<string, string> = {};
  let i = 0;
  while (i + 4 <= input.length) {
    const tag = input.slice(i, i + 2);
    const lenStr = input.slice(i + 2, i + 4);
    if (!/^\d{2}$/.test(lenStr)) break;
    const len = parseInt(lenStr, 10);
    if (i + 4 + len > input.length) break;
    result[tag] = input.slice(i + 4, i + 4 + len);
    i += 4 + len;
  }
  return result;
}

/** ถอดรหัส MiniQR มาตรฐานธนาคารแห่งประเทศไทย (สลิปโอนเงิน) */
export function parseThaiSlipMiniQr(rawInput: string): ParsedMiniQr {
  const raw = String(rawInput || "").trim();
  const empty: ParsedMiniQr = {
    validFormat: false,
    crcValid: false,
    sendingBankCode: null,
    sendingBankShort: null,
    transRef: null,
    countryCode: null,
    raw,
  };
  if (raw.length < 20) return empty;

  const top = parseTlv(raw);
  const tag00 = top["00"];
  if (!tag00) return empty;

  const sub = parseTlv(tag00);
  const apiId = sub["00"]; // ปกติคือ "000001"
  const sendingBank = sub["01"] || null;
  const transRef = sub["02"] || null;
  const countryCode = top["51"] || null;

  // ตรวจ CRC-16 (Tag 91 อยู่ 4 ตัวท้าย)
  let crcValid = false;
  const crcIdx = raw.lastIndexOf("9104");
  if (crcIdx !== -1 && crcIdx + 8 === raw.length) {
    const expected = raw.slice(crcIdx + 4).toUpperCase();
    const computed = computeCrc16Ccitt(raw.slice(0, crcIdx + 4));
    crcValid = expected === computed;
  }

  const validFormat = Boolean(
    sendingBank &&
      /^\d{3}$/.test(sendingBank) &&
      transRef &&
      transRef.length >= 6 &&
      (!apiId || apiId === "000001")
  );
  const bankObj = findBankByCode(sendingBank);

  return {
    validFormat,
    crcValid,
    sendingBankCode: sendingBank,
    sendingBankShort: bankObj?.short || null,
    transRef,
    countryCode,
    raw,
  };
}

function normalizeName(s?: string | null): string {
  return String(s || "")
    .toLowerCase()
    .replace(/^(นาย|นางสาว|นาง|น\.ส\.|ด\.ช\.|ด\.ญ\.|บจก\.|หจก\.|บริษัท|mr\.?|mrs\.?|ms\.?|miss)\s*/gi, "")
    .replace(/[\s.\-_'"()]/g, "")
    .trim();
}

function extractDigits(s?: string | null): string {
  return String(s || "").replace(/\D/g, "");
}

/** จับคู่บัญชีผู้รับบนสลิปกับรายการบัญชีรับโอนของโรงแรม */
export function matchReceiverBankProfile(
  info: {
    receiverBank?: string | null;
    receiverName?: string | null;
    receiverAccount?: string | null;
  },
  profiles: BankAccountProfile[],
  fallbackBankLabels: string[] = []
): {
  status: "matched" | "mismatch" | "unconfigured" | "unknown";
  matchedLabel: string | null;
  reasons: string[];
} {
  const configured = profiles.filter(
    (p) =>
      p.label &&
      (p.accountLast4?.trim() ||
        p.accountNameTh?.trim() ||
        p.accountNameEn?.trim() ||
        p.promptPayId?.trim() ||
        p.bankCode?.trim())
  );

  const recBankCode = inferBankCodeFromText(info.receiverBank);
  const recDigits = extractDigits(info.receiverAccount);
  const recNameNorm = normalizeName(info.receiverName);

  // หากยังไม่ได้ตั้งค่ารายละเอียดบัญชี ให้พยายามเดาปุ่มธนาคารจากชื่อธนาคารอย่างเดียวก่อน
  if (configured.length === 0) {
    let guessed: string | null = null;
    if (recBankCode) {
      const bankMeta = findBankByCode(recBankCode);
      if (bankMeta) {
        guessed =
          fallbackBankLabels.find(
            (lbl) =>
              lbl.toUpperCase() === bankMeta.short ||
              inferBankCodeFromText(lbl) === recBankCode
          ) || null;
      }
    }
    return {
      status: "unconfigured",
      matchedLabel: guessed,
      reasons: [
        "ยังไม่ได้กรอกรายละเอียดบัญชีรับโอน (เลขท้าย 4 หลัก / ชื่อบัญชี) ในหน้า ตั้งค่า > บัญชีธนาคาร",
      ],
    };
  }

  if (!recBankCode && !recDigits && !recNameNorm) {
    return {
      status: "unknown",
      matchedLabel: null,
      reasons: ["ไม่สามารถอ่านข้อมูลบัญชีผู้รับจากรูปสลิปได้ชัดเจน กรุณาตรวจด้วยตา"],
    };
  }

  let bestScore = -1;
  let bestProfile: BankAccountProfile | null = null;
  let bestReasons: string[] = [];

  for (const p of configured) {
    let score = 0;
    const reasons: string[] = [];
    const pLast4 = extractDigits(p.accountLast4).slice(-4);
    const pPrompt = extractDigits(p.promptPayId);
    const pNameTh = normalizeName(p.accountNameTh);
    const pNameEn = normalizeName(p.accountNameEn);
    const pCode = p.bankCode || inferBankCodeFromText(p.label);

    if (pLast4.length >= 3 && recDigits.length >= 3 && recDigits.includes(pLast4)) {
      score += 50;
      reasons.push(`เลขท้ายบัญชีตรง (${pLast4})`);
    }
    if (pPrompt.length >= 4 && recDigits.length >= 4 && recDigits.includes(pPrompt.slice(-4))) {
      score += 45;
      reasons.push(`พร้อมเพย์ตรง (…${pPrompt.slice(-4)})`);
    }
    if (pNameTh.length >= 3 && recNameNorm && (recNameNorm.includes(pNameTh.slice(0, 6)) || pNameTh.includes(recNameNorm.slice(0, 6)))) {
      score += 40;
      reasons.push(`ชื่อบัญชี (ไทย) ตรง`);
    }
    if (pNameEn.length >= 3 && recNameNorm && (recNameNorm.includes(pNameEn.slice(0, 6)) || pNameEn.includes(recNameNorm.slice(0, 6)))) {
      score += 40;
      reasons.push(`ชื่อบัญชี (อังกฤษ) ตรง`);
    }
    if (pCode && recBankCode && pCode === recBankCode) {
      score += 15;
      reasons.push(`ธนาคารตรง (${p.label})`);
    }

    if (score > bestScore) {
      bestScore = score;
      bestProfile = p;
      bestReasons = reasons;
    }
  }

  // ต้องมีหลักฐานมากกว่าแค่ชื่อธนาคาร (เช่น เลขท้าย หรือ ชื่อบัญชีตรง) จึงถือว่า matched ชัวร์
  const hasStrictDetail = configured.some(
    (p) => p.accountLast4?.trim() || p.accountNameTh?.trim() || p.accountNameEn?.trim() || p.promptPayId?.trim()
  );

  if (bestProfile && bestScore >= 40) {
    return {
      status: "matched",
      matchedLabel: bestProfile.label,
      reasons: bestReasons,
    };
  }
  if (bestProfile && !hasStrictDetail && bestScore >= 15) {
    return {
      status: "matched",
      matchedLabel: bestProfile.label,
      reasons: [...bestReasons, "(แนะนำเพิ่มเลขท้าย 4 หลัก/ชื่อบัญชีในหน้าตั้งค่าเพื่อความแม่นยำขึ้น)"],
    };
  }

  return {
    status: "mismatch",
    matchedLabel: bestProfile && bestScore >= 15 ? bestProfile.label : null,
    reasons: [
      `บัญชีผู้รับบนสลิป (${[info.receiverBank, info.receiverName, info.receiverAccount].filter(Boolean).join(" • ")}) ไม่ตรงกับบัญชีโรงแรมที่ตั้งค่าไว้`,
    ],
  };
}

/** ถอดรหัส QR Code จากไฟล์รูปภาพในเบราว์เซอร์ (ใช้ jsqr — ลองทั้งรูปเต็มและ crop มุมล่าง/ขวา) */
export async function decodeQrFromImageFile(file: File): Promise<string | null> {
  if (typeof window === "undefined") return null;
  try {
    const jsQR = (await import("jsqr")).default;
    const url = URL.createObjectURL(file);
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    URL.revokeObjectURL(url);

    const tryRegion = (
      sx: number,
      sy: number,
      sw: number,
      sh: number,
      maxDim: number
    ): string | null => {
      const ratio = Math.min(1, maxDim / Math.max(sw, sh));
      const w = Math.max(1, Math.round(sw * ratio));
      const h = Math.max(1, Math.round(sh * ratio));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
      const imageData = ctx.getImageData(0, 0, w, h);
      const decoded = jsQR(imageData.data, w, h, { inversionAttempts: "attemptBoth" });
      return decoded?.data || null;
    };

    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;

    // 1. ทั้งรูป (ความละเอียดสูงพอสมควร)
    const full = tryRegion(0, 0, iw, ih, 1400);
    if (full) return full;

    // 2. ครึ่งล่าง (สลิปไทยส่วนใหญ่ QR อยู่ด้านล่าง)
    const bottom = tryRegion(0, Math.floor(ih * 0.45), iw, Math.ceil(ih * 0.55), 1400);
    if (bottom) return bottom;

    // 3. มุมขวาล่าง (SCB / KBANK / KTB / BBL)
    const br = tryRegion(Math.floor(iw * 0.35), Math.floor(ih * 0.5), Math.ceil(iw * 0.65), Math.ceil(ih * 0.5), 1200);
    if (br) return br;

    // 4. ย่อลงอีกนิด (บางครั้งรูปกล้องชัดเกินไปจนมี noise)
    return tryRegion(0, 0, iw, ih, 800);
  } catch {
    return null;
  }
}
