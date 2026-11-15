-- DDS Team — reliability and admin refinements
--   1. First sign-in password change (must_change_password)
--   2. Forgotten clock-outs are closed automatically and flagged
--   3. Admin attendance corrections with an audit trail
--   4. Live status: "forgot to clock out" and overdue task count

-- ===========================================================================
-- 1. First sign-in password change
-- ===========================================================================
alter table public.profiles add column must_change_password boolean not null default false;

-- Same guard as before, plus must_change_password (clients can't clear it by a direct update).
create or replace function public.guard_profile_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('authenticated', 'anon') and not public.is_super_admin() then
    if new.id                   is distinct from old.id
       or new.email             is distinct from old.email
       or new.role              is distinct from old.role
       or new.work_mode         is distinct from old.work_mode
       or new.is_active         is distinct from old.is_active
       or new.telegram_chat_id  is distinct from old.telegram_chat_id
       or new.telegram_link_code is distinct from old.telegram_link_code
       or new.last_activity_at  is distinct from old.last_activity_at
       or new.last_activity_source is distinct from old.last_activity_source
       or new.must_change_password is distinct from old.must_change_password
       or new.created_at        is distinct from old.created_at then
      raise exception 'You can only change your own name'
        using errcode = '42501';
    end if;
  end if;

  if old.role = 'super_admin' and old.is_active
     and (new.role <> 'super_admin' or not new.is_active)
     and not exists (
       select 1 from public.profiles
        where role = 'super_admin' and is_active and id <> old.id
     ) then
    raise exception 'There must always be at least one active super admin'
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

-- Called by the app right after the person sets their own password.
create or replace function public.password_changed()
returns void
language sql
security definer
set search_path = ''
as $$
  update public.profiles set must_change_password = false where id = auth.uid();
$$;

-- ===========================================================================
-- 2. Forgotten clock-outs
-- ===========================================================================
alter table public.attendance
  add column auto_closed boolean not null default false,
  add column edited_at   timestamptz,
  add column edited_by   uuid references public.profiles (id) on delete set null;

-- An open record older than this is treated as a forgotten clock-out.
create or replace function public.attendance_stale_after()
returns interval
language sql
immutable
set search_path = ''
as $$ select interval '16 hours'; $$;

create or replace function public.is_late_at(p_at timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select extract(isodow from l.t)::int = any (s.work_days)
         and l.t::time > s.start_time + make_interval(mins => s.late_grace_min)
    from public.settings s,
         lateral (select p_at at time zone s.timezone as t) l
   where s.id;
$$;

-- Closes one open record at the configured end time of its work day (never before the
-- clock-in or lunch, never in the future) and flags it for an admin to review.
create or replace function public.auto_close_attendance(p_id uuid, p_now timestamptz default now())
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r     public.attendance;
  s     public.settings;
  v_out timestamptz;
begin
  select * into r from public.attendance where id = p_id and clock_out_at is null for update;
  if not found then
    return;
  end if;
  select * into s from public.settings where id;

  v_out := greatest(
    r.clock_in_at,
    coalesce(r.lunch_end_at, r.lunch_start_at, r.clock_in_at),
    least(p_now, (r.work_date + s.end_time) at time zone s.timezone)
  );

  update public.attendance
     set lunch_end_at = case
           when lunch_start_at is not null and lunch_end_at is null
             then least(lunch_start_at + interval '1 hour', v_out)
           else lunch_end_at end,
         clock_out_at = v_out,
         auto_closed  = true
   where id = p_id;
end;
$$;

-- Closes every forgotten record. Scheduled below when pg_cron is available.
create or replace function public.close_stale_attendance()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  n    int := 0;
begin
  for v_id in
    select id from public.attendance
     where clock_out_at is null
       and clock_in_at < now() - public.attendance_stale_after()
  loop
    perform public.auto_close_attendance(v_id);
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- Clock actions, now tolerant of a forgotten clock-out:
--   * clocking in closes any earlier record that was left open
--   * lunch / clock-out only apply to a record opened within the last 16 hours
drop function public.attendance_action(uuid, text, public.activity_source, timestamptz);

create function public.attendance_action(
  p_staff  uuid,
  p_action text,
  p_source public.activity_source default 'app',
  p_at     timestamptz default null   -- tests only; real calls use now()
)
returns public.attendance
language plpgsql
security definer
set search_path = ''
as $$
declare
  s        public.settings;
  v_now    timestamptz := coalesce(p_at, now());
  v_today  date;
  v_row    public.attendance;
  v_active boolean;
  v_open   uuid;
begin
  select is_active into v_active from public.profiles where id = p_staff;
  if v_active is null then
    raise exception 'Unknown user' using errcode = 'P0001';
  elsif not v_active then
    raise exception 'This account is deactivated' using errcode = 'P0001';
  end if;

  select * into s from public.settings where id;
  v_today := (v_now at time zone s.timezone)::date;

  if p_action = 'clock_in' then
    if exists (select 1 from public.attendance where staff_id = p_staff and work_date = v_today) then
      raise exception 'You have already clocked in today' using errcode = 'P0001';
    end if;
    for v_open in
      select id from public.attendance where staff_id = p_staff and clock_out_at is null
    loop
      perform public.auto_close_attendance(v_open, v_now);
    end loop;

    insert into public.attendance (staff_id, work_date, clock_in_at, is_late, source_in)
    values (p_staff, v_today, v_now, public.is_late_at(v_now), p_source)
    returning * into v_row;

  else
    select * into v_row
      from public.attendance
     where staff_id = p_staff
       and clock_out_at is null
       and clock_in_at > v_now - public.attendance_stale_after()
     order by clock_in_at desc
     limit 1
     for update;

    if v_row.id is null then
      raise exception 'You are not clocked in' using errcode = 'P0001';
    end if;

    if p_action = 'start_lunch' then
      if v_row.lunch_start_at is not null then
        raise exception 'Lunch has already been taken today' using errcode = 'P0001';
      end if;
      update public.attendance set lunch_start_at = v_now where id = v_row.id returning * into v_row;

    elsif p_action = 'end_lunch' then
      if v_row.lunch_start_at is null then
        raise exception 'Lunch has not started' using errcode = 'P0001';
      elsif v_row.lunch_end_at is not null then
        raise exception 'Lunch has already ended' using errcode = 'P0001';
      end if;
      update public.attendance set lunch_end_at = v_now where id = v_row.id returning * into v_row;

    elsif p_action = 'clock_out' then
      if v_row.lunch_start_at is not null and v_row.lunch_end_at is null then
        raise exception 'End your lunch before clocking out' using errcode = 'P0001';
      end if;
      update public.attendance set clock_out_at = v_now, source_out = p_source
       where id = v_row.id returning * into v_row;

    else
      raise exception 'Unknown action %', p_action using errcode = '22023';
    end if;
  end if;

  perform public.touch_activity(p_staff, p_source);
  return v_row;
end;
$$;

-- Close forgotten records every 30 minutes where pg_cron exists (Supabase images have it).
-- Without it they are still closed at the person's next clock-in.
do $$
begin
  create extension if not exists pg_cron;
  perform cron.schedule('dds-close-stale-attendance', '*/30 * * * *',
                        'select public.close_stale_attendance()');
exception when others then
  raise notice 'pg_cron not available (%). Forgotten clock-outs are closed at the next clock-in.', sqlerrm;
end;
$$;

-- ===========================================================================
-- 3. Admin corrections with an audit trail
-- ===========================================================================
create table public.attendance_edits (
  id             uuid primary key default gen_random_uuid(),
  attendance_id  uuid not null references public.attendance (id) on delete cascade,
  edited_by      uuid references public.profiles (id) on delete set null,
  reason         text not null check (length(trim(reason)) > 0),
  before         jsonb,          -- null when the record was added by an admin
  after          jsonb not null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index attendance_edits_attendance_idx on public.attendance_edits (attendance_id, created_at);

alter table public.attendance_edits enable row level security;
revoke all on public.attendance_edits from anon;
revoke insert, update, delete on public.attendance_edits from authenticated;

-- Admins see every correction; staff see corrections to their own records.
create policy attendance_edits_select on public.attendance_edits for select to authenticated
  using (
    public.is_admin()
    or (public.is_active_user() and exists (
          select 1 from public.attendance a
           where a.id = attendance_id and a.staff_id = auth.uid()))
  );

-- Add (p_id null) or correct (p_id set) an attendance record. A reason is required and the
-- before/after values are kept in attendance_edits.
create or replace function public.admin_save_attendance(
  p_id          uuid,
  p_staff       uuid,
  p_clock_in    timestamptz,
  p_clock_out   timestamptz,
  p_lunch_start timestamptz,
  p_lunch_end   timestamptz,
  p_reason      text
)
returns public.attendance
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before public.attendance;
  v_after  public.attendance;
  v_date   date;
begin
  if not public.is_admin() then
    raise exception 'Only admins can correct attendance' using errcode = '42501';
  end if;
  if length(trim(coalesce(p_reason, ''))) = 0 then
    raise exception 'Please give a reason for the correction' using errcode = 'P0001';
  end if;
  if p_clock_in is null then
    raise exception 'Clock-in time is required' using errcode = 'P0001';
  end if;
  if p_clock_in > now() or coalesce(p_clock_out, p_clock_in) > now() then
    raise exception 'Times cannot be in the future' using errcode = 'P0001';
  end if;
  if (p_lunch_start is null) <> (p_lunch_end is null) and p_clock_out is not null then
    raise exception 'Enter both lunch times, or leave both empty' using errcode = 'P0001';
  end if;
  if p_lunch_start is not null and (p_lunch_start < p_clock_in
       or coalesce(p_lunch_end, p_lunch_start) < p_lunch_start
       or coalesce(p_lunch_end, p_lunch_start) > coalesce(p_clock_out, now())) then
    raise exception 'Lunch must be between clock-in and clock-out' using errcode = 'P0001';
  end if;
  if p_clock_out is not null and p_clock_out < p_clock_in then
    raise exception 'Clock-out must be after clock-in' using errcode = 'P0001';
  end if;

  v_date := (p_clock_in at time zone public.app_timezone())::date;

  if p_id is null then
    if not exists (select 1 from public.profiles where id = p_staff) then
      raise exception 'Unknown user' using errcode = 'P0001';
    end if;
    if exists (select 1 from public.attendance where staff_id = p_staff and work_date = v_date) then
      raise exception 'There is already a record for that person on that day. Edit it instead.'
        using errcode = 'P0001';
    end if;
    insert into public.attendance (staff_id, work_date, clock_in_at, clock_out_at, lunch_start_at,
                                   lunch_end_at, is_late, source_in, source_out, edited_at, edited_by)
    values (p_staff, v_date, p_clock_in, p_clock_out, p_lunch_start, p_lunch_end,
            public.is_late_at(p_clock_in), 'app', case when p_clock_out is not null then 'app'::public.activity_source end,
            now(), auth.uid())
    returning * into v_after;
  else
    select * into v_before from public.attendance where id = p_id for update;
    if not found then
      raise exception 'Record not found' using errcode = 'P0001';
    end if;
    if v_date <> v_before.work_date and exists (
         select 1 from public.attendance where staff_id = v_before.staff_id and work_date = v_date) then
      raise exception 'There is already a record for that person on that day.' using errcode = 'P0001';
    end if;
    update public.attendance
       set work_date      = v_date,
           clock_in_at    = p_clock_in,
           clock_out_at   = p_clock_out,
           lunch_start_at = p_lunch_start,
           lunch_end_at   = p_lunch_end,
           is_late        = public.is_late_at(p_clock_in),
           source_out     = case when p_clock_out is null then null else coalesce(source_out, 'app') end,
           auto_closed    = false,
           edited_at      = now(),
           edited_by      = auth.uid()
     where id = p_id
    returning * into v_after;
  end if;

  insert into public.attendance_edits (attendance_id, edited_by, reason, before, after)
  values (v_after.id, auth.uid(), trim(p_reason),
          case when p_id is null then null else to_jsonb(v_before) end, to_jsonb(v_after));
  return v_after;
end;
$$;

-- ===========================================================================
-- 4. Live status with "forgot to clock out" and overdue tasks
-- ===========================================================================
drop function public.live_status(int);

create function public.live_status(p_idle_minutes int default 60)
returns table (
  staff_id              uuid,
  full_name             text,
  email                 text,
  work_mode             public.work_mode,
  status                text,
  attendance_id         uuid,
  clock_in_at           timestamptz,
  clock_out_at          timestamptz,
  lunch_start_at        timestamptz,
  lunch_end_at          timestamptz,
  is_late               boolean,
  last_activity_at      timestamptz,
  last_activity_source  public.activity_source,
  current_task_id       uuid,
  current_task_title    text,
  current_project_name  text,
  tasks_done_today      int,
  tasks_open            int,
  tasks_overdue         int,
  forgot_clock_out      boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date := public.local_today();
  v_tz    text := public.app_timezone();
  v_stale interval := public.attendance_stale_after();
begin
  if not public.is_admin() then
    raise exception 'Only admins can view live status' using errcode = '42501';
  end if;

  return query
  select
    p.id, p.full_name, p.email, p.work_mode,
    case
      when a.id is null or a.clock_out_at is not null then 'offline'
      when a.lunch_start_at is not null and a.lunch_end_at is null then 'on_break'
      when p.last_activity_at is null
           or p.last_activity_at < now() - make_interval(mins => p_idle_minutes) then 'idle'
      else 'online'
    end,
    a.id, a.clock_in_at, a.clock_out_at, a.lunch_start_at, a.lunch_end_at, coalesce(a.is_late, false),
    p.last_activity_at, p.last_activity_source,
    ct.id, ct.title, ct.project_name,
    (select count(*)::int from public.tasks t
      where t.assignee_id = p.id and t.status = 'done'
        and (t.completed_at at time zone v_tz)::date = v_today),
    (select count(*)::int from public.tasks t
      where t.assignee_id = p.id and t.status <> 'done'),
    (select count(*)::int from public.tasks t
      where t.assignee_id = p.id and t.status <> 'done' and t.due_date < v_today),
    -- Their most recent earlier record was left open (still open, or closed automatically
    -- and not yet corrected by an admin).
    coalesce((select prev.auto_closed or prev.clock_out_at is null
                from public.attendance prev
               where prev.staff_id = p.id and prev.id is distinct from a.id
               order by prev.work_date desc
               limit 1), false)
  from public.profiles p
  left join lateral (
    -- Today's record, or yesterday's if it is still running (work past midnight).
    select att.* from public.attendance att
     where att.staff_id = p.id
       and (att.work_date = v_today
            or (att.clock_out_at is null and att.clock_in_at > now() - v_stale))
     order by att.work_date desc
     limit 1
  ) a on true
  left join lateral (
    select t.id, t.title, pr.name as project_name
      from public.tasks t
      join public.projects pr on pr.id = t.project_id
     where t.assignee_id = p.id and t.status = 'in_progress'
     order by t.last_update_at desc
     limit 1
  ) ct on true
  where p.is_active and (p.role = 'staff' or a.id is not null)
  order by p.full_name;
end;
$$;

-- ===========================================================================
-- Privileges
-- ===========================================================================
revoke execute on function
  public.attendance_action(uuid, text, public.activity_source, timestamptz),
  public.auto_close_attendance(uuid, timestamptz),
  public.close_stale_attendance()
  from public, anon, authenticated;

revoke execute on function
  public.password_changed(),
  public.is_late_at(timestamptz),
  public.attendance_stale_after(),
  public.live_status(int),
  public.admin_save_attendance(uuid, uuid, timestamptz, timestamptz, timestamptz, timestamptz, text)
  from public, anon;

grant execute on function
  public.password_changed(),
  public.live_status(int),
  public.admin_save_attendance(uuid, uuid, timestamptz, timestamptz, timestamptz, timestamptz, text)
  to authenticated;
