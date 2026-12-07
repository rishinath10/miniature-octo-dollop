-- DDS Team — leave records and medical certificates (simple HR).
-- Staff record their own leave (no approval, no balances); it counts straight away.
-- Admins see everyone's leave, record leave for anyone, and can cancel it.
-- MC files are stored privately in the 'medical-certificates' storage bucket.

create type public.leave_type as enum (
  'annual', 'sick', 'emergency', 'hospitalisation', 'compassionate', 'maternity', 'paternity', 'unpaid', 'other'
);
create type public.leave_half_day as enum ('none', 'am', 'pm');
create type public.leave_status as enum ('active', 'cancelled');

create table public.leave_records (
  id               uuid primary key default gen_random_uuid(),
  staff_id         uuid not null references public.profiles (id) on delete cascade,
  type             public.leave_type not null,
  start_date       date not null,
  end_date         date not null,
  half_day         public.leave_half_day not null default 'none',
  reason           text not null default '',
  attachment_path  text,            -- object name in the medical-certificates bucket
  attachment_name  text,            -- original file name, for display
  status           public.leave_status not null default 'active',
  created_by       uuid references public.profiles (id) on delete set null default auth.uid(),
  cancelled_by     uuid references public.profiles (id) on delete set null,
  cancelled_at     timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint leave_dates_valid check (end_date >= start_date and end_date - start_date <= 365),
  constraint leave_half_day_single check (half_day = 'none' or start_date = end_date)
);
create index leave_records_staff_idx on public.leave_records (staff_id, start_date);
create index leave_records_dates_idx on public.leave_records (start_date, end_date) where status = 'active';
create trigger leave_records_updated_at before update on public.leave_records
  for each row execute function public.set_updated_at();

alter table public.leave_records enable row level security;
revoke all on public.leave_records from anon;
revoke insert, update, delete on public.leave_records from authenticated;
create policy leave_select on public.leave_records for select to authenticated
  using ((staff_id = auth.uid() and public.is_active_user()) or public.is_admin());

-- Active leave covering a day (used by attendance and the dashboard).
create or replace function public.leave_on(p_staff uuid, p_day date)
returns public.leave_records
language sql
stable
security definer
set search_path = ''
as $$
  select * from public.leave_records
   where staff_id = p_staff and status = 'active' and p_day between start_date and end_date
   order by created_at desc limit 1;
$$;

-- Record leave. Staff: for themselves. Admins: for any staff member (p_staff).
create or replace function public.record_leave(
  p_type        public.leave_type,
  p_start       date,
  p_end         date,
  p_half_day    public.leave_half_day default 'none',
  p_reason      text default '',
  p_attachment  text default null,
  p_attachment_name text default null,
  p_staff       uuid default null
)
returns public.leave_records
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_staff uuid := coalesce(p_staff, auth.uid());
  v_row   public.leave_records;
begin
  if not public.is_active_user() then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  if v_staff <> auth.uid() and not public.is_admin() then
    raise exception 'You can only record your own leave' using errcode = '42501';
  end if;
  if (select role from public.profiles where id = v_staff and is_active and deleted_at is null) is distinct from 'staff' then
    raise exception 'Leave is recorded for staff only' using errcode = 'P0001';
  end if;
  if p_start is null or p_end is null or p_end < p_start then
    raise exception 'Check the dates: the last day must be on or after the first day' using errcode = 'P0001';
  end if;
  if p_end - p_start > 365 then
    raise exception 'Leave can be at most one year at a time' using errcode = 'P0001';
  end if;
  if coalesce(p_half_day, 'none') <> 'none' and p_start <> p_end then
    raise exception 'A half day must be a single day' using errcode = 'P0001';
  end if;
  if p_attachment is not null and p_attachment not like v_staff::text || '/%' then
    raise exception 'Invalid attachment' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.leave_records
              where staff_id = v_staff and status = 'active'
                and daterange(start_date, end_date, '[]') && daterange(p_start, p_end, '[]')) then
    raise exception 'There is already leave recorded on some of these days. Cancel it first or choose other dates.'
      using errcode = 'P0001';
  end if;
  -- Taking full-day leave today while already clocked in today makes no sense.
  if coalesce(p_half_day, 'none') = 'none' and public.local_today() between p_start and p_end
     and exists (select 1 from public.attendance where staff_id = v_staff and work_date = public.local_today()) then
    raise exception 'You already clocked in today. Record a half day, or start the leave tomorrow.' using errcode = 'P0001';
  end if;

  insert into public.leave_records (staff_id, type, start_date, end_date, half_day, reason, attachment_path, attachment_name, created_by)
  values (v_staff, p_type, p_start, p_end, coalesce(p_half_day, 'none'), trim(coalesce(p_reason, '')),
          p_attachment, nullif(trim(coalesce(p_attachment_name, '')), ''), auth.uid())
  returning * into v_row;
  perform public.touch_activity(auth.uid(), 'app');
  return v_row;
end;
$$;

-- Add or replace the MC on an existing leave record (e.g. MC arrives the day after).
create or replace function public.attach_leave_document(p_leave uuid, p_attachment text, p_attachment_name text)
returns public.leave_records
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.leave_records;
begin
  select * into v_row from public.leave_records where id = p_leave for update;
  if not found or not ((v_row.staff_id = auth.uid() and public.is_active_user()) or public.is_admin()) then
    raise exception 'Leave record not found' using errcode = 'P0001';
  end if;
  if p_attachment is null or p_attachment not like v_row.staff_id::text || '/%' then
    raise exception 'Invalid attachment' using errcode = 'P0001';
  end if;
  update public.leave_records set attachment_path = p_attachment, attachment_name = nullif(trim(coalesce(p_attachment_name, '')), '')
   where id = p_leave returning * into v_row;
  return v_row;
