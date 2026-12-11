"use client";

import React, { useState, useEffect } from 'react';
import { supabase } from '@/lib/supabase';
import {
  UserRole,
  UserPermissions,
  ROLE_LEVEL,
  ROLE_LABELS,
  PERMISSION_LABELS,
  getDefaultPermissionsForRole,
  resolveEffectivePermissions,
  canManageRole,
} from '@/lib/permissions';

interface Staff {
  id: string;
  name: string;
  pin: string;
  role: UserRole;
  is_active: boolean;
}

const ALL_ROLES_ORDERED: { value: UserRole; label: string; desc: string; badgeClass: string }[] = [
  { value: 'admin', label: 'แอดมิน / เจ้าของ (Admin)', desc: 'สิทธิ์สูงสุด จัดการได้ทุกระดับและทุกหน้า', badgeClass: 'bg-blue-100 text-blue-800 border-blue-300' },
  { value: 'manager', label: 'ผู้จัดการ (Manager)', desc: 'ดูแลงานจัดการทั้งหมด ยกเว้นระดับแอดมิน', badgeClass: 'bg-indigo-100 text-indigo-800 border-indigo-300' },
  { value: 'executive', label: '👁️ ผู้บริหาร (ดูอย่างเดียว)', desc: 'ดูได้ 3 หน้าหลัก ห้ามแก้ไขข้อมูล', badgeClass: 'bg-purple-100 text-purple-900 border-purple-300' },
  { value: 'supervisor', label: '🛡️ ผู้ดูแล / ผู้ตรวจสอบ (Supervisor)', desc: 'แก้หน้า Check-in ได้เหมือนแอดมิน, ดู Energy/Log/ตารางเช็คอิน (ซ่อน Booking และรวมเงินสด 4 สาขา), จัดการพนักงาน–แม่บ้านได้', badgeClass: 'bg-emerald-100 text-emerald-900 border-emerald-300' },
  { value: 'staff', label: 'พนักงาน (Staff)', desc: 'ใช้งานหน้าเคาน์เตอร์ Check-in ตามสาขาที่กำหนด', badgeClass: 'bg-amber-100 text-amber-800 border-amber-300' },
  { value: 'housekeeper', label: 'แม่บ้าน (Housekeeper)', desc: 'อัปเดตสถานะทำความสะอาดห้องพัก', badgeClass: 'bg-teal-100 text-teal-800 border-teal-300' },
];

