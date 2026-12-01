-- Hourly check-ins, task updates and seen markers.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select no_plan();

delete from public.projects;
delete from auth.users;

insert into auth.users (id, email, aud, role, raw_app_meta_data, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000a2', 'md@test.local', 'authenticated', 'authenticated', '{"role":"admin"}', '{"full_name":"MD"}'),
  ('00000000-0000-0000-0000-0000000000b1', 's1@test.local', 'authenticated', 'authenticated', '{}', '{"full_name":"Staff One"}'),
  ('00000000-0000-0000-0000-0000000000b2', 's2@test.local', 'authenticated', 'authenticated', '{}', '{"full_name":"Staff Two"}');
update settings set start_time = '09:00', end_time = '17:00', late_grace_min = 5, work_days = '{1,2,3,4,5}',
  timezone = 'Asia/Kuala_Lumpur', checkins_enabled = true, checkin_interval_min = 60, checkin_grace_min = 10,
  checkin_note_required = false;

insert into projects (id, name) values ('10000000-0000-0000-0000-000000000001', 'P');
insert into tasks (id, project_id, title, assignee_id) values
  ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'Task A', '00000000-0000-0000-0000-0000000000b1'),
  ('20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 'Task B', '00000000-0000-0000-0000-0000000000b1'),
  ('20000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000001', 'Other person''s', '00000000-0000-0000-0000-0000000000b2');

-- Day: Mon 2 Nov 2026. Clock in 09:05.
create temp table t_att as select (attendance_action('00000000-0000-0000-0000-0000000000b1', 'clock_in', 'app', '2026-11-02 09:05+08')).id;
select sync_checkins((select id from t_att), '2026-11-02 09:06+08');
select results_eq($$ select due_at, status::text from checkins order by due_at $$,
  $$ values ('2026-11-02 10:05+08'::timestamptz, 'pending') $$, 'first check-in is due one hour after clock-in');

-- Answer on time at 10:08 (inside the 10-minute grace).
select is((submit_checkin_as('00000000-0000-0000-0000-0000000000b1', 'still', '20000000-0000-0000-0000-000000000001', null, null, 'app', '2026-11-02 10:08+08')).status::text,
  'on_time', 'answering within grace counts as on time');
select is((select status::text from tasks where id = '20000000-0000-0000-0000-000000000001'), 'in_progress', '"still" marks the task in progress');
select is((select due_at from checkins where answered_at is null), '2026-11-02 11:08+08'::timestamptz, 'next one is due an hour after the answer');
select is((select note from task_activity where task_id = '20000000-0000-0000-0000-000000000001' and type = 'note' order by created_at desc limit 1),
  'Hourly check-in: still working on this', 'the answer is logged on the task timeline');
select is((select actor_id from task_activity where task_id = '20000000-0000-0000-0000-000000000001' and type = 'note' limit 1),
  '00000000-0000-0000-0000-0000000000b1'::uuid, 'logged as the staff member');

-- Ignore it: at 11:19 it is missed; by 12:20 the next one is missed too.
select sync_checkins((select id from t_att), '2026-11-02 11:19+08');
select is((select status::text from checkins where due_at = '2026-11-02 11:08+08'), 'missed', 'unanswered after grace = missed');
select is((select due_at from checkins where status = 'pending'), '2026-11-02 12:08+08'::timestamptz, 'the next one is scheduled an hour later');
select sync_checkins((select id from t_att), '2026-11-02 12:20+08');
select is((select count(*)::int from checkins where status = 'missed'), 2, 'each unanswered hour counts as missed');

-- Answer late at 12:25 with a link: the latest missed one becomes late.
select is((submit_checkin_as('00000000-0000-0000-0000-0000000000b1', 'finished', '20000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000002',
   'Done, file: https://drive.google.com/file/d/abc/view', 'app', '2026-11-02 12:25+08')).status::text, 'late', 'answering after a miss counts as late');
select is((select count(*)::int from checkins where status = 'missed'), 1, 'only the answered slot changes');
select results_eq($$ select title, status::text from tasks where assignee_id = '00000000-0000-0000-0000-0000000000b1' order by title $$,
  $$ values ('Task A', 'done'), ('Task B', 'in_progress') $$, '"finished" completes the task and starts the next');
select ok((select bool_or(note like '%https://drive.google.com/file/d/abc/view') from task_activity where task_id = '20000000-0000-0000-0000-000000000001' and type = 'note'),
  'the note with the link is on the task');

-- Lunch pauses the schedule; it restarts from the end of lunch.
select attendance_action('00000000-0000-0000-0000-0000000000b1', 'start_lunch', 'app', '2026-11-02 13:00+08');
select sync_checkins((select id from t_att), '2026-11-02 13:00+08');
select is((select count(*)::int from checkins where status = 'pending'), 0, 'nothing is due during lunch');
select throws_ok($$ select submit_checkin_as('00000000-0000-0000-0000-0000000000b1', 'still', '20000000-0000-0000-0000-000000000002', null, null, 'app', '2026-11-02 13:30+08') $$,
  'P0001', 'End your lunch first', 'cannot check in during lunch');
select attendance_action('00000000-0000-0000-0000-0000000000b1', 'end_lunch', 'app', '2026-11-02 13:40+08');
select sync_checkins((select id from t_att), '2026-11-02 13:41+08');
select is((select due_at from checkins where status = 'pending'), '2026-11-02 14:40+08'::timestamptz, 'after lunch the next is due an hour after lunch ended');

-- Validation.
select throws_ok($$ select submit_checkin_as('00000000-0000-0000-0000-0000000000b1', 'blocked', '20000000-0000-0000-0000-000000000002', null, '  ', 'app', '2026-11-02 14:00+08') $$,
  'P0001', 'Please add a short note', '"blocked" needs a note');
select throws_ok($$ select submit_checkin_as('00000000-0000-0000-0000-0000000000b1', 'still', '20000000-0000-0000-0000-000000000003', null, null, 'app', '2026-11-02 14:00+08') $$,
  'P0001', 'That task is not assigned to you', 'cannot check in on someone else''s task');
select throws_ok($$ select submit_checkin_as('00000000-0000-0000-0000-0000000000b1', 'switched', null, null, null, 'app', '2026-11-02 14:00+08') $$,
  'P0001', 'Choose the task you switched to', '"switched" needs the new task');
update settings set checkin_note_required = true;
select throws_ok($$ select submit_checkin_as('00000000-0000-0000-0000-0000000000b1', 'still', '20000000-0000-0000-0000-000000000002', null, null, 'app', '2026-11-02 14:00+08') $$,
  'P0001', 'Please add a short note about your progress', 'setting can require a note on "still"');
update settings set checkin_note_required = false;

-- Answering early (14:00 for the 14:40 slot) is on time and resets the hour.
select is((submit_checkin_as('00000000-0000-0000-0000-0000000000b1', 'blocked', '20000000-0000-0000-0000-000000000002', null, 'Waiting for client signature', 'app', '2026-11-02 14:00+08')).status::text,
  'on_time', 'an early answer is on time');
select is((select status::text from tasks where id = '20000000-0000-0000-0000-000000000002'), 'waiting_client', '"blocked" moves the task to waiting on client');
select is((select due_at from checkins where status = 'pending'), '2026-11-02 15:00+08'::timestamptz, 'the hour restarts from the early answer');

-- Clock-out requires the end-of-day check-in.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);
select throws_ok($$ select clock_out() $$, 'P0001', 'Post your end-of-day check-in to clock out', 'plain clock-out is refused while check-ins are on');
select throws_ok($$ select submit_checkin_as('00000000-0000-0000-0000-0000000000b1', 'still', null, null, null) $$, '42501', null, 'staff cannot call the internal check-in function');
select throws_ok($$ insert into checkins (staff_id, attendance_id, due_at) select '00000000-0000-0000-0000-0000000000b1', id, now() from t_att $$, '42501', null, 'staff cannot write check-ins directly');
select is((select count(*)::int from checkins), 5, 'staff can read their own check-ins');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b2","role":"authenticated"}', true);
select is((select count(*)::int from checkins), 0, 'staff cannot see other people''s check-ins');
reset role;

