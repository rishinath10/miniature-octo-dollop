-- Check-ins stop at the end of the work day. Before this, a day someone forgot to clock out
-- kept scheduling (and counting as missed) hourly check-ins into the evening until it closed
-- itself. A staff member can still answer (including the end-of-day check-in) after hours:
-- submit_checkin creates a slot on demand when none is pending.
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
  v_end   timestamptz;
begin
  select * into s from public.settings where id;
  select * into a from public.attendance where id = p_attendance;
  if not found then return; end if;
  v_int := make_interval(mins => s.checkin_interval_min);
  v_grace := make_interval(mins => s.checkin_grace_min);
  v_end := (a.work_date + s.end_time) at time zone s.timezone;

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
      exit when v_anchor + v_int > v_end;  -- nothing more is due after the work day ends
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
      exit when v_last.due_at + v_int > v_end;
      insert into public.checkins (staff_id, attendance_id, due_at)
      values (a.staff_id, a.id, v_last.due_at + v_int);
      continue;
    end if;

    exit;
  end loop;
end;
$$;

-- Clear out pending slots already scheduled past the end of the work day.
delete from public.checkins c
 using public.attendance a, public.settings s
 where c.attendance_id = a.id and s.id and c.status = 'pending'
   and c.due_at > (a.work_date + s.end_time) at time zone s.timezone;
