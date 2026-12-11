-- ============================================================================
-- Hotel PMS — PIN Security Hotfix: Fast O(1) Lookup + Anti-Oracle + Weak PIN Guard
-- ============================================================================
-- วิธีใช้: คัดลอกทั้งหมดไปวางใน Supabase SQL Editor แล้วกด Run
-- แก้ไขอะไรบ้าง (ปลอดภัย Zero-Downtime รันซ้ำได้ 100%):
--   1) แก้ปัญหาเปลี่ยนรหัส PIN ไม่ได้เพราะชน statement_timeout 3 วินาทีของ Supabase Free tier
--      - เพิ่มตารางลับ pin_server_secrets เก็บกุญแจ pepper (ล็อก RLS + REVOKE ALL → HTTP 401)
--      - เพิ่มคอลัมน์ pin_lookup (HMAC-SHA256 + index) ค้นหาและตรวจซ้ำใน < 1 ms
--      - ยังคงตรวจยืนยันด้วย bcrypt cost 10 ตรง 1 แถวที่เจอ (เร็วขึ้น ~40 เท่า เหลือ ~0.1–0.2 วินาที)
--      - ตั้ง statement_timeout = '15s' สำรองบน RPC ชุดตรวจ PIN ทุกตัว
--   2) ปิดช่องแอบสืบว่าเป็นรหัสของคนอื่น (Anti-Oracle)
--      - รวมข้อความกรณีซ้ำคนอื่นหรือซ้ำรหัสเก่าที่เคยรั่วเป็นข้อความกลางเดียว:
--        "ไม่สามารถใช้รหัส PIN นี้ได้ กรุณาเลือกรหัสอื่น" (ไม่บอกคำว่า "ซ้ำ" และไม่เฉลยชื่อเจ้าของรหัส แม้ในหน้า Settings)
--      - นับ rate limit แยกสำหรับเปลี่ยนรหัสไม่ผ่าน (ผิด/ไม่ผ่าน 5 ครั้งใน 10 นาที → ล็อกเปลี่ยนรหัส 10 นาที)
--      - บันทึก HMAC ของรหัสเก่าที่เคยรั่วลงตาราง pin_revoked_lookups (ล็อก RLS → HTTP 401) เพื่อห้ามนำกลับมาตั้งใหม่
--   3) กฎความแข็งแรงของ PIN 4 หลัก (ฝั่งเซิร์ฟเวอร์)
--      - ห้ามมีตัวเลขเหมือนกันตั้งแต่ 3 หลักขึ้นไป (ทั้งติดกันและไม่ติดกัน เช่น 5555, 1112, 1211, 3383)
--      - ห้ามเลขเรียง 4 หลักขึ้น/ลง (เช่น 0123, 1234, ..., 6789, 9876, ..., 3210)
--   4) คงลำดับสิทธิ์ executive = 70 (เหนือ supervisor = 60)
-- ============================================================================

create extension if not exists pgcrypto;

-- 1) ตารางลับเก็บ HMAC pepper ฝั่งเซิร์ฟเวอร์ (ปิด RLS + REVOKE ALL ทันที)
create table if not exists public.pin_server_secrets (
  key text primary key,
  value text not null,
  created_at timestamptz not null default now()
);

alter table public.pin_server_secrets enable row level security;
revoke all on table public.pin_server_secrets from public, anon, authenticated;

do $$
begin
  insert into public.pin_server_secrets (key, value)
  values ('pin_hmac_pepper', encode(extensions.gen_random_bytes(32), 'hex'))
  on conflict (key) do nothing;
exception
  when undefined_function then
    insert into public.pin_server_secrets (key, value)
    values ('pin_hmac_pepper', encode(gen_random_bytes(32), 'hex'))
    on conflict (key) do nothing;
end $$;

-- 2) ตารางเก็บ HMAC ของรหัส PIN เก่าที่เคยรั่ว/เลิกใช้แล้ว เพื่อกันไม่ให้ใครนำมาตั้งซ้ำ (ปิด RLS + REVOKE ALL)
create table if not exists public.pin_revoked_lookups (
  pin_lookup text primary key,
  created_at timestamptz not null default now()
);

alter table public.pin_revoked_lookups enable row level security;
revoke all on table public.pin_revoked_lookups from public, anon, authenticated;

