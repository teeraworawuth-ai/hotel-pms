import { NextRequest, NextResponse } from 'next/server';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { supabase } from '@/lib/supabase';
import {
  BANK_PROFILES_SETTING_KEY,
  BankAccountProfile,
  DEFAULT_SLIP_VERIFY_CONFIG,
  inferBankCodeFromText,
  matchReceiverBankProfile,
  parseThaiSlipMiniQr,
  SLIP_CONFIG_SETTING_KEY,
  SlipScanResult,
  SlipVerifyConfig,
  USED_SLIP_REFS_SETTING_KEY,
  UsedSlipRecord,
} from '@/lib/thaiSlip';

/**
 * เรียก API ตรวจสลิปกับธนาคารจริง (ชั้น 2 — ทำงานอัตโนมัติเมื่อมีการกรอก API Key)
 * รองรับ SlipOK / EasySlip / Slip2Go
 */
async function tryBankApiVerify(
  cfg: SlipVerifyConfig,
  qrPayload: string
): Promise<{
  verified: boolean;
  amount?: number;
  date?: string;
  time?: string;
  senderBank?: string;
  senderName?: string;
  receiverBank?: string;
  receiverName?: string;
  receiverAccount?: string;
  transRef?: string;
  message?: string;
} | null> {
  if (!qrPayload || cfg.provider === 'none' || !cfg.apiKey?.trim()) return null;
  const key = cfg.apiKey.trim();

  try {
    if (cfg.provider === 'slipok') {
      const branchId = (cfg.branchId || process.env.SLIPOK_BRANCH_ID || '').trim();
      if (!branchId) {
        return { verified: false, message: 'SlipOK: ยังไม่ได้ระบุ Branch ID ในหน้าตั้งค่า' };
      }
      const res = await fetch(`https://api.slipok.com/api/line/apikey/${encodeURIComponent(branchId)}`, {
        method: 'POST',
        headers: { 'x-authorization': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: qrPayload, log: false }),
      });
      const json: any = await res.json().catch(() => ({}));
      if (res.ok && json?.success && json?.data) {
        const d = json.data;
        const dt = d.transTimestamp ? new Date(d.transTimestamp) : null;
        return {
          verified: true,
          amount: d.amount != null ? Number(d.amount) : undefined,
          date: dt ? dt.toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' }) : d.transDate?.replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3'),
          time: dt ? dt.toLocaleTimeString('en-GB', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit' }) : d.transTime?.slice(0, 5),
          senderBank: d.sendingBank,
          senderName: d.sender?.displayName || d.sender?.name,
          receiverBank: d.receivingBank,
          receiverName: d.receiver?.displayName || d.receiver?.name,
          receiverAccount: d.receiver?.account?.value || d.receiver?.proxy?.value,
          transRef: d.transRef,
          message: 'ยืนยันสลิปจริงจากธนาคารผ่าน SlipOK แล้ว',
        };
      }
      return { verified: false, message: `SlipOK: ${json?.message || `HTTP ${res.status}`}` };
    }

    if (cfg.provider === 'easyslip') {
      const res = await fetch(
        `https://developer.easyslip.com/api/v1/verify?payload=${encodeURIComponent(qrPayload)}`,
        { headers: { Authorization: `Bearer ${key}` } }
      );
      const json: any = await res.json().catch(() => ({}));
      if (res.ok && json?.status === 200 && json?.data) {
        const d = json.data;
        const dt = d.date ? new Date(d.date) : null;
        return {
          verified: true,
          amount: d.amount?.amount != null ? Number(d.amount.amount) : undefined,
          date: dt ? dt.toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' }) : undefined,
          time: dt ? dt.toLocaleTimeString('en-GB', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit' }) : undefined,
          senderBank: d.sender?.bank?.short || d.sender?.bank?.name,
          senderName: d.sender?.account?.name?.th || d.sender?.account?.name?.en,
          receiverBank: d.receiver?.bank?.short || d.receiver?.bank?.name,
          receiverName: d.receiver?.account?.name?.th || d.receiver?.account?.name?.en,
          receiverAccount: d.receiver?.account?.bank?.account || d.receiver?.account?.proxy?.account,
          transRef: d.transRef,
          message: 'ยืนยันสลิปจริงจากธนาคารผ่าน EasySlip แล้ว',
        };
      }
      return { verified: false, message: `EasySlip: ${json?.message || `HTTP ${res.status}`}` };
    }

    if (cfg.provider === 'slip2go') {
      const res = await fetch('https://connect.slip2go.com/api/verify-slip/qr-code/info', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload: { qrCode: qrPayload } }),
      });
      const json: any = await res.json().catch(() => ({}));
      const d = json?.data;
      if (res.ok && d && (json?.code === '200000' || d.transRef)) {
        const dt = d.dateTime ? new Date(d.dateTime) : null;
        return {
          verified: true,
          amount: d.amount != null ? Number(d.amount) : undefined,
          date: dt ? dt.toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' }) : undefined,
          time: dt ? dt.toLocaleTimeString('en-GB', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit' }) : undefined,
          senderBank: d.sender?.bank?.name,
          senderName: d.sender?.account?.name,
          receiverBank: d.receiver?.bank?.name,
          receiverName: d.receiver?.account?.name,
          receiverAccount: d.receiver?.account?.bank?.account || d.receiver?.account?.proxy?.account,
          transRef: d.transRef,
          message: 'ยืนยันสลิปจริงจากธนาคารผ่าน Slip2Go แล้ว',
        };
      }
      return { verified: false, message: `Slip2Go: ${json?.message || `HTTP ${res.status}`}` };
    }
  } catch (e: any) {
    return { verified: false, message: `เชื่อมต่อ API ธนาคารไม่สำเร็จ: ${e?.message || 'network error'}` };
  }
  return null;
}