export default function StaffSettings() {
  const [actorRole, setActorRole] = useState<string>('admin');
  const [actorId, setActorId] = useState<string>('');
  const [staffList, setStaffList] = useState<Staff[]>([]);
  const [staffLocations, setStaffLocations] = useState<Record<string, string[]>>({});
  const [staffPrimaryLocations, setStaffPrimaryLocations] = useState<Record<string, string>>({});
  const [cleanFlags, setCleanFlags] = useState<Record<string, boolean>>({});
  const [readOnlyFlags, setReadOnlyFlags] = useState<Record<string, boolean>>({});
  const [customRolesMap, setCustomRolesMap] = useState<Record<string, UserRole>>({});
  const [permissionsMap, setPermissionsMap] = useState<Record<string, Partial<UserPermissions>>>({});
  const [canClean, setCanClean] = useState(false);
  const [locations, setLocations] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  // Form State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingStaff, setEditingStaff] = useState<Staff | null>(null);
  const [formData, setFormData] = useState<{ name: string; pin: string; role: UserRole }>({
    name: '', pin: '', role: 'staff'
  });
  const [formPerms, setFormPerms] = useState<UserPermissions>(getDefaultPermissionsForRole('staff'));
  const [primaryLocation, setPrimaryLocation] = useState<string>('');
  const [selectedLocations, setSelectedLocations] = useState<string[]>([]);
  const [formError, setFormError] = useState('');

  useEffect(() => {
    try {
      const saved = localStorage.getItem('auth_user');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed?.role) setActorRole(String(parsed.role).toLowerCase());
        if (parsed?.id) setActorId(String(parsed.id));
      }
    } catch {}
    fetchData();
  }, []);

  const fetchData = async () => {
    setLoading(true);
    const { data: staffData } = await supabase.from('staff').select('*').order('created_at', { ascending: true });

    const { data: roomsData } = await supabase.from('rooms').select('location');
    if (roomsData) {
      const locs = Array.from(new Set(roomsData.map(r => r.location).filter(Boolean))) as string[];
      setLocations(locs.sort());
    }

    const [
      { data: settingsData },
      { data: primaryData },
      { data: hkData },
      { data: roData },
      { data: customRoleRes },
      { data: permsRes },
    ] = await Promise.all([
      supabase.from('system_settings').select('value').eq('key', 'staff_locations').maybeSingle(),
      supabase.from('system_settings').select('value').eq('key', 'staff_primary_locations').maybeSingle(),
      supabase.from('system_settings').select('value').eq('key', 'staff_housekeeping').maybeSingle(),
      supabase.from('system_settings').select('value').eq('key', 'staff_read_only').maybeSingle(),
      supabase.from('system_settings').select('value').eq('key', 'staff_custom_roles').maybeSingle(),
      supabase.from('system_settings').select('value').eq('key', 'staff_permissions').maybeSingle(),
    ]);

    const locMap = (settingsData?.value as Record<string, string[]>) || {};
    const primMap = (primaryData?.value as Record<string, string>) || {};
    const roMap = (roData?.value as Record<string, boolean>) || {};
    const cRoles = (customRoleRes?.value as Record<string, UserRole>) || {};
    const pMap = (permsRes?.value as Record<string, Partial<UserPermissions>>) || {};

    setStaffLocations(locMap);
    setStaffPrimaryLocations(primMap);
    setReadOnlyFlags(roMap);
    setCustomRolesMap(cRoles);
    setPermissionsMap(pMap);
    if (hkData && hkData.value) setCleanFlags(hkData.value);

    if (staffData) {
      setStaffList(
        staffData.map((s: any) => {
          const effRole: UserRole = (roMap[s.id] || s.role === 'executive')
            ? 'executive'
            : (cRoles[s.id] || s.role || 'staff');
          return {
            ...s,
            role: effRole,
          };
        })
      );
    }

    setLoading(false);
  };

  const getEffectivePrimary = (staffId: string) => {
    const locs = staffLocations[staffId] || [];
    const savedPrim = staffPrimaryLocations[staffId];
    if (savedPrim && locs.includes(savedPrim)) return savedPrim;
    return locs[0] || '';
  };

  // รายชื่อผู้ใช้งานที่มองเห็นได้ตามลำดับชั้น (หากไม่ใช่แอดมิน จะเห็นเฉพาะระดับที่ต่ำกว่าตนเองเท่านั้น)
  const visibleStaffList = staffList.filter((s) => {
    if (actorRole === 'admin') return true;
    return canManageRole(actorRole, s.role);
  });

  // ตัวเลือก Role ที่อนุญาตให้เลือกสร้าง/แก้ไขได้ตามลำดับชั้น
  const assignableRoles = ALL_ROLES_ORDERED.filter((r) => canManageRole(actorRole, r.value));

  const handleOpenModal = (staff: Staff | null = null) => {
    setFormError('');
    if (staff) {
      if (!canManageRole(actorRole, staff.role)) {
        return;
      }
      setEditingStaff(staff);
      setFormData({ name: staff.name, pin: staff.pin, role: staff.role });
      setFormPerms(resolveEffectivePermissions(staff.role, permissionsMap[staff.id]));
      const locs = staffLocations[staff.id] || [];
      const prim = getEffectivePrimary(staff.id);
      setPrimaryLocation(prim);
      setSelectedLocations(locs);
      setCanClean(!!cleanFlags[staff.id]);
    } else {
      const defaultNewRole: UserRole = assignableRoles.some((r) => r.value === 'staff')
        ? 'staff'
        : (assignableRoles[0]?.value || 'housekeeper');
      setEditingStaff(null);
      setFormData({ name: '', pin: '', role: defaultNewRole });
      setFormPerms(getDefaultPermissionsForRole(defaultNewRole));
      setPrimaryLocation('');
      setSelectedLocations([]);
      setCanClean(false);
    }
    setIsModalOpen(true);
  };

  const handleRoleChange = (newRole: UserRole) => {
    setFormData((prev) => ({ ...prev, role: newRole }));
    setFormPerms(getDefaultPermissionsForRole(newRole));
  };

  const handleSelectPrimaryLocation = (loc: string) => {
    setPrimaryLocation(loc);
    setSelectedLocations(prev => {
      const others = prev.filter(l => l !== loc);
      return [loc, ...others];
    });
  };

  const handleToggleSecondaryLocation = (loc: string) => {
    if (loc === primaryLocation) return;
    if (selectedLocations.includes(loc)) {
      setSelectedLocations(prev => prev.filter(l => l !== loc));
    } else {
      setSelectedLocations(prev => [...prev, loc]);
    }
  };

  const handleToggleHousekeeperLocation = (loc: string) => {
    if (selectedLocations.includes(loc)) {
      setSelectedLocations(prev => prev.filter(l => l !== loc));
    } else {
      setSelectedLocations(prev => [...prev, loc]);
    }
  };

  const handleSave = async () => {
    if (!canManageRole(actorRole, formData.role)) {
      setFormError('คุณไม่มีสิทธิ์กำหนดบทบาทในระดับเท่ากับหรือสูงกว่าตนเอง');
      return;
    }
    if (!formData.name || !formData.pin || formData.pin.length !== 4) {
      setFormError('กรุณากรอกชื่อ และ รหัส PIN 4 หลัก');
      return;
    }
    const duplicateStaff = staffList.find(
      (s) => s.pin === formData.pin && s.id !== editingStaff?.id
    );
    if (duplicateStaff) {
      setFormError(`รหัส PIN "${formData.pin}" ถูกใช้งานโดย "${duplicateStaff.name}" แล้ว กรุณาตั้งรหัส PIN อื่นไม่ให้ซ้ำกัน`);
      return;
    }
    if (formData.role === 'staff' && !primaryLocation) {
      setFormError('กรุณาเลือก "⭐ สถานที่หลักประจำตัว" อย่างน้อย 1 แห่งสำหรับพนักงาน');
      return;
    }

    let savedStaffId = '';
    const isExecRole = formData.role === 'executive';
    const isCustomFallbackRole = formData.role === 'supervisor' || isExecRole;
    const dbRoleToTry = formData.role;

    if (editingStaff) {
      let { error } = await supabase.from('staff').update({
        name: formData.name,
        pin: formData.pin,
        role: dbRoleToTry
      }).eq('id', editingStaff.id);
      if (error && isCustomFallbackRole) {
        const fallbackDbRole = isExecRole ? 'admin' : 'staff';
        const retry = await supabase.from('staff').update({
          name: formData.name,
          pin: formData.pin,
          role: fallbackDbRole
        }).eq('id', editingStaff.id);
        error = retry.error;
      }
      if (error) { setFormError(error.message); return; }
      savedStaffId = editingStaff.id;
    } else {
      let { data, error } = await supabase.from('staff').insert({
        name: formData.name,
        pin: formData.pin,
        role: dbRoleToTry
      }).select().single();
      if (error && isCustomFallbackRole) {
        const fallbackDbRole = isExecRole ? 'admin' : 'staff';
        const retry = await supabase.from('staff').insert({
          name: formData.name,
          pin: formData.pin,
          role: fallbackDbRole
        }).select().single();
        data = retry.data;
        error = retry.error;
      }
      if (error) { setFormError(error.message); return; }
      savedStaffId = data.id;
    }

    // Save Read-Only Executive flag & Custom Role mapping
    {
      const [{ data: curRo }, { data: curCustom }, { data: curPerms }] = await Promise.all([
        supabase.from('system_settings').select('value').eq('key', 'staff_read_only').maybeSingle(),
        supabase.from('system_settings').select('value').eq('key', 'staff_custom_roles').maybeSingle(),
        supabase.from('system_settings').select('value').eq('key', 'staff_permissions').maybeSingle(),
      ]);
      const roNew = { ...((curRo?.value as Record<string, boolean>) || {}) };
      if (isExecRole) roNew[savedStaffId] = true;
      else delete roNew[savedStaffId];

      const customNew = { ...((curCustom?.value as Record<string, UserRole>) || {}) };
      if (formData.role === 'supervisor') customNew[savedStaffId] = 'supervisor';
      else delete customNew[savedStaffId];

      const permsNew = { ...((curPerms?.value as Record<string, UserPermissions>) || {}) };
      permsNew[savedStaffId] = formPerms;

      await Promise.all([
        supabase.from('system_settings').upsert({ key: 'staff_read_only', value: roNew }, { onConflict: 'key' }),
        supabase.from('system_settings').upsert({ key: 'staff_custom_roles', value: customNew }, { onConflict: 'key' }),
        supabase.from('system_settings').upsert({ key: 'staff_permissions', value: permsNew }, { onConflict: 'key' }),
      ]);
      setReadOnlyFlags(roNew);
      setCustomRolesMap(customNew);
      setPermissionsMap(permsNew);

      // ถ้ากำลังแก้ไขบัญชีที่ล็อกอินอยู่ (หรือบัญชีของตัวเอง) ให้อัปเดต localStorage ด้วย
      if (savedStaffId === actorId) {
        try {
          const saved = JSON.parse(localStorage.getItem('auth_user') || '{}');
          localStorage.setItem('auth_user', JSON.stringify({ ...saved, role: formData.role, permissions: formPerms }));
        } catch {}
      }
    }

    // Save Locations for staff / housekeeper
    if (formData.role === 'staff' || formData.role === 'housekeeper') {
      const orderedLocations =
        formData.role === 'staff' && primaryLocation
          ? [primaryLocation, ...selectedLocations.filter(l => l !== primaryLocation)]
          : selectedLocations;

      const [{ data: current }, { data: currentPrim }] = await Promise.all([
        supabase.from('system_settings').select('value').eq('key', 'staff_locations').maybeSingle(),
        supabase.from('system_settings').select('value').eq('key', 'staff_primary_locations').maybeSingle(),
      ]);

      const base = (current?.value as Record<string, string[]>) || {};
      const newStaffLocations = { ...base, [savedStaffId]: orderedLocations };

      const primBase = (currentPrim?.value as Record<string, string>) || {};
      const newPrimaryLocations = {
        ...primBase,
        [savedStaffId]: formData.role === 'staff' ? primaryLocation : (orderedLocations[0] || ''),
      };

      const [{ error: locErr }, { error: primErr }] = await Promise.all([
        supabase.from('system_settings').upsert({ key: 'staff_locations', value: newStaffLocations }, { onConflict: 'key' }),
        supabase.from('system_settings').upsert({ key: 'staff_primary_locations', value: newPrimaryLocations }, { onConflict: 'key' }),
      ]);

      if (locErr || primErr) {
        setFormError('บันทึกสถานที่ไม่สำเร็จ: ' + (locErr?.message || primErr?.message));
        return;
      }
      setStaffLocations(newStaffLocations);
      setStaffPrimaryLocations(newPrimaryLocations);
    }

    {
      const { data: curHk } = await supabase.from('system_settings').select('value').eq('key', 'staff_housekeeping').maybeSingle();
      const hkBase = (curHk?.value as Record<string, boolean>) || {};
      const hkNew = { ...hkBase, [savedStaffId]: formData.role === 'staff' && canClean };
      const { error: hkErr } = await supabase.from('system_settings').upsert({ key: 'staff_housekeeping', value: hkNew }, { onConflict: 'key' });
      if (hkErr) { setFormError('บันทึกสิทธิ์แม่บ้านไม่สำเร็จ: ' + hkErr.message); return; }
      setCleanFlags(hkNew);
    }

    setIsModalOpen(false);
    fetchData();
  };

  const handleDelete = async (staff: Staff) => {
    if (!canManageRole(actorRole, staff.role)) return;
    if (!window.confirm(`คุณต้องการลบผู้ใช้งาน "${staff.name}" ใช่หรือไม่?`)) return;
    await supabase.from('staff').delete().eq('id', staff.id);
    fetchData();
  };

  if (loading) return <div className="py-8 text-center text-slate-500">กำลังโหลดข้อมูล...</div>;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-800">จัดการผู้ใช้งาน &amp; สิทธิ์การเข้าถึง</h2>
          {actorRole !== 'admin' && (
            <p className="text-xs text-amber-700 font-semibold mt-0.5">
              🛡️ สิทธิ์ของคุณ ({ROLE_LABELS[actorRole] || actorRole}):{' '}
              {actorRole === 'supervisor'
                ? 'แสดงและจัดการเพิ่ม/แก้ไข/ลบ/ปรับสิทธิ์ได้เฉพาะระดับ พนักงาน (Staff) จนถึง แม่บ้าน (Housekeeper) เท่านั้น (ไม่สามารถเห็นหรือกำหนดสิทธิ์ระดับผู้ตรวจสอบ/ผู้บริหารขึ้นไปได้)'
                : 'แสดงและจัดการได้เฉพาะผู้ใช้งานระดับที่ต่ำกว่าตนเองเท่านั้น (ระดับเดียวกันและระดับสูงกว่าจะถูกซ่อน)'}
            </p>
          )}
        </div>
        {assignableRoles.length > 0 && (
          <button
            onClick={() => handleOpenModal()}
            className="bg-emerald-600 text-white px-4 py-2 rounded-xl font-bold hover:bg-emerald-700 transition-colors cursor-pointer"
          >
            + เพิ่มผู้ใช้งาน
          </button>
        )}
      </div>

      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 text-xs sm:text-sm">
                <th className="p-4 font-bold">ชื่อผู้ใช้งาน</th>
                <th className="p-4 font-bold">รหัส PIN</th>
                <th className="p-4 font-bold">ระดับสิทธิ์</th>
                <th className="p-4 font-bold">ขอบเขตการใช้งาน / สถานที่</th>
                <th className="p-4 font-bold text-right">จัดการ</th>
              </tr>
            </thead>
            <tbody className="text-sm">
              {visibleStaffList.map(staff => {
                const allLocs = staffLocations[staff.id] || [];
                const primLoc = getEffectivePrimary(staff.id);
                const secLocs = allLocs.filter(l => l !== primLoc);
                const roleMeta = ALL_ROLES_ORDERED.find((r) => r.value === staff.role);
                const effPerms = resolveEffectivePermissions(staff.role, permissionsMap[staff.id]);

                return (
                  <tr key={staff.id} className="border-b border-slate-100 hover:bg-slate-50">
                    <td className="p-4 font-bold text-slate-800">{staff.name}</td>
                    <td className="p-4 text-slate-600 font-mono tracking-widest">{staff.pin}</td>
                    <td className="p-4">
                      <span className={`px-2.5 py-1 rounded-md text-xs font-bold border ${roleMeta?.badgeClass || 'bg-slate-100 text-slate-700 border-slate-200'}`}>
                        {roleMeta?.label || staff.role}
                      </span>
                    </td>
                    <td className="p-4 text-slate-600 text-xs">
                      {staff.role === 'executive' || readOnlyFlags[staff.id] ? (
                        <span className="text-purple-700 font-bold">
                          👁️ ดูได้ 3 หน้าหลัก (ล็อกห้ามแก้ไขข้อมูล)
                        </span>
                      ) : staff.role === 'supervisor' ? (
                        <div className="flex flex-wrap gap-1">
                          {effPerms.auditOtherReports && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold">ออดิทตรวจสอบ</span>
                          )}
                          <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 font-semibold">
                            📋 รายงานการเงิน (เฉพาะตารางเช็คอิน)
                          </span>
                          {!effPerms.auditConsolidation && (
                            <span className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 font-semibold">ซ่อนสรุป/ส่งเงินสด</span>
                          )}
                          {effPerms.auditConsolidation && (
                            <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 font-semibold">ดูรวม 4 สาขา</span>
                          )}
                          {effPerms.pageSettingsUsers && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 font-semibold">จัดการพนักงานระดับล่าง</span>
                          )}
                        </div>
                      ) : staff.role === 'staff' ? (
                        allLocs.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {primLoc && (
                              <span className="inline-flex items-center gap-1 bg-indigo-600 text-white px-2.5 py-0.5 rounded-lg text-xs font-black shadow-xs">
                                ⭐ หลัก: {primLoc}
                              </span>
                            )}
                            {secLocs.map(sec => (
                              <span key={sec} className="inline-flex items-center gap-1 bg-slate-100 text-slate-700 border border-slate-200 px-2 py-0.5 rounded-lg text-xs font-bold">
                                รอง: {sec}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="text-red-400 font-bold">ยังไม่กำหนด (มองไม่เห็นห้อง)</span>
                        )
                      ) : staff.role === 'housekeeper' ? (
                        allLocs.length > 0 ? (
                          <span className="font-bold text-teal-700">{allLocs.join(', ')}</span>
                        ) : (
                          <span className="text-red-400">ยังไม่กำหนด (มองไม่เห็นห้อง)</span>
                        )
                      ) : (
                        <span className="text-slate-500 font-semibold">เห็นทุกสถานที่และทุกระบบ</span>
                      )}
                    </td>
                    <td className="p-4 text-right space-x-2 whitespace-nowrap">
                      <button onClick={() => handleOpenModal(staff)} className="text-blue-600 hover:text-blue-800 font-bold text-sm cursor-pointer">แก้ไข</button>
                      <button onClick={() => handleDelete(staff)} className="text-red-600 hover:text-red-800 font-bold text-sm cursor-pointer">ลบ</button>
                    </td>
                  </tr>
                );
              })}
              {visibleStaffList.length === 0 && (
                <tr>
                  <td colSpan={5} className="p-8 text-center text-slate-500">ไม่พบผู้ใช้งานในระดับที่สามารถจัดการได้</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-2xl w-full max-w-lg max-h-[92vh] overflow-y-auto">
            <div className="p-6 border-b border-slate-100 bg-slate-50">
              <h3 className="text-xl font-bold text-slate-800">{editingStaff ? 'แก้ไขผู้ใช้งาน & สิทธิ์' : 'เพิ่มผู้ใช้งานใหม่'}</h3>
            </div>

            <div className="p-6 space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-bold text-slate-700 mb-1">ชื่อผู้ใช้งาน</label>
                  <input
                    type="text"
                    value={formData.name}
                    onChange={e => setFormData({ ...formData, name: e.target.value })}
                    className="w-full p-2.5 rounded-xl border border-slate-200 focus:border-blue-500 outline-none text-sm font-bold"
                    placeholder="เช่น มกรธวัช หรือ ซอย2"
                  />
                </div>
                <div>
                  <label className="block text-sm font-bold text-slate-700 mb-1">รหัส PIN (4 หลัก)</label>
                  <input
                    type="text"
                    maxLength={4}
                    value={formData.pin}
                    onChange={e => setFormData({ ...formData, pin: e.target.value.replace(/\D/g, '') })}
                    className="w-full p-2.5 rounded-xl border border-slate-200 focus:border-blue-500 outline-none tracking-widest font-mono text-base font-bold"
                    placeholder="1234"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-bold text-slate-700 mb-2">
                  ระดับสิทธิ์ (ลำดับชั้น: สูง → ต่ำ)
                </label>
                <div className="grid grid-cols-1 gap-2">
                  {assignableRoles.map((r) => (
                    <label
                      key={r.value}
                      className={`flex items-start gap-2.5 cursor-pointer p-2.5 rounded-xl border transition-all ${
                        formData.role === r.value
                          ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                          : 'bg-white border-slate-200 hover:bg-slate-50 text-slate-800'
                      }`}
                    >
                      <input
                        type="radio"
                        name="role"
                        value={r.value}
                        checked={formData.role === r.value}
                        onChange={() => handleRoleChange(r.value)}
                        className="mt-1 w-4 h-4"
                      />
                      <div>
                        <div className="text-xs sm:text-sm font-black">
                          {r.label} <span className="opacity-60 text-[10px]">(Lv.{ROLE_LEVEL[r.value]})</span>
                        </div>
                        <div className={`text-[11px] ${formData.role === r.value ? 'text-slate-300' : 'text-slate-500'}`}>
                          {r.desc}
                        </div>
                      </div>
                    </label>
                  ))}
                </div>
              </div>

              {/* ส่วนปรับแต่งสิทธิ์เฉพาะบุคคล (แสดงสำหรับ Admin / Manager / Supervisor) */}
              {(actorRole === 'admin' || actorRole === 'manager') && (formData.role === 'supervisor' || formData.role === 'manager' || formData.role === 'executive') && (
                <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs sm:text-sm font-black text-slate-800">
                      🎛️ กำหนดสิทธิ์การเข้าถึงหน้าและรายงาน (ปรับแต่งเองได้)
                    </span>
                    <button
                      type="button"
                      onClick={() => setFormPerms(getDefaultPermissionsForRole(formData.role))}
                      className="text-[10px] px-2 py-0.5 rounded bg-white border border-slate-300 font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                    >
                      คืนค่าเริ่มต้นระดับนี้
                    </button>
                  </div>

                  {/* กลุ่ม Audit */}
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-black text-indigo-800">📊 แท็บในหน้า Audit &amp; รายงาน</div>
                    <div className="grid grid-cols-1 gap-1.5">
                      {PERMISSION_LABELS.filter((p) => p.group === 'audit').map((p) => {
                        const lockedForSup = formData.role === 'supervisor' && (p.key === 'auditConsolidation' || p.key === 'auditDaily');
                        const checkedVal = formData.role === 'supervisor' && p.key === 'auditConsolidation'
                          ? false
                          : formData.role === 'supervisor' && p.key === 'auditDaily'
                          ? true
                          : Boolean(formPerms[p.key]);
                        return (
                          <label key={p.key} className={`flex items-center gap-2 bg-white px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs ${lockedForSup ? 'opacity-65 cursor-not-allowed' : 'cursor-pointer'}`}>
                            <input
                              type="checkbox"
                              disabled={lockedForSup}
                              checked={checkedVal}
                              onChange={(e) => setFormPerms((prev) => ({ ...prev, [p.key]: e.target.checked }))}
                              className="w-4 h-4 accent-indigo-600"
                            />
                            <span className={`font-bold ${checkedVal ? 'text-slate-900' : 'text-slate-400 line-through'}`}>
                              {p.label}
                              {formData.role === 'supervisor' && p.key === 'auditDaily' && ' (เฉพาะตารางเช็คอิน)'}
                              {formData.role === 'supervisor' && p.key === 'auditConsolidation' && ' (ปิดตามนโยบาย)'}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  {/* กลุ่มหน้าอื่นๆ และจัดการผู้ใช้ */}
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-black text-emerald-800">🖥️ หน้าการทำงานและการจัดการผู้ใช้งาน</div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      {PERMISSION_LABELS.filter((p) => p.group !== 'audit').map((p) => {
                        const lockedOffForSup =
                          formData.role === 'supervisor' &&
                          (p.key === 'pageBookings' || p.key === 'pageSmartPricing' || p.key === 'pageSettingsSystem');
                        const lockedOnForSup =
                          formData.role === 'supervisor' &&
                          (p.key === 'pageCheckin' || p.key === 'pageEnergy' || p.key === 'pageActivityLog' || p.key === 'pageSettingsUsers');
                        const locked = lockedOffForSup || lockedOnForSup;
                        const checkedVal = lockedOffForSup ? false : lockedOnForSup ? true : Boolean(formPerms[p.key]);
                        return (
                          <label key={p.key} className={`flex items-center gap-2 bg-white px-2.5 py-1.5 rounded-lg border border-slate-200 text-[11px] ${locked ? 'opacity-65 cursor-not-allowed' : 'cursor-pointer'}`}>
                            <input
                              type="checkbox"
                              disabled={locked}
                              checked={checkedVal}
                              onChange={(e) => setFormPerms((prev) => ({ ...prev, [p.key]: e.target.checked }))}
                              className="w-3.5 h-3.5 accent-emerald-600"
                            />
                            <span className={`font-bold ${checkedVal ? 'text-slate-900' : 'text-slate-400 line-through'}`}>
                              {p.label}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {formData.role === 'executive' && (
                <div className="bg-purple-50 p-4 rounded-2xl border border-purple-200 text-xs text-purple-900 space-y-1">
                  <div className="font-black text-sm">👁️ สิทธิ์สำหรับผู้บริหาร (Read-Only 100%)</div>
                  <p>• เข้าเปิดดูข้อมูลได้ตามสิทธิ์ที่กำหนด และระบบจะล็อกไม่ให้แก้ไข เช็คอิน/เอาท์ หรือปรับเปลี่ยนข้อมูลการเงิน</p>
                </div>
              )}

              {formData.role === 'staff' && (
                <div className="space-y-4">
                  <div className="bg-indigo-50 p-4 rounded-2xl border border-indigo-200">
                    <label className="block text-sm font-black text-indigo-900 mb-1">
                      ⭐ 1. สถานที่หลักประจำตัวของพนักงาน (เลือกได้ 1 แห่งเท่านั้น)
                    </label>
                    <p className="text-xs text-indigo-700 mb-2.5">
                      เมื่อล็อกอิน ระบบจะล็อกให้เปิดกะที่สถานที่หลักนี้ และเปิดหน้ากระดานสถานที่หลักขึ้นมาให้อัตโนมัติ
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {locations.map(loc => {
                        const isPrimary = primaryLocation === loc;
                        return (
                          <button
                            type="button"
                            key={loc}
                            onClick={() => handleSelectPrimaryLocation(loc)}
                            className={`px-3.5 py-2 rounded-xl text-sm font-black border-2 transition-all flex items-center gap-1.5 ${
                              isPrimary
                                ? 'bg-indigo-600 text-white border-indigo-700 shadow-md scale-[1.03]'
                                : 'bg-white text-indigo-800 border-indigo-200 hover:bg-indigo-100'
                            }`}
                          >
                            <span>{isPrimary ? '⭐' : '📍'}</span>
                            <span>{loc}</span>
                            {isPrimary && <span className="text-[10px] bg-amber-300 text-slate-900 px-1.5 py-0.5 rounded-full font-black">หลัก</span>}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="bg-amber-50 p-4 rounded-2xl border border-amber-200">
                    <label className="block text-sm font-bold text-amber-900 mb-1">
                      📍 2. สถานที่รองที่อนุญาตให้ดูสถานะห้อง / จองข้ามสถานที่ได้ (ถ้ามี)
                    </label>
                    <div className="flex flex-wrap gap-2">
                      {locations.map(loc => {
                        const isPrimary = primaryLocation === loc;
                        const isSecondary = !isPrimary && selectedLocations.includes(loc);
                        return (
                          <button
                            type="button"
                            key={loc}
                            disabled={isPrimary}
                            onClick={() => handleToggleSecondaryLocation(loc)}
                            className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors ${
                              isPrimary
                                ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
                                : isSecondary
                                ? 'bg-amber-500 text-white border-amber-600 shadow-xs'
                                : 'bg-white text-amber-800 border-amber-200 hover:bg-amber-100'
                            }`}
                          >
                            {isPrimary ? `⭐ ${loc} (เป็นสถานที่หลักแล้ว)` : isSecondary ? `✓ สถานที่รอง: ${loc}` : `+ ${loc}`}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {formData.role === 'housekeeper' && (
                <div className="bg-teal-50 p-4 rounded-xl border border-teal-100">
                  <label className="block text-sm font-bold text-teal-800 mb-2">📍 เลือกสถานที่ที่อนุญาตให้แม่บ้านมองเห็น</label>
                  <div className="flex flex-wrap gap-2">
                    {locations.map(loc => (
                      <button type="button" key={loc} onClick={() => handleToggleHousekeeperLocation(loc)}
                        className={`px-3 py-1.5 rounded-lg text-sm font-bold border transition-colors ${
                          selectedLocations.includes(loc)
                            ? 'bg-teal-600 text-white border-teal-700'
                            : 'bg-white text-teal-700 border-teal-200 hover:bg-teal-100'
                        }`}
                      >
                        {loc}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {formData.role === 'staff' && (
                <label className="flex items-center gap-2 cursor-pointer bg-teal-50 p-3 rounded-xl border border-teal-100">
                  <input type="checkbox" checked={canClean} onChange={e => setCanClean(e.target.checked)} className="w-4 h-4" />
                  <span className="text-sm font-bold text-teal-800">🧹 อนุญาตให้ใช้งานส่วนแม่บ้านได้ (กดห้องรอทำ/กำลังทำความสะอาด)</span>
                </label>
              )}

              {formError && <p className="text-red-500 text-sm font-bold">{formError}</p>}
            </div>

            <div className="p-4 border-t border-slate-100 bg-slate-50 flex justify-end gap-3">
              <button type="button" onClick={() => setIsModalOpen(false)}
                className="px-5 py-2.5 rounded-xl font-bold text-slate-600 hover:bg-slate-200 transition-colors cursor-pointer"
              >
                ยกเลิก
              </button>
              <button
                onClick={handleSave}
                className="px-5 py-2.5 rounded-xl font-bold bg-blue-600 text-white hover:bg-blue-700 transition-colors shadow-sm cursor-pointer"
              >
                บันทึกข้อมูล
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
