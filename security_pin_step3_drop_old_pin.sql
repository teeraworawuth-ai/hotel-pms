-- ============================================================================
-- Hotel PMS — PIN Security Upgrade: STEP 3 (Final Cleanup — Drop Plaintext PIN)
-- ============================================================================
-- สำคัญ: รันไฟล์นี้เมื่อใช้งานจริงผ่าน RPC นิ่งแล้ว และพนักงานส่วนใหญ่เปลี่ยน PIN ใหม่เรียบร้อย (แนะนำหลัง 3–7 วัน)
-- ผลลัพธ์: ลบ trigger ชั่วคราวและลบคอลัมน์ pin (plaintext) ออกจาก public.staff ถาวร
-- ============================================================================

-- 1) ยืนยันก่อนว่าไม่มีบัญชีที่ยังขาด pin_hash (หากมีจะยกเลิกอัตโนมัติไม่ลบคอลัมน์)
do $$
declare
  v_missing integer;
begin
  select count(*) into v_missing
  from public.staff
  where pin_hash is null;

  if v_missing > 0 then
    raise exception 'ยกเลิกการลบคอลัมน์ pin เนื่องจากยังมี % บัญชีที่ยังไม่มี pin_hash', v_missing;
  end if;
end $$;

-- 2) ลบ trigger ชั่วคราวจาก Step 1
drop trigger if exists trg_sync_staff_pin_hash on public.staff;
drop function if exists public._trg_sync_staff_pin_hash();

-- 3) ลบคอลัมน์ pin (plaintext) ถาวร
alter table public.staff drop column if exists pin;

-- 4) (ทางเลือก) หากมั่นใจแล้วว่าไม่ต้องใช้ตารางสำรอง ให้เอาเครื่องหมาย -- ด้านหน้าบรรทัดล่างออกแล้วรันซ้ำ
-- drop table if exists public.staff_backup_2026;

select column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and table_name = 'staff'
order by ordinal_position;
