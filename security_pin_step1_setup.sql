-- ============================================================================
-- Hotel PMS — PIN Security Upgrade: STEP 1 (Safe Additive Setup / Zero Downtime)
-- ============================================================================
-- วิธีใช้: คัดลอกทั้งหมดไปวางใน Supabase SQL Editor แล้วกด Run
-- ความปลอดภัยต่อระบบที่เปิดใช้งานอยู่:
--   - สคริปต์นี้ "เพิ่มของใหม่เท่านั้น" ยังไม่ลบคอลัมน์ pin และยังไม่ล็อกตาราง staff เดิม
--   - พนักงานที่ใช้งานเว็บอยู่จะยังใช้งานต่อได้ปกติ 100% ไม่มีสะดุด
--   - ตารางสำรอง (staff_backup_2026) และตาราง rate limit (pin_rate_limits)
--     จะถูกปิด RLS + REVOKE ALL ทันทีเพื่อไม่ให้ข้อมูลรั่วซ้ำทาง REST API
--   - หลังจากรันขั้นนี้เสร็จ แจ้งผู้ช่วยเพื่อ deploy หน้าเว็บใหม่ขึ้น Vercel
--     แล้วจึงค่อยรันไฟล์ security_pin_step2_lock.sql
-- ============================================================================

-- 1) เปิดใช้ pgcrypto (บน Supabase จะติดตั้งไว้ใน schema extensions)
create extension if not exists pgcrypto;

-- 2) สำรองตาราง staff เดิม และล็อกสิทธิ์ไม่ให้ anon/authenticated อ่านได้ทันที
create table if not exists public.staff_backup_2026 as
select * from public.staff;

alter table public.staff_backup_2026 enable row level security;
revoke all on table public.staff_backup_2026 from public, anon, authenticated;

-- 3) เพิ่มคอลัมน์สำหรับเก็บ PIN แบบเข้ารหัส (bcrypt) และสถานะบังคับเปลี่ยน PIN
alter table public.staff add column if not exists pin_hash text;
alter table public.staff add column if not exists must_change_pin boolean not null default false;
alter table public.staff add column if not exists pin_updated_at timestamptz;

-- ปลด NOT NULL บนคอลัมน์ pin เดิม เพื่อให้บัญชีใหม่/บัญชีที่เปลี่ยน PIN ไม่ต้องเก็บรหัสแบบ plaintext อีก
do $$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'staff'
      and column_name = 'pin'
      and is_nullable = 'NO'
  ) then
    execute 'alter table public.staff alter column pin drop not null';
  end if;
end $$;

-- 4) Backfill pin_hash จาก pin เดิม (ใช้ bcrypt cost 10 เพื่อสมดุลความปลอดภัยและความเร็วล็อกอิน ~0.5–1 วินาที)
do $$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'staff'
      and column_name = 'pin'
  ) then
    execute $sql$
      update public.staff
      set pin_hash = extensions.crypt(pin, extensions.gen_salt('bf', 10))
      where pin_hash is null
        and pin is not null
        and length(trim(pin)) > 0
    $sql$;
  end if;
exception
  when undefined_function then
    execute $sql$
      update public.staff
      set pin_hash = crypt(pin, gen_salt('bf', 10))
      where pin_hash is null
        and pin is not null
        and length(trim(pin)) > 0
    $sql$;
end $$;

-- 5) Trigger ชั่วคราวระหว่างช่วงเปลี่ยนผ่าน (กันกรณีหน้าเว็บแท็บเก่าบันทึก pin ก่อนรีเฟรช)
--    จะถูกลบออกอัตโนมัติเมื่อรัน security_pin_step3_drop_old_pin.sql
create or replace function public._trg_sync_staff_pin_hash()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if new.pin is not null and length(trim(new.pin)) > 0 then
    if tg_op = 'INSERT' or new.pin is distinct from old.pin or new.pin_hash is null then
      new.pin_hash := crypt(trim(new.pin), gen_salt('bf', 10));
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public._trg_sync_staff_pin_hash() from public, anon, authenticated;

do $$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'staff'
      and column_name = 'pin'
  ) then
    drop trigger if exists trg_sync_staff_pin_hash on public.staff;
    create trigger trg_sync_staff_pin_hash
      before insert or update on public.staff
      for each row
      execute function public._trg_sync_staff_pin_hash();
  end if;
end $$;

-- 6) ตาราง Rate Limit กันเดารหัส PIN แบบสุ่มยิง (10 ครั้งผิดติดกันใน 5 นาที → ล็อก IP นั้น 5 นาที, ล็อกอินถูกจะรีเซ็ตทันที)
create table if not exists public.pin_rate_limits (
  bucket_key text primary key,
  failed_count integer not null default 0,
  window_start timestamptz not null default now(),
  locked_until timestamptz
);