-- 3) เพิ่มคอลัมน์ pin_lookup สำหรับค้นหาแบบ O(1)
alter table public.staff add column if not exists pin_lookup text;

-- 4) Helper ภายใน (ไม่เปิดให้ anon/authenticated เรียกตรง)
create or replace function public._pin_compute_lookup(p_pin text)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_pepper text;
  v_clean text := trim(coalesce(p_pin, ''));
begin
  if v_clean = '' then
    return null;
  end if;
  select value into v_pepper
  from public.pin_server_secrets
  where key = 'pin_hmac_pepper'
  limit 1;

  if v_pepper is null or v_pepper = '' then
    raise exception 'PIN HMAC pepper is not initialized';
  end if;

  return encode(hmac(convert_to(v_clean, 'utf8'), convert_to(v_pepper, 'utf8'), 'sha256'), 'hex');
end;
$$;

-- ตรวจรูปแบบรหัส PIN อ่อน:
--   - มีเลขตัวเดียวกันซ้ำตั้งแต่ 3 หลักขึ้นไป (ทั้งติดกันและไม่ติดกัน เช่น 5555, 1112, 1211, 3033)
--   - เป็นเลขเรียง 4 หลักขึ้นหรือลง (0123–6789, 9876–3210)
create or replace function public._pin_is_weak_pattern(p_pin text)
returns boolean
language plpgsql
immutable
as $$
declare
  v text := trim(coalesce(p_pin, ''));
  v_has_triple boolean := false;
begin
  if v !~ '^[0-9]{4,6}$' then
    return true;
  end if;

  -- ห้ามมีตัวเลขซ้ำตัวเดิมตั้งแต่ 3 ตำแหน่งขึ้นไป (ไม่ว่าจะติดกันหรือไม่)
  select exists (
    select 1
    from regexp_split_to_table(v, '') as ch
    group by ch
    having count(*) >= 3
  ) into v_has_triple;

  if v_has_triple then
    return true;
  end if;

  -- ห้ามเลขเรียงขึ้น/ลงต่อเนื่อง (4 หลักขึ้นไป)
  if position(v in '0123456789') > 0 or position(v in '9876543210') > 0 then
    return true;
  end if;

  return false;
end;
$$;

-- Rate limit แบบกำหนดโควต้า/เวลาเองได้ (สำหรับกันลองสืบ PIN ในหน้าเปลี่ยนรหัส: 5 ครั้ง/10 นาที)
create or replace function public._pin_rl_fail_custom(
  p_scope text,
  p_max_attempts integer,
  p_window_secs integer,
  p_lock_secs integer
)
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
  v_window interval := make_interval(secs => greatest(60, p_window_secs));
  v_lock_duration interval := make_interval(secs => greatest(60, p_lock_secs));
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
  if v_new_count >= greatest(1, p_max_attempts) then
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

-- Helper ค้นหาพนักงานที่ active จาก PIN แบบ O(1) ด้วย pin_lookup + ยืนยันด้วย bcrypt 1 แถว
-- (มี fallback สแกนเฉพาะแถวที่ pin_lookup is null เผื่อกรณียังไม่ได้ backfill และเติมให้ทันทีอัตโนมัติ)
create or replace function public._find_active_staff_by_pin_fast(p_pin text, p_name_upper text default null)
returns public.staff
language plpgsql
security definer
set search_path = public, extensions
set statement_timeout = '15s'
as $$
declare
  v_clean text := trim(coalesce(p_pin, ''));
  v_lookup text;
  v public.staff%rowtype;
begin
  if v_clean !~ '^[0-9]{4,6}$' then
    return null;
  end if;

  v_lookup := public._pin_compute_lookup(v_clean);

  select * into v
  from public.staff
  where coalesce(is_active, true) = true
    and pin_lookup = v_lookup
    and (p_name_upper is null or upper(trim(name)) = p_name_upper)
    and pin_hash is not null
    and pin_hash = crypt(v_clean, pin_hash)
  limit 1;

  if found then
    return v;
  end if;

  -- Fallback เฉพาะแถวที่ยังไม่มี pin_lookup (ปกติ = 0 แถวหลัง backfill)
  select * into v
  from public.staff
  where coalesce(is_active, true) = true
    and pin_lookup is null
    and (p_name_upper is null or upper(trim(name)) = p_name_upper)
    and pin_hash is not null
    and pin_hash = crypt(v_clean, pin_hash)
  limit 1;

  if found then
    update public.staff set pin_lookup = v_lookup where id = v.id;
    v.pin_lookup := v_lookup;
    return v;
  end if;

  return null;
