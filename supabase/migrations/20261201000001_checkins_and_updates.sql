-- DDS Team — hourly check-ins, task updates with links, and reminder plumbing.
--
-- Check-ins: while a person is clocked in (and not on lunch) a check-in is due every
-- `checkin_interval_min` minutes, counted from the latest of clock-in, end of lunch or their
-- last answer. After `checkin_grace_min` minutes unanswered it becomes "missed" (it can still
-- be answered, and then counts as "late"). Clocking out requires a final check-in.
-- All rules live here so the app and the Phase 2 Telegram bot behave the same.

-- ===========================================================================
-- Settings
-- ===========================================================================
alter table public.settings
  add column checkins_enabled      boolean not null default true,
  add column checkin_interval_min  int not null default 60 check (checkin_interval_min between 15 and 480),
  add column checkin_grace_min     int not null default 10 check (checkin_grace_min between 1 and 120),
  add column checkin_note_required boolean not null default false;

-- ===========================================================================
-- Check-ins
-- ===========================================================================
create type public.checkin_status as enum ('pending', 'on_time', 'late', 'missed');
create type public.checkin_kind as enum ('still', 'finished', 'switched', 'blocked', 'other', 'final');

create table public.checkins (
  id             uuid primary key default gen_random_uuid(),
  staff_id       uuid not null references public.profiles (id) on delete cascade,
  attendance_id  uuid not null references public.attendance (id) on delete cascade,
  due_at         timestamptz not null,
  status         public.checkin_status not null default 'pending',
  answered_at    timestamptz,
  kind           public.checkin_kind,
  task_id        uuid references public.tasks (id) on delete set null,
  next_task_id   uuid references public.tasks (id) on delete set null,
  note           text,
  source         public.activity_source,
  notified_at    timestamptz,            -- reminder sent (push)
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint checkins_answer_complete check ((answered_at is null) = (kind is null))
);
create index checkins_attendance_idx on public.checkins (attendance_id, due_at);
create index checkins_staff_due_idx on public.checkins (staff_id, due_at);
create index checkins_pending_idx on public.checkins (due_at) where status = 'pending';

create trigger checkins_updated_at before update on public.checkins
  for each row execute function public.set_updated_at();

alter table public.checkins enable row level security;
revoke all on public.checkins from anon;
revoke insert, update, delete on public.checkins from authenticated;

create policy checkins_select on public.checkins for select to authenticated
  using ((staff_id = auth.uid() and public.is_active_user()) or public.is_admin());

-- Keeps one person's schedule up to date. Safe to call any time, as often as you like.
create or replace function public.sync_checkins(p_attendance uuid, p_now timestamptz default now())
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  s       public.settings;
  a       public.attendance;
  v_anchor timestamptz;
  v_last  public.checkins;
  v_int   interval;
  v_grace interval;
  n       int := 0;
begin
  select * into s from public.settings where id;
  select * into a from public.attendance where id = p_attendance;
  if not found then return; end if;
  v_int := make_interval(mins => s.checkin_interval_min);
  v_grace := make_interval(mins => s.checkin_grace_min);

  -- Finished day, switched off, forgotten record, or lunch: nothing new is due.
  -- A pending check-in still inside its grace period is dropped (not counted against them);
  -- one already past grace is recorded as missed.
  if not s.checkins_enabled or a.clock_out_at is not null
     or a.clock_in_at < p_now - public.attendance_stale_after()
     or (a.lunch_start_at is not null and a.lunch_end_at is null) then
    update public.checkins set status = 'missed'
     where attendance_id = a.id and status = 'pending' and due_at + v_grace < p_now;
    delete from public.checkins
     where attendance_id = a.id and status = 'pending';
    return;
  end if;

  -- Count from the latest of: clock-in, end of lunch, last answer.
  select greatest(a.clock_in_at, coalesce(a.lunch_end_at, a.clock_in_at),
                  coalesce(max(answered_at), a.clock_in_at))
    into v_anchor
    from public.checkins where attendance_id = a.id;

  loop
    n := n + 1;
    exit when n > 48;  -- safety net

    select * into v_last from public.checkins
     where attendance_id = a.id and answered_at is null and due_at > v_anchor
     order by due_at desc limit 1;

    if v_last.id is null then
      -- Remove leftovers from before the anchor (e.g. a pending row from before lunch).
      delete from public.checkins
       where attendance_id = a.id and status = 'pending' and due_at <= v_anchor;
      insert into public.checkins (staff_id, attendance_id, due_at)
      values (a.staff_id, a.id, v_anchor + v_int);
      continue;
    end if;

    if v_last.status = 'pending' and v_last.due_at + v_grace < p_now then
      update public.checkins set status = 'missed' where id = v_last.id;
      continue;
    end if;

    if v_last.status = 'missed' then
      -- Unanswered: the next one is due an interval later (and may itself be missed).
      insert into public.checkins (staff_id, attendance_id, due_at)
      values (a.staff_id, a.id, v_last.due_at + v_int);
      continue;
    end if;

    exit;
  end loop;