alter table public.pin_rate_limits enable row level security;
revoke all on table public.pin_rate_limits from public, anon, authenticated;

-- 7) Private Helper Functions (ไม่เปิดให้ anon/authenticated เรียกตรง)
create or replace function public._get_client_ip()
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_headers jsonb;
  v_ip text;
begin
  v_headers := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::jsonb;
  v_ip := nullif(trim(split_part(coalesce(v_headers ->> 'x-forwarded-for', ''), ',', 1)), '');
  if v_ip is null then
    v_ip := nullif(trim(coalesce(v_headers ->> 'cf-connecting-ip', '')), '');
  end if;
  if v_ip is null then
    v_ip := nullif(trim(coalesce(v_headers ->> 'x-real-ip', '')), '');
  end if;
  return coalesce(v_ip, 'unknown');
exception
  when others then
    return 'unknown';
end;
$$;

create or replace function public._pin_rl_check(p_scope text)
returns integer
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_key text := public._get_client_ip() || ':' || coalesce(p_scope, 'pin');
  v_locked timestamptz;
begin
  select locked_until into v_locked
  from public.pin_rate_limits
  where bucket_key = v_key;

  if v_locked is not null and v_locked > now() then
    return greatest(1, ceil(extract(epoch from (v_locked - now())))::integer);
  end if;
  return 0;
end;
$$;

create or replace function public._pin_rl_fail(p_scope text)
returns integer
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_key text := public._get_client_ip() || ':' || coalesce(p_scope, 'pin');
  v_row public.pin_rate_limits%rowtype;
  v_new_count integer;
  v_lock_until timestamptz := null;
  v_max_attempts constant integer := 10;
  v_window constant interval := interval '5 minutes';
  v_lock_duration constant interval := interval '5 minutes';
begin
  delete from public.pin_rate_limits
  where window_start < now() - interval '2 hours'
    and (locked_until is null or locked_until < now());

  select * into v_row
  from public.pin_rate_limits
  where bucket_key = v_key
  for update;

  if not found or v_row.window_start < now() - v_window then
    v_new_count := 1;
    insert into public.pin_rate_limits (bucket_key, failed_count, window_start, locked_until)
    values (v_key, v_new_count, now(), null)
    on conflict (bucket_key) do update
      set failed_count = excluded.failed_count,
          window_start = excluded.window_start,
          locked_until = null;
    return 0;
  end if;

  v_new_count := v_row.failed_count + 1;
  if v_new_count >= v_max_attempts then
    v_lock_until := now() + v_lock_duration;
  end if;

  update public.pin_rate_limits
  set failed_count = v_new_count,
      locked_until = v_lock_until
  where bucket_key = v_key;

  if v_lock_until is not null then
    return greatest(1, ceil(extract(epoch from (v_lock_until - now())))::integer);
  end if;
  return 0;
end;
$$;

create or replace function public._pin_rl_clear(p_scope text)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_key text := public._get_client_ip() || ':' || coalesce(p_scope, 'pin');
begin
  delete from public.pin_rate_limits where bucket_key = v_key;
end;
$$;

-- คำนวณ role จริงตรงตาม system_settings (กัน executive read-only ที่ fallback raw role='admin' ไม่ให้ผ่านสิทธิ์ผู้จัดการ)
create or replace function public._resolve_staff_effective_role(p_staff_id uuid, p_raw_role text)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_read_only boolean := false;
  v_custom_role text;
begin
  select coalesce((value::jsonb ->> p_staff_id::text)::boolean, false)
    into v_read_only
  from public.system_settings
  where key = 'staff_read_only'
  limit 1;

  if coalesce(v_read_only, false) or lower(coalesce(p_raw_role, '')) = 'executive' then
    return 'executive';
  end if;

  select value::jsonb ->> p_staff_id::text
    into v_custom_role
  from public.system_settings
  where key = 'staff_custom_roles'
  limit 1;

  return lower(coalesce(nullif(trim(v_custom_role), ''), p_raw_role, 'staff'));
end;
$$;

create or replace function public._staff_role_level(p_role text)
returns integer
language sql
immutable
as $$
  select case lower(coalesce(p_role, 'staff'))
    when 'admin' then 100
    when 'manager' then 80
    when 'supervisor' then 60
    when 'executive' then 50
    when 'staff' then 20
    when 'housekeeper' then 10
    else 20
  end;
$$;