end;
$$;

-- Helper ตรวจว่า PIN ใหม่ซ้ำกับพนักงาน active คนอื่น หรืออยู่ในรายการรหัสเก่าที่เคยรั่ว/เลิกใช้แล้วหรือไม่
create or replace function public._pin_is_taken_or_revoked(p_new_pin text, p_exclude_staff_id uuid default null)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
set statement_timeout = '15s'
as $$
declare
  v_lookup text := public._pin_compute_lookup(p_new_pin);
  v_exists boolean := false;
begin
  if v_lookup is null then
    return true;
  end if;

  -- 1) ตรวจว่าชนกับรหัสที่เคยรั่ว/เลิกใช้แล้วหรือไม่
  select exists (
    select 1 from public.pin_revoked_lookups where pin_lookup = v_lookup
  ) into v_exists;
  if v_exists then
    return true;
  end if;

  -- 2) ตรวจว่าชนกับพนักงาน active คนอื่นแบบ O(1) ด้วย index
  select exists (
    select 1
    from public.staff
    where coalesce(is_active, true) = true
      and (p_exclude_staff_id is null or id <> p_exclude_staff_id)
      and pin_lookup = v_lookup
  ) into v_exists;
  if v_exists then
    return true;
  end if;

  -- 3) Fallback เฉพาะแถวที่ยังไม่มี pin_lookup (ปกติ = 0 แถว)
  select exists (
    select 1
    from public.staff
    where coalesce(is_active, true) = true
      and (p_exclude_staff_id is null or id <> p_exclude_staff_id)
      and pin_lookup is null
      and pin_hash is not null
      and pin_hash = crypt(trim(p_new_pin), pin_hash)
  ) into v_exists;

  return v_exists;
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
    when 'executive' then 70
    when 'supervisor' then 60
    when 'staff' then 20
    when 'housekeeper' then 10
    else 20
  end;
$$;

revoke all on function public._pin_compute_lookup(text) from public, anon, authenticated;
revoke all on function public._pin_is_weak_pattern(text) from public, anon, authenticated;
revoke all on function public._pin_rl_fail_custom(text, integer, integer, integer) from public, anon, authenticated;
revoke all on function public._find_active_staff_by_pin_fast(text, text) from public, anon, authenticated;
revoke all on function public._pin_is_taken_or_revoked(text, uuid) from public, anon, authenticated;
revoke all on function public._staff_role_level(text) from public, anon, authenticated;

-- 5) Backfill pin_lookup สำหรับทุกบัญชีที่ยังมีคอลัมน์ pin และบันทึกชุด PIN เก่าที่เคยรั่วลง blacklist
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
      set pin_lookup = public._pin_compute_lookup(pin)
      where pin_lookup is null
        and pin is not null
        and length(trim(pin)) > 0
    $sql$;
  end if;

  -- เก็บ HMAC ของ 24 รหัสเดิมจากตารางสำรองลง pin_revoked_lookups (ห้ามใครนำรหัสเก่าที่เคยหลุดกลับมาตั้งใหม่)
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'staff_backup_2026'
      and column_name = 'pin'
  ) then
    execute $sql$
      insert into public.pin_revoked_lookups (pin_lookup)
      select distinct public._pin_compute_lookup(pin)
      from public.staff_backup_2026
      where pin is not null and length(trim(pin)) > 0
      on conflict (pin_lookup) do nothing
    $sql$;
  end if;
end $$;

-- สร้าง index บน pin_lookup (ใช้ UNIQUE partial index หากไม่มีรหัสซ้ำอยู่เดิม เพื่อกันชนระดับ DB)
do $$
declare
  v_has_dup boolean := false;
begin
  select exists (
    select pin_lookup
    from public.staff
    where pin_lookup is not null and coalesce(is_active, true) = true
    group by pin_lookup
    having count(*) > 1
  ) into v_has_dup;

  if not v_has_dup then
    create unique index if not exists idx_staff_pin_lookup_unique
      on public.staff (pin_lookup)
      where pin_lookup is not null and coalesce(is_active, true) = true;
  else
    create index if not exists idx_staff_pin_lookup
      on public.staff (pin_lookup)
      where pin_lookup is not null;
  end if;
end $$;

