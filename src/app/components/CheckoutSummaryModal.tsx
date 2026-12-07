import React, { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useShift } from '@/contexts/ShiftContext';
import { useSimulatedTime } from '@/contexts/SimulatedTimeContext';
import { computeDeposit } from '@/lib/depositMath';
import { getBusinessDateStr } from '@/lib/cashHandover';
import { logActivity } from '@/lib/activityLog';
import {
  DEFAULT_DAMAGE_PRESETS,
  RoomInspection,
  uploadHousekeepingPhoto,
} from '@/lib/housekeeping';
import TransferTimePicker, { formatDateTimeLocal } from './TransferTimePicker';
import FolioReceiptModal from './FolioReceiptModal';

type Tx = { id: string; transaction_type: string; category: string; amount: number; created_at: string; notes?: string };

interface Props {
  roomId: string;
  roomNo: string;
  roomLocation?: string | null;
  bookingId: string;
  onClose: () => void;
  /** เรียกหลังบันทึกรายการมัดจำ/ค่าเสียหาย/เงินทอนเสร็จ เพื่อให้ฝั่งแม่ทำการเช็คเอาท์ต่อ */
  onConfirmed: () => void;
}

type ExtraPayMethod = 'cash' | 'transfer' | 'credit_card';

export default function CheckoutSummaryModal({ roomId, roomNo, roomLocation, bookingId, onClose, onConfirmed }: Props) {
  const { activeShift, operatorName, refreshShift, ensureShiftWritable } = useShift();
  const { getNow } = useSimulatedTime();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [txs, setTxs] = useState<Tx[]>([]);
  const [futureScheduled, setFutureScheduled] = useState(0);
  const [bankAccounts, setBankAccounts] = useState<string[]>(['SCB', 'KBANK']);

  // ด่านตรวจห้องก่อนเช็คเอาท์ (Pre-Checkout Inspection)
  const [inspectionTableReady, setInspectionTableReady] = useState(true);
  const [inspection, setInspection] = useState<RoomInspection | null>(null);
  const [requestingInspect, setRequestingInspect] = useState(false);
  const [fastTrackChecked, setFastTrackChecked] = useState(false);
  const [fastTrackInspectorName, setFastTrackInspectorName] = useState('');
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  // ค่าเสียหาย (พนักงานฟรอนต์จัดการได้เองเลย ไม่ต้องรอ PIN ผู้จัดการ + เก็บประวัติและรูปครบ)
  const [hasDamage, setHasDamage] = useState(false);
  const [damageAmount, setDamageAmount] = useState<number | ''>('');
  const [damageReason, setDamageReason] = useState('');
  const [frontDeskPhotoFiles, setFrontDeskPhotoFiles] = useState<File[]>([]);
  const [appliedInspId, setAppliedInspId] = useState<string | null>(null);

  // วิธีรับชำระส่วนเกิน (กรณีค่าเสียหาย > เงินมัดจำที่ถือไว้)
  const [extraPayMethod, setExtraPayMethod] = useState<ExtraPayMethod>('cash');
  const [extraBank, setExtraBank] = useState<string>('SCB');
  const [extraPayTime, setExtraPayTime] = useState<string>('');

  const [error, setError] = useState('');
  const [showReceiptModal, setShowReceiptModal] = useState(false);

  const actorName = operatorName || activeShift?.staff_name || 'พนักงาน';
  const isTester = activeShift?.staff_role === 'staff';
  const shiftLocation = activeShift?.shift_location || null;
  const isCrossLocation = Boolean(shiftLocation && roomLocation && shiftLocation !== roomLocation);

  const applyInspectionData = useCallback((insp: RoomInspection | null) => {
    setInspection(insp);
    if (!insp) return;
    if (insp.status === 'issue' && insp.id !== appliedInspId) {
      setAppliedInspId(insp.id);
      setHasDamage(true);
      setDamageAmount(Number(insp.damage_amount || 0));
      const itemLabels = Array.isArray(insp.issue_items)
        ? insp.issue_items.map(it => `${it.label} (฿${Number(it.amount || 0).toLocaleString()})`).join(', ')
        : '';
      const combinedReason = [itemLabels, insp.note || ''].filter(Boolean).join(' • ');
      if (combinedReason) setDamageReason(combinedReason);
    } else if (insp.status === 'ok' && insp.id !== appliedInspId) {
      setAppliedInspId(insp.id);
    }
  }, [appliedInspId]);

  const fetchLatestInspection = useCallback(async () => {
    try {
      const { data, error: inspErr } = await supabase
        .from('room_inspections')
        .select('*')
        .eq('booking_id', bookingId)
        .neq('status', 'cancelled')
        .order('created_at', { ascending: false })
        .limit(1);
      if (inspErr) {
        setInspectionTableReady(false);
        return;
      }
      setInspectionTableReady(true);
      applyInspectionData((data && data[0] ? (data[0] as RoomInspection) : null));
    } catch {
      setInspectionTableReady(false);
    }
  }, [bookingId, applyInspectionData]);

  useEffect(() => {
    (async () => {
      const todayStr = getBusinessDateStr(new Date());
      const [{ data }, { data: rates }, { data: extras }, { data: bankRes }] = await Promise.all([
        supabase
          .from('ledger_transactions')
          .select('id, transaction_type, category, amount, created_at, notes')
          .eq('booking_id', bookingId)
          .order('created_at', { ascending: true }),
        supabase
          .from('booking_daily_rates')
          .select('target_date, amount')
          .eq('booking_id', bookingId)
          .gt('target_date', todayStr),
        supabase
          .from('booking_daily_extras')
          .select('target_date, amount, category')
          .eq('booking_id', bookingId)
          .gt('target_date', todayStr),
        supabase
          .from('system_settings')
          .select('value')
          .eq('key', 'bank_accounts')
          .maybeSingle(),
      ]);
      const unpostedRates = (rates || []).reduce((s: number, r: any) => s + Number(r.amount || 0), 0);
      const unpostedExtras = (extras || [])
        .filter((e: any) => !String(e.category || '').includes('(Voided)'))
        .reduce((s: number, e: any) => s + Number(e.amount || 0), 0);
      setTxs((data as Tx[]) || []);
      setFutureScheduled(unpostedRates + unpostedExtras);
      if (bankRes?.value && Array.isArray(bankRes.value) && bankRes.value.length > 0) {
        setBankAccounts(bankRes.value as string[]);
        setExtraBank(String(bankRes.value[0]));
      }
      if (isCrossLocation) {
        setExtraPayMethod('transfer');
        setExtraPayTime(formatDateTimeLocal(getNow()));
      }
      await fetchLatestInspection();
      setLoading(false);
    })();
  }, [bookingId, fetchLatestInspection, isCrossLocation, getNow]);

  // ฟังผลตรวจห้องแบบ Real-time (พอแม่บ้านกดส่งผลจากมือถือ หน้านี้เด้งอัปเดตทันที!)
  useEffect(() => {
    if (!inspectionTableReady) return;
    const ch = supabase
      .channel(`checkout-insp-${bookingId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'room_inspections', filter: `booking_id=eq.${bookingId}` },
        () => {
          fetchLatestInspection();
        }
      )
      .subscribe();
    return () => {
      supabase.removeChannel(ch);
    };
  }, [bookingId, inspectionTableReady, fetchLatestInspection]);

  const handleRequestInspection = async () => {
    setRequestingInspect(true);
    setError('');
    try {
      const { data, error: insErr } = await supabase
        .from('room_inspections')
        .insert({
          room_id: roomId,
          room_no: roomNo,
          location: roomLocation || null,
          booking_id: bookingId,
          status: 'pending',
          requested_by: actorName,
        })
        .select('*')
        .single();
      if (insErr) {
        setError('เรียกตรวจไม่สำเร็จ (ตรวจสอบว่ารัน upgrade_housekeeping_v2.sql แล้ว): ' + insErr.message);
      } else if (data) {
        setInspection(data as RoomInspection);
      }
    } finally {
      setRequestingInspect(false);
    }
  };

  const baht = (n: number) => '฿' + n.toLocaleString();

  // ---- สูตรกลาง: ค่าใช้จ่ายต้องชำระครบก่อน (รวมรายการล่วงหน้าของบิลนี้) ที่เหลือจึงนับเป็นมัดจำ ----
  const d = computeDeposit([
    ...txs,
    ...(futureScheduled > 0
      ? [{ transaction_type: 'revenue', category: 'future_scheduled', amount: futureScheduled }]
      : []),
  ]);
  const { charges, cash, target, unpaid, held, shortfall, excess } = d;

  const damageTotal = hasDamage ? Math.max(0, Number(damageAmount) || 0) : 0;
  const deductFromDeposit = Math.min(damageTotal, held);
  const depositRefund = Math.max(0, held - deductFromDeposit);
  const extraToCollect = Math.max(0, damageTotal - held);
  const totalToReturn = depositRefund + excess; // มัดจำที่คืน + เงินทอนที่ต้องคืน

  // ผ่านด่านตรวจห้องแล้วหรือไม่: แม่บ้านตรวจแล้ว (ok / issue) หรือฟรอนต์ติ๊กยืนยันเอง หรือตารางยังไม่ได้ติดตั้ง
  const inspectionCleared =
    !inspectionTableReady ||
    inspection?.status === 'ok' ||
    inspection?.status === 'issue' ||
    inspection?.status === 'skipped_ok' ||
    fastTrackChecked ||
    hasDamage;

  const canConfirm = () => {
    if (saving || loading) return false;
    if (unpaid > 0 && !isTester) return false;
    if (!inspectionCleared) return false;
    if (hasDamage && damageTotal <= 0) return false;
    if (damageTotal > 0 && !damageReason.trim()) return false;
    return true;
  };

  const handleConfirm = async () => {
    if (!ensureShiftWritable()) return; // ล็อกกะข้ามวัน (เลย 06:30 น. ต้องปิดกะก่อน)
    if (!canConfirm()) return;
    setSaving(true);
    setError('');

    const needsLedger = held > 0 || excess > 0 || damageTotal > 0;
    if (needsLedger && !activeShift) {
      setError('กรุณาเปิดกะก่อนทำรายการคืนเงิน / เก็บค่าเสียหาย');
      setSaving(false);
      return;
    }

    // อัปโหลดรูปหลักฐานเพิ่มเติมจากฝั่งฟรอนต์ (ถ้ามี — ย่อขนาดอัตโนมัติ)
    const uploadedUrls: string[] = [...(inspection?.photo_urls || [])];
    try {
      for (const f of frontDeskPhotoFiles) {
        uploadedUrls.push(await uploadHousekeepingPhoto(roomId, f, 'damage_fd'));
      }
    } catch (e: any) {
      setError('อัปโหลดรูปหลักฐานไม่สำเร็จ: ' + (e?.message || 'ไม่ทราบสาเหตุ'));
      setSaving(false);
      return;
    }

    if (needsLedger && activeShift) {
      const shiftLocTag = shiftLocation ? ` [SHIFTLOC:${shiftLocation}]` : '';
      const roomLocTag = roomLocation ? ` [ROOMLOC:${roomLocation}]` : '';
      const base = {
        shift_id: activeShift.id === 'dummy-shift-id' ? null : activeShift.id,
        staff_name: actorName,
        room_id: roomId,
        booking_id: bookingId,
      };
      const rows: any[] = [];

      // 1. เงินทอนที่ต้องคืน (ลูกค้าจ่ายเกินยอดที่ตกลงเก็บ)
      if (excess > 0) {
        rows.push({
          ...base,
          transaction_type: 'deposit',
          category: 'คืนเงินทอน',
          amount: -excess,
          notes: 'คืนเงินที่ลูกค้าจ่ายเกิน',
        });
      }
      // 2. คืนมัดจำ (ส่วนที่ไม่ถูกหัก)
      if (depositRefund > 0) {
        rows.push({
          ...base,
          transaction_type: 'deposit',
          category: 'คืนมัดจำกุญแจ',
          amount: -depositRefund,
          notes: deductFromDeposit > 0 ? `คืนบางส่วน (หักค่าเสียหาย ${deductFromDeposit.toLocaleString()} บาท)` : 'คืนเต็มจำนวน',
        });
      }
      // 3. ส่วนที่หัก/ริบจากมัดจำ เป็นรายได้โรงแรม
      if (deductFromDeposit > 0) {
        rows.push({
          ...base,
          transaction_type: 'revenue',
          category: 'ค่าปรับ/ริบมัดจำกุญแจ',
          amount: deductFromDeposit,
          notes: `หักจากมัดจำ ${deductFromDeposit.toLocaleString()} บาท: ${damageReason.trim()}${inspection?.inspector_name ? ` (ตรวจโดย ${inspection.inspector_name})` : ''}`,
        });
      }
      // 4. ส่วนเกินมัดจำ (ค่าเสียหาย > มัดจำที่ถือไว้) -> บันทึกรายได้ + รับชำระคู่กันให้ยอดสุทธิสมดุล 0
      if (extraToCollect > 0) {
        const payTimeEff = extraPayTime || formatDateTimeLocal(getNow());
        const txTimeTag = extraPayMethod !== 'cash' ? ` [TXTIME:${payTimeEff}]` : '';
        rows.push({
          ...base,
          transaction_type: 'revenue',
          category: 'ค่าปรับ/ค่าเสียหาย',
          amount: extraToCollect,
          notes: `เก็บเพิ่มส่วนเกินมัดจำ (รวมเสียหาย ${damageTotal.toLocaleString()} - มัดจำ ${held.toLocaleString()}): ${damageReason.trim()}${inspection?.inspector_name ? ` (ตรวจโดย ${inspection.inspector_name})` : ''}`,
        });
        const payNote =
          extraPayMethod === 'transfer'
            ? `[BANK:${extraBank || 'SCB'}] โอนเวลา: ${payTimeEff.replace('T', ' ')} ค่าเสียหายส่วนเกินมัดจำ${txTimeTag}${shiftLocTag}${roomLocTag}`
            : extraPayMethod === 'credit_card'
            ? `รูดบัตรเวลา: ${payTimeEff.replace('T', ' ')} ค่าเสียหายส่วนเกินมัดจำ${txTimeTag}${shiftLocTag}${roomLocTag}`
            : `รับเงินสดค่าเสียหายส่วนเกินมัดจำ${shiftLocTag}${roomLocTag}`;
        rows.push({
          ...base,
          transaction_type: 'payment',
          category: extraPayMethod,
          amount: -extraToCollect,
          notes: payNote,
        });
      }

      if (rows.length > 0) {
        const { error: insErr } = await supabase.from('ledger_transactions').insert(rows);
        if (insErr) {
          setError('บันทึกรายการไม่สำเร็จ: ' + insErr.message);
          setSaving(false);
          return;
        }
        refreshShift();
      }
    }

    // บันทึกปิดรอบด่านตรวจห้องใน room_inspections (ถ้าติดตั้งตารางแล้ว)
    if (inspectionTableReady) {
      try {
        const nowIso = new Date().toISOString();
        if (inspection) {
          await supabase
            .from('room_inspections')
            .update({
              status:
                damageTotal > 0
                  ? 'issue'
                  : inspection.status === 'pending'
                  ? 'skipped_ok'
                  : inspection.status,
              inspector_name:
                inspection.inspector_name || fastTrackInspectorName.trim() || actorName,
              inspected_at: inspection.inspected_at || nowIso,
              damage_amount: damageTotal,
              note: damageReason.trim() || inspection.note || null,
              photo_urls: uploadedUrls,
              settled_at: nowIso,
              settled_by: actorName,
              deposit_deducted: deductFromDeposit,
              extra_charged: extraToCollect,
              extra_pay_method: extraToCollect > 0 ? extraPayMethod : null,
            })
            .eq('id', inspection.id);
        } else {
          await supabase.from('room_inspections').insert({
            room_id: roomId,
            room_no: roomNo,
            location: roomLocation || null,
            booking_id: bookingId,
            status: damageTotal > 0 ? 'issue' : 'skipped_ok',
            requested_by: actorName,
            inspector_name: fastTrackInspectorName.trim() || actorName,
            inspected_at: nowIso,
            damage_amount: damageTotal,
            note: damageReason.trim() || 'ฟรอนต์ยืนยันตรวจห้องปกติตอนเช็คเอาท์',
            photo_urls: uploadedUrls,
            settled_at: nowIso,
            settled_by: actorName,
            deposit_deducted: deductFromDeposit,
            extra_charged: extraToCollect,
            extra_pay_method: extraToCollect > 0 ? extraPayMethod : null,
          });
        }
      } catch (e) {
        console.warn('room_inspections settle failed', e);
      }
    }

    if (damageTotal > 0) {
      await logActivity({
        category: 'billing',
        action: 'payment',
        staffName: actorName,
        shiftName: activeShift?.staff_name || null,
        roomNo,
        target: `ห้อง ${roomNo} ค่าเสียหายตอนเช็คเอาท์`,
        details: `ค่าเสียหายรวม ฿${damageTotal.toLocaleString()} (หักมัดจำ ฿${deductFromDeposit.toLocaleString()}${extraToCollect > 0 ? ` + เก็บเพิ่ม ฿${extraToCollect.toLocaleString()} [${extraPayMethod}]` : ''}) เหตุผล: ${damageReason.trim()}${inspection?.inspector_name ? ` | ผู้ตรวจ: ${inspection.inspector_name}` : ''}`,
      });
    }

    setSaving(false);
    onConfirmed();
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-sm" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md max-h-[92vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-3.5 border-b border-slate-100 bg-slate-50 flex justify-between items-center sticky top-0 z-10">
          <h2 className="text-lg font-black text-slate-800">สรุปก่อนเช็คเอาท์ ห้อง {roomNo}</h2>
          <button onClick={onClose} className="px-2.5 py-1 bg-slate-200 hover:bg-slate-300 rounded-full font-bold text-sm">✕</button>
        </div>

        {loading ? (
          <p className="p-8 text-center text-slate-400">กำลังโหลด...</p>
        ) : (
          <div className="p-5 space-y-4">
            {/* 1. สรุปบิลค่าห้อง/บริการ */}
            <div className="space-y-1.5 text-sm">
              <div className="flex justify-between"><span className="text-slate-600">ค่าใช้จ่ายทั้งหมด (ห้อง + เพิ่มเติม + POS)</span><b>{baht(charges)}</b></div>
              <div className="flex justify-between text-emerald-700"><span>ชำระแล้ว (เงินสด/โอน/บัตร)</span><b>-{baht(cash)}</b></div>
              <div className={'flex justify-between pt-2 border-t border-slate-200 text-base font-black ' + (unpaid > 0 ? 'text-rose-600' : 'text-emerald-600')}>
                <span>{unpaid > 0 ? 'ค่าใช้จ่ายค้างชำระ' : 'ค่าใช้จ่ายชำระครบแล้ว'}</span>
                <span>{baht(unpaid)}</span>
              </div>
            </div>

            {unpaid > 0 && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
                {isTester
                  ? 'มียอดค้างชำระ (โหมดทดลองใช้งานข้ามได้)'
                  : 'ค่าใช้จ่ายยังชำระไม่ครบ กรุณากลับไปกด "จัดการบิล / ชำระเงิน" เพื่อรับชำระให้ครบก่อนเช็คเอาท์'}
              </div>
            )}

            {/* 2. ด่านตรวจห้องก่อนเช็คเอาท์ (Pre-Checkout Inspection) */}
            {inspectionTableReady && (
              <div className={`p-3.5 rounded-xl border-2 space-y-2.5 ${
                inspection?.status === 'issue'
                  ? 'border-rose-300 bg-rose-50/70'
                  : inspection?.status === 'ok'
                  ? 'border-emerald-300 bg-emerald-50/70'
                  : inspection?.status === 'pending'
                  ? 'border-purple-300 bg-purple-50/70'
                  : 'border-slate-200 bg-slate-50'
              }`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-black text-slate-800">🔍 ด่านตรวจห้องก่อนเช็คเอาท์</span>
                  <button
                    type="button"
                    onClick={fetchLatestInspection}
                    className="text-[11px] font-bold text-indigo-600 hover:underline"
                  >
                    🔄 อัปเดตผล
                  </button>
                </div>

                {inspection?.status === 'ok' ? (
                  <div className="text-xs space-y-1">
                    <div className="font-black text-emerald-700">
                      ✅ ตรวจแล้ว — ห้องปกติ / ของครบ
                    </div>
                    <div className="text-[11px] text-slate-600">
                      ผู้ตรวจ: <b>{inspection.inspector_name || 'แม่บ้าน'}</b> •{' '}
                      {inspection.inspected_at
                        ? new Date(inspection.inspected_at).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) + ' น.'
                        : ''}
                    </div>
                    {inspection.lost_found_note && (
                      <div className="p-2 rounded-lg bg-amber-100 text-amber-900 font-bold text-[11px]">
                        🎒 พบของลูกค้าลืมไว้: {inspection.lost_found_note}
                      </div>
                    )}
                    {(inspection.photo_urls || []).length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {inspection.photo_urls.map((u, idx) => (
                          <button key={u} type="button" onClick={() => setLightboxUrl(u)} className="w-14 h-14 rounded-lg overflow-hidden border border-emerald-300">
                            <img src={u} alt={`รูป ${idx + 1}`} className="w-full h-full object-cover" />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ) : inspection?.status === 'issue' ? (
                  <div className="text-xs space-y-1.5">
                    <div className="font-black text-rose-700">
                      🚨 พบปัญหา / ของเสียหาย • เสนอเก็บ {baht(Number(inspection.damage_amount || 0))}
                    </div>
                    <div className="text-[11px] text-slate-600">
                      ผู้ตรวจ: <b>{inspection.inspector_name || 'แม่บ้าน'}</b> •{' '}
                      {inspection.inspected_at
                        ? new Date(inspection.inspected_at).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) + ' น.'
                        : ''}
                    </div>
                    {Array.isArray(inspection.issue_items) && inspection.issue_items.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {inspection.issue_items.map((it, idx) => (
                          <span key={idx} className="px-2 py-0.5 rounded bg-white border border-rose-200 text-rose-700 font-bold text-[11px]">
                            {it.label}: ฿{Number(it.amount || 0).toLocaleString()}
                          </span>
                        ))}
                      </div>
                    )}
                    {inspection.note && <div className="text-[11px] text-slate-700">📝 {inspection.note}</div>}
                    {inspection.lost_found_note && (
                      <div className="p-1.5 rounded-lg bg-amber-100 text-amber-900 font-bold text-[11px]">
                        🎒 ของลูกค้าลืม: {inspection.lost_found_note}
                      </div>
                    )}
                    {(inspection.photo_urls || []).length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {inspection.photo_urls.map((u, idx) => (
                          <button key={u} type="button" onClick={() => setLightboxUrl(u)} className="w-16 h-16 rounded-lg overflow-hidden border-2 border-rose-300 cursor-pointer">
                            <img src={u} alt={`หลักฐาน ${idx + 1}`} className="w-full h-full object-cover" />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ) : inspection?.status === 'pending' ? (
                  <div className="space-y-2 text-xs">
                    <div className="flex items-center gap-2 text-purple-800 font-black">
                      <span className="animate-ping w-2 h-2 rounded-full bg-purple-600 inline-block" />
                      <span>กำลังรอแม่บ้านตรวจห้อง... (เรียกเมื่อ {new Date(inspection.requested_at).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })} น.)</span>
                    </div>
                    <label className="flex items-start gap-2 bg-white border border-purple-200 rounded-lg p-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={fastTrackChecked}
                        onChange={e => setFastTrackChecked(e.target.checked)}
                        className="mt-0.5 w-4 h-4 rounded text-emerald-600"
                      />
                      <span className="text-[11px] text-slate-700 font-semibold leading-snug">
                        ทางลัด: แม่บ้านตรวจและแจ้งปากเปล่าแล้วว่า <b>ปกติ (ไม่มีปัญหา)</b>
                      </span>
                    </label>
                    {fastTrackChecked && (
                      <input
                        type="text"
                        value={fastTrackInspectorName}
                        onChange={e => setFastTrackInspectorName(e.target.value)}
                        placeholder={`ชื่อผู้ตรวจ (เว้นว่าง = ${actorName})`}
                        className="w-full border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white"
                      />
                    )}
                  </div>
                ) : (
                  <div className="space-y-2 text-xs">
                    <button
                      type="button"
                      onClick={handleRequestInspection}
                      disabled={requestingInspect}
                      className="w-full py-2.5 px-3 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-black text-xs shadow-xs active:scale-98 transition-all disabled:opacity-50"
                    >
                      {requestingInspect ? 'กำลังส่งแจ้งเตือน...' : '🔔 เรียกแม่บ้านตรวจห้อง (ส่งเสียง+สั่นทันที)'}
                    </button>
                    <label className="flex items-start gap-2 bg-white border border-slate-200 rounded-lg p-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={fastTrackChecked}
                        onChange={e => setFastTrackChecked(e.target.checked)}
                        className="mt-0.5 w-4 h-4 rounded text-emerald-600"
                      />
                      <span className="text-[11px] text-slate-700 font-semibold leading-snug">
                        <b>ยืนยันตรวจห้องแล้ว — ไม่มีปัญหา</b> (กรณีแม่บ้านแจ้งปากเปล่า/เร่งด่วน)
                      </span>
                    </label>
                    {fastTrackChecked && (
                      <input
                        type="text"
                        value={fastTrackInspectorName}
                        onChange={e => setFastTrackInspectorName(e.target.value)}
                        placeholder={`ชื่อแม่บ้านผู้ตรวจ (เว้นว่าง = ${actorName})`}
                        className="w-full border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white"
                      />
                    )}
                  </div>
                )}
              </div>
            )}

            {/* 3. เงินมัดจำกุญแจ & หักค่าเสียหาย / เก็บเพิ่มส่วนเกิน (ฟรอนต์ทำได้เองเลย) */}
            <div className="p-4 rounded-xl border-2 border-amber-200 bg-amber-50 space-y-3">
              <div className="flex justify-between items-center">
                <span className="font-bold text-amber-800 text-sm">🔑 เงินมัดจำกุญแจที่ถือไว้</span>
                <span className="text-xl font-black text-amber-700">{baht(held)}</span>
              </div>

              {target > 0 && shortfall > 0 && (
                <div className="text-[11px] flex justify-between font-bold text-rose-600">
                  <span>⚠ ตกลงเก็บ {baht(target)} (เก็บได้จริง {baht(held)} ขาด {baht(shortfall)})</span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => { setHasDamage(false); setDamageAmount(''); }}
                  className={`py-2 px-2 rounded-xl font-black border transition-all ${
                    !hasDamage
                      ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-emerald-50'
                  }`}
                >
                  ✅ ไม่มีค่าเสียหาย
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setHasDamage(true);
                    if (damageAmount === '' && held > 0) setDamageAmount(held);
                  }}
                  className={`py-2 px-2 rounded-xl font-black border transition-all ${
                    hasDamage
                      ? 'bg-rose-600 text-white border-rose-600 shadow-xs'
                      : 'bg-white text-rose-700 border-rose-200 hover:bg-rose-50'
                  }`}
                >
                  🚨 หัก/เก็บค่าเสียหาย
                </button>
              </div>

              {hasDamage && (
                <div className="space-y-2.5 pt-1">
                  {/* ปุ่มจิ้มรายการมาตรฐานไวๆ */}
                  <div className="flex flex-wrap gap-1">
                    {DEFAULT_DAMAGE_PRESETS.slice(0, 6).map(p => (
                      <button
                        key={p.label}
                        type="button"
                        onClick={() => {
                          setDamageAmount(prev => (Number(prev) || 0) + p.defaultAmount);
                          setDamageReason(prev =>
                            prev ? `${prev}, ${p.label} (฿${p.defaultAmount})` : `${p.label} (฿${p.defaultAmount})`
                          );
                        }}
                        className="px-2 py-0.5 rounded-md bg-white hover:bg-rose-50 border border-rose-200 text-[10.5px] font-bold text-rose-700"
                      >
                        +{p.label} {p.defaultAmount}฿
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-700 whitespace-nowrap">ค่าเสียหายรวม:</span>
                    <input
                      type="number"
                      min={1}
                      value={damageAmount}
                      onChange={e => setDamageAmount(e.target.value === '' ? '' : Number(e.target.value))}
                      className="flex-1 border border-rose-300 bg-white rounded-lg p-2 text-right font-black text-rose-700 text-base"
                      placeholder="จำนวนเงินรวม (บาท)"
                    />
                    <span className="font-bold text-slate-500">฿</span>
                  </div>

                  <input
                    type="text"
                    value={damageReason}
                    onChange={e => setDamageReason(e.target.value)}
                    placeholder="เหตุผล/รายการเสียหาย (จำเป็น) เช่น กุญแจหาย, ผ้าปูไหม้..."
                    className="w-full border border-slate-300 bg-white rounded-lg p-2 text-xs font-semibold"
                  />

                  <label className="block bg-white border border-dashed border-slate-300 rounded-lg px-2.5 py-1.5 text-[11px] cursor-pointer">
                    <span className="font-bold text-slate-600">📷 แนบรูปหลักฐานเพิ่มเติม (ถ้ามี): </span>
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      onChange={e => setFrontDeskPhotoFiles(Array.from(e.target.files || []))}
                      className="mt-1 block w-full text-[11px]"
                    />
                  </label>
                </div>
              )}

              {/* สรุปการคำนวณมัดจำ / เก็บเพิ่ม */}
              <div className="space-y-1 text-xs pt-2 border-t border-amber-200">
                {deductFromDeposit > 0 && (
                  <div className="flex justify-between">
                    <span className="font-bold text-slate-700">หักจากเงินมัดจำ (รายได้โรงแรม)</span>
                    <span className="font-black text-rose-600">-{baht(deductFromDeposit)}</span>
                  </div>
                )}
                <div className="flex justify-between text-sm">
                  <span className="font-bold text-slate-700">คืนมัดจำให้ลูกค้า</span>
                  <span className="font-black text-emerald-700">{baht(depositRefund)}</span>
                </div>
              </div>

              {/* กรณีค่าเสียหาย > เงินมัดจำ -> เรียกเก็บเพิ่มจากลูกค้า */}
              {extraToCollect > 0 && (
                <div className="p-3 rounded-xl bg-rose-50 border-2 border-rose-300 space-y-2 text-xs">
                  <div className="flex justify-between items-center text-rose-800">
                    <span className="font-black">💳 มัดจำไม่พอ — เก็บเพิ่มจากลูกค้า</span>
                    <span className="text-lg font-black text-rose-600">+{baht(extraToCollect)}</span>
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    <button
                      type="button"
                      disabled={isCrossLocation}
                      onClick={() => { setExtraPayMethod('cash'); setExtraPayTime(''); }}
                      className={`py-1.5 rounded-lg font-bold border ${
                        extraPayMethod === 'cash'
                          ? 'bg-emerald-600 text-white border-emerald-600'
                          : 'bg-white text-slate-700 border-slate-200 disabled:opacity-40'
                      }`}
                    >
                      💵 เงินสด
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (extraPayMethod !== 'transfer') setExtraPayTime(formatDateTimeLocal(getNow()));
                        setExtraPayMethod('transfer');
                      }}
                      className={`py-1.5 rounded-lg font-bold border ${
                        extraPayMethod === 'transfer'
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white text-slate-700 border-slate-200'
                      }`}
                    >
                      📱 โอนเงิน
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (extraPayMethod !== 'credit_card') setExtraPayTime(formatDateTimeLocal(getNow()));
                        setExtraPayMethod('credit_card');
                      }}
                      className={`py-1.5 rounded-lg font-bold border ${
                        extraPayMethod === 'credit_card'
                          ? 'bg-purple-600 text-white border-purple-600'
                          : 'bg-white text-slate-700 border-slate-200'
                      }`}
                    >
                      💳 บัตร
                    </button>
                  </div>
                  {extraPayMethod === 'transfer' && (
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap gap-1">
                        {bankAccounts.map(b => (
                          <button
                            key={b}
                            type="button"
                            onClick={() => {
                              setExtraBank(b);
                              if (!extraPayTime) setExtraPayTime(formatDateTimeLocal(getNow()));
                            }}
                            className={`px-2 py-0.5 rounded font-black border text-[11px] ${
                              extraBank === b ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-blue-700 border-blue-200'
                            }`}
                          >
                            {b}
                          </button>
                        ))}
                      </div>
                      <TransferTimePicker value={extraPayTime} onChange={setExtraPayTime} />
                    </div>
                  )}
                  {extraPayMethod === 'credit_card' && (
                    <TransferTimePicker value={extraPayTime} onChange={setExtraPayTime} />
                  )}
                </div>
              )}
            </div>

            {excess > 0 && (
              <div className="p-3 rounded-xl bg-sky-50 border border-sky-200 text-sky-800 text-xs font-bold flex justify-between">
                <span>💵 เงินทอนที่ต้องคืนลูกค้า (จ่ายเกินยอดที่ตกลง)</span>
                <span>{baht(excess)}</span>
              </div>
            )}

            {totalToReturn > 0 && (
              <div className="flex justify-between items-center p-3 rounded-xl bg-emerald-50 border border-emerald-200">
                <span className="font-bold text-emerald-800 text-sm">รวมเงินที่ต้องคืนลูกค้าตอนนี้</span>
                <span className="text-xl font-black text-emerald-700">{baht(totalToReturn)}</span>
              </div>
            )}

            {!inspectionCleared && inspectionTableReady && (
              <p className="text-[11px] font-bold text-purple-700 bg-purple-50 border border-purple-200 rounded-lg px-2.5 py-1.5">
                ℹ️ กรุณารอผลตรวจจากแม่บ้าน หรือติ๊ก &ldquo;ยืนยันตรวจห้องแล้ว — ไม่มีปัญหา&rdquo; ด้านบนก่อนกดเช็คเอาท์
              </p>
            )}

            {error && <p className="text-xs font-bold text-rose-600 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5">{error}</p>}

            <button
              type="button"
              onClick={() => setShowReceiptModal(true)}
              className="w-full py-2.5 rounded-xl font-bold bg-slate-800 hover:bg-slate-700 text-white text-xs flex items-center justify-center gap-2 transition-colors"
            >
              <span>🖨️</span> พิมพ์ใบเสร็จ / เลือกวันที่ &amp; ซ่อนรายการ (Folio Receipt)
            </button>

            <div className="flex gap-3">
              <button onClick={onClose} className="flex-1 py-3 rounded-xl font-bold bg-slate-100 hover:bg-slate-200 text-slate-700">ยกเลิก</button>
              <button
                onClick={handleConfirm}
                disabled={!canConfirm()}
                className="flex-[2] py-3 rounded-xl font-black text-white bg-red-500 hover:bg-red-600 disabled:bg-slate-300 shadow-lg text-sm"
              >
                {saving
                  ? 'กำลังบันทึก...'
                  : extraToCollect > 0
                  ? `👋 รับเพิ่ม ${baht(extraToCollect)} & เช็คเอาท์`
                  : '👋 ยืนยันเช็คเอาท์'}
              </button>
            </div>
          </div>
        )}

        {showReceiptModal && (
          <FolioReceiptModal
            roomId={roomId}
            roomNo={roomNo}
            bookingId={bookingId}
            onClose={() => setShowReceiptModal(false)}
          />
        )}

        {lightboxUrl && (
          <div className="fixed inset-0 z-[130] bg-black/85 flex items-center justify-center p-4" onClick={() => setLightboxUrl(null)}>
            <img src={lightboxUrl} alt="หลักฐาน" className="max-w-full max-h-[85vh] rounded-xl shadow-2xl" />
          </div>
        )}
      </div>
    </div>
  );
}