create or replace function public._clear_legacy_staff_pin(p_staff_id uuid)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  -- ใช้ dynamic SQL เพื่อให้ RPC ยังทำงานได้ต่อแม้ลบคอลัมน์ pin ใน Step 3 แล้ว
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'staff'
      and column_name = 'pin'
  ) then
    execute 'update public.staff set pin = null where id = $1' using p_staff_id;
  end if;
end;
$$;

create or replace function public._build_staff_public_profile(p_staff public.staff)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_role text;
  v_read_only boolean := false;
  v_permissions jsonb := null;
  v_locations jsonb := '[]'::jsonb;
  v_primary text := null;
  v_can_clean boolean := false;
begin
  v_role := public._resolve_staff_effective_role(p_staff.id, p_staff.role);
  v_read_only := (v_role = 'executive');

  select value::jsonb -> p_staff.id::text
    into v_permissions
  from public.system_settings
  where key = 'staff_permissions'
  limit 1;

  if v_role in ('staff', 'housekeeper') then
    select coalesce(value::jsonb -> p_staff.id::text, '[]'::jsonb)
      into v_locations
    from public.system_settings
    where key = 'staff_locations'
    limit 1;

    select value::jsonb ->> p_staff.id::text
      into v_primary
    from public.system_settings
    where key = 'staff_primary_locations'
    limit 1;

    if v_primary is not null and not (coalesce(v_locations, '[]'::jsonb) ? v_primary) then
      v_primary := null;
    end if;
    if v_primary is null and jsonb_typeof(v_locations) = 'array' and jsonb_array_length(v_locations) > 0 then
      v_primary := v_locations ->> 0;
    end if;
  end if;

  if v_role = 'staff' then
    select coalesce((value::jsonb ->> p_staff.id::text)::boolean, false)
      into v_can_clean
    from public.system_settings
    where key = 'staff_housekeeping'
    limit 1;
  end if;

  return jsonb_build_object(
    'id', p_staff.id,
    'name', p_staff.name,
    'role', v_role,
    'read_only', v_read_only,
    'locations', coalesce(v_locations, '[]'::jsonb),
    'primary_location', v_primary,
    'permissions', v_permissions,
    'can_clean', coalesce(v_can_clean, false),
    'must_change_pin', coalesce(p_staff.must_change_pin, false),
    'pin_updated_at', p_staff.pin_updated_at
  );
end;
$$;

revoke all on function public._get_client_ip() from public, anon, authenticated;
revoke all on function public._pin_rl_check(text) from public, anon, authenticated;
revoke all on function public._pin_rl_fail(text) from public, anon, authenticated;
revoke all on function public._pin_rl_clear(text) from public, anon, authenticated;
revoke all on function public._resolve_staff_effective_role(uuid, text) from public, anon, authenticated;
revoke all on function public._staff_role_level(text) from public, anon, authenticated;
revoke all on function public._clear_legacy_staff_pin(uuid) from public, anon, authenticated;
revoke all on function public._build_staff_public_profile(public.staff) from public, anon, authenticated;

-- 8) Public Auth & Verification RPCs (SECURITY DEFINER — ไม่ส่ง pin / pin_hash กลับเด็ดขาด)

