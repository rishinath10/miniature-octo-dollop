-- Leave records and MC storage.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select no_plan();
delete from public.projects; delete from auth.users;
insert into auth.users (id, email, aud, role, raw_app_meta_data, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000a2', 'md@test.local', 'authenticated', 'authenticated', '{"role":"admin"}', '{"full_name":"MD"}'),
  ('00000000-0000-0000-0000-0000000000b1', 's1@test.local', 'authenticated', 'authenticated', '{}', '{"full_name":"Staff One"}'),
  ('00000000-0000-0000-0000-0000000000b2', 's2@test.local', 'authenticated', 'authenticated', '{}', '{"full_name":"Staff Two"}');
update settings set checkins_enabled = false, start_time = '09:00', late_grace_min = 5, work_days = '{1,2,3,4,5,6,7}';

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);
select lives_ok($$ select record_leave('annual', local_today() + 7, local_today() + 9, 'none', 'Family trip') $$, 'staff records own leave');
select lives_ok($$ select record_leave('sick', local_today(), local_today(), 'none', 'Fever', '00000000-0000-0000-0000-0000000000b1/mc1.jpg', 'mc.jpg') $$,
  'staff records sick leave today with an MC');
select throws_ok($$ select record_leave('annual', local_today() + 8, local_today() + 12) $$, 'P0001', null, 'overlapping leave is refused');
select throws_ok($$ select record_leave('annual', local_today() + 3, local_today() + 1) $$, 'P0001', null, 'end before start is refused');
select throws_ok($$ select record_leave('annual', local_today() + 20, local_today() + 21, 'am') $$, 'P0001', 'A half day must be a single day', 'half day must be one day');
select throws_ok($$ select record_leave('annual', local_today() + 30, local_today() + 30, 'none', '', null, null, '00000000-0000-0000-0000-0000000000b2') $$,
  '42501', null, 'staff cannot record leave for someone else');
select throws_ok($$ select record_leave('sick', local_today() + 40, local_today() + 40, 'none', '', '00000000-0000-0000-0000-0000000000b2/x.jpg') $$,
  'P0001', 'Invalid attachment', 'cannot attach a file from someone else''s folder');
select throws_ok($$ insert into leave_records (staff_id, type, start_date, end_date) values ('00000000-0000-0000-0000-0000000000b1', 'annual', local_today(), local_today()) $$,
  '42501', null, 'leave cannot be written directly');
select throws_ok($$ select clock_in() $$, 'P0001', null, 'no clock-in on a full day of leave');
select is((select count(*)::int from leave_records), 2, 'staff sees own leave');

-- MC storage policies
select lives_ok($$ insert into storage.objects (bucket_id, name, owner) values ('medical-certificates', '00000000-0000-0000-0000-0000000000b1/mc1.jpg', '00000000-0000-0000-0000-0000000000b1') $$,
  'staff uploads an MC into their own folder');
select throws_ok($$ insert into storage.objects (bucket_id, name, owner) values ('medical-certificates', '00000000-0000-0000-0000-0000000000b2/evil.jpg', '00000000-0000-0000-0000-0000000000b1') $$,
  '42501', null, 'staff cannot upload into someone else''s folder');

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b2","role":"authenticated"}', true);
select is((select count(*)::int from leave_records), 0, 'other staff cannot see the leave');
select is((select count(*)::int from storage.objects where bucket_id = 'medical-certificates'), 0, 'other staff cannot see the MC');
select throws_ok($$ select cancel_leave((select id from leave_records limit 1)) $$, 'P0001', null, 'cannot cancel someone else''s leave');

-- Admin
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a2","role":"authenticated"}', true);
select is((select count(*)::int from leave_records), 2, 'admin sees all leave');
select is((select count(*)::int from storage.objects where bucket_id = 'medical-certificates'), 1, 'admin can open MCs');
select is((select status from live_status() where staff_id = '00000000-0000-0000-0000-0000000000b1'), 'on_leave', 'dashboard shows On leave');
select is((select on_leave from live_status() where staff_id = '00000000-0000-0000-0000-0000000000b1'), 'sick', 'with the leave type');
select lives_ok($$ select record_leave('emergency', local_today() + 50, local_today() + 50, 'none', 'Car breakdown', null, null, '00000000-0000-0000-0000-0000000000b2') $$,
  'admin records leave for staff');
select throws_ok($$ select record_leave('annual', local_today() + 60, local_today() + 60, 'none', '', null, null, '00000000-0000-0000-0000-0000000000a2') $$,
  'P0001', 'Leave is recorded for staff only', 'admins have no leave records');

-- Staff cancels own leave; then can clock in.
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);
select is((cancel_leave((select id from leave_records where type = 'sick'))).status::text, 'cancelled', 'staff cancels own leave');
select lives_ok($$ select clock_in() $$, 'after cancelling, clock-in works');
select throws_ok($$ select record_leave('annual', local_today(), local_today()) $$, 'P0001', null, 'full-day leave today refused after clocking in');
select lives_ok($$ select record_leave('annual', local_today(), local_today(), 'pm', 'Dentist') $$, 'a half day today is fine after clocking in');
reset role;

-- Morning half day: not late
update attendance set work_date = local_today() + 100 where staff_id = '00000000-0000-0000-0000-0000000000b1';
insert into leave_records (staff_id, type, start_date, end_date, half_day) values ('00000000-0000-0000-0000-0000000000b2', 'annual', '2026-11-02', '2026-11-02', 'am');
select is((attendance_action('00000000-0000-0000-0000-0000000000b2', 'clock_in', 'app', '2026-11-02 13:30+08')).is_late, false, 'morning half day: afternoon clock-in is not late');

-- Past leave: only admins can cancel
insert into leave_records (id, staff_id, type, start_date, end_date) values ('30000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000b1', 'annual', '2026-10-01', '2026-10-02');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);
select throws_ok($$ select cancel_leave('30000000-0000-0000-0000-000000000001') $$, 'P0001', 'Past leave can only be changed by an admin', 'staff cannot cancel past leave');
reset role;
select * from finish();
rollback;