select throws_ok($$ select submit_checkin_as('00000000-0000-0000-0000-0000000000b1', 'final', null, null, '', 'app', '2026-11-02 17:02+08') $$,
  'P0001', 'Please add a short note', 'the end-of-day check-in needs a summary');
select lives_ok($$ select submit_checkin_as('00000000-0000-0000-0000-0000000000b1', 'final', '20000000-0000-0000-0000-000000000002', null, 'Chased client, still waiting', 'app', '2026-11-02 17:02+08') $$,
  'end-of-day check-in works');
select results_eq($$ select clock_out_at from attendance where id = (select id from t_att) $$, $$ values ('2026-11-02 17:02+08'::timestamptz) $$,
  'end-of-day check-in clocks out');
select is((select count(*)::int from checkins where status = 'pending'), 0, 'nothing is due after clock-out');
select results_eq($$ select status::text, kind::text from checkins where answered_at is not null order by due_at desc limit 1 $$,
  $$ values ('on_time', 'final') $$, 'the 17:00 slot is answered by the end-of-day check-in');
select is((select count(*)::int from checkins where status = 'missed' and due_at > '2026-11-02 14:30+08'), 2,
  'the two silent afternoon hours are recorded as missed');

-- Admin sees the day in live status.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a2","role":"authenticated"}', true);
select is((select count(*)::int from checkins), 7, 'admin sees all check-ins');
reset role;

