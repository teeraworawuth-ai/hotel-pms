export type UserRole =
  | "admin"
  | "manager"
  | "supervisor"
  | "executive"
  | "staff"
  | "housekeeper";

export const ROLE_LEVEL: Record<string, number> = {
  admin: 100,
  manager: 80,
  executive: 70,
  supervisor: 60,
  staff: 20,
  housekeeper: 10,
};

export const ROLE_LABELS: Record<string, string> = {
  admin: "แอดมิน (Admin / เจ้าของ)",
  manager: "ผู้จัดการ (Manager)",
  supervisor: "ผู้ดูแล / ผู้ตรวจสอบ (Supervisor)",
  executive: "ผู้บริหาร (ดูอย่างเดียว)",
  staff: "พนักงานเคาน์เตอร์ (Staff)",
  housekeeper: "แม่บ้าน (Housekeeper)",
};

export interface UserPermissions {
  // แท็บในหน้า Audit & รายงาน (/audit)
  auditDaily: boolean; // รายงานเงินสดประจำวัน
  auditConsolidation: boolean; // รวมเงินสด 4 สาขา & ฝากธนาคาร
  auditOtherReports: boolean; // รายงานการจอง, ผู้เข้าพัก, ความผิดปกติ, ประวัติตรวจสอบ, Log 30 วัน

  // หน้าหลักต่างๆ ในระบบ
  pageDashboard: boolean; // /
  pageBookings: boolean; // /bookings
  pageCheckin: boolean; // /checkin
  pageEnergy: boolean; // /energy
  pageSmartPricing: boolean; // /smart-pricing
  pageActivityLog: boolean; // /activity-log

  // หน้าตั้งค่า (/settings)
  pageSettingsSystem: boolean; // ตั้งค่าห้องพัก, ราคา, บัญชี, Tuya
  pageSettingsUsers: boolean; // จัดการผู้ใช้งาน (เห็น/แก้เฉพาะระดับต่ำกว่าตนเอง)
}

export const PERMISSION_LABELS: { key: keyof UserPermissions; label: string; group: "audit" | "pages" | "settings" }[] = [
  { key: "auditDaily", label: "ดูรายงานเงินสดประจำวัน", group: "audit" },
  { key: "auditConsolidation", label: "ดูรวมเงินสด 4 สาขา & ฝากธนาคาร", group: "audit" },
  { key: "auditOtherReports", label: "ดูรายงานจอง/ผู้เข้าพัก/ความผิดปกติ/Log", group: "audit" },
  { key: "pageDashboard", label: "หน้าหลัก Dashboard", group: "pages" },
  { key: "pageCheckin", label: "หน้า Check-in / เคาน์เตอร์", group: "pages" },
  { key: "pageBookings", label: "หน้าใบรายงานรับจองห้องพัก", group: "pages" },
  { key: "pageEnergy", label: "หน้าตรวจสอบพลังงาน (Energy)", group: "pages" },
  { key: "pageActivityLog", label: "หน้าประวัติการใช้งาน (Log 30 วัน)", group: "pages" },
  { key: "pageSmartPricing", label: "หน้าตั้งค่าราคา (Smart Pricing)", group: "pages" },
  { key: "pageSettingsUsers", label: "จัดการผู้ใช้งาน (เฉพาะระดับต่ำกว่าตน)", group: "settings" },
  { key: "pageSettingsSystem", label: "ตั้งค่าระบบ/ห้องพัก/บัญชีธนาคาร", group: "settings" },
];

export function getRoleLevel(role?: string | null): number {
  const r = String(role || "staff").toLowerCase();
  return ROLE_LEVEL[r] ?? 20;
}

