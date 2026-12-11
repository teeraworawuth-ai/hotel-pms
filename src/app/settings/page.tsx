"use client";
import StaffSettings from '@/app/components/StaffSettings';

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { AVAILABLE_ICONS, renderIcon } from "../components/RoomIcons";
import PosSettings from "@/app/components/PosSettings";
import TuyaApiSettings from "@/app/components/TuyaApiSettings";
import RatePlanSettings from "@/app/components/RatePlanSettings";
import EarlyCheckinSettings from "@/app/components/EarlyCheckinSettings";
import LateCheckoutSettings from "@/app/components/LateCheckoutSettings";
import HousekeepingSettings from "@/app/components/HousekeepingSettings";
import { PrimaryRoomType, inferPrimaryRoomType } from "@/lib/earlyCheckin";
import { logActivity } from "@/lib/activityLog";
import Link from "next/link";
import { PREVIEW_ROLE_META, PreviewViewRole, usePreviewViewRole } from "@/lib/viewAs";
import { resolveEffectivePermissions } from "@/lib/permissions";

type Room = {
  id: string;
  room_no: string;
  floor: string;
  room_type: string;
  price_night: number;
  price_temp: number;
  key_deposit: number;
  tuya_device_id: string | null;
  tuya_local_key: string | null;
  tuya_ip: string | null;
  current_status: string;
  location: string | null;
  last_active_at: string | null;
  has_balcony: boolean;
};