-- 8.1 เข้าสู่ระบบด้วย PIN
create or replace function public.login_with_pin(p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_retry integer;
  v_pin text := trim(coalesce(p_pin, ''));
  v public.staff%rowtype;
begin
  v_retry := public._pin_rl_check('login');
  if v_retry > 0 then
    return jsonb_build_object(
      'ok', false,
      'error', 'RATE_LIMITED',
      'retry_after', v_retry
    );
  end if;

  if v_pin !~ '^[0-9]{4,6}$' then
    return jsonb_build_object('ok', false, 'error', 'INVALID_PIN');
  end if;

  select * into v
  from public.staff
  where coalesce(is_active, true) = true
    and pin_hash is not null
    and pin_hash = crypt(v_pin, pin_hash)
  limit 1;

  if not found then
    v_retry := public._pin_rl_fail('login');
    if v_retry > 0 then
      return jsonb_build_object('ok', false, 'error', 'RATE_LIMITED', 'retry_after', v_retry);
    end if;
    return jsonb_build_object('ok', false, 'error', 'INVALID_PIN');
  end if;

  perform public._pin_rl_clear('login');

  return jsonb_build_object(
    'ok', true,
    'must_change_pin', coalesce(v.must_change_pin, false),
    'staff', public._build_staff_public_profile(v)
  );
end;
$$;

-- 8.2 พนักงานเปลี่ยนรหัส PIN ของตัวเอง (ต้องยืนยัน PIN เดิมก่อนตั้งรหัสใหม่ 4 หลัก และห้ามซ้ำคนอื่น)
create or replace function public.change_own_pin(p_old_pin text, p_new_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_retry integer;
  v_old text := trim(coalesce(p_old_pin, ''));
  v_new text := trim(coalesce(p_new_pin, ''));
  v public.staff%rowtype;
  v_dup boolean := false;
begin
  v_retry := public._pin_rl_check('login');
  if v_retry > 0 then
    return jsonb_build_object(
      'ok', false,
      'error', 'RATE_LIMITED',
      'retry_after', v_retry,
      'message', 'ลองกรอกรหัสผิดหลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่'
    );
  end if;

  if v_old !~ '^[0-9]{4,6}$' then
    return jsonb_build_object('ok', false, 'error', 'INVALID_OLD_PIN', 'message', 'รหัส PIN เดิมไม่ถูกต้อง');
  end if;

  if v_new !~ '^[0-9]{4,6}$' then
    return jsonb_build_object('ok', false, 'error', 'INVALID_NEW_PIN', 'message', 'รหัส PIN ใหม่ต้องเป็นตัวเลข 4 หลัก');
  end if;

  if v_old = v_new then
    return jsonb_build_object('ok', false, 'error', 'SAME_PIN', 'message', 'รหัส PIN ใหม่ต้องไม่ซ้ำกับรหัสเดิม');
  end if;

  select * into v
  from public.staff
  where coalesce(is_active, true) = true
    and pin_hash is not null
    and pin_hash = crypt(v_old, pin_hash)
  limit 1;

  if not found then
    v_retry := public._pin_rl_fail('login');
    if v_retry > 0 then
      return jsonb_build_object(
        'ok', false,
        'error', 'RATE_LIMITED',
        'retry_after', v_retry,
        'message', 'ลองกรอกรหัสผิดหลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่'
      );
    end if;
    return jsonb_build_object('ok', false, 'error', 'INVALID_OLD_PIN', 'message', 'รหัส PIN เดิมไม่ถูกต้อง');
  end if;

  select exists (
    select 1
    from public.staff
    where coalesce(is_active, true) = true
      and id <> v.id
      and pin_hash is not null
      and pin_hash = crypt(v_new, pin_hash)
  ) into v_dup;

  if v_dup then
    return jsonb_build_object(
      'ok', false,
      'error', 'DUPLICATE_PIN',
      'message', 'รหัส PIN ใหม่นี้ไม่สามารถใช้งานได้ (ซ้ำกับผู้อื่นในระบบ) กรุณาเลือกรหัสอื่น'
    );
  end if;

  update public.staff
  set pin_hash = crypt(v_new, gen_salt('bf', 10)),
      must_change_pin = false,
      pin_updated_at = now()
  where id = v.id
  returning * into v;

  perform public._clear_legacy_staff_pin(v.id);
  perform public._pin_rl_clear('login');

  return jsonb_build_object(
    'ok', true,
    'staff', public._build_staff_public_profile(v)
  );
end;
$$;

-- 8.3 ตรวจ PIN ผู้จัดการ/แอดมิน (ตัดบัญชี executive read-only ออกอย่างถูกต้อง)
create or replace function public.verify_manager_pin(p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_retry integer;
  v_pin text := trim(coalesce(p_pin, ''));
  v public.staff%rowtype;
  v_eff_role text;
begin
  v_retry := public._pin_rl_check('verify');
  if v_retry > 0 then
    return null;
  end if;

  if v_pin !~ '^[0-9]{4,6}$' then
    return null;
  end if;

  for v in
    select *
    from public.staff
    where coalesce(is_active, true) = true
      and pin_hash is not null
      and pin_hash = crypt(v_pin, pin_hash)
  loop
    v_eff_role := public._resolve_staff_effective_role(v.id, v.role);
    if v_eff_role in ('admin', 'manager') then
      perform public._pin_rl_clear('verify');
      return jsonb_build_object('id', v.id, 'name', v.name, 'role', v_eff_role);
    end if;
  end loop;

  perform public._pin_rl_fail('verify');
  return null;
end;
$$;

-- 8.4 ยืนยัน PIN เจ้าของกะด้วย staff_id + pin
create or replace function public.verify_staff_pin(p_staff_id uuid, p_pin text)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_retry integer;
  v_pin text := trim(coalesce(p_pin, ''));
  v_ok boolean := false;
begin
  v_retry := public._pin_rl_check('verify');
  if v_retry > 0 or p_staff_id is null or v_pin !~ '^[0-9]{4,6}$' then
    return false;
  end if;

  select exists (
    select 1
    from public.staff
    where id = p_staff_id
      and coalesce(is_active, true) = true
      and pin_hash is not null
      and pin_hash = crypt(v_pin, pin_hash)
  ) into v_ok;

  if v_ok then
    perform public._pin_rl_clear('verify');
  else
    perform public._pin_rl_fail('verify');
  end if;
  return v_ok;
end;
$$;

-- 8.5 ค้นหาพนักงานด้วย PIN (สำหรับยืนยันผู้รับกะต่อ / ผู้รับเงินสด)
create or replace function public.find_staff_by_pin(p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_retry integer;
  v_pin text := trim(coalesce(p_pin, ''));
  v public.staff%rowtype;
begin
  v_retry := public._pin_rl_check('verify');
  if v_retry > 0 or v_pin !~ '^[0-9]{4,6}$' then
    return null;
  end if;

  select * into v
  from public.staff
  where coalesce(is_active, true) = true
    and pin_hash is not null
    and pin_hash = crypt(v_pin, pin_hash)
  limit 1;

  if not found then
    perform public._pin_rl_fail('verify');
    return null;
  end if;

  perform public._pin_rl_clear('verify');
  return jsonb_build_object(
    'id', v.id,
    'name', v.name,
    'role', public._resolve_staff_effective_role(v.id, v.role)
  );
end;
$$;

-- 8.6 ค้นหาพนักงานด้วยชื่อ + PIN (สำหรับเปิดกะ / ปิดกะ)
create or replace function public.find_staff_by_name_and_pin(p_name text, p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_retry integer;
  v_name text := upper(trim(coalesce(p_name, '')));
  v_pin text := trim(coalesce(p_pin, ''));
  v public.staff%rowtype;
begin
  v_retry := public._pin_rl_check('verify');
  if v_retry > 0 or v_name = '' or v_pin !~ '^[0-9]{4,6}$' then
    return null;
  end if;

  select * into v
  from public.staff
  where coalesce(is_active, true) = true
    and upper(trim(name)) = v_name
    and pin_hash is not null
    and pin_hash = crypt(v_pin, pin_hash)
  limit 1;

  if not found then
    perform public._pin_rl_fail('verify');
    return null;
  end if;

  perform public._pin_rl_clear('verify');
  return jsonb_build_object(
    'id', v.id,
    'name', v.name,
    'role', public._resolve_staff_effective_role(v.id, v.role)
  );
end;
$$;

-- 8.7 ดึงข้อมูลสาธารณะของพนักงานรายคน (ไม่มี PIN)
create or replace function public.get_staff_public(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v public.staff%rowtype;
begin
  if p_id is null then
    return null;
  end if;

  select * into v
  from public.staff
  where id = p_id
    and coalesce(is_active, true) = true
  limit 1;

  if not found then
    return null;
  end if;

  return jsonb_build_object(
    'id', v.id,
    'name', v.name,
    'role', public._resolve_staff_effective_role(v.id, v.role)
  );
end;
$$;

-- 9) Admin / Settings Staff Management RPCs (ตรวจ PIN ผู้สั่งงาน + ลำดับชั้นสิทธิ์บน server เสมอ)

-- 9.1 แสดงรายชื่อพนักงานสำหรับหน้า Settings (ไม่มี pin / pin_hash)
create or replace function public.list_staff_public()
returns jsonb
language sql
security definer
set search_path = public, extensions
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', s.id,
        'name', s.name,
        'role', s.role,
        'is_active', coalesce(s.is_active, true),
        'has_pin', (s.pin_hash is not null),
        'must_change_pin', coalesce(s.must_change_pin, false),
        'pin_updated_at', s.pin_updated_at,
        'created_at', s.created_at
      )
      order by s.created_at asc nulls last, s.name asc
    ),
    '[]'::jsonb
  )
  from public.staff s;
$$;

-- 9.2 เพิ่ม/แก้ไขพนักงาน และตั้ง/รีเซ็ต PIN 4 หลัก
create or replace function public.admin_save_staff(
  p_actor_pin text,
  p_staff_id uuid,
  p_name text,
  p_role text,
  p_new_pin text default null,
  p_must_change_pin boolean default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_retry integer;
  v_actor_pin text := trim(coalesce(p_actor_pin, ''));
  v_name text := trim(coalesce(p_name, ''));
  v_target_role text := lower(trim(coalesce(p_role, 'staff')));
  v_new_pin text := nullif(trim(coalesce(p_new_pin, '')), '');
  v_actor public.staff%rowtype;
  v_actor_role text;
  v_actor_lvl integer;
  v_actor_perms jsonb;
  v_existing public.staff%rowtype;
  v_existing_role text;
  v_saved_id uuid;
  v_dup_name text;
  v_fallback_role text;
begin
  v_retry := public._pin_rl_check('admin_staff');
  if v_retry > 0 then
    return jsonb_build_object(
      'ok', false,
      'error', 'RATE_LIMITED',
      'retry_after', v_retry,
      'message', 'กรอกรหัสยืนยันผิดหลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่'
    );
  end if;

  if v_actor_pin !~ '^[0-9]{4,6}$' then
    return jsonb_build_object('ok', false, 'error', 'INVALID_ACTOR_PIN', 'message', 'รหัส PIN ผู้ดูแลไม่ถูกต้อง');
  end if;

  select * into v_actor
  from public.staff
  where coalesce(is_active, true) = true
    and pin_hash is not null
    and pin_hash = crypt(v_actor_pin, pin_hash)
  limit 1;

  if not found then
    perform public._pin_rl_fail('admin_staff');
    return jsonb_build_object('ok', false, 'error', 'INVALID_ACTOR_PIN', 'message', 'รหัส PIN ผู้ดูแลไม่ถูกต้อง');
  end if;

  v_actor_role := public._resolve_staff_effective_role(v_actor.id, v_actor.role);
  v_actor_lvl := public._staff_role_level(v_actor_role);

  if v_actor_lvl < 60 then
    perform public._pin_rl_fail('admin_staff');
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN', 'message', 'ไม่มีสิทธิ์จัดการผู้ใช้งาน (ต้องระดับผู้ตรวจสอบขึ้นไป)');
  end if;

  if v_actor_lvl < 100 then
    select value::jsonb -> v_actor.id::text into v_actor_perms
    from public.system_settings
    where key = 'staff_permissions'
    limit 1;

    if v_actor_perms is not null
      and (v_actor_perms ? 'pageSettingsUsers')
      and coalesce((v_actor_perms ->> 'pageSettingsUsers')::boolean, true) = false then
      return jsonb_build_object('ok', false, 'error', 'FORBIDDEN', 'message', 'บัญชีนี้ถูกปิดสิทธิ์การจัดการผู้ใช้งาน');
    end if;
  end if;

  perform public._pin_rl_clear('admin_staff');

  if v_name = '' then
    return jsonb_build_object('ok', false, 'error', 'INVALID_NAME', 'message', 'กรุณากรอกชื่อผู้ใช้งาน');
  end if;

  if v_actor_lvl < 100 and public._staff_role_level(v_target_role) >= v_actor_lvl then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN_ROLE', 'message', 'คุณไม่มีสิทธิ์กำหนดบทบาทในระดับเท่ากับหรือสูงกว่าตนเอง');
  end if;

  if p_staff_id is null and v_new_pin is null then
    return jsonb_build_object('ok', false, 'error', 'PIN_REQUIRED', 'message', 'กรุณากรอกรหัส PIN 4 หลักสำหรับผู้ใช้งานใหม่');
  end if;

  if v_new_pin is not null then
    if v_new_pin !~ '^[0-9]{4,6}$' then
      return jsonb_build_object('ok', false, 'error', 'INVALID_PIN_FORMAT', 'message', 'รหัส PIN ต้องเป็นตัวเลข 4 หลัก');
    end if;

    select name into v_dup_name
    from public.staff
    where coalesce(is_active, true) = true
      and (p_staff_id is null or id <> p_staff_id)
      and pin_hash is not null
      and pin_hash = crypt(v_new_pin, pin_hash)
    limit 1;

    if v_dup_name is not null then
      return jsonb_build_object(
        'ok', false,
        'error', 'DUPLICATE_PIN',
        'message', 'รหัส PIN นี้ถูกใช้งานโดย "' || v_dup_name || '" แล้ว กรุณาตั้งรหัส PIN อื่นไม่ให้ซ้ำกัน'
      );
    end if;
  end if;

  v_fallback_role := case
    when v_target_role = 'executive' then 'admin'
    when v_target_role = 'supervisor' then 'staff'
    else v_target_role
  end;

  if p_staff_id is not null then
    select * into v_existing from public.staff where id = p_staff_id;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'NOT_FOUND', 'message', 'ไม่พบบัญชีผู้ใช้งานนี้');
    end if;

    v_existing_role := public._resolve_staff_effective_role(v_existing.id, v_existing.role);
    if v_actor_lvl < 100 and public._staff_role_level(v_existing_role) >= v_actor_lvl then
      return jsonb_build_object('ok', false, 'error', 'FORBIDDEN_TARGET', 'message', 'คุณไม่มีสิทธิ์แก้ไขผู้ใช้งานระดับเท่ากับหรือสูงกว่าตนเอง');
    end if;

    begin
      update public.staff
      set name = v_name,
          role = v_target_role,
          pin_hash = case when v_new_pin is not null then crypt(v_new_pin, gen_salt('bf', 10)) else pin_hash end,
          must_change_pin = coalesce(p_must_change_pin, must_change_pin),
          pin_updated_at = case when v_new_pin is not null then now() else pin_updated_at end
      where id = p_staff_id;
    exception
      when check_violation then
        update public.staff
        set name = v_name,
            role = v_fallback_role,
            pin_hash = case when v_new_pin is not null then crypt(v_new_pin, gen_salt('bf', 10)) else pin_hash end,
            must_change_pin = coalesce(p_must_change_pin, must_change_pin),
            pin_updated_at = case when v_new_pin is not null then now() else pin_updated_at end
        where id = p_staff_id;
    end;

    if v_new_pin is not null then
      perform public._clear_legacy_staff_pin(p_staff_id);
    end if;
    v_saved_id := p_staff_id;
  else
    begin
      insert into public.staff (name, role, pin_hash, is_active, must_change_pin, pin_updated_at)
      values (v_name, v_target_role, crypt(v_new_pin, gen_salt('bf', 10)), true, coalesce(p_must_change_pin, false), now())
      returning id into v_saved_id;
    exception
      when check_violation then
        insert into public.staff (name, role, pin_hash, is_active, must_change_pin, pin_updated_at)
        values (v_name, v_fallback_role, crypt(v_new_pin, gen_salt('bf', 10)), true, coalesce(p_must_change_pin, false), now())
        returning id into v_saved_id;
    end;
  end if;

  return jsonb_build_object(
    'ok', true,
    'id', v_saved_id,
    'actor_name', v_actor.name
  );
end;
$$;

-- 9.3 ลบผู้ใช้งาน
create or replace function public.admin_delete_staff(p_actor_pin text, p_staff_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_retry integer;
  v_actor_pin text := trim(coalesce(p_actor_pin, ''));
  v_actor public.staff%rowtype;
  v_actor_role text;
  v_actor_lvl integer;
  v_target public.staff%rowtype;
  v_target_role text;
begin
  v_retry := public._pin_rl_check('admin_staff');
  if v_retry > 0 then
    return jsonb_build_object('ok', false, 'error', 'RATE_LIMITED', 'message', 'กรอกรหัสยืนยันผิดหลายครั้งเกินไป กรุณารอสักครู่');
  end if;

  select * into v_actor
  from public.staff
  where coalesce(is_active, true) = true
    and pin_hash is not null
    and pin_hash = crypt(v_actor_pin, pin_hash)
  limit 1;

  if not found then
    perform public._pin_rl_fail('admin_staff');
    return jsonb_build_object('ok', false, 'error', 'INVALID_ACTOR_PIN', 'message', 'รหัส PIN ผู้ดูแลไม่ถูกต้อง');
  end if;

  v_actor_role := public._resolve_staff_effective_role(v_actor.id, v_actor.role);
  v_actor_lvl := public._staff_role_level(v_actor_role);
  if v_actor_lvl < 60 then
    perform public._pin_rl_fail('admin_staff');
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN', 'message', 'ไม่มีสิทธิ์ลบผู้ใช้งาน');
  end if;

  if v_actor.id = p_staff_id then
    return jsonb_build_object('ok', false, 'error', 'CANNOT_DELETE_SELF', 'message', 'ไม่สามารถลบบัญชีที่กำลังใช้งานอยู่ได้');
  end if;

  select * into v_target from public.staff where id = p_staff_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'NOT_FOUND', 'message', 'ไม่พบบัญชีผู้ใช้งานนี้');
  end if;

  v_target_role := public._resolve_staff_effective_role(v_target.id, v_target.role);
  if v_actor_lvl < 100 and public._staff_role_level(v_target_role) >= v_actor_lvl then
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN_TARGET', 'message', 'คุณไม่มีสิทธิ์ลบผู้ใช้งานระดับเท่ากับหรือสูงกว่าตนเอง');
  end if;

  perform public._pin_rl_clear('admin_staff');
  delete from public.staff where id = p_staff_id;

  return jsonb_build_object('ok', true, 'actor_name', v_actor.name);
end;
$$;

-- 9.4 สั่งให้พนักงานเปลี่ยนรหัส PIN เองตอนล็อกอินรอบถัดไป (รายคน หรือทั้งหมด)
create or replace function public.admin_require_pin_reset(
  p_actor_pin text,
  p_staff_id uuid default null,
  p_include_self boolean default false,
  p_required boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_retry integer;
  v_actor_pin text := trim(coalesce(p_actor_pin, ''));
  v_actor public.staff%rowtype;
  v_actor_role text;
  v_actor_lvl integer;
  v_target public.staff%rowtype;
  v_target_role text;
  v_count integer := 0;
begin
  v_retry := public._pin_rl_check('admin_staff');
  if v_retry > 0 then
    return jsonb_build_object('ok', false, 'error', 'RATE_LIMITED', 'message', 'กรอกรหัสยืนยันผิดหลายครั้งเกินไป กรุณารอสักครู่');
  end if;

  select * into v_actor
  from public.staff
  where coalesce(is_active, true) = true
    and pin_hash is not null
    and pin_hash = crypt(v_actor_pin, pin_hash)
  limit 1;

  if not found then
    perform public._pin_rl_fail('admin_staff');
    return jsonb_build_object('ok', false, 'error', 'INVALID_ACTOR_PIN', 'message', 'รหัส PIN ผู้ดูแลไม่ถูกต้อง');
  end if;

  v_actor_role := public._resolve_staff_effective_role(v_actor.id, v_actor.role);
  v_actor_lvl := public._staff_role_level(v_actor_role);
  if v_actor_lvl < 60 then
    perform public._pin_rl_fail('admin_staff');
    return jsonb_build_object('ok', false, 'error', 'FORBIDDEN', 'message', 'ไม่มีสิทธิ์สั่งเปลี่ยนรหัส PIN');
  end if;

  perform public._pin_rl_clear('admin_staff');

  if p_staff_id is not null then
    select * into v_target from public.staff where id = p_staff_id;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'NOT_FOUND', 'message', 'ไม่พบบัญชีผู้ใช้งานนี้');
    end if;
    v_target_role := public._resolve_staff_effective_role(v_target.id, v_target.role);
    if v_actor_lvl < 100 and public._staff_role_level(v_target_role) >= v_actor_lvl then
      return jsonb_build_object('ok', false, 'error', 'FORBIDDEN_TARGET', 'message', 'ไม่มีสิทธิ์จัดการบัญชีระดับเท่ากับหรือสูงกว่าตนเอง');
    end if;

    update public.staff
    set must_change_pin = coalesce(p_required, true)
    where id = p_staff_id;
    get diagnostics v_count = row_count;
  else
    if v_actor_lvl < 100 then
      return jsonb_build_object('ok', false, 'error', 'FORBIDDEN', 'message', 'เฉพาะแอดมิน (Admin) เท่านั้นที่สั่งเปลี่ยน PIN ทั้งระบบพร้อมกันได้');
    end if;

    update public.staff
    set must_change_pin = coalesce(p_required, true)
    where coalesce(is_active, true) = true
      and (coalesce(p_include_self, false) = true or id <> v_actor.id);
    get diagnostics v_count = row_count;
  end if;

  return jsonb_build_object(
    'ok', true,
    'updated_count', v_count,
    'actor_name', v_actor.name
  );
end;
$$;

-- 10) กำหนดสิทธิ์ EXECUTE เฉพาะฟังก์ชันสาธารณะที่หน้าเว็บใช้งาน
revoke all on function public.login_with_pin(text) from public;
revoke all on function public.change_own_pin(text, text) from public;
revoke all on function public.verify_manager_pin(text) from public;
revoke all on function public.verify_staff_pin(uuid, text) from public;
revoke all on function public.find_staff_by_pin(text) from public;
revoke all on function public.find_staff_by_name_and_pin(text, text) from public;
revoke all on function public.get_staff_public(uuid) from public;
revoke all on function public.list_staff_public() from public;
revoke all on function public.admin_save_staff(text, uuid, text, text, text, boolean) from public;
revoke all on function public.admin_delete_staff(text, uuid) from public;
revoke all on function public.admin_require_pin_reset(text, uuid, boolean, boolean) from public;

grant execute on function public.login_with_pin(text) to anon, authenticated;
grant execute on function public.change_own_pin(text, text) to anon, authenticated;
grant execute on function public.verify_manager_pin(text) to anon, authenticated;
grant execute on function public.verify_staff_pin(uuid, text) to anon, authenticated;
grant execute on function public.find_staff_by_pin(text) to anon, authenticated;
grant execute on function public.find_staff_by_name_and_pin(text, text) to anon, authenticated;
grant execute on function public.get_staff_public(uuid) to anon, authenticated;
grant execute on function public.list_staff_public() to anon, authenticated;
grant execute on function public.admin_save_staff(text, uuid, text, text, text, boolean) to anon, authenticated;
grant execute on function public.admin_delete_staff(text, uuid) to anon, authenticated;
grant execute on function public.admin_require_pin_reset(text, uuid, boolean, boolean) to anon, authenticated;

-- 11) ตรวจสอบผลหลังรัน: ช่อง unhashed_count ต้องได้ 0
select
  count(*) as total_staff,
  count(*) filter (where pin_hash is not null) as hashed_count,
  count(*) filter (where pin_hash is null) as unhashed_count
from public.staff;