-- Turned off: clock-out works normally and nothing is scheduled.
update settings set checkins_enabled = false;
select attendance_action('00000000-0000-0000-0000-0000000000b2', 'clock_in', 'app', '2026-11-02 09:00+08');
select is((select count(*)::int from checkins where staff_id = '00000000-0000-0000-0000-0000000000b2'), 0, 'no check-ins when switched off');
update attendance set clock_in_at = now() - interval '1 hour', work_date = local_today() where staff_id = '00000000-0000-0000-0000-0000000000b2';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b2","role":"authenticated"}', true);
select lives_ok($$ select clock_out() $$, 'plain clock-out works when check-ins are off');

-- Seen markers and note stats.
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a2","role":"authenticated"}', true);
select is((select notes from task_note_stats() where task_id = '20000000-0000-0000-0000-000000000001'), 2, 'note count per task');
select is((select seen_at from task_note_stats() where task_id = '20000000-0000-0000-0000-000000000001'), null, 'not seen yet');
select lives_ok($$ select mark_task_seen('20000000-0000-0000-0000-000000000001') $$, 'admin marks a task seen');
select isnt((select seen_at from task_note_stats() where task_id = '20000000-0000-0000-0000-000000000001'), null, 'seen time recorded');
select throws_ok($$ insert into task_views (user_id, task_id) values ('00000000-0000-0000-0000-0000000000b1', '20000000-0000-0000-0000-000000000001') $$,
  '42501', null, 'cannot write someone else''s seen marker');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b2","role":"authenticated"}', true);
select is((select count(*)::int from task_note_stats()), 0, 'staff only get stats for their own tasks');
select throws_ok($$ insert into push_subscriptions (user_id, endpoint, p256dh, auth) values ('00000000-0000-0000-0000-0000000000b1', 'https://x', 'k', 'a') $$,
  '42501', null, 'cannot register push for someone else');
select lives_ok($$ insert into push_subscriptions (user_id, endpoint, p256dh, auth) values ('00000000-0000-0000-0000-0000000000b2', 'https://push.example/1', 'k', 'a') $$,
  'can register own device for reminders');
reset role;

select * from finish();
rollback;
