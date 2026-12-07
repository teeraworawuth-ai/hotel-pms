-- ============================================================================
-- อัปเกรดระบบแม่บ้าน v2: รายงาน 3 เดือน + ด่านตรวจห้องก่อนเช็คเอาท์ + แยกคนตรวจ/คนทำ
-- วิธีใช้: เปิด Supabase > SQL Editor > วางทั้งไฟล์นี้ > กด Run (รันซ้ำได้ปลอดภัย 100%)
-- ============================================================================

-- 1) ตรวจสอบให้มีตาราง housekeeping_logs พื้นฐานก่อน
create table if not exists public.housekeeping_logs (
  id          uuid primary key default gen_random_uuid(),
  room_id     uuid not null,
  room_no     text,
  location    text,
  staff_name  text,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  status      text not null default 'cleaning', -- cleaning | done | cancelled
  note        text,
  photo_urls  text[] not null default '{}',
  created_at  timestamptz not null default now()
);

-- 2) เพิ่มคอลัมน์ใหม่ใน housekeeping_logs
alter table public.housekeeping_logs
  add column if not exists clean_type        text not null default 'checkout', -- checkout | stayover | reclean
  add column if not exists booking_id        uuid,
  add column if not exists dirty_at          timestamptz,
  add column if not exists room_primary_type text,                             -- single | double | house
  add column if not exists limit_mins        int not null default 15,
  add column if not exists overtime_reason   text,
  add column if not exists finished_by       text,
  add column if not exists inspection_id     uuid,
  add column if not exists lost_found_note   text;

create index if not exists housekeeping_logs_room_idx    on public.housekeeping_logs (room_id, started_at desc);
create index if not exists housekeeping_logs_started_idx on public.housekeeping_logs (started_at desc);
create index if not exists housekeeping_logs_booking_idx on public.housekeeping_logs (booking_id);
create index if not exists housekeeping_logs_staff_idx   on public.housekeeping_logs (staff_name);

alter table public.housekeeping_logs enable row level security;
drop policy if exists "hk_logs_all" on public.housekeeping_logs;
create policy "hk_logs_all" on public.housekeeping_logs for all using (true) with check (true);

-- 3) ตารางด่านตรวจห้องก่อนเช็คเอาท์ (Pre-Checkout Inspection)
-- แยกตารางเพื่อให้ "คนตรวจห้อง" กับ "คนทำความสะอาด" เป็นคนละคนกันได้ และตรวจเสร็จยังไม่เริ่มทำทันทีได้
create table if not exists public.room_inspections (
  id               uuid primary key default gen_random_uuid(),
  room_id          uuid not null,
  room_no          text,
  location         text,
  booking_id       uuid,
  status           text not null default 'pending', -- pending | ok | issue | skipped_ok | cancelled
  requested_by     text,
  requested_at     timestamptz not null default now(),
  inspector_name   text,
  inspected_at     timestamptz,
  issue_items      jsonb not null default '[]'::jsonb, -- [{ "label": "แก้วแตก", "amount": 100 }]
  damage_amount    numeric not null default 0,
  note             text,
  lost_found_note  text,
  photo_urls       text[] not null default '{}',
  settled_at       timestamptz,
  settled_by       text,
  deposit_deducted numeric not null default 0,
  extra_charged    numeric not null default 0,
  extra_pay_method text,
  created_at       timestamptz not null default now()
);

create index if not exists room_inspections_booking_idx   on public.room_inspections (booking_id, created_at desc);
create index if not exists room_inspections_room_idx      on public.room_inspections (room_id, created_at desc);
create index if not exists room_inspections_status_idx    on public.room_inspections (status, requested_at desc);
create index if not exists room_inspections_created_idx   on public.room_inspections (created_at desc);

alter table public.room_inspections enable row level security;
drop policy if exists "room_inspections_all" on public.room_inspections;
create policy "room_inspections_all" on public.room_inspections for all using (true) with check (true);

-- 4) เพิ่มคอลัมน์ dirty_at ในตาราง rooms (เผื่อคำนวณเวลารอแม่บ้านตั้งแต่เช็คเอาท์)
alter table public.rooms
  add column if not exists dirty_at timestamptz;

-- 5) Bucket รูปภาพแม่บ้าน + สิทธิ์อ่าน/อัปโหลด/ลบ (สำหรับล้างรูปเกิน 90 วัน)
insert into storage.buckets (id, name, public)
values ('housekeeping-photos', 'housekeeping-photos', true)
on conflict (id) do nothing;

drop policy if exists "hk_photos_read"   on storage.objects;
drop policy if exists "hk_photos_insert" on storage.objects;
drop policy if exists "hk_photos_delete" on storage.objects;
create policy "hk_photos_read"   on storage.objects for select using (bucket_id = 'housekeeping-photos');
create policy "hk_photos_insert" on storage.objects for insert with check (bucket_id = 'housekeeping-photos');
create policy "hk_photos_delete" on storage.objects for delete using (bucket_id = 'housekeeping-photos');

-- 6) เปิด Realtime สำหรับแจ้งเตือนเสียง+สั่นให้แม่บ้านทันที
do $$
begin
  alter publication supabase_realtime add table public.room_inspections;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.housekeeping_logs;
exception when duplicate_object then null;
end $$;

-- 7) รองรับ role housekeeper ในตาราง staff
alter table public.staff drop constraint if exists staff_role_check;
