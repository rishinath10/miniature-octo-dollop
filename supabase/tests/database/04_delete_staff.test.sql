-- Deleting staff keeps their history.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select no_plan();
delete from public.projects; delete from auth.users;
insert into auth.users (id, email, aud, role, raw_app_meta_data, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000a1', 'su@test.local', 'authenticated', 'authenticated', '{"role":"super_admin"}', '{"full_name":"Super"}'),
  ('00000000-0000-0000-0000-0000000000a2', 'md@test.local', 'authenticated', 'authenticated', '{"role":"admin"}', '{"full_name":"MD"}'),
  ('00000000-0000-0000-0000-0000000000b1', 's1@test.local', 'authenticated', 'authenticated', '{}', '{"full_name":"Staff One"}');
update settings set checkins_enabled = false;
insert into projects (id, name) values ('10000000-0000-0000-0000-000000000001', 'P');
insert into tasks (id, project_id, title, assignee_id, status) values
  ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'Open task', '00000000-0000-0000-0000-0000000000b1', 'in_progress'),
  ('20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 'Done task', '00000000-0000-0000-0000-0000000000b1', 'done');
select attendance_action('00000000-0000-0000-0000-0000000000b1', 'clock_in', 'app', now() - interval '2 hours');
insert into task_activity (task_id, actor_id, type, note) values ('20000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000b1', 'note', 'my work');

select throws_ok($$ select finalize_staff_deletion('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a2', null) $$,
  '42501', null, 'an admin (not super admin) cannot delete staff');
select throws_ok($$ select finalize_staff_deletion('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000a1', null) $$,
  'P0001', 'You cannot delete yourself', 'super admin cannot delete themself');

-- The Edge Function scrubs the auth email first, then finalizes.
update auth.users set email = 'deleted+00000000-0000-0000-0000-0000000000b1@deleted.invalid' where id = '00000000-0000-0000-0000-0000000000b1';
select lives_ok($$ select finalize_staff_deletion('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a1', 's1@test.local') $$, 'super admin deletes staff');
select results_eq($$ select is_active, deleted_at is not null, email from profiles where id = '00000000-0000-0000-0000-0000000000b1' $$,
  $$ values (false, true, 's1@test.local') $$, 'profile kept, marked deleted, original email kept for the record');
select is((select assignee_id from tasks where id = '20000000-0000-0000-0000-000000000001'), null, 'open task unassigned');
select is((select assignee_id from tasks where id = '20000000-0000-0000-0000-000000000002'), '00000000-0000-0000-0000-0000000000b1'::uuid, 'finished task keeps who did it');
select is((select count(*)::int from attendance where staff_id = '00000000-0000-0000-0000-0000000000b1' and clock_out_at is not null), 1, 'attendance kept and closed');
select is((select count(*)::int from task_activity where actor_id = '00000000-0000-0000-0000-0000000000b1'), 1, 'their activity history is kept');
select is((select actor_id from task_activity where task_id = '20000000-0000-0000-0000-000000000001' and type = 'assigned' and to_value is null),
  '00000000-0000-0000-0000-0000000000a1'::uuid, 'unassignment logged as the super admin');
select throws_ok($$ update profiles set is_active = true where id = '00000000-0000-0000-0000-0000000000b1' $$,
  'P0001', null, 'a deleted account cannot be reactivated');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a2","role":"authenticated"}', true);
select is((select deleted from people() where id = '00000000-0000-0000-0000-0000000000b1'), true, 'name still available for history, flagged deleted');
select throws_ok($$ select finalize_staff_deletion('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000a1', null) $$,
  '42501', null, 'clients cannot call the internal delete function');
reset role;
select * from finish();
rollback;
