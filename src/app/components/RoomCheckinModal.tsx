"use client";

import { useState, useEffect, useRef } from "react";
import { supabase } from "@/lib/supabase";
import { RoomStatus, GroupBookingInfo, GroupBookingRoomItem } from "../checkin/page";

type LedgerTransaction = { id: string, category: string, amount: number, created_at: string, staff_name?: string, notes?: string, shift_id?: string | null };
import { useSimulatedTime } from "@/contexts/SimulatedTimeContext";
import BillingModal from "./BillingModal";
import CheckoutSummaryModal from "./CheckoutSummaryModal";
import TransferTimePicker, { formatDateTimeLocal } from "./TransferTimePicker";
import SlipScanResultBox, { recordUsedSlipRef, scanSlipFile } from "./SlipScanResultBox";
import { SlipScanResult } from "@/lib/thaiSlip";
import { useShift } from "@/contexts/ShiftContext";
import { logActivity, fetchActivityLogs, ActivityLogEntry, ACTIVITY_ACTION_LABELS } from "@/lib/activityLog";
import {
  fetchStayoverMap,
  logHousekeepingAction,
  StayoverRoomState,
  updateStayoverRoom,
} from "@/lib/housekeeping";
import SignaturePad, { SignaturePadHandle } from "./SignaturePad";
import {
  PrimaryRoomType,
  EarlyCheckinRates,
  EarlyCheckinBandConfig,
  DEFAULT_EARLY_CHECKIN_RATES,
  getCurrentEarlyCheckinBand,
  calculateEarlyCheckinFee,
  inferPrimaryRoomType,
} from "@/lib/earlyCheckin";
import {
  LateCheckoutRates,
  LateCheckoutEvaluation,
  DEFAULT_LATE_CHECKOUT_RATES,
  OVERNIGHT_FORCE_EXTEND_MINUTES,
  SHORT_STAY_MANDATORY_CHECKOUT_MINUTES,
  evaluateLateCheckout,
  mergeLateCheckoutRates,
} from "@/lib/lateCheckout";


export type RatePlan = {
  id: string;
  name: string;
};
export type DailyRate = {
  date: string;
  targetPrice: number;
  actualPrice: number | '';
  isOverride: boolean;
  ratePlanName?: string;
};

export type FieldEditEntry = {
  oldValue: string;
  newValue: string;
  by: string;
  at: string;
};

export type BookingMeta = {
  history?: Record<string, FieldEditEntry[]>;
  bookingNote?: string;
  guestSignature?: string; // ลายเซ็นดิจิทัลของลูกค้าเพื่อยืนยันยอดเงินก่อนเช็คอิน
  guestSignedAt?: string; // เวลาที่ลงลายเซ็น (ISO String)
  groupInfo?: GroupBookingInfo;
  targetPrices?: {
    totalTargetPrice: number;
    dailyTargets?: Record<string, number>;
    timeBand?: string;
    stayType?: 'overnight' | 'short_stay';
  };
};

interface ModalProps {
  room: RoomStatus;
  allRooms?: RoomStatus[];
  dateOffset: number;
  onClose: () => void;
  onUpdate: () => void;
}

export default function RoomCheckinModal({ room, allRooms = [], dateOffset, onClose, onUpdate }: ModalProps) {
  const { getNow } = useSimulatedTime();
  const { activeShift, operatorName, ensureShiftWritable, currentBusinessDate, closeDayBusinessDate, refreshShift, getActiveBusinessDate } = useShift();
  const displayDate = getActiveBusinessDate();
  displayDate.setDate(displayDate.getDate() + dateOffset);
  const displayDateStr = `${displayDate.getFullYear()}-${String(displayDate.getMonth() + 1).padStart(2, '0')}-${String(displayDate.getDate()).padStart(2, '0')}`;
  const [showBilling, setShowBilling] = useState(false);
  const [showCheckoutSummary, setShowCheckoutSummary] = useState(false);
  const [stayoverState, setStayoverState] = useState<StayoverRoomState | null>(null);
  const [stayoverSaving, setStayoverSaving] = useState(false);

  useEffect(() => {
    if (room.status === 'occupied' && dateOffset === 0) {
      fetchStayoverMap(displayDateStr).then(map => setStayoverState(map[room.id] || null));
    } else {
      setStayoverState(null);
    }
  }, [room.id, room.status, dateOffset, displayDateStr]);
  const [newBookingId, setNewBookingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [guestCount, setGuestCount] = useState<number | ''>(room.guest_count || 2);
  const [guestName, setGuestName] = useState<string>(room.guest_name === 'ไม่ระบุชื่อ' ? "" : (room.guest_name || ""));
  const [guestPhone, setGuestPhone] = useState<string>(room.guest_phone || "");
  const [bookingNote, setBookingNote] = useState<string>(room.booking_note || "");
  const [skipPhone, setSkipPhone] = useState<boolean>(false);
  const [pendingCheckInAfterPhone, setPendingCheckInAfterPhone] = useState<{ isReservationForToday: boolean } | null>(null);
  const phoneInputRef = useRef<HTMLInputElement>(null);
  const submitLockRef = useRef(false);
  const paymentSectionRef = useRef<HTMLDivElement>(null);
  const receivedCashInputRef = useRef<HTMLInputElement>(null);
  const payCashInputRef = useRef<HTMLInputElement>(null);
  const [extrasManagerUnlocked, setExtrasManagerUnlocked] = useState(false);
  const [extrasManagerName, setExtrasManagerName] = useState('');
  const [extrasEditNote, setExtrasEditNote] = useState('');
  const [showExtrasPinPrompt, setShowExtrasPinPrompt] = useState(false);
  const [extrasPin, setExtrasPin] = useState('');
  const [extrasPinError, setExtrasPinError] = useState('');
  const [bookingMeta, setBookingMeta] = useState<BookingMeta>({});
  // State สำหรับหน้าจอตรวจสอบยอด & ลายเซ็นลูกค้าก่อนเข้าพัก (Guest Check-in Confirmation)
  const [pendingSignatureCheckin, setPendingSignatureCheckin] = useState<{
    mode: 'fresh' | 'reserved';
    type?: 'overnight' | 'short_stay';
  } | null>(null);
  // State สำหรับแจ้งเตือนกรณี Walk-in / จองภายในวันหลังเที่ยงคืน (00:00 - 06:44 น.)
  const [pendingMidnightWarning, setPendingMidnightWarning] = useState<{
    isReservationForToday: boolean;
  } | null>(null);
  const customerSigPadRef = useRef<SignaturePadHandle>(null);

  // State สำหรับแก้ไขประวัติชำระเงินเดิมในหน้านี้
  const [editingPayTxId, setEditingPayTxId] = useState<string | null>(null);
  const [editPayMethod, setEditPayMethod] = useState<'cash' | 'transfer' | 'credit_card'>('cash');
  const [editPayBank, setEditPayBank] = useState<string>('SCB');
  const [editPaySlipTime, setEditPaySlipTime] = useState<string>('');
  const [editPayAmount, setEditPayAmount] = useState<number | ''>('');

  // State สำหรับมาด้วยกันหลายห้อง (Group Booking - จ่ายรวมบิลนี้)
  const [groupSubRooms, setGroupSubRooms] = useState<{
    roomId: string;
    roomNo: string;
    location: string | null;
    roomType: string;
    price: number | '';
    unitPriceNight: number;
    unitPriceTemp: number;
    keyDeposit: number | '';
    keyDepositEnabled: boolean;
  }[]>([]);
  const [showAddGroupRoomPicker, setShowAddGroupRoomPicker] = useState(false);
  const [savedDailyRates, setSavedDailyRates] = useState<{ target_date: string; amount: number; is_manual_override?: boolean }[]>([]);
  const [initialSnapshot, setInitialSnapshot] = useState<{
    guestPhone: string;
    guestName: string;
    stayType: 'overnight' | 'short_stay';
    nights: number;
    hours: number;
    actualPrice: number;
    dailyRates: Record<string, number>;
    keyDepositEnabled: boolean;
    keyDepositAmount: number;
  } | null>(null);
  // จองแล้ว/เข้าพักแล้ว: ล็อกข้อมูลลูกค้าและราคา เว้นแต่ Admin/Manager ปลดล็อกด้วย PIN ทุกครั้ง
  const isExistingBooking = room.status === 'occupied' || room.status === 'reserved';
  const isDirtyTodayReserveOnly = dateOffset === 0 && (room.status === 'dirty' || room.status === 'cleaning');
  const isBookingLocked = isExistingBooking && !extrasManagerUnlocked;
    const [nights, setNights] = useState<number | ''>(() => {
    if (room.status === 'reserved' || room.status === 'occupied') {
      if (room.check_in_time && room.check_out_time) {
        const inTime = new Date(room.check_in_time);
        const outTime = new Date(room.check_out_time);
        const diff = outTime.getTime() - inTime.getTime();
        const n = Math.round(diff / (1000 * 60 * 60 * 24));
        if (n > 0) return n;
      }
    }
    if (dateOffset === 0 && room.status !== 'dirty' && room.status !== 'cleaning') {
      const h = getNow().getHours();
      if (h >= 0 && h < 7) return 0; // Late night defaults to 0 nights (checkout today noon)
    }
    return 1;
  });
  const [hours, setHours] = useState<number | ''>(3);
  const [extendHours, setExtendHours] = useState<number | ''>(1);
  const [extendNights, setExtendNights] = useState<number | ''>(1);
  const [extendWholeGroup, setExtendWholeGroup] = useState<boolean>(true);
  const [nextBookingLimit, setNextBookingLimit] = useState<{
    maxNights: number;
    roomNo: string;
    guestName: string | null;
    checkInTime: string;
  } | null>(null);
  const [maxExtendLimit, setMaxExtendLimit] = useState<{
    maxNights: number;
    roomNo: string;
    guestName: string | null;
    checkInTime: string;
  } | null>(null);
  const [activeTab, setActiveTab] = useState<'overnight' | 'short_stay'>('overnight');
  
  // Rate Plan State
  const [ratePlans, setRatePlans] = useState<RatePlan[]>([]);
  const [selectedRatePlanId, setSelectedRatePlanId] = useState<string>('');
  const [dailyBreakdown, setDailyBreakdown] = useState<DailyRate[]>([]);
  const [totalTargetPrice, setTotalTargetPrice] = useState(0);
  const [ratePlanTempPrices, setRatePlanTempPrices] = useState<Record<string, Record<string, number>>>({});
  const [shortStayBase3Hr, setShortStayBase3Hr] = useState<number>(room.price_temp || 350);

  // ปัดเศษขึ้นให้ลงท้ายด้วย 50 หรือ 00 เสมอ (ยึดจากฐาน 3 ชม. แรก)
  const roundUpToEasyChange = (rawVal: number): number => {
    if (rawVal <= 0) return 0;
    return Math.ceil(rawVal / 50) * 50;
  };

  // Fetch Base Data on Mount
    const [yieldRules, setYieldRules] = useState<any>(null);
    const [availablePercent, setAvailablePercent] = useState(100);
    const [earlyCheckinRates, setEarlyCheckinRates] = useState<EarlyCheckinRates>(DEFAULT_EARLY_CHECKIN_RATES);
    const [lateCheckoutRates, setLateCheckoutRates] = useState<LateCheckoutRates>(DEFAULT_LATE_CHECKOUT_RATES);
    const [lateRatesReady, setLateRatesReady] = useState(false);
    const [roomMainTypesMap, setRoomMainTypesMap] = useState<Record<string, PrimaryRoomType>>({});

    useEffect(() => {
      const fetchBaseData = async () => {
        // 1. Fetch Rate Plans
        const { data: plans } = await supabase.from('rate_plans').select('id, name').order('created_at', { ascending: true });
        if (plans) setRatePlans(plans);

        // 2. Fetch Global Yield Rules, Bank Accounts, Short-Stay Temp Prices, Early/Late Rates & Room Main Types
        const [rulesRes, bankRes, tempPricesRes, earlyRatesRes, lateRatesRes, mainTypesRes] = await Promise.all([
          supabase.from('system_settings').select('value').eq('key', 'yield_management_rules').maybeSingle(),
          supabase.from('system_settings').select('value').eq('key', 'bank_accounts').maybeSingle(),
          supabase.from('system_settings').select('value').eq('key', 'rate_plan_temp_prices').maybeSingle(),
          supabase.from('system_settings').select('value').eq('key', 'early_checkin_rates').maybeSingle(),
          supabase.from('system_settings').select('value').eq('key', 'late_checkout_rates').maybeSingle(),
          supabase.from('system_settings').select('value').eq('key', 'room_main_types').maybeSingle(),
        ]);
        if (rulesRes.data && rulesRes.data.value) setYieldRules(rulesRes.data.value);
        if (bankRes.data && Array.isArray(bankRes.data.value) && bankRes.data.value.length > 0) {
          setBankAccounts(bankRes.data.value);
          setSelectedBank(bankRes.data.value[0]);
        }
        if (tempPricesRes.data && tempPricesRes.data.value) {
          setRatePlanTempPrices(tempPricesRes.data.value as Record<string, Record<string, number>>);
        }
        if (earlyRatesRes.data && earlyRatesRes.data.value) {
          setEarlyCheckinRates({ ...DEFAULT_EARLY_CHECKIN_RATES, ...earlyRatesRes.data.value });
        }
        if (lateRatesRes.data && lateRatesRes.data.value) {
          setLateCheckoutRates(mergeLateCheckoutRates(lateRatesRes.data.value));
        }
        if (mainTypesRes.data && mainTypesRes.data.value) {
          setRoomMainTypesMap(mainTypesRes.data.value as Record<string, PrimaryRoomType>);
        }
        setLateRatesReady(true);

        // 3. Fetch Occupancy
        const { data: rooms } = await supabase.from('rooms').select('status');
        if (rooms && rooms.length > 0) {
          const available = rooms.filter(r => r.status === 'available' || r.status === 'dirty').length;
          setAvailablePercent((available / rooms.length) * 100);
        }
      };
      fetchBaseData();
    }, []);

    // Recalculate Daily Breakdown / Short-Stay Target Price when Dates, Hours, or Tab change
    useEffect(() => {
      const generateBreakdown = async () => {
        const startDate = (isExistingBooking && room.check_in_time) ? new Date(room.check_in_time) : new Date(`${displayDateStr}T12:00:00`);
        if (isExistingBooking && room.check_in_time && (startDate.getHours() < 6 || (startDate.getHours() === 6 && startDate.getMinutes() < 45))) {
          startDate.setDate(startDate.getDate() - 1);
        }
        if (!isExistingBooking && dateOffset > 0) startDate.setHours(14, 0, 0, 0);
        const todayDateStr = `${startDate.getFullYear()}-${String(startDate.getMonth() + 1).padStart(2, '0')}-${String(startDate.getDate()).padStart(2, '0')}`;
        const weekdayPlan = ratePlans.find(p => p.name.toLowerCase().includes('weekday'));
        const fallbackPlanId = weekdayPlan ? weekdayPlan.id : (ratePlans.length > 0 ? ratePlans[0].id : null);

        if (activeTab === 'short_stay') {
          setDailyBreakdown([]);
          const { data: todaySetting } = await supabase
            .from('daily_pricing_settings')
            .select('rate_plan_id')
            .eq('target_date', todayDateStr)
            .maybeSingle();

          const activePlanId = todaySetting?.rate_plan_id || fallbackPlanId;
          let base3Hr = Number(room.price_temp || 0);

          if (activePlanId && ratePlanTempPrices?.[activePlanId]?.[room.room_type] && Number(ratePlanTempPrices[activePlanId][room.room_type]) > 0) {
            base3Hr = Number(ratePlanTempPrices[activePlanId][room.room_type]);
          } else {
            // ค้นหาจาก Rate Plan อื่นที่มีการตั้งราคาชั่วคราวของประเภทห้องนี้ไว้
            for (const p of ratePlans) {
              const pTemp = ratePlanTempPrices?.[p.id]?.[room.room_type];
              if (pTemp && Number(pTemp) > 0) {
                base3Hr = Number(pTemp);
                break;
              }
            }
          }

          if (base3Hr <= 0) {
            setShortStayBase3Hr(0);
            setTotalTargetPrice(0);
            if (isExistingBooking && room.actual_price !== undefined && room.actual_price !== null) {
              setActualPrice(Number(room.actual_price));
            } else {
              setActualPrice('');
            }
            return;
          }

          setShortStayBase3Hr(base3Hr);
          const numHours = Math.max(3, Number(hours) || 3);
          const extraHourRate = roundUpToEasyChange(base3Hr / 3);
          const calcTarget = base3Hr + (numHours - 3) * extraHourRate;

          const isUnchangedExistingShortStay =
            isExistingBooking &&
            bookingMeta?.targetPrices?.stayType === 'short_stay' &&
            numHours === (initialSnapshot?.hours || 3);

          const effectiveTarget =
            isUnchangedExistingShortStay && bookingMeta?.targetPrices?.totalTargetPrice
              ? Number(bookingMeta.targetPrices.totalTargetPrice)
              : calcTarget;

          setTotalTargetPrice(effectiveTarget);

          if (isUnchangedExistingShortStay && room.actual_price !== undefined && room.actual_price !== null) {
            setActualPrice(Number(room.actual_price));
          } else {
            setActualPrice(effectiveTarget);
          }
          return;
        }
        
        const numNights = Math.max(1, Number(nights) || 0);
        const targetDates: string[] = [];
        for (let i = 0; i < numNights; i++) {
          const d = new Date(startDate);
          d.setDate(startDate.getDate() + i);
          targetDates.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
        }

        const { data: dailySettings } = await supabase
          .from('daily_pricing_settings')
          .select('*')
          .in('target_date', targetDates);

        // 3. Fetch Base Prices and Calendar Prices for all relevant rate plans
        const relevantPlanIds = new Set(dailySettings?.map(s => s.rate_plan_id) || []);
        if (fallbackPlanId) relevantPlanIds.add(fallbackPlanId);
        ratePlans.forEach(rp => relevantPlanIds.add(rp.id));

        const { data: baseData } = await supabase
          .from('rate_plan_room_types')
          .select('rate_plan_id, base_price')
          .eq('room_type', room.room_type)
          .in('rate_plan_id', Array.from(relevantPlanIds));

        const { data: calendarData } = await supabase
          .from('rate_plan_calendar')
          .select('rate_plan_id, target_date, price')
          .eq('room_type', room.room_type)
          .in('rate_plan_id', Array.from(relevantPlanIds))
          .in('target_date', targetDates);

        const breakdown: DailyRate[] = [];
        let total = 0;

        for (let i = 0; i < numNights; i++) {
          const currentDate = new Date(startDate);
          currentDate.setDate(startDate.getDate() + i);
          const dateStr = targetDates[i];
          
          const setting = dailySettings?.find(s => s.target_date === dateStr);
          const activePlanId = setting ? setting.rate_plan_id : fallbackPlanId;
          const activePlanName = ratePlans.find(rp => rp.id === activePlanId)?.name || 'Default';

          let targetPrice = Number(room.price_night || 0);
          
          if (activePlanId) {
            const calPrice = calendarData?.find(c => c.rate_plan_id === activePlanId && c.target_date === dateStr);
            if (calPrice && Number(calPrice.price) > 0) {
              targetPrice = Number(calPrice.price);
            } else {
              const baseP = baseData?.find(b => b.rate_plan_id === activePlanId);
              if (baseP && Number(baseP.base_price) > 0) targetPrice = Number(baseP.base_price);
            }
          }
          // หากแผนราคาหลักของวันนี้ไม่มีราคาของประเภทห้องนี้ ให้ค้นหาจากแผนราคาอื่นที่มีตั้งค่าไว้
          if (targetPrice <= 0 && baseData && baseData.length > 0) {
            const anyBase = baseData.find(b => Number(b.base_price) > 0);
            if (anyBase) targetPrice = Number(anyBase.base_price);
          }

          // กรณีห้องนี้ไม่มีทั้งราคาในแผนราคาบนปฏิทิน และไม่ได้ตั้งราคาค้างคืนไว้ (targetPrice <= 0): ปล่อยให้กรอกราคาเอง
          if (targetPrice <= 0) {
            const savedRate = savedDailyRates.find(r => r.target_date === dateStr);
            let dayActualPrice: number | '' = '';
            if (savedRate !== undefined) {
              dayActualPrice = Number(savedRate.amount);
            } else if (isExistingBooking && numNights === 1 && room.actual_price !== undefined && room.actual_price !== null) {
              dayActualPrice = Number(room.actual_price);
            }
            breakdown.push({
              date: dateStr,
              ratePlanName: activePlanName,
              targetPrice: 0,
              actualPrice: dayActualPrice,
              isOverride: false
            });
            continue;
          }

          let finalPrice = targetPrice;
          let rulesApplied = [];

          // APPLY SMART RULES
          if (setting && yieldRules) {
            // 1. Occupancy Sale
            if (setting.enable_occupancy_sale && availablePercent >= yieldRules.sale_threshold_percent) {
              const discount = targetPrice * (yieldRules.sale_adjustment_percent / 100);
              finalPrice -= discount;
              rulesApplied.push('🔥');
            }
            // 2. Occupancy Surge
            if (setting.enable_occupancy_surge && availablePercent <= yieldRules.surge_threshold_percent) {
              const surge = targetPrice * (yieldRules.surge_adjustment_percent / 100);
              finalPrice += surge;
              rulesApplied.push('📈');
            }
            // 3. Time Discount
            if (setting.enable_time_discount) {
              const now = new Date();
              const [h, m] = yieldRules.time_discount_start_time.split(':').map(Number);
              if (now.getHours() > h || (now.getHours() === h && now.getMinutes() >= m)) {
                const discount = targetPrice * (yieldRules.time_discount_percent / 100);
                finalPrice -= discount;
                rulesApplied.push('🌙');
              }
            }
          }

          finalPrice = Math.round(finalPrice);
          const storedTarget = bookingMeta?.targetPrices?.dailyTargets?.[dateStr];
          const effectiveTargetPrice = storedTarget !== undefined ? Number(storedTarget) : finalPrice;
          total += effectiveTargetPrice;

          const savedRate = savedDailyRates.find(r => r.target_date === dateStr);
          let dayActualPrice: number | '' = effectiveTargetPrice;
          let isOverride = false;
          if (savedRate !== undefined) {
            dayActualPrice = Number(savedRate.amount);
            isOverride = Boolean(savedRate.is_manual_override) || dayActualPrice !== effectiveTargetPrice;
          } else if (isExistingBooking && numNights === 1 && room.actual_price !== undefined && room.actual_price !== null) {
            dayActualPrice = Number(room.actual_price);
            isOverride = dayActualPrice !== effectiveTargetPrice;
          }

          breakdown.push({
            date: dateStr,
            ratePlanName: activePlanName + (rulesApplied.length > 0 ? ` ${rulesApplied.join('')}` : ''),
            targetPrice: effectiveTargetPrice,
            actualPrice: dayActualPrice,
            isOverride
          });
        }
        setDailyBreakdown(breakdown);
      };
      
      generateBreakdown();
    }, [activeTab, nights, hours, displayDateStr, dateOffset, room, yieldRules, ratePlans, ratePlanTempPrices, availablePercent, savedDailyRates, bookingMeta]);

  useEffect(() => {
    if (activeTab === 'overnight') {
      const allEmpty = dailyBreakdown.length > 0 && dailyBreakdown.every(d => d.actualPrice === '');
      const totalAct = dailyBreakdown.reduce((sum, d) => sum + (d.actualPrice === '' ? 0 : d.actualPrice), 0);
      const totalTgt = dailyBreakdown.reduce((sum, d) => sum + d.targetPrice, 0);
      setActualPrice(allEmpty ? '' : totalAct);
      setTotalTargetPrice(totalTgt);
    }
  }, [dailyBreakdown, activeTab]);

  const updateDailyActualPrice = (dateStr: string, newPrice: string) => {
    const val = newPrice === '' ? '' : Number(newPrice);
    setDailyBreakdown(prev => prev.map(d => 
      d.date === dateStr ? { ...d, actualPrice: val, isOverride: true } : d
    ));
  };


  const shiftLocation = activeShift?.shift_location || null;
  const roomLocation = room.location || null;
  const isCrossLocation = Boolean(shiftLocation && roomLocation && shiftLocation !== roomLocation);

  const [actualPrice, setActualPrice] = useState<number | ''>(room.actual_price || room.price_night || '');
  const [payCash, setPayCash] = useState<number | ''>('');
  const [payTransfer, setPayTransfer] = useState<number | ''>('');
  const [payCredit, setPayCredit] = useState<number | ''>('');
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'transfer' | 'credit' | 'none'>(isCrossLocation ? 'transfer' : 'cash');
  const [bankAccounts, setBankAccounts] = useState<string[]>(['SCB', 'KBANK']);
  const [selectedBank, setSelectedBank] = useState<string>('SCB');
  const [receivedCash, setReceivedCash] = useState<number | ''>('');
  const [isSplitPayment, setIsSplitPayment] = useState(false);
  const [showDailyDetails, setShowDailyDetails] = useState(false);
  const [discount, setDiscount] = useState<number | ''>('');
  const [isScanningSlip, setIsScanningSlip] = useState(false);
  const [lastSlipResult, setLastSlipResult] = useState<SlipScanResult | null>(null);
  const [pastPayments, setPastPayments] = useState<LedgerTransaction[]>([]);
  const [staffName, setStaffName] = useState<string>(room.staff_name || operatorName || activeShift?.staff_name || '');

  useEffect(() => {
    if (isCrossLocation) {
      setPaymentMethod(prev => (prev === 'cash' ? 'transfer' : prev));
      setPayCash('');
      if (!room.booking_id) {
        setKeyDepositEnabled(false);
      }
    }
  }, [isCrossLocation, room.booking_id]);

  useEffect(() => {
    if (!isExistingBooking && !staffName && (operatorName || activeShift?.staff_name)) {
      setStaffName(operatorName || activeShift?.staff_name || '');
    }
  }, [operatorName, activeShift?.staff_name, isExistingBooking]);

  const effectiveStaffName = (staffName && staffName.trim())
    ? staffName.trim()
    : (operatorName || activeShift?.staff_name || 'Admin');
  // ผู้ใช้ที่ล็อกอินอยู่จริง (ซับของกะ) — ใช้บันทึกผู้ทำรายการชำระเงิน/แก้ไข/Log แทนชื่อพนักงานเดิมของการจอง
  const actorName = operatorName || activeShift?.staff_name || 'Admin';

  const handleDiscountChange = (newDiscountStr: string) => {
    const disc = newDiscountStr === '' ? '' : Number(newDiscountStr);
    setDiscount(disc);
    const dVal = Number(disc) || 0;
    const base = totalTargetPrice || Number(actualPrice) || 0;
    const newPrice = Math.max(0, base - dVal);
    setActualPrice(newPrice);
    if (dailyBreakdown.length === 1) {
      updateDailyActualPrice(dailyBreakdown[0].date, String(newPrice));
    }
  };

  const handleActualPriceChange = (newPriceStr: string) => {
    const p = newPriceStr === '' ? '' : Number(newPriceStr);
    setActualPrice(p);
    const base = totalTargetPrice || 0;
    if (base > 0 && p !== '') {
      setDiscount(base > Number(p) ? base - Number(p) : '');
    } else {
      setDiscount('');
    }
    if (dailyBreakdown.length === 1) {
      updateDailyActualPrice(dailyBreakdown[0].date, newPriceStr === '' ? '' : String(p));
    }
  };

  const handleNightsChange = (delta: number) => {
    const current = Number(nights) || 0;
    const minNights = (dateOffset === 0 && !isDirtyTodayReserveOnly) ? 0 : 1;
    let nextVal = Math.max(minNights, current + delta);
    if (delta > 0 && nextBookingLimit !== null) {
      nextVal = Math.min(nextVal, Math.max(minNights, nextBookingLimit.maxNights));
    }
    setNights(nextVal);
  };

  const handleHoursChange = (delta: number) => {
    const current = Number(hours) || 3;
    const nextVal = Math.max(3, current + delta);
    setHours(nextVal);
  };
  
  // States for Key Deposit & Daily Extras
  const [keyDepositEnabled, setKeyDepositEnabled] = useState<boolean>(true);
  const [initialKeyDepositStatus, setInitialKeyDepositStatus] = useState<boolean>(true);
  const [existingDepositTx, setExistingDepositTx] = useState<{ id: string; amount: number } | null>(null);
  const [keyDepositAmount, setKeyDepositAmount] = useState<number | ''>(room.key_deposit !== undefined && room.key_deposit !== null ? room.key_deposit : 200);
  
  const [extraSettings, setExtraSettings] = useState<any[]>([]);
  const [posCategoryMap, setPosCategoryMap] = useState<Record<string, 'addon' | 'minibar' | 'fine' | 'other'>>({});
  const refreshExtraSettings = async () => {
    const [extraRes, posRes, catRes] = await Promise.all([
      supabase.from('extra_charge_settings').select('*').eq('is_active', true).order('created_at', { ascending: true }),
      supabase.from('pos_items').select('*').eq('is_active', true),
      supabase.from('system_settings').select('value').eq('key', 'pos_category_map').maybeSingle()
    ]);

    let extrasList = extraRes.data || [];
    const posList = posRes.data || [];
    const rawCatMap = (catRes.data?.value as Record<string, any>) || {};
    const normalizedCatMap: Record<string, 'addon' | 'minibar' | 'fine' | 'other'> = {};
    Object.entries(rawCatMap).forEach(([k, v]) => {
      if (v === 'minibar' || v === 'addon' || v === 'fine' || v === 'other') {
        normalizedCatMap[k] = v;
      } else {
        normalizedCatMap[k] = 'addon';
      }
    });
    setPosCategoryMap(normalizedCatMap);

    // ซิงค์รายการจาก pos_items เดิมเข้าสู่ extra_charge_settings อัตโนมัติหากยังไม่มีชื่อซ้ำ
    const existingNames = new Set(extrasList.map((e: any) => String(e.name || '').trim()));
    const missingPosItems = posList.filter((p: any) => p.name && !existingNames.has(String(p.name).trim()));
    if (missingPosItems.length > 0) {
      const inserts = missingPosItems.map((p: any) => ({
        name: String(p.name).trim(),
        price: Number(p.default_price || 0),
        charge_type: 'one_time',
        ui_type: 'quick_button',
        is_active: true
      }));
      const { data: newlyInserted } = await supabase.from('extra_charge_settings').insert(inserts).select('*');
      if (newlyInserted && newlyInserted.length > 0) {
        extrasList = [...extrasList, ...newlyInserted];
      }
    }
    setExtraSettings(extrasList);
  };
  useEffect(() => {
    refreshExtraSettings();
  }, []);

  const syncExtraPosCategoryMap = async (name: string, oldName?: string, reportCategory: 'addon' | 'minibar' | 'fine' | 'other' = 'addon') => {
    try {
      const { data } = await supabase
        .from('system_settings')
        .select('value')
        .eq('key', 'pos_category_map')
        .maybeSingle();
      const currentMap: Record<string, string> = (data?.value as Record<string, string>) || {};
      if (oldName && oldName !== name && currentMap[oldName]) {
        delete currentMap[oldName];
      }
      currentMap[name] = reportCategory;
      await supabase
        .from('system_settings')
        .upsert({ key: 'pos_category_map', value: currentMap }, { onConflict: 'key' });
      setPosCategoryMap(prev => {
        const next = { ...prev };
        if (oldName && oldName !== name) delete next[oldName];
        next[name] = reportCategory;
        return next;
      });
    } catch (e) {
      console.error('Failed to sync pos_category_map:', e);
    }
  };

  // States for managing extra_charge_settings directly inside "+ รายการอื่นๆ / จัดการ ▾"
  const [showAddonsSection, setShowAddonsSection] = useState(false);
  const [showOtherExtrasMenu, setShowOtherExtrasMenu] = useState(false);
  const [showManageQuickButtonsInMenu, setShowManageQuickButtonsInMenu] = useState(false);
  const [editingExtraSettingId, setEditingExtraSettingId] = useState<string | null>(null);
  const [editExtraSettingName, setEditExtraSettingName] = useState('');
  const [editExtraSettingPrice, setEditExtraSettingPrice] = useState<number | ''>('');
  const [editExtraSettingChargeType, setEditExtraSettingChargeType] = useState<'one_time' | 'per_night'>('one_time');
  const [editExtraSettingUiType, setEditExtraSettingUiType] = useState<'quick_button' | 'dropdown'>('dropdown');
  const [editExtraSettingReportCat, setEditExtraSettingReportCat] = useState<'addon' | 'minibar' | 'fine' | 'other'>('addon');
  const [showAddNewExtraSettingForm, setShowAddNewExtraSettingForm] = useState(false);
  const [newExtraSettingName, setNewExtraSettingName] = useState('');
  const [newExtraSettingPrice, setNewExtraSettingPrice] = useState<number | ''>('');
  const [newExtraSettingChargeType, setNewExtraSettingChargeType] = useState<'one_time' | 'per_night'>('one_time');
  const [newExtraSettingUiType, setNewExtraSettingUiType] = useState<'quick_button' | 'dropdown'>('dropdown');
  const [newExtraSettingReportCat, setNewExtraSettingReportCat] = useState<'addon' | 'minibar' | 'fine' | 'other'>('addon');
  const [extraSettingSaving, setExtraSettingSaving] = useState(false);
  const [showAddonRecentLogs, setShowAddonRecentLogs] = useState(false);
  const [addonRecentLogs, setAddonRecentLogs] = useState<ActivityLogEntry[]>([]);
  const [loadingAddonLogs, setLoadingAddonLogs] = useState(false);

  const loadRecentAddonLogs = async () => {
    setLoadingAddonLogs(true);
    try {
      const logs = await fetchActivityLogs(7);
      setAddonRecentLogs(logs.filter(l => l.category === 'addons').slice(0, 15));
    } finally {
      setLoadingAddonLogs(false);
    }
  };

  const handleCreateExtraSetting = async () => {
    const trimmed = newExtraSettingName.trim();
    const numPrice = Number(newExtraSettingPrice);
    if (!trimmed || !numPrice || numPrice <= 0) return;
    setExtraSettingSaving(true);
    try {
      const { error } = await supabase.from('extra_charge_settings').insert({
        name: trimmed,
        price: numPrice,
        charge_type: newExtraSettingChargeType,
        ui_type: newExtraSettingUiType,
        is_active: true
      });
      if (!error) {
        await syncExtraPosCategoryMap(trimmed, undefined, newExtraSettingReportCat);
        await logActivity({
          category: 'addons',
          action: 'create',
          staffName: actorName,
          shiftName: activeShift?.staff_name || null,
          target: trimmed,
          details: `เพิ่มรายการ "${trimmed}" ราคา ฿${numPrice.toLocaleString()} (${newExtraSettingChargeType === 'per_night' ? 'ระบุวัน/รายคืน' : 'ครั้งเดียว'} • ${newExtraSettingUiType === 'quick_button' ? 'ปุ่มลัดด้านบน' : 'ในตัวเลือก'})`
        });
        await refreshExtraSettings();
        if (showAddonRecentLogs) await loadRecentAddonLogs();
        setNewExtraSettingName('');
        setNewExtraSettingPrice('');
        setShowAddNewExtraSettingForm(false);
      } else {
        alert('ไม่สามารถเพิ่มรายการได้: ' + error.message);
      }
    } finally {
      setExtraSettingSaving(false);
    }
  };

  const handleStartEditExtraSetting = (item: any) => {
    setEditingExtraSettingId(item.id);
    setEditExtraSettingName(item.name);
    setEditExtraSettingPrice(Number(item.price));
    setEditExtraSettingChargeType(item.charge_type === 'per_night' ? 'per_night' : 'one_time');
    setEditExtraSettingUiType(item.ui_type === 'quick_button' ? 'quick_button' : 'dropdown');
    setEditExtraSettingReportCat(posCategoryMap[item.name] || 'addon');
  };

  const handleSaveEditExtraSetting = async (oldItem: any) => {
    const trimmed = editExtraSettingName.trim();
    const numPrice = Number(editExtraSettingPrice);
    if (!trimmed || !numPrice || numPrice <= 0) return;
    setExtraSettingSaving(true);
    try {
      const { error } = await supabase
        .from('extra_charge_settings')
        .update({
          name: trimmed,
          price: numPrice,
          charge_type: editExtraSettingChargeType,
          ui_type: editExtraSettingUiType
        })
        .eq('id', oldItem.id);
      if (!error) {
        await syncExtraPosCategoryMap(trimmed, oldItem.name, editExtraSettingReportCat);
        await logActivity({
          category: 'addons',
          action: 'update',
          staffName: actorName,
          shiftName: activeShift?.staff_name || null,
          target: trimmed,
          details: `แก้ไขรายการ "${oldItem.name}" (฿${Number(oldItem.price).toLocaleString()}) -> "${trimmed}" (฿${numPrice.toLocaleString()}) [${editExtraSettingChargeType === 'per_night' ? 'ระบุวัน/รายคืน' : 'ครั้งเดียว'} • ${editExtraSettingUiType === 'quick_button' ? 'ปุ่มลัดด้านบน' : 'ในตัวเลือก'}]`
        });
        await refreshExtraSettings();
        if (showAddonRecentLogs) await loadRecentAddonLogs();
        setEditingExtraSettingId(null);
      } else {
        alert('ไม่สามารถแก้ไขรายการได้: ' + error.message);
      }
    } finally {
      setExtraSettingSaving(false);
    }
  };

  const handleToggleExtraSettingUiType = async (item: any) => {
    const nextUi = item.ui_type === 'quick_button' ? 'dropdown' : 'quick_button';
    setExtraSettingSaving(true);
    try {
      const { error } = await supabase
        .from('extra_charge_settings')
        .update({ ui_type: nextUi })
        .eq('id', item.id);
      if (!error) {
        await logActivity({
          category: 'addons',
          action: 'toggle',
          staffName: actorName,
          shiftName: activeShift?.staff_name || null,
          target: item.name,
          details: `ย้ายปุ่ม "${item.name}" จาก ${item.ui_type === 'quick_button' ? 'ปุ่มลัดด้านบน' : 'ในตัวเลือก (+ รายการอื่นๆ)'} -> ${nextUi === 'quick_button' ? 'ปุ่มลัดด้านบน' : 'ในตัวเลือก (+ รายการอื่นๆ)'}`
        });
        await refreshExtraSettings();
        if (showAddonRecentLogs) await loadRecentAddonLogs();
      }
    } finally {
      setExtraSettingSaving(false);
    }
  };

  const handleToggleExtraSettingDefaultChargeType = async (item: any) => {
    const nextCharge = item.charge_type === 'per_night' ? 'one_time' : 'per_night';
    setExtraSettingSaving(true);
    try {
      const { error } = await supabase
        .from('extra_charge_settings')
        .update({ charge_type: nextCharge })
        .eq('id', item.id);
      if (!error) {
        await logActivity({
          category: 'addons',
          action: 'toggle',
          staffName: actorName,
          shiftName: activeShift?.staff_name || null,
          target: item.name,
          details: `เปลี่ยนค่าเริ่มต้น "${item.name}" เป็นแบบ ${nextCharge === 'per_night' ? 'ระบุวัน (รายคืน)' : 'ครั้งเดียว'}`
        });
        await refreshExtraSettings();
        if (showAddonRecentLogs) await loadRecentAddonLogs();
      }
    } finally {
      setExtraSettingSaving(false);
    }
  };

  const handleDeleteExtraSetting = async (item: any) => {
    if (!window.confirm(`ยืนยันการลบรายการบริการเสริม "${item.name}" (฿${Number(item.price).toLocaleString()}) ออกจากตัวเลือก?`)) return;
    setExtraSettingSaving(true);
    try {
      const { error } = await supabase
        .from('extra_charge_settings')
        .update({ is_active: false })
        .eq('id', item.id);
      if (!error) {
        await logActivity({
          category: 'addons',
          action: 'delete',
          staffName: actorName,
          shiftName: activeShift?.staff_name || null,
          target: item.name,
          details: `ลบรายการบริการเสริม "${item.name}" (ราคาเดิม ฿${Number(item.price).toLocaleString()})`
        });
        await refreshExtraSettings();
        if (showAddonRecentLogs) await loadRecentAddonLogs();
      }
    } finally {
      setExtraSettingSaving(false);
    }
  };

  const [dailyExtras, setDailyExtras] = useState<any[]>([]);
  const [isExtraModalOpen, setIsExtraModalOpen] = useState(false);
  const [extraForm, setExtraForm] = useState({ category: 'เตียงเสริม/อุปกรณ์', description: '', amount: 0, applyToAll: false, targetDate: '' });
  const [paymentTime, setPaymentTime] = useState<string>('');
  
  const extraLineTotal = (ext: any) => {
    if (ext.isPerNight && Array.isArray(ext.dailySchedule) && ext.dailySchedule.length > 0) {
      return ext.dailySchedule.reduce((sum: number, day: any) => {
        if (!day.enabled || day.isVoided) return sum;
        return sum + Number(ext.price || 0) * (Number(day.qty) || 1);
      }, 0);
    }
    if (ext.isSaved && ext.savedAmount !== undefined && !ext.isModified) return Number(ext.savedAmount);
    const q = Number(ext.qty) || 1;
    return ext.isPerNight ? (Number(ext.price) * q * Math.max(1, Number(nights) || 1)) : (Number(ext.price) * q);
  };

  // Sync per-night extra schedules whenever dailyBreakdown changes
  useEffect(() => {
    if (activeTab !== 'overnight' || dailyBreakdown.length === 0) return;
    const currentDates = dailyBreakdown.map(d => d.date);
    setDailyExtras(prev => prev.map(ext => {
      if (!ext.isPerNight) return ext;
      const existingSchedule: any[] = Array.isArray(ext.dailySchedule) ? ext.dailySchedule : [];
      const nextSchedule = currentDates.map(dateStr => {
        const found = existingSchedule.find(s => s.date === dateStr);
        if (found) return found;
        return {
          date: dateStr,
          enabled: true,
          qty: Number(ext.qty) || 1,
          isSaved: false,
          isVoided: false
        };
      });
      return {
        ...ext,
        dailySchedule: nextSchedule
      };
    }));
  }, [dailyBreakdown, activeTab]);

  // สลับรูปแบบการคิดเงินของรายการเสริมที่เพิ่มลงบิลแล้ว: ครั้งเดียว <-> ระบุวัน (รายคืน)
  const handleToggleExtraChargeMode = (extraId: string, toPerNight: boolean) => {
    const currentDates = dailyBreakdown.length > 0
      ? dailyBreakdown.map(d => d.date)
      : [displayDateStr];
    setDailyExtras(prev => prev.map(ext => {
      if (ext.id !== extraId) return ext;
      if (toPerNight) {
        const baseQty = Math.max(1, Number(ext.qty) || 1);
        const existingSchedule: any[] = Array.isArray(ext.dailySchedule) ? ext.dailySchedule : [];
        const nextSchedule = currentDates.map(dateStr => {
          const found = existingSchedule.find(s => s.date === dateStr);
          if (found) return found;
          return {
            date: dateStr,
            enabled: true,
            qty: baseQty,
            isSaved: false,
            isVoided: false
          };
        });
        return {
          ...ext,
          isPerNight: true,
          dailySchedule: nextSchedule,
          isModified: ext.isSaved ? true : undefined
        };
      } else {
        return {
          ...ext,
          isPerNight: false,
          isModified: ext.isSaved ? true : undefined
        };
      }
    }));
  };

  const handleChangeExtraQty = (id: string, delta: number) => {
    setDailyExtras(prev => prev.map(e => {
      if (e.id === id) {
        const newQty = Math.max(1, (e.qty || 1) + delta);
        const updatedSchedule = Array.isArray(e.dailySchedule)
          ? e.dailySchedule.map((d: any) => d.isVoided ? d : { ...d, qty: newQty })
          : undefined;
        return { ...e, qty: newQty, dailySchedule: updatedSchedule, isModified: e.isSaved ? true : undefined };
      }
      return e;
    }));
  };

  const handleToggleExtraDay = (extraId: string, dateStr: string) => {
    setDailyExtras(prev => prev.map(ext => {
      if (ext.id !== extraId || !Array.isArray(ext.dailySchedule)) return ext;
      return {
        ...ext,
        isModified: ext.isSaved ? true : undefined,
        dailySchedule: ext.dailySchedule.map((d: any) =>
          d.date === dateStr ? { ...d, enabled: !d.enabled } : d
        )
      };
    }));
  };

  const handleChangeExtraDayQty = (extraId: string, dateStr: string, delta: number) => {
    setDailyExtras(prev => prev.map(ext => {
      if (ext.id !== extraId || !Array.isArray(ext.dailySchedule)) return ext;
      return {
        ...ext,
        isModified: ext.isSaved ? true : undefined,
        dailySchedule: ext.dailySchedule.map((d: any) =>
          d.date === dateStr ? { ...d, qty: Math.max(1, (Number(d.qty) || 1) + delta) } : d
        )
      };
    }));
  };

  const handleVerifyExtrasPin = async () => {
    if (!extrasPin) return;
    setLoading(true);
    setExtrasPinError('');
    const { data: staffData, error } = await supabase.from('staff').select('role, name').eq('pin', extrasPin).single();
    setLoading(false);
    if (error || !staffData || (staffData.role !== 'admin' && staffData.role !== 'manager')) {
      setExtrasPinError('รหัส PIN ไม่ถูกต้อง หรือไม่มีสิทธิ์ (ต้องเป็น Admin/Manager)');
      return;
    }
    setShowExtrasPinPrompt(false);
    setExtrasPin('');
    setExtrasManagerUnlocked(true);
    setExtrasManagerName(staffData.name || staffData.role);
  };

  const [showCustomExtraForm, setShowCustomExtraForm] = useState(false);
  const [customExtraName, setCustomExtraName] = useState('');
  const [customExtraPrice, setCustomExtraPrice] = useState<number | ''>('');
  const [customExtraChargeType, setCustomExtraChargeType] = useState<'one_time' | 'per_night'>('one_time');

  const handleAddExtra = (setting: any) => {
    if (!ensureShiftWritable()) return; // ล็อกกะข้ามวัน (เลย 06:30 น. ต้องปิดกะก่อน)
    const qty = 1;
    const isPerNight = setting.charge_type === 'per_night';
    const currentDates = dailyBreakdown.length > 0
      ? dailyBreakdown.map(d => d.date)
      : [displayDateStr];

    if (isPerNight) {
      const existingIdx = dailyExtras.findIndex(e => e.name === setting.name && e.isPerNight);
      if (existingIdx !== -1) {
        setDailyExtras(prev => prev.map((e, idx) => {
          if (idx !== existingIdx) return e;
          const sched = (Array.isArray(e.dailySchedule) && e.dailySchedule.length > 0
            ? e.dailySchedule
            : currentDates.map(d => ({ date: d, enabled: true, qty: 1 })))
            .map((day: any) => day.isVoided ? day : { ...day, enabled: true, qty: (Number(day.qty) || 1) + 1 });
          return { ...e, qty: (Number(e.qty) || 1) + 1, dailySchedule: sched, isModified: e.isSaved ? true : undefined };
        }));
        return;
      }
    } else {
      const existingOneTimeIdx = dailyExtras.findIndex(e => e.name === setting.name && !e.isPerNight);
      if (existingOneTimeIdx !== -1) {
        setDailyExtras(prev => prev.map((e, idx) =>
          idx === existingOneTimeIdx
            ? { ...e, qty: (Number(e.qty) || 1) + 1, isModified: e.isSaved ? true : undefined }
            : e
        ));
        return;
      }
    }

    const dailySchedule = isPerNight
      ? currentDates.map(d => ({ date: d, enabled: true, qty: 1, isSaved: false, isVoided: false }))
      : undefined;

    setDailyExtras([...dailyExtras, {
      id: Date.now().toString(),
      name: setting.name,
      price: Number(setting.price),
      qty,
      isPerNight,
      dailySchedule,
      amount: isPerNight ? Number(setting.price) * currentDates.length : Number(setting.price)
    }]);
  };

  const handleAddCustomExtraInline = () => {
    if (!ensureShiftWritable()) return; // ล็อกกะข้ามวัน (เลย 06:30 น. ต้องปิดกะก่อน)
    const trimmed = customExtraName.trim();
    const numPrice = Number(customExtraPrice);
    if (!trimmed || !numPrice || numPrice <= 0) return;
    handleAddExtra({
      name: trimmed,
      price: numPrice,
      charge_type: customExtraChargeType
    });
    setCustomExtraName('');
    setCustomExtraPrice('');
    setShowCustomExtraForm(false);
  };
  
  const handleRemoveExtra = (id: string) => {
    setDailyExtras(dailyExtras.filter(e => e.id !== id));
  };

  const getTotalExtrasAmount = () => dailyExtras.reduce((sum, ext) => sum + extraLineTotal(ext), 0);

  const calcSubRoomPrice = (
    unitPriceNight: number,
    unitPriceTemp: number,
    tab: 'overnight' | 'short_stay',
    nightsVal: number | '',
    hoursVal: number | ''
  ): number => {
    if (tab === 'overnight') {
      const numNightsCount = Math.max(1, Number(nightsVal) || 1);
      return Math.round(unitPriceNight * numNightsCount);
    }
    const base3Hr = Number(unitPriceTemp) || 0;
    if (base3Hr <= 0) return 0;
    const numHours = Math.max(3, Number(hoursVal) || 3);
    const extraHourRate = roundUpToEasyChange(base3Hr / 3);
    return base3Hr + (numHours - 3) * extraHourRate;
  };

  // คำนวณราคาห้องร่วมกลุ่ม (Group Sub-Rooms) อัตโนมัติทุกครั้งที่เปลี่ยนจำนวนคืน / ชั่วโมง / ประเภทการเข้าพัก
  useEffect(() => {
    if (isExistingBooking) return;
    setGroupSubRooms(prev => {
      if (prev.length === 0) return prev;
      let changed = false;
      const next = prev.map(sr => {
        const nextPrice = calcSubRoomPrice(sr.unitPriceNight, sr.unitPriceTemp, activeTab, nights, hours);
        if (sr.price !== nextPrice) {
          changed = true;
          return { ...sr, price: nextPrice };
        }
        return sr;
      });
      return changed ? next : prev;
    });
  }, [nights, hours, activeTab, isExistingBooking]);

  const groupSubRoomsRoomTotal = !isExistingBooking
    ? groupSubRooms.reduce((sum, sr) => sum + Number(sr.price || 0), 0)
    : 0;
  const groupSubRoomsDepositTotal = !isExistingBooking
    ? groupSubRooms.reduce((sum, sr) => sum + (sr.keyDepositEnabled ? Number(sr.keyDeposit || 0) : 0), 0)
    : 0;
  const groupSubRoomsTotal = groupSubRoomsRoomTotal + groupSubRoomsDepositTotal;
  const activeGroupInfo: GroupBookingInfo | null = bookingMeta?.groupInfo || room.group_info || null;
  const activeOccupiedGroupRooms = activeGroupInfo
    ? activeGroupInfo.rooms.filter(gr => {
        if (gr.roomId === room.id) return room.status === 'occupied';
        const rObj = allRooms.find(ar => ar.id === gr.roomId);
        return rObj ? rObj.status === 'occupied' : true;
      })
    : [];
  const subRoomIdsKey = groupSubRooms.map(sr => sr.roomId).join(',');
  const groupRoomIdsKey = activeOccupiedGroupRooms.map(gr => gr.roomId).join(',');

  // ตรวจสอบคิวจองถัดไปเพื่อล็อกปุ่ม "+" จำนวนคืนไม่ให้ชนคิวจองล่วงหน้า (รวมห้องร่วมกลุ่มด้วย)
  useEffect(() => {
    let cancelled = false;
    const loadNextLimit = async () => {
      if (activeTab !== 'overnight' || dateOffset < 0) {
        if (!cancelled) setNextBookingLimit(null);
        return;
      }
      const roomEntries: { id: string; roomNo: string }[] = [
        { id: room.id, roomNo: room.room_no },
        ...(!isExistingBooking ? groupSubRooms.map(sr => ({ id: sr.roomId, roomNo: sr.roomNo })) : []),
      ];
      const roomNoMap = new Map(roomEntries.map(r => [r.id, r.roomNo]));
      const baseDate = (isExistingBooking && room.check_in_time)
        ? new Date(room.check_in_time)
        : new Date(`${displayDateStr}T12:00:00`);
      if (isExistingBooking && room.check_in_time && (baseDate.getHours() < 6 || (baseDate.getHours() === 6 && baseDate.getMinutes() < 45))) {
        baseDate.setDate(baseDate.getDate() - 1);
      }
      const baseDayStart = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate(), 0, 0, 0, 0);

      const { data: futureRows, error } = await supabase
        .from('bookings')
        .select('id, room_id, guest_name, check_in_time, check_out_time, status')
        .in('room_id', roomEntries.map(r => r.id))
        .in('status', ['reserved', 'checked_in'])
        .gte('check_in_time', baseDayStart.toISOString())
        .order('check_in_time', { ascending: true });

      if (cancelled || error) return;
      const excludeId = room.booking_id || null;
      const existingCheckInMs = (isExistingBooking && room.check_in_time) ? new Date(room.check_in_time).getTime() : baseDayStart.getTime();
      let best: { maxNights: number; roomNo: string; guestName: string | null; checkInTime: string } | null = null;

      for (const b of futureRows || []) {
        if (excludeId && b.id === excludeId) continue;
        const bIn = new Date(b.check_in_time);
        if (bIn.getTime() <= existingCheckInMs) continue;
        const bInDayStart = new Date(bIn.getFullYear(), bIn.getMonth(), bIn.getDate(), 0, 0, 0, 0);
        let diffDays = Math.round((bInDayStart.getTime() - baseDayStart.getTime()) / (1000 * 60 * 60 * 24));
        const candidateCheckout = new Date(baseDayStart);
        candidateCheckout.setDate(candidateCheckout.getDate() + diffDays);
        candidateCheckout.setHours(12, 0, 0, 0);
        if (candidateCheckout.getTime() > bIn.getTime()) {
          diffDays -= 1;
        }
        const allowed = Math.max(0, diffDays);
        if (!best || allowed < best.maxNights) {
          best = {
            maxNights: allowed,
            roomNo: roomNoMap.get(b.room_id) || room.room_no,
            guestName: b.guest_name || null,
            checkInTime: b.check_in_time,
          };
        }
      }
      if (!cancelled) setNextBookingLimit(best);
    };
    loadNextLimit();
    return () => { cancelled = true; };
  }, [room.id, room.room_no, room.booking_id, room.check_in_time, isExistingBooking, displayDateStr, dateOffset, activeTab, subRoomIdsKey]);

  // ตรวจสอบคิวจองถัดไปสำหรับการกด "ต่อเวลาพัก (+คืน)" (ทั้งห้องเดี่ยวและทั้งกลุ่ม)
  useEffect(() => {
    let cancelled = false;
    const loadExtendLimit = async () => {
      if (room.status !== 'occupied' || room.stay_type === 'short_stay' || !room.check_out_time || !room.booking_id) {
        if (!cancelled) setMaxExtendLimit(null);
        return;
      }
      const useGroup = extendWholeGroup && activeOccupiedGroupRooms.length > 1;
      const targets = useGroup
        ? activeOccupiedGroupRooms.map(gr => ({ roomId: gr.roomId, roomNo: gr.roomNo, bookingId: gr.bookingId }))
        : [{ roomId: room.id, roomNo: room.room_no, bookingId: room.booking_id }];
      const excludeBookingIds = new Set(targets.map(t => t.bookingId));
      const roomNoMap = new Map(targets.map(t => [t.roomId, t.roomNo]));
      const coDate = new Date(room.check_out_time);
      const coDayStart = new Date(coDate.getFullYear(), coDate.getMonth(), coDate.getDate(), 0, 0, 0, 0);

      const { data: futureRows, error } = await supabase
        .from('bookings')
        .select('id, room_id, guest_name, check_in_time, status')
        .in('room_id', targets.map(t => t.roomId))
        .in('status', ['reserved', 'checked_in'])
        .gte('check_in_time', coDate.toISOString())
        .order('check_in_time', { ascending: true });

      if (cancelled || error) return;
      let best: { maxNights: number; roomNo: string; guestName: string | null; checkInTime: string } | null = null;
      for (const b of futureRows || []) {
        if (excludeBookingIds.has(b.id)) continue;
        const bIn = new Date(b.check_in_time);
        const bInDayStart = new Date(bIn.getFullYear(), bIn.getMonth(), bIn.getDate(), 0, 0, 0, 0);
        let diffDays = Math.round((bInDayStart.getTime() - coDayStart.getTime()) / (1000 * 60 * 60 * 24));
        const candidateCheckout = new Date(coDayStart);
        candidateCheckout.setDate(candidateCheckout.getDate() + diffDays);
        candidateCheckout.setHours(12, 0, 0, 0);
        if (candidateCheckout.getTime() > bIn.getTime()) {
          diffDays -= 1;
        }
        const allowed = Math.max(0, diffDays);
        if (!best || allowed < best.maxNights) {
          best = {
            maxNights: allowed,
            roomNo: roomNoMap.get(b.room_id) || room.room_no,
            guestName: b.guest_name || null,
            checkInTime: b.check_in_time,
          };
        }
      }
      if (!cancelled) setMaxExtendLimit(best);
    };
    loadExtendLimit();
    return () => { cancelled = true; };
  }, [room.id, room.room_no, room.status, room.stay_type, room.check_out_time, room.booking_id, extendWholeGroup, groupRoomIdsKey]);

  const totalToPay = Number(actualPrice || 0) + (keyDepositEnabled ? Number(keyDepositAmount || 0) : 0) + getTotalExtrasAmount() + groupSubRoomsTotal;
  const totalPaid = Math.max(0, pastPayments.reduce((sum, p) => {
    if (String(p.category || '').includes('Voided')) return sum;
    if (String(p.category || '').includes('คืนเงินทอน')) return sum - Math.abs(Number(p.amount));
    return sum + Math.abs(Number(p.amount));
  }, 0));
  const remainingBalance = totalToPay - totalPaid;

  const focusPaymentInput = () => {
    paymentSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => {
      if (isSplitPayment) {
        payCashInputRef.current?.focus();
        payCashInputRef.current?.select();
      } else if (paymentMethod === 'cash') {
        receivedCashInputRef.current?.focus();
        receivedCashInputRef.current?.select();
      } else {
        paymentSectionRef.current?.focus();
      }
    }, 150);
  };

  // ตรวจสอบยอดชำระสำหรับการเช็คอินใหม่ (Fresh Check-in)
  let currentEnteredPayment = 0;
  if (isSplitPayment) {
    currentEnteredPayment = (Number(payCash) || 0) + (Number(payTransfer) || 0) + (Number(payCredit) || 0);
  } else {
    if (paymentMethod === 'cash') {
      currentEnteredPayment = receivedCash !== '' ? Number(receivedCash) : totalToPay;
    } else if (paymentMethod === 'transfer' || paymentMethod === 'credit') {
      currentEnteredPayment = totalToPay;
    } else if (paymentMethod === 'none') {
      currentEnteredPayment = 0;
    }
  }

  // หากเป็นการเช็คอินเข้าพักจริงวันนี้ (ไม่ใช่แค่จองล่วงหน้า หรือจองห้องรอทำความสะอาดวันนี้) ต้องชำระเงินเต็มจำนวน
  const isActualCheckin = dateOffset === 0 && !isDirtyTodayReserveOnly;
  const isFreshUnderpaid = isActualCheckin && !isExistingBooking && (currentEnteredPayment < totalToPay);
  const freshShortage = Math.max(0, totalToPay - currentEnteredPayment);

  // ตรวจสอบยอดชำระสำหรับห้องที่จองไว้แล้วต้องการเช็คอินเข้าพัก (room.status === 'reserved')
  let currentReservedPaymentEntered = 0;
  if (isSplitPayment) {
    currentReservedPaymentEntered = (Number(payCash) || 0) + (Number(payTransfer) || 0) + (Number(payCredit) || 0);
  } else {
    if (paymentMethod === 'cash') {
      currentReservedPaymentEntered = receivedCash !== '' ? Number(receivedCash) : remainingBalance;
    } else if (paymentMethod === 'transfer' || paymentMethod === 'credit') {
      currentReservedPaymentEntered = remainingBalance;
    } else if (paymentMethod === 'none') {
      currentReservedPaymentEntered = 0;
    }
  }
  const isReservedUnderpaid = (room.status === 'reserved') && (remainingBalance > 0) && (currentReservedPaymentEntered < remainingBalance);
  const reservedShortage = Math.max(0, remainingBalance - currentReservedPaymentEntered);

  // ตรวจสอบว่ารายการอยู่ในวันธุรกิจที่ปิดวัน (Close Day) ไปแล้วหรือไม่ (ตัดรอบ 06:45 น.)
  const getTxBizDateStr = (iso: string) => {
    const d = new Date(iso);
    if (d.getHours() < 6 || (d.getHours() === 6 && d.getMinutes() < 45)) {
      d.setDate(d.getDate() - 1);
    }
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  const isTxClosedDay = (iso: string) => {
    if (!closeDayBusinessDate) return false;
    return getTxBizDateStr(iso) < closeDayBusinessDate;
  };

  const isDateStrClosedDay = (dateStr: string) => {
    if (!closeDayBusinessDate) return false;
    return dateStr < closeDayBusinessDate;
  };

  const formatPastPaymentLabel = (p: { category?: string | null; notes?: string | null }) => {
    const cat = String(p.category || '').replace(' (Voided)', '').trim();
    const bankMatch = String(p.notes || '').match(/\[BANK:([^\]]+)\]/);
    const bankName = bankMatch ? bankMatch[1].trim() : '';
    if (cat.includes('คืนเงินทอน')) return `↩️ ${cat}`;
    if (cat === 'transfer' || cat.includes('โอนเงิน')) return `📱 โอนเงิน${bankName ? ` (${bankName})` : ''}`;
    if (cat === 'credit_card' || cat.includes('บัตรเครดิต')) return '💳 บัตรเครดิต';
    return '💵 เงินสด';
  };

  const startEditPastPayment = (p: LedgerTransaction) => {
    if (isTxClosedDay(p.created_at)) {
      alert('🔒 รายการนี้อยู่ในรอบวันที่ปิดวัน (Close Day) ไปแล้ว ไม่สามารถแก้ไขย้อนหลังได้');
      return;
    }
    const cat = String(p.category || '').replace(' (Voided)', '').trim();
    const notesStr = String(p.notes || '');
    let method: 'cash' | 'transfer' | 'credit_card' = 'cash';
    let bank = bankAccounts[0] || 'SCB';
    if (cat === 'transfer' || cat.includes('โอนเงิน')) {
      method = 'transfer';
      const mBank = notesStr.match(/\[BANK:([^\]]+)\]/);
      if (mBank && mBank[1]) bank = mBank[1].trim();
    } else if (cat === 'credit_card' || cat.includes('บัตรเครดิต')) {
      method = 'credit_card';
    }
    const txTimeMatch = notesStr.match(/\[TXTIME:([^\]]+)\]/);
    setEditingPayTxId(p.id);
    setEditPayMethod(method);
    setEditPayBank(bank);
    setEditPaySlipTime(txTimeMatch ? txTimeMatch[1] : '');
    setEditPayAmount(Math.abs(Number(p.amount || 0)));
  };

  const handleSaveEditedPastPayment = async (p: LedgerTransaction, voidIt = false) => {
    if (!ensureShiftWritable()) return;
    if (!room.booking_id) return;
    if (isTxClosedDay(p.created_at)) {
      alert('🔒 รายการนี้อยู่ในรอบวันที่ปิดวัน (Close Day) ไปแล้ว ไม่สามารถแก้ไขย้อนหลังได้');
      return;
    }
    const newAbsAmt = voidIt ? 0 : Number(editPayAmount);
    if (!voidIt && (isNaN(newAbsAmt) || newAbsAmt <= 0)) {
      alert('กรุณาระบุจำนวนเงินที่ถูกต้อง');
      return;
    }

    const oldCat = String(p.category || '');
    const oldBaseCat = oldCat.replace(' (Voided)', '').trim();
    const oldAbsAmt = Math.abs(Number(p.amount || 0));
    const oldLabel = formatPastPaymentLabel(p);
    const editor = extrasManagerName || actorName;
    const nowIso = getNow().toISOString();

    const newCat = voidIt ? `${oldBaseCat} (Voided)` : editPayMethod;
    const newLabel = voidIt
      ? 'ยกเลิก (Voided)'
      : editPayMethod === 'cash'
      ? '💵 เงินสด'
      : editPayMethod === 'transfer'
      ? `📱 โอนเงิน (${editPayBank})`
      : '💳 บัตรเครดิต';

    const oldBankMatch = String(p.notes || '').match(/\[BANK:([^\]]+)\]/);
    const oldBank = oldBankMatch ? oldBankMatch[1].trim() : '';
    const oldTxTime = (String(p.notes || '').match(/\[TXTIME:([^\]]+)\]/) || [])[1] || '';

    if (
      !voidIt &&
      newCat === oldBaseCat &&
      newAbsAmt === oldAbsAmt &&
      (editPayMethod !== 'transfer' || (oldBank === editPayBank && oldTxTime === editPaySlipTime))
    ) {
      setEditingPayTxId(null);
      return;
    }

    setLoading(true);
    try {
      const shiftLocMatch = String(p.notes || '').match(/\[SHIFT_LOC:[^\]]+\]/);
      const roomLocMatch = String(p.notes || '').match(/\[ROOM_LOC:[^\]]+\]/);
      const tags = [
        !voidIt && editPayMethod === 'transfer' ? `[BANK:${editPayBank || 'SCB'}]` : '',
        !voidIt && editPayMethod === 'transfer' && editPaySlipTime ? `โอนเวลา: ${editPaySlipTime.replace('T', ' ')} [TXTIME:${editPaySlipTime}]` : '',
        shiftLocMatch ? shiftLocMatch[0] : (shiftLocation ? `[SHIFT_LOC:${shiftLocation}]` : ''),
        roomLocMatch ? roomLocMatch[0] : (roomLocation ? `[ROOM_LOC:${roomLocation}]` : '')
      ].filter(Boolean).join(' ');

      const newNotes = voidIt
        ? `ยกเลิกการชำระเงินโดย ${editor} (เดิม ${oldLabel} ฿${oldAbsAmt.toLocaleString()})${tags ? ' ' + tags : ''}`
        : `แก้ไขจาก ${oldLabel} ฿${oldAbsAmt.toLocaleString()} โดย ${editor}${tags ? ' ' + tags : ''}`;

      const { error: upErr } = await supabase
        .from('ledger_transactions')
        .update({
          category: newCat,
          amount: voidIt ? -oldAbsAmt : -newAbsAmt,
          notes: newNotes
        })
        .eq('id', p.id);

      if (upErr) {
        alert('แก้ไขประวัติชำระเงินไม่สำเร็จ: ' + upErr.message);
        return;
      }

      // ปรับปรุงยอดเงินสดในลิ้นชัก (shifts.expected_cash)
      const oldWasCash = !oldCat.includes('(Voided)') && (oldBaseCat === 'cash' || oldBaseCat.includes('เงินสด'));
      const oldCashContribution = oldWasCash ? oldAbsAmt : 0;
      const newCashContribution = !voidIt && editPayMethod === 'cash' ? newAbsAmt : 0;
      const cashDelta = newCashContribution - oldCashContribution;
      const targetShiftId = p.shift_id || (activeShift?.id !== 'dummy-shift-id' ? activeShift?.id : null);
      if (cashDelta !== 0 && targetShiftId) {
        const { data: shRow } = await supabase.from('shifts').select('expected_cash, status').eq('id', targetShiftId).maybeSingle();
        if (shRow && shRow.status === 'open') {
          await supabase
            .from('shifts')
            .update({ expected_cash: Number(shRow.expected_cash || 0) + cashDelta })
            .eq('id', targetShiftId);
        }
      }

      // บันทึกขีดฆ่าข้อมูลเดิมใน booking_meta
      const nextHistory: Record<string, FieldEditEntry[]> = { ...(bookingMeta.history || {}) };
      const histKey = `tx_${p.id}`;
      nextHistory[histKey] = [
        ...(nextHistory[histKey] || []),
        {
          oldValue: `${oldLabel} ฿${oldAbsAmt.toLocaleString()}`,
          newValue: voidIt ? `ยกเลิก (Voided) ฿0` : `${newLabel} ฿${newAbsAmt.toLocaleString()}`,
          by: editor,
          at: nowIso
        }
      ];
      const updatedMeta: BookingMeta = { ...bookingMeta, history: nextHistory };
      await supabase.from('system_settings').upsert({ key: `booking_meta_${room.booking_id}`, value: updatedMeta }, { onConflict: 'key' });
      setBookingMeta(updatedMeta);

      // อัปเดต pastPayments ในหน้าจอทันที
      setPastPayments(prev =>
        prev.map(item =>
          item.id === p.id
            ? { ...item, category: newCat, amount: voidIt ? -oldAbsAmt : -newAbsAmt, notes: newNotes }
            : item
        )
      );

      await logActivity({
        category: 'billing',
        action: voidIt ? 'cancel' : 'update',
        staffName: editor,
        shiftName: activeShift?.staff_name || null,
        roomNo: room.room_no,
        target: `ห้อง ${room.room_no} • แก้ไขประวัติชำระเงิน`,
        details: voidIt
          ? `ยกเลิกรายการชำระเงินห้อง ${room.room_no}: เดิม ${oldLabel} ฿${oldAbsAmt.toLocaleString()} (โดย ${editor})`
          : `แก้ไขประวัติชำระเงินห้อง ${room.room_no}: จาก "${oldLabel} ฿${oldAbsAmt.toLocaleString()}" เป็น "${newLabel} ฿${newAbsAmt.toLocaleString()}" (โดย ${editor})`
      });

      setEditingPayTxId(null);
      await refreshShift();
    } finally {
      setLoading(false);
    }
  };

  const renderFieldHistory = (fieldKey: string) => {
    const entries = bookingMeta?.history?.[fieldKey];
    if (!entries || entries.length === 0) return null;
    return (
      <div className="mt-1 space-y-0.5 pl-1">
        {entries.map((entry, idx) => (
          <div key={idx} className="text-[11px] text-slate-400/90 flex items-center gap-1.5">
            <span className="italic text-slate-400" style={{ fontStyle: "italic", textDecoration: "none" }}>{entry.oldValue || '-'}</span>
            <span className="text-[10px] text-slate-400/75 not-italic font-normal">(แก้โดย {entry.by})</span>
          </div>
        ))}
      </div>
    );
  };
  
  // สถานะสำหรับการย้ายห้อง
  const [isChangingRoom, setIsChangingRoom] = useState(false);
  const [showVoidPinPrompt, setShowVoidPinPrompt] = useState(false);
  const [voidPin, setVoidPin] = useState('');
  const [showVoidPanel, setShowVoidPanel] = useState(false);
  const [voidRefundAmount, setVoidRefundAmount] = useState<number | ''>('');
  const [voidReason, setVoidReason] = useState('');
  const [voidRoomStatus, setVoidRoomStatus] = useState<'available' | 'dirty'>('available');
  const [voidError, setVoidError] = useState('');

  const [availableRooms, setAvailableRooms] = useState<{id: string, room_no: string, price_night: number, price_temp: number, location?: string, sort_order?: number}[]>([]);
  const [targetRoomId, setTargetRoomId] = useState<string>('');
  const [oldRoomStatus, setOldRoomStatus] = useState<'dirty' | 'available'>('dirty');
  const [priceDecision, setPriceDecision] = useState<'keep' | 'update'>('keep');

  // สำหรับเลื่อนวัน/ย้ายห้อง (Reschedule)
  const [isReschedulingBooking, setIsReschedulingBooking] = useState(false);
  const [rescheduleCheckIn, setRescheduleCheckIn] = useState<string>('');
  const [rescheduleCheckOut, setRescheduleCheckOut] = useState<string>('');
  const [availableRoomsForReschedule, setAvailableRoomsForReschedule] = useState<{id: string, room_no: string, price_night: number, price_temp: number, location?: string}[]>([]);
  const [rescheduleTargetRoomId, setRescheduleTargetRoomId] = useState<string>('');

  const [dynamicPricingDetails] = useState<{
    base: number;
    weekendSurcharge: number;
    holidaySurcharge: number;
    lowOccupancySurcharge: number;
    total: number;
    isSurgeDisabled: boolean;
    surgeDisableTimeString?: string;
  } | null>(null);

  const [currentLateFee, setCurrentLateFee] = useState<number>(0);
  const [lateCheckoutApplied, setLateCheckoutApplied] = useState(false);
  const [lateCheckoutEval, setLateCheckoutEval] = useState<LateCheckoutEvaluation | null>(null);
  const [sameDayConflictBooking, setSameDayConflictBooking] = useState<{
    id: string;
    guest_name: string | null;
    guest_phone: string | null;
    check_in_time: string;
    check_out_time: string;
  } | null>(null);
  const lateFeeLockRef = useRef(false);

  useEffect(() => {
    async function checkAndApplyLateFee() {
      if (room.status !== 'occupied' || !room.check_out_time || !room.booking_id || !lateRatesReady) return;
      if (lateFeeLockRef.current) return;

      const coTime = new Date(room.check_out_time).getTime();
      const coDate = new Date(coTime);
      const coDateStr = `${coDate.getFullYear()}-${String(coDate.getMonth() + 1).padStart(2, '0')}-${String(coDate.getDate()).padStart(2, '0')}`;
      const nextCheckout = new Date(coTime);
      nextCheckout.setDate(nextCheckout.getDate() + 1);

      const isShortStayRoom = room.stay_type === 'short_stay';

      // ตรวจว่ามีคิวจองห้องเดียวกันในวันเช็คเอาท์วันนี้หรือไม่ (เฉพาะค้างคืน)
      let conflictBooking: {
        id: string;
        guest_name: string | null;
        guest_phone: string | null;
        check_in_time: string;
        check_out_time: string;
      } | null = null;

      if (!isShortStayRoom) {
        const { data: conflictRows } = await supabase
          .from('bookings')
          .select('id, guest_name, guest_phone, check_in_time, check_out_time')
          .eq('room_id', room.id)
          .eq('status', 'reserved')
          .neq('id', room.booking_id)
          .lt('check_in_time', nextCheckout.toISOString())
          .gt('check_out_time', coDate.toISOString());

        if (conflictRows && conflictRows.length > 0) {
          conflictBooking = conflictRows[0];
        }
      }
      setSameDayConflictBooking(conflictBooking);

      // ใช้เวลาจริงเสมอ ไม่ใช้ Simulated Time เพื่อป้องกัน Simulator ทำให้เกิดค่าปรับปลอม
      const nowTime = new Date().getTime();
      const overdueMinutes = Math.max(0, (nowTime - coTime) / (1000 * 60));
      const primaryType: PrimaryRoomType = roomMainTypesMap[room.id] || inferPrimaryRoomType(room.room_type);

      const evalResult = evaluateLateCheckout({
        stayType: room.stay_type,
        overdueMinutes,
        primaryType,
        rates: lateCheckoutRates,
        hasSameDayBookingConflict: Boolean(conflictBooking),
      });

      setLateCheckoutEval(evalResult);
      setCurrentLateFee(evalResult.fee);

      if (nowTime <= coTime || !activeShift) return;

      // กรณีค้างคืน เกิน 15:30 น. (>= 210 นาที) และไม่มีคิวจองห้องเดียวกันวันนี้ -> บังคับพักต่อ +1 คืนอัตโนมัติ
      if (evalResult.shouldForceExtend) {
         lateFeeLockRef.current = true;
         try {
           // คำนวณราคาคืนที่บังคับพักต่อตาม Smart Pricing ของวันที่ coDateStr (ถ้าไม่มีให้ใช้ price_night ปกติ)
           let addRate = Number(room.price_night || 0);
           if (room.room_type) {
             const { data: daySetting } = await supabase
               .from('daily_pricing_settings')
               .select('rate_plan_id')
               .eq('target_date', coDateStr)
               .maybeSingle();
             let planId = daySetting?.rate_plan_id;
             if (!planId && ratePlans.length > 0) {
               const weekdayPlan = ratePlans.find(p => p.name.toLowerCase().includes('weekday'));
               planId = weekdayPlan ? weekdayPlan.id : ratePlans[0].id;
             }
             if (planId) {
               const { data: calRow } = await supabase
                 .from('rate_plan_calendar')
                 .select('price')
                 .eq('rate_plan_id', planId)
                 .eq('room_type', room.room_type)
                 .eq('target_date', coDateStr)
                 .maybeSingle();
               if (calRow?.price != null) {
                 addRate = Number(calRow.price);
               } else {
                 const { data: baseRow } = await supabase
                   .from('rate_plan_room_types')
                   .select('base_price')
                   .eq('rate_plan_id', planId)
                   .eq('room_type', room.room_type)
                   .maybeSingle();
                 if (baseRow?.base_price != null) addRate = Number(baseRow.base_price);
               }
             }
           }

           // 1. ลบรายการค่าปรับออกช้าที่ระบบสร้างไว้อัตโนมัติออกทั้งหมด (ไม่มีร่องรอยการแก้ไขโดยคน)
           await supabase.from('ledger_transactions').delete().eq('booking_id', room.booking_id).eq('category', 'ค่าปรับออกช้า');

           // 2. หากมีตาราง booking_daily_rates ให้เพิ่มแถวของคืนที่บังคับพักต่อด้วย (กันซ้ำด้วย target_date)
           const { data: existRates } = await supabase
             .from('booking_daily_rates')
             .select('id, target_date')
             .eq('booking_id', room.booking_id);
           const alreadyHasDate = (existRates || []).some(r => r.target_date === coDateStr);

           if (!alreadyHasDate) {
             if (existRates && existRates.length > 0) {
               await supabase.from('booking_daily_rates').insert({
                 booking_id: room.booking_id,
                 target_date: coDateStr,
                 amount: addRate,
                 is_manual_override: false
               });
             }
             await supabase.from('ledger_transactions').insert({
               shift_id: activeShift.id,
               staff_name: activeShift.staff_name,
               room_id: room.id,
               booking_id: room.booking_id,
               transaction_type: 'revenue',
               category: existRates && existRates.length > 0 ? 'room_charge' : 'ค่าห้องพัก (บังคับพักต่อ)',
               notes: `บังคับพักต่อ (เกิน 15:30 น. • ประจำวันที่ ${coDateStr})`,
               amount: addRate
             });
           }

           // 3. อัปเดตเวลาออกและราคารวม
           const nextActual = Number(room.actual_price || 0) + (alreadyHasDate ? 0 : addRate);
           if (dateOffset === 0) {
             await supabase.from('rooms').update({ check_out_time: nextCheckout.toISOString(), stay_type: 'overnight', actual_price: nextActual }).eq('id', room.id);
           }
           await supabase.from('bookings').update({ check_out_time: nextCheckout.toISOString(), actual_price: nextActual }).eq('room_id', room.id).eq('id', room.booking_id);
           
           onUpdate();
         } finally {
           lateFeeLockRef.current = false;
         }
         return; 
      }

      if (evalResult.fee <= 0) {
        return;
      }

      // บันทึก/อัปเดตค่าปรับออกช้าตามเรทที่ตั้งค่าไว้ (รองรับทั้งค้างคืน ช่วง 1-2, ค้างคืนติดคิวจองตรึงช่วง 2, และชั่วคราว ช่วง 1-3)
      const { data: ledgers } = await supabase
        .from('ledger_transactions')
        .select('id, amount, notes')
        .eq('booking_id', room.booking_id)
        .eq('category', 'ค่าปรับออกช้า');
        
      const currentAppliedFee = ledgers?.reduce((sum, tx) => sum + Number(tx.amount), 0) || 0;

      if (currentAppliedFee !== evalResult.fee) {
        if (ledgers && ledgers.length > 0) {
           await supabase.from('ledger_transactions').update({
             amount: evalResult.fee,
             notes: evalResult.bandLabel,
           }).eq('id', ledgers[0].id);
        } else {
           await supabase.from('ledger_transactions').insert({
             shift_id: activeShift.id,
             staff_name: activeShift.staff_name,
             room_id: room.id,
             booking_id: room.booking_id,
             transaction_type: 'revenue',
             category: 'ค่าปรับออกช้า',
             notes: evalResult.bandLabel,
             amount: evalResult.fee
           });
        }
        setLateCheckoutApplied(prev => !prev);
      }
    }
    checkAndApplyLateFee();
  }, [room.status, room.check_out_time, room.booking_id, room.stay_type, room.id, room.room_type, activeShift, lateRatesReady, lateCheckoutRates, roomMainTypesMap, ratePlans]);
  // คำนวณ Time Band
  const now = getNow();
  const currentHour = now.getHours();
  const currentMinute = now.getMinutes();
  const nowCalendarDateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  // หากปิดกะสุดท้ายตั้งแต่ 05:30 น. และเริ่มวันใหม่แล้ว ให้ช่วง 05:30-06:44 นับเป็นเข้าพักก่อนเวลาของวันใหม่ (early_in) แทนรอบดึกของเมื่อวาน
  const isNewDayStartedEarly = currentBusinessDate === nowCalendarDateStr;
  let timeBand = 'normal';
  if (dateOffset === 0) {
    const totalMinutes = currentHour * 60 + currentMinute;
    if (totalMinutes < 6 * 60 + 45 && !isNewDayStartedEarly) { // 00:00 ถึง 06:44 (กรณีที่ยังไม่ปิดกะสุดท้ายเริ่มวันใหม่)
      timeBand = 'late_night';
    } else if (totalMinutes >= 6 * 60 + 45 && totalMinutes <= 10 * 60 + 44) { // 06:45 ถึง 10:44:59 (ช่วง Early Check-in 5 ช่วงเวลา)
      timeBand = 'early_in';
    }
  }

  // ประเภทหลักของห้องพัก (เตียงเดี่ยว | เตียงคู่ | บ้าน)
  const roomPrimaryType: PrimaryRoomType = roomMainTypesMap[room.id] || inferPrimaryRoomType(room.room_type);
  // ช่วงเวลา Early Check-in (06:45:00 - 10:44:59 น.) — ใช้เฉพาะค้างคืนที่เข้าพักจริงเท่านั้น (ชั่วคราว/จองห้องรอทำไม่คิด)
  const earlyCheckinBand = (dateOffset === 0 && !isDirtyTodayReserveOnly && activeTab === 'overnight') ? getCurrentEarlyCheckinBand(now) : null;
  const earlyCheckinFee = earlyCheckinBand ? calculateEarlyCheckinFee(earlyCheckinBand, roomPrimaryType, earlyCheckinRates) : 0;

  // ซิงค์ค่าบริการ Early Check-in อัตโนมัติ:
  // - หากเป็นการจองล่วงหน้า (dateOffset > 0), จองห้องรอทำความสะอาดวันนี้, หรือพักชั่วคราว (short_stay): ตัดออกโดยอัตโนมัติ
  // - หากเช็คอินจริงแบบค้างคืนในเวลา 06:45 - 10:44 น.: เพิ่มเข้าบิลอัตโนมัติ
  useEffect(() => {
    if (room.status === 'occupied') return;

    const isReservation = dateOffset > 0 || isDirtyTodayReserveOnly;
    if (isReservation || activeTab !== 'overnight') {
      setDailyExtras(prev => prev.filter(e => (!e.isEarlyCheckin && e.id !== 'early_checkin_fee') || e.isSaved));
      return;
    }

    if (dateOffset === 0 && activeTab === 'overnight') {
      if (earlyCheckinBand && earlyCheckinFee > 0) {
        setDailyExtras(prev => {
          const existingIdx = prev.findIndex(e => e.isEarlyCheckin || e.id === 'early_checkin_fee');
          const extraItem = {
            id: 'early_checkin_fee',
            name: `ค่าเช็คอินก่อนเวลา (${earlyCheckinBand.timeRange})`,
            price: earlyCheckinFee,
            qty: 1,
            isPerNight: false,
            amount: earlyCheckinFee,
            isEarlyCheckin: true,
          };
          if (existingIdx >= 0) {
            if (prev[existingIdx].price === earlyCheckinFee && prev[existingIdx].name === extraItem.name) {
              return prev;
            }
            const next = [...prev];
            next[existingIdx] = extraItem;
            return next;
          } else {
            return [extraItem, ...prev];
          }
        });
      } else {
        // อยู่นอกช่วง 06:45 - 10:44
        setDailyExtras(prev => {
          const found = prev.find(e => (e.isEarlyCheckin || e.id === 'early_checkin_fee') && !e.isSaved);
          if (found) {
            return prev.filter(e => e !== found);
          }
          return prev;
        });
      }
    }
  }, [activeTab, dateOffset, earlyCheckinBand?.key, earlyCheckinFee, room.status]);

  const getNextNoon = (startDate: Date, nightsCount: number) => {
    const d = new Date(startDate);
    d.setDate(d.getDate() + nightsCount);
    d.setHours(12, 0, 0, 0);
    return d;
  };


  const handleScanSlip = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setIsScanningSlip(true);
    try {
      const data = await scanSlipFile(file);
      setLastSlipResult(data);

      if (data.matchedBankLabel && bankAccounts.includes(data.matchedBankLabel)) {
        setSelectedBank(data.matchedBankLabel);
      }
      if (data.amount != null && data.amount > 0) {
        if (isSplitPayment) {
          setPayTransfer(Number(data.amount));
          if (Number(data.amount) === totalToPay) {
            setPayCash('');
            setPayCredit('');
          }
        } else {
          setPaymentMethod('transfer');
          setPayTransfer(Number(data.amount));
        }
      }
      if (data.date && data.time) {
        setPaymentTime(`${data.date}T${data.time.slice(0, 5)}`);
      }
      if (data.duplicateOf) {
        alert(
          `🚨 เตือนภัย: สลิปซ้ำ!\n\nรหัสอ้างอิง ${data.duplicateOf.ref} เคยถูกใช้รับชำระไปแล้ว\n• ยอด: ฿${Number(data.duplicateOf.amount || 0).toLocaleString()}\n• ห้อง: ${data.duplicateOf.roomNo || '-'}\n• โดย: ${data.duplicateOf.staffName || '-'}\n\nกรุณาตรวจสอบกับแอปธนาคารก่อนดำเนินการ!`
        );
      } else if (data.receiverStatus === 'mismatch' || data.qrBankMismatch) {
        alert(`🚨 เตือนภัย: พบความผิดปกติบนสลิป!\n\n${data.warnings.join('\n')}`);
      }
    } catch (err: any) {
      alert('ไม่สามารถอ่านข้อมูลสลิปนี้ได้: ' + (err?.message || 'API Error'));
    } finally {
      setIsScanningSlip(false);
    }
  };

  const handleCheckIn = async (type: 'overnight' | 'short_stay', isReservationForToday: boolean = false, customerSig?: string | null) => {
    if (!ensureShiftWritable()) return; // ล็อกกะข้ามวัน (เลย 06:30 น. ต้องปิดกะก่อน)
    if (!activeShift) {
      alert('กรุณาเปิดกะก่อนทำการจองหรือ Check-in');
      return;
    }
    // กฎข้ามสถานที่ หรือ ห้องที่รอ/กำลังทำความสะอาดวันนี้: จองไว้ก่อนเท่านั้น ห้ามเช็คอินทันที (และห้ามรับเงินสดข้ามสถานที่)
    const effectiveIsReservationForToday = (isCrossLocation || isDirtyTodayReserveOnly) ? true : isReservationForToday;
    if (isCrossLocation) {
      const cashCheck = isSplitPayment ? (Number(payCash) || 0) : (paymentMethod === 'cash' ? totalToPay : 0);
      if (cashCheck > 0) {
        alert(`ไม่สามารถรับ "เงินสด" ข้ามสถานที่ได้ (คุณเปิดกะอยู่ที่ "${shiftLocation}" แต่ห้องพักอยู่ที่ "${roomLocation}")\n\nกรุณาเลือกวิธีชำระเป็น "โอนเงิน", "บัตรเครดิต" หรือ "จ่ายหน้างาน" เท่านั้น`);
        return;
      }
    }

    // ตรวจสอบการชำระเงินเต็มจำนวนสำหรับการเช็คอินจริง (ยกเว้นการจอง)
    if (!effectiveIsReservationForToday && dateOffset === 0) {
      if (isFreshUnderpaid) {
        alert(`⚠️ ไม่สามารถเช็คอินได้: ยังชำระเงินไม่ครบถ้วน\n\nยอดที่ต้องชำระ: ฿${totalToPay.toLocaleString()}\nยอดที่รับมา: ฿${currentEnteredPayment.toLocaleString()}\nยังค้างชำระ: ฿${freshShortage.toLocaleString()}\n\nกรุณาเรียกเก็บเงินให้ครบถ้วนก่อนทำการเช็คอิน`);
        focusPaymentInput();
        return;
      }
    }
    if (!skipPhone && (!guestPhone.trim() || guestPhone.length !== 10 || !/^\d+$/.test(guestPhone))) {
      setPendingCheckInAfterPhone({ isReservationForToday: effectiveIsReservationForToday });
      alert('กรุณากรอกเบอร์โทรศัพท์ลูกค้า (ตัวเลข 10 หลัก) ให้ถูกต้อง\nหรือกด "ไม่ระบุเบอร์" หากลูกค้าไม่สะดวกให้เบอร์');
      setTimeout(() => {
        phoneInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        phoneInputRef.current?.focus();
      }, 50);
      return;
    }
    setPendingCheckInAfterPhone(null);
    if (submitLockRef.current) return; // กันกดซ้ำรัวๆ ก่อน state loading อัปเดต
    submitLockRef.current = true;
    setLoading(true);
    const startDate = (dateOffset === 0 && !effectiveIsReservationForToday) ? getNow() : new Date(displayDateStr);
    if (dateOffset > 0 || effectiveIsReservationForToday) {
      // ถ้าจองล่วงหน้า หรือจองของวันนี้ที่ยังไม่มาถึง ให้เวลาเริ่มคือ 14:00 น. ของวันนั้น
      startDate.setHours(14, 0, 0, 0);
    }

    let checkoutDate = new Date(startDate);

    if (type === 'overnight') {
      // ยึดวันเช็คเอาท์ตามรอบบัญชี 06:45 น. (displayDate) เพื่อไม่ให้เช็คอินหลังเที่ยงคืน (00:00-06:44) นับวันออกคลาดเคลื่อน
      const checkoutBaseDate = (dateOffset === 0 && !effectiveIsReservationForToday) ? displayDate : startDate;
      checkoutDate = getNextNoon(checkoutBaseDate, Number(nights) || 0);
    } else {
      checkoutDate = new Date(startDate.getTime() + (Number(hours) || 1) * 60 * 60 * 1000);
    }

    // 0. กันจองซ้อนทับ: ห้องนี้ (และห้องร่วมกลุ่มถ้ามี) ต้องไม่มีการจอง/เข้าพักอื่นที่ช่วงเวลาทับซ้อนกัน
    const roomIdsToCheck = [room.id, ...groupSubRooms.map(sr => sr.roomId)];
    const { data: overlaps } = await supabase
      .from('bookings')
      .select('id, room_id, guest_name, check_in_time, check_out_time, status')
      .in('room_id', roomIdsToCheck)
      .in('status', ['reserved', 'checked_in'])
      .lt('check_in_time', checkoutDate.toISOString())
      .gt('check_out_time', startDate.toISOString())
      .limit(1);
    if (overlaps && overlaps.length > 0) {
      const o = overlaps[0];
      const conflictRoomNo = o.room_id === room.id
        ? room.room_no
        : (groupSubRooms.find(sr => sr.roomId === o.room_id)?.roomNo || room.room_no);
      alert(`ห้อง ${conflictRoomNo} มีการจอง/เข้าพักทับซ้อนช่วงเวลานี้แล้ว\nผู้เข้าพัก: ${o.guest_name || '(ไม่ระบุชื่อ)'}\n${new Date(o.check_in_time).toLocaleString('th-TH')} - ${new Date(o.check_out_time).toLocaleString('th-TH')}\n\nกรุณาเลือกห้องหรือช่วงวันอื่น`);
      setLoading(false);
      submitLockRef.current = false;
      return;
    }

    // 1. บันทึกลงตาราง Bookings (ประวัติ/สมุดจอง)
    const { data: insertedBooking, error: bookingError } = await supabase
      .from('bookings')
      .insert({
        room_id: room.id,
        guest_name: guestName.trim() || 'ไม่ระบุชื่อ',
        guest_phone: guestPhone.trim(),
        check_in_time: startDate.toISOString(),
        check_out_time: checkoutDate.toISOString(),
        status: (dateOffset === 0 && !effectiveIsReservationForToday) ? 'checked_in' : 'reserved',
        actual_check_in_time: (dateOffset === 0 && !effectiveIsReservationForToday) ? startDate.toISOString() : null,
        guest_count: Number(guestCount) || 1,
        actual_price: actualPrice === '' ? null : Number(actualPrice),
        staff_name: effectiveStaffName
      })
      .select('id')
      .single();

    // 1.2 กรณีมีห้องร่วมกลุ่ม (GroupSubRooms) ให้สร้าง Booking ของแต่ละห้องย่อยด้วย
    const createdSubRooms: {
      bookingId: string;
      roomId: string;
      roomNo: string;
      location: string | null;
      price: number;
      keyDeposit: number;
      isCheckedInNow: boolean;
    }[] = [];

    if (insertedBooking && groupSubRooms.length > 0) {
      for (const sr of groupSubRooms) {
        const srCrossLoc = Boolean(shiftLocation && sr.location && shiftLocation !== sr.location);
        const srIsReserveToday = srCrossLoc ? true : effectiveIsReservationForToday;
        const srCheckedInNow = dateOffset === 0 && !srIsReserveToday;
        const srPrice = Number(sr.price || 0);
        const srDep = sr.keyDepositEnabled ? Number(sr.keyDeposit || 0) : 0;

        const { data: subBooking } = await supabase
          .from('bookings')
          .insert({
            room_id: sr.roomId,
            guest_name: guestName.trim() || 'ไม่ระบุชื่อ',
            guest_phone: guestPhone.trim(),
            check_in_time: startDate.toISOString(),
            check_out_time: checkoutDate.toISOString(),
            status: srCheckedInNow ? 'checked_in' : 'reserved',
            actual_check_in_time: srCheckedInNow ? startDate.toISOString() : null,
            guest_count: 2,
            actual_price: srPrice,
            staff_name: effectiveStaffName
          })
          .select('id')
          .single();

        if (subBooking) {
          createdSubRooms.push({
            bookingId: subBooking.id,
            roomId: sr.roomId,
            roomNo: sr.roomNo,
            location: sr.location || null,
            price: srPrice,
            keyDeposit: srDep,
            isCheckedInNow: srCheckedInNow
          });

          if (srDep > 0) {
            await supabase.from('ledger_transactions').insert({
              shift_id: activeShift.id,
              staff_name: effectiveStaffName,
              room_id: sr.roomId,
              booking_id: subBooking.id,
              transaction_type: 'deposit',
              category: 'ค่ามัดจำกุญแจ',
              amount: srDep,
              notes: `กลุ่มเดียวกับห้อง ${room.room_no}`
            });
          }

          if (type === 'overnight') {
            const numNightsCount = Math.max(1, Number(nights) || 1);
            const perNightSr = Math.round(srPrice / numNightsCount);
            const srRates = (dailyBreakdown.length > 0 ? dailyBreakdown.map(d => d.date) : [startDate.toLocaleDateString('en-CA')]).map((dStr, idx, arr) => ({
              booking_id: subBooking.id,
              target_date: dStr,
              amount: idx === arr.length - 1 ? Math.max(0, srPrice - perNightSr * (arr.length - 1)) : perNightSr,
              original_rate_plan_id: selectedRatePlanId || null,
              is_manual_override: false
            }));
            await supabase.from('booking_daily_rates').insert(srRates);
            const firstSrCharge = srRates[0]?.amount || 0;
            if (firstSrCharge > 0) {
              await supabase.from('ledger_transactions').insert({
                shift_id: activeShift.id,
                staff_name: effectiveStaffName,
                room_id: sr.roomId,
                booking_id: subBooking.id,
                transaction_type: 'revenue',
                category: 'room_charge',
                amount: firstSrCharge,
                notes: `กลุ่มเดียวกับห้อง ${room.room_no}`
              });
            }
          } else if (srPrice > 0) {
            await supabase.from('ledger_transactions').insert({
              shift_id: activeShift.id,
              staff_name: effectiveStaffName,
              room_id: sr.roomId,
              booking_id: subBooking.id,
              transaction_type: 'revenue',
              category: 'room_charge',
              amount: srPrice,
              notes: `กลุ่มเดียวกับห้อง ${room.room_no}`
            });
          }

          if (srCheckedInNow) {
            await supabase
              .from('rooms')
              .update({
                status: 'occupied',
                stay_type: type,
                check_in_time: startDate.toISOString(),
                check_out_time: checkoutDate.toISOString(),
                guest_count: 2,
                current_status: `มีแขก (${type === 'overnight' ? 'ค้างคืน' : 'ชั่วคราว'})`,
                actual_price: srPrice,
                key_deposit: srDep,
                staff_name: effectiveStaffName
              })
              .eq('id', sr.roomId);
          }
        }
      }
    }

    // 1.5 บันทึกรายได้และรายการต่างๆ (Revenue & Extras)
    if (insertedBooking) {
        // --- 1. บันทึกมัดจำกุญแจ (ถ้ามี) ---
        if (keyDepositEnabled && Number(keyDepositAmount) > 0) {
          await supabase.from('ledger_transactions').insert({
            shift_id: activeShift.id,
            staff_name: effectiveStaffName,
            room_id: room.id,
            booking_id: insertedBooking.id,
            transaction_type: 'deposit',
            category: 'ค่ามัดจำกุญแจ',
            amount: Number(keyDepositAmount)
          });
        }

        if (type === 'overnight') {
          const firstNightDate = dailyBreakdown.length > 0 ? dailyBreakdown[0].date : startDate.toLocaleDateString('en-CA');

          // --- 1.6 บันทึก Extra Charges (แยกบริการเสริมรายวันลง booking_daily_extras และตัดเข้าบิลเฉพาะคืนแรก) ---
          if (dailyExtras.length > 0) {
            const dailyExtraInserts: any[] = [];
            const firstNightLedgerExtras: any[] = [];

            dailyExtras.forEach(ext => {
              if (ext.isPerNight && Array.isArray(ext.dailySchedule) && ext.dailySchedule.length > 0) {
                const activeDays = ext.dailySchedule.filter((d: any) => d.enabled && !d.isVoided && (Number(d.qty) || 0) > 0);
                activeDays.forEach((d: any) => {
                  const dayAmt = Number(ext.price || 0) * (Number(d.qty) || 1);
                  dailyExtraInserts.push({
                    booking_id: insertedBooking.id,
                    target_date: d.date,
                    category: ext.name,
                    description: `บริการเสริมรายวัน (${d.date})${(Number(d.qty) || 1) > 1 ? ` x${d.qty}` : ''}`,
                    amount: dayAmt
                  });
                  if (d.date === firstNightDate && dayAmt > 0) {
                    firstNightLedgerExtras.push({
                      shift_id: activeShift.id,
                      staff_name: effectiveStaffName,
                      room_id: room.id,
                      booking_id: insertedBooking.id,
                      transaction_type: 'revenue',
                      category: ext.name,
                      notes: `ประจำวันที่ ${d.date}${(Number(d.qty) || 1) > 1 ? ` (x${d.qty})` : ''}`,
                      amount: dayAmt
                    });
                  }
                });
              } else {
                const amt = extraLineTotal(ext);
                if (amt > 0) {
                  firstNightLedgerExtras.push({
                    shift_id: activeShift.id,
                    staff_name: effectiveStaffName,
                    room_id: room.id,
                    booking_id: insertedBooking.id,
                    transaction_type: 'revenue',
                    category: ext.name,
                    notes: ext.isPerNight ? '(' + (nights || 1) + ' คืน)' : ((Number(ext.qty) || 1) > 1 ? `(x${ext.qty})` : null),
                    amount: amt
                  });
                }
              }
            });

            if (dailyExtraInserts.length > 0) {
              await supabase.from('booking_daily_extras').insert(dailyExtraInserts);
            }
            if (firstNightLedgerExtras.length > 0) {
              await supabase.from('ledger_transactions').insert(firstNightLedgerExtras);
            }
          }

          if (dailyBreakdown.length > 0) {
            // --- 2. บันทึกราคาห้องพักรายวัน (Booking Daily Rates) ---
            const inserts = dailyBreakdown.map(d => ({
              booking_id: insertedBooking.id,
              target_date: d.date,
              amount: d.actualPrice === '' ? 0 : d.actualPrice,
              original_rate_plan_id: selectedRatePlanId || null,
              is_manual_override: d.isOverride
            }));
            const { error: ratesError } = await supabase.from('booking_daily_rates').insert(inserts);
            if (ratesError) console.error('booking_daily_rates insert error:', ratesError);

            // --- 4. บันทึกบัญชี (Ledger) สำหรับ "คืนแรก" ทันที ---
            const firstNightPrice = dailyBreakdown[0].actualPrice === '' ? 0 : dailyBreakdown[0].actualPrice;
            if (firstNightPrice > 0) {
              await supabase.from('ledger_transactions').insert({
                shift_id: activeShift.id,
                staff_name: effectiveStaffName,
                room_id: room.id,
                booking_id: insertedBooking.id,
                transaction_type: 'revenue',
                category: 'room_charge',
                amount: Number(firstNightPrice)
              });
            }
          }
        } else {
          // --- กรณี Short Stay ---
          if (actualPrice !== '') {
            await supabase.from('ledger_transactions').insert({
              shift_id: activeShift.id,
              staff_name: effectiveStaffName,
              room_id: room.id,
              booking_id: insertedBooking.id,
              transaction_type: 'revenue',
              category: 'room_charge',
              amount: Number(actualPrice)
            });
          }
        }

        // --- 5. บันทึกการรับชำระเงิน (Payment) แยกช่องทาง (และกระจายให้ห้องร่วมกลุ่มให้ลงตัวกับบัญชี) ---
        let cash = 0;
        let transfer = 0;
        let credit = 0;

        if (isSplitPayment) {
          cash = Number(payCash) || 0;
          transfer = Number(payTransfer) || 0;
          credit = Number(payCredit) || 0;
        } else {
          if (paymentMethod === 'cash') cash = totalToPay;
          else if (paymentMethod === 'transfer') transfer = totalToPay;
          else if (paymentMethod === 'credit') credit = totalToPay;
          else if (paymentMethod === 'none') {
            cash = 0;
            transfer = 0;
            credit = 0;
          }
        }
        if (isCrossLocation) cash = 0;

        const shiftLocTag = shiftLocation ? ` [SHIFT_LOC:${shiftLocation}]` : '';
        const txTimeTag = paymentTime ? ` [TXTIME:${paymentTime}]` : '';

        const paymentInserts: any[] = [];
        let remCash = cash;
        let remTransfer = transfer;
        let remCredit = credit;

        const pushPayRowsForRoom = (
          targetBookingId: string,
          targetRoomId: string,
          targetRoomLoc: string | null,
          allocCash: number,
          allocTransfer: number,
          allocCredit: number,
          groupSuffix: string
        ) => {
          const rLocTag = targetRoomLoc ? ` [ROOM_LOC:${targetRoomLoc}]` : '';
          if (allocCash > 0) {
            const cashNote = `${groupSuffix}${shiftLocTag}${rLocTag}`.trim() || undefined;
            paymentInserts.push({ shift_id: activeShift.id, staff_name: effectiveStaffName, room_id: targetRoomId, booking_id: targetBookingId, transaction_type: 'payment', category: 'cash', amount: -allocCash, notes: cashNote });
          }
          if (allocTransfer > 0) {
            const transferNote = `[BANK:${selectedBank || 'SCB'}]${paymentTime ? ` โอนเวลา: ${paymentTime.replace('T', ' ')}` : ''}${groupSuffix ? ` ${groupSuffix}` : ''}${txTimeTag}${shiftLocTag}${rLocTag}`;
            paymentInserts.push({ shift_id: activeShift.id, staff_name: effectiveStaffName, room_id: targetRoomId, booking_id: targetBookingId, transaction_type: 'payment', category: 'transfer', amount: -allocTransfer, notes: transferNote });
          }
          if (allocCredit > 0) {
            const creditNote = `${paymentTime ? `รูดบัตรเวลา: ${paymentTime.replace('T', ' ')}` : ''}${groupSuffix ? ` ${groupSuffix}` : ''}${txTimeTag}${shiftLocTag}${rLocTag}`.trim() || undefined;
            paymentInserts.push({ shift_id: activeShift.id, staff_name: effectiveStaffName, room_id: targetRoomId, booking_id: targetBookingId, transaction_type: 'payment', category: 'credit_card', amount: -allocCredit, notes: creditNote });
          }
        };

        // จัดสรรยอดชำระให้ห้องย่อยในกลุ่มตามยอดของแต่ละห้องก่อน ที่เหลือเข้าห้องหลัก (Master Room)
        for (const sr of createdSubRooms) {
          let need = sr.price + sr.keyDeposit;
          if (need <= 0) continue;
          const useCash = Math.min(remCash, need);
          remCash -= useCash;
          need -= useCash;
          const useTransfer = Math.min(remTransfer, need);
          remTransfer -= useTransfer;
          need -= useTransfer;
          const useCredit = Math.min(remCredit, need);
          remCredit -= useCredit;
          need -= useCredit;

          pushPayRowsForRoom(
            sr.bookingId,
            sr.roomId,
            sr.location,
            useCash,
            useTransfer,
            useCredit,
            `(รวมกลุ่มห้อง ${room.room_no})`
          );
        }

        // ยอดที่เหลือทั้งหมดเป็นของห้องหลัก
        pushPayRowsForRoom(
          insertedBooking.id,
          room.id,
          roomLocation,
          remCash,
          remTransfer,
          remCredit,
          createdSubRooms.length > 0 ? `(ห้องหลักกลุ่ม ${createdSubRooms.length + 1} ห้อง)` : ''
        );

        if (paymentInserts.length > 0) {
          await supabase.from('ledger_transactions').insert(paymentInserts);
        }

        // --- 6. บันทึกราคาเป้าหมาย, หมายเหตุการจอง และข้อมูลกลุ่ม (Booking Meta) ---
        const dailyTargets: Record<string, number> = {};
        dailyBreakdown.forEach(d => { dailyTargets[d.date] = d.targetPrice; });
        const targetTotal = type === 'overnight'
          ? (dailyBreakdown.length > 0 ? Number(totalTargetPrice || 0) : Number(room.price_night || 0))
          : Number(totalTargetPrice || shortStayBase3Hr || room.price_temp || 0);

        const groupInfoPayload: GroupBookingInfo | undefined = createdSubRooms.length > 0
          ? {
              groupId: `grp_${insertedBooking.id}`,
              masterBookingId: insertedBooking.id,
              masterRoomId: room.id,
              masterRoomNo: room.room_no,
              rooms: [
                {
                  bookingId: insertedBooking.id,
                  roomId: room.id,
                  roomNo: room.room_no,
                  location: roomLocation,
                  isMaster: true
                },
                ...createdSubRooms.map(sr => ({
                  bookingId: sr.bookingId,
                  roomId: sr.roomId,
                  roomNo: sr.roomNo,
                  location: sr.location,
                  isMaster: false
                }))
              ]
            }
          : undefined;

        const metaUpserts: { key: string; value: BookingMeta }[] = [
          {
            key: `booking_meta_${insertedBooking.id}`,
            value: {
              history: {},
              bookingNote: bookingNote.trim() || undefined,
              guestSignature: customerSig || undefined,
              guestSignedAt: customerSig ? new Date().toISOString() : undefined,
              groupInfo: groupInfoPayload,
              targetPrices: {
                totalTargetPrice: targetTotal,
                dailyTargets,
                timeBand,
                stayType: type
              }
            }
          },
          ...createdSubRooms.map(sr => ({
            key: `booking_meta_${sr.bookingId}`,
            value: {
              history: {},
              bookingNote: bookingNote.trim() || undefined,
              guestSignature: customerSig || undefined,
              guestSignedAt: customerSig ? new Date().toISOString() : undefined,
              groupInfo: groupInfoPayload,
              targetPrices: {
                totalTargetPrice: sr.price,
                timeBand,
                stayType: type
              }
            }
          }))
        ];

        await supabase.from('system_settings').upsert(metaUpserts, { onConflict: 'key' });
    }
    // 2. ถ้าเป็นการ Check-in จริงๆ ใน "วันนี้" (ไม่ใช่แค่จอง) ให้บันทึกลงตาราง Rooms ด้วย
    if (dateOffset === 0 && !effectiveIsReservationForToday && !bookingError) {
      await supabase
        .from('rooms')
        .update({
          status: 'occupied',
          stay_type: type,
          check_in_time: startDate.toISOString(),
          check_out_time: checkoutDate.toISOString(),
          guest_count: Number(guestCount) || 1,
          current_status: `มีแขก (${type === 'overnight' ? 'ค้างคืน' : 'ชั่วคราว'})`,
          actual_price: actualPrice === '' ? null : Number(actualPrice),
          staff_name: effectiveStaffName
        })
        .eq('id', room.id);
    }

    setLoading(false);
    submitLockRef.current = false;
    if (bookingError) {
      alert('บันทึกการจอง/เช็คอินไม่สำเร็จ: ' + bookingError.message);
    }
    if (!bookingError && insertedBooking) {
      const actionType = (dateOffset === 0 && !effectiveIsReservationForToday) ? 'checkin' : 'reserve';
      const extrasDesc = dailyExtras.length > 0
        ? ` | บริการเสริม: ${dailyExtras.map(e => `${e.name}(฿${extraLineTotal(e)})`).join(', ')}`
        : '';
      const groupDesc = createdSubRooms.length > 0
        ? ` | กลุ่มร่วมพัก (${createdSubRooms.length + 1} ห้อง): ห้อง ${[room.room_no, ...createdSubRooms.map(s => s.roomNo)].join(', ')}`
        : '';
      await logActivity({
        category: 'checkin',
        action: actionType,
        staffName: effectiveStaffName,
        shiftName: activeShift?.staff_name || null,
        roomNo: room.room_no,
        target: `ห้อง ${room.room_no} (${guestName.trim() || 'ไม่ระบุชื่อ'})`,
        details: `${actionType === 'checkin' ? 'เช็คอิน' : 'จองห้องพัก'} ห้อง ${room.room_no} (${type === 'overnight' ? `ค้างคืน ${nights} คืน` : `ชั่วคราว ${hours} ชม.`}) ราคาค่าห้อง ฿${Number(actualPrice || 0).toLocaleString()}${keyDepositEnabled && Number(keyDepositAmount) > 0 ? ` + มัดจำ ฿${Number(keyDepositAmount).toLocaleString()}` : ''}${extrasDesc}${groupDesc}`
      });
      setNewBookingId(insertedBooking.id);
      if (lastSlipResult?.ref_no && (paymentMethod === 'transfer' || Number(payTransfer) > 0)) {
        await recordUsedSlipRef({
          ref: lastSlipResult.ref_no,
          amount: Number(lastSlipResult.amount || payTransfer || totalToPay || 0),
          bank: selectedBank,
          roomNo: room.room_no,
          staffName: actorName,
        });
      }
      if (effectiveIsReservationForToday || dateOffset > 0) {
        onUpdate();
      } else {
        onClose();
      }
    } else {
      onUpdate();
    }
  };

  const handleSaveManagerEdits = async () => {
    if (!ensureShiftWritable()) return; // ล็อกกะข้ามวัน (เลย 06:30 น. ต้องปิดกะก่อน)
    if (!room.booking_id) return;
    if (!skipPhone && (!guestPhone.trim() || guestPhone.length !== 10 || !/^\d+$/.test(guestPhone))) {
      alert('กรุณากรอกเบอร์โทรศัพท์ลูกค้า (ตัวเลข 10 หลัก) ให้ถูกต้อง\nหรือกด "ไม่ระบุเบอร์" หากลูกค้าไม่สะดวกให้เบอร์');
      setTimeout(() => {
        phoneInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        phoneInputRef.current?.focus();
      }, 50);
      return;
    }

    setLoading(true);
    const nowIso = getNow().toISOString();
    const editor = extrasManagerName || effectiveStaffName;
    const nextHistory: Record<string, FieldEditEntry[]> = { ...(bookingMeta.history || {}) };
    const pushHist = (key: string, oldVal: string, newVal: string) => {
      if (oldVal === newVal) return;
      nextHistory[key] = [...(nextHistory[key] || []), { oldValue: oldVal, newValue: newVal, by: editor, at: nowIso }];
    };

    const oldDepAmt = initialSnapshot ? (initialSnapshot.keyDepositEnabled ? Number(initialSnapshot.keyDepositAmount || 0) : 0) : (initialKeyDepositStatus ? Number(existingDepositTx?.amount || 0) : 0);
    const newDepAmt = keyDepositEnabled ? Number(keyDepositAmount || 0) : 0;

    if (initialSnapshot) {
      pushHist('guest_phone', initialSnapshot.guestPhone || 'ไม่ระบุเบอร์', guestPhone.trim() || 'ไม่ระบุเบอร์');
      pushHist('guest_name', initialSnapshot.guestName || '(ไม่ระบุชื่อ)', guestName.trim() || '(ไม่ระบุชื่อ)');
      pushHist('stay_type', initialSnapshot.stayType === 'overnight' ? 'ค้างคืน' : 'ชั่วคราว', activeTab === 'overnight' ? 'ค้างคืน' : 'ชั่วคราว');
      const oldDur = initialSnapshot.stayType === 'overnight' ? `${initialSnapshot.nights} คืน` : `${initialSnapshot.hours} ชม.`;
      const newDur = activeTab === 'overnight' ? `${nights === '' ? 0 : nights} คืน` : `${hours === '' ? 1 : hours} ชม.`;
      pushHist('nights', oldDur, newDur);
      if (Number(initialSnapshot.actualPrice || 0) !== Number(actualPrice || 0)) {
        pushHist('actual_price', `฿${Number(initialSnapshot.actualPrice || 0).toLocaleString()}`, `฿${Number(actualPrice || 0).toLocaleString()}`);
      }
      dailyBreakdown.forEach(day => {
        const oldDay = initialSnapshot.dailyRates[day.date];
        if (oldDay !== undefined && Number(oldDay) !== Number(day.actualPrice || 0)) {
          pushHist(`daily_rate_${day.date}`, `฿${Number(oldDay).toLocaleString()}`, `฿${Number(day.actualPrice || 0).toLocaleString()}`);
        }
      });
    }
    if (oldDepAmt !== newDepAmt) {
      pushHist('key_deposit', oldDepAmt > 0 ? `฿${oldDepAmt.toLocaleString()}` : 'ไม่เก็บมัดจำ (฿0)', newDepAmt > 0 ? `฿${newDepAmt.toLocaleString()}` : 'ไม่เก็บมัดจำ (฿0)');
    }

    const baseInDate = room.check_in_time ? new Date(room.check_in_time) : new Date(displayDateStr);
    const updatedCheckout = activeTab === 'overnight'
      ? getNextNoon(baseInDate, Number(nights) || 0)
      : new Date(baseInDate.getTime() + (Number(hours) || 1) * 3600000);

    await supabase.from('bookings').update({
      guest_name: guestName.trim() || 'ไม่ระบุชื่อ',
      guest_phone: guestPhone.trim(),
      check_out_time: updatedCheckout.toISOString(),
      actual_price: actualPrice === '' ? 0 : Number(actualPrice),
      staff_name: staffName || null
    }).eq('id', room.booking_id);

    if (room.status === 'occupied' && dateOffset === 0) {
      await supabase.from('rooms').update({
        stay_type: activeTab,
        check_out_time: updatedCheckout.toISOString(),
        actual_price: actualPrice === '' ? 0 : Number(actualPrice),
        staff_name: staffName || null,
        key_deposit: newDepAmt
      }).eq('id', room.id);
    }

    if (activeTab === 'overnight' && dailyBreakdown.length > 0) {
      await supabase.from('booking_daily_rates').delete().eq('booking_id', room.booking_id);
      const rateInserts = dailyBreakdown.map(d => ({
        booking_id: room.booking_id,
        target_date: d.date,
        amount: d.actualPrice === '' ? 0 : Number(d.actualPrice),
        original_rate_plan_id: selectedRatePlanId || null,
        is_manual_override: d.isOverride
      }));
      await supabase.from('booking_daily_rates').insert(rateInserts);
      setSavedDailyRates(rateInserts);

      // Sync per-night extras in booking_daily_extras when edited by Manager/Admin
      const perNightExtras = dailyExtras.filter(e => e.isPerNight && Array.isArray(e.dailySchedule));
      for (const ext of perNightExtras) {
        for (const day of ext.dailySchedule) {
          const dayAmt = Number(ext.price || 0) * (Number(day.qty) || 1);
          if (day.dbId) {
            if (!day.enabled && !day.isVoided) {
              await supabase.from('booking_daily_extras').update({
                category: `${ext.name} (Voided)`,
                description: `ยกเลิกโดย ${editor} (${day.date})`
              }).eq('id', day.dbId);
              pushHist(`extra_${day.date}`, `${ext.name} (${day.date}) ฿${dayAmt.toLocaleString()}`, `ยกเลิก ฿0`);
            } else if (day.enabled && !day.isVoided) {
              await supabase.from('booking_daily_extras').update({
                amount: dayAmt,
                description: `บริการเสริมรายวัน (${day.date})${(Number(day.qty) || 1) > 1 ? ` x${day.qty}` : ''}`
              }).eq('id', day.dbId);
            }
          } else if (day.enabled && !day.isVoided && dayAmt > 0) {
            await supabase.from('booking_daily_extras').insert({
              booking_id: room.booking_id,
              target_date: day.date,
              category: ext.name,
              description: `บริการเสริมรายวัน (${day.date})${(Number(day.qty) || 1) > 1 ? ` x${day.qty}` : ''}`,
              amount: dayAmt
            });
          }
        }
      }
    }

    const expectedFirstCharge = activeTab === 'overnight' && dailyBreakdown.length > 0
      ? Number(dailyBreakdown[0].actualPrice || 0)
      : Number(actualPrice || 0);
    const { data: roomTxs } = await supabase
      .from('ledger_transactions')
      .select('id, amount, category')
      .eq('booking_id', room.booking_id)
      .in('category', ['room_charge', 'ค่าห้องพัก']);
    const activeRoomTx = roomTxs?.find(t => !t.category.includes('Voided'));
    if (activeRoomTx && Number(activeRoomTx.amount) !== expectedFirstCharge) {
      pushHist(`tx_${activeRoomTx.id}`, `฿${Number(activeRoomTx.amount).toLocaleString()}`, `฿${expectedFirstCharge.toLocaleString()}`);
      await supabase.from('ledger_transactions').update({
        amount: expectedFirstCharge,
        notes: `แก้ไขราคาโดย ${editor} (เดิม ฿${Number(activeRoomTx.amount).toLocaleString()})`
      }).eq('id', activeRoomTx.id);
    }

    if (oldDepAmt !== newDepAmt) {
      if (newDepAmt > 0) {
        if (existingDepositTx) {
          await supabase.from('ledger_transactions').update({
            amount: newDepAmt,
            notes: `แก้มัดจำจาก ฿${oldDepAmt.toLocaleString()} โดย ${editor}`
          }).eq('id', existingDepositTx.id);
          setExistingDepositTx({ id: existingDepositTx.id, amount: newDepAmt });
        } else if (activeShift) {
          const { data: insDep } = await supabase.from('ledger_transactions').insert({
            shift_id: activeShift.id,
            staff_name: activeShift.staff_name,
            room_id: room.id,
            booking_id: room.booking_id,
            transaction_type: 'deposit',
            category: 'ค่ามัดจำกุญแจ',
            amount: newDepAmt,
            notes: `เพิ่มมัดจำโดย ${editor}`
          }).select('id, amount').single();
          if (insDep) setExistingDepositTx({ id: insDep.id, amount: Number(insDep.amount) });
        }
        setInitialKeyDepositStatus(true);
      } else {
        if (existingDepositTx) {
          await supabase.from('ledger_transactions').update({
            category: 'ค่ามัดจำกุญแจ (Voided)',
            notes: `ยกเลิกมัดจำโดย ${editor}`
          }).eq('id', existingDepositTx.id);
          setExistingDepositTx(null);
        }
        setInitialKeyDepositStatus(false);
      }
      await supabase.from('rooms').update({ key_deposit: newDepAmt }).eq('id', room.id);
    }

    const dailyTargets: Record<string, number> = { ...(bookingMeta.targetPrices?.dailyTargets || {}) };
    dailyBreakdown.forEach(d => { dailyTargets[d.date] = d.targetPrice; });
    const updatedMeta: BookingMeta = {
      ...bookingMeta,
      bookingNote: bookingNote.trim() || undefined,
      history: nextHistory,
      targetPrices: {
        totalTargetPrice: activeTab === 'overnight' ? Number(totalTargetPrice || 0) : Number(totalTargetPrice || shortStayBase3Hr || room.price_temp || 0),
        dailyTargets,
        timeBand: bookingMeta.targetPrices?.timeBand || timeBand,
        stayType: activeTab
      }
    };
    await supabase.from('system_settings').upsert({
      key: `booking_meta_${room.booking_id}`,
      value: updatedMeta
    }, { onConflict: 'key' });
    setBookingMeta(updatedMeta);

    const newDailyRatesMap: Record<string, number> = {};
    dailyBreakdown.forEach(d => { newDailyRatesMap[d.date] = Number(d.actualPrice || 0); });
    setInitialSnapshot({
      guestPhone: guestPhone.trim(),
      guestName: guestName.trim(),
      stayType: activeTab,
      nights: Number(nights) || 0,
      hours: Number(hours) || 1,
      actualPrice: Number(actualPrice || 0),
      dailyRates: newDailyRatesMap,
      keyDepositEnabled,
      keyDepositAmount: newDepAmt
    });
    setExtrasManagerUnlocked(false);
    await logActivity({
      category: 'checkin',
      action: 'update',
      staffName: editor,
      shiftName: activeShift?.staff_name || null,
      roomNo: room.room_no,
      target: `ห้อง ${room.room_no} (${guestName.trim() || 'ไม่ระบุชื่อ'})`,
      details: `แก้ไขข้อมูลการเข้าพักห้อง ${room.room_no} (ราคาค่าห้อง: ฿${Number(actualPrice || 0).toLocaleString()}, มัดจำ: ฿${newDepAmt.toLocaleString()}${extrasEditNote.trim() ? `, หมายเหตุ: ${extrasEditNote.trim()}` : ''})`
    });
    setLoading(false);
    onUpdate();
  };

  const handleAdditionalPayment = async () => {
    if (!ensureShiftWritable()) return; // ล็อกกะข้ามวัน (เลย 06:30 น. ต้องปิดกะก่อน)
    if (!activeShift) {
      alert('กรุณาเปิดกะก่อนทำรายการ');
      return;
    }
    if (!room.booking_id) return;
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    
    setLoading(true);
    if (extrasManagerUnlocked) {
      await handleSaveManagerEdits();
    }

    let cash = 0;
    let transfer = 0;
    let credit = 0;

    if (isSplitPayment) {
      cash = Number(payCash) || 0;
      transfer = Number(payTransfer) || 0;
      credit = Number(payCredit) || 0;
    } else {
      if (paymentMethod === 'cash') cash = remainingBalance;
      else if (paymentMethod === 'transfer') transfer = remainingBalance;
      else if (paymentMethod === 'credit') credit = remainingBalance;
      else if (paymentMethod === 'none') {
        cash = 0;
        transfer = 0;
        credit = 0;
      }
    }
    if (isCrossLocation && cash > 0) {
      alert(`ไม่สามารถรับ "เงินสด" ข้ามสถานที่ได้ (คุณเปิดกะอยู่ที่ "${shiftLocation}" แต่ห้องพักอยู่ที่ "${roomLocation}")\n\nกรุณาเลือกวิธีชำระเป็น "โอนเงิน" หรือ "บัตรเครดิต" เท่านั้น`);
      setLoading(false);
      submitLockRef.current = false;
      return;
    }
    

    // Sync Key Deposit Charge for existing bookings (กรณีพนักงานแก้ไขมัดจำในสถานะจอง)
    const oldDepAmt = initialKeyDepositStatus ? Number(existingDepositTx?.amount || 0) : 0;
    const newDepAmt = keyDepositEnabled ? Number(keyDepositAmount || 0) : 0;
    if (oldDepAmt !== newDepAmt) {
      if (newDepAmt > 0) {
        if (existingDepositTx) {
          await supabase.from('ledger_transactions').update({ amount: newDepAmt, notes: `แก้มัดจำจาก ฿${oldDepAmt.toLocaleString()} โดย ${actorName}` }).eq('id', existingDepositTx.id);
          setExistingDepositTx({ id: existingDepositTx.id, amount: newDepAmt });
        } else {
          const { data: insDep } = await supabase.from('ledger_transactions').insert({
            shift_id: activeShift.id, staff_name: actorName,
            room_id: room.id, booking_id: room.booking_id,
            transaction_type: 'deposit', category: 'ค่ามัดจำกุญแจ', amount: newDepAmt
          }).select('id, amount').single();
          if (insDep) setExistingDepositTx({ id: insDep.id, amount: Number(insDep.amount) });
        }
        setInitialKeyDepositStatus(true);
      } else {
        if (existingDepositTx) {
          await supabase.from('ledger_transactions').update({ category: 'ค่ามัดจำกุญแจ (Voided)', notes: `ยกเลิกมัดจำโดย ${actorName}` }).eq('id', existingDepositTx.id);
          setExistingDepositTx(null);
        }
        setInitialKeyDepositStatus(false);
      }
      await supabase.from('rooms').update({ key_deposit: newDepAmt }).eq('id', room.id);

      const nowIso = getNow().toISOString();
      const nextHistory: Record<string, FieldEditEntry[]> = { ...(bookingMeta.history || {}) };
      nextHistory.key_deposit = [
        ...(nextHistory.key_deposit || []),
        {
          oldValue: oldDepAmt > 0 ? `฿${oldDepAmt.toLocaleString()}` : 'ไม่เก็บมัดจำ (฿0)',
          newValue: newDepAmt > 0 ? `฿${newDepAmt.toLocaleString()}` : 'ไม่เก็บมัดจำ (฿0)',
          by: actorName,
          at: nowIso
        }
      ];
      const updatedMeta: BookingMeta = { ...bookingMeta, history: nextHistory };
      await supabase.from('system_settings').upsert({ key: `booking_meta_${room.booking_id}`, value: updatedMeta }, { onConflict: 'key' });
      setBookingMeta(updatedMeta);
    }
    const paymentInserts: any[] = [];
    let newExtrasTotal = 0;
    const firstNightDate = dailyBreakdown.length > 0 ? dailyBreakdown[0].date : displayDateStr;
    
    // Process new extras
    const newExtras = dailyExtras.filter(e => !e.isSaved);
    if (newExtras.length > 0) {
      const dailyExtraInserts: any[] = [];
      newExtras.forEach(ext => {
        if (ext.isPerNight && Array.isArray(ext.dailySchedule) && ext.dailySchedule.length > 0) {
          const activeDays = ext.dailySchedule.filter((d: any) => d.enabled && !d.isVoided && (Number(d.qty) || 0) > 0);
          activeDays.forEach((d: any) => {
            const dayAmt = Number(ext.price || 0) * (Number(d.qty) || 1);
            dailyExtraInserts.push({
              booking_id: room.booking_id,
              target_date: d.date,
              category: ext.name,
              description: `บริการเสริมรายวัน (${d.date})${(Number(d.qty) || 1) > 1 ? ` x${d.qty}` : ''}`,
              amount: dayAmt
            });
            if (d.date === firstNightDate && dayAmt > 0) {
              paymentInserts.push({
                shift_id: activeShift.id,
                staff_name: actorName,
                room_id: room.id,
                booking_id: room.booking_id,
                transaction_type: 'revenue',
                category: ext.name,
                notes: `ประจำวันที่ ${d.date}${(Number(d.qty) || 1) > 1 ? ` (x${d.qty})` : ''}`,
                amount: dayAmt
              });
            }
          });
          newExtrasTotal += extraLineTotal(ext);
        } else {
          paymentInserts.push({
            shift_id: activeShift.id,
            staff_name: actorName,
            room_id: room.id,
            booking_id: room.booking_id,
            transaction_type: 'revenue',
            category: ext.name,
            notes: ext.isPerNight ? '(' + (nights || 1) + ' คืน)' : null,
            amount: extraLineTotal(ext)
          });
          newExtrasTotal += extraLineTotal(ext);
        }
      });
      if (dailyExtraInserts.length > 0) {
        await supabase.from('booking_daily_extras').insert(dailyExtraInserts);
      }
    }

    // Process manager modified saved extras
    if (extrasManagerUnlocked && extrasEditNote.trim()) {
      const modifiedExtras = dailyExtras.filter(e => e.isSaved && e.isModified);
      for (const ext of modifiedExtras) {
        const oldAmount = ext.savedAmount || 0;
        const newAmount = extraLineTotal(ext);
        if (oldAmount !== newAmount) {
          // 1. Void old ledger entry
          await supabase.from('ledger_transactions').update({ category: ext.name + ' (Voided)' }).eq('id', ext.id);
          // 2. Insert new entry
          paymentInserts.push({
            shift_id: activeShift.id,
            staff_name: actorName,
            room_id: room.id,
            booking_id: room.booking_id,
            transaction_type: 'revenue',
            category: ext.name,
            notes: (ext.isPerNight ? '(' + (nights || 1) + ' คืน) ' : '') + 'แก้โดย ' + extrasManagerName + ': ' + extrasEditNote,
            amount: newAmount
          });
          newExtrasTotal += (newAmount - oldAmount);
        }
      }
    }
    const shiftLocTag = shiftLocation ? ` [SHIFT_LOC:${shiftLocation}]` : '';
    const roomLocTag = roomLocation ? ` [ROOM_LOC:${roomLocation}]` : '';
    const txTimeTag = paymentTime ? ` [TXTIME:${paymentTime}]` : '';

    if (cash > 0) {
      const cashNote = `${shiftLocTag}${roomLocTag}`.trim() || undefined;
      paymentInserts.push({ shift_id: activeShift.id, staff_name: actorName, room_id: room.id, booking_id: room.booking_id, transaction_type: 'payment', category: 'cash', amount: -cash, notes: cashNote });
    }
    if (transfer > 0) {
      const transferNote = `[BANK:${selectedBank || 'SCB'}]${paymentTime ? ` โอนเวลา: ${paymentTime.replace('T', ' ')}` : ''}${txTimeTag}${shiftLocTag}${roomLocTag}`;
      paymentInserts.push({ shift_id: activeShift.id, staff_name: actorName, room_id: room.id, booking_id: room.booking_id, transaction_type: 'payment', category: 'transfer', amount: -transfer, notes: transferNote });
    }
    if (credit > 0) {
      const creditNote = `${paymentTime ? `รูดบัตรเวลา: ${paymentTime.replace('T', ' ')}` : ''}${txTimeTag}${shiftLocTag}${roomLocTag}`.trim() || undefined;
      paymentInserts.push({ shift_id: activeShift.id, staff_name: actorName, room_id: room.id, booking_id: room.booking_id, transaction_type: 'payment', category: 'credit_card', amount: -credit, notes: creditNote });
    }
    
    if (paymentInserts.length > 0) {
      await supabase.from('ledger_transactions').insert(paymentInserts);
      
      const totalNewPayment = cash + transfer + credit;
      const { data: booking } = await supabase.from('bookings').select('unpaid_balance').eq('id', room.booking_id).single();
      if (booking) {
        const newBalance = (booking.unpaid_balance || 0) - (totalNewPayment - newExtrasTotal);
        await supabase.from('bookings').update({ unpaid_balance: newBalance }).eq('id', room.booking_id);
      }
      setDailyExtras(prev => prev.map(e => ({...e, isSaved: true})));
    }
    
    
    // บันทึกหมายเหตุการจอง (หากมีการเพิ่ม/แก้ไขในสถานะจอง)
    if ((bookingMeta.bookingNote || '') !== bookingNote.trim()) {
      const updatedMetaNote: BookingMeta = { ...bookingMeta, bookingNote: bookingNote.trim() || undefined };
      await supabase.from('system_settings').upsert({ key: `booking_meta_${room.booking_id}`, value: updatedMetaNote }, { onConflict: 'key' });
      setBookingMeta(updatedMetaNote);
    }

    setPayCash('');
    setPayTransfer('');
    setPayCredit('');
    setPaymentTime('');
    setDailyExtras([]); // clear extras after save
    setLoading(false);
    submitLockRef.current = false;

    onUpdate();
  };

  useEffect(() => {
    if (room.booking_id) {
      Promise.all([
        supabase.from('ledger_transactions').select('id, category, amount, created_at, staff_name, notes, transaction_type, shift_id').eq('booking_id', room.booking_id).order('created_at', { ascending: true }),
        supabase.from('booking_daily_rates').select('target_date, amount, is_manual_override').eq('booking_id', room.booking_id).order('target_date', { ascending: true }),
        supabase.from('booking_daily_extras').select('*').eq('booking_id', room.booking_id).order('target_date', { ascending: true }),
        supabase.from('bookings').select('guest_name, guest_phone, check_in_time, check_out_time, actual_price, guest_count, staff_name').eq('id', room.booking_id).maybeSingle(),
        supabase.from('system_settings').select('value').eq('key', `booking_meta_${room.booking_id}`).maybeSingle()
      ]).then(([txRes, ratesRes, extrasRes, bookingRes, metaRes]) => {
        const data = txRes.data || [];
        const ratesData = ratesRes.data || [];
        const extrasData = extrasRes.data || [];
        const bRow = bookingRes.data;
        const meta: BookingMeta = (metaRes.data?.value as BookingMeta) || {};

        setBookingMeta(meta);
        if (meta.bookingNote !== undefined) {
          setBookingNote(meta.bookingNote);
        }
        setSavedDailyRates(ratesData);

        if (bRow?.staff_name) {
          setStaffName(bRow.staff_name);
        }

        const rawPayments = data.filter(d => d.transaction_type === 'payment' && !d.category.includes('Voided'));
        const changeRefunds = data.filter(d => d.category.includes('คืนเงินทอน') && !d.category.includes('Voided') && Number(d.amount) < 0);
        setPastPayments([...rawPayments, ...changeRefunds]);
        
        // Check if active key deposit charge exists
        const activeDeposits = data.filter(d => !d.category.includes('Voided') && Number(d.amount) > 0 && (d.transaction_type === 'deposit' || d.category === 'ค่ามัดจำกุญแจ' || d.category === 'key_deposit'));
        const keyDepositTx = activeDeposits.length > 0 ? activeDeposits[activeDeposits.length - 1] : null;
        let initDepEnabled = false;
        let initDepAmt = 0;
        if (keyDepositTx) {
          initDepEnabled = true;
          initDepAmt = Number(keyDepositTx.amount);
          setKeyDepositEnabled(true); setInitialKeyDepositStatus(true);
          setExistingDepositTx({ id: keyDepositTx.id, amount: initDepAmt });
          if (initDepAmt > 0) setKeyDepositAmount(initDepAmt);
        } else {
          setKeyDepositEnabled(false); setInitialKeyDepositStatus(false);
          setExistingDepositTx(null);
        }
        
        // Load existing extra charges from booking_daily_extras (per-night) + ledger_transactions (one-time)
        const stayDates = ratesData.length > 0
          ? ratesData.map(r => r.target_date)
          : Array.from(new Set(extrasData.map((e: any) => e.target_date)));

        const groupedByCat: Record<string, any[]> = {};
        extrasData.forEach((row: any) => {
          const baseName = String(row.category || '').replace(' (Voided)', '').trim();
          if (!baseName) return;
          if (!groupedByCat[baseName]) groupedByCat[baseName] = [];
          groupedByCat[baseName].push(row);
        });

        const reconstructedPerNightExtras: any[] = Object.entries(groupedByCat).map(([baseName, rows]) => {
          const matchedSetting = extraSettings.find(s => s.name === baseName);
          const firstRowAmt = Number(rows[0]?.amount || 0);
          const qtyMatch = rows[0]?.description?.match(/x(\d+)/);
          const firstRowQty = qtyMatch ? Math.max(1, Number(qtyMatch[1])) : 1;
          const unitPrice = matchedSetting ? Number(matchedSetting.price) : Math.round(firstRowAmt / firstRowQty);

          const allDates = stayDates.length > 0 ? stayDates : Array.from(new Set(rows.map(r => r.target_date)));
          const dailySchedule = allDates.map(d => {
            const r = rows.find(row => row.target_date === d);
            if (!r) {
              return { date: d, enabled: false, qty: 1, isSaved: true, isVoided: false };
            }
            const isVoid = String(r.category || '').includes('(Voided)');
            const rQtyMatch = r.description?.match(/x(\d+)/);
            const rQty = rQtyMatch ? Math.max(1, Number(rQtyMatch[1])) : (unitPrice > 0 ? Math.max(1, Math.round(Number(r.amount) / unitPrice)) : 1);
            return {
              date: d,
              enabled: !isVoid,
              qty: rQty,
              dbId: r.id,
              isSaved: true,
              isVoided: isVoid,
              voidNote: r.description
            };
          });

          const savedTotal = dailySchedule.reduce((s, d) => (!d.enabled || d.isVoided) ? s : s + unitPrice * d.qty, 0);
          return {
            id: `daily_ext_${baseName}`,
            name: baseName,
            price: unitPrice,
            qty: 1,
            isPerNight: true,
            dailySchedule,
            savedAmount: savedTotal,
            isSaved: true
          };
        });

        const perNightCategorySet = new Set(Object.keys(groupedByCat));
        const allowedExtraNames = extraSettings.map(s => s.name);
        const existingOneTimeExtras = data.filter(d => 
          d.transaction_type === 'revenue' && 
          !d.category.includes('(Voided)') &&
          !perNightCategorySet.has(d.category.trim()) &&
          (allowedExtraNames.includes(d.category) || (!['room_charge', 'ค่าห้องพัก', 'ค่ามัดจำกุญแจ', 'key_deposit', 'early_in_fee', 'late_out_fee'].includes(d.category) && !d.category.includes('ค่าห้องพัก') && !d.category.includes('ออกช้า')))
        ).map(d => ({
          id: d.id,
          name: d.category,
          price: d.amount,
          qty: 1,
          isPerNight: !!d.notes?.includes('คืน'),
          savedAmount: d.amount,
          isSaved: true
        }));

        const allLoadedExtras = [...reconstructedPerNightExtras, ...existingOneTimeExtras];
        if (allLoadedExtras.length > 0) {
          setDailyExtras(allLoadedExtras);
        }

        const resolvedStayType: 'overnight' | 'short_stay' = meta.targetPrices?.stayType || (room.stay_type === 'short_stay' ? 'short_stay' : 'overnight');
        setActiveTab(resolvedStayType);

        let resolvedNights = Number(nights) || 1;
        let resolvedHours = Number(hours) || 3;
        if (resolvedStayType === 'short_stay' && bRow?.check_in_time && bRow?.check_out_time) {
          const diffHours = Math.max(1, Math.round((new Date(bRow.check_out_time).getTime() - new Date(bRow.check_in_time).getTime()) / (1000 * 60 * 60)));
          resolvedHours = diffHours;
          setHours(diffHours);
        } else if (ratesData.length > 0) {
          resolvedNights = ratesData.length;
          setNights(resolvedNights);
        } else if (bRow?.check_in_time && bRow?.check_out_time) {
          const diffDays = Math.round((new Date(bRow.check_out_time).getTime() - new Date(bRow.check_in_time).getTime()) / (1000 * 60 * 60 * 24));
          if (diffDays >= 0) {
            resolvedNights = diffDays;
            setNights(diffDays);
          }
        }

        const resolvedPhone = bRow?.guest_phone ?? room.guest_phone ?? '';
        const rawResolvedName = bRow?.guest_name ?? room.guest_name ?? '';
        const resolvedName = rawResolvedName === 'ไม่ระบุชื่อ' ? '' : rawResolvedName;
        const resolvedPrice = bRow?.actual_price !== undefined && bRow?.actual_price !== null ? Number(bRow.actual_price) : Number(room.actual_price || 0);
        if (!resolvedPhone) setSkipPhone(true);
        if (bRow?.guest_phone !== undefined) setGuestPhone(resolvedPhone);
        if (bRow?.guest_name !== undefined) setGuestName(resolvedName);
        if (bRow?.actual_price !== undefined && bRow?.actual_price !== null) setActualPrice(resolvedPrice);

        const dailyMap: Record<string, number> = {};
        ratesData.forEach(r => { dailyMap[r.target_date] = Number(r.amount); });

        setInitialSnapshot({
          guestPhone: resolvedPhone,
          guestName: resolvedName,
          stayType: resolvedStayType,
          nights: resolvedNights,
          hours: resolvedHours,
          actualPrice: resolvedPrice,
          dailyRates: dailyMap,
          keyDepositEnabled: initDepEnabled,
          keyDepositAmount: initDepAmt
        });
      });
    } else {
      setKeyDepositEnabled(true); setInitialKeyDepositStatus(true);
    }
  }, [room.booking_id]);

  const handleCheckInReserved = async (customerSig?: string | null) => {
    if (!ensureShiftWritable()) return; // ล็อกกะข้ามวัน (เลย 06:30 น. ต้องปิดกะก่อน)
    if (isCrossLocation) {
      alert(`ขณะนี้คุณเปิดกะอยู่ที่ "${shiftLocation}" ไม่สามารถกด Check-in เข้าพักห้องของ "${roomLocation}" ข้ามสถานที่ได้\n\nกรุณาให้หน้างาน "${roomLocation}" เป็นผู้กด Check-in เมื่อลูกค้าไปถึง (หรือสลับกะไปยัง "${roomLocation}" หากเปิดกะไว้แล้ว)`);
      return;
    }
    if (!room.booking_id) {
      alert('ไม่พบข้อมูลการจอง');
      return;
    }
    setLoading(true);

    // บันทึกลายเซ็นลูกค้าลงใน booking_meta (ถ้ามี)
    if (customerSig) {
      const updatedMeta: BookingMeta = {
        ...bookingMeta,
        guestSignature: customerSig,
        guestSignedAt: new Date().toISOString(),
      };
      await supabase.from('system_settings').upsert({
        key: `booking_meta_${room.booking_id}`,
        value: updatedMeta,
      }, { onConflict: 'key' });
      setBookingMeta(updatedMeta);
    }

    // ตรวจสอบการชำระเงินเต็มจำนวนสำหรับห้องที่จองไว้
    if (isReservedUnderpaid) {
      alert(`⚠️ ไม่สามารถเช็คอินได้: ยังมียอดค้างชำระ ฿${reservedShortage.toLocaleString()}\n\nกรุณาเลือกช่องทางชำระเงินและเรียกเก็บเงินส่วนที่ค้างชำระให้ครบถ้วนก่อนทำการเช็คอิน`);
      setLoading(false);
      focusPaymentInput();
      return;
    }

    const cash = Number(payCash) || 0;
    const transfer = Number(payTransfer) || 0;
    const credit = Number(payCredit) || 0;
    const hasUnsavedExtras = dailyExtras.some(e => !e.isSaved || e.isModified);
    const keyDepChanged =
      keyDepositEnabled !== initialKeyDepositStatus ||
      (keyDepositEnabled && Number(keyDepositAmount || 0) !== Number(existingDepositTx?.amount || 0));

    if (cash > 0 || transfer > 0 || credit > 0 || hasUnsavedExtras || extrasManagerUnlocked || keyDepChanged || (!isSplitPayment && remainingBalance > 0)) {
      await handleAdditionalPayment();
    }

    // 1. Update Booking Status
    const { error: bookingError } = await supabase
      .from('bookings')
      .update({ status: 'checked_in', actual_check_in_time: getNow().toISOString() })
      .eq('id', room.booking_id);

    // 2. Update Rooms Table (To activate IoT)
    if (!bookingError) {
      await supabase
        .from('rooms')
        .update({
          status: 'occupied',
          stay_type: 'overnight',
          check_in_time: getNow().toISOString(), // actual check-in time instead of booked time
          check_out_time: room.check_out_time, // original checkout time
          guest_count: room.guest_count,
          current_status: `มีแขก (ค้างคืน)`,
          actual_price: room.actual_price,
          staff_name: room.staff_name || null
        })
        .eq('id', room.id);

      // กรณีมีห้องร่วมกลุ่มที่จองไว้ในสถานที่เดียวกัน ให้ถามเพื่อเช็คอินพร้อมกันได้ทันที
      if (activeGroupInfo && activeGroupInfo.rooms.length > 1) {
        const otherReservedSameLoc = activeGroupInfo.rooms.filter(gr => {
          if (gr.bookingId === room.booking_id) return false;
          const rObj = allRooms.find(ar => ar.id === gr.roomId);
          return rObj && rObj.status === 'reserved' && (!shiftLocation || !rObj.location || rObj.location === shiftLocation);
        });
        if (otherReservedSameLoc.length > 0) {
          const confirmGroupIn = window.confirm(
            `👑 ห้องนี้อยู่ในกลุ่มเดียวกับห้อง ${otherReservedSameLoc.map(r => r.roomNo).join(', ')} (ที่ยังรอเช็คอินอยู่)\n\nต้องการกด Check-in เข้าพักพร้อมกันทั้งกลุ่มเลยหรือไม่?`
          );
          if (confirmGroupIn) {
            const nowIsoStr = getNow().toISOString();
            for (const gr of otherReservedSameLoc) {
              const rObj = allRooms.find(ar => ar.id === gr.roomId);
              await supabase.from('bookings').update({ status: 'checked_in', actual_check_in_time: nowIsoStr }).eq('id', gr.bookingId);
              await supabase.from('rooms').update({
                status: 'occupied',
                stay_type: 'overnight',
                check_in_time: nowIsoStr,
                check_out_time: rObj?.check_out_time || room.check_out_time,
                guest_count: rObj?.guest_count || 2,
                current_status: 'มีแขก (ค้างคืน)',
                actual_price: rObj?.actual_price ?? null,
                staff_name: rObj?.staff_name || room.staff_name || null
              }).eq('id', gr.roomId);
            }
          }
        }
      }

      await logActivity({
        category: 'checkin',
        action: 'checkin',
        staffName: actorName,
        shiftName: activeShift?.staff_name || null,
        roomNo: room.room_no,
        target: `ห้อง ${room.room_no} (${guestName.trim() || room.guest_name || 'ไม่ระบุชื่อ'})`,
        details: `เช็คอินจากรายการจองล่วงหน้า ห้อง ${room.room_no}`
      });
    }
    
    setLoading(false);
    onClose();
  };

  
  const handleVerifyVoidPin = async () => {
    if (!voidPin) return;
    setLoading(true);
    setVoidError('');
    const { data: staffData, error } = await supabase.from('staff').select('role').eq('pin', voidPin).single();
    setLoading(false);
    if (error || !staffData || (staffData.role !== 'admin' && staffData.role !== 'manager')) {
      setVoidError('รหัส PIN ไม่ถูกต้อง หรือไม่มีสิทธิ์ (ต้องเป็น Admin/Manager)');
      return;
    }
    // Success
    setShowVoidPinPrompt(false);
    setVoidPin('');
    setShowVoidPanel(true);
  };

  const handleExecuteVoid = async () => {
    if (!ensureShiftWritable()) return; // ล็อกกะข้ามวัน (เลย 06:30 น. ต้องปิดกะก่อน)
    if (!voidReason.trim()) {
      setVoidError('กรุณาระบุสาเหตุการยกเลิก');
      return;
    }
    setLoading(true);
    const refundAmt = Number(voidRefundAmount) || 0;
    const nowIso = getNow().toISOString();

    // 1. ยกเลิกรายการรายได้และมัดจำเดิม (คงรายการรับเงินเดิมไว้เพื่อไม่ให้ยอดลิ้นชักกะก่อนหน้าหรือวันก่อนหน้าเพี้ยน)
    const { data: txs } = await supabase.from('ledger_transactions').select('*').eq('booking_id', room.booking_id);

    if (txs) {
      let totalPayments = 0;
      for (const tx of txs) {
        if (tx.category.includes('(Voided)')) continue;
        if (tx.transaction_type === 'payment' && Number(tx.amount) < 0) {
          totalPayments += Math.abs(Number(tx.amount));
        } else if (tx.category.includes('คืนเงินทอน') && Number(tx.amount) < 0) {
          totalPayments -= Math.abs(Number(tx.amount));
        } else {
          await supabase.from('ledger_transactions').update({ category: tx.category + ' (Voided)' }).eq('id', tx.id);
        }
      }
      totalPayments = Math.max(0, totalPayments);

      // ลบตารางราคารายคืนและบริการเสริมรายคืนของบิลที่ยกเลิก เพื่อไม่ให้ถูกรับรู้เป็นรายได้ในรายงานประจำวัน
      if (room.booking_id) {
        await supabase.from('booking_daily_rates').delete().eq('booking_id', room.booking_id);
        await supabase.from('booking_daily_extras').delete().eq('booking_id', room.booking_id);
      }

      const penalty = Math.max(0, totalPayments - refundAmt);
      const effectiveRefund = Math.min(totalPayments, Math.max(0, refundAmt));
      const newRows: any[] = [];

      if (effectiveRefund > 0 && activeShift) {
        newRows.push({
          shift_id: activeShift.id === 'dummy-shift-id' ? null : activeShift.id,
          staff_name: actorName,
          room_id: room.id,
          booking_id: room.booking_id,
          transaction_type: 'deposit',
          category: 'คืนเงินทอน (ยกเลิกห้องพัก)',
          amount: -effectiveRefund,
          notes: `คืนเงินสดจากการยกเลิกห้องพัก (${voidReason.trim()})`
        });
      }

      if (penalty > 0 && activeShift) {
        newRows.push({
          shift_id: activeShift.id === 'dummy-shift-id' ? null : activeShift.id,
          staff_name: actorName,
          room_id: room.id,
          booking_id: room.booking_id,
          transaction_type: 'revenue',
          category: 'รายได้ค่าปรับยกเลิกห้อง',
          amount: penalty,
          notes: `ค่าปรับยกเลิกห้องพัก (${voidReason.trim()})`
        });
      }

      if (newRows.length > 0) {
        await supabase.from('ledger_transactions').insert(newRows);
      }
    }

    // 2. บันทึกเวลาที่ยกเลิกลงใน booking_meta เพื่อให้รายงานประจำวันคำนวณย้อนหลังได้ถูกต้อง
    if (room.booking_id) {
      const updatedMeta: BookingMeta = { ...bookingMeta, cancelledAt: nowIso } as any;
      await supabase.from('system_settings').upsert({
        key: `booking_meta_${room.booking_id}`,
        value: updatedMeta
      }, { onConflict: 'key' });
    }

    // 3. Update Booking status
    await supabase.from('bookings').update({ 
      status: 'cancelled', 
      check_out_time: nowIso, 
      remarks: 'Void Reason: ' + voidReason 
    }).eq('id', room.booking_id);
    
    // 4. Update Room status
    await supabase.from('rooms').update({ 
      status: voidRoomStatus,
      current_status: voidRoomStatus === 'available' ? 'ว่าง' : 'รอทำความสะอาด',
      stay_type: null,
      check_in_time: null,
      check_out_time: null,
      guest_count: 0,
      actual_price: null,
      staff_name: null,
      booking_id: null
    }).eq('id', room.id);
    
    await logActivity({
      category: 'checkin',
      action: 'cancel',
      staffName: actorName,
      shiftName: activeShift?.staff_name || null,
      roomNo: room.room_no,
      target: `ห้อง ${room.room_no}`,
      details: `ยกเลิกการเข้าพัก/การจอง (Void) ห้อง ${room.room_no} คืนเงิน ฿${refundAmt.toLocaleString()} (สาเหตุ: ${voidReason.trim()})`
    });
    setLoading(false);
    onUpdate();
    onClose();
  };


  const handleCheckOut = async (skipBalanceCheck: boolean = false) => {
    if (!ensureShiftWritable()) return; // ล็อกกะข้ามวัน (เลย 06:30 น. ต้องปิดกะก่อน)
    const isCancelling = room.status === 'reserved';

    // กรณีกดยกเลิกห้องที่จองไว้ (reserved) แต่มีการรับเงินมัดจำการจองไว้แล้ว -> ให้ผ่านหน้าต่างยืนยันคืนเงิน/หักค่าปรับเพื่อความถูกต้องของบัญชี
    if (isCancelling && totalPaid > 0) {
      setVoidRefundAmount(totalPaid);
      setVoidRoomStatus('available');
      setVoidReason('ลูกค้ายกเลิกการจอง');
      setVoidError('');
      setShowVoidPanel(true);
      return;
    }

    if (!isCancelling && !skipBalanceCheck && room.unpaid_balance && room.unpaid_balance > 0) {
      if (activeShift?.staff_role === 'staff') {
        const confirmBypass = window.confirm(`ลูกค้ามียอดค้างชำระ ${room.unpaid_balance.toLocaleString()} บาท\n\n(โหมดทดลองใช้งาน) ระบบอนุญาตให้ข้ามการชำระเงินชั่วคราว คุณต้องการเช็คเอาต์เลยหรือไม่?`);
        if (!confirmBypass) return;
      } else {
        alert(`ลูกค้ามียอดค้างชำระ ${room.unpaid_balance.toLocaleString()} บาท กรุณากด "จัดการบิล / ชำระเงิน" เพื่อรับชำระให้ครบก่อน Check-out`);
        return;
      }
    }
    
    setLoading(true);

    // 1. อัปเดตตาราง Rooms (เคลียร์ห้อง)
    if (dateOffset === 0) {
      await supabase
        .from('rooms')
        .update({
          status: isCancelling ? 'available' : 'dirty',
          stay_type: null,
          check_in_time: null,
          check_out_time: null,
          guest_count: 0,
          actual_price: null,
          staff_name: null,
          current_status: isCancelling ? 'ว่าง' : 'รอทำความสะอาด'
        })
        .eq('id', room.id);
      if (!isCancelling) {
        // บันทึกเวลาเริ่มรอทำความสะอาด (dirty_at) เพื่อคำนวณเวลารอแม่บ้าน (ไม่บล็อกหากยังไม่มีคอลัมน์)
        supabase.from('rooms').update({ dirty_at: new Date().toISOString() }).eq('id', room.id).then(() => {});
      }
    }

    // 2. อัปเดตตาราง Bookings (ตั้งสถานะเป็น checked_out หรือ cancelled ถ้าเป็นอนาคตหรือการยกเลิก)
    const startOfDay = new Date(displayDate.getFullYear(), displayDate.getMonth(), displayDate.getDate(), 0, 0, 0);
    const endOfDay = new Date(displayDate.getFullYear(), displayDate.getMonth(), displayDate.getDate(), 23, 59, 59);
    
    const isCheckout = !isCancelling && dateOffset <= 0;
    const nowIso = getNow().toISOString();
    const bookingUpdate: any = {
      status: isCheckout ? 'checked_out' : 'cancelled',
    };
    if (isCheckout) {
      bookingUpdate.actual_check_out_time = nowIso;
    }

    if (room.booking_id) {
      if (isCancelling) {
        await supabase.from('booking_daily_rates').delete().eq('booking_id', room.booking_id);
        await supabase.from('booking_daily_extras').delete().eq('booking_id', room.booking_id);
        const { data: revTxs } = await supabase.from('ledger_transactions').select('id, category').eq('booking_id', room.booking_id);
        for (const t of revTxs || []) {
          if (!String(t.category || '').includes('(Voided)')) {
            await supabase.from('ledger_transactions').update({ category: `${t.category} (Voided)` }).eq('id', t.id);
          }
        }
        const updatedMeta: BookingMeta = { ...bookingMeta, cancelledAt: nowIso } as any;
        await supabase.from('system_settings').upsert({ key: `booking_meta_${room.booking_id}`, value: updatedMeta }, { onConflict: 'key' });
      }
      await supabase.from('bookings').update(bookingUpdate).eq('id', room.booking_id);
    }
    await supabase
      .from('bookings')
      .update(bookingUpdate)
      .eq('room_id', room.id)
      .eq('status', isCheckout ? 'checked_in' : 'reserved')
      .lte('check_in_time', endOfDay.toISOString())
      .gt('check_out_time', startOfDay.toISOString());

    setLoading(false);
    onUpdate();
  };

  const handleGroupCheckOutAll = async () => {
    if (!ensureShiftWritable()) return;
    if (!activeGroupInfo || activeGroupInfo.rooms.length <= 1) {
      setShowCheckoutSummary(true);
      return;
    }
    const occupiedGroupMembers = activeGroupInfo.rooms.filter(gr => {
      if (gr.roomId === room.id) return room.status === 'occupied';
      const rObj = allRooms.find(ar => ar.id === gr.roomId);
      return rObj && rObj.status === 'occupied';
    });
    if (occupiedGroupMembers.length === 0) return;

    const roomListStr = occupiedGroupMembers.map(r => r.roomNo).join(', ');
    if ((room.unpaid_balance || 0) > 0) {
      if (activeShift?.staff_role === 'staff') {
        const confirmBypass = window.confirm(
          `กลุ่มห้อง (${roomListStr}) มียอดค้างชำระรวม ฿${Number(room.unpaid_balance || 0).toLocaleString()}\n\n(โหมดทดลองใช้งาน) ต้องการเช็คเอาท์ทั้งกลุ่มเลยหรือไม่?`
        );
        if (!confirmBypass) return;
      } else {
        alert(`กลุ่มห้อง (${roomListStr}) มียอดค้างชำระรวม ฿${Number(room.unpaid_balance || 0).toLocaleString()} กรุณารับชำระให้ครบก่อน Check-out`);
        return;
      }
    }

    setLoading(true);
    try {
      const bIds = occupiedGroupMembers.map(m => m.bookingId).filter(Boolean);
      const { data: grpTxs } = await supabase
        .from('ledger_transactions')
        .select('id, booking_id, room_id, category, amount, transaction_type')
        .in('booking_id', bIds);

      // คำนวณมัดจำกุญแจที่ถือไว้ของแต่ละห้องในกลุ่มที่กำลังเช็คเอาท์
      const refundRowsToInsert: any[] = [];
      let totalGroupDepositToRefund = 0;
      const shiftLocTag = shiftLocation ? ` [SHIFT_LOC:${shiftLocation}]` : '';

      for (const m of occupiedGroupMembers) {
        const mTxs = (grpTxs || []).filter(t => t.booking_id === m.bookingId && !String(t.category || '').includes('Voided'));
        const depCharged = mTxs
          .filter(t => Number(t.amount) > 0 && (t.transaction_type === 'deposit' || String(t.category || '').includes('ค่ามัดจำกุญแจ')))
          .reduce((s, t) => s + Number(t.amount), 0);
        const depRefunded = mTxs
          .filter(t => Number(t.amount) < 0 && String(t.category || '').includes('คืนมัดจำกุญแจ'))
          .reduce((s, t) => s + Math.abs(Number(t.amount)), 0);
        const heldRem = Math.max(0, depCharged - depRefunded);
        if (heldRem > 0 && activeShift) {
          totalGroupDepositToRefund += heldRem;
          const rLocTag = m.location ? ` [ROOM_LOC:${m.location}]` : '';
          refundRowsToInsert.push({
            shift_id: activeShift.id === 'dummy-shift-id' ? null : activeShift.id,
            staff_name: actorName,
            room_id: m.roomId,
            booking_id: m.bookingId,
            transaction_type: 'deposit',
            category: 'คืนมัดจำกุญแจ',
            amount: -heldRem,
            notes: `คืนมัดจำกุญแจ (เช็คเอาท์พร้อมกันทั้งกลุ่ม ห้อง ${roomListStr})${shiftLocTag}${rLocTag}`
          });
        }
      }

      if (totalGroupDepositToRefund > 0) {
        const confirmRefund = window.confirm(
          `👑 ยืนยัน Check-out พร้อมกันทั้งกลุ่ม (${occupiedGroupMembers.length} ห้อง: ห้อง ${roomListStr})\n\n🔑 มียอดเงินมัดจำกุญแจรวมทั้งกลุ่ม ฿${totalGroupDepositToRefund.toLocaleString()} บาท\nกด "ตกลง (OK)" เพื่อบันทึกคืนเงินสดมัดจำกุญแจให้ลูกค้า และเช็คเอาท์ทุกห้องทันที`
        );
        if (!confirmRefund) {
          setLoading(false);
          return;
        }
        if (refundRowsToInsert.length > 0) {
          await supabase.from('ledger_transactions').insert(refundRowsToInsert);
        }
      } else {
        const confirmCo = window.confirm(
          `👑 ยืนยัน Check-out พร้อมกันทั้งกลุ่ม (${occupiedGroupMembers.length} ห้อง: ห้อง ${roomListStr}) หรือไม่?`
        );
        if (!confirmCo) {
          setLoading(false);
          return;
        }
      }

      const nowIso = getNow().toISOString();
      for (const m of occupiedGroupMembers) {
        if (dateOffset === 0) {
          await supabase
            .from('rooms')
            .update({
              status: 'dirty',
              stay_type: null,
              check_in_time: null,
              check_out_time: null,
              guest_count: 0,
              actual_price: null,
              staff_name: null,
              current_status: 'รอทำความสะอาด'
            })
            .eq('id', m.roomId);
          supabase.from('rooms').update({ dirty_at: nowIso }).eq('id', m.roomId).then(() => {});
        }
        await supabase
          .from('bookings')
          .update({
            status: 'checked_out',
            actual_check_out_time: nowIso
          })
          .eq('id', m.bookingId);
      }

      await logActivity({
        category: 'checkin',
        action: 'checkout',
        staffName: actorName,
        shiftName: activeShift?.staff_name || null,
        roomNo: room.room_no,
        target: `กลุ่มห้อง ${roomListStr}`,
        details: `เช็คเอาท์พร้อมกันทั้งกลุ่ม (${occupiedGroupMembers.length} ห้อง: ห้อง ${roomListStr})${totalGroupDepositToRefund > 0 ? ` • คืนมัดจำกุญแจรวม ฿${totalGroupDepositToRefund.toLocaleString()}` : ''}`
      });

      await refreshShift();
      onUpdate();
      onClose();
    } finally {
      setLoading(false);
    }
  };

  const fetchAvailableRooms = async () => {
    setLoading(true);
    
    // 1. Fetch system_settings for location order
    const { data: settingsData } = await supabase
      .from("system_settings")
      .select("value")
      .eq("key", "locations_order")
      .single();

    const savedOrder = settingsData?.value as string[] || [];

    // 2. Fetch available rooms
    const { data: roomsData } = await supabase
      .from('rooms')
      .select('id, room_no, price_night, price_temp, location, sort_order')
      .eq('status', 'available');
    
    if (roomsData) {
      // 3. Sort rooms based on location order then room sort_order
      const sortedRooms = roomsData.sort((a, b) => {
        const locA = a.location || "ไม่มีสถานที่";
        const locB = b.location || "ไม่มีสถานที่";
        
        let locIndexA = savedOrder.indexOf(locA);
        let locIndexB = savedOrder.indexOf(locB);
        
        // If location is not in savedOrder, put it at the end
        if (locIndexA === -1) locIndexA = 9999;
        if (locIndexB === -1) locIndexB = 9999;

        if (locIndexA !== locIndexB) {
          return locIndexA - locIndexB;
        }
        
        // Same location, sort by sort_order
        return (a.sort_order || 0) - (b.sort_order || 0);
      });

      setAvailableRooms(sortedRooms);
      if (sortedRooms.length > 0) setTargetRoomId(sortedRooms[0].id);
    }
    setLoading(false);
  };

  const fetchAvailableRoomsForDate = async (inDateStr: string, outDateStr: string) => {
    setLoading(true);
    const inDate = new Date(inDateStr);
    const outDate = new Date(outDateStr);
    
    const { data: settingsData } = await supabase.from("system_settings").select("value").eq("key", "locations_order").single();
    const savedOrder = settingsData?.value as string[] || [];

    const { data: roomsData } = await supabase.from('rooms').select('id, room_no, price_night, price_temp, location, sort_order');
    
    const { data: overlappingBookings } = await supabase.from('bookings')
      .select('room_id, id')
      .neq('status', 'cancelled')
      .lt('check_in_time', outDate.toISOString())
      .gt('check_out_time', inDate.toISOString());

    if (roomsData) {
      const bookedRoomIds = (overlappingBookings || []).filter(b => b.id !== room.booking_id).map(b => b.room_id);
      
      const available = roomsData.filter(r => !bookedRoomIds.includes(r.id));
      
      const sortedRooms = available.sort((a, b) => {
        const locA = a.location || "ไม่มีสถานที่";
        const locB = b.location || "ไม่มีสถานที่";
        let locIndexA = savedOrder.indexOf(locA);
        let locIndexB = savedOrder.indexOf(locB);
        if (locIndexA === -1) locIndexA = 9999;
        if (locIndexB === -1) locIndexB = 9999;
        if (locIndexA !== locIndexB) return locIndexA - locIndexB;
        return (a.sort_order || 999) - (b.sort_order || 999);
      });

      setAvailableRoomsForReschedule(sortedRooms);
      if (sortedRooms.length > 0) {
        const currentRoomAvailable = sortedRooms.find(r => r.id === room.id);
        setRescheduleTargetRoomId(currentRoomAvailable ? currentRoomAvailable.id : sortedRooms[0].id);
      } else {
        setRescheduleTargetRoomId('');
      }
    }
    setLoading(false);
  };

  const handleCheckInChange = (newDateStr: string) => {
    if (!newDateStr) return;
    const oldIn = new Date(rescheduleCheckIn);
    const newIn = new Date(newDateStr);
    
    if (!isNaN(oldIn.getTime()) && rescheduleCheckOut) {
      const outDate = new Date(rescheduleCheckOut);
      const diffMs = newIn.getTime() - oldIn.getTime();
      outDate.setTime(outDate.getTime() + diffMs);
      
      const yyyy = outDate.getFullYear();
      const mm = String(outDate.getMonth() + 1).padStart(2, '0');
      const dd = String(outDate.getDate()).padStart(2, '0');
      setRescheduleCheckOut(`${yyyy}-${mm}-${dd}`);
    }
    setRescheduleCheckIn(newDateStr);
  };

  useEffect(() => {
    if (isReschedulingBooking && rescheduleCheckIn && rescheduleCheckOut) {
      fetchAvailableRoomsForDate(rescheduleCheckIn, rescheduleCheckOut);
    }
  }, [rescheduleCheckIn, rescheduleCheckOut, isReschedulingBooking]);

  const handleRescheduleBooking = async () => {
    if (!ensureShiftWritable()) return; // ล็อกกะข้ามวัน (เลย 06:30 น. ต้องปิดกะก่อน)
    if (!room.booking_id) {
      alert("ไม่พบรหัสการจอง");
      return;
    }
    if (!rescheduleCheckIn || !rescheduleCheckOut) {
      alert("กรุณาเลือกวันที่เช็คอินและเช็คเอาท์");
      return;
    }
    setLoading(true);

    const targetRoom = availableRoomsForReschedule.find(r => r.id === rescheduleTargetRoomId);
    if (!targetRoom) {
      setLoading(false);
      return;
    }

    const newCheckInDate = new Date(rescheduleCheckIn);
    newCheckInDate.setHours(14, 0, 0, 0);
    const newCheckOutDate = new Date(rescheduleCheckOut);
    newCheckOutDate.setHours(12, 0, 0, 0);
    const newNightsCount = Math.max(1, Math.round((newCheckOutDate.getTime() - newCheckInDate.getTime()) / (1000 * 60 * 60 * 24)));

    let newActualPrice = room.actual_price;
    if (priceDecision === 'update') {
      newActualPrice = room.stay_type === 'overnight' ? Number(targetRoom.price_night || 0) * newNightsCount : targetRoom.price_temp;
    }

    const { error: updateError } = await supabase
      .from('bookings')
      .update({
        room_id: targetRoom.id,
        check_in_time: newCheckInDate.toISOString(),
        check_out_time: newCheckOutDate.toISOString(),
        actual_price: newActualPrice
      })
      .eq('id', room.booking_id);

    if (!updateError) {
      // อัปเดต room_id ใน ledger_transactions
      await supabase
        .from('ledger_transactions')
        .update({ room_id: targetRoom.id })
        .eq('booking_id', room.booking_id);

      // อัปเดตตาราง booking_daily_rates และ booking_daily_extras ให้ตรงกับวันที่เข้าพักใหม่
      const { data: oldRates } = await supabase
        .from('booking_daily_rates')
        .select('*')
        .eq('booking_id', room.booking_id)
        .order('target_date', { ascending: true });

      if (oldRates && oldRates.length > 0) {
        const oldFirstDate = new Date(oldRates[0].target_date);
        const diffDays = Math.round((new Date(rescheduleCheckIn).getTime() - oldFirstDate.getTime()) / (1000 * 60 * 60 * 24));
        await supabase.from('booking_daily_rates').delete().eq('booking_id', room.booking_id);
        const newRateInserts = Array.from({ length: newNightsCount }, (_, idx) => {
          const d = new Date(rescheduleCheckIn);
          d.setDate(d.getDate() + idx);
          const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
          const prevRate = oldRates[idx] || oldRates[oldRates.length - 1];
          const nightAmt = priceDecision === 'update' ? Number(targetRoom.price_night || 0) : Number(prevRate?.amount || targetRoom.price_night || 0);
          return {
            booking_id: room.booking_id,
            target_date: dateStr,
            amount: nightAmt,
            original_rate_plan_id: prevRate?.original_rate_plan_id || null,
            is_manual_override: Boolean(prevRate?.is_manual_override)
          };
        });
        await supabase.from('booking_daily_rates').insert(newRateInserts);

        if (priceDecision === 'update') {
          await supabase
            .from('ledger_transactions')
            .update({ amount: Number(targetRoom.price_night || 0) })
            .eq('booking_id', room.booking_id)
            .in('category', ['room_charge', 'ค่าห้องพัก']);
        }

        if (diffDays !== 0) {
          const { data: oldExtras } = await supabase
            .from('booking_daily_extras')
            .select('*')
            .eq('booking_id', room.booking_id);
          for (const ex of oldExtras || []) {
            const ed = new Date(ex.target_date);
            ed.setDate(ed.getDate() + diffDays);
            const nextDateStr = `${ed.getFullYear()}-${String(ed.getMonth() + 1).padStart(2, '0')}-${String(ed.getDate()).padStart(2, '0')}`;
            await supabase.from('booking_daily_extras').update({ target_date: nextDateStr }).eq('id', ex.id);
          }
        }
      }

      await logActivity({
        category: 'checkin',
        action: 'move',
        staffName: actorName,
        shiftName: activeShift?.staff_name || null,
        roomNo: room.room_no,
        target: `ห้อง ${room.room_no} -> ${targetRoom.room_no}`,
        details: `เลื่อนวัน/ย้ายห้องจองจาก ${room.room_no} ไป ${targetRoom.room_no} (${rescheduleCheckIn} ถึง ${rescheduleCheckOut})`
      });
      setLoading(false);
      alert("ย้ายการจองสำเร็จ");
      onUpdate();
    } else {
      setLoading(false);
      alert("เกิดข้อผิดพลาดในการย้ายการจอง");
    }
  };

  const handleChangeRoom = async () => {
    if (!ensureShiftWritable()) return; // ล็อกกะข้ามวัน (เลย 06:30 น. ต้องปิดกะก่อน)
    if (!targetRoomId) return;
    setLoading(true);

    const targetRoom = availableRooms.find(r => r.id === targetRoomId);
    if (!targetRoom) {
      setLoading(false);
      return;
    }

    const activeBookingId = room.booking_id;
    let newActualPrice = room.actual_price;
    if (priceDecision === 'update') {
      if (room.stay_type === 'overnight' && savedDailyRates.length > 0) {
        const pastSum = savedDailyRates
          .filter(r => r.target_date < displayDateStr)
          .reduce((s, r) => s + Number(r.amount || 0), 0);
        const remainingCount = Math.max(1, savedDailyRates.filter(r => r.target_date >= displayDateStr).length);
        newActualPrice = pastSum + remainingCount * Number(targetRoom.price_night || 0);
      } else {
        newActualPrice = room.stay_type === 'overnight' ? targetRoom.price_night : targetRoom.price_temp;
      }
    }

    // 1. อัปเดตตาราง Rooms (ห้องใหม่)
    const { error: err1 } = await supabase
      .from('rooms')
      .update({
        status: 'occupied',
        stay_type: room.stay_type,
        check_in_time: room.check_in_time,
        check_out_time: room.check_out_time,
        guest_count: room.guest_count,
        actual_price: newActualPrice,
        staff_name: room.staff_name,
        current_status: `ย้ายมาจาก ${room.room_no}`
      })
      .eq('id', targetRoomId);
    
    if (err1) {
      alert('Error updating new room: ' + err1.message);
      setLoading(false);
      return;
    }

    // 2. อัปเดตตาราง Rooms (ห้องเก่า)
    const { error: err2 } = await supabase
      .from('rooms')
      .update({
        status: oldRoomStatus,
        stay_type: null,
        check_in_time: null,
        check_out_time: null,
        guest_count: 0,
        actual_price: null,
        staff_name: null,
        current_status: oldRoomStatus === 'dirty' ? 'รอทำความสะอาด (หลังย้าย)' : 'ว่าง (สะอาดย้ายห้อง)'
      })
      .eq('id', room.id);

    if (err2) {
      alert('Error updating old room: ' + err2.message);
      setLoading(false);
      return;
    }

    // 3. อัปเดตตาราง Bookings, Ledger และ Daily Rates (ย้ายบิลไปห้องใหม่)
    if (activeBookingId) {
      await supabase
        .from('bookings')
        .update({ room_id: targetRoomId, actual_price: newActualPrice })
        .eq('id', activeBookingId);

      await supabase
        .from('ledger_transactions')
        .update({ room_id: targetRoomId })
        .eq('booking_id', activeBookingId);

      if (priceDecision === 'update') {
        const nextUnitRate = room.stay_type === 'overnight' ? Number(targetRoom.price_night || 0) : Number(targetRoom.price_temp || 0);
        if (room.stay_type === 'overnight') {
          await supabase
            .from('booking_daily_rates')
            .update({ amount: nextUnitRate, is_manual_override: true })
            .eq('booking_id', activeBookingId)
            .gte('target_date', displayDateStr);
        }
        const { data: roomTxs } = await supabase
          .from('ledger_transactions')
          .select('id, created_at, category')
          .eq('booking_id', activeBookingId)
          .in('category', ['room_charge', 'ค่าห้องพัก'])
          .order('created_at', { ascending: false })
          .limit(1);
        if (roomTxs && roomTxs.length > 0) {
          await supabase
            .from('ledger_transactions')
            .update({ amount: nextUnitRate })
            .eq('id', roomTxs[0].id);
        }
      }
    }

    await logActivity({
      category: 'checkin',
      action: 'move',
      staffName: actorName,
      shiftName: activeShift?.staff_name || null,
      roomNo: room.room_no,
      target: `ห้อง ${room.room_no} -> ${targetRoom.room_no}`,
      details: `ย้ายห้องพักจาก ${room.room_no} ไปยังห้อง ${targetRoom.room_no} (ราคา: ฿${Number(newActualPrice || 0).toLocaleString()})`
    });
    setLoading(false);
    onUpdate();
  };

  const handleClean = async () => {
    setLoading(true);
    await logHousekeepingAction({
      roomId: room.id,
      roomNo: room.room_no,
      location: room.location || null,
      roomType: room.room_type,
      roomPrimaryType,
      action: 'done',
      staffName: actorName,
    });
    await supabase
      .from('rooms')
      .update({
        status: 'available',
        current_status: 'ว่าง (สะอาด)'
      })
      .eq('id', room.id);
    
    setLoading(false);
    onUpdate();
  };

  const handleExtend = async (type: 'nights' | 'hours') => {
    if (!ensureShiftWritable()) return; // ล็อกกะข้ามวัน (เลย 06:30 น. ต้องปิดกะก่อน)
    if (!room.check_out_time || !activeShift || !room.booking_id) return;

    // กติกาทางเลือก A: ห้ามแปลงห้องชั่วคราวเป็นค้างคืน (ต้องเช็คเอาท์แล้วเช็คอินใหม่เท่านั้น)
    if (type === 'nights' && room.stay_type === 'short_stay') {
      alert('🚫 ห้องพักแบบชั่วคราวไม่สามารถต่อเป็นค้างคืนได้ กรุณากดเช็คเอาท์ก่อนแล้วเช็คอินใหม่');
      return;
    }

    // ห้ามต่อคืนหากห้องนี้มีคิวจองเข้าพักในวันเดียวกัน (ต้องย้ายห้องให้คิวจองก่อน)
    if (type === 'nights' && sameDayConflictBooking) {
      alert(`🚫 ห้องนี้มีคิวจองเข้าพักวันนี้ (${sameDayConflictBooking.guest_name || 'ลูกค้าจอง'}) ไม่สามารถพักต่อได้ กรุณาย้ายห้องให้ลูกค้าที่จองก่อน`);
      return;
    }

    // ห้องชั่วคราวเข้าสู่ช่วงที่ 3 (+2:15:00+) -> บังคับเช็คเอาท์เท่านั้น ห้ามต่อชั่วโมง
    if (type === 'hours' && room.stay_type === 'short_stay' && lateCheckoutEval?.isMandatoryCheckout) {
      alert('🚫 เกินกำหนดเวลาชั่วคราวช่วงที่ 3 (+2:15 ชม. ขึ้นไป) บังคับเช็คเอาท์เท่านั้น หากต้องการอยู่ต่อต้องเช็คเอาท์และเช็คอินใหม่');
      return;
    }

    const nNights = Math.max(1, Number(extendNights) || 1);
    const shouldExtendGroup = type === 'nights' && extendWholeGroup && activeOccupiedGroupRooms.length > 1;

    setLoading(true);
    try {
      if (type === 'nights') {
        // เตรียมรายการห้องเป้าหมาย (เดี่ยว หรือ ทุกห้องในกลุ่มที่ยัง status = checked_in อยู่จริง)
        type ExtendTarget = {
          bookingId: string;
          roomId: string;
          roomNo: string;
          prevCheckout: Date;
          newCheckout: Date;
          nightRate: number;
          prevActualPrice: number;
        };
        const targets: ExtendTarget[] = [];

        if (shouldExtendGroup && activeGroupInfo) {
          const groupBookingIds = activeGroupInfo.rooms.map(gr => gr.bookingId);
          const { data: grpBookings } = await supabase
            .from('bookings')
            .select('id, room_id, check_out_time, actual_price, status')
            .in('id', groupBookingIds)
            .eq('status', 'checked_in');
          const roomInfoMap = new Map(allRooms.map(ar => [ar.id, ar]));
          for (const gr of activeGroupInfo.rooms) {
            const bk = (grpBookings || []).find((b: any) => b.id === gr.bookingId);
            if (!bk || !bk.check_out_time) continue;
            const rInfo = roomInfoMap.get(gr.roomId);
            const pOut = new Date(bk.check_out_time);
            const nOut = new Date(bk.check_out_time);
            nOut.setDate(nOut.getDate() + nNights);
            const rate = gr.roomId === room.id
              ? Number(room.price_night || 0)
              : Number(rInfo?.price_night || room.price_night || 0);
            targets.push({
              bookingId: bk.id,
              roomId: gr.roomId,
              roomNo: gr.roomNo,
              prevCheckout: pOut,
              newCheckout: nOut,
              nightRate: rate,
              prevActualPrice: Number(bk.actual_price || 0),
            });
          }
        }

        if (targets.length === 0) {
          const pOut = new Date(room.check_out_time);
          const nOut = new Date(room.check_out_time);
          nOut.setDate(nOut.getDate() + nNights);
          targets.push({
            bookingId: room.booking_id,
            roomId: room.id,
            roomNo: room.room_no,
            prevCheckout: pOut,
            newCheckout: nOut,
            nightRate: Number(room.price_night || 0),
            prevActualPrice: Number(room.actual_price || 0),
          });
        }

        // 0. ตรวจคิวจองชนล่วงหน้าครบทุกห้องก่อนเริ่มบันทึก (ป้องกันอัปเดตค้างครึ่งกลุ่ม)
        const targetRoomIds = targets.map(t => t.roomId);
        const minPrevOut = new Date(Math.min(...targets.map(t => t.prevCheckout.getTime())));
        const maxNewOut = new Date(Math.max(...targets.map(t => t.newCheckout.getTime())));
        const { data: overlapRows } = await supabase
          .from('bookings')
          .select('id, room_id, guest_name, check_in_time, check_out_time, status')
          .in('room_id', targetRoomIds)
          .in('status', ['reserved', 'checked_in'])
          .lt('check_in_time', maxNewOut.toISOString())
          .gt('check_out_time', minPrevOut.toISOString());

        const selfBookingIds = new Set(targets.map(t => t.bookingId));
        const conflicts: string[] = [];
        for (const t of targets) {
          const hit = (overlapRows || []).find((o: any) =>
            o.room_id === t.roomId &&
            !selfBookingIds.has(o.id) &&
            new Date(o.check_in_time).getTime() < t.newCheckout.getTime() &&
            new Date(o.check_out_time).getTime() > t.prevCheckout.getTime()
          );
          if (hit) {
            const hitDate = new Date(hit.check_in_time).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' });
            conflicts.push(`• ห้อง ${t.roomNo} ชนคิวจอง ${hitDate} (${hit.guest_name || 'ไม่ระบุชื่อ'})`);
          }
        }
        if (conflicts.length > 0) {
          alert(
            `🚫 ไม่สามารถต่อคืน +${nNights} คืนได้ เนื่องจากมีคิวจองทับซ้อน:\n${conflicts.join('\n')}` +
            (targets.length > 1 ? `\n\n💡 หากต้องการต่อเฉพาะห้องที่ว่าง ให้เอาติ๊ก "ต่อคืนพร้อมกันทั้งกลุ่ม" ออกก่อนครับ` : '')
          );
          return;
        }

        // 1. บันทึกต่อคืนทีละห้อง (ใช้ราคา price_night ของแต่ละห้องเอง)
        for (const t of targets) {
          const nextActualPrice = t.prevActualPrice + t.nightRate * nNights;

          // Void รายการ "ค่าปรับออกช้า" ของ booking นี้ (คง amount เดิมไว้)
          await supabase
            .from('ledger_transactions')
            .update({ category: 'ค่าปรับออกช้า (Voided)' })
            .eq('booking_id', t.bookingId)
            .eq('category', 'ค่าปรับออกช้า');

          // เพิ่มแถวใน booking_daily_rates สำหรับแต่ละคืนที่พักต่อ
          const { data: existingRates } = await supabase
            .from('booking_daily_rates')
            .select('target_date')
            .eq('booking_id', t.bookingId);
          const existingDateSet = new Set((existingRates || []).map(r => r.target_date));
          const newRateRows: any[] = [];
          const ledgerToInsert: any[] = [];

          for (let i = 0; i < nNights; i++) {
            const d = new Date(t.prevCheckout);
            d.setDate(d.getDate() + i);
            const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            if (!existingDateSet.has(dateStr)) {
              newRateRows.push({
                booking_id: t.bookingId,
                target_date: dateStr,
                amount: t.nightRate,
                is_manual_override: false
              });
            }
            if (dateStr <= displayDateStr) {
              ledgerToInsert.push({
                shift_id: activeShift.id,
                staff_name: activeShift.staff_name,
                room_id: t.roomId,
                booking_id: t.bookingId,
                transaction_type: 'revenue',
                category: 'room_charge',
                notes: targets.length > 1 ? `พักต่อทั้งกลุ่มประจำวันที่ ${dateStr}` : `พักต่อประจำวันที่ ${dateStr}`,
                amount: t.nightRate
              });
            }
          }

          if (newRateRows.length > 0) {
            await supabase.from('booking_daily_rates').insert(newRateRows);
          }
          if (ledgerToInsert.length > 0) {
            await supabase.from('ledger_transactions').insert(ledgerToInsert);
          }

          if (dateOffset === 0) {
            await supabase
              .from('rooms')
              .update({
                check_out_time: t.newCheckout.toISOString(),
                stay_type: 'overnight',
                actual_price: nextActualPrice
              })
              .eq('id', t.roomId);
          }

          await supabase
            .from('bookings')
            .update({
              check_out_time: t.newCheckout.toISOString(),
              actual_price: nextActualPrice
            })
            .eq('id', t.bookingId);
        }

        const totalAdded = targets.reduce((s, t) => s + t.nightRate * nNights, 0);
        await logActivity({
          category: 'checkin',
          action: 'update',
          staffName: actorName,
          shiftName: activeShift?.staff_name || null,
          roomNo: room.room_no,
          target: targets.length > 1
            ? `กลุ่ม ${targets.length} ห้อง (${targets.map(t => t.roomNo).join(', ')})`
            : `ห้อง ${room.room_no}`,
          details: `ต่อเวลาพัก +${nNights} คืน ${targets.length > 1 ? `พร้อมกันทั้งกลุ่ม (${targets.map(t => `${t.roomNo}: +฿${(t.nightRate * nNights).toLocaleString()}`).join(', ')})` : ''} รวม +฿${totalAdded.toLocaleString()}`
        });
      } else {
        const currentCheckout = new Date(room.check_out_time);
        currentCheckout.setHours(currentCheckout.getHours() + (Number(extendHours) || 1));
        const nextActualPrice = Number(room.actual_price || 0);

        if (dateOffset === 0) {
          await supabase
            .from('rooms')
            .update({
              check_out_time: currentCheckout.toISOString(),
              stay_type: room.stay_type,
              actual_price: nextActualPrice
            })
            .eq('id', room.id);
        }

        await supabase
          .from('bookings')
          .update({
            check_out_time: currentCheckout.toISOString(),
            actual_price: nextActualPrice
          })
          .eq('id', room.booking_id);
      }
      onUpdate();
    } finally {
      setLoading(false);
    }
  };

  // ถ้าย้อนอดีต ให้ดูได้อย่างเดียว
  if (dateOffset < 0) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm animate-in fade-in duration-200" onClick={onClose}>
        <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6" onClick={e => e.stopPropagation()}>
          <h2 className="text-xl font-black text-slate-800 mb-4">ประวัติห้อง {room.room_no}</h2>
          {room.status === 'occupied' ? (
            <div className="bg-slate-50 p-4 rounded-xl border border-slate-100 space-y-2">
              <p className="text-sm font-medium">แขกเข้าพัก: {room.guest_count} คน</p>
              <p className="text-sm text-slate-500">ชื่อ: {room.guest_name}</p>
              <p className="text-sm text-slate-500">เข้า: {new Date(room.check_in_time!).toLocaleString('th-TH')}</p>
              <p className="text-sm text-slate-500">ออก: {new Date(room.check_out_time!).toLocaleString('th-TH')}</p>
            </div>
          ) : (
            <div className="text-center text-slate-500 py-4">ไม่มีประวัติการเข้าพักในวันนี้</div>
          )}
          <button onClick={onClose} className="mt-6 w-full py-3 bg-slate-200 hover:bg-slate-300 rounded-xl font-bold transition-colors">ปิด</button>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-slate-900/40 backdrop-blur-sm animate-in fade-in duration-200" onClick={onClose}>
      <div 
        className="bg-white rounded-2xl shadow-xl w-full max-w-md max-h-full flex flex-col overflow-hidden" 
        onClick={e => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-100 flex justify-between items-center bg-white shrink-0">
          <div className="flex items-center gap-2">
            <button 
              type="button" 
              onClick={onClose} 
              className="p-1 -ml-1 text-slate-700 hover:text-slate-900 rounded-lg hover:bg-slate-100 transition-colors"
            >
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
              </svg>
            </button>
            <h2 className="text-xl font-black text-slate-800 tracking-tight">
              {isCrossLocation ? `จองข้ามสถานที่ (${roomLocation})` : 'เช็คอิน'}
            </h2>
            {dateOffset > 0 && <span className="text-xs bg-purple-100 text-purple-700 px-2 py-0.5 rounded-full font-bold ml-1">จองล่วงหน้า</span>}
          </div>
          <div className="px-3.5 py-1 bg-slate-50 border border-slate-200 rounded-full text-xs font-bold text-slate-700 shadow-xs flex items-center gap-1.5">
            {roomLocation && <span className="text-indigo-600 font-bold">📍{roomLocation}</span>}
            <span className="text-slate-400 font-normal">ห้อง</span>
            <span className="text-slate-900 font-black text-sm">{room.room_no}</span>
          </div>
        </div>

        <div className="p-6 overflow-y-auto">
          
          {/* 1. ห้องว่าง / จองแล้ว / กำลังพัก / จองคิวห้องรอทำความสะอาดวันนี้ (Form View) */}
          {(!room.status || room.status === 'available' || room.status === 'reserved' || room.status === 'occupied' || (isDirtyTodayReserveOnly && !room.incoming_today)) && (
            <div className="space-y-4">
              {isDirtyTodayReserveOnly && (
                <div className="bg-rose-50 border-2 border-rose-300 text-rose-950 p-3 rounded-xl text-xs space-y-1 shadow-xs">
                  <div className="font-black flex items-center gap-1.5 text-rose-800">
                    <span>🧹📌</span>
                    <span>ห้องกำลัง{room.status === 'cleaning' ? 'ทำความสะอาด' : 'รอทำความสะอาด'} — โหมดจองคิวเข้าพักวันนี้</span>
                  </div>
                  <p className="text-[11px] text-rose-800/90 leading-relaxed">
                    ระบบจะบันทึกเป็น <b>&ldquo;จองเข้าวันนี้&rdquo;</b> และติดป้าย <b>ด่วน!</b> บนการ์ดห้องเพื่อให้แม่บ้านรีบทำความสะอาดก่อน — เมื่อแม่บ้านกดเสร็จ การ์ดจะเปลี่ยนเป็น <b>สีม่วง (พร้อมเช็คอิน)</b> อัตโนมัติ
                  </p>
                </div>
              )}
              {isCrossLocation && (
                <div className="bg-amber-50 border-2 border-amber-300 text-amber-900 p-3 rounded-xl text-xs space-y-1 shadow-xs">
                  <div className="font-black flex items-center gap-1.5 text-amber-950">
                    <span>⚡</span>
                    <span>คุณเปิดกะอยู่ที่ &ldquo;{shiftLocation}&rdquo; กำลังทำรายการห้องของ &ldquo;{roomLocation}&rdquo;</span>
                  </div>
                  <p className="text-[11px] text-amber-800 leading-relaxed">
                    • <b>จองไว้ก่อนเท่านั้น:</b> เมื่อลูกค้าเดินทางไปถึง <b>{roomLocation}</b> ให้พนักงานหน้างานกด Check-in เข้าพักจริง<br/>
                    • <b>ห้ามรับเงินสดข้ามสถานที่:</b> รับได้เฉพาะ <b>📱 โอนเงิน</b>, <b>💳 บัตรเครดิต</b> หรือเลือก <b>⏳ จ่ายหน้างาน</b> (เพื่อไม่ให้เงินสดในลิ้นชักปนกัน)
                  </p>
                </div>
              )}
              {earlyCheckinBand && activeTab === 'overnight' && room.status !== 'occupied' && (
                <div className="bg-gradient-to-r from-amber-50 to-amber-100/70 border-2 border-amber-400 text-amber-950 p-3.5 rounded-2xl text-xs shadow-xs space-y-2 animate-in fade-in duration-300">
                  <div className="flex items-center justify-between font-black text-amber-900">
                    <div className="flex items-center gap-1.5">
                      <span className="text-base">⏱️</span>
                      <span className="text-sm font-black">แจ้งเตือนคิดค่าบริการ Early Check-in อัตโนมัติ</span>
                    </div>
                    <span className="bg-amber-500 text-white text-[11px] font-black px-2.5 py-0.5 rounded-full shadow-2xs">
                      {earlyCheckinBand.timeRange}
                    </span>
                  </div>
                  <div className="text-[11px] leading-relaxed text-amber-900/90 space-y-1">
                    <p>
                      • เช็คอินช่วงเวลา <b>{earlyCheckinBand.timeRange} น.</b> สำหรับห้องประเภทหลัก <b>{roomPrimaryType}</b>
                    </p>
                    <p className="font-bold text-amber-950 bg-amber-200/50 p-2 rounded-xl border border-amber-300/60">
                      📢 ระบบเพิ่มค่าบริการเข้าพักก่อนเวลา <span className="text-sm text-red-600 font-black">+฿{earlyCheckinFee.toLocaleString()}</span> ลงในบิลอัตโนมัติ <u className="underline decoration-red-500 font-black decoration-2">(ซึ่งยังไม่รวมค่าห้องพักของวันนั้น)</u>
                    </p>
                    {dateOffset === 0 && (
                      <p className="text-[10px] text-amber-800 italic">
                        💡 หากเป็นการจองล่วงหน้า (ยังไม่เข้าพัก) หรือกดปุ่ม "จองไว้ก่อน" ด้านล่าง ระบบจะยกเลิกการคิดค่าบริการนี้โดยอัตโนมัติ
                      </p>
                    )}
                  </div>
                </div>
              )}

              {timeBand === 'late_night' && activeTab === 'overnight' && (
                <div className="bg-blue-50 border border-blue-200 text-blue-800 p-2.5 rounded-xl text-xs font-medium">
                  ℹ️ <b>รอบดึก:</b> เช็คอินรอบนี้ถือเป็นของเมื่อวาน ค่าเริ่มต้นคือ 0 คืน (ออก 12:00 น. วันนี้) 
                  หากต้องการให้ออกพรุ่งนี้ กรุณาเปลี่ยนเป็น 1 หรือ 2 คืน
                </div>
              )}

              {activeGroupInfo && activeGroupInfo.rooms.length > 1 && (
                <div className="bg-indigo-50 border-2 border-indigo-300 rounded-xl p-2.5 text-xs text-indigo-950 shadow-2xs space-y-1">
                  <div className="font-black flex items-center justify-between gap-1.5">
                    <span>👑 กลุ่มพักด้วยกัน ({activeGroupInfo.rooms.length} ห้อง • จ่ายรวมบิลห้อง {activeGroupInfo.masterRoomNo})</span>
                    <span className={`px-1.5 py-0.5 rounded text-[10px] font-black ${activeGroupInfo.masterRoomId === room.id ? 'bg-indigo-700 text-white' : 'bg-white text-indigo-800 border border-indigo-300'}`}>
                      {activeGroupInfo.masterRoomId === room.id ? 'ห้องหลัก' : `ห้องลูกข่าย`}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {activeGroupInfo.rooms.map(gr => {
                      const isThis = gr.roomId === room.id;
                      const rObj = allRooms.find(ar => ar.id === gr.roomId);
                      const stLabel = rObj?.status === 'occupied' ? 'เข้าพัก' : rObj?.status === 'reserved' ? 'จอง' : 'ออกแล้ว';
                      return (
                        <span
                          key={gr.bookingId}
                          className={`px-2 py-0.5 rounded-md font-bold text-[11px] border ${
                            isThis
                              ? 'bg-indigo-600 text-white border-indigo-600'
                              : 'bg-white text-slate-700 border-indigo-200'
                          }`}
                        >
                          ห้อง {gr.roomNo}{gr.isMaster ? '👑' : ''} ({stLabel})
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}

              {isExistingBooking && bookingNote.trim() && (
                <div className="bg-amber-50 border-2 border-amber-300 rounded-xl p-2.5 text-xs text-amber-950 shadow-2xs">
                  <div className="font-black flex items-center gap-1.5 text-amber-900 mb-0.5">
                    <span>📝</span>
                    <span>หมายเหตุการจอง / คำขอพิเศษของลูกค้า:</span>
                  </div>
                  <p className="font-bold text-slate-800 whitespace-pre-wrap pl-5">{bookingNote}</p>
                </div>
              )}

              {isExistingBooking && (
                <div className="flex items-center justify-between bg-slate-50 border border-slate-200 px-3 py-2 rounded-xl text-xs">
                  {extrasManagerUnlocked ? (
                    <>
                      <span className="font-bold text-amber-700">🔓 โหมดแก้ไขข้อมูล (โดย {extrasManagerName})</span>
                      <button
                        type="button"
                        onClick={() => { setExtrasManagerUnlocked(false); setEditingPayTxId(null); }}
                        className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-slate-200 hover:bg-slate-300 text-slate-700 transition-colors"
                      >
                        🔒 ล็อกกลับ
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="text-slate-500 font-medium">ข้อมูลถูกล็อกหลังบันทึกแล้ว</span>
                      <button
                        type="button"
                        onClick={() => { setExtrasPin(''); setExtrasPinError(''); setShowExtrasPinPrompt(true); }}
                        className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-800 border border-amber-300 transition-colors"
                      >
                        🔑 ปลดล็อกแก้ไข (Admin/Manager)
                      </button>
                    </>
                  )}
                </div>
              )}

              {/* เบอร์โทรลูกค้า */}
              <div>
                <div className="flex justify-between items-center mb-1.5">
                  <label className="block text-sm font-semibold text-slate-700">
                    เบอร์โทรลูกค้า {skipPhone ? <span className="text-xs font-medium text-slate-400">(ไม่ระบุเบอร์โทร)</span> : <span className="text-rose-500">*</span>}
                  </label>
                  {!isBookingLocked && (
                    <button
                      type="button"
                      onClick={() => setSkipPhone(!skipPhone)}
                      className={`text-[11px] font-bold px-2 py-0.5 rounded-full border transition-colors ${skipPhone ? 'bg-amber-50 border-amber-300 text-amber-700' : 'bg-slate-50 border-slate-200 text-slate-500 hover:bg-slate-100'}`}
                    >
                      {skipPhone ? '🔓 ไม่ระบุเบอร์ (กดเพื่อยกเลิก)' : '🔒 ไม่ระบุเบอร์'}
                    </button>
                  )}
                </div>
                <div className="relative">
                  <span className="absolute inset-y-0 left-0 flex items-center pl-3.5 pointer-events-none text-indigo-700">
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" />
                    </svg>
                  </span>
                  <input 
                    ref={phoneInputRef}
                    type="tel" maxLength={10}
                    value={guestPhone} 
                    onChange={(e) => setGuestPhone(e.target.value.replace(/\D/g, ''))} 
                    disabled={isBookingLocked}
                    placeholder={skipPhone ? 'ไม่ระบุเบอร์โทร' : '081-234-5678'}
                    className="w-full border border-slate-300/80 rounded-2xl pl-11 pr-4 py-3 text-base font-bold text-slate-800 focus:ring-2 focus:ring-indigo-600 focus:border-indigo-600 bg-white disabled:opacity-50 transition-all shadow-xs"
                  />
                </div>
                {pendingCheckInAfterPhone && (skipPhone || (guestPhone.trim().length === 10 && /^\d{10}$/.test(guestPhone.trim()))) && (
                  <div className="mt-2.5 p-3 rounded-2xl bg-indigo-50/80 border border-indigo-200 shadow-sm space-y-2 animate-in fade-in slide-in-from-top-1 duration-150">
                    <button
                      type="button"
                      onClick={() => {
                        const isRes = pendingCheckInAfterPhone.isReservationForToday;
                        setPendingCheckInAfterPhone(null);
                        if (!isRes && dateOffset === 0) {
                          setPendingSignatureCheckin({ mode: 'fresh', type: activeTab });
                        } else {
                          handleCheckIn(activeTab, isRes);
                        }
                      }}
                      disabled={loading}
                      className="w-full py-4 text-white font-bold rounded-2xl text-lg transition-all active:scale-98 bg-indigo-700 hover:bg-indigo-800 shadow-lg shadow-indigo-700/25 flex items-center justify-center gap-2"
                    >
                      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M5 13l4 4L19 7" />
                      </svg>
                      <span>
                        {loading ? 'กำลังบันทึก...' : pendingCheckInAfterPhone.isReservationForToday ? 'ยืนยันจองไว้ก่อน (ยังไม่เข้าพัก)' : dateOffset > 0 ? 'ยืนยันจองล่วงหน้า' : 'ยืนยันเช็คอิน'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingCheckInAfterPhone(null)}
                      disabled={loading}
                      className="w-full py-2.5 text-slate-600 hover:text-slate-800 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl text-xs font-bold transition-all"
                    >
                      ยกเลิก
                    </button>
                  </div>
                )}
                {renderFieldHistory('guest_phone')}
              </div>

              {/* ชื่อลูกค้า */}
              <div>
                <label className="block text-sm font-semibold text-slate-700 mb-1.5">
                  ชื่อลูกค้า
                </label>
                <div className="relative">
                  <span className="absolute inset-y-0 left-0 flex items-center pl-3.5 pointer-events-none text-indigo-700">
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                    </svg>
                  </span>
                  <input 
                    type="text" 
                    value={guestName} 
                    onChange={(e) => setGuestName(e.target.value)} 
                    disabled={isBookingLocked}
                    placeholder="ไม่ระบุชื่อ"
                    title="ปล่อยว่างไว้ = บันทึกเป็น “ไม่ระบุชื่อ” (กดที่ช่องเพื่อพิมพ์ชื่อได้)"
                    className="w-full border border-slate-300/80 rounded-2xl pl-11 pr-4 py-3 text-base font-bold text-slate-800 focus:ring-2 focus:ring-indigo-600 focus:border-indigo-600 bg-white placeholder-shown:bg-slate-200 placeholder-shown:border-slate-300 placeholder:text-slate-500 focus:bg-white focus:placeholder:text-slate-300 disabled:opacity-50 transition-all shadow-xs cursor-text"
                  />
                </div>
                {renderFieldHistory('guest_name')}
              </div>

              {/* หมายเหตุการจอง / คำขอพิเศษของลูกค้า */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-bold text-slate-600">
                    📝 หมายเหตุการจอง / คำขอพิเศษ (ถ้ามี)
                  </label>
                  {isExistingBooking && room.booking_id && (bookingMeta.bookingNote || '') !== bookingNote.trim() && (
                    <button
                      type="button"
                      disabled={loading}
                      onClick={async () => {
                        if (!room.booking_id) return;
                        setLoading(true);
                        const nextMeta: BookingMeta = { ...bookingMeta, bookingNote: bookingNote.trim() || undefined };
                        await supabase.from('system_settings').upsert({ key: `booking_meta_${room.booking_id}`, value: nextMeta }, { onConflict: 'key' });
                        setBookingMeta(nextMeta);
                        setLoading(false);
                        onUpdate();
                      }}
                      className="px-2 py-0.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-[11px] font-bold shadow-2xs"
                    >
                      💾 บันทึกหมายเหตุ
                    </button>
                  )}
                </div>
                <input
                  type="text"
                  value={bookingNote}
                  onChange={e => setBookingNote(e.target.value)}
                  disabled={room.status === 'occupied' && !extrasManagerUnlocked}
                  placeholder="เช่น เข้าดึกหลัง 22:00 น., ขอหมอนเพิ่ม, ลูกค้าประจำ..."
                  className="w-full border border-slate-300/80 rounded-xl px-3.5 py-2 text-xs font-semibold text-slate-800 focus:ring-2 focus:ring-amber-500 focus:border-amber-500 bg-amber-50/30 placeholder:text-slate-400 disabled:opacity-60"
                />
              </div>

              {/* มาด้วยกันหลายห้อง (Group Booking - จ่ายรวมบิลนี้) เฉพาะตอนเปิดห้องใหม่/จองใหม่ */}
              {!isExistingBooking && (
                <div className="border border-indigo-200 bg-indigo-50/40 rounded-2xl p-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <span className="font-black text-indigo-950 flex items-center gap-1">
                        👑 มาด้วยกันหลายห้อง (จ่ายรวมบิลนี้)
                      </span>
                      <p className="text-[10.5px] text-slate-500">
                        เลือกห้องว่างเพิ่มเพื่อคิดเงินรวมในบิลเดียวกับห้อง {room.room_no}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowAddGroupRoomPicker(prev => !prev)}
                      className="px-2.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-[11px] shrink-0 shadow-2xs"
                    >
                      {showAddGroupRoomPicker ? '✕ ปิดตัวเลือก' : `➕ เพิ่มห้องร่วมกลุ่ม (${groupSubRooms.length})`}
                    </button>
                  </div>

                  {showAddGroupRoomPicker && (
                    <div className="bg-white border border-indigo-200 rounded-xl p-2 space-y-1.5 max-h-44 overflow-y-auto">
                      {(() => {
                        const candidateRooms = allRooms.filter(
                          ar =>
                            ar.id !== room.id &&
                            ar.status === 'available' &&
                            !groupSubRooms.some(sr => sr.roomId === ar.id)
                        );
                        if (candidateRooms.length === 0) {
                          return <p className="text-center text-slate-400 py-2">ไม่มีห้องว่างอื่นให้เลือกเพิ่ม</p>;
                        }
                        return (
                          <div className="grid grid-cols-3 sm:grid-cols-4 gap-1.5">
                            {candidateRooms.map(cr => {
                              const numNightsCount = Math.max(1, Number(nights) || 1);
                              const fallbackNightRate = activeTab === 'overnight'
                                ? Math.round(Number(actualPrice || 0) / numNightsCount)
                                : Number(room.price_night || 0);
                              const unitPriceNight = Number(cr.price_night || 0) > 0
                                ? Number(cr.price_night)
                                : fallbackNightRate;
                              const fallbackTempRate = activeTab === 'short_stay'
                                ? Number(shortStayBase3Hr || actualPrice || 0)
                                : Number(room.price_temp || 0);
                              const unitPriceTemp = Number(cr.price_temp || 0) > 0
                                ? Number(cr.price_temp)
                                : fallbackTempRate;
                              const defaultPrice = calcSubRoomPrice(unitPriceNight, unitPriceTemp, activeTab, nights, hours);
                              return (
                                <button
                                  key={cr.id}
                                  type="button"
                                  onClick={() => {
                                    setGroupSubRooms(prev => [
                                      ...prev,
                                      {
                                        roomId: cr.id,
                                        roomNo: cr.room_no,
                                        location: cr.location || null,
                                        roomType: cr.room_type,
                                        price: defaultPrice,
                                        unitPriceNight,
                                        unitPriceTemp,
                                        keyDeposit: keyDepositAmount === '' ? 200 : Number(keyDepositAmount),
                                        keyDepositEnabled: keyDepositEnabled
                                      }
                                    ]);
                                  }}
                                  className="p-1.5 rounded-lg border border-slate-200 hover:border-indigo-500 hover:bg-indigo-50 text-left transition-colors"
                                >
                                  <div className="font-black text-slate-900 text-xs flex items-center justify-between">
                                    <span>ห้อง {cr.room_no}</span>
                                    <span className="text-[10px] text-indigo-600 font-bold">+เพิ่ม</span>
                                  </div>
                                  <div className="text-[10px] text-slate-500 truncate">
                                    {cr.location ? `${cr.location} • ` : ''}฿{defaultPrice.toLocaleString()}
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        );
                      })()}
                    </div>
                  )}

                  {groupSubRooms.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      {groupSubRooms.map((sr, idx) => (
                        <div key={sr.roomId} className="bg-white border border-indigo-200 rounded-xl p-2 flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="font-black text-indigo-950">
                              {idx + 2}. ห้อง {sr.roomNo}
                            </span>
                            {sr.location && (
                              <span className="ml-1 text-[10px] font-bold text-slate-500">({sr.location})</span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <div className="flex items-center gap-1">
                              <span className="text-[10px] font-bold text-slate-500">
                                ค่าห้อง ({activeTab === 'overnight' ? `${Math.max(1, Number(nights) || 1)} คืน` : `${Math.max(3, Number(hours) || 3)} ชม.`}): ฿
                              </span>
                              <input
                                type="number"
                                min={0}
                                value={sr.price}
                                onChange={e => {
                                  const val = e.target.value === '' ? '' : Number(e.target.value);
                                  const numNightsCount = Math.max(1, Number(nights) || 1);
                                  const numHours = Math.max(3, Number(hours) || 3);
                                  setGroupSubRooms(prev => prev.map(item => {
                                    if (item.roomId !== sr.roomId) return item;
                                    if (val === '') return { ...item, price: '' };
                                    if (activeTab === 'overnight') {
                                      return { ...item, price: val, unitPriceNight: val / numNightsCount };
                                    }
                                    return {
                                      ...item,
                                      price: val,
                                      unitPriceTemp: numHours === 3 ? val : item.unitPriceTemp
                                    };
                                  }));
                                }}
                                className="w-20 border border-slate-300 rounded px-1.5 py-0.5 text-right font-black text-slate-900 text-xs"
                              />
                            </div>
                            <label className="flex items-center gap-1 text-[10.5px] font-bold text-slate-600 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={sr.keyDepositEnabled}
                                onChange={e => {
                                  const checked = e.target.checked;
                                  setGroupSubRooms(prev => prev.map(item => item.roomId === sr.roomId ? { ...item, keyDepositEnabled: checked } : item));
                                }}
                                className="w-3.5 h-3.5 rounded border-slate-300 text-indigo-600"
                              />
                              <span>มัดจำ ฿{sr.keyDepositEnabled ? Number(sr.keyDeposit || 0).toLocaleString() : '0'}</span>
                            </label>
                            <button
                              type="button"
                              onClick={() => setGroupSubRooms(prev => prev.filter(item => item.roomId !== sr.roomId))}
                              className="text-rose-600 hover:bg-rose-50 px-1.5 py-0.5 rounded font-bold text-[11px]"
                            >
                              ✕ ลบ
                            </button>
                          </div>
                        </div>
                      ))}
                      <div className="flex justify-between items-center text-[11px] font-bold text-indigo-900 px-1 pt-0.5">
                        <span>รวมห้องร่วมกลุ่ม (+{groupSubRooms.length} ห้อง):</span>
                        <span>+฿{groupSubRoomsTotal.toLocaleString()}</span>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* ประเภทการเข้าพัก */}
              <div>
                <label className="block text-sm font-semibold text-slate-700 mb-1.5">ประเภทการเข้าพัก</label>
                <div className="grid grid-cols-2 gap-3">
                  <button 
                    type="button"
                    onClick={() => setActiveTab('overnight')}
                    disabled={isBookingLocked}
                    className={`py-3 px-4 rounded-2xl font-bold flex items-center justify-center gap-2 text-base transition-all ${
                      activeTab === 'overnight'
                        ? 'bg-indigo-700 text-white shadow-md shadow-indigo-700/20'
                        : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <span>🌙</span>
                    <span>ค้างคืน</span>
                  </button>
                  {dateOffset === 0 && !isDirtyTodayReserveOnly && (
                    <button 
                      type="button"
                      onClick={() => setActiveTab('short_stay')}
                      disabled={isBookingLocked}
                      className={`py-3 px-4 rounded-2xl font-bold flex items-center justify-center gap-2 text-base transition-all ${
                        activeTab === 'short_stay'
                          ? 'bg-indigo-700 text-white shadow-md shadow-indigo-700/20'
                          : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <svg className="w-5 h-5 text-current" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <circle cx="12" cy="12" r="9" strokeWidth="2" />
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 7v5l3 2" />
                      </svg>
                      <span>ชั่วคราว</span>
                    </button>
                  )}
                </div>
                {renderFieldHistory('stay_type')}
              </div>

              {/* Stepper จำนวนคืน / ชั่วโมง */}
              <div>
                <div className="border border-slate-200 rounded-2xl p-2.5 px-4 bg-white flex items-center justify-between shadow-xs">
                  <div>
                    <span className="text-sm font-bold text-slate-800">
                      {activeTab === 'overnight' ? 'จำนวนคืน' : 'จำนวนชั่วโมง'}
                    </span>
                    {activeTab === 'overnight' ? (
                      <p className="text-[11px] text-slate-400 font-medium">
                        ออก: {getNextNoon((isExistingBooking && room.check_in_time) ? new Date(room.check_in_time) : displayDate, Number(nights) || 0).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' })} 12:00 น.
                      </p>
                    ) : (
                      <p className="text-[11px] text-slate-400 font-medium">
                        ออก: {new Date(((isExistingBooking && room.check_in_time) ? new Date(room.check_in_time) : getNow()).getTime() + (Number(hours) || 3) * 3600000).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })} น.{shortStayBase3Hr > 0 ? ` • 3 ชม. แรก ฿${shortStayBase3Hr.toLocaleString()} (+฿${roundUpToEasyChange(shortStayBase3Hr / 3).toLocaleString()}/ชม.)` : ''}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <button 
                      type="button"
                      onClick={() => activeTab === 'overnight' ? handleNightsChange(-1) : handleHoursChange(-1)}
                      disabled={isBookingLocked || (activeTab === 'overnight' ? (Number(nights) <= ((dateOffset === 0 && !isDirtyTodayReserveOnly) ? 0 : 1)) : Number(hours) <= 3)}
                      className="w-10 h-10 rounded-xl bg-slate-100 hover:bg-indigo-50 text-indigo-700 font-bold text-xl flex items-center justify-center disabled:opacity-30 disabled:pointer-events-none transition-colors"
                    >
                      -
                    </button>
                    <span className="w-10 text-center text-xl font-black text-slate-900">
                      {activeTab === 'overnight' ? (nights === '' ? 0 : nights) : (hours === '' ? 3 : hours)}
                    </span>
                    <button 
                      type="button"
                      onClick={() => activeTab === 'overnight' ? handleNightsChange(1) : handleHoursChange(1)}
                      disabled={isBookingLocked || (activeTab === 'overnight' && nextBookingLimit !== null && Number(nights || 0) >= nextBookingLimit.maxNights)}
                      className="w-10 h-10 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold text-xl flex items-center justify-center disabled:opacity-30 disabled:pointer-events-none transition-colors"
                    >
                      +
                    </button>
                  </div>
                </div>
                {activeTab === 'overnight' && nextBookingLimit !== null && (nextBookingLimit.maxNights <= 30 || Number(nights || 0) >= nextBookingLimit.maxNights) && (() => {
                  const isExceeded = Number(nights || 0) > nextBookingLimit.maxNights;
                  const minAllowed = (dateOffset === 0 && !isDirtyTodayReserveOnly) ? 0 : 1;
                  const nextDateStr = new Date(nextBookingLimit.checkInTime).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' });
                  return (
                    <div className={`mt-1.5 px-3 py-1.5 rounded-xl text-[11px] font-bold flex items-center justify-between gap-2 border ${
                      isExceeded
                        ? 'bg-rose-50 border-rose-300 text-rose-700'
                        : 'bg-amber-50 border-amber-200 text-amber-800'
                    }`}>
                      <span>
                        {isExceeded ? '⚠️ ชนคิวจอง!' : '🔒'} พักได้สูงสุด <b>{nextBookingLimit.maxNights} คืน</b> (ห้อง {nextBookingLimit.roomNo} มีจองเข้า {nextDateStr}{nextBookingLimit.guestName ? ` • ${nextBookingLimit.guestName}` : ''})
                      </span>
                      {isExceeded && nextBookingLimit.maxNights >= minAllowed && !isBookingLocked && (
                        <button
                          type="button"
                          onClick={() => setNights(nextBookingLimit.maxNights)}
                          className="shrink-0 px-2 py-0.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[10px] font-black"
                        >
                          ปรับเป็น {nextBookingLimit.maxNights} คืน
                        </button>
                      )}
                    </div>
                  );
                })()}
                {renderFieldHistory('nights')}
              </div>

              {/* ค่าห้อง (แสดงราคาเป้าหมายและราคาขายจริง ทั้งค้างคืนและชั่วคราว) */}
              {(() => {
                const isMultiNight = activeTab === 'overnight' && dailyBreakdown.length > 1;
                const targetTotal = Number(totalTargetPrice || 0);
                const diff = Number(actualPrice || 0) - targetTotal;
                return (
                  <div>
                    <div className="flex justify-between items-center mb-1.5 flex-wrap gap-1">
                      <label className="text-sm font-semibold text-slate-700">
                        ค่าห้อง (ราคาขายจริง) {isMultiNight && <span className="text-[11px] font-medium text-slate-400">(รวม {dailyBreakdown.length} คืน — แก้ราคาในตารางรายวัน)</span>}
                      </label>
                      <div className="flex items-center gap-1.5 text-xs">
                        {targetTotal > 0 && (
                          <span className="font-bold text-slate-600 bg-slate-100 px-2 py-0.5 rounded-lg border border-slate-200">
                            ราคาเป้าหมาย: ฿{targetTotal.toLocaleString()}
                          </span>
                        )}
                        {targetTotal > 0 && diff !== 0 && actualPrice !== '' && (
                          <span className={`font-bold ${diff < 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                            {diff < 0 ? '🔻' : '🔺'} ส่วนต่าง {diff > 0 ? '+' : ''}{diff.toLocaleString()}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="relative">
                      <span className="absolute inset-y-0 left-0 flex items-center pl-3.5 pointer-events-none text-indigo-700 font-bold text-lg">
                        ฿
                      </span>
                      <input 
                        type="number" min="0"
                        value={actualPrice}
                        onChange={(e) => handleActualPriceChange(e.target.value)}
                        disabled={isBookingLocked || isMultiNight}
                        readOnly={isMultiNight}
                        placeholder="กรอกราคาค่าห้อง..."
                        className={`w-full border rounded-2xl pl-9 pr-3 py-3 text-lg font-black focus:ring-2 focus:ring-indigo-600 focus:border-indigo-600 disabled:opacity-80 transition-all shadow-xs ${
                          targetTotal > 0 && actualPrice !== '' && diff < 0 ? 'border-red-300 bg-red-50 text-red-700' : targetTotal > 0 && actualPrice !== '' && diff > 0 ? 'border-emerald-300 bg-emerald-50 text-emerald-700' : 'border-slate-300/80 bg-white text-slate-900'
                        }`}
                      />
                    </div>
                    {renderFieldHistory('actual_price')}
                  </div>
                );
              })()}

              {/* Dynamic Pricing Info */}
              {dynamicPricingDetails && (dynamicPricingDetails.weekendSurcharge > 0 || dynamicPricingDetails.holidaySurcharge > 0 || dynamicPricingDetails.lowOccupancySurcharge > 0 || dynamicPricingDetails.isSurgeDisabled) && (
                <div className="bg-slate-50 rounded-xl p-2.5 text-xs text-slate-600 border border-slate-200">
                  <span className="font-bold text-slate-700">⚡ ปรับราคาอัตโนมัติ: </span>
                  {dynamicPricingDetails.weekendSurcharge > 0 && <span>สุดสัปดาห์ +{dynamicPricingDetails.weekendSurcharge}บ. </span>}
                  {dynamicPricingDetails.holidaySurcharge > 0 && <span>เทศกาล +{dynamicPricingDetails.holidaySurcharge}บ. </span>}
                  {dynamicPricingDetails.lowOccupancySurcharge > 0 && <span>ห้องเหลือน้อย +{dynamicPricingDetails.lowOccupancySurcharge}บ. </span>}
                  {dynamicPricingDetails.isSurgeDisabled && <span className="text-orange-600">ยกเลิกบวกห้องเหลือน้อยหลัง {dynamicPricingDetails.surgeDisableTimeString}</span>}
                </div>
              )}

              {/* แจกแจงรายวัน: แสดงอัตโนมัติเมื่อพัก 2 คืนขึ้นไป */}
              {activeTab === 'overnight' && dailyBreakdown.length > 1 && (
                <div className="border border-slate-200 rounded-xl overflow-hidden text-xs">
                  <div className="bg-slate-50 p-2 font-bold text-slate-700 border-b border-slate-200">
                    📌 แจกแจงรายวัน ({dailyBreakdown.length} คืน)
                  </div>
                  <table className="w-full">
                    <thead className="bg-slate-100 text-slate-500">
                      <tr>
                        <th className="p-2 text-left">วันที่</th>
                        <th className="p-2 text-right">ราคาเป้าหมาย</th>
                        <th className="p-2 text-right">ราคาขายจริง</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dailyBreakdown.map(day => {
                        let colorClass = "text-slate-800 border-slate-200 bg-white";
                        let icon = "";
                        const dayClosed = isExistingBooking && isDateStrClosedDay(day.date);
                        if (Number(day.targetPrice) > 0 && day.isOverride && day.actualPrice !== '') {
                          if (Number(day.actualPrice) < Number(day.targetPrice)) {
                            colorClass = "text-red-600 border-red-300 bg-red-50";
                            icon = "🔻";
                          } else if (Number(day.actualPrice) > Number(day.targetPrice)) {
                            colorClass = "text-emerald-600 border-emerald-300 bg-emerald-50";
                            icon = "🔺";
                          }
                        }
                        return (
                          <tr key={day.date} className="border-t border-slate-100">
                            <td className="p-2 font-medium">
                              {new Date(day.date).toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short' })}
                              {dayClosed && (
                                <span className="ml-1 text-[10px] font-bold px-1 py-0.5 rounded bg-slate-200 text-slate-600" title="คืนนี้อยู่ในรอบวันที่ปิดวัน (Close Day) ไปแล้ว ไม่สามารถแก้ไขย้อนหลังได้">
                                  🔒 ปิดวันแล้ว
                                </span>
                              )}
                            </td>
                            <td className="p-2 text-right text-slate-400">{Number(day.targetPrice) > 0 ? `฿${day.targetPrice}` : '-'}</td>
                            <td className="p-1 text-right">
                              <div className="relative inline-block">
                                {icon && <span className="absolute left-1.5 top-1/2 -translate-y-1/2 text-[10px]">{icon}</span>}
                                <input 
                                  type="number" min="0"
                                  value={day.actualPrice}
                                  placeholder="0"
                                  onChange={e => updateDailyActualPrice(day.date, e.target.value)}
                                  disabled={isBookingLocked || dayClosed}
                                  className={`w-24 border rounded pl-6 pr-2 py-1 text-right font-bold transition-colors disabled:opacity-60 ${colorClass}`}
                                />
                              </div>
                              {renderFieldHistory(`daily_rate_${day.date}`)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {/* บริการเสริม (Add-ons) */}
              {true && (
                <div className="pt-1">
                  <div className="flex justify-between items-center mb-1.5">
                    <button
                      type="button"
                      onClick={() => setShowAddonsSection(prev => !prev)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-bold border transition-colors ${
                        showAddonsSection
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-2xs'
                          : 'bg-slate-50 hover:bg-indigo-50 text-slate-700 hover:text-indigo-700 border-slate-200 hover:border-indigo-300'
                      }`}
                    >
                      <span>บริการเสริม (Add-ons)</span>
                      {dailyExtras.length > 0 && (
                        <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-extrabold ${
                          showAddonsSection ? 'bg-white text-indigo-700' : 'bg-indigo-600 text-white'
                        }`}>
                          {dailyExtras.length}
                        </span>
                      )}
                      <span className="text-[10px] opacity-80">{showAddonsSection ? '▴ ซ่อน' : '▾ กดดู'}</span>
                    </button>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const next = !showAddonRecentLogs;
                          setShowAddonRecentLogs(next);
                          if (next) loadRecentAddonLogs();
                        }}
                        className="text-[11px] font-bold text-slate-500 hover:text-indigo-700 flex items-center gap-1"
                      >
                        🕒 ประวัติแก้ไขรายการเสริม
                      </button>
                    </div>
                  </div>

                  {showAddonRecentLogs && (
                    <div className="mb-2 p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-[11px] space-y-1.5">
                      <div className="flex items-center justify-between border-b border-slate-200 pb-1">
                        <span className="font-bold text-slate-700">📜 ประวัติการเพิ่ม/แก้ไขบริการเสริมล่าสุด</span>
                        <div className="flex items-center gap-2">
                          <a
                            href="/activity-log"
                            target="_blank"
                            rel="noreferrer"
                            className="text-indigo-600 hover:underline font-bold"
                          >
                            ดู Log ทั้งหมด (30 วัน) ↗
                          </a>
                          <button
                            type="button"
                            onClick={() => setShowAddonRecentLogs(false)}
                            className="text-slate-400 hover:text-slate-600 font-bold"
                          >
                            ✕
                          </button>
                        </div>
                      </div>
                      {loadingAddonLogs ? (
                        <div className="text-slate-400 py-2 text-center">กำลังโหลดประวัติ...</div>
                      ) : addonRecentLogs.length === 0 ? (
                        <div className="text-slate-400 py-2 text-center">ยังไม่มีประวัติการแก้ไขบริการเสริม</div>
                      ) : (
                        <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
                          {addonRecentLogs.map(log => {
                            const dt = new Date(log.timestamp);
                            const timeLabel = dt.toLocaleDateString('th-TH', { day: 'numeric', month: 'short' }) + ' ' + dt.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
                            return (
                              <div key={log.id} className="bg-white px-2 py-1 rounded border border-slate-100 flex flex-col gap-0.5">
                                <div className="flex items-center justify-between text-[10px] text-slate-500">
                                  <span className="font-bold text-indigo-700">👤 {log.staffName}{log.shiftName && log.shiftName !== log.staffName ? ` (กะ ${log.shiftName})` : ''}</span>
                                  <span>{timeLabel}</span>
                                </div>
                                <div className="text-slate-700 font-medium">{log.details}</div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {showAddonsSection && (room.status !== 'occupied' || extrasManagerUnlocked) && (
                    <>
                      <div className="flex flex-wrap gap-1.5 items-center">
                        {extraSettings.filter(e => e.ui_type === 'quick_button').map(e => (
                          <button 
                            key={e.id}
                            type="button"
                            onClick={() => handleAddExtra(e)}
                            className="bg-slate-50 hover:bg-indigo-50 hover:border-indigo-300 text-slate-700 border border-slate-200 px-2.5 py-1 rounded-xl text-xs font-bold transition-colors flex items-center gap-1"
                            title={e.charge_type === 'per_night' ? 'ค่าเริ่มต้น: ระบุวัน (รายคืน)' : 'ค่าเริ่มต้น: ครั้งเดียว'}
                          >
                            <span>+ {e.name} ({e.price}บ.)</span>
                            <span className="text-[10px] opacity-65">{e.charge_type === 'per_night' ? '📅' : '1️⃣'}</span>
                          </button>
                        ))}

                        <button
                          type="button"
                          onClick={() => setShowOtherExtrasMenu(prev => !prev)}
                          className={`px-2.5 py-1 rounded-xl text-xs font-bold border transition-colors flex items-center gap-1 ${
                            showOtherExtrasMenu
                              ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                              : 'bg-slate-50 hover:bg-indigo-50 text-slate-700 border-slate-200'
                          }`}
                        >
                          <span>+ รายการอื่นๆ / จัดการ</span>
                          <span className="text-[10px]">{showOtherExtrasMenu ? '▴' : '▾'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setShowCustomExtraForm(prev => !prev)}
                          className="bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 px-2.5 py-1 rounded-xl text-xs font-bold transition-colors"
                        >
                          {showCustomExtraForm ? '✕ ปิดฟอร์ม' : '+ พิมพ์รายการเอง'}
                        </button>
                      </div>

                      {/* แผง "+ รายการอื่นๆ / จัดการ" สำหรับเลือกเพิ่มเข้าบิล หรือ เพิ่ม/แก้ไข/ลบ/สลับปุ่มลัด ได้ทันที */}
                      {showOtherExtrasMenu && (
                        <div className="mt-2 p-3 bg-white border-2 border-indigo-200 rounded-xl shadow-md space-y-2.5 text-xs">
                          <div className="flex items-center justify-between border-b border-slate-100 pb-1.5">
                            <span className="font-bold text-slate-800 flex items-center gap-1.5">
                              📂 รายการอื่นๆ & ตั้งค่าบริการเสริม
                            </span>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setShowManageQuickButtonsInMenu(prev => !prev)}
                                className={`px-2 py-0.5 rounded-lg text-[11px] font-bold border transition-colors ${
                                  showManageQuickButtonsInMenu
                                    ? 'bg-amber-50 border-amber-300 text-amber-800'
                                    : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                                }`}
                              >
                                ⚡ จัดการปุ่มลัดด้านบน ({extraSettings.filter(e => e.ui_type === 'quick_button').length})
                              </button>
                              <button
                                type="button"
                                onClick={() => setShowOtherExtrasMenu(false)}
                                className="text-slate-400 hover:text-slate-600 font-bold px-1"
                              >
                                ✕
                              </button>
                            </div>
                          </div>

                          {/* รายการในตัวเลือก (+ รายการอื่นๆ) */}
                          <div className="space-y-1.5 max-h-56 overflow-y-auto pr-0.5">
                            {extraSettings.filter(e => e.ui_type === 'dropdown').length === 0 && (
                              <div className="text-center text-slate-400 py-2 text-[11px]">
                                ไม่มีรายการในตัวเลือกย่อย (สามารถกด + เพิ่มรายการใหม่ด้านล่างได้เลย)
                              </div>
                            )}
                            {extraSettings.filter(e => e.ui_type === 'dropdown').map(item => (
                              <div key={item.id} className="p-1.5 rounded-lg border border-slate-200 bg-slate-50/70 hover:bg-slate-50">
                                {editingExtraSettingId === item.id ? (
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <input
                                      type="text"
                                      value={editExtraSettingName}
                                      onChange={e => setEditExtraSettingName(e.target.value)}
                                      className="flex-1 min-w-[110px] border border-slate-300 rounded px-2 py-1 bg-white font-bold text-slate-800 text-xs"
                                      placeholder="ชื่อรายการ"
                                    />
                                    <input
                                      type="number"
                                      min={1}
                                      value={editExtraSettingPrice}
                                      onChange={e => setEditExtraSettingPrice(e.target.value === '' ? '' : Number(e.target.value))}
                                      className="w-20 border border-slate-300 rounded px-2 py-1 bg-white font-bold text-slate-800 text-right text-xs"
                                      placeholder="ราคา"
                                    />
                                    <select
                                      value={editExtraSettingChargeType}
                                      onChange={e => setEditExtraSettingChargeType(e.target.value as 'one_time' | 'per_night')}
                                      className="border border-slate-300 rounded px-1.5 py-1 bg-white font-bold text-slate-700 text-[11px]"
                                    >
                                      <option value="one_time">1️⃣ ครั้งเดียว</option>
                                      <option value="per_night">📅 ระบุวัน (รายคืน)</option>
                                    </select>
                                    <select
                                      value={editExtraSettingUiType}
                                      onChange={e => setEditExtraSettingUiType(e.target.value as 'quick_button' | 'dropdown')}
                                      className="border border-slate-300 rounded px-1.5 py-1 bg-white font-bold text-slate-700 text-[11px]"
                                    >
                                      <option value="dropdown">📂 ในตัวเลือก</option>
                                      <option value="quick_button">⚡ ปุ่มลัดด้านบน</option>
                                    </select>
                                    <select
                                      value={editExtraSettingReportCat}
                                      onChange={e => setEditExtraSettingReportCat(e.target.value as 'addon' | 'minibar' | 'fine' | 'other')}
                                      className="border border-slate-300 rounded px-1.5 py-1 bg-white font-bold text-slate-700 text-[11px]"
                                      title="หมวดหมู่ในรายงานประจำวัน"
                                    >
                                      <option value="addon">📊 หมวด: ค่าส่วนเสริม</option>
                                      <option value="minibar">📊 หมวด: ค่ามินิบาร์</option>
                                      <option value="fine">📊 หมวด: ค่าปรับ</option>
                                      <option value="other">📊 หมวด: บริการอื่นๆ</option>
                                    </select>
                                    <button
                                      type="button"
                                      disabled={extraSettingSaving}
                                      onClick={() => handleSaveEditExtraSetting(item)}
                                      className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-2.5 py-1 rounded text-[11px]"
                                    >
                                      บันทึก
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setEditingExtraSettingId(null)}
                                      className="bg-slate-200 hover:bg-slate-300 text-slate-700 font-bold px-2 py-1 rounded text-[11px]"
                                    >
                                      ยกเลิก
                                    </button>
                                  </div>
                                ) : (
                                  <div className="flex items-center justify-between gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => handleAddExtra(item)}
                                      className="flex-1 text-left font-bold text-slate-800 hover:text-indigo-700 flex items-center gap-1.5 py-0.5"
                                    >
                                      <span className="bg-indigo-600 text-white w-4 h-4 rounded-full inline-flex items-center justify-center text-[11px] font-black">+</span>
                                      <span>{item.name}</span>
                                      <span className="text-indigo-700 font-extrabold">(฿{Number(item.price).toLocaleString()})</span>
                                    </button>
                                    <div className="flex items-center gap-1 shrink-0">
                                      <button
                                        type="button"
                                        disabled={extraSettingSaving}
                                        onClick={() => handleToggleExtraSettingDefaultChargeType(item)}
                                        title="สลับค่าเริ่มต้น: คิดครั้งเดียว หรือ ระบุวัน (รายคืน)"
                                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold border transition-colors ${
                                          item.charge_type === 'per_night'
                                            ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                                        }`}
                                      >
                                        {item.charge_type === 'per_night' ? '📅 รายคืน' : '1️⃣ ครั้งเดียว'}
                                      </button>
                                      <button
                                        type="button"
                                        disabled={extraSettingSaving}
                                        onClick={() => handleToggleExtraSettingUiType(item)}
                                        title="ย้ายไปแสดงเป็นปุ่มลัดด้านบน"
                                        className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 transition-colors"
                                      >
                                        ⚡ ขึ้นปุ่มลัด
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleStartEditExtraSetting(item)}
                                        title="แก้ไขชื่อ/ราคา"
                                        className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-white hover:bg-slate-100 text-slate-600 border border-slate-200"
                                      >
                                        ✏️
                                      </button>
                                      <button
                                        type="button"
                                        disabled={extraSettingSaving}
                                        onClick={() => handleDeleteExtraSetting(item)}
                                        title="ลบรายการนี้"
                                        className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200"
                                      >
                                        🗑️
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>

                          {/* ส่วนจัดการปุ่มลัดด้านบน (กรณีต้องการแก้ราคา/ลบ หรือย้ายปุ่มลัดลงมาไว้ในตัวเลือก) */}
                          {showManageQuickButtonsInMenu && (
                            <div className="pt-2 border-t border-slate-200 space-y-1.5">
                              <div className="text-[11px] font-bold text-amber-800 flex items-center justify-between">
                                <span>⚡ รายการที่เป็นปุ่มลัดด้านบน (คลิกเพื่อแก้ไข หรือย้ายเข้าตัวเลือก)</span>
                              </div>
                              {extraSettings.filter(e => e.ui_type === 'quick_button').map(item => (
                                <div key={item.id} className="p-1.5 rounded-lg border border-amber-200 bg-amber-50/40">
                                  {editingExtraSettingId === item.id ? (
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <input
                                        type="text"
                                        value={editExtraSettingName}
                                        onChange={e => setEditExtraSettingName(e.target.value)}
                                        className="flex-1 min-w-[110px] border border-slate-300 rounded px-2 py-1 bg-white font-bold text-slate-800 text-xs"
                                      />
                                      <input
                                        type="number"
                                        min={1}
                                        value={editExtraSettingPrice}
                                        onChange={e => setEditExtraSettingPrice(e.target.value === '' ? '' : Number(e.target.value))}
                                        className="w-20 border border-slate-300 rounded px-2 py-1 bg-white font-bold text-slate-800 text-right text-xs"
                                      />
                                      <select
                                        value={editExtraSettingChargeType}
                                        onChange={e => setEditExtraSettingChargeType(e.target.value as 'one_time' | 'per_night')}
                                        className="border border-slate-300 rounded px-1.5 py-1 bg-white font-bold text-slate-700 text-[11px]"
                                      >
                                        <option value="one_time">1️⃣ ครั้งเดียว</option>
                                        <option value="per_night">📅 ระบุวัน (รายคืน)</option>
                                      </select>
                                      <select
                                        value={editExtraSettingUiType}
                                        onChange={e => setEditExtraSettingUiType(e.target.value as 'quick_button' | 'dropdown')}
                                        className="border border-slate-300 rounded px-1.5 py-1 bg-white font-bold text-slate-700 text-[11px]"
                                      >
                                        <option value="quick_button">⚡ ปุ่มลัดด้านบน</option>
                                        <option value="dropdown">📂 ในตัวเลือก</option>
                                      </select>
                                      <select
                                        value={editExtraSettingReportCat}
                                        onChange={e => setEditExtraSettingReportCat(e.target.value as 'addon' | 'minibar' | 'fine' | 'other')}
                                        className="border border-slate-300 rounded px-1.5 py-1 bg-white font-bold text-slate-700 text-[11px]"
                                        title="หมวดหมู่ในรายงานประจำวัน"
                                      >
                                        <option value="addon">📊 หมวด: ค่าส่วนเสริม</option>
                                        <option value="minibar">📊 หมวด: ค่ามินิบาร์</option>
                                        <option value="fine">📊 หมวด: ค่าปรับ</option>
                                        <option value="other">📊 หมวด: บริการอื่นๆ</option>
                                      </select>
                                      <button
                                        type="button"
                                        disabled={extraSettingSaving}
                                        onClick={() => handleSaveEditExtraSetting(item)}
                                        className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-2.5 py-1 rounded text-[11px]"
                                      >
                                        บันทึก
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setEditingExtraSettingId(null)}
                                        className="bg-slate-200 hover:bg-slate-300 text-slate-700 font-bold px-2 py-1 rounded text-[11px]"
                                      >
                                        ยกเลิก
                                      </button>
                                    </div>
                                  ) : (
                                    <div className="flex items-center justify-between gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() => handleAddExtra(item)}
                                        className="flex-1 text-left font-bold text-slate-800 hover:text-indigo-700 flex items-center gap-1.5 py-0.5"
                                      >
                                        <span className="text-amber-600">⚡</span>
                                        <span>{item.name}</span>
                                        <span className="text-indigo-700 font-extrabold">(฿{Number(item.price).toLocaleString()})</span>
                                      </button>
                                      <div className="flex items-center gap-1 shrink-0">
                                        <button
                                          type="button"
                                          disabled={extraSettingSaving}
                                          onClick={() => handleToggleExtraSettingDefaultChargeType(item)}
                                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold border transition-colors ${
                                            item.charge_type === 'per_night'
                                              ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                                              : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                                          }`}
                                        >
                                          {item.charge_type === 'per_night' ? '📅 รายคืน' : '1️⃣ ครั้งเดียว'}
                                        </button>
                                        <button
                                          type="button"
                                          disabled={extraSettingSaving}
                                          onClick={() => handleToggleExtraSettingUiType(item)}
                                          title="ย้ายลงมาไว้ในตัวเลือก (+ รายการอื่นๆ)"
                                          className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-white hover:bg-slate-100 text-slate-700 border border-slate-200"
                                        >
                                          📂 ลงตัวเลือก
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => handleStartEditExtraSetting(item)}
                                          className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-white hover:bg-slate-100 text-slate-600 border border-slate-200"
                                        >
                                          ✏️
                                        </button>
                                        <button
                                          type="button"
                                          disabled={extraSettingSaving}
                                          onClick={() => handleDeleteExtraSetting(item)}
                                          className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200"
                                        >
                                          🗑️
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}

                          {/* ฟอร์มเพิ่มรายการบริการเสริมใหม่ถาวร */}
                          <div className="pt-2 border-t border-slate-100">
                            {!showAddNewExtraSettingForm ? (
                              <button
                                type="button"
                                onClick={() => setShowAddNewExtraSettingForm(true)}
                                className="w-full py-1.5 rounded-lg border border-dashed border-indigo-300 bg-indigo-50/50 hover:bg-indigo-50 text-indigo-700 font-bold text-xs transition-colors"
                              >
                                + เพิ่มรายการบริการเสริมใหม่ (บันทึกไว้ใช้ตลอด)
                              </button>
                            ) : (
                              <div className="p-2 bg-indigo-50/60 border border-indigo-200 rounded-lg space-y-2">
                                <div className="text-[11px] font-bold text-indigo-900">✨ เพิ่มรายการบริการเสริมใหม่</div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <input
                                    type="text"
                                    placeholder="ชื่อบริการเสริม (เช่น เช่าเตาปิ้งย่าง)"
                                    value={newExtraSettingName}
                                    onChange={e => setNewExtraSettingName(e.target.value)}
                                    className="flex-1 min-w-[130px] border border-slate-300 rounded-lg px-2 py-1 bg-white font-bold text-slate-800 text-xs"
                                  />
                                  <input
                                    type="number"
                                    min={1}
                                    placeholder="ราคา (บาท)"
                                    value={newExtraSettingPrice}
                                    onChange={e => setNewExtraSettingPrice(e.target.value === '' ? '' : Number(e.target.value))}
                                    className="w-24 border border-slate-300 rounded-lg px-2 py-1 bg-white font-bold text-slate-800 text-right text-xs"
                                  />
                                </div>
                                <div className="flex flex-wrap items-center justify-between gap-1.5">
                                  <div className="flex items-center gap-1.5">
                                    <select
                                      value={newExtraSettingChargeType}
                                      onChange={e => setNewExtraSettingChargeType(e.target.value as 'one_time' | 'per_night')}
                                      className="border border-slate-300 rounded-lg px-2 py-1 bg-white font-bold text-slate-700 text-[11px]"
                                    >
                                      <option value="one_time">1️⃣ คิดครั้งเดียว</option>
                                      <option value="per_night">📅 ระบุวัน (รายคืน)</option>
                                    </select>
                                    <select
                                      value={newExtraSettingUiType}
                                      onChange={e => setNewExtraSettingUiType(e.target.value as 'quick_button' | 'dropdown')}
                                      className="border border-slate-300 rounded-lg px-2 py-1 bg-white font-bold text-slate-700 text-[11px]"
                                    >
                                      <option value="dropdown">📂 ไว้ใน + รายการอื่นๆ</option>
                                      <option value="quick_button">⚡ แสดงเป็นปุ่มลัดด้านบน</option>
                                    </select>
                                    <select
                                      value={newExtraSettingReportCat}
                                      onChange={e => setNewExtraSettingReportCat(e.target.value as 'addon' | 'minibar' | 'fine' | 'other')}
                                      className="border border-slate-300 rounded-lg px-2 py-1 bg-white font-bold text-slate-700 text-[11px]"
                                      title="หมวดหมู่ในรายงานประจำวัน"
                                    >
                                      <option value="addon">📊 หมวด: ค่าส่วนเสริม</option>
                                      <option value="minibar">📊 หมวด: ค่ามินิบาร์</option>
                                      <option value="fine">📊 หมวด: ค่าปรับ</option>
                                      <option value="other">📊 หมวด: บริการอื่นๆ</option>
                                    </select>
                                  </div>
                                  <div className="flex items-center gap-1">
                                    <button
                                      type="button"
                                      disabled={extraSettingSaving || !newExtraSettingName.trim() || !newExtraSettingPrice || Number(newExtraSettingPrice) <= 0}
                                      onClick={handleCreateExtraSetting}
                                      className="bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 text-white font-bold px-3 py-1 rounded-lg text-xs"
                                    >
                                      บันทึก
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setShowAddNewExtraSettingForm(false)}
                                      className="bg-slate-200 hover:bg-slate-300 text-slate-700 font-bold px-2.5 py-1 rounded-lg text-xs"
                                    >
                                      ยกเลิก
                                    </button>
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      )}

                      {showCustomExtraForm && (
                        <div className="mt-2 p-2.5 bg-indigo-50/60 border border-indigo-200 rounded-xl flex flex-wrap items-center gap-1.5 text-xs">
                          <input
                            type="text"
                            placeholder="ชื่อรายการเสริม (เฉพาะบิลนี้)..."
                            value={customExtraName}
                            onChange={e => setCustomExtraName(e.target.value)}
                            className="flex-1 min-w-[120px] border border-slate-300 rounded-lg px-2 py-1.5 bg-white font-bold text-slate-800"
                          />
                          <input
                            type="number"
                            min={1}
                            placeholder="ราคา"
                            value={customExtraPrice}
                            onChange={e => setCustomExtraPrice(e.target.value === '' ? '' : Number(e.target.value))}
                            className="w-20 border border-slate-300 rounded-lg px-2 py-1.5 bg-white font-bold text-slate-800 text-right"
                          />
                          <select
                            value={customExtraChargeType}
                            onChange={e => setCustomExtraChargeType(e.target.value as 'one_time' | 'per_night')}
                            className="border border-slate-300 rounded-lg px-2 py-1.5 bg-white font-bold text-slate-700"
                          >
                            <option value="one_time">1️⃣ ครั้งเดียว</option>
                            <option value="per_night">📅 ระบุวัน (รายคืน)</option>
                          </select>
                          <button
                            type="button"
                            onClick={handleAddCustomExtraInline}
                            disabled={!customExtraName.trim() || !customExtraPrice || Number(customExtraPrice) <= 0}
                            className="bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 text-white font-bold px-3 py-1.5 rounded-lg transition-colors"
                          >
                            เพิ่มลงบิล
                          </button>
                        </div>
                      )}
                    </>
                  )}

                  {dailyExtras.length > 0 && (
                    <div className="mt-2 space-y-2 bg-slate-50/80 p-2 rounded-xl border border-slate-100 text-xs">
                      {dailyExtras.map(ext => {
                        const showDaySchedule = Boolean(ext.isPerNight && Array.isArray(ext.dailySchedule) && ext.dailySchedule.length >= 1);
                        const activeDaysCount = showDaySchedule
                          ? ext.dailySchedule.filter((d: any) => d.enabled && !d.isVoided).length
                          : 1;

                        return (
                          <div key={ext.id} className="bg-white p-2 rounded-lg border border-slate-200 space-y-1.5">
                            <div className="flex flex-wrap justify-between items-center gap-1.5">
                              <div className="flex flex-col">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-bold text-slate-800">
                                    {ext.name}
                                  </span>
                                  <span className="text-[11px] font-semibold text-indigo-600">
                                    (฿{Number(ext.price).toLocaleString()}{ext.isPerNight ? '/คืน' : '/หน่วย'})
                                  </span>
                                  {/* ปุ่มสลับ 1️⃣ ครั้งเดียว <-> 📅 ระบุวัน ได้อิสระในทุกรายการ */}
                                  {!isBookingLocked && !ext.isSaved && (
                                    <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-[10px] font-bold">
                                      <button
                                        type="button"
                                        onClick={() => handleToggleExtraChargeMode(ext.id, false)}
                                        className={`px-1.5 py-0.5 rounded-md transition-colors ${
                                          !ext.isPerNight
                                            ? 'bg-white text-indigo-700 shadow-sm font-extrabold'
                                            : 'text-slate-500 hover:text-slate-800'
                                        }`}
                                      >
                                        1️⃣ ครั้งเดียว
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleToggleExtraChargeMode(ext.id, true)}
                                        className={`px-1.5 py-0.5 rounded-md transition-colors ${
                                          ext.isPerNight
                                            ? 'bg-indigo-600 text-white shadow-sm font-extrabold'
                                            : 'text-slate-500 hover:text-slate-800'
                                        }`}
                                      >
                                        📅 ระบุวัน
                                      </button>
                                    </div>
                                  )}
                                </div>
                                {showDaySchedule && (
                                  <span className="text-[10px] text-slate-500">
                                    เลือก {activeDaysCount} จาก {ext.dailySchedule.length} คืน (ติ๊กเลือกวันและปรับจำนวนรายวันได้)
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-2">
                                {!showDaySchedule && (
                                  <div className="flex items-center gap-1 bg-slate-50 border border-slate-200 rounded-md px-1 py-0.5">
                                    <button
                                      type="button"
                                      disabled={isBookingLocked || (Number(ext.qty) || 1) <= 1}
                                      onClick={() => handleChangeExtraQty(ext.id, -1)}
                                      className="w-4 h-4 flex items-center justify-center text-slate-600 hover:text-indigo-700 font-bold disabled:opacity-30"
                                    >
                                      -
                                    </button>
                                    <span className="w-4 text-center font-bold text-slate-800">{ext.qty || 1}</span>
                                    <button
                                      type="button"
                                      disabled={isBookingLocked}
                                      onClick={() => handleChangeExtraQty(ext.id, 1)}
                                      className="w-4 h-4 flex items-center justify-center text-slate-600 hover:text-indigo-700 font-bold disabled:opacity-30"
                                    >
                                      +
                                    </button>
                                  </div>
                                )}
                                <span className="font-black text-indigo-900">฿{extraLineTotal(ext).toLocaleString()}</span>
                                {(room.status !== 'occupied' || extrasManagerUnlocked) && (
                                  <button type="button" onClick={() => handleRemoveExtra(ext.id)} className="text-rose-500 font-bold ml-1 hover:text-rose-700">✕</button>
                                )}
                              </div>
                            </div>

                            {showDaySchedule && (
                              <div className="pt-1.5 border-t border-slate-100 space-y-1">
                                {ext.dailySchedule.map((day: any, dIdx: number) => {
                                  const dObj = new Date(day.date);
                                  const dateLabel = dObj.toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short' });
                                  const dayTotal = day.enabled && !day.isVoided ? Number(ext.price) * (Number(day.qty) || 1) : 0;
                                  const isFutureDay = dIdx > 0;
                                  return (
                                    <div
                                      key={day.date}
                                      className={`flex items-center justify-between px-2 py-1 rounded-md text-[11px] ${
                                        day.isVoided
                                          ? 'bg-rose-50/60 text-slate-400'
                                          : day.enabled
                                          ? 'bg-indigo-50/40 text-slate-700'
                                          : 'bg-slate-50 text-slate-400'
                                      }`}
                                    >
                                      <label className="flex items-center gap-1.5 cursor-pointer select-none">
                                        <input
                                          type="checkbox"
                                          checked={Boolean(day.enabled && !day.isVoided)}
                                          disabled={isBookingLocked || Boolean(day.isVoided)}
                                          onChange={() => handleToggleExtraDay(ext.id, day.date)}
                                          className="w-3.5 h-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                                        />
                                        <span className={`font-semibold ${day.isVoided ? 'line-through text-slate-400' : ''}`}>
                                          คืนที่ {dIdx + 1} ({dateLabel})
                                        </span>
                                        {isFutureDay && day.enabled && !day.isVoided && (
                                          <span className="text-[9px] bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded font-bold">
                                            รอตัดบิลวันจริง
                                          </span>
                                        )}
                                        {day.isVoided && (
                                          <span className="text-[10px] text-rose-500 font-bold no-underline">
                                            (ยกเลิกแล้ว)
                                          </span>
                                        )}
                                      </label>
                                      <div className="flex items-center gap-2">
                                        {day.enabled && !day.isVoided && (
                                          <div className="flex items-center gap-1 bg-white border border-slate-200 rounded-md px-1 py-0.5">
                                            <button
                                              type="button"
                                              disabled={isBookingLocked || (Number(day.qty) || 1) <= 1}
                                              onClick={() => handleChangeExtraDayQty(ext.id, day.date, -1)}
                                              className="w-4 h-4 flex items-center justify-center text-slate-600 hover:text-indigo-700 font-bold disabled:opacity-30"
                                            >
                                              -
                                            </button>
                                            <span className="w-4 text-center font-bold text-slate-800">{day.qty || 1}</span>
                                            <button
                                              type="button"
                                              disabled={isBookingLocked}
                                              onClick={() => handleChangeExtraDayQty(ext.id, day.date, 1)}
                                              className="w-4 h-4 flex items-center justify-center text-slate-600 hover:text-indigo-700 font-bold disabled:opacity-30"
                                            >
                                              +
                                            </button>
                                          </div>
                                        )}
                                        <span className={`w-14 text-right font-bold ${day.isVoided ? 'line-through text-slate-400' : day.enabled ? 'text-indigo-900' : 'text-slate-400'}`}>
                                          ฿{dayTotal.toLocaleString()}
                                        </span>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Extras PIN Prompt Modal */}
              {showExtrasPinPrompt && (
                <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center z-[70] backdrop-blur-sm p-4">
                  <div className="bg-white rounded-xl shadow-xl w-full max-w-sm overflow-hidden">
                    <div className="bg-slate-800 p-4 text-white">
                      <h3 className="font-bold text-lg">ปลดล็อกแก้ไขข้อมูล (Admin/Manager)</h3>
                    </div>
                    <div className="p-4 space-y-4">
                      <div>
                        <label className="block text-sm font-bold text-slate-700 mb-1">รหัส PIN ผู้จัดการ/Admin (กรอกทุกครั้ง)</label>
                        <input 
                          type="password" 
                          value={extrasPin}
                          onChange={(e) => setExtrasPin(e.target.value)}
                          className="w-full border border-slate-300 rounded-lg p-3 text-center text-xl font-mono tracking-widest focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                          placeholder="****"
                          autoFocus
                          maxLength={6}
                        />
                      </div>
                      {extrasPinError && <div className="p-3 bg-red-50 text-red-600 text-sm rounded-lg border border-red-100 font-medium">{extrasPinError}</div>}
                      <div className="flex gap-2 pt-2">
                        <button type="button" onClick={() => { setShowExtrasPinPrompt(false); setExtrasPinError(''); setExtrasPin(''); }} className="flex-1 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold py-3 px-4 rounded-xl transition-colors">ยกเลิก</button>
                        <button type="button" onClick={handleVerifyExtrasPin} disabled={loading || !extrasPin} className="flex-1 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 text-white font-bold py-3 px-4 rounded-xl transition-colors shadow-sm shadow-blue-200">ยืนยัน</button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* ประวัติการรับชำระเงินที่ผ่านมา */}
              {pastPayments.length > 0 && (
                <div className="pt-2 border-t border-slate-100">
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-bold text-slate-600">ประวัติชำระเงินเดิม</label>
                    {extrasManagerUnlocked && (
                      <span className="text-[10.5px] font-bold text-amber-700">🔓 กด ✏️ เพื่อแก้ไขวิธีชำระ/ยอดเงิน</span>
                    )}
                  </div>
                  <div className="space-y-1.5 bg-slate-50 p-2.5 rounded-xl border border-slate-100 text-xs">
                    {pastPayments.map(p => {
                      const isVoidPay = String(p.category || '').includes('Voided');
                      const isRefundRow = String(p.category || '').includes('คืนเงินทอน');
                      const closedDay = isTxClosedDay(p.created_at);
                      const isEditingThisPay = !isVoidPay && !isRefundRow && extrasManagerUnlocked && !closedDay && editingPayTxId === p.id;
                      const shiftLocMatch = p.notes?.match(/\[SHIFT_LOC:([^\]]+)\]/);
                      const pShiftLoc = shiftLocMatch ? shiftLocMatch[1] : null;
                      const isCrossLocPay = Boolean(pShiftLoc && roomLocation && pShiftLoc !== roomLocation);
                      const txTimeMatch = p.notes?.match(/\[TXTIME:([^\]]+)\]/);
                      const cleanTransferTime = txTimeMatch
                        ? txTimeMatch[1].replace('T', ' ')
                        : p.notes && p.notes.includes('โอนเวลา:')
                        ? p.notes.split('โอนเวลา:')[1].replace(/\[[^\]]+\]/g, '').trim()
                        : p.notes && p.notes.includes('รูดบัตรเวลา:')
                        ? p.notes.split('รูดบัตรเวลา:')[1].replace(/\[[^\]]+\]/g, '').trim()
                        : null;
                      const createdStr = new Date(p.created_at).toLocaleString('th-TH', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
                      return (
                      <div key={p.id} className="py-1.5 border-b border-slate-200/60 last:border-0 space-y-2">
                        <div className="flex justify-between items-start gap-2">
                          <div className={`space-y-0.5 ${isVoidPay ? 'line-through text-slate-400 opacity-60' : ''}`}>
                            <div className="font-bold text-slate-700 flex items-center gap-1.5 flex-wrap">
                              <span>{formatPastPaymentLabel(p)}{isVoidPay ? ' (ยกเลิกแล้ว)' : ''}</span>
                              {cleanTransferTime && (
                                <span className="text-[11px] font-semibold text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded border border-blue-200">
                                  เวลาสลิป: {cleanTransferTime}
                                </span>
                              )}
                              {isCrossLocPay && (
                                <span className="text-[10px] font-black text-amber-800 bg-amber-100 px-1.5 py-0.5 rounded border border-amber-300">
                                  ⚡ รับข้ามสาขา (กะ{pShiftLoc})
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] text-slate-500">
                              ผู้รับ: <b className="text-slate-700">{p.staff_name || '-'}</b>
                              {pShiftLoc ? ` (กะ${pShiftLoc})` : ''} • บันทึกเมื่อ {createdStr}
                            </div>
                            {renderFieldHistory(`tx_${p.id}`)}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className={`font-black ${isVoidPay ? 'line-through text-slate-400' : isRefundRow ? 'text-rose-600' : 'text-emerald-600'}`}>
                              {isRefundRow ? '-' : ''}฿{Math.abs(p.amount).toLocaleString()}
                            </span>
                            {extrasManagerUnlocked && !isVoidPay && !isRefundRow && (
                              closedDay ? (
                                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-200 text-slate-600" title="รายการนี้อยู่ในรอบวันที่ปิดวัน (Close Day) ไปแล้ว ไม่สามารถแก้ไขย้อนหลังได้">
                                  🔒 ปิดวันแล้ว
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => isEditingThisPay ? setEditingPayTxId(null) : startEditPastPayment(p)}
                                  className="px-2 py-0.5 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300 text-[10.5px] font-bold transition-colors"
                                >
                                  {isEditingThisPay ? '✕ ปิด' : '✏️ แก้ไข'}
                                </button>
                              )
                            )}
                          </div>
                        </div>

                        {isEditingThisPay && (
                          <div className="p-2.5 rounded-xl bg-amber-50/90 border border-amber-300 space-y-2 text-xs">
                            <div className="font-black text-amber-900 flex items-center justify-between">
                              <span>✏️ แก้ไขประวัติชำระเงิน (โดย {extrasManagerName})</span>
                              <button
                                type="button"
                                onClick={() => {
                                  if (window.confirm(`ยืนยันยกเลิกรายการชำระเงิน "${formatPastPaymentLabel(p)} ฿${Math.abs(Number(p.amount)).toLocaleString()}" หรือไม่?`)) {
                                    handleSaveEditedPastPayment(p, true);
                                  }
                                }}
                                className="px-2 py-0.5 rounded bg-rose-100 hover:bg-rose-200 text-rose-700 border border-rose-300 text-[10.5px] font-bold"
                              >
                                🗑️ ยกเลิก (Void)
                              </button>
                            </div>

                            <div className="grid grid-cols-3 gap-1.5">
                              <button
                                type="button"
                                onClick={() => setEditPayMethod('cash')}
                                className={`py-1.5 px-2 rounded-lg font-bold border text-[11px] ${
                                  editPayMethod === 'cash'
                                    ? 'bg-emerald-600 text-white border-emerald-600'
                                    : 'bg-white text-slate-700 border-slate-300'
                                }`}
                              >
                                💵 เงินสด
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditPayMethod('transfer')}
                                className={`py-1.5 px-2 rounded-lg font-bold border text-[11px] ${
                                  editPayMethod === 'transfer'
                                    ? 'bg-indigo-600 text-white border-indigo-600'
                                    : 'bg-white text-slate-700 border-slate-300'
                                }`}
                              >
                                📱 โอนเงิน
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditPayMethod('credit_card')}
                                className={`py-1.5 px-2 rounded-lg font-bold border text-[11px] ${
                                  editPayMethod === 'credit_card'
                                    ? 'bg-blue-600 text-white border-blue-600'
                                    : 'bg-white text-slate-700 border-slate-300'
                                }`}
                              >
                                💳 บัตรเครดิต
                              </button>
                            </div>

                            {editPayMethod === 'transfer' && (
                              <div className="flex flex-wrap items-center gap-2">
                                <div className="flex items-center gap-1">
                                  <span className="font-bold text-slate-600">ธนาคาร:</span>
                                  {bankAccounts.map(b => (
                                    <button
                                      key={b}
                                      type="button"
                                      onClick={() => setEditPayBank(b)}
                                      className={`px-2 py-0.5 rounded font-bold border text-[11px] ${
                                        editPayBank === b
                                          ? 'bg-indigo-600 text-white border-indigo-600'
                                          : 'bg-white text-slate-700 border-slate-300'
                                      }`}
                                    >
                                      {b}
                                    </button>
                                  ))}
                                </div>
                                <div className="flex items-center gap-1 flex-1 min-w-[170px]">
                                  <span className="font-bold text-slate-600 whitespace-nowrap">เวลาสลิป:</span>
                                  <input
                                    type="datetime-local"
                                    value={editPaySlipTime}
                                    onChange={e => setEditPaySlipTime(e.target.value)}
                                    className="border border-slate-300 rounded px-1.5 py-0.5 text-[11px] bg-white text-slate-800 flex-1"
                                  />
                                </div>
                              </div>
                            )}

                            <div className="flex items-center justify-between gap-2 pt-1">
                              <div className="flex items-center gap-1.5">
                                <span className="font-bold text-slate-700">จำนวนเงิน (฿):</span>
                                <input
                                  type="number"
                                  min={1}
                                  value={editPayAmount}
                                  onChange={e => setEditPayAmount(e.target.value === '' ? '' : Number(e.target.value))}
                                  className="w-24 border border-amber-400 rounded-lg px-2 py-1 text-right font-black text-slate-900 bg-white"
                                />
                              </div>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setEditingPayTxId(null)}
                                  className="px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-slate-600 font-bold"
                                >
                                  ยกเลิก
                                </button>
                                <button
                                  type="button"
                                  disabled={loading}
                                  onClick={() => handleSaveEditedPastPayment(p, false)}
                                  className="px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-black shadow-2xs"
                                >
                                  💾 บันทึก
                                </button>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* วิธีชำระเงิน (Quick Payment Method Selector) */}
              {room.status !== 'occupied' && (
                <div ref={paymentSectionRef} className="pt-1">
                  <div className="flex justify-between items-center mb-1.5">
                    <label className="text-xs font-bold text-slate-600">วิธีชำระเงิน</label>
                    <button 
                      type="button" 
                      onClick={() => setIsSplitPayment(!isSplitPayment)}
                      className="text-[11px] text-indigo-600 font-bold hover:underline"
                    >
                      {isSplitPayment ? '✓ ชำระเต็มยอด' : 'จ่ายแยกช่องทาง (Split)'}
                    </button>
                  </div>

                  {!isSplitPayment ? (
                    <div className="space-y-2">
                      <div className="grid grid-cols-4 gap-1.5">
                        <button
                          type="button"
                          disabled={isCrossLocation}
                          onClick={() => {
                            if (isCrossLocation) return;
                            setPaymentMethod('cash');
                            setPaymentTime('');
                          }}
                          title={isCrossLocation ? 'ห้ามรับเงินสดข้ามสถานที่' : 'ชำระด้วยเงินสด'}
                          className={`py-2 px-1.5 rounded-xl text-xs font-bold flex flex-col items-center justify-center gap-0.5 border transition-all ${
                            isCrossLocation
                              ? 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed opacity-60'
                              : paymentMethod === 'cash'
                              ? 'bg-emerald-50 border-emerald-500 text-emerald-700 shadow-xs'
                              : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          <span>💵 เงินสด</span>
                          {isCrossLocation && <span className="text-[9px] text-rose-500 font-normal">ห้ามข้ามสาขา</span>}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (paymentMethod !== 'transfer') {
                              setPaymentTime(formatDateTimeLocal(getNow()));
                            }
                            setPaymentMethod('transfer');
                          }}
                          className={`py-2 px-1.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1 border transition-all ${
                            paymentMethod === 'transfer'
                              ? 'bg-blue-50 border-blue-500 text-blue-700 shadow-xs'
                              : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          <span>📱</span> โอนเงิน
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (paymentMethod !== 'credit') {
                              setPaymentTime(formatDateTimeLocal(getNow()));
                            }
                            setPaymentMethod('credit');
                          }}
                          className={`py-2 px-1.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1 border transition-all ${
                            paymentMethod === 'credit'
                              ? 'bg-purple-50 border-purple-500 text-purple-700 shadow-xs'
                              : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          <span>💳</span> บัตร
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPaymentMethod('none');
                            setPaymentTime('');
                          }}
                          className={`py-2 px-1.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1 border transition-all ${
                            paymentMethod === 'none'
                              ? 'bg-amber-50 border-amber-500 text-amber-800 shadow-xs'
                              : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          <span>⏳</span> จ่ายหน้างาน
                        </button>
                      </div>

                      {paymentMethod === 'cash' && !isCrossLocation && (
                        <div className="bg-emerald-50/50 p-2.5 rounded-xl border border-emerald-100 flex items-center justify-between text-xs">
                          <span className="text-slate-600 font-medium">รับเงินสดมา:</span>
                          <div className="flex items-center gap-2">
                            <input 
                              ref={receivedCashInputRef}
                              type="number"
                              value={receivedCash}
                              onChange={e => setReceivedCash(e.target.value === '' ? '' : Number(e.target.value))}
                              placeholder={String(totalToPay)}
                              className="w-24 border border-emerald-300 rounded-lg px-2 py-1 text-right font-bold bg-white text-emerald-900"
                            />
                            {Number(receivedCash) > totalToPay && (
                              <span className="text-emerald-700 font-bold">
                                ทอน: ฿{Number(receivedCash) - totalToPay}
                              </span>
                            )}
                          </div>
                        </div>
                      )}

                      {paymentMethod === 'transfer' && (
                        <div className="bg-blue-50/50 p-2.5 rounded-xl border border-blue-100 flex flex-col gap-2 text-xs">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-[11px] font-bold text-blue-800 mr-1">เข้าบัญชี:</span>
                            {bankAccounts.map(bank => (
                              <button
                                key={bank}
                                type="button"
                                onClick={() => {
                                  setSelectedBank(bank);
                                  if (!paymentTime) setPaymentTime(formatDateTimeLocal(getNow()));
                                }}
                                className={`px-2.5 py-1 rounded-lg text-xs font-black border transition-all ${
                                  selectedBank === bank
                                    ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                                    : 'bg-white text-blue-700 border-blue-200 hover:bg-blue-50'
                                }`}
                              >
                                {bank}
                              </button>
                            ))}
                          </div>
                          <div className="flex gap-2 items-center">
                            <TransferTimePicker value={paymentTime} onChange={setPaymentTime} />
                            <label className="flex items-center gap-1 bg-blue-600 hover:bg-blue-700 text-white px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer transition-colors shadow-xs shrink-0">
                              {isScanningSlip ? '⏳...' : '📷 สแกนสลิป'}
                              <input type="file" accept="image/*" className="hidden" onChange={handleScanSlip} disabled={isScanningSlip} />
                            </label>
                          </div>
                          <SlipScanResultBox result={lastSlipResult} onClear={() => setLastSlipResult(null)} />
                        </div>
                      )}

                      {paymentMethod === 'credit' && (
                        <div className="bg-purple-50/50 p-2.5 rounded-xl border border-purple-200 flex flex-col gap-1.5 text-xs">
                          <div className="flex items-center justify-between">
                            <span className="text-[11px] font-bold text-purple-900">💳 วัน-เวลาที่รูดบัตรเครดิต (ตามสลิป EDC):</span>
                          </div>
                          <TransferTimePicker value={paymentTime} onChange={setPaymentTime} />
                        </div>
                      )}

                      {paymentMethod === 'none' && (
                        <div className="bg-amber-50/70 p-2.5 rounded-xl border border-amber-200 text-amber-900 text-xs font-medium">
                          ⏳ <b>ยังไม่รับชำระเงินตอนนี้:</b> ระบบจะบันทึกการจองไว้ก่อน และให้ลูกค้าชำระเงินเมื่อมาเช็คอินที่หน้างาน{roomLocation ? ` (${roomLocation})` : ''}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-1.5 bg-slate-50 p-2.5 rounded-xl border border-slate-200 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="w-14 font-bold text-slate-600">💵 เงินสด:</span>
                        <input 
                          ref={payCashInputRef}
                          type="number" 
                          value={isCrossLocation ? '' : payCash} 
                          disabled={isCrossLocation}
                          onChange={e => !isCrossLocation && setPayCash(e.target.value === '' ? '' : Number(e.target.value))}
                          className="flex-1 border-slate-200 rounded-lg p-1.5 text-xs font-bold bg-white disabled:bg-slate-100 disabled:text-slate-400" 
                          placeholder={isCrossLocation ? 'ห้ามรับเงินสดข้ามสถานที่' : '0'}
                        />
                        {!isCrossLocation && (
                          <button type="button" onClick={() => setPayCash(totalToPay)} className="text-[10px] bg-slate-200 hover:bg-slate-300 px-2 py-1 rounded font-bold">เต็ม</button>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="w-14 font-bold text-slate-600">📱 โอน:</span>
                        <input 
                          type="number" 
                          value={payTransfer} 
                          onChange={e => setPayTransfer(e.target.value === '' ? '' : Number(e.target.value))}
                          className="flex-1 border-slate-200 rounded-lg p-1.5 text-xs font-bold bg-white" 
                          placeholder="0"
                        />
                        <button type="button" onClick={() => setPayTransfer(totalToPay)} className="text-[10px] bg-slate-200 hover:bg-slate-300 px-2 py-1 rounded font-bold">เต็ม</button>
                      </div>
                      {Number(payTransfer) > 0 && (
                        <div className="flex items-center gap-1.5 flex-wrap pl-14 pt-0.5">
                          <span className="text-[11px] font-bold text-blue-700 mr-1">เข้าบัญชี:</span>
                          {bankAccounts.map(bank => (
                            <button
                              key={bank}
                              type="button"
                              onClick={() => setSelectedBank(bank)}
                              className={`px-2 py-0.5 rounded-md text-[11px] font-black border transition-all ${
                                selectedBank === bank
                                  ? 'bg-blue-600 text-white border-blue-600'
                                  : 'bg-white text-blue-700 border-blue-200 hover:bg-blue-50'
                              }`}
                            >
                              {bank}
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="flex items-center gap-2">
                        <span className="w-14 font-bold text-slate-600">💳 บัตร:</span>
                        <input 
                          type="number" 
                          value={payCredit} 
                          onChange={e => setPayCredit(e.target.value === '' ? '' : Number(e.target.value))}
                          className="flex-1 border-slate-200 rounded-lg p-1.5 text-xs font-bold bg-white" 
                          placeholder="0"
                        />
                        <button type="button" onClick={() => setPayCredit(totalToPay)} className="text-[10px] bg-slate-200 hover:bg-slate-300 px-2 py-1 rounded font-bold">เต็ม</button>
                      </div>
                      {(Number(payTransfer) > 0 || Number(payCredit) > 0) && (
                        <div className="pt-1.5 border-t border-slate-200 space-y-1.5">
                          <div className="flex items-center gap-2">
                            <TransferTimePicker value={paymentTime} onChange={setPaymentTime} />
                            {Number(payTransfer) > 0 && (
                              <label className="flex items-center gap-1 bg-blue-600 hover:bg-blue-700 text-white px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer transition-colors shadow-xs shrink-0">
                                {isScanningSlip ? '⏳...' : '📷 สแกนสลิป'}
                                <input type="file" accept="image/*" className="hidden" onChange={handleScanSlip} disabled={isScanningSlip} />
                              </label>
                            )}
                          </div>
                          {Number(payTransfer) > 0 && (
                            <SlipScanResultBox result={lastSlipResult} onClear={() => setLastSlipResult(null)} />
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* สรุปยอด Summary Card (Mobile-first Mockup Match) */}
              <div className="bg-slate-50/60 rounded-2xl border border-slate-200/90 p-3.5 shadow-xs">
                <div className="grid grid-cols-2 gap-3 items-center">
                  {/* Left Column: Breakdown */}
                  <div className="space-y-1.5 pr-1">
                    <div>
                      <div className="flex justify-between items-center text-xs">
                        <span className="font-semibold text-slate-600">ค่าห้อง</span>
                        <span className="font-black text-slate-900">฿{Number(actualPrice || 0).toLocaleString()}</span>
                      </div>
                      {Number(totalTargetPrice) > 0 && (
                        <p className={`text-[10px] mt-0.5 ${Number(actualPrice || 0) < Number(totalTargetPrice) ? 'text-red-500 font-bold' : Number(actualPrice || 0) > Number(totalTargetPrice) ? 'text-emerald-600 font-bold' : 'text-slate-400'}`}>
                          เป้าหมาย ฿{Number(totalTargetPrice).toLocaleString()}
                          {Number(actualPrice || 0) !== Number(totalTargetPrice) && (
                            <> ({Number(actualPrice || 0) < Number(totalTargetPrice) ? '🔻' : '🔺'} {(Number(actualPrice || 0) - Number(totalTargetPrice) > 0 ? '+' : '') + (Number(actualPrice || 0) - Number(totalTargetPrice)).toLocaleString()})</>
                          )}
                        </p>
                      )}
                      {renderFieldHistory('actual_price')}
                    </div>

                    <div className="pt-1.5 border-t border-slate-200/70">
                      <div className="flex items-center justify-between text-xs gap-1">
                        <label className="flex items-center gap-1.5 cursor-pointer">
                          <input 
                            type="checkbox" 
                            checked={keyDepositEnabled}
                            onChange={e => setKeyDepositEnabled(e.target.checked)} 
                            disabled={room.status === 'occupied' && !extrasManagerUnlocked}
                            className="w-3.5 h-3.5 text-indigo-700 rounded border-slate-300 focus:ring-indigo-600"
                          />
                          <span className="font-medium text-slate-600">ค่ามัดจำกุญแจ</span>
                        </label>
                        <div className="flex items-center gap-0.5">
                          <span className="font-black text-slate-500">฿</span>
                          <input
                            type="number" min="0"
                            value={keyDepositEnabled ? keyDepositAmount : 0}
                            onChange={e => setKeyDepositAmount(e.target.value === '' ? '' : Number(e.target.value))}
                            disabled={(room.status === 'occupied' && !extrasManagerUnlocked) || !keyDepositEnabled}
                            className="w-16 border border-slate-200 rounded-md px-1.5 py-0.5 text-right font-black text-slate-900 bg-white disabled:bg-transparent disabled:border-transparent focus:ring-1 focus:ring-indigo-600"
                          />
                        </div>
                      </div>
                      {renderFieldHistory('key_deposit')}
                    </div>

                    {dailyExtras.length > 0 && (
                      (() => {
                        const earlyItem = dailyExtras.find(e => e.isEarlyCheckin || e.id === 'early_checkin_fee');
                        const otherExtras = dailyExtras.filter(e => !e.isEarlyCheckin && e.id !== 'early_checkin_fee');
                        const otherExtrasTotal = otherExtras.reduce((sum, ext) => sum + extraLineTotal(ext), 0);

                        return (
                          <>
                            {earlyItem && (
                              <div className="pt-1.5 border-t border-amber-200 flex justify-between items-center text-xs text-amber-900 font-bold bg-amber-50/70 px-1.5 py-0.5 rounded">
                                <span className="flex items-center gap-1">
                                  <span>⏱️</span> Early Check-in:
                                </span>
                                <span className="font-black text-amber-950">+฿{extraLineTotal(earlyItem).toLocaleString()}</span>
                              </div>
                            )}
                            {otherExtras.length > 0 && (
                              <div className="pt-1 border-t border-slate-200/70 flex justify-between items-center text-xs">
                                <span className="text-slate-500">บริการเสริม</span>
                                <span className="font-bold text-slate-800">+฿{otherExtrasTotal.toLocaleString()}</span>
                              </div>
                            )}
                          </>
                        );
                      })()
                    )}

                    {!isExistingBooking && groupSubRooms.length > 0 && (
                      <div className="pt-1 border-t border-slate-200/70 flex justify-between items-center text-xs text-indigo-800">
                        <span className="font-bold">👑 ห้องร่วมกลุ่ม (+{groupSubRooms.length} ห้อง)</span>
                        <span className="font-black">+฿{groupSubRoomsTotal.toLocaleString()}</span>
                      </div>
                    )}
                  </div>

                  {/* Right Column: Net Total */}
                  <div className="border-l border-slate-200/90 pl-3.5 flex flex-col justify-center">
                    <span className="text-xs font-semibold text-slate-500">
                      {!isExistingBooking && groupSubRooms.length > 0 ? `ยอดสุทธิรวม ${groupSubRooms.length + 1} ห้อง` : 'ยอดสุทธิ'}
                    </span>
                    <span className="text-2xl sm:text-3xl font-black text-indigo-950 tracking-tight leading-none mt-1">
                      ฿{totalToPay.toLocaleString()}
                    </span>
                    <span className="text-[10px] text-slate-400 mt-1">
                      {keyDepositEnabled ? 'รวมค่ามัดจำกุญแจแล้ว' : 'ไม่รวมมัดจำกุญแจ'}
                    </span>
                    {totalPaid > 0 && (
                      <span className="text-[11px] font-bold text-rose-600 mt-0.5">
                        ค้างชำระ: ฿{remainingBalance.toLocaleString()}
                      </span>
                    )}
                    {isActualCheckin && !isExistingBooking && isFreshUnderpaid && (
                      <span className="text-[10.5px] font-black text-rose-700 bg-rose-50 border border-rose-300 px-2 py-0.5 rounded-md mt-1.5 text-center animate-pulse">
                        🔒 ยังชำระไม่ครบ: ค้าง ฿{freshShortage.toLocaleString()}
                      </span>
                    )}
                    {room.status === 'reserved' && isReservedUnderpaid && (
                      <span className="text-[10.5px] font-black text-rose-700 bg-rose-50 border border-rose-300 px-2 py-0.5 rounded-md mt-1.5 text-center animate-pulse">
                        🔒 ยังชำระไม่ครบ: ค้าง ฿{reservedShortage.toLocaleString()}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* พนักงานผู้ทำรายการ */}
              <div className="flex items-center justify-between gap-2 px-1 text-xs">
                <span className="text-slate-500">พนักงานผู้ทำรายการ:</span>
                <input 
                  type="text" 
                  value={staffName || operatorName || activeShift?.staff_name || ""} 
                  readOnly
                  disabled
                  placeholder={operatorName || activeShift?.staff_name || "ชื่อพนักงาน"}
                  className="border border-slate-200 rounded-lg px-2 py-1 text-xs font-bold text-slate-600 bg-slate-100 max-w-[160px] text-right cursor-not-allowed select-none"
                />
              </div>

              {isExistingBooking && extrasManagerUnlocked && (
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={handleSaveManagerEdits}
                    disabled={loading}
                    className="w-full py-3.5 text-white font-bold rounded-2xl text-sm transition-all active:scale-95 bg-amber-600 hover:bg-amber-700 shadow-md shadow-amber-600/20 flex items-center justify-center gap-2"
                  >
                    <span>💾 บันทึกการแก้ไขข้อมูล (โดย {extrasManagerName})</span>
                  </button>
                </div>
              )}

              {/* Action Buttons */}
              {room.status !== 'occupied' && (
                <div className="space-y-2 pt-2">
                  {room.status === 'reserved' ? (
                    <div className="space-y-1.5">
                      <div className="flex gap-2">
                        <button 
                          type="button"
                          onClick={handleAdditionalPayment} 
                          disabled={loading}
                          className="w-1/2 py-3.5 text-white font-bold rounded-2xl text-sm transition-all active:scale-95 bg-emerald-600 hover:bg-emerald-700 shadow-md shadow-emerald-600/20"
                        >
                          💾 บันทึกชำระเพิ่ม
                        </button>
                        <button 
                          type="button"
                          onClick={() => {
                            if (!ensureShiftWritable()) return;
                            if (isCrossLocation) {
                              alert(`ขณะนี้คุณเปิดกะอยู่ที่ "${shiftLocation}" ไม่สามารถกด Check-in เข้าพักห้องของ "${roomLocation}" ข้ามสถานที่ได้\n\nกรุณาให้หน้างาน "${roomLocation}" เป็นผู้กด Check-in เมื่อลูกค้าไปถึง (หรือสลับกะไปยัง "${roomLocation}" หากเปิดกะไว้แล้ว)`);
                              return;
                            }
                            if (isReservedUnderpaid) {
                              alert(`⚠️ ไม่สามารถเช็คอินได้: ยังมียอดค้างชำระ ฿${reservedShortage.toLocaleString()}\n\nกรุณาเลือกช่องทางชำระเงินและเรียกเก็บเงินส่วนที่ค้างชำระให้ครบถ้วนก่อนทำการเช็คอิน`);
                              focusPaymentInput();
                              return;
                            }
                            setPendingSignatureCheckin({ mode: 'reserved' });
                          }} 
                          disabled={loading || isCrossLocation}
                          title={isCrossLocation ? `ต้องเช็คอินด้วยกะที่เปิดประจำอยู่ที่ ${roomLocation}` : isReservedUnderpaid ? 'กรุณาเรียกเก็บเงินให้ครบก่อนเช็คอิน' : 'กดเพื่อเช็คอินเข้าพักทันที'}
                          className={`w-1/2 py-3.5 text-white font-bold rounded-2xl text-sm transition-all ${
                            isCrossLocation
                              ? 'bg-slate-300 text-slate-500 cursor-not-allowed'
                              : isReservedUnderpaid
                              ? 'bg-rose-600 hover:bg-rose-700 shadow-md shadow-rose-600/20 ring-2 ring-rose-400'
                              : 'active:scale-95 bg-indigo-700 hover:bg-indigo-800 shadow-md shadow-indigo-700/20'
                          }`}
                        >
                          {isCrossLocation ? `🚪 เช็คอินที่ ${roomLocation}` : isReservedUnderpaid ? `🔒 ค้างชำระ ฿${reservedShortage.toLocaleString()}` : '🚪 Check-in ทันที'}
                        </button>
                      </div>
                      {isCrossLocation && (
                        <p className="text-[11px] text-center text-amber-700 font-semibold">
                          ⚠️ ห้องนี้อยู่ที่ <b>{roomLocation}</b> — กรุณาให้หน้างาน <b>{roomLocation}</b> กด Check-in เมื่อลูกค้าไปถึง
                        </p>
                      )}
                    </div>
                  ) : isDirtyTodayReserveOnly ? (
                    <div className="flex flex-col gap-2">
                      <button
                        type="button"
                        onClick={() => handleCheckIn('overnight', true)}
                        disabled={loading || (nextBookingLimit !== null && Number(nights || 0) > nextBookingLimit.maxNights)}
                        className="w-full py-4 text-white font-bold rounded-2xl text-base transition-all active:scale-98 bg-rose-600 hover:bg-rose-700 disabled:bg-slate-300 shadow-lg shadow-rose-600/25 flex items-center justify-center gap-2"
                      >
                        <span>📌</span>
                        <span>
                          {loading ? 'กำลังบันทึก...' : `ยืนยันจองคิววันนี้ (รอแม่บ้านทำเสร็จ${isCrossLocation ? ` • ${roomLocation}` : ''})`}
                        </span>
                      </button>
                    </div>
                  ) : isCrossLocation ? (
                    <div className="flex flex-col gap-2">
                      <button 
                        type="button"
                        onClick={() => handleCheckIn(activeTab, true)} 
                        disabled={loading}
                        className="w-full py-4 text-white font-bold rounded-2xl text-base transition-all active:scale-98 bg-indigo-700 hover:bg-indigo-800 shadow-lg shadow-indigo-700/25 flex items-center justify-center gap-2"
                      >
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M5 13l4 4L19 7" />
                        </svg>
                        <span>
                          {loading ? 'กำลังบันทึก...' : `📝 จองไว้ก่อน (ไปเช็คอินที่หน้างาน ${roomLocation})`}
                        </span>
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2">
                      <button 
                        type="button"
                        onClick={() => {
                          if (dateOffset === 0) {
                            if (!ensureShiftWritable()) return;
                            if (isFreshUnderpaid) {
                              alert(`⚠️ ไม่สามารถเช็คอินได้: ยังชำระเงินไม่ครบถ้วน\n\nยอดที่ต้องชำระ: ฿${totalToPay.toLocaleString()}\nยอดที่รับมา: ฿${currentEnteredPayment.toLocaleString()}\nยังค้างชำระ: ฿${freshShortage.toLocaleString()}\n\nกรุณาเรียกเก็บเงินให้ครบถ้วนก่อนทำการเช็คอิน`);
                              focusPaymentInput();
                              return;
                            }
                            if (!skipPhone && (!guestPhone.trim() || guestPhone.length !== 10 || !/^\d+$/.test(guestPhone))) {
                              setPendingCheckInAfterPhone({ isReservationForToday: false });
                              alert('กรุณากรอกเบอร์โทรศัพท์ลูกค้า (ตัวเลข 10 หลัก) ให้ถูกต้อง\nหรือกด "ไม่ระบุเบอร์" หากลูกค้าไม่สะดวกให้เบอร์');
                              setTimeout(() => {
                                phoneInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                phoneInputRef.current?.focus();
                              }, 50);
                              return;
                            }
                            if (!isExistingBooking && activeTab === 'overnight' && timeBand === 'late_night') {
                              setPendingMidnightWarning({ isReservationForToday: false });
                              return;
                            }
                            setPendingSignatureCheckin({ mode: 'fresh', type: activeTab });
                          } else {
                            handleCheckIn(activeTab);
                          }
                        }} 
                        disabled={loading}
                        className={`w-full py-4 text-white font-bold rounded-2xl text-lg transition-all active:scale-98 flex items-center justify-center gap-2 ${
                          (dateOffset === 0 && isFreshUnderpaid)
                            ? 'bg-rose-600 hover:bg-rose-700 shadow-lg shadow-rose-600/25 ring-2 ring-rose-400'
                            : 'bg-indigo-700 hover:bg-indigo-800 shadow-lg shadow-indigo-700/25'
                        }`}
                      >
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M5 13l4 4L19 7" />
                        </svg>
                        <span>
                          {loading ? (
                            'กำลังบันทึก...'
                          ) : dateOffset > 0 ? (
                            'ยืนยันจองล่วงหน้า'
                          ) : isFreshUnderpaid ? (
                            `🔒 เรียกเก็บเงินให้ครบก่อนเช็คอิน (ค้าง ฿${freshShortage.toLocaleString()})`
                          ) : (
                            'ยืนยันเช็คอิน'
                          )}
                        </span>
                      </button>
                      
                      {dateOffset === 0 && activeTab === 'overnight' && (
                        <button 
                          type="button"
                          onClick={() => {
                            if (!isExistingBooking && timeBand === 'late_night') {
                              setPendingMidnightWarning({ isReservationForToday: true });
                              return;
                            }
                            handleCheckIn(activeTab, true);
                          }} 
                          disabled={loading}
                          className="w-full py-2.5 text-slate-600 hover:text-indigo-700 hover:bg-indigo-50 border border-slate-200 rounded-xl text-xs font-bold transition-all"
                        >
                          📝 จองไว้ก่อน (ยังไม่เข้าพัก)
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* 2. ห้องมีแขกพัก หรือ จองแล้ว -> Check-out หรือ ยกเลิก */}
          {(room.status === 'occupied' || room.status === 'reserved') && (
            <div className="space-y-6">
              <div className="mt-2 pt-4 border-t border-slate-200">
                {room.status === 'occupied' && dateOffset === 0 && (
                  <div className="mt-2 p-2.5 rounded-xl border border-blue-200 bg-blue-50/70 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="font-bold text-blue-950">
                      {!stayoverState ? (
                        <span>🧹 ทำความสะอาดระหว่างพัก (Stayover)</span>
                      ) : stayoverState.status === 'requested' ? (
                        <span className="text-orange-700">🧹 รอแม่บ้านทำระหว่างพัก{stayoverState.note ? ` (${stayoverState.note})` : ''}</span>
                      ) : stayoverState.status === 'cleaning' ? (
                        <span className="text-amber-800">🧹 แม่บ้านกำลังทำระหว่างพัก ({stayoverState.startedBy || 'แม่บ้าน'})</span>
                      ) : (
                        <span className="text-emerald-700">✨ ทำระหว่างพักวันนี้แล้ว ({stayoverState.doneBy || 'แม่บ้าน'} • รอบที่ {stayoverState.count || 1})</span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {(!stayoverState || stayoverState.status === 'done') && (
                        <button
                          type="button"
                          disabled={stayoverSaving}
                          onClick={async () => {
                            const noteInput = window.prompt('หมายเหตุให้แม่บ้าน (ไม่บังคับ เช่น เปลี่ยนผ้าเช็ดตัว, เก็บขยะ):', '');
                            if (noteInput === null) return;
                            setStayoverSaving(true);
                            try {
                              const nextObj: StayoverRoomState = {
                                status: 'requested',
                                roomNo: room.room_no,
                                location: room.location || null,
                                bookingId: room.booking_id || null,
                                requestedBy: actorName,
                                requestedAt: new Date().toISOString(),
                                note: noteInput.trim() || null,
                                count: (stayoverState?.count || 0) + 1,
                              };
                              await updateStayoverRoom(displayDateStr, room.id, nextObj);
                              setStayoverState(nextObj);
                            } finally {
                              setStayoverSaving(false);
                            }
                          }}
                          className="px-2.5 py-1 rounded-lg bg-orange-500 hover:bg-orange-600 text-white font-black text-[11px] shadow-2xs disabled:opacity-50"
                        >
                          {stayoverState?.status === 'done' ? '🔁 ขอทำซ้ำวันนี้' : '🧹 แจ้งทำระหว่างพัก'}
                        </button>
                      )}
                      {stayoverState?.status === 'requested' && (
                        <button
                          type="button"
                          disabled={stayoverSaving}
                          onClick={async () => {
                            setStayoverSaving(true);
                            try {
                              await updateStayoverRoom(displayDateStr, room.id, null);
                              setStayoverState(null);
                            } finally {
                              setStayoverSaving(false);
                            }
                          }}
                          className="px-2 py-1 rounded-lg bg-white hover:bg-rose-50 text-rose-600 border border-rose-200 font-bold text-[11px]"
                        >
                          ✕ ยกเลิกคำขอ
                        </button>
                      )}
                    </div>
                  </div>
                )}
                {room.status === 'occupied' && dateOffset === 0 && !isChangingRoom && (
                  <button 
                    onClick={() => { setIsChangingRoom(true); fetchAvailableRooms(); }}
                    className="w-full mt-2 py-2 text-blue-600 bg-white border border-blue-200 rounded-lg text-sm font-bold shadow-sm hover:bg-blue-50 transition-colors"
                  >
                    🔄 ต้องการย้ายห้อง?
                  </button>
                )}
                {room.status === 'reserved' && !isReschedulingBooking && (
                  <button 
                    onClick={() => { 
                      setIsReschedulingBooking(true);
                      if (room.check_in_time) setRescheduleCheckIn(room.check_in_time.split('T')[0]);
                      if (room.check_out_time) setRescheduleCheckOut(room.check_out_time.split('T')[0]);
                    }}
                    className="w-full mt-2 py-2 text-purple-600 bg-white border border-purple-200 rounded-lg text-sm font-bold shadow-sm hover:bg-purple-50 transition-colors"
                  >
                    📅 เลื่อนวัน / ย้ายห้อง
                  </button>
                )}
              </div>

              {isReschedulingBooking && room.status === 'reserved' && (
                <div className="bg-purple-50 border border-purple-200 p-4 rounded-xl mb-6 space-y-4">
                  <h3 className="font-bold text-purple-800 flex justify-between items-center">
                    <span>📅 เลื่อนวัน / ย้ายห้อง</span>
                    <button onClick={() => setIsReschedulingBooking(false)} className="text-slate-400 hover:text-slate-600">✖</button>
                  </h3>
                  
                  <div className="flex gap-2">
                    <div className="flex-1">
                      <label className="block text-xs font-medium text-slate-700 mb-1">วันเช็คอินใหม่</label>
                      <input type="date" value={rescheduleCheckIn} onChange={(e) => {
                        handleCheckInChange(e.target.value);
                      }} className="w-full border-slate-200 rounded-lg px-2 py-2 text-sm bg-white" />
                    </div>
                    <div className="flex-1">
                      <label className="block text-xs font-medium text-slate-700 mb-1">วันเช็คเอาท์ใหม่</label>
                      <input type="date" value={rescheduleCheckOut} onChange={(e) => {
                        setRescheduleCheckOut(e.target.value);
                      }} className="w-full border-slate-200 rounded-lg px-2 py-2 text-sm bg-white" />
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">เลือกห้องว่าง</label>
                    <select 
                      value={rescheduleTargetRoomId} onChange={e => setRescheduleTargetRoomId(e.target.value)}
                      className="w-full border-slate-200 rounded-lg px-3 py-2 bg-white"
                      disabled={loading || availableRoomsForReschedule.length === 0}
                    >
                      {availableRoomsForReschedule.length === 0 && <option value="">-- กรุณาเลือกวันที่ / ไม่มีห้องว่าง --</option>}
                      {availableRoomsForReschedule.map(r => (
                        <option key={r.id} value={r.id}>{r.location || 'ไม่มีสถานที่'} - ห้อง {r.room_no} (฿{r.price_night})</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">ราคาส่วนต่าง</label>
                    <div className="flex gap-2">
                      <label className="flex items-center gap-2 flex-1 p-2 bg-white rounded border border-slate-200 cursor-pointer">
                        <input type="radio" name="priceDecision" checked={priceDecision === 'keep'} onChange={() => setPriceDecision('keep')} className="text-purple-600" />
                        <span className="text-xs font-medium">คงราคาเดิม (฿{room.actual_price})</span>
                      </label>
                      <label className="flex items-center gap-2 flex-1 p-2 bg-white rounded border border-slate-200 cursor-pointer">
                        <input type="radio" name="priceDecision" checked={priceDecision === 'update'} onChange={() => setPriceDecision('update')} className="text-purple-600" />
                        <span className="text-xs font-medium">อัปเดตราคาตามห้องใหม่</span>
                      </label>
                    </div>
                  </div>

                  <button 
                    onClick={handleRescheduleBooking} disabled={loading || !rescheduleTargetRoomId}
                    className="w-full py-3 text-white font-bold rounded-lg text-sm bg-purple-600 hover:bg-purple-700 shadow-purple-600/20 shadow-lg transition-all active:scale-95 disabled:opacity-50"
                  >
                    {loading ? 'กำลังบันทึก...' : '👉 ยืนยันการเปลี่ยนแปลง'}
                  </button>
                </div>
              )}


              {isChangingRoom && room.status === 'occupied' && (
                <div className="bg-yellow-50 border border-yellow-200 p-4 rounded-xl mb-6 space-y-4">
                  <h3 className="font-bold text-yellow-800 flex justify-between items-center">
                    <span>🔄 ย้ายลูกค้าไปห้องอื่น</span>
                    <button onClick={() => setIsChangingRoom(false)} className="text-slate-400 hover:text-slate-600">✖</button>
                  </h3>
                  
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">เลือกห้องปลายทาง (ที่ว่างอยู่)</label>
                    <select 
                      value={targetRoomId} onChange={e => setTargetRoomId(e.target.value)}
                      className="w-full border-slate-200 rounded-lg px-3 py-2 bg-white"
                      disabled={loading || availableRooms.length === 0}
                    >
                      {availableRooms.length === 0 && <option value="">-- ไม่มีห้องว่าง --</option>}
                      {availableRooms.map(r => (
                        <option key={r.id} value={r.id}>{r.location || 'ไม่มีสถานที่'} - ห้อง {r.room_no} (ค้างคืน: ฿{r.price_night} / ชั่วคราว: ฿{r.price_temp})</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">ส่วนต่างราคาห้อง</label>
                    <div className="flex gap-2">
                      <label className="flex items-center gap-2 flex-1 p-2 bg-white rounded border border-slate-200 cursor-pointer">
                        <input type="radio" name="priceDecision" checked={priceDecision === 'keep'} onChange={() => setPriceDecision('keep')} className="text-blue-600" />
                        <span className="text-xs font-medium">คงราคาเดิมไว้ (฿{room.actual_price})</span>
                      </label>
                      <label className="flex items-center gap-2 flex-1 p-2 bg-white rounded border border-slate-200 cursor-pointer">
                        <input type="radio" name="priceDecision" checked={priceDecision === 'update'} onChange={() => setPriceDecision('update')} className="text-blue-600" />
                        <span className="text-xs font-medium">อัปเดตราคาตามห้องใหม่</span>
                      </label>
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">สภาพห้อง {room.room_no} (ห้องเก่า)</label>
                    <div className="flex gap-2">
                      <label className="flex items-center gap-2 flex-1 p-2 bg-white rounded border border-slate-200 cursor-pointer">
                        <input type="radio" name="oldRoomStatus" checked={oldRoomStatus === 'dirty'} onChange={() => setOldRoomStatus('dirty')} className="text-red-500" />
                        <span className="text-xs font-medium text-red-700">ใช้งานไปแล้ว (รอทำความสะอาด)</span>
                      </label>
                      <label className="flex items-center gap-2 flex-1 p-2 bg-white rounded border border-slate-200 cursor-pointer">
                        <input type="radio" name="oldRoomStatus" checked={oldRoomStatus === 'available'} onChange={() => setOldRoomStatus('available')} className="text-emerald-500" />
                        <span className="text-xs font-medium text-emerald-700">ยังไม่เลอะ (เปลี่ยนเป็นว่าง)</span>
                      </label>
                    </div>
                  </div>

                  <button 
                    onClick={handleChangeRoom} disabled={loading || !targetRoomId}
                    className="w-full py-3 text-white font-bold rounded-lg text-sm bg-yellow-600 hover:bg-yellow-700 shadow-yellow-600/20 shadow-lg transition-all active:scale-95 disabled:opacity-50"
                  >
                    {loading ? 'กำลังย้าย...' : '👉 ยืนยันการย้ายห้อง'}
                  </button>
                </div>
              )}

              {/* ต่อเวลาเป็นคืน / แจ้งเตือนเช็คเอาท์เลท (แสดงเฉพาะเมื่อดูของวันนี้ และสถานะเข้าพักแล้ว) */}
              {dateOffset === 0 && room.status === 'occupied' && (
                <>
                  {/* แบนเนอร์แจ้งเตือนกรณีมีคิวจองห้องเดียวกันวันนี้ */}
                  {sameDayConflictBooking && room.stay_type !== 'short_stay' && (
                    <div className={`p-3.5 rounded-xl text-xs font-bold border-2 space-y-1 ${
                      lateCheckoutEval?.status === 'blocked_force_extend_must_checkout'
                        ? 'bg-rose-50 text-rose-800 border-rose-400'
                        : 'bg-amber-50 text-amber-900 border-amber-300'
                    }`}>
                      <div className="flex items-center gap-1.5 font-black text-sm">
                        <span>{lateCheckoutEval?.status === 'blocked_force_extend_must_checkout' ? '🚫' : '⚠️'}</span>
                        <span>
                          ห้องนี้มีคิวจองเข้าพักวันนี้ ({sameDayConflictBooking.guest_name || 'ลูกค้าจอง'})
                        </span>
                      </div>
                      <p className="font-medium leading-relaxed">
                        {lateCheckoutEval?.status === 'blocked_force_extend_must_checkout'
                          ? `เกินเวลา 15:30 น. แล้ว แต่มีคิวจองห้องนี้วันนี้ ระบบจึงไม่บังคับพักต่อ — ต้องเช็คเอาท์เท่านั้น (คิดค่าปรับออกช้าสูงสุด ฿${(lateCheckoutEval?.fee || 0).toLocaleString()}) เว้นแต่จะย้ายห้องให้คิวจองไปห้องอื่นก่อน (หากย้ายสำเร็จระบบจะบังคับพักต่อให้อัตโนมัติ)`
                          : 'ไม่สามารถบังคับพักต่อหรือต่อคืนให้ห้องนี้ได้ ต้องเช็คเอาท์เท่านั้น (คิดค่าปรับออกช้าได้ถึงช่วง 14:30–15:29:59 น.) เว้นแต่จะย้ายห้องให้ลูกค้าที่จองไปห้องอื่นแทน'}
                      </p>
                    </div>
                  )}

                  {/* แบนเนอร์แจ้งเตือนสถานะ Late Check-out ปัจจุบัน (ทั้งค้างคืนและชั่วคราว) */}
                  {lateCheckoutEval && lateCheckoutEval.fee > 0 && lateCheckoutEval.status !== 'blocked_force_extend_must_checkout' && (
                    <div className={`p-3 rounded-xl text-xs font-bold border ${
                      lateCheckoutEval.isMandatoryCheckout
                        ? 'bg-rose-50 text-rose-800 border-rose-300'
                        : 'bg-amber-50 text-amber-900 border-amber-200'
                    }`}>
                      {lateCheckoutEval.isMandatoryCheckout ? (
                        <div className="space-y-1">
                          <div className="font-black text-sm">🚫 บังคับเช็คเอาท์ทันที! ({lateCheckoutEval.bandLabel})</div>
                          <p className="font-medium">
                            ระบบคิดค่าปรับออกช้าช่วงที่ 3 จำนวน <b>฿{lateCheckoutEval.fee.toLocaleString()}</b> ลงในบิลแล้ว — หากลูกค้าต้องการอยู่ต่อต้องเช็คเอาท์และเช็คอินใหม่ (เข้าใหม่ จ่ายใหม่)
                          </p>
                        </div>
                      ) : (
                        <div>
                          ⏳ เกินกำหนดเวลา: <b>{lateCheckoutEval.bandLabel}</b> • คิดค่าปรับออกช้าอัตโนมัติ <b>฿{lateCheckoutEval.fee.toLocaleString()}</b>
                        </div>
                      )}
                    </div>
                  )}

                  {/* ต่อเวลาเป็นคืน (เฉพาะค้างคืน และต้องไม่มีคิวจองชนวันนี้) */}
                  {room.stay_type !== 'short_stay' && !sameDayConflictBooking && (
                    <div className="space-y-2">
                      {activeOccupiedGroupRooms.length > 1 && (
                        <label className="flex items-center gap-2 px-3 py-2 rounded-xl bg-indigo-50 border border-indigo-200 text-xs font-bold text-indigo-900 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={extendWholeGroup}
                            onChange={(e) => setExtendWholeGroup(e.target.checked)}
                            className="w-4 h-4 rounded border-indigo-300 text-indigo-600 focus:ring-indigo-500"
                          />
                          <span>
                            👑 ต่อคืนพร้อมกันทั้งกลุ่ม ({activeOccupiedGroupRooms.length} ห้องที่ยังพัก: {activeOccupiedGroupRooms.map(g => g.roomNo).join(', ')})
                          </span>
                        </label>
                      )}
                      <div className="flex gap-3">
                        <div className="flex-1 relative">
                          <span className="absolute left-3 top-3.5 text-slate-400">🌙</span>
                          <input 
                            type="number"
                            min="1"
                            max={maxExtendLimit !== null ? Math.max(1, maxExtendLimit.maxNights) : undefined}
                            value={extendNights}
                            onChange={(e) => {
                              if (e.target.value === '') { setExtendNights(''); return; }
                              let v = Math.max(1, Number(e.target.value) || 1);
                              if (maxExtendLimit !== null && maxExtendLimit.maxNights > 0) {
                                v = Math.min(v, maxExtendLimit.maxNights);
                              }
                              setExtendNights(v);
                            }}
                            className="w-full border border-slate-200 rounded-xl pl-9 pr-4 py-3 font-bold focus:ring-blue-500 focus:border-blue-500 bg-slate-50 placeholder-slate-300"
                          />
                        </div>
                        <button 
                          onClick={() => handleExtend('nights')}
                          disabled={loading || (maxExtendLimit !== null && (maxExtendLimit.maxNights <= 0 || (Number(extendNights) || 1) > maxExtendLimit.maxNights))}
                          className="bg-slate-800 text-white px-4 rounded-xl font-bold hover:bg-slate-900 disabled:bg-slate-300 active:scale-95 whitespace-nowrap"
                        >
                          {extendWholeGroup && activeOccupiedGroupRooms.length > 1
                            ? `ต่อทั้งกลุ่ม (${activeOccupiedGroupRooms.length} ห้อง)`
                            : 'ต่อเวลาพัก (+คืน)'}
                        </button>
                      </div>
                      {maxExtendLimit !== null && maxExtendLimit.maxNights <= 30 && (
                        <p className={`text-[11px] font-bold px-2.5 py-1 rounded-lg border ${
                          maxExtendLimit.maxNights <= 0
                            ? 'bg-rose-50 border-rose-200 text-rose-700'
                            : 'bg-amber-50 border-amber-200 text-amber-800'
                        }`}>
                          {maxExtendLimit.maxNights <= 0
                            ? `🚫 ห้อง ${maxExtendLimit.roomNo} มีคิวจองเข้า ${new Date(maxExtendLimit.checkInTime).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' })} — ${extendWholeGroup && activeOccupiedGroupRooms.length > 1 ? 'เอาติ๊ก "ทั้งกลุ่ม" ออกเพื่อต่อเฉพาะห้องที่ว่าง' : 'ไม่สามารถต่อคืนได้'}`
                            : `🔒 ต่อได้สูงสุด ${maxExtendLimit.maxNights} คืน (ห้อง ${maxExtendLimit.roomNo} มีจองเข้า ${new Date(maxExtendLimit.checkInTime).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' })}${maxExtendLimit.guestName ? ` • ${maxExtendLimit.guestName}` : ''})`}
                        </p>
                      )}
                    </div>
                  )}

                  {/* ต่อเวลาเป็นชั่วโมง */}
                  {(() => {
                    const isShortStayRoom = room.stay_type === 'short_stay';
                    let overdueMins = 0;
                    if (room.status === 'occupied' && room.check_out_time) {
                      const coTime = new Date(room.check_out_time).getTime();
                      const nowTime = new Date().getTime();
                      if (nowTime > coTime) {
                        overdueMins = (nowTime - coTime) / 60000;
                      }
                    }

                    if (isShortStayRoom) {
                      if (overdueMins >= SHORT_STAY_MANDATORY_CHECKOUT_MINUTES) {
                        return (
                          <div className="bg-rose-50 text-rose-700 p-3 rounded-lg text-xs font-bold border border-rose-200">
                            🚫 ชั่วคราวเกินกำหนด +2:15 ชม. (ช่วงที่ 3) — บังคับเช็คเอาท์เท่านั้น หากต้องการอยู่ต่อต้องเช็คเอาท์แล้วเช็คอินใหม่
                          </div>
                        );
                      }
                    } else if (overdueMins >= OVERNIGHT_FORCE_EXTEND_MINUTES) {
                      if (sameDayConflictBooking) {
                        return null;
                      }
                      return (
                        <div className="bg-red-50 text-red-600 p-3 rounded-lg text-sm font-bold border border-red-200">
                          🚫 เกินกำหนดเวลา 15:30 น. (บังคับพักต่ออัตโนมัติแล้ว)
                        </div>
                      );
                    }

                    return (
                      <div className="flex gap-3">
                        <div className="flex-1 relative">
                          <span className="absolute left-3 top-3.5 text-slate-400">⏳</span>
                          <input 
                            type="number" min="1" 
                            value={extendHours} onChange={(e) => setExtendHours(e.target.value === '' ? '' : Number(e.target.value))}
                            className="w-full border-slate-200 rounded-xl pl-9 pr-4 py-3 font-bold focus:ring-amber-500 focus:border-amber-500 bg-slate-50 placeholder-slate-300"
                          />
                        </div>
                        <button 
                          onClick={() => handleExtend('hours')} disabled={loading}
                          className="bg-amber-100 text-amber-800 px-4 rounded-xl font-bold hover:bg-amber-200 active:scale-95 border border-amber-200"
                        >
                          ออกช้า (+ชม.)
                        </button>
                      </div>
                    );
                  })()}
                </>
              )}

              <div className="pt-4 border-t border-slate-100 flex flex-col gap-3">
                {bookingMeta?.guestSignature && (
                  <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-black text-indigo-950">
                        ✍️ ลายเซ็นยืนยันเช็คอินของลูกค้า
                      </span>
                      {bookingMeta.guestSignedAt && (
                        <span className="text-[10.5px] font-bold text-indigo-700 bg-white px-2 py-0.5 rounded-md border border-indigo-200">
                          🕒 {new Date(bookingMeta.guestSignedAt).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' })} น.
                        </span>
                      )}
                    </div>
                    <div className="bg-white rounded-lg border border-indigo-100 p-2 flex justify-center">
                      <img
                        src={bookingMeta.guestSignature}
                        alt="ลายเซ็นยืนยันเช็คอินของลูกค้า"
                        className="max-h-24 object-contain"
                      />
                    </div>
                  </div>
                )}

                {room.status === 'occupied' && (
                  <button 
                    onClick={() => setShowBilling(true)} disabled={loading || !room.booking_id}
                    className="w-full py-4 text-emerald-700 font-bold rounded-xl text-lg bg-emerald-100 hover:bg-emerald-200 shadow-emerald-500/10 shadow-lg transition-all active:scale-95 flex items-center justify-center gap-2"
                  >
                    💳 จัดการบิล / ชำระเงิน / POS
                  </button>
                )}
                  <button 
                    onClick={() => setShowVoidPinPrompt(true)} disabled={loading}
                    className="w-full py-4 text-slate-700 font-bold rounded-xl text-lg bg-slate-200 hover:bg-slate-300 shadow-lg transition-all active:scale-95 flex items-center justify-center gap-2 mb-2"
                  >
                    ⚠️ ยกเลิกการเข้าพัก (Void)
                  </button>

                  {(() => {
                    const occupiedGroupMembers = activeGroupInfo && activeGroupInfo.rooms.length > 1
                      ? activeGroupInfo.rooms.filter(gr => {
                          if (gr.roomId === room.id) return room.status === 'occupied';
                          const rObj = allRooms.find(ar => ar.id === gr.roomId);
                          return rObj && rObj.status === 'occupied';
                        })
                      : [];
                    if (room.status === 'occupied' && dateOffset === 0 && occupiedGroupMembers.length > 1) {
                      return (
                        <div className="space-y-2">
                          <button
                            type="button"
                            onClick={handleGroupCheckOutAll}
                            disabled={loading}
                            className="w-full py-4 text-white font-bold rounded-xl text-base bg-indigo-700 hover:bg-indigo-800 shadow-indigo-700/20 shadow-lg transition-all active:scale-95 flex items-center justify-center gap-2"
                          >
                            👑 Check-out พร้อมกันทั้งกลุ่ม ({occupiedGroupMembers.length} ห้อง: {occupiedGroupMembers.map(m => m.roomNo).join(', ')})
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (room.booking_id) {
                                setShowCheckoutSummary(true);
                              } else {
                                handleCheckOut();
                              }
                            }}
                            disabled={loading}
                            className="w-full py-3 text-white font-bold rounded-xl text-sm bg-red-500 hover:bg-red-600 shadow-red-500/20 shadow-md transition-all active:scale-95 flex items-center justify-center gap-2"
                          >
                            👋 Check-out เฉพาะห้อง {room.room_no} ก่อน
                          </button>
                        </div>
                      );
                    }
                    return (
                      <div className="space-y-2">
                        {room.status === 'occupied' && dateOffset === 0 && room.booking_id && (
                          <button
                            type="button"
                            disabled={loading}
                            onClick={async () => {
                              try {
                                const { data: existing } = await supabase
                                  .from('room_inspections')
                                  .select('id, status')
                                  .eq('booking_id', room.booking_id)
                                  .eq('status', 'pending')
                                  .limit(1);
                                if (existing && existing.length > 0) {
                                  alert(`🔔 ส่งแจ้งเตือนตรวจห้อง ${room.room_no} ไปหาแม่บ้านแล้วครับ (กำลังรอผลตรวจ)`);
                                  return;
                                }
                                const { error: inspErr } = await supabase.from('room_inspections').insert({
                                  room_id: room.id,
                                  room_no: room.room_no,
                                  location: room.location || null,
                                  booking_id: room.booking_id,
                                  status: 'pending',
                                  requested_by: actorName,
                                });
                                if (inspErr) {
                                  alert('ยังไม่ได้เปิดใช้งานตารางตรวจห้อง (กรุณารันไฟล์ upgrade_housekeeping_v2.sql ใน Supabase ก่อน)\n\nรายละเอียด: ' + inspErr.message);
                                  return;
                                }
                                alert(`🔔 ส่งเสียง+สั่นแจ้งเตือนแม่บ้านให้ตรวจห้อง ${room.room_no} เรียบร้อยแล้ว!`);
                              } catch (e: any) {
                                alert('ไม่สามารถส่งแจ้งเตือนได้: ' + (e?.message || 'ไม่ทราบสาเหตุ'));
                              }
                            }}
                            className="w-full py-2.5 text-purple-800 bg-purple-50 hover:bg-purple-100 border-2 border-purple-300 font-black rounded-xl text-sm transition-all active:scale-95 flex items-center justify-center gap-1.5"
                          >
                            🔔 เรียกแม่บ้านตรวจห้องก่อนเช็คเอาท์
                          </button>
                        )}
                        <button 
                          onClick={() => {
                            if (room.status === 'occupied' && dateOffset === 0 && room.booking_id) {
                              setShowCheckoutSummary(true);
                            } else {
                              handleCheckOut();
                            }
                          }} disabled={loading}
                          className="w-full py-4 text-white font-bold rounded-xl text-lg bg-red-500 hover:bg-red-600 shadow-red-500/20 shadow-lg transition-all active:scale-95 flex items-center justify-center gap-2"
                        >
                          {room.status === 'reserved' ? '❌ ยกเลิกการจอง' : '👋 Check-out ทันที'}
                        </button>
                      </div>
                    );
                  })()}
              </div>
            </div>
          )}

          {/* 3. ห้องรอทำความสะอาด / กำลังทำความสะอาด ที่มีคิวจองเข้าวันนี้แล้ว (เฉพาะวันนี้) */}
          {(room.status === 'dirty' || room.status === 'cleaning') && dateOffset === 0 && room.incoming_today && (
            <div className="text-center py-4">
              <div className="inline-block mb-3 px-3 py-1 rounded-full bg-rose-100 border border-rose-300 text-rose-700 text-xs font-black">
                🚨 ด่วน! ห้องนี้มีคิวจองเข้าพักวันนี้แล้ว
              </div>
              <div className="text-5xl mb-4 animate-bounce">🧹</div>
              <h3 className="text-lg font-bold text-slate-700 mb-6">
                {room.status === 'dirty' ? 'ห้องนี้กำลังรอทำความสะอาด' : 'กำลังทำความสะอาด...'}
              </h3>
              
              {room.status === 'dirty' ? (
                <button 
                  onClick={async () => {
                    setLoading(true);
                    await logHousekeepingAction({
                      roomId: room.id,
                      roomNo: room.room_no,
                      location: room.location || null,
                      roomType: room.room_type,
                      roomPrimaryType,
                      action: 'start',
                      staffName: actorName,
                    });
                    await supabase.from('rooms').update({ status: 'cleaning', current_status: 'กำลังทำความสะอาด' }).eq('id', room.id);
                    setLoading(false);
                    onUpdate();
                  }}
                  disabled={loading}
                  className="w-full py-4 text-white font-bold rounded-xl text-lg bg-yellow-500 hover:bg-yellow-600 shadow-yellow-500/20 shadow-lg transition-all active:scale-95 mb-3"
                >
                  {loading ? 'กำลังบันทึก...' : '▶️ เริ่มทำความสะอาด'}
                </button>
              ) : (
                <button 
                  onClick={handleClean} disabled={loading}
                  className="w-full py-4 text-white font-bold rounded-xl text-lg bg-emerald-500 hover:bg-emerald-600 shadow-emerald-500/20 shadow-lg transition-all active:scale-95"
                >
                  {loading ? 'กำลังบันทึก...' : '✅ ทำความสะอาดเรียบร้อย'}
                </button>
              )}
            </div>
          )}

        </div>
      </div>
      
      {showBilling && (newBookingId || room.booking_id) && (
        <BillingModal 
          roomId={room.id}
          roomNo={room.room_no}
          bookingId={(newBookingId || room.booking_id) as string}
          onClose={() => { setShowBilling(false); onUpdate(); }}
          onSuccess={() => { setShowBilling(false); onUpdate(); }}
        />
      )}

      {showCheckoutSummary && room.booking_id && (
        <CheckoutSummaryModal
          roomId={room.id}
          roomNo={room.room_no}
          roomLocation={room.location || null}
          bookingId={room.booking_id}
          onClose={() => setShowCheckoutSummary(false)}
          onConfirmed={() => { setShowCheckoutSummary(false); handleCheckOut(true); }}
        />
      )}

      {/* ================= โมดัลแจ้งเตือนกรณีเช็คอิน/จองหลังเที่ยงคืน (00:00 - 06:44 น.) ================= */}
      {pendingMidnightWarning && (() => {
        const nowTimeDisp = getNow().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
        const bizDateDisp = displayDate.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' });
        const expectedOutDate = getNextNoon(displayDate, Number(nights) || 1);
        const expectedOutDisp = expectedOutDate.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' });
        const isOneNight = (Number(nights) || 1) === 1;
        return (
          <div
            onClick={(e) => e.stopPropagation()}
            className="fixed inset-0 z-[105] bg-slate-900/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="bg-white rounded-3xl max-w-md w-full p-5 sm:p-6 shadow-2xl border-2 border-amber-300 space-y-4 animate-in fade-in zoom-in-95 duration-150"
            >
              <div className="flex items-start gap-3">
                <div className="w-11 h-11 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center text-2xl shrink-0">
                  🌙
                </div>
                <div>
                  <h3 className="text-base font-black text-slate-900">
                    แจ้งเตือนการเข้าพักหลังเที่ยงคืน
                  </h3>
                  <p className="text-xs text-amber-800 font-bold mt-0.5">
                    เวลาปัจจุบัน {nowTimeDisp} น. ยังอยู่ในรอบบัญชีวันที่ {bizDateDisp} (ตัดรอบ 06:45 น.)
                  </p>
                </div>
              </div>

              <div className="bg-amber-50/80 border border-amber-200 rounded-2xl p-3.5 text-xs text-slate-700 space-y-2 leading-relaxed">
                <p>
                  • คุณเลือกเข้าพัก <b className="text-slate-900">{Number(nights) || 1} คืน</b> → กำหนดเช็คเอาท์คือ{' '}
                  <b className="text-rose-700">วันที่ {expectedOutDisp} เวลา 12:00 น.</b>
                </p>
                {isOneNight && (
                  <p className="text-rose-700 font-semibold">
                    ⚠️ หมายเหตุ: หากลูกค้าต้องการเข้าพักถึงพรุ่งนี้เที่ยงวัน (วันถัดไป) กรุณากดย้อนกลับเพื่อปรับเป็น <b>2 คืน</b> มิฉะนั้นหลัง 13:30 น. ระบบจะเริ่มคิดค่าปรับออกล่าช้า
                  </p>
                )}
              </div>

              <div className="flex gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setPendingMidnightWarning(null)}
                  className="w-1/2 py-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-bold text-xs transition-all cursor-pointer"
                >
                  ← กลับไปปรับจำนวนคืน
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const isRes = pendingMidnightWarning.isReservationForToday;
                    setPendingMidnightWarning(null);
                    if (isRes) {
                      handleCheckIn(activeTab, true);
                    } else {
                      setPendingSignatureCheckin({ mode: 'fresh', type: activeTab });
                    }
                  }}
                  className="w-1/2 py-3 rounded-xl bg-indigo-700 hover:bg-indigo-800 text-white font-black text-xs shadow-md transition-all cursor-pointer"
                >
                  ✅ ยืนยัน ({Number(nights) || 1} คืน)
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ================= โมดัลตรวจสอบยอด & ลงลายเซ็นลูกค้ายืนยันเข้าพักก่อนเช็คอิน ================= */}
      {pendingSignatureCheckin && (() => {
        const sigModalRoomRate = pendingSignatureCheckin.mode === 'reserved'
          ? (Number(room.actual_price) || 0)
          : (actualPrice === '' ? Number(totalTargetPrice) : Number(actualPrice));

        const sigModalExtras = dailyExtras.filter(e => !e.isVoided);
        const sigModalExtrasTotal = sigModalExtras.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
        const sigModalKeyDeposit = keyDepositEnabled ? Number(keyDepositAmount || 0) : 0;
        const sigModalGrandTotal = sigModalRoomRate + sigModalExtrasTotal + sigModalKeyDeposit;

        const sigModalPaid = pendingSignatureCheckin.mode === 'reserved'
          ? (totalPaid + (Number(payCash) || 0) + (Number(payTransfer) || 0) + (Number(payCredit) || 0))
          : (isSplitPayment ? ((Number(payCash) || 0) + (Number(payTransfer) || 0) + (Number(payCredit) || 0)) : (paymentMethod === 'none' ? 0 : totalToPay));

        const sigModalDueNow = Math.max(0, sigModalGrandTotal - sigModalPaid);

        return (
          <div
            onClick={(e) => e.stopPropagation()}
            className="fixed inset-0 z-[100] bg-slate-900/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="bg-white rounded-3xl max-w-lg w-full p-5 sm:p-6 shadow-2xl border border-slate-200 space-y-4 my-auto animate-in fade-in zoom-in-95 duration-150"
            >
              {/* หัวกระดาษสรุปยอด */}
              <div className="flex items-center justify-between pb-3 border-b border-slate-200">
                <div>
                  <div className="text-[10.5px] font-bold text-indigo-700 uppercase tracking-widest">
                    Guest Check-in Confirmation Sheet
                  </div>
                  <h3 className="text-base sm:text-lg font-black text-slate-900 mt-0.5 flex items-center gap-1.5">
                    <span>✍️ ตรวจสอบยอด & ลายเซ็นยืนยันเข้าพัก</span>
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setPendingSignatureCheckin(null)}
                  className="text-slate-400 hover:text-slate-600 p-1.5 rounded-full hover:bg-slate-100 transition-colors"
                >
                  ✕
                </button>
              </div>

              {/* ข้อมูลห้องพักและระยะเวลา */}
              <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-200/80 space-y-2 text-xs">
                <div className="flex justify-between items-center flex-wrap gap-1">
                  <div className="flex items-center gap-1.5">
                    <span className="font-black text-sm px-2.5 py-0.5 rounded-lg bg-indigo-100 text-indigo-900 border border-indigo-200">
                      ห้อง {room.room_no}
                    </span>
                    <span className="text-slate-700 font-bold">({room.room_type || "ห้องพัก"})</span>
                    <span className="text-slate-400">•</span>
                    <span className="text-indigo-800 font-bold">สาขา {roomLocation}</span>
                  </div>
                  <span className="font-bold text-slate-800 px-2 py-0.5 rounded bg-slate-200/60">
                    {pendingSignatureCheckin.mode === 'fresh' && activeTab === 'short_stay'
                      ? `พักชั่วคราว ${hours} ชม.`
                      : `ค้างคืน ${nights || 1} คืน`}
                  </span>
                </div>

                <div className="flex justify-between items-center text-slate-600 pt-1.5 border-t border-slate-200/60">
                  <span>ผู้เข้าพัก: <b className="text-slate-900">{guestName.trim() || room.guest_name || 'ไม่ระบุชื่อ'}</b></span>
                  <span>โทร: <b className="text-slate-900">{guestPhone.trim() || room.guest_phone || '-'}</b></span>
                </div>
              </div>

              {/* ตารางแจกแจงค่าใช้จ่ายทั้งหมด */}
              <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden text-xs shadow-2xs">
                <div className="bg-slate-100/90 px-3 py-2 font-bold text-slate-700 flex justify-between border-b border-slate-200">
                  <span>รายการค่าใช้จ่าย</span>
                  <span>จำนวนเงิน</span>
                </div>
                <div className="divide-y divide-slate-100 px-3 py-1 space-y-0.5">
                  <div className="flex justify-between py-1.5 text-slate-700">
                    <span>1. ค่าห้องพัก ({pendingSignatureCheckin.mode === 'fresh' && activeTab === 'short_stay' ? `${hours} ชม.` : `${nights || 1} คืน`})</span>
                    <span className="font-bold text-slate-900">฿{sigModalRoomRate.toLocaleString()}</span>
                  </div>
                  {sigModalExtras.map((ex, eIdx) => (
                    <div key={eIdx} className="flex justify-between py-1.5 text-slate-700">
                      <span className="flex items-center gap-1">
                        <span>{ex.category === 'bed' ? '🛏️' : ex.category === 'bike' ? '🛵' : '⚡'}</span>
                        <span>{ex.notes || ex.category}</span>
                      </span>
                      <span className="font-bold text-slate-900">+฿{Number(ex.amount).toLocaleString()}</span>
                    </div>
                  ))}
                  {sigModalKeyDeposit > 0 && (
                    <div className="flex justify-between py-1.5 text-slate-700">
                      <span>2. เงินมัดจำกุญแจ</span>
                      <span className="font-bold text-slate-900">+฿{sigModalKeyDeposit.toLocaleString()}</span>
                    </div>
                  )}
                </div>
                
                {/* สรุปยอดรวมและยอดคงเหลือที่ต้องชำระ */}
                <div className="bg-slate-50 p-3 border-t border-slate-200 space-y-1.5">
                  <div className="flex justify-between text-slate-600 font-semibold">
                    <span>ยอดรวมทั้งสิ้น (Grand Total):</span>
                    <span className="font-black text-slate-900">฿{sigModalGrandTotal.toLocaleString()}</span>
                  </div>
                  <div className="flex justify-between text-slate-600 font-semibold">
                    <span>ชำระแล้ว:</span>
                    <span className="font-bold text-emerald-600">฿{sigModalPaid.toLocaleString()}</span>
                  </div>
                  <div className="flex justify-between text-sm font-black text-slate-900 pt-1.5 border-t border-slate-200">
                    <span className="text-amber-800">ยอดที่ต้องชำระทันที:</span>
                    <span className="text-base text-amber-700 font-black">฿{sigModalDueNow.toLocaleString()}</span>
                  </div>
                </div>
              </div>

              {/* ช่องให้ลูกค้าลงลายเซ็น */}
              <div className="bg-slate-50 p-3 rounded-2xl border border-slate-200 space-y-1.5">
                <SignaturePad
                  ref={customerSigPadRef}
                  label="✍️ ลายเซ็นลูกค้า (เซ็นรับทราบยอดเงิน & ยืนยันการเข้าพัก)"
                  height={125}
                />
                <p className="text-[10px] text-slate-500 text-center">
                  * ใช้นิ้วมือหรือปากกาสไตลัสเซ็น หรือกดปุ่ม "ข้ามขั้นตอนนี้" ได้
                </p>
              </div>

              {/* ปุ่มดำเนินการ */}
              <div className="space-y-2 pt-1">
                <button
                  type="button"
                  disabled={loading}
                  onClick={async () => {
                    const sig = customerSigPadRef.current?.toDataURL() || null;
                    if (!sig) {
                      const proceedWithout = confirm("ยังไม่มีการลงลายเซ็น คุณต้องการยืนยันเช็คอินโดยไม่บันทึกลายเซ็นใช่หรือไม่?");
                      if (!proceedWithout) return;
                    }
                    if (pendingSignatureCheckin.mode === 'fresh') {
                      const reqType = pendingSignatureCheckin.type || activeTab;
                      setPendingSignatureCheckin(null);
                      await handleCheckIn(reqType, false, sig);
                    } else {
                      setPendingSignatureCheckin(null);
                      await handleCheckInReserved(sig);
                    }
                  }}
                  className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-700 text-white font-black rounded-2xl shadow-lg shadow-emerald-600/25 transition-all text-sm flex items-center justify-center gap-2 active:scale-98"
                >
                  <span>✅ ยืนยันเช็คอินพร้อมบันทึกลายเซ็น</span>
                </button>

                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={loading}
                    onClick={async () => {
                      if (pendingSignatureCheckin.mode === 'fresh') {
                        const reqType = pendingSignatureCheckin.type || activeTab;
                        setPendingSignatureCheckin(null);
                        await handleCheckIn(reqType, false, null);
                      } else {
                        setPendingSignatureCheckin(null);
                        await handleCheckInReserved(null);
                      }
                    }}
                    className="w-1/2 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl border border-slate-300 text-xs transition-all active:scale-98"
                    title="กดข้ามขั้นตอนนี้หากลูกค้าไม่สะดวกลงลายเซ็น"
                  >
                    ⏩ ข้ามขั้นตอนนี้ (ยังไม่เซ็น)
                  </button>
                  
                  <button
                    type="button"
                    onClick={() => setPendingSignatureCheckin(null)}
                    className="w-1/2 py-2.5 bg-white hover:bg-slate-50 text-slate-600 font-bold rounded-xl border border-slate-300 text-xs transition-all"
                  >
                    ← ย้อนกลับไปแก้ไข
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );





}
