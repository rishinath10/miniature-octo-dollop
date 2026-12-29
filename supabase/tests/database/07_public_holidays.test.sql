-- Public holidays: everyone can read, only admins can change.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select no_plan();

delete from public.projects;
delete from auth.users;
insert into auth.users (id, email, aud, role, raw_app_meta_data, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000a2', 'md@test.local', 'authenticated', 'authenticated', '{"role":"admin"}', '{"full_name":"MD"}'),
  ('00000000-0000-0000-0000-0000000000b1', 's1@test.local', 'authenticated', 'authenticated', '{}', '{"full_name":"Staff One"}');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);
select ok((select count(*) from public_holidays where holiday_date = '2026-12-25') = 1, 'staff can see holidays');
select throws_ok($$ insert into public_holidays (holiday_date, name) values ('2027-01-01', 'New Year') $$, '42501', null, 'staff cannot add holidays');

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a2","role":"authenticated"}', true);
select lives_ok($$ insert into public_holidays (holiday_date, name) values ('2027-01-01', 'New Year''s Day') $$, 'admin can add a holiday');
select is((select created_by from public_holidays where holiday_date = '2027-01-01'), '00000000-0000-0000-0000-0000000000a2'::uuid, 'recorded as the admin');
delete from public_holidays where holiday_date = '2027-01-01';
select is((select count(*)::int from public_holidays where holiday_date = '2027-01-01'), 0, 'admin can remove a holiday');

reset role;
select * from finish();
rollback;