end;
$$;

-- Runs every minute (pg_cron): keeps every open day's schedule current.
create or replace function public.process_checkins()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  for v_id in
    select a.id from public.attendance a
     where a.clock_out_at is null
        or exists (select 1 from public.checkins c where c.attendance_id = a.id and c.status = 'pending')
  loop
    perform public.sync_checkins(v_id);
  end loop;
end;
$$;

-- Answers the current check-in and applies the task change in one step.
--   still    : still on p_task (note optional unless settings require it)
--   finished : p_task done; optionally start p_next_task
--   switched : start p_next_task (p_task left as it is)
--   blocked  : p_task -> waiting on client, note required
--   other    : not on a listed task, note required
--   final    : end of day summary (note required), then clocks out
create or replace function public.submit_checkin_as(
  p_staff     uuid,
  p_kind      public.checkin_kind,
  p_task      uuid,
  p_next_task uuid,
  p_note      text,
  p_source    public.activity_source default 'app',
  p_at        timestamptz default null   -- tests only
)
returns public.checkins
language plpgsql
security definer
set search_path = ''
as $$
declare
  s       public.settings;
  a       public.attendance;
  v_now   timestamptz := coalesce(p_at, now());
  v_note  text := nullif(trim(coalesce(p_note, '')), '');
  v_row   public.checkins;
  v_label text;
  v_status public.checkin_status;
begin
  select * into s from public.settings where id;

  select * into a from public.attendance
   where staff_id = p_staff and clock_out_at is null
     and clock_in_at > v_now - public.attendance_stale_after()
   order by clock_in_at desc limit 1
   for update;
  if a.id is null then
    raise exception 'You are not clocked in' using errcode = 'P0001';
  end if;
  if a.lunch_start_at is not null and a.lunch_end_at is null then
    raise exception 'End your lunch first' using errcode = 'P0001';
  end if;

  -- Validate the answer.
  if p_task is not null and not exists (select 1 from public.tasks where id = p_task and assignee_id = p_staff) then
    raise exception 'That task is not assigned to you' using errcode = 'P0001';
  end if;
  if p_next_task is not null and not exists (select 1 from public.tasks where id = p_next_task and assignee_id = p_staff) then
    raise exception 'That task is not assigned to you' using errcode = 'P0001';
  end if;
  if p_kind in ('still', 'finished', 'blocked') and p_task is null then
    raise exception 'Choose the task' using errcode = 'P0001';
  end if;
  if p_kind = 'switched' and p_next_task is null then
    raise exception 'Choose the task you switched to' using errcode = 'P0001';
  end if;
  if p_kind in ('blocked', 'other', 'final') and v_note is null then
    raise exception 'Please add a short note' using errcode = 'P0001';
  end if;
  if p_kind = 'still' and s.checkin_note_required and v_note is null then
    raise exception 'Please add a short note about your progress' using errcode = 'P0001';
  end if;
  if length(coalesce(v_note, '')) > 4000 then
    raise exception 'The note is too long' using errcode = 'P0001';
  end if;

  -- The check-in being answered: the most recent one already due (overdue or missed);
  -- if none is due yet, the upcoming one (an early answer); else a voluntary one now.
  -- Slots from before the last answer or before lunch stay missed.
  perform public.sync_checkins(a.id, v_now);
  select * into v_row from public.checkins c
   where c.attendance_id = a.id and c.answered_at is null and c.due_at <= v_now
     and c.due_at > greatest(a.clock_in_at, coalesce(a.lunch_end_at, a.clock_in_at),
           coalesce((select max(x.answered_at) from public.checkins x where x.attendance_id = a.id), a.clock_in_at))
   order by c.due_at desc limit 1
   for update;
  if v_row.id is null then
    select * into v_row from public.checkins
     where attendance_id = a.id and status = 'pending'
     order by due_at limit 1
     for update;
  end if;
  if v_row.id is null then
    insert into public.checkins (staff_id, attendance_id, due_at)
    values (p_staff, a.id, v_now) returning * into v_row;
  end if;
  v_status := case
    when v_row.status = 'missed' or v_now > v_row.due_at + make_interval(mins => s.checkin_grace_min) then 'late'
    else 'on_time' end;

  update public.checkins
     set status = v_status, answered_at = v_now, kind = p_kind,
         task_id = p_task, next_task_id = p_next_task, note = v_note, source = p_source,
         -- an early answer for a future slot is recorded at the time it was given
         due_at = least(due_at, v_now)
   where id = v_row.id
  returning * into v_row;

  -- Apply task changes and log them on the task's timeline, as this person.
  perform set_config('app.actor_id', p_staff::text, true);
  perform set_config('app.source', p_source::text, true);

  v_label := case p_kind
    when 'still' then 'Hourly check-in: still working on this'
    when 'finished' then 'Hourly check-in: finished'
    when 'switched' then 'Hourly check-in: switched to another task'
    when 'blocked' then 'Hourly check-in: waiting / blocked'
    when 'final' then 'End-of-day check-in'
    else 'Hourly check-in' end;

  if p_kind = 'finished' then
    update public.tasks set status = 'done' where id = p_task and status <> 'done';
  elsif p_kind = 'blocked' then
    update public.tasks set status = 'waiting_client' where id = p_task and status <> 'waiting_client';
  elsif p_kind = 'still' then
    update public.tasks set status = 'in_progress' where id = p_task and status in ('todo', 'waiting_client', 'review');
  end if;
  if p_next_task is not null then
    update public.tasks set status = 'in_progress' where id = p_next_task and status <> 'in_progress';
  end if;

  if p_task is not null then
    insert into public.task_activity (task_id, actor_id, type, note, source)
    values (p_task, p_staff, 'note', v_label || coalesce(E'\n' || v_note, ''), p_source);
  end if;
  if p_next_task is not null and p_next_task is distinct from p_task then
    insert into public.task_activity (task_id, actor_id, type, note, source)
    values (p_next_task, p_staff, 'note',
            case when p_kind = 'switched' and p_task is null and v_note is not null
                 then 'Hourly check-in: started this task' || E'\n' || v_note
                 else 'Hourly check-in: started this task' end, p_source);
  end if;

  perform public.touch_activity(p_staff, p_source);

  -- Any other upcoming slot is replaced: the hour restarts from this answer.
  delete from public.checkins where attendance_id = a.id and status = 'pending';

  if p_kind = 'final' then
    perform public.attendance_action(p_staff, 'clock_out', p_source, v_now);
  else
    perform public.sync_checkins(a.id, v_now);  -- schedule the next one
  end if;

  perform set_config('app.actor_id', '', true);
  return v_row;