export function getDefaultPermissionsForRole(role?: string | null): UserPermissions {
  const r = String(role || "staff").toLowerCase();

  if (r === "admin" || r === "manager") {
    return {
      auditDaily: true,
      auditConsolidation: true,
      auditOtherReports: true,
      pageDashboard: true,
      pageBookings: true,
      pageCheckin: true,
      pageEnergy: true,
      pageSmartPricing: true,
      pageActivityLog: true,
      pageSettingsSystem: true,
      pageSettingsUsers: true,
    };
  }

  if (r === "supervisor") {
    // ผู้ดูแล / ผู้ตรวจสอบ: ดูออดิทส่วนตรวจสอบ และดูรายงานการเงินได้เฉพาะ "ตารางเช็คอิน" (ซ่อนส่วนส่งเงินสด/สรุปด้านบน), จัดการพนักงานระดับต่ำกว่าตนได้
    return {
      auditDaily: true,
      auditConsolidation: false,
      auditOtherReports: true,
      pageDashboard: true,
      pageBookings: false,
      pageCheckin: true,
      pageEnergy: true,
      pageSmartPricing: false,
      pageActivityLog: true,
      pageSettingsSystem: false,
      pageSettingsUsers: true,
    };
  }

  if (r === "executive") {
    return {
      auditDaily: true,
      auditConsolidation: true,
      auditOtherReports: true,
      pageDashboard: true,
      pageBookings: false,
      pageCheckin: true,
      pageEnergy: false,
      pageSmartPricing: false,
      pageActivityLog: false,
      pageSettingsSystem: false,
      pageSettingsUsers: false,
    };
  }

  // staff / housekeeper
  return {
    auditDaily: false,
    auditConsolidation: false,
    auditOtherReports: false,
    pageDashboard: false,
    pageBookings: false,
    pageCheckin: true,
    pageEnergy: false,
    pageSmartPricing: false,
    pageActivityLog: false,
    pageSettingsSystem: false,
    pageSettingsUsers: false,
  };
}

export function resolveEffectivePermissions(
  role?: string | null,
  custom?: Partial<UserPermissions> | null
): UserPermissions {
  const r = String(role || "staff").toLowerCase();
  const base = getDefaultPermissionsForRole(r);
  const merged = custom ? { ...base, ...custom } : base;

  // บังคับขอบเขตสิทธิ์หลักของระดับผู้ดูแล / ผู้ตรวจสอบ (Supervisor) ให้มีผลทันทีแม้ยังมีค่าเก่าค้างใน localStorage
  if (r === "supervisor") {
    return {
      ...merged,
      auditDaily: true,
      auditConsolidation: false, // ห้ามเห็นรวมเงินสด 4 สาขา & ฝากธนาคารเด็ดขาด
      auditOtherReports: custom?.auditOtherReports !== false,
      pageBookings: false, // ซ่อนหน้า Booking
      pageCheckin: true,
      pageEnergy: true,
      pageActivityLog: true,
      pageSmartPricing: false,
      pageSettingsSystem: false,
      pageSettingsUsers: true,
    };
  }

  return merged;
}

/**
 * ตรวจสอบว่า actorRole สามารถมองเห็นและจัดการ targetRole ได้หรือไม่
 * กฎ:
 * - admin (Level 100) เห็นและจัดการได้ทุกระดับ
 * - supervisor (Level 60) เห็นและจัดการได้เฉพาะระดับ พนักงาน (staff) และ แม่บ้าน (housekeeper) เท่านั้น
 * - ระดับอื่นๆ เห็นและจัดการได้เฉพาะระดับที่ "ต่ำกว่า" ตนเองเท่านั้น (ไม่เห็นระดับเดียวกันและระดับสูงกว่า)
 */
export function canManageRole(actorRole?: string | null, targetRole?: string | null): boolean {
  const actor = String(actorRole || "staff").toLowerCase();
  const target = String(targetRole || "staff").toLowerCase();
  const actorLvl = getRoleLevel(actor);
  if (actorLvl >= ROLE_LEVEL.admin) return true;
  if (actor === "supervisor") {
    return target === "staff" || target === "housekeeper";
  }
  const targetLvl = getRoleLevel(target);
  return targetLvl < actorLvl;
}

export function canAccessPath(
  pathname: string,
  role?: string | null,
  perms?: UserPermissions
): boolean {
  const r = String(role || "staff").toLowerCase();
  if (r === "admin") return true;

  const eff = perms || getDefaultPermissionsForRole(r);

  if (pathname === "/") return eff.pageDashboard;
  if (pathname.startsWith("/checkin")) return eff.pageCheckin;
  if (pathname.startsWith("/bookings")) return eff.pageBookings;
  if (pathname.startsWith("/energy")) return eff.pageEnergy;
  if (pathname.startsWith("/smart-pricing")) return eff.pageSmartPricing;
  if (pathname.startsWith("/activity-log")) return eff.pageActivityLog;
  if (pathname.startsWith("/audit")) {
    return eff.auditDaily || eff.auditConsolidation || eff.auditOtherReports;
  }
  if (pathname.startsWith("/settings")) {
    return eff.pageSettingsUsers || eff.pageSettingsSystem;
  }

  // fallback สำหรับหน้าอื่นๆ ที่ไม่ได้จำกัดเฉพาะ
  return r === "manager" || r === "supervisor";
}