-- อัปเดต trigger ชั่วคราวให้ sync ทั้ง pin_hash และ pin_lookup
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
      new.pin_lookup := public._pin_compute_lookup(trim(new.pin));
    elsif new.pin_lookup is null then
      new.pin_lookup := public._pin_compute_lookup(trim(new.pin));
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public._trg_sync_staff_pin_hash() from public, anon, authenticated;

-- 6) อัปเกรด RPC สาธารณะทุกตัวให้ค้นหาแบบ O(1) + statement_timeout = '15s' + ข้อความกลาง Anti-Oracle

create or replace function public.login_with_pin(p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
set statement_timeout = '15s'
as $$
declare
  v_retry integer;
  v_pin text := trim(coalesce(p_pin, ''));
  v public.staff%rowtype;
begin
  v_retry := public._pin_rl_check('login');
  if v_retry > 0 then
    return jsonb_build_object('ok', false, 'error', 'RATE_LIMITED', 'retry_after', v_retry);
  end if;

  if v_pin !~ '^[0-9]{4,6}$' then
    return jsonb_build_object('ok', false, 'error', 'INVALID_PIN');
  end if;

  v := public._find_active_staff_by_pin_fast(v_pin, null);
  if v.id is null then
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

create or replace function public.change_own_pin(p_old_pin text, p_new_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
set statement_timeout = '15s'
as $$
declare
  v_retry integer;
  v_old text := trim(coalesce(p_old_pin, ''));
  v_new text := trim(coalesce(p_new_pin, ''));
  v_old_lookup text;
  v_new_lookup text;
  v public.staff%rowtype;
begin
  v_retry := greatest(public._pin_rl_check('login'), public._pin_rl_check('pin_change'));
  if v_retry > 0 then
    return jsonb_build_object(
      'ok', false,
      'error', 'RATE_LIMITED',
      'retry_after', v_retry,
      'message', 'ทำรายการเปลี่ยนรหัสไม่ผ่านหลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่'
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

  if public._pin_is_weak_pattern(v_new) then
    return jsonb_build_object(
      'ok', false,
      'error', 'WEAK_PIN',
      'message', 'ไม่สามารถใช้รหัสนี้ได้ (ห้ามมีเลขเหมือนกันตั้งแต่ 3 หลักขึ้นไป หรือเลขเรียง 4 หลัก)'
    );
  end if;

  v := public._find_active_staff_by_pin_fast(v_old, null);
  if v.id is null then
    v_retry := public._pin_rl_fail('login');
    if v_retry > 0 then
      return jsonb_build_object(
        'ok', false,
        'error', 'RATE_LIMITED',
        'retry_after', v_retry,
        'message', 'กรอกรหัสผิดหลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่'
      );
    end if;
    return jsonb_build_object('ok', false, 'error', 'INVALID_OLD_PIN', 'message', 'รหัส PIN เดิมไม่ถูกต้อง');
  end if;

  -- ปิดช่องรู้วงใน: ถ้าชนรหัสคนอื่นหรือรหัสเก่าที่เคยรั่ว ให้ตอบข้อความกลางเดียวและนับ rate limit (5 ครั้ง/10 นาที)
  if public._pin_is_taken_or_revoked(v_new, v.id) then
    v_retry := public._pin_rl_fail_custom('pin_change', 5, 600, 600);
    if v_retry > 0 then
      return jsonb_build_object(
        'ok', false,
        'error', 'RATE_LIMITED',
        'retry_after', v_retry,
        'staff_name', v.name,
        'message', 'ลองตั้งรหัสที่ไม่สามารถใช้งานได้หลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่'
      );
    end if;
    return jsonb_build_object(
      'ok', false,
      'error', 'PIN_NOT_ALLOWED',
      'staff_name', v.name,
      'message', 'ไม่สามารถใช้รหัส PIN นี้ได้ กรุณาเลือกรหัสอื่น'
    );
  end if;

  v_old_lookup := coalesce(v.pin_lookup, public._pin_compute_lookup(v_old));
  v_new_lookup := public._pin_compute_lookup(v_new);

  update public.staff
  set pin_hash = crypt(v_new, gen_salt('bf', 10)),
      pin_lookup = v_new_lookup,
      must_change_pin = false,
      pin_updated_at = now()
  where id = v.id
  returning * into v;

  -- บันทึกรหัสเดิมเข้า blacklist เพื่อไม่ให้นำกลับมาใช้ซ้ำ
  if v_old_lookup is not null then
    insert into public.pin_revoked_lookups (pin_lookup) values (v_old_lookup) on conflict do nothing;
  end if;

  perform public._clear_legacy_staff_pin(v.id);
  perform public._pin_rl_clear('login');
  perform public._pin_rl_clear('pin_change');

  return jsonb_build_object(
    'ok', true,
    'staff', public._build_staff_public_profile(v)
  );
exception
  when unique_violation then
    perform public._pin_rl_fail_custom('pin_change', 5, 600, 600);
    return jsonb_build_object(
      'ok', false,
      'error', 'PIN_NOT_ALLOWED',
      'message', 'ไม่สามารถใช้รหัส PIN นี้ได้ กรุณาเลือกรหัสอื่น'
    );
end;
$$;

create or replace function public.verify_manager_pin(p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
set statement_timeout = '15s'
as $$
declare
  v_retry integer;
  v_pin text := trim(coalesce(p_pin, ''));
  v public.staff%rowtype;
  v_eff_role text;
begin
  v_retry := public._pin_rl_check('verify');
  if v_retry > 0 or v_pin !~ '^[0-9]{4,6}$' then
    return null;
  end if;

  v := public._find_active_staff_by_pin_fast(v_pin, null);
  if v.id is not null then
    v_eff_role := public._resolve_staff_effective_role(v.id, v.role);
    if v_eff_role in ('admin', 'manager') then
      perform public._pin_rl_clear('verify');
      return jsonb_build_object('id', v.id, 'name', v.name, 'role', v_eff_role);
    end if;
  end if;

  perform public._pin_rl_fail('verify');
  return null;
end;
$$;

create or replace function public.verify_staff_pin(p_staff_id uuid, p_pin text)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
set statement_timeout = '15s'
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

create or replace function public.find_staff_by_pin(p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
set statement_timeout = '15s'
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

  v := public._find_active_staff_by_pin_fast(v_pin, null);
  if v.id is null then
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

create or replace function public.find_staff_by_name_and_pin(p_name text, p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
set statement_timeout = '15s'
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

  v := public._find_active_staff_by_pin_fast(v_pin, v_name);
  if v.id is null then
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
set statement_timeout = '15s'
as $$
declare
  v_retry integer;
  v_actor_pin text := trim(coalesce(p_actor_pin, ''));
  v_name text := trim(coalesce(p_name, ''));
  v_target_role text := lower(trim(coalesce(p_role, 'staff')));
  v_new_pin text := nullif(trim(coalesce(p_new_pin, '')), '');
  v_new_lookup text := null;
  v_actor public.staff%rowtype;
  v_actor_role text;
  v_actor_lvl integer;
  v_actor_perms jsonb;
  v_existing public.staff%rowtype;
  v_existing_role text;
  v_saved_id uuid;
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

  v_actor := public._find_active_staff_by_pin_fast(v_actor_pin, null);
  if v_actor.id is null then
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

    if public._pin_is_weak_pattern(v_new_pin) then
      return jsonb_build_object(
        'ok', false,
        'error', 'WEAK_PIN',
        'message', 'ไม่สามารถใช้รหัสนี้ได้ (ห้ามมีเลขเหมือนกันตั้งแต่ 3 หลักขึ้นไป หรือเลขเรียง 4 หลัก)'
      );
    end if;

    v_retry := public._pin_rl_check('pin_change');
    if v_retry > 0 then
      return jsonb_build_object(
        'ok', false,
        'error', 'RATE_LIMITED',
        'retry_after', v_retry,
        'message', 'ลองตั้งรหัสที่ไม่สามารถใช้งานได้หลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่'
      );
    end if;

    -- ข้อความกลางเดียว ไม่เฉลยชื่อเจ้าของรหัส (ป้องกันการสืบรหัสแอดมิน/พนักงานคนอื่น)
    if public._pin_is_taken_or_revoked(v_new_pin, p_staff_id) then
      perform public._pin_rl_fail_custom('pin_change', 5, 600, 600);
      return jsonb_build_object(
        'ok', false,
        'error', 'PIN_NOT_ALLOWED',
        'message', 'ไม่สามารถใช้รหัส PIN นี้ได้ กรุณาเลือกรหัสอื่น'
      );
    end if;

    v_new_lookup := public._pin_compute_lookup(v_new_pin);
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

    if v_new_pin is not null and v_existing.pin_hash is not null and v_existing.pin_hash = crypt(v_new_pin, v_existing.pin_hash) then
      return jsonb_build_object('ok', false, 'error', 'SAME_PIN', 'message', 'รหัส PIN ใหม่ต้องไม่ซ้ำกับรหัสเดิมของบัญชีนี้');
    end if;

    begin
      update public.staff
      set name = v_name,
          role = v_target_role,
          pin_hash = case when v_new_pin is not null then crypt(v_new_pin, gen_salt('bf', 10)) else pin_hash end,
          pin_lookup = case when v_new_pin is not null then v_new_lookup else pin_lookup end,
          must_change_pin = coalesce(p_must_change_pin, must_change_pin),
          pin_updated_at = case when v_new_pin is not null then now() else pin_updated_at end
      where id = p_staff_id;
    exception
      when check_violation then
        update public.staff
        set name = v_name,
            role = v_fallback_role,
            pin_hash = case when v_new_pin is not null then crypt(v_new_pin, gen_salt('bf', 10)) else pin_hash end,
            pin_lookup = case when v_new_pin is not null then v_new_lookup else pin_lookup end,
            must_change_pin = coalesce(p_must_change_pin, must_change_pin),
            pin_updated_at = case when v_new_pin is not null then now() else pin_updated_at end
        where id = p_staff_id;
    end;

    if v_new_pin is not null then
      if v_existing.pin_lookup is not null then
        insert into public.pin_revoked_lookups (pin_lookup) values (v_existing.pin_lookup) on conflict do nothing;
      end if;
      perform public._clear_legacy_staff_pin(p_staff_id);
      perform public._pin_rl_clear('pin_change');
    end if;
    v_saved_id := p_staff_id;
  else
    begin
      insert into public.staff (name, role, pin_hash, pin_lookup, is_active, must_change_pin, pin_updated_at)
      values (v_name, v_target_role, crypt(v_new_pin, gen_salt('bf', 10)), v_new_lookup, true, coalesce(p_must_change_pin, false), now())
      returning id into v_saved_id;
    exception
      when check_violation then
        insert into public.staff (name, role, pin_hash, pin_lookup, is_active, must_change_pin, pin_updated_at)
        values (v_name, v_fallback_role, crypt(v_new_pin, gen_salt('bf', 10)), v_new_lookup, true, coalesce(p_must_change_pin, false), now())
        returning id into v_saved_id;
    end;
    perform public._pin_rl_clear('pin_change');
  end if;

  return jsonb_build_object(
    'ok', true,
    'id', v_saved_id,
    'actor_name', v_actor.name
  );
exception
  when unique_violation then
    perform public._pin_rl_fail_custom('pin_change', 5, 600, 600);
    return jsonb_build_object(
      'ok', false,
      'error', 'PIN_NOT_ALLOWED',
      'message', 'ไม่สามารถใช้รหัส PIN นี้ได้ กรุณาเลือกรหัสอื่น'
    );
end;
$$;

create or replace function public.admin_delete_staff(p_actor_pin text, p_staff_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
set statement_timeout = '15s'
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

  v_actor := public._find_active_staff_by_pin_fast(v_actor_pin, null);
  if v_actor.id is null then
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
  if v_target.pin_lookup is not null then
    insert into public.pin_revoked_lookups (pin_lookup) values (v_target.pin_lookup) on conflict do nothing;
  end if;
  delete from public.staff where id = p_staff_id;

  return jsonb_build_object('ok', true, 'actor_name', v_actor.name);
end;
$$;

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
set statement_timeout = '15s'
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

  v_actor := public._find_active_staff_by_pin_fast(v_actor_pin, null);
  if v_actor.id is null then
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

-- ล้างค้าง rate limit ชั่วคราวจากรอบทดสอบก่อนหน้า
truncate table public.pin_rate_limits;

-- 7) ตรวจยืนยันผลหลังรัน (missing_lookup_count ควรเป็น 0)
select
  count(*) as total_staff,
  count(*) filter (where pin_hash is not null) as hashed_count,
  count(*) filter (where pin_lookup is not null) as lookup_ready_count,
  count(*) filter (where pin_lookup is null) as missing_lookup_count,
  (select count(*) from public.pin_revoked_lookups) as revoked_seeded_count
from public.staff;
