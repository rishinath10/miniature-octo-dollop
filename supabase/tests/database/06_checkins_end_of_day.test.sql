-- Check-ins stop at the end of the work day (no evening "missed" check-ins on a forgotten clock-out).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select no_plan();

delete from public.projects;
delete from auth.users;
insert into auth.users (id, email, aud, role, raw_app_meta_data, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000b1', 's1@test.local', 'authenticated', 'authenticated', '{}', '{"full_name":"Staff One"}');
update settings set start_time = '09:00', end_time = '18:00', late_grace_min = 10, work_days = '{1,2,3,4,5}',
  timezone = 'Asia/Kuala_Lumpur', checkins_enabled = true, checkin_interval_min = 60, checkin_grace_min = 10,
  checkin_note_required = false;

-- Mon 2 Nov 2026: clock in 08:40, never answer, never clock out.
create temp table t_att as select (attendance_action('00000000-0000-0000-0000-0000000000b1', 'clock_in', 'app', '2026-11-02 08:40+08')).id;
select sync_checkins((select id from t_att), '2026-11-02 23:00+08');

select is((select max(due_at) from checkins), '2026-11-02 17:40+08'::timestamptz, 'the last check-in is the last one due before 18:00');
select is((select count(*)::int from checkins where status = 'missed'), 9, 'only the 9 working-hour slots count as missed');
select is((select count(*)::int from checkins where status = 'pending'), 0, 'nothing is pending after the work day');

-- She can still give her end-of-day check-in after hours.
select is((submit_checkin_as('00000000-0000-0000-0000-0000000000b1', 'final', null, null, 'Done today: invoices', 'app', '2026-11-02 18:30+08')).kind::text,
  'final', 'end-of-day check-in still works after 18:00');
select ok((select clock_out_at is not null from attendance where id = (select id from t_att)), 'and it clocks her out');

-- A normal day: answering keeps the next slot, but none is created past 18:00.
create temp table t_att2 as select (attendance_action('00000000-0000-0000-0000-0000000000b1', 'clock_in', 'app', '2026-11-03 09:00+08')).id;
select submit_checkin_as('00000000-0000-0000-0000-0000000000b1', 'other', null, null, 'Admin work', 'app', '2026-11-03 17:30+08');
select sync_checkins((select id from t_att2), '2026-11-03 17:31+08');
select is((select count(*)::int from checkins where attendance_id = (select id from t_att2) and status = 'pending'), 0,
  'an answer at 17:30 does not schedule a check-in for 18:30');

select * from finish();
rollback;
