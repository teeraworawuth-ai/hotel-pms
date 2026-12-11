-- ============================================================================
-- Hotel PMS — PIN Security Upgrade: STEP 2 (Lock public.staff Table)
-- ============================================================================
-- สำคัญ: รันไฟล์นี้ "หลังจาก" Deploy หน้าเว็บเวอร์ชันใหม่ขึ้น Vercel และทดสอบล็อกอินผ่านแล้วเท่านั้น!
-- ผลลัพธ์:
--   - คนภายนอก (anon / authenticated) จะไม่สามารถยิง GET /rest/v1/staff อ่าน PIN ได้อีกต่อไป (401/403)
--   - ตารางสำรอง (staff_backup_2026) และ pin_rate_limits ถูกล็อกซ้ำเพื่อความมั่นใจ
--   - หน้าเว็บจะยังใช้งานได้ปกติ 100% ผ่าน RPC ที่สร้างในขั้นที่ 1
--   - คอลัมน์ pin เดิมยังเก็บไว้ชั่วคราว (เผื่อฉุกเฉิน) จนกว่าจะรันขั้นที่ 3
-- ============================================================================

-- 1) ลบ policy เก่าทั้งหมดบน public.staff ที่อาจเปิดสิทธิ์ให้ anon/authenticated
do $$
declare
  pol record;
begin
  for pol in
    select policyname
    from pg_policies
    where schemaname = 'public'
      and tablename = 'staff'
  loop
    execute format('drop policy if exists %I on public.staff', pol.policyname);
  end loop;
end $$;

-- 2) เปิด RLS และยกเลิกสิทธิ์เข้าถึงตารางโดยตรงทั้งหมด
alter table public.staff enable row level security;
revoke all on table public.staff from public, anon, authenticated;

-- 3) ยืนยันล็อกตารางสำรองและตาราง rate limit ซ้ำ
alter table if exists public.staff_backup_2026 enable row level security;
revoke all on table public.staff_backup_2026 from public, anon, authenticated;

alter table if exists public.pin_rate_limits enable row level security;
revoke all on table public.pin_rate_limits from public, anon, authenticated;

-- 3.5) อัปเดตลำดับชั้นสิทธิ์บนเซิร์ฟเวอร์ให้ตรงกับหน้าเว็บ (executive = 70 อยู่เหนือ supervisor = 60 เพื่อกันไม่ให้ผู้ตรวจสอบแก้บัญชีผู้บริหาร)
create or replace function public._staff_role_level(p_role text)
returns integer
language sql
immutable
as $$
  select case lower(coalesce(p_role, 'staff'))
    when 'admin' then 100
    when 'manager' then 80
    when 'executive' then 70
    when 'supervisor' then 60
    when 'staff' then 20
    when 'housekeeper' then 10
    else 20
  end;
$$;
revoke all on function public._staff_role_level(text) from public, anon, authenticated;

-- 4) ตรวจยืนยันว่าไม่มี policy เปิดค้างไว้บน public.staff (ควรคืนค่า 0 แถว)
select schemaname, tablename, policyname, roles, cmd
from pg_policies
where schemaname = 'public'
  and tablename in ('staff', 'staff_backup_2026', 'pin_rate_limits');