end;
$$;

create or replace function public.submit_checkin(
  p_kind      public.checkin_kind,
  p_task      uuid default null,
  p_next_task uuid default null,
  p_note      text default null
)
returns public.checkins
language sql
security definer
set search_path = ''
as $$
  select public.submit_checkin_as(auth.uid(), p_kind, p_task, p_next_task, p_note, 'app');
$$;

-- What the app needs to show the check-in card.
create or replace function public.my_checkin_state()
returns table (
  enabled        boolean,
  interval_min   int,
  grace_min      int,
  note_required  boolean,
  attendance_id  uuid,
  on_lunch       boolean,
  checkin_id     uuid,
  due_at         timestamptz,
  status         public.checkin_status,
  last_answered_at timestamptz,
  last_task_id   uuid,
  missed_today   int
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.settings;
  a public.attendance;
begin
  select * into s from public.settings where id;
  select * into a from public.attendance
   where staff_id = auth.uid() and clock_out_at is null
     and clock_in_at > now() - public.attendance_stale_after()
   order by clock_in_at desc limit 1;
  if a.id is not null then
    perform public.sync_checkins(a.id);
  end if;

  return query
  select s.checkins_enabled, s.checkin_interval_min, s.checkin_grace_min, s.checkin_note_required,
         a.id,
         coalesce(a.lunch_start_at is not null and a.lunch_end_at is null, false),
         c.id, c.due_at, c.status,
         la.answered_at,
         coalesce(la.next_task_id, la.task_id),
         (select count(*)::int from public.checkins m
           where m.attendance_id = a.id and m.status = 'missed')
    from (select 1) one
    left join lateral (
      select * from public.checkins x
       where x.attendance_id = a.id and x.answered_at is null
       order by x.due_at desc limit 1) c on true
    left join lateral (
      select * from public.checkins y
       where y.attendance_id = a.id and y.answered_at is not null
       order by y.answered_at desc limit 1) la on true;
end;
$$;

-- Clocking out (app) requires the final check-in. submit_checkin('final') does both.
create or replace function public.clock_out()
returns public.attendance
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select checkins_enabled from public.settings where id) then
    raise exception 'Post your end-of-day check-in to clock out' using errcode = 'P0001';
  end if;
  return public.attendance_action(auth.uid(), 'clock_out', 'app');