export default function SettingsPage() {
  const [activeTab, setActiveTab] = useState<'rooms' | 'pos' | 'tuya' | 'rate-plans' | 'extras' | 'staff' | 'early-checkin' | 'housekeeping'>('rate-plans');
  const [canManageSystem, setCanManageSystem] = useState(true);
  const [canManageUsers, setCanManageUsers] = useState(true);
  const [actualUserRole, setActualUserRole] = useState<string>('admin');
  const [previewRole, setPreviewRole, canPreview] = usePreviewViewRole(actualUserRole);

  useEffect(() => {
    try {
      const saved = localStorage.getItem('auth_user');
      if (saved) {
        const parsed = JSON.parse(saved);
        const role = String(parsed?.role || 'staff').toLowerCase();
        setActualUserRole(role);
        if (role !== 'admin') {
          const eff = resolveEffectivePermissions(role, parsed?.permissions);
          setCanManageSystem(eff.pageSettingsSystem);
          setCanManageUsers(eff.pageSettingsUsers);
          if (!eff.pageSettingsSystem && eff.pageSettingsUsers) {
            setActiveTab('staff');
          }
        }
      }
    } catch {}
  }, []);
  
  const [rooms, setRooms] = useState<Room[]>([]);
  const [loading, setLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingRoom, setEditingRoom] = useState<Room | null>(null);
  const [locations, setLocations] = useState<string[]>([]);
  const [activeLocation, setActiveLocation] = useState<string>("ทั้งหมด");
  const [savedRoomTypes, setSavedRoomTypes] = useState<string[]>(['เดี่ยว', 'คู่', 'บ้าน']);
  const [roomTypeInput, setRoomTypeInput] = useState("");
  const [showRoomTypeDropdown, setShowRoomTypeDropdown] = useState(false);
  const [roomIconsMap, setRoomIconsMap] = useState<Record<string, string[]>>({});
  const [formIcons, setFormIcons] = useState<string[]>([]);
  const [savedRoomOptions, setSavedRoomOptions] = useState<string[]>([]);
  const [roomOptionInput, setRoomOptionInput] = useState("");
  const [showRoomOptionDropdown, setShowRoomOptionDropdown] = useState(false);
  const [roomOptionsMap, setRoomOptionsMap] = useState<Record<string, string>>({});
  const [roomMainTypesMap, setRoomMainTypesMap] = useState<Record<string, PrimaryRoomType>>({});
  const [formMainType, setFormMainType] = useState<PrimaryRoomType>('เตียงเดี่ยว');
  const [tuyaSyncStatus, setTuyaSyncStatus] = useState<{ ok: boolean; error_code?: string | number | null; error_msg?: string | null } | null>(null);
  const [tuyaDeviceOnlineMap, setTuyaDeviceOnlineMap] = useState<Record<string, { online: boolean; checked_at: string }>>({});
  const availableIcons = AVAILABLE_ICONS;

  // Form State
  const [formData, setFormData] = useState({
    room_no: "",
    floor: "1",
    room_type: "เดี่ยว",
    price_night: 750,
    price_temp: 350,
      key_deposit: 200,
    location: "สถานที่หลัก",
    tuya_device_id: "",
    tuya_local_key: "",
    tuya_ip: "",
    has_balcony: false,
  });

  useEffect(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const tabParam = params.get("tab");
      if (tabParam === "extra-services") {
        setActiveTab("early-checkin");
      } else if (tabParam === "rooms" || tabParam === "pos" || tabParam === "tuya" || tabParam === "rate-plans" || tabParam === "extras" || tabParam === "staff" || tabParam === "early-checkin" || tabParam === "housekeeping") {
        setActiveTab(tabParam as any);
      }
    }
    fetchRooms();
  }, []);

  async function fetchRooms() {
    setLoading(true);
    
    // Fetch targeted system settings keys so it never hits PostgREST 1000-row cap
    const { data: allSettings } = await supabase
      .from("system_settings")
      .select("key, value")
      .in("key", ["locations_order", "room_types", "room_options", "room_icons_map", "room_options_map", "room_main_types", "tuya_sync_status", "tuya_device_online_map"]);
      
    let settingsData = null;
    let loadedRoomTypes: string[] = [];
    let loadedMainTypes: Record<string, PrimaryRoomType> = {};
    if (allSettings) {
      const locOrder = allSettings.find(s => s.key === "locations_order");
      if (locOrder) settingsData = locOrder;
      
      const rTypes = allSettings.find(s => s.key === "room_types")?.value;
      if (Array.isArray(rTypes)) {
        loadedRoomTypes = rTypes;
        setSavedRoomTypes(rTypes);
      }
      
      const rOpts = allSettings.find(s => s.key === "room_options")?.value;
      if (Array.isArray(rOpts)) setSavedRoomOptions(rOpts);
      
      const rIcons = allSettings.find(s => s.key === "room_icons_map")?.value;
      if (rIcons) setRoomIconsMap(rIcons);
      
      const rOptsMap = allSettings.find(s => s.key === "room_options_map")?.value;
      if (rOptsMap) setRoomOptionsMap(rOptsMap);

      const rMainTypes = allSettings.find(s => s.key === "room_main_types")?.value;
      if (rMainTypes && typeof rMainTypes === "object") {
        loadedMainTypes = { ...rMainTypes };
      }

      const syncStatusVal = allSettings.find(s => s.key === "tuya_sync_status")?.value;
      if (syncStatusVal && typeof syncStatusVal === "object") {
        setTuyaSyncStatus(syncStatusVal);
      }

      const onlineMapVal = allSettings.find(s => s.key === "tuya_device_online_map")?.value;
      if (onlineMapVal && typeof onlineMapVal === "object") {
        setTuyaDeviceOnlineMap(onlineMapVal);
      }
    }
      
    // Fetch rooms ordered by their individual sort_order
    const { data: roomsData, error } = await supabase
      .from("rooms")
      .select("*")
      .order("sort_order", { ascending: true });

    if (error) {
      console.error("Error fetching rooms:", error);
    } else {
      let fetchedRooms = roomsData || [];

      // ซิงค์ประเภทห้องทั้งหมดที่มีอยู่จริงในตาราง rooms เข้าสู่ savedRoomTypes อัตโนมัติ
      const mergedTypesSet = new Set<string>(loadedRoomTypes.filter(Boolean));
      let addedNewTypeFromRooms = false;
      fetchedRooms.forEach((r: any) => {
        const rt = String(r.room_type || "").trim();
        if (rt && !mergedTypesSet.has(rt)) {
          mergedTypesSet.add(rt);
          addedNewTypeFromRooms = true;
        }
      });
      if (mergedTypesSet.size > 0) {
        const mergedTypesList = Array.from(mergedTypesSet);
        setSavedRoomTypes(mergedTypesList);
        if (addedNewTypeFromRooms) {
          await supabase.from("system_settings").upsert({ key: "room_types", value: mergedTypesList }, { onConflict: "key" });
        }
      }

      // ตรวจสอบและเติมประเภทหลัก (Primary Room Type) ให้ห้องพักทั้งหมดโดยอัตโนมัติ
      let mainTypesChanged = false;
      const updatedMainTypes: Record<string, PrimaryRoomType> = { ...loadedMainTypes };
      fetchedRooms.forEach((r: any) => {
        if (!updatedMainTypes[r.id]) {
          updatedMainTypes[r.id] = inferPrimaryRoomType(r.room_type);
          mainTypesChanged = true;
        }
      });
      setRoomMainTypesMap(updatedMainTypes);
      if (mainTypesChanged) {
        await supabase.from("system_settings").upsert({ key: "room_main_types", value: updatedMainTypes }, { onConflict: "key" });
      }
      
      // Apply location-based grouping/sorting if available
      if (settingsData && settingsData.value) {
        const locationsOrder = settingsData.value as string[];
        
        fetchedRooms.sort((a, b) => {
          const locA = a.location || "ไม่มีสถานที่";
          const locB = b.location || "ไม่มีสถานที่";
          
          let indexA = locationsOrder.indexOf(locA);
          let indexB = locationsOrder.indexOf(locB);
          
          if (indexA === -1) indexA = 999;
          if (indexB === -1) indexB = 999;
          
          if (indexA !== indexB) {
            return indexA - indexB;
          }
          
          return (a.sort_order || 0) - (b.sort_order || 0);
        });

        // Extract locations in correct order
        const uniqueLocs = Array.from(new Set(fetchedRooms.map(r => r.location || "ไม่มีสถานที่")));
        const sortedLocs = [
          ...locationsOrder.filter(loc => uniqueLocs.includes(loc)),
          ...uniqueLocs.filter(loc => !locationsOrder.includes(loc))
        ];
        setLocations(["ทั้งหมด", ...sortedLocs]);
      } else {
        const uniqueLocs = Array.from(new Set(fetchedRooms.map(r => r.location || "ไม่มีสถานที่")));
        setLocations(["ทั้งหมด", ...uniqueLocs]);
      }
      
      setRooms(fetchedRooms);
    }
    setLoading(false);
  }

  function openModal(room: Room | null = null) {
    if (room) {
      setEditingRoom(room);
      setRoomTypeInput(room.room_type);
      setFormMainType(roomMainTypesMap[room.id] || inferPrimaryRoomType(room.room_type));
      setRoomOptionInput(roomOptionsMap[room.id] || "");
      setFormIcons(roomIconsMap[room.id] || []);
      setFormData({
        room_no: room.room_no,
        floor: room.floor,
        room_type: room.room_type,
        price_night: room.price_night,
        price_temp: room.price_temp,
        key_deposit: room.key_deposit || 200,
        location: room.location || "สถานที่หลัก",
        tuya_device_id: room.tuya_device_id || "",
        tuya_local_key: room.tuya_local_key || "",
        tuya_ip: room.tuya_ip || "",
        has_balcony: room.has_balcony || false,
      });
    } else {
      setEditingRoom(null);
      setRoomTypeInput('เดี่ยว');
      setFormMainType('เตียงเดี่ยว');
      setFormData({
        room_no: "",
        floor: "1",
        room_type: "เดี่ยว",
        price_night: 750,
        price_temp: 350,
        key_deposit: 200,
        location: "สถานที่หลัก",
        tuya_device_id: "",
        tuya_local_key: "",
        tuya_ip: "",
        has_balcony: false,
      });
      setRoomOptionInput("");
    }
    setIsModalOpen(true);
  }

  function closeModal() {
    setIsModalOpen(false);
    setEditingRoom(null);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();

    if (!formMainType) {
      alert("กรุณาระบุประเภทหลัก (เตียงเดี่ยว, เตียงคู่, หรือ บ้าน)");
      return;
    }
    
    const payload = {
      ...formData,
      tuya_device_id: formData.tuya_device_id || null,
      tuya_local_key: formData.tuya_local_key || null,
      tuya_ip: formData.tuya_ip || null,
    };

    let savedRoomId = editingRoom?.id;

    if (editingRoom) {
      // Update
      const { error } = await supabase.from("rooms").update(payload).eq("id", editingRoom.id);
      if (error) alert("Error updating room: " + error.message);
      else {
        await logActivity({
          category: "settings",
          action: "UPDATE",
          target: `ห้อง ${payload.room_no}`,
          details: `แก้ไขข้อมูลห้องพัก ${payload.room_no} (${payload.room_type}, ค้างคืน ฿${payload.price_night}, ชั่วคราว ฿${payload.price_temp}, มัดจำ ฿${payload.key_deposit})`,
          roomNo: payload.room_no,
        });
      }
    } else {
      // Insert
      const { data, error } = await supabase.from("rooms").insert([payload]).select().single();
      if (error) {
        alert("Error adding room: " + error.message);
      } else if (data) {
        savedRoomId = data.id;
        await logActivity({
          category: "settings",
          action: "CREATE",
          target: `ห้อง ${payload.room_no}`,
          details: `เพิ่มห้องพักใหม่ ${payload.room_no} (${payload.room_type}, ค้างคืน ฿${payload.price_night}, ชั่วคราว ฿${payload.price_temp})`,
          roomNo: payload.room_no,
        });
      }
    }

    // กระตุ้น Tuya API ให้ดึงข้อมูลทันทีเพื่ออัปเดตสถานะออนไลน์
    try {
      await fetch("/api/cron/tuya-sync");
      
      // กระตุ้นดึงประวัติย้อนหลังด้วย (ถ้ามี Device ID)
      if (savedRoomId && payload.tuya_device_id) {
        fetch(`/api/tuya-sync-history?room_id=${savedRoomId}&device_id=${payload.tuya_device_id}`)
          .catch(err => console.error("History sync error", err));
      }
    } catch (err) {
      console.error("Tuya sync error", err);
    }

    
    
    const trimmedRoomType = String(payload.room_type || roomTypeInput || "").trim();
    if (trimmedRoomType && !savedRoomTypes.includes(trimmedRoomType)) {
      const nextTypes = [...savedRoomTypes, trimmedRoomType];
      setSavedRoomTypes(nextTypes);
      await supabase.from("system_settings").upsert({ key: "room_types", value: nextTypes }, { onConflict: "key" });
    }

    const trimmedRoomOption = String(roomOptionInput || "").trim();
    if (trimmedRoomOption && !savedRoomOptions.includes(trimmedRoomOption)) {
      const nextOpts = [...savedRoomOptions, trimmedRoomOption];
      setSavedRoomOptions(nextOpts);
      await supabase.from("system_settings").upsert({ key: "room_options", value: nextOpts }, { onConflict: "key" });
    }

    const newMap = { ...roomOptionsMap };
    if (savedRoomId) {
      const newIconMap = { ...roomIconsMap };
      if (formIcons.length > 0) newIconMap[savedRoomId] = formIcons;
      else delete newIconMap[savedRoomId];
      await supabase.from("system_settings").upsert({ key: "room_icons_map", value: newIconMap }, { onConflict: "key" });
      setRoomIconsMap(newIconMap);

      if (trimmedRoomOption) newMap[savedRoomId] = trimmedRoomOption;
      else delete newMap[savedRoomId];
      await supabase.from("system_settings").upsert({ key: "room_options_map", value: newMap }, { onConflict: "key" });

      const nextMainTypes = { ...roomMainTypesMap, [savedRoomId]: formMainType };
      setRoomMainTypesMap(nextMainTypes);
      await supabase.from("system_settings").upsert({ key: "room_main_types", value: nextMainTypes }, { onConflict: "key" });
    }
      closeModal();
      fetchRooms();
    }

  async function handleDelete(id: string, roomNo: string) {
    if (confirm(`คุณต้องการลบห้อง ${roomNo} ใช่หรือไม่?`)) {
      const { error } = await supabase.from("rooms").delete().eq("id", id);
      if (error) alert("Error deleting room");
      else {
        await logActivity({
          category: "settings",
          action: "DELETE",
          target: `ห้อง ${roomNo}`,
          details: `ลบห้องพัก ${roomNo} ออกจากระบบ`,
          roomNo,
        });
        fetchRooms();
      }
    }
  }

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <header className="flex flex-col md:flex-row justify-between md:items-end gap-4 border-b border-slate-200 pb-4">
        <div>
          <h1 className="text-3xl font-bold text-slate-800 tracking-tight">ตั้งค่าระบบ</h1>
          <p className="text-slate-500 mt-2">ตั้งค่าห้องพัก, แผนราคา, บัญชีธนาคารรับโอน และจัดการผู้ใช้งาน</p>
        </div>
                <div className="flex gap-2 bg-slate-100 p-1 rounded-xl overflow-x-auto">
          {canManageSystem && (
            <>
              <button 
                onClick={() => setActiveTab('rooms')} 
                className={`whitespace-nowrap px-6 py-2.5 rounded-lg font-bold text-sm transition-all ${activeTab === 'rooms' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
              >
                ตั้งค่าห้องพัก
              </button>
              <button 
                onClick={() => setActiveTab('rate-plans')} 
                className={`whitespace-nowrap px-6 py-2.5 rounded-lg font-bold text-sm transition-all ${activeTab === 'rate-plans' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
              >
                แผนราคา (Rate Plans)
              </button>
              <button 
                onClick={() => setActiveTab('early-checkin')} 
                className={`whitespace-nowrap px-6 py-2.5 rounded-lg font-bold text-sm transition-all ${activeTab === 'early-checkin' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
              >
                ⚙️ ตั้งค่าบริการเสริมอื่นๆ
              </button>
              <button 
                onClick={() => setActiveTab('pos')} 
                className={`whitespace-nowrap px-6 py-2.5 rounded-lg font-bold text-sm transition-all ${activeTab === 'pos' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
              >
                🏦 บัญชีธนาคาร &amp; สลิป
              </button>
              <button 
                onClick={() => setActiveTab('housekeeping')} 
                className={`whitespace-nowrap px-6 py-2.5 rounded-lg font-bold text-sm transition-all ${activeTab === 'housekeeping' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
              >
                🧹 แม่บ้าน
              </button>
              <button 
                onClick={() => setActiveTab('tuya')} 
                className={`whitespace-nowrap px-6 py-2.5 rounded-lg font-bold text-sm transition-all ${activeTab === 'tuya' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
              >
                ตั้งค่าคีย์ Tuya
              </button>
            </>
          )}
          {canManageUsers && (
            <button 
              onClick={() => setActiveTab('staff')} 
              className={`whitespace-nowrap px-6 py-2.5 rounded-lg font-bold text-sm transition-all ${activeTab === 'staff' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
            >
              จัดการผู้ใช้งาน (Staff)
            </button>
          )}
        </div>
      </header>

      {/* กล่องสลับมุมมองพนักงาน / แม่บ้าน (เฉพาะ ผู้ดูแล/ผู้ตรวจสอบ ขึ้นไป — คงสิทธิ์จริงเดิมครบถ้วน) */}
      {canPreview && (
        <div className="bg-gradient-to-r from-slate-50 to-indigo-50/70 border border-indigo-200 rounded-2xl p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 shadow-2xs">
          <div>
            <div className="text-sm font-black text-slate-800 flex items-center gap-1.5">
              <span>👁️</span>
              <span>สลับมุมมองตรวจสอบระบบ (สวมรอยดูหน้าจอพนักงาน / แม่บ้าน)</span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              ใช้ตรวจปัญหาหรือทดสอบหน้างานเหมือนที่พนักงาน/แม่บ้านเห็นจริง โดย <b>ยังคงสิทธิ์ระดับ {actualUserRole.toUpperCase()}</b> และกดกลับมุมมองปกติได้ตลอดเวลา
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(["actual", "staff", "housekeeper"] as PreviewViewRole[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setPreviewRole(m)}
                className={`px-3 py-1.5 rounded-xl text-xs font-black border transition-all cursor-pointer ${
                  previewRole === m
                    ? "bg-indigo-600 text-white border-indigo-600 shadow-sm"
                    : "bg-white text-slate-700 border-slate-200 hover:bg-indigo-50"
                }`}
              >
                {PREVIEW_ROLE_META[m].icon} {PREVIEW_ROLE_META[m].label}
              </button>
            ))}
            <Link
              href="/checkin"
              className="px-3 py-1.5 rounded-xl text-xs font-black bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs"
            >
              🚪 เปิดหน้า Check-in ▶
            </Link>
            {previewRole === "housekeeper" && (
              <Link
                href="/housekeeping"
                className="px-3 py-1.5 rounded-xl text-xs font-black bg-teal-600 hover:bg-teal-700 text-white shadow-xs"
              >
                📱 จอแม่บ้าน (/housekeeping) ▶
              </Link>
            )}
          </div>
        </div>
      )}

      {(!canManageSystem && canManageUsers) || activeTab === 'staff' ? (
        <StaffSettings />
      ) : activeTab === 'pos' ? (
        <PosSettings />
      ) : activeTab === 'housekeeping' ? (
        <HousekeepingSettings />
      ) : activeTab === 'tuya' ? (
        <TuyaApiSettings />
      ) : activeTab === 'rate-plans' ? (
        <RatePlanSettings />
      ) : activeTab === 'early-checkin' ? (
        <div className="space-y-8">
          <EarlyCheckinSettings />
          <hr className="border-slate-200" />
          <LateCheckoutSettings />
        </div>
      ) : (
        <>
          <div className="flex flex-col sm:flex-row gap-4 mb-4">
            <button
              onClick={() => openModal()}
              className="w-full sm:w-auto bg-yellow-400 hover:bg-yellow-500 text-slate-900 font-bold py-3 px-6 rounded-xl shadow-sm transition-all active:scale-95 flex items-center justify-center gap-2"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 4v16m8-8H4"></path></svg>
          เพิ่มห้องพักใหม่ในสาขานี้
        </button>
        
        <a
          href="/settings/sorting"
          className="w-full sm:w-auto bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 font-bold py-3 px-6 rounded-xl shadow-sm transition-all active:scale-95 flex items-center justify-center gap-2"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 6h16M4 12h16M4 18h7"></path></svg>
          จัดการการจัดเรียง (Sorting)
        </a>

        <a
          href="/settings/floor-plans"
          className="w-full sm:w-auto bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 font-bold py-3 px-6 rounded-xl shadow-sm transition-all active:scale-95 flex items-center justify-center gap-2"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 20l-5.447-2.724A1 1 0 013 16.382V5.618a1 1 0 011.447-.894L9 7l6-3 5.447 2.724A1 1 0 0121 7.618v10.764a1 1 0 01-1.447.894L15 17l-6 3z"></path><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 7v13M15 4v13"></path></svg>
          จัดการแผนผัง (Floor Plans)
        </a>
      </div>

      {/* Tuya API Error Banner on Rooms Tab */}
      {tuyaSyncStatus && !tuyaSyncStatus.ok && (
        <div className="bg-rose-50 border border-rose-300 rounded-xl p-3.5 text-xs text-rose-900 flex flex-wrap items-center justify-between gap-2">
          <div>
            <strong>🚨 Tuya Cloud API ขัดข้อง</strong>
            {tuyaSyncStatus.error_code ? ` (Code ${tuyaSyncStatus.error_code}: ${tuyaSyncStatus.error_msg || ""})` : ""} — จึงแสดงสถานะ IoT เป็น &quot;API ขัดข้อง&quot; แทนการแจ้งออฟไลน์เท็จ
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('tuya')}
            className="bg-rose-600 text-white px-3 py-1.5 rounded-lg font-bold hover:bg-rose-700"
          >
            ⚙️ ไปตั้งค่าคีย์ Tuya
          </button>
        </div>
      )}

      {/* Location Filter Tabs */}
      {locations.length > 1 && (
        <div className="flex gap-2 overflow-x-auto pb-2 hide-scrollbar">
          {locations.map(loc => (
            <button
              key={loc}
              onClick={() => setActiveLocation(loc)}
              className={`px-4 py-2 rounded-xl text-sm font-semibold whitespace-nowrap transition-colors ${
                activeLocation === loc 
                  ? "bg-slate-800 text-white shadow-md" 
                  : "bg-white text-slate-600 hover:bg-slate-100 border border-slate-200"
              }`}
            >
              {loc}
            </button>
          ))}
        </div>
      )}

      {/* Room List */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
        {loading ? (
          <div className="text-center py-10 text-slate-500 col-span-full">กำลังโหลดข้อมูล...</div>
        ) : rooms.length === 0 ? (
          <div className="text-center py-10 bg-white rounded-xl shadow-sm border border-slate-100 text-slate-500 col-span-full">
            ยังไม่มีข้อมูลห้องพัก
          </div>
        ) : (
          rooms
            .filter(room => activeLocation === "ทั้งหมด" || (room.location || "ไม่มีสถานที่") === activeLocation)
            .map((room) => (
            <div key={room.id} className="bg-white p-4 rounded-xl shadow-sm border border-slate-100 flex flex-col hover:shadow-md transition-all group relative">
              <div className="flex justify-between items-start mb-4">
                <div className="bg-slate-50 text-slate-800 text-xl font-black py-1.5 px-3 rounded-lg border border-slate-200/60 flex items-center justify-center gap-1">
                  {room.room_no} 
                  {roomIconsMap[room.id] && roomIconsMap[room.id].length > 0 && (
                    <span className="flex items-center gap-1 ml-1">
                      {roomIconsMap[room.id].map(id => <span key={id} className="text-slate-700">{renderIcon(id, 'w-4 h-4')}</span>)}
                    </span>
                  )}
                </div>
                <div className="flex gap-1">
                  <button onClick={() => openModal(room)} className="p-2 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors" title="แก้ไข">✏️</button>
                  <button onClick={() => handleDelete(room.id, room.room_no)} className="p-2 text-slate-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition-colors" title="ลบ">🗑️</button>
                </div>
              </div>
              
              <div className="flex flex-col gap-2 flex-1 text-sm">
                <div className="flex justify-between items-center pb-2 border-b border-slate-50">
                  <span className="text-slate-500">ประเภทห้อง</span>
                  <div className="flex items-center gap-1.5 flex-wrap justify-end">
                    {(() => {
                      const pType = roomMainTypesMap[room.id] || inferPrimaryRoomType(room.room_type);
                      const badgeCls = pType === 'บ้าน'
                        ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                        : pType === 'เตียงคู่'
                        ? 'bg-purple-100 text-purple-800 border-purple-200'
                        : 'bg-blue-100 text-blue-800 border-blue-200';
                      return (
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${badgeCls}`}>
                          {pType}
                        </span>
                      );
                    })()}
                    <span className="font-bold text-slate-700 bg-slate-100 px-2 py-0.5 rounded-full text-[11px]">{room.room_type || "ไม่ระบุ"}</span>
                  </div>
                </div>
                <div className="flex justify-between items-center pb-2 border-b border-slate-50">
                  <span className="text-slate-500">สถานที่</span>
                  <span className="font-semibold text-slate-700">{room.location || "ไม่มีสถานที่"}</span>
                </div>
                <div className="flex justify-between items-center mt-auto pt-1">
                  <span className="text-slate-500">สถานะ IoT</span>
                  {room.tuya_device_id ? (
                    (() => {
                      if (tuyaSyncStatus && !tuyaSyncStatus.ok) {
                        return (
                          <span className="text-xs font-bold text-amber-600 flex items-center gap-1" title={`Tuya API Error: ${tuyaSyncStatus.error_code ?? ""} ${tuyaSyncStatus.error_msg ?? ""}`}>
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-500"></span>API ขัดข้อง
                          </span>
                        );
                      }
                      const mapped = tuyaDeviceOnlineMap[room.id];
                      let isOnline = false;
                      if (mapped && mapped.checked_at && Date.now() - new Date(mapped.checked_at).getTime() <= 20 * 60 * 1000) {
                        isOnline = Boolean(mapped.online);
                      } else if (room.last_active_at) {
                        const lastActive = new Date(room.last_active_at).getTime();
                        const now = new Date().getTime();
                        if (now - lastActive <= 15 * 60 * 1000) isOnline = true;
                      }
                      return isOnline ? (
                        <span className="text-xs font-bold text-emerald-600 flex items-center gap-1">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>ออนไลน์
                        </span>
                      ) : (
                        <span className="text-xs font-bold text-red-500 flex items-center gap-1">
                          <span className="w-1.5 h-1.5 rounded-full bg-red-500"></span>ออฟไลน์
                        </span>
                      );
                    })()
                  ) : (
                    <span className="text-xs text-slate-400 flex items-center gap-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-slate-300"></span>ไม่มีระบบ
                    </span>
                  )}
                </div>
                {roomOptionsMap[room.id] && (
                  <div className="mt-2 text-xs text-slate-400 bg-slate-50 p-2 rounded-lg italic">
                    ออปชัน: {roomOptionsMap[room.id]}
                  </div>
                )}
              </div>
            </div>
          ))
        )}
      </div>

      {/* Modal Overlay */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg max-h-[95vh] flex flex-col animate-in zoom-in-95 duration-200 overflow-hidden">
              <div className="p-5 border-b border-slate-100 flex justify-between items-center flex-shrink-0 bg-white z-10">
                <h2 className="text-xl font-bold text-slate-800">
                  {editingRoom ? `✏️ แก้ไขข้อมูลห้อง ${editingRoom.room_no}` : '➕ เพิ่มห้องพักใหม่'}
                </h2>
                <button type="button" onClick={closeModal} className="text-slate-400 hover:text-slate-600 text-3xl leading-none">&times;</button>
              </div>
              <form onSubmit={handleSubmit} className="flex flex-col flex-1 overflow-hidden">
                <div className="p-5 overflow-y-auto space-y-3 flex-1 custom-scrollbar">
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">เลขห้อง *</label>
                    <input type="text" required value={formData.room_no} onChange={e => setFormData({...formData, room_no: e.target.value})} className="w-full p-2 bg-slate-50 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/50" />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">ชั้น</label>
                    <input type="text" value={formData.floor} onChange={e => setFormData({...formData, floor: e.target.value})} className="w-full p-2 bg-slate-50 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/50" />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">สถานที่ *</label>
                    <input type="text" required value={formData.location} onChange={e => setFormData({...formData, location: e.target.value})} className="w-full p-2 bg-slate-50 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/50" placeholder="ซอย 1" />
                  </div>
                </div>
                
                <div className="mb-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      ประเภทหลัก (Primary Room Type) *
                    </label>
                    <select
                      required
                      value={formMainType}
                      onChange={(e) => setFormMainType(e.target.value as PrimaryRoomType)}
                      className="w-full p-2.5 bg-white border border-slate-200 rounded-lg font-bold text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/50"
                    >
                      <option value="เตียงเดี่ยว">🛏️ เตียงเดี่ยว</option>
                      <option value="เตียงคู่">👥 เตียงคู่</option>
                      <option value="บ้าน">🏡 บ้าน</option>
                    </select>
                    <p className="text-[10px] text-slate-400 mt-1">
                      ใช้จัดกลุ่มราคาและคำนวณ Early Check-in อัตโนมัติ
                    </p>
                  </div>

                  <div className="relative">
                    <label className="block text-xs font-semibold text-slate-500 mb-1">ประเภทห้อง (Room Type) *</label>
                    <div className="relative">
                      <input 
                        type="text" required
                        value={roomTypeInput} 
                        onChange={e => {
                          const val = e.target.value;
                          setRoomTypeInput(val);
                          setFormData({...formData, room_type: val});
                          setFormMainType(inferPrimaryRoomType(val));
                          setShowRoomTypeDropdown(true);
                        }}
                        onFocus={() => setShowRoomTypeDropdown(true)}
                        onBlur={() => setTimeout(() => setShowRoomTypeDropdown(false), 200)}
                        className="w-full p-2.5 bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/50"
                        placeholder="พิมพ์ประเภทห้อง หรือเลือกจากรายการ"
                      />
                      {showRoomTypeDropdown && (
                        <div className="absolute z-10 w-full mt-1 bg-white border border-slate-200 rounded-lg shadow-lg max-h-48 overflow-y-auto">
                          {savedRoomTypes.filter(rt => rt.toLowerCase().includes(roomTypeInput.toLowerCase())).map((rt, idx) => (
                            <div key={idx} className="flex justify-between items-center px-4 py-2 hover:bg-slate-50 cursor-pointer">
                              <span 
                                className="flex-1"
                                onClick={() => {
                                  setRoomTypeInput(rt);
                                  setFormData({...formData, room_type: rt});
                                  setFormMainType(inferPrimaryRoomType(rt));
                                  setShowRoomTypeDropdown(false);
                                }}
                              >
                                {rt}
                              </span>
                              <button 
                                type="button"
                                onClick={async (e) => {
                                  e.stopPropagation();
                                  const { data: usedRooms } = await supabase.from('rooms').select('id').eq('room_type', rt);
                                  if (usedRooms && usedRooms.length > 0) {
                                    if (usedRooms.length === 1) alert("ไม่สามารถลบได้! โปรดลบห้องนี้ หรือเปลี่ยนประเภทห้องก่อน");
                                    else alert("ไม่สามารถลบได้! มีการใช้ประเภทห้องนี้อยู่ โปรดลบหรือเปลี่ยนประเภทของห้องที่เกี่ยวข้องก่อน");
                                    return;
                                  }
                                  const newList = savedRoomTypes.filter(t => t !== rt);
                                  setSavedRoomTypes(newList);
                                  await supabase.from('system_settings').upsert({ key: 'room_types', value: newList });
                                }}
                                className="text-red-400 hover:text-red-600 p-1 rounded-md hover:bg-red-50"
                              >
                                🗑️
                              </button>
                            </div>
                          ))}
                          {roomTypeInput && !savedRoomTypes.includes(roomTypeInput) && (
                            <div 
                              className="px-4 py-2 text-blue-600 font-semibold hover:bg-blue-50 cursor-pointer"
                              onClick={async () => {
                                const newList = [...savedRoomTypes, roomTypeInput];
                                setSavedRoomTypes(newList);
                                await supabase.from('system_settings').upsert({ key: 'room_types', value: newList });
                                setFormData({...formData, room_type: roomTypeInput});
                                setFormMainType(inferPrimaryRoomType(roomTypeInput));
                                setShowRoomTypeDropdown(false);
                              }}
                            >
                              + เพิ่ม "{roomTypeInput}" เป็นประเภทใหม่
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                <div className="mb-3">
                  <div className="relative">
                    <label className="block text-xs font-semibold text-slate-500 mb-1">ออปชัน (Option)</label>
                    <input 
                      type="text" 
                      value={roomOptionInput} 
                      onChange={e => {
                        setRoomOptionInput(e.target.value);
                        setShowRoomOptionDropdown(true);
                      }}
                      onFocus={() => setShowRoomOptionDropdown(true)}
                      onBlur={() => setTimeout(() => setShowRoomOptionDropdown(false), 200)}
                      className="w-full p-2.5 bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/50"
                      placeholder="เตียงเสริม, วิวสวน..."
                    />
                    {showRoomOptionDropdown && (
                      <div className="absolute z-10 w-full mt-1 bg-white border border-slate-200 rounded-lg shadow-lg max-h-48 overflow-y-auto">
                        {savedRoomOptions.filter(rt => rt.toLowerCase().includes(roomOptionInput.toLowerCase())).map((rt, idx) => (
                          <div key={idx} className="flex justify-between items-center px-4 py-2 hover:bg-slate-50 cursor-pointer">
                            <span 
                              className="flex-1"
                              onClick={() => {
                                setRoomOptionInput(rt);
                                setShowRoomOptionDropdown(false);
                              }}
                            >
                              {rt}
                            </span>
                            <button 
                              type="button"
                              onClick={async (e) => {
                                e.stopPropagation();
                                const newList = savedRoomOptions.filter(t => t !== rt);
                                setSavedRoomOptions(newList);
                                await supabase.from('system_settings').upsert({ key: 'room_options', value: newList });
                              }}
                              className="text-red-400 hover:text-red-600 p-1 rounded-md hover:bg-red-50"
                            >
                              🗑️
                            </button>
                          </div>
                        ))}
                        {roomOptionInput && !savedRoomOptions.includes(roomOptionInput) && (
                          <div 
                            className="px-4 py-2 text-blue-600 font-semibold hover:bg-blue-50 cursor-pointer"
                            onClick={async () => {
                              const newList = [...savedRoomOptions, roomOptionInput];
                              setSavedRoomOptions(newList);
                              await supabase.from('system_settings').upsert({ key: 'room_options', value: newList });
                              setRoomOptionInput(roomOptionInput);
                              setShowRoomOptionDropdown(false);
                            }}
                          >
                            + เพิ่ม "{roomOptionInput}" เป็นออปชันใหม่
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {formData.room_type && (
                  <div className="mb-3 p-3 bg-slate-50 border border-slate-200 rounded-lg">
                    <label className="flex items-center gap-2 cursor-pointer mb-3">
                      <input 
                        type="checkbox" 
                        checked={formIcons.length > 0}
                        onChange={(e) => {
                           const checked = e.target.checked;
                           if (!checked) {
                               setFormIcons([]);
                             } else {
                               setFormIcons([availableIcons[0]]);
                             }
                        }}
                        className="w-4 h-4 text-blue-600 rounded border-slate-300 focus:ring-blue-500 cursor-pointer"
                      />
                      <span className="text-sm font-semibold text-slate-700 cursor-pointer">กำหนดไอคอนเฉพาะห้องนี้</span>
                    </label>
                    
                    {(formIcons.length > 0) && (
                       <div className="flex flex-wrap gap-2 mt-2">
                         {availableIcons.map((icon: string) => (
                           <button 
                             type="button" 
                             key={icon}
                             onClick={() => {
                               const current = formIcons;
                               let next = [...current];
                               if (next.includes(icon)) {
                                 next = next.filter(i => i !== icon);
                               } else {
                                 if (next.length >= 2) next.shift(); // keep max 2
                                 next.push(icon);
                               }
                               setFormIcons(next);
                             }}
                             className={`w-9 h-9 rounded-md flex items-center justify-center text-xl transition-all ${formIcons.includes(icon) ? 'bg-blue-100 border-2 border-blue-500 scale-110 shadow-sm' : 'bg-white border border-slate-200 hover:bg-slate-100'}`}
                           >
                              {renderIcon(icon, "w-5 h-5 text-slate-700")}
                            </button>
                         ))}
                       </div>
                    )}
                  </div>
                )}


                

                <details className="pt-2 mt-2 border-t border-slate-100 group">
                  <summary className="text-sm font-semibold text-slate-600 py-2 flex items-center gap-2 cursor-pointer list-none select-none hover:text-slate-800 transition-colors">
                    ⚙️ ตั้งค่าระบบ Local Tuya Automation (ไม่บังคับ)
                    <span className="ml-auto text-slate-400 group-open:rotate-180 transition-transform">▼</span>
                  </summary>
                  <div className="grid grid-cols-3 gap-3 pt-1 pb-2">
                    <div>
                      <label className="block text-[10px] sm:text-xs font-semibold text-slate-500 mb-1">Device ID</label>
                      <input type="text" value={formData.tuya_device_id} onChange={e => setFormData({...formData, tuya_device_id: e.target.value})} className="w-full p-2 bg-slate-50 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/50" placeholder="vdevo..." />
                    </div>
                    <div>
                      <label className="block text-[10px] sm:text-xs font-semibold text-slate-500 mb-1">Local Key</label>
                      <input type="text" value={formData.tuya_local_key} onChange={e => setFormData({...formData, tuya_local_key: e.target.value})} className="w-full p-2 bg-slate-50 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/50" />
                    </div>
                    <div>
                      <label className="block text-[10px] sm:text-xs font-semibold text-slate-500 mb-1">Device IP</label>
                      <input type="text" value={formData.tuya_ip} onChange={e => setFormData({...formData, tuya_ip: e.target.value})} className="w-full p-2 bg-slate-50 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/50" />
                    </div>
                  </div>
                </details>

                </div>
                <div className="p-4 border-t border-slate-100 bg-slate-50 flex gap-3 justify-end flex-shrink-0 z-10">
                  <button type="button" onClick={closeModal} className="px-5 py-2 bg-white border border-slate-300 text-slate-700 font-bold rounded-lg hover:bg-slate-50 transition-colors">
                    ยกเลิก
                  </button>
                  <button type="submit" className="px-5 py-2 bg-blue-600 text-white font-bold rounded-lg hover:bg-blue-700 transition-colors shadow-sm">
                    บันทึกข้อมูล
                  </button>
                </div>
              </form>
            </div>
        </div>
      )}
      </>
      )}
    </div>
  );
}