end;
$$;

-- Cancel leave. Staff: their own, unless it has already ended. Admins: any.
create or replace function public.cancel_leave(p_leave uuid)
returns public.leave_records
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.leave_records;
begin
  select * into v_row from public.leave_records where id = p_leave for update;
  if not found or not ((v_row.staff_id = auth.uid() and public.is_active_user()) or public.is_admin()) then
    raise exception 'Leave record not found' using errcode = 'P0001';
  end if;
  if v_row.status = 'cancelled' then
    return v_row;
  end if;
  if not public.is_admin() and v_row.end_date < public.local_today() then
    raise exception 'Past leave can only be changed by an admin' using errcode = 'P0001';
  end if;
  update public.leave_records set status = 'cancelled', cancelled_by = auth.uid(), cancelled_at = now()
   where id = p_leave returning * into v_row;
  return v_row;
end;
$$;

-- No clock-in on a full day of leave; a morning half day is never "late".
create or replace function public.attendance_respect_leave()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.leave_records;
begin
  l := public.leave_on(new.staff_id, new.work_date);
  if l.id is not null then
    -- (An admin adding a record by hand on a leave day is allowed: they know best.)
    if l.half_day = 'none' and not public.is_admin() then
      raise exception 'You''re on leave today. If you''re working after all, cancel the leave on the Leave page first.'
        using errcode = 'P0001';
    end if;
    if l.half_day = 'am' then
      new.is_late := false;
    end if;
  end if;
  return new;
end;
$$;
create trigger attendance_respect_leave before insert on public.attendance
  for each row execute function public.attendance_respect_leave();

-- ===========================================================================
-- Storage: private bucket for medical certificates
-- Files live at '<staff id>/<random>.<ext>'. Staff upload to and read their own folder;
-- admins read everything. Nobody can overwrite or list other people's files.
-- ===========================================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('medical-certificates', 'medical-certificates', false, 10485760,
        array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy mc_insert_own on storage.objects for insert to authenticated
  with check (bucket_id = 'medical-certificates' and public.is_active_user()
              and (storage.foldername(name))[1] = auth.uid()::text);
create policy mc_select on storage.objects for select to authenticated
  using (bucket_id = 'medical-certificates'
         and (((storage.foldername(name))[1] = auth.uid()::text and public.is_active_user()) or public.is_admin()));
create policy mc_delete_admin on storage.objects for delete to authenticated
  using (bucket_id = 'medical-certificates' and public.is_admin());

-- ===========================================================================
-- Live status: "On leave"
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
  forgot_clock_out      boolean,
  next_checkin_at       timestamptz,
  checkin_overdue       boolean,
  checkins_answered     int,
  checkins_on_time      int,
  checkins_missed       int,
  quiet_hours           int,
  on_leave              text,      -- leave type if on leave today
  leave_half_day        text       -- 'am' / 'pm' / null (full day)
)
language plpgsql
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
      when a.id is null and lv.type is not null and lv.half_day = 'none' then 'on_leave'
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
    coalesce((select prev.auto_closed or prev.clock_out_at is null
                from public.attendance prev
               where prev.staff_id = p.id and prev.id is distinct from a.id
               order by prev.work_date desc
               limit 1), false),
    nc.due_at,
    coalesce(nc.due_at < now(), false),
    (select count(*)::int from public.checkins c where c.attendance_id = a.id and c.answered_at is not null),
    (select count(*)::int from public.checkins c where c.attendance_id = a.id and c.status = 'on_time'),
    (select count(*)::int from public.checkins c where c.attendance_id = a.id and c.status = 'missed'),
    -- Consecutive latest answers that were "still on this task" with no note, on one task.
    (select count(*)::int from (
       select c.kind, c.note, c.task_id,
              first_value(c.task_id) over (order by c.answered_at desc) as last_task,
              bool_and(c.kind = 'still' and c.note is null) over (order by c.answered_at desc
                rows between unbounded preceding and current row) as quiet
         from public.checkins c
        where c.attendance_id = a.id and c.answered_at is not null) q
      where q.quiet and q.task_id = q.last_task),
    lv.type::text, nullif(lv.half_day::text, 'none')
  from public.profiles p
  left join lateral (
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
  left join lateral (
    select c.due_at from public.checkins c
     where c.attendance_id = a.id and c.answered_at is null and a.clock_out_at is null
     order by c.due_at desc limit 1
  ) nc on true
  left join lateral (
    select l.type, l.half_day from public.leave_records l
     where l.staff_id = p.id and l.status = 'active' and v_today between l.start_date and l.end_date
     order by l.created_at desc limit 1
  ) lv on true
  where p.is_active and p.role = 'staff'
  order by p.full_name;
end;
$$;


-- ===========================================================================
-- Realtime and privileges
-- ===========================================================================
alter publication supabase_realtime add table public.leave_records;

revoke execute on function public.leave_on(uuid, date), public.attendance_respect_leave() from public, anon, authenticated;
revoke execute on function
  public.record_leave(public.leave_type, date, date, public.leave_half_day, text, text, text, uuid),
  public.attach_leave_document(uuid, text, text),
  public.cancel_leave(uuid),
  public.live_status(int)
  from public, anon;
grant execute on function
  public.record_leave(public.leave_type, date, date, public.leave_half_day, text, text, text, uuid),
  public.attach_leave_document(uuid, text, text),
  public.cancel_leave(uuid),
  public.live_status(int)
  to authenticated;