end;
$$;

-- Keep the schedule in step with clock-in, lunch and clock-out.
create or replace function public.attendance_sync_checkins()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Evaluate at the time of the action just recorded (equals now() in normal use).
  perform public.sync_checkins(new.id, coalesce(new.clock_out_at,
    greatest(new.clock_in_at, new.lunch_start_at, new.lunch_end_at)));
  return null;
end;
$$;

create trigger attendance_sync_checkins
  after insert or update of clock_out_at, lunch_start_at, lunch_end_at on public.attendance
  for each row execute function public.attendance_sync_checkins();

-- ===========================================================================
-- Seen markers: which task updates an admin has already looked at
-- ===========================================================================
create table public.task_views (
  user_id    uuid not null references public.profiles (id) on delete cascade,
  task_id    uuid not null references public.tasks (id) on delete cascade,
  seen_at    timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, task_id)
);
alter table public.task_views enable row level security;
revoke all on public.task_views from anon;
create policy task_views_own on public.task_views for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and public.can_see_task(task_id));

create or replace function public.mark_task_seen(p_task uuid)
returns void
language sql
security invoker
set search_path = ''
as $$
  insert into public.task_views (user_id, task_id, seen_at) values (auth.uid(), p_task, now())
  on conflict (user_id, task_id) do update set seen_at = excluded.seen_at, updated_at = now();
$$;

-- Note counts per task for the board (RLS applies: invoker).
create or replace function public.task_note_stats()
returns table (task_id uuid, notes int, last_note_at timestamptz, last_note_by uuid, seen_at timestamptz)
language sql
stable
security invoker
set search_path = ''
as $$
  select ta.task_id, count(*)::int, max(ta.created_at),
         (array_agg(ta.actor_id order by ta.created_at desc))[1],
         (select v.seen_at from public.task_views v where v.user_id = auth.uid() and v.task_id = ta.task_id)
    from public.task_activity ta
   where ta.type = 'note'
   group by ta.task_id;
$$;

-- ===========================================================================
-- Web Push subscriptions (reminders when the app is closed)
-- ===========================================================================
create table public.push_subscriptions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles (id) on delete cascade,
  endpoint    text not null unique,
  p256dh      text not null,
  auth        text not null,
  user_agent  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon;
create policy push_subscriptions_own on public.push_subscriptions for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and public.is_active_user());

-- Check-ins whose reminder should be sent now (used by the push Edge Function).
create or replace function public.due_checkin_reminders()
returns table (checkin_id uuid, user_id uuid, endpoint text, p256dh text, auth text, due_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select c.id, c.staff_id, p.endpoint, p.p256dh, p.auth, c.due_at
    from public.checkins c
    join public.push_subscriptions p on p.user_id = c.staff_id
   where c.status = 'pending' and c.notified_at is null
     and c.due_at <= now() and c.due_at > now() - interval '30 minutes';
$$;

-- ===========================================================================
-- Live status: check-ins and the "same task, no note" streak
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
  quiet_hours           int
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
      where q.quiet and q.task_id = q.last_task)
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
  where p.is_active and (p.role = 'staff' or a.id is not null)
  order by p.full_name;
end;
$$;

-- ===========================================================================
-- Realtime, privileges, schedule
-- ===========================================================================
alter publication supabase_realtime add table public.checkins;

revoke execute on function
  public.sync_checkins(uuid, timestamptz),
  public.process_checkins(),
  public.submit_checkin_as(uuid, public.checkin_kind, uuid, uuid, text, public.activity_source, timestamptz),
  public.attendance_sync_checkins(),
  public.due_checkin_reminders()
  from public, anon, authenticated;

revoke execute on function
  public.submit_checkin(public.checkin_kind, uuid, uuid, text),
  public.my_checkin_state(),
  public.clock_out(),
  public.mark_task_seen(uuid),
  public.task_note_stats(),
  public.live_status(int)
  from public, anon;

grant execute on function
  public.submit_checkin(public.checkin_kind, uuid, uuid, text),
  public.my_checkin_state(),
  public.clock_out(),
  public.mark_task_seen(uuid),
  public.task_note_stats(),
  public.live_status(int)
  to authenticated;

do $$
begin
  perform cron.schedule('dds-process-checkins', '* * * * *', 'select public.process_checkins()');
exception when others then
  raise notice 'pg_cron not available (%). Check-ins are still kept current whenever someone opens the app.', sqlerrm;
end;
$$;
