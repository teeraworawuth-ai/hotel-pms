"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, useEffect } from "react";
import ShiftManager from "./ShiftManager";
import { UserPermissions, canAccessPath, resolveEffectivePermissions } from "@/lib/permissions";
import {
  PREVIEW_ROLE_META,
  PreviewViewRole,
  setStoredPreviewViewRole,
  usePreviewViewRole,
} from "@/lib/viewAs";

const navLinks = [
  { href: "/", label: "Dashboard" },
  { href: "/audit", label: "Audit & รายงาน" },
  { href: "/activity-log", label: "Log (30 วัน)" },
  { href: "/energy", label: "Energy" },
  { href: "/bookings", label: "Booking" },
  { href: "/checkin", label: "Check-in" },
  { href: "/smart-pricing", label: "Smart Pricing" },
  { href: "/settings", label: "Settings" },
];

export default function Navbar() {
  const [isOpen, setIsOpen] = useState(false);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const pathname = usePathname();

  const [mounted, setMounted] = useState(false);
  const [userRole, setUserRole] = useState<string | null>(null);
  const [userName, setUserName] = useState<string>("");
  const [userPerms, setUserPerms] = useState<UserPermissions | undefined>(undefined);

  useEffect(() => {
    setMounted(true);
    const saved = localStorage.getItem("auth_user");
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.role) {
          const r = String(parsed.role).toLowerCase();
          setUserRole(r);
          setUserName(String(parsed.name || ""));
          setUserPerms(resolveEffectivePermissions(r, parsed.permissions));
        }
      } catch (e) {}
    }
  }, []);

  const [previewRole, setPreviewRole, canPreview] = usePreviewViewRole(userRole);

  const handleLogout = () => {
    setStoredPreviewViewRole("actual");
    localStorage.removeItem("auth_user");
    window.location.href = "/";
  };

  // แถบแสดงสถานะเมื่อผู้ดูแล/ผู้ตรวจสอบ/แอดมิน กำลังสลับดูมุมมองพนักงานหรือแม่บ้าน
  // (ยังคงสิทธิ์จริงครบทุกหน้า สามารถสลับกลับหรือข้ามไป Settings/Audit ได้ใน 1 คลิก)
  const PreviewBanner =
    mounted && canPreview && previewRole !== "actual" ? (
      <div className="no-print print:hidden sticky top-0 z-[60] bg-gradient-to-r from-indigo-700 via-purple-700 to-teal-700 text-white px-3 py-1.5 shadow-md text-[11px] sm:text-xs">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-bold">
            <span>👁️ กำลังดูในมุมมอง:</span>
            <span className="px-2 py-0.5 rounded-full bg-white text-slate-900 font-black text-[11px]">
              {PREVIEW_ROLE_META[previewRole].icon} {PREVIEW_ROLE_META[previewRole].label}
            </span>
            <span className="hidden sm:inline text-white/85 text-[11px]">
              (สิทธิ์จริง: <b>{userName || userRole?.toUpperCase()}</b> • ดูได้ทุกสถานที่ &amp; ใช้งานครบทุกสิทธิ์เดิม)
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => setPreviewRole("staff")}
              className={`px-2 py-0.5 rounded-md font-bold text-[10.5px] border transition-colors cursor-pointer ${
                previewRole === "staff"
                  ? "bg-amber-300 text-amber-950 border-amber-200"
                  : "bg-white/15 hover:bg-white/25 text-white border-white/25"
              }`}
            >
              👤 พนักงาน
            </button>
            <button
              type="button"
              onClick={() => setPreviewRole("housekeeper")}
              className={`px-2 py-0.5 rounded-md font-bold text-[10.5px] border transition-colors cursor-pointer ${
                previewRole === "housekeeper"
                  ? "bg-teal-200 text-teal-950 border-teal-100"
                  : "bg-white/15 hover:bg-white/25 text-white border-white/25"
              }`}
            >
              🧹 แม่บ้าน
            </button>
            {pathname !== "/checkin" && (
              <Link
                href="/checkin"
                className="px-2 py-0.5 rounded-md bg-white/15 hover:bg-white/25 text-white border border-white/25 font-bold text-[10.5px]"
              >
                🚪 ไป Check-in
              </Link>
            )}
            {previewRole === "housekeeper" && pathname !== "/housekeeping" && (
              <Link
                href="/housekeeping"
                className="px-2 py-0.5 rounded-md bg-white/15 hover:bg-white/25 text-white border border-white/25 font-bold text-[10.5px]"
              >
                📱 จอแม่บ้าน
              </Link>
            )}
            <Link
              href="/audit"
              className="px-2 py-0.5 rounded-md bg-white/15 hover:bg-white/25 text-white border border-white/25 font-bold text-[10.5px]"
            >
              📊 Audit
            </Link>
            <Link
              href="/settings"
              className="px-2 py-0.5 rounded-md bg-white/15 hover:bg-white/25 text-white border border-white/25 font-bold text-[10.5px]"
            >
              ⚙️ ตั้งค่า
            </Link>
            <button
              type="button"
              onClick={() => setPreviewRole("actual")}
              className="px-2.5 py-0.5 rounded-md bg-white text-indigo-800 hover:bg-indigo-50 font-black text-[10.5px] shadow-xs cursor-pointer"
            >
              ↩️ กลับมุมมองปกติ
            </button>
          </div>
        </div>
      </div>
    ) : null;

  // ซ่อน Navbar ในหน้า /checkin เฉพาะ staff / housekeeper จริงๆ หรือตอนสวมมุมมองพนักงาน/แม่บ้าน
  // และซ่อนในหน้า /housekeeping ตอนสวมมุมมอง (เพื่อไม่ให้แถบ Admin ซ้อนด้านล่าง — โดยยังแสดง PreviewBanner ด้านบนเสมอ!)
  if (
    mounted &&
    userRole &&
    ((pathname === "/checkin" &&
      ((userRole !== "admin" &&
        userRole !== "manager" &&
        userRole !== "supervisor" &&
        userRole !== "executive") ||
        (canPreview && previewRole !== "actual"))) ||
      (pathname === "/housekeeping" && canPreview && previewRole !== "actual"))
  ) {
    return PreviewBanner;
  }

  return (
    <>
      {PreviewBanner}
      <header className="sticky top-0 z-50 glass border-b border-white/20 no-print print:hidden">
        <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8">
          <div className="flex justify-between items-center h-11 sm:h-14">
            {/* Logo */}
            <div className="flex-shrink-0 flex items-center">
              <Link
                href="/"
                className="text-base sm:text-xl font-bold text-slate-800 flex items-center"
                onClick={() => setIsOpen(false)}
              >
                ⚡ Hotel PMS{" "}
                <span className="ml-1.5 sm:ml-2 px-1.5 sm:px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[9px] sm:text-[10px] font-black tracking-widest leading-none">
                  v3.4
                </span>
              </Link>
            </div>

            {/* Desktop Menu (ใช้สิทธิ์จริงเสมอ เพื่อไม่ล็อก Admin/Supervisor ออก) */}
            <nav className="hidden md:flex space-x-4 text-sm">
              {navLinks
                .filter((link) => {
                  if (!userRole) return true;
                  return canAccessPath(link.href, userRole, userPerms);
                })
                .map((link) => {
                  const isActive =
                    link.href === "/" ? pathname === "/" : pathname.startsWith(link.href);
                  return (
                    <Link
                      key={link.href}
                      href={link.href}
                      className={`font-medium transition-colors whitespace-nowrap ${
                        isActive
                          ? "text-blue-600 border-b-2 border-blue-600"
                          : "text-slate-600 hover:text-blue-600"
                      }`}
                    >
                      {link.label}
                    </Link>
                  );
                })}
            </nav>

            <div className="hidden md:flex items-center ml-auto gap-1.5">
              {/* ปุ่มสลับมุมมอง (สำหรับ Supervisor / Manager / Admin) */}
              {mounted && canPreview && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setViewMenuOpen((o) => !o)}
                    title="สลับดูมุมมองแบบพนักงานหรือแม่บ้าน (โดยยังคงสิทธิ์จริงครบถ้วน)"
                    className={`px-2 py-1 rounded-lg border text-[11px] font-black flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
                      previewRole === "actual"
                        ? "bg-slate-100 hover:bg-slate-200 text-slate-700 border-slate-300"
                        : PREVIEW_ROLE_META[previewRole].badgeClass
                    }`}
                  >
                    <span>👁️</span>
                    <span>{previewRole === "actual" ? "มุมมอง" : PREVIEW_ROLE_META[previewRole].shortLabel}</span>
                    <span className="text-[9px] opacity-70">▾</span>
                  </button>
                  {viewMenuOpen && (
                    <div className="absolute right-0 mt-1.5 w-60 bg-white border border-slate-200 rounded-xl shadow-xl py-1.5 z-50 text-xs">
                      <div className="px-3 py-1 text-[10px] font-bold text-slate-400 border-b border-slate-100">
                        สลับมุมมองตรวจงาน (คงสิทธิ์จริงเดิม)
                      </div>
                      {(["actual", "staff", "housekeeper"] as PreviewViewRole[]).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => {
                            setPreviewRole(m);
                            setViewMenuOpen(false);
                          }}
                          className={`w-full text-left px-3 py-2 font-bold flex items-center justify-between hover:bg-slate-50 cursor-pointer ${
                            previewRole === m ? "bg-indigo-50 text-indigo-800" : "text-slate-700"
                          }`}
                        >
                          <span>
                            {PREVIEW_ROLE_META[m].icon} {PREVIEW_ROLE_META[m].label}
                          </span>
                          {previewRole === m && <span className="text-indigo-600 text-[10px]">●</span>}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {userRole === "executive" ? (
                <span className="px-2.5 py-1 rounded-lg bg-purple-100 text-purple-900 border border-purple-300 text-xs font-black">
                  👁️ ผู้บริหาร (ดูได้ 3 หน้า • ห้ามแก้ไข)
                </span>
              ) : (
                userRole !== "staff" && <ShiftManager />
              )}
              <button
                onClick={handleLogout}
                className="text-red-600 font-bold text-xs ml-1 px-2.5 py-1.5 rounded-lg border border-red-200 bg-red-50/60 hover:bg-red-100 transition-colors"
              >
                🚪 Logout
              </button>
            </div>

            {/* Mobile Menu & Quick Logout Button */}
            <div className="md:hidden flex items-center gap-1.5">
              <button
                onClick={handleLogout}
                className="px-2 py-1 rounded-md text-[11px] font-bold text-rose-600 bg-rose-50 hover:bg-rose-100 border border-rose-200 transition-colors"
                title="ออกจากระบบ"
              >
                🚪 ออก
              </button>
              <button
                onClick={() => setIsOpen(!isOpen)}
                className="text-slate-600 hover:text-slate-800 p-1.5 rounded-md focus:outline-none border border-slate-200 bg-white/80"
                aria-label="Toggle menu"
              >
                {isOpen ? (
                  <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                ) : (
                  <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
                  </svg>
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Mobile Dropdown Menu */}
        {isOpen && (
          <div className="md:hidden border-t border-white/20 bg-white/95 backdrop-blur-sm shadow-lg">
            <nav className="flex flex-col px-4 py-3 space-y-1">
              {navLinks
                .filter((link) => {
                  if (!userRole) return true;
                  return canAccessPath(link.href, userRole, userPerms);
                })
                .map((link) => {
                  const isActive =
                    link.href === "/" ? pathname === "/" : pathname.startsWith(link.href);
                  return (
                    <Link
                      key={link.href}
                      href={link.href}
                      onClick={() => setIsOpen(false)}
                      className={`block px-3 py-2 rounded-md font-medium text-sm ${
                        isActive
                          ? "text-blue-600 bg-blue-50 font-bold"
                          : "text-slate-600 hover:text-blue-600 hover:bg-slate-50"
                      }`}
                    >
                      {link.label}
                    </Link>
                  );
                })}

              {mounted && canPreview && (
                <div className="pt-2 pb-1 border-t border-slate-200 mt-1 space-y-1">
                  <div className="text-[11px] font-bold text-slate-400 px-1">
                    👁️ สลับมุมมองตรวจงาน (คงสิทธิ์จริงเดิม)
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {(["actual", "staff", "housekeeper"] as PreviewViewRole[]).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => {
                          setPreviewRole(m);
                          setIsOpen(false);
                        }}
                        className={`py-1.5 px-2 rounded-lg text-xs font-black border ${
                          previewRole === m
                            ? "bg-indigo-600 text-white border-indigo-600"
                            : "bg-slate-50 text-slate-700 border-slate-200"
                        }`}
                      >
                        {PREVIEW_ROLE_META[m].icon} {PREVIEW_ROLE_META[m].shortLabel}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="pt-3 pb-2 border-t border-slate-200 mt-2 space-y-2">
                {userRole !== "executive" && userRole !== "staff" && (
                  <div className="px-1">
                    <ShiftManager />
                  </div>
                )}
                <button
                  onClick={handleLogout}
                  className="w-full py-2 px-3 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold text-xs flex items-center justify-center gap-1.5"
                >
                  🚪 ออกจากระบบ (Logout)
                </button>
              </div>
            </nav>
          </div>
        )}
      </header>
    </>
  );
}
