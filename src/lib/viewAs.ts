"use client";

import { useCallback, useEffect, useState } from "react";

export type PreviewViewRole = "actual" | "staff" | "housekeeper";

export const VIEW_AS_STORAGE_KEY = "pms_preview_view_role";
const VIEW_AS_EVENT = "pms-view-as-change";

export const PREVIEW_ROLE_META: Record<
  PreviewViewRole,
  { label: string; shortLabel: string; icon: string; badgeClass: string }
> = {
  actual: {
    label: "มุมมองปกติ (สิทธิ์จริง)",
    shortLabel: "ปกติ",
    icon: "🛡️",
    badgeClass: "bg-slate-100 text-slate-800 border-slate-300",
  },
  staff: {
    label: "มุมมองพนักงาน (Staff)",
    shortLabel: "พนักงาน",
    icon: "👤",
    badgeClass: "bg-amber-100 text-amber-900 border-amber-300",
  },
  housekeeper: {
    label: "มุมมองแม่บ้าน (Housekeeper)",
    shortLabel: "แม่บ้าน",
    icon: "🧹",
    badgeClass: "bg-teal-100 text-teal-900 border-teal-300",
  },
};

/** อนุญาตตั้งแต่ระดับ ผู้ดูแล/ผู้ตรวจสอบ (Supervisor) ขึ้นไป */
export function canUsePreviewViewRole(actualRole?: string | null): boolean {
  const r = String(actualRole || "").toLowerCase();
  return r === "admin" || r === "manager" || r === "supervisor";
}

export function getStoredPreviewViewRole(): PreviewViewRole {
  if (typeof window === "undefined") return "actual";
  try {
    const v = localStorage.getItem(VIEW_AS_STORAGE_KEY);
    if (v === "staff" || v === "housekeeper") return v;
  } catch {}
  return "actual";
}

export function setStoredPreviewViewRole(mode: PreviewViewRole): void {
  if (typeof window === "undefined") return;
  try {
    if (mode === "actual") {
      localStorage.removeItem(VIEW_AS_STORAGE_KEY);
    } else {
      localStorage.setItem(VIEW_AS_STORAGE_KEY, mode);
    }
    window.dispatchEvent(new CustomEvent(VIEW_AS_EVENT, { detail: mode }));
  } catch {}
}

export function usePreviewViewRole(
  actualRole?: string | null
): [PreviewViewRole, (mode: PreviewViewRole) => void, boolean] {
  const allowed = canUsePreviewViewRole(actualRole);
  const [mode, setModeState] = useState<PreviewViewRole>("actual");

  useEffect(() => {
    if (!allowed) {
      setModeState("actual");
      return;
    }
    setModeState(getStoredPreviewViewRole());

    const onChange = (e: Event) => {
      const custom = e as CustomEvent<PreviewViewRole>;
      const next = custom.detail;
      if (next === "staff" || next === "housekeeper" || next === "actual") {
        setModeState(next);
      } else {
        setModeState(getStoredPreviewViewRole());
      }
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === VIEW_AS_STORAGE_KEY) {
        setModeState(getStoredPreviewViewRole());
      }
    };
    window.addEventListener(VIEW_AS_EVENT, onChange);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(VIEW_AS_EVENT, onChange);
      window.removeEventListener("storage", onStorage);
    };
  }, [allowed]);

  const setMode = useCallback(
    (next: PreviewViewRole) => {
      if (!allowed) return;
      setModeState(next);
      setStoredPreviewViewRole(next);
    },
    [allowed]
  );

  return [allowed ? mode : "actual", setMode, allowed];
}