export async function POST(req: NextRequest) {
  try {
    const formData = await req.formData();
    const file = formData.get('slip') as File | null;
    const qrPayloadRaw = String(formData.get('qrPayload') || '').trim();

    if (!file && !qrPayloadRaw) {
      return NextResponse.json({ error: 'No image or QR payload provided' }, { status: 400 });
    }

    // โหลดตั้งค่าบัญชีรับโอน + API Key ชั้น 2 + ประวัติสลิปที่เคยใช้แล้ว (สำหรับกันสลิปซ้ำ)
    const { data: settingRows } = await supabase
      .from('system_settings')
      .select('key, value')
      .in('key', ['bank_accounts', BANK_PROFILES_SETTING_KEY, SLIP_CONFIG_SETTING_KEY, USED_SLIP_REFS_SETTING_KEY]);

    const getVal = (k: string) => settingRows?.find((r) => r.key === k)?.value;
    const bankLabels: string[] = Array.isArray(getVal('bank_accounts')) ? (getVal('bank_accounts') as string[]) : ['SCB', 'KBANK'];
    const bankProfiles: BankAccountProfile[] = Array.isArray(getVal(BANK_PROFILES_SETTING_KEY))
      ? (getVal(BANK_PROFILES_SETTING_KEY) as BankAccountProfile[])
      : [];
    const savedSlipCfg = (getVal(SLIP_CONFIG_SETTING_KEY) as Partial<SlipVerifyConfig>) || {};
    const usedRefs: UsedSlipRecord[] = Array.isArray(getVal(USED_SLIP_REFS_SETTING_KEY))
      ? (getVal(USED_SLIP_REFS_SETTING_KEY) as UsedSlipRecord[])
      : [];

    // รองรับทั้งค่าในหน้าตั้งค่า และ Environment Variables บน Vercel
    const envProvider: SlipVerifyConfig['provider'] = process.env.SLIPOK_API_KEY
      ? 'slipok'
      : process.env.EASYSLIP_API_KEY
      ? 'easyslip'
      : process.env.SLIP2GO_SECRET_KEY
      ? 'slip2go'
      : 'none';
    const envApiKey = process.env.SLIPOK_API_KEY || process.env.EASYSLIP_API_KEY || process.env.SLIP2GO_SECRET_KEY || '';
    const slipCfg: SlipVerifyConfig = {
      ...DEFAULT_SLIP_VERIFY_CONFIG,
      ...savedSlipCfg,
      provider: savedSlipCfg.provider && savedSlipCfg.provider !== 'none' ? savedSlipCfg.provider : envProvider,
      apiKey: savedSlipCfg.apiKey?.trim() ? savedSlipCfg.apiKey.trim() : envApiKey,
    };

    // 1. ถอดรหัส MiniQR (ถ้าเบราว์เซอร์อ่านเจอ)
    const parsedQr = qrPayloadRaw ? parseThaiSlipMiniQr(qrPayloadRaw) : null;

    // 2. ลองตรวจชั้น 2 กับ API ธนาคาร (เฉพาะเมื่อตั้งค่า API Key ไว้แล้ว)
    const bankApiRes = parsedQr?.validFormat ? await tryBankApiVerify(slipCfg, qrPayloadRaw) : null;

    // 3. เรียก Gemini AI OCR (ถ้าชั้น 2 ยังไม่ยืนยัน หรือไม่มีข้อมูลครบ)
    let ocr: any = {};
    const apiKey = process.env.GEMINI_API_KEY;
    if (file && apiKey && !bankApiRes?.verified) {
      const bytes = await file.arrayBuffer();
      const base64Image = Buffer.from(bytes).toString('base64');
      const mimeType = file.type || 'image/jpeg';

      const genAI = new GoogleGenerativeAI(apiKey);
      const prompt = `
Analyze this Thai bank transfer slip image.
Extract the following details and return ONLY a valid JSON object without markdown formatting or extra text. Use null if any field is unreadable.

Required JSON schema:
{
  "amount": number or null (e.g. 1500.50),
  "date": "YYYY-MM-DD" or null (convert Thai Buddhist year e.g. 2569 -> 2026, or short year 69 -> 2026 to Gregorian),
  "time": "HH:mm" or null (24-hour format e.g. "14:30"),
  "sender_bank": string or null (sender's bank name e.g. "KBANK", "SCB", "KTB", "BBL"),
  "sender_name": string or null (sender account name),
  "receiver_bank": string or null (receiver's bank name or "PromptPay"),
  "receiver_name": string or null (receiver account holder name exactly as printed),
  "receiver_account": string or null (receiver masked account number or PromptPay ID e.g. "xxx-x-x1234-x"),
  "ref_no": string or null (transaction reference number printed on the slip)
}
      `.trim();

      const imagePart = { inlineData: { data: base64Image, mimeType } };
      let result: any = null;
      let lastErr: any = null;
      for (const modelName of ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash']) {
        try {
          const model = genAI.getGenerativeModel({ model: modelName });
          result = await model.generateContent([prompt, imagePart]);
          break;
        } catch (err) {
          lastErr = err;
        }
      }
      if (!result && !bankApiRes?.verified) {
        throw lastErr || new Error('All Gemini models failed');
      }
      if (result) {
        const text = result.response.text();
        const jsonStr = text.replace(/```json/gi, '').replace(/```/g, '').trim();
        try {
          ocr = JSON.parse(jsonStr);
        } catch {
          console.error('Failed to parse OCR JSON:', jsonStr);
        }
      }
    } else if (!apiKey && !bankApiRes?.verified) {
      return NextResponse.json({ error: 'ยังไม่ได้ตั้งค่า GEMINI_API_KEY บนเซิร์ฟเวอร์' }, { status: 500 });
    }

    // รวมข้อมูล (ยึดข้อมูลจาก Bank API ชั้น 2 เป็นหลักหากยืนยันผ่าน)
    const amount = bankApiRes?.verified && bankApiRes.amount != null
      ? bankApiRes.amount
      : ocr.amount != null && !Number.isNaN(Number(ocr.amount))
      ? Number(ocr.amount)
      : null;
    const date = (bankApiRes?.verified && bankApiRes.date) || ocr.date || null;
    const time = (bankApiRes?.verified && bankApiRes.time) || ocr.time || null;
    const sender_bank = (bankApiRes?.verified && bankApiRes.senderBank) || ocr.sender_bank || parsedQr?.sendingBankShort || null;
    const sender_name = (bankApiRes?.verified && bankApiRes.senderName) || ocr.sender_name || null;
    const receiver_bank = (bankApiRes?.verified && bankApiRes.receiverBank) || ocr.receiver_bank || null;
    const receiver_name = (bankApiRes?.verified && bankApiRes.receiverName) || ocr.receiver_name || null;
    const receiver_account = (bankApiRes?.verified && bankApiRes.receiverAccount) || ocr.receiver_account || null;
    const ref_no = (bankApiRes?.verified && bankApiRes.transRef) || parsedQr?.transRef || ocr.ref_no || null;

    // 4. จับคู่บัญชีผู้รับกับบัญชีของโรงแรม
    const matchRes = matchReceiverBankProfile(
      { receiverBank: receiver_bank, receiverName: receiver_name, receiverAccount: receiver_account },
      bankProfiles,
      bankLabels
    );

    // 5. ตรวจสลิปซ้ำ (เช็กทั้ง transRef จาก QR และ ref_no จาก OCR)
    const refCandidates = [parsedQr?.transRef, bankApiRes?.transRef, ocr.ref_no]
      .map((s) => String(s || '').trim())
      .filter((s) => s.length >= 6);
    const duplicateOf =
      refCandidates.length > 0
        ? usedRefs.find((u) => refCandidates.some((c) => c.toLowerCase() === String(u.ref || '').toLowerCase())) || null
        : null;

    // 6. เทียบธนาคารใน QR กับธนาคารบนข้อความสลิป (กันภาพตัดต่อชื่อธนาคาร)
    const ocrSenderCode = inferBankCodeFromText(ocr.sender_bank);
    const qrBankMismatch = Boolean(
      parsedQr?.validFormat &&
        parsedQr.sendingBankCode &&
        ocrSenderCode &&
        parsedQr.sendingBankCode !== ocrSenderCode
    );

    // 7. ตรวจอายุเวลาโอน (เวลาไทย UTC+7)
    let slipAgeHours: number | null = null;
    let isOldSlip = false;
    const maxAge = Number(slipCfg.maxSlipAgeHours) > 0 ? Number(slipCfg.maxSlipAgeHours) : 24;
    if (date && time && /^\d{4}-\d{2}-\d{2}$/.test(date) && /^\d{2}:\d{2}/.test(time)) {
      const slipMs = new Date(`${date}T${time.slice(0, 5)}:00+07:00`).getTime();
      if (!Number.isNaN(slipMs)) {
        slipAgeHours = Math.round(((Date.now() - slipMs) / 3600000) * 10) / 10;
        if (slipAgeHours > maxAge) isOldSlip = true;
      }
    }

    const warnings: string[] = [];
    if (duplicateOf) {
      warnings.push(
        `🚨 สลิปซ้ำ! รหัส ${duplicateOf.ref} เคยใช้แล้ว (฿${Number(duplicateOf.amount || 0).toLocaleString()}${duplicateOf.roomNo ? ` • ห้อง ${duplicateOf.roomNo}` : ''})`
      );
    }
    if (matchRes.status === 'mismatch') {
      warnings.push(`🚨 บัญชีผู้รับไม่ตรงกับบัญชีโรงแรม! กรุณาตรวจสอบก่อนยืนยัน`);
    }
    if (qrBankMismatch) {
      warnings.push(`🚨 ธนาคารใน QR (${parsedQr?.sendingBankShort || parsedQr?.sendingBankCode}) ไม่ตรงกับข้อความบนสลิป (${ocr.sender_bank})`);
    }
    if (!parsedQr) {
      warnings.push('⚠️ ไม่พบ QR Code บนรูปสลิป (หรือภาพไม่ชัด) — กรุณาตรวจยอดเข้าแอปธนาคารประกอบด้วย');
    } else if (!parsedQr.validFormat) {
      warnings.push('⚠️ QR Code ไม่ตรงรูปแบบ MiniQR มาตรฐาน ธปท.');
    } else if (!parsedQr.crcValid) {
      warnings.push('⚠️ ค่า Checksum (CRC-16) ของ QR ไม่สมบูรณ์');
    }
    if (isOldSlip && slipAgeHours !== null) {
      warnings.push(`⚠️ สลิปเก่ากว่า ${maxAge} ชม. (โอนมาแล้วประมาณ ${slipAgeHours} ชม.)`);
    }
    if (bankApiRes && !bankApiRes.verified && bankApiRes.message) {
      warnings.push(`⚠️ ${bankApiRes.message}`);
    }

    const payload: SlipScanResult = {
      amount,
      date,
      time,
      sender_bank,
      sender_name,
      receiver_bank,
      receiver_name,
      receiver_account,
      ref_no,
      qr: parsedQr,
      bankVerified: Boolean(bankApiRes?.verified),
      verifyProvider: slipCfg.provider,
      verifyMessage: bankApiRes?.message,
      matchedBankLabel: matchRes.matchedLabel,
      receiverStatus: matchRes.status,
      receiverReasons: matchRes.reasons,
      duplicateOf,
      qrBankMismatch,
      isOldSlip,
      slipAgeHours,
      warnings,
    };

    return NextResponse.json(payload);
  } catch (error: any) {
    console.error('OCR Error:', error);
    return NextResponse.json({ error: error.message || 'Internal Server Error' }, { status: 500 });
  }
}
