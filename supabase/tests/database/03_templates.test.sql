-- Project templates.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select no_plan();

delete from public.projects;
delete from auth.users;
insert into auth.users (id, email, aud, role, raw_app_meta_data, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000a2', 'md@test.local', 'authenticated', 'authenticated', '{"role":"admin"}', '{"full_name":"MD"}'),
  ('00000000-0000-0000-0000-0000000000b1', 's1@test.local', 'authenticated', 'authenticated', '{}', '{"full_name":"Staff One"}');

select is((select count(*)::int from project_templates where id::text like '7e000000-%'), 4, 'four starter templates are installed');
select ok((select count(*) from template_tasks where template_id = '7e000000-0000-4000-8000-000000000001') >= 8, 'starter templates have tasks');

-- Staff can't see or use templates.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);
select is((select count(*)::int from project_templates), 0, 'staff cannot see templates');
select throws_ok($$ select create_project_from_template('7e000000-0000-4000-8000-000000000002', 'x', null, '2026-12-01') $$,
  '42501', 'Only admins can create projects', 'staff cannot create projects from templates');

-- Admin creates a project.
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a2","role":"authenticated"}', true);
create temp table t_proj as select create_project_from_template('7e000000-0000-4000-8000-000000000002', 'Finance close - December 2026',
  '00000000-0000-0000-0000-0000000000b1', '2026-12-01') as id;
select is((select name from projects where id = (select id from t_proj)), 'Finance close - December 2026', 'project created with the given name');
select is((select count(*)::int from tasks where project_id = (select id from t_proj)),
  (select count(*)::int from template_tasks where template_id = '7e000000-0000-4000-8000-000000000002'), 'every template task is created');
select is((select count(*)::int from tasks where project_id = (select id from t_proj) and assignee_id = '00000000-0000-0000-0000-0000000000b1'),
  (select count(*)::int from tasks where project_id = (select id from t_proj)), 'all tasks assigned to the chosen person');
select is((select due_date from tasks where project_id = (select id from t_proj) and title like 'Statutory payments%'), '2026-12-25'::date,
  'due date = start date + offset');
select is((select priority::text from tasks where project_id = (select id from t_proj) and title like 'Statutory payments%'), 'urgent', 'priority copied');
select is((select count(*)::int from checklist_items c join tasks t on t.id = c.task_id where t.project_id = (select id from t_proj) and t.title = 'Prepare payroll inputs'), 5,
  'checklist copied');
select is((select count(*)::int from task_activity a join tasks t on t.id = a.task_id where t.project_id = (select id from t_proj) and a.type = 'created' and a.actor_id = '00000000-0000-0000-0000-0000000000a2'),
  (select count(*)::int from tasks where project_id = (select id from t_proj)), 'creation is logged with the admin as actor');
select throws_ok($$ select create_project_from_template('7e000000-0000-4000-8000-000000000002', '  ', null, null) $$, 'P0001', 'Give the project a name', 'name required');

-- Recurring task in a template keeps recurring.
create temp table t_proj2 as select create_project_from_template('7e000000-0000-4000-8000-000000000004', 'Compliance 2027', null, '2027-01-01') as id;
select results_eq($$ select recurrence::text, due_date from tasks where project_id = (select id from t_proj2) and title like 'Monthly office%' $$,
  $$ values ('monthly', '2027-01-08'::date) $$, 'recurring template task is recurring with its first due date');
select is((select count(*)::int from tasks where project_id = (select id from t_proj2) and assignee_id is null), 8, 'unassigned when no one is chosen');

-- Save a project as a template and use it again.
create temp table t_tpl as select save_project_as_template((select id from t_proj), 'My finance template') as id;
select is((select count(*)::int from template_tasks where template_id = (select id from t_tpl)), 10, 'project saved as template with all tasks');
select is((select due_offset_days from template_tasks where template_id = (select id from t_tpl) and title like 'Statutory payments%'), 22,
  'offsets keep the spacing from the earliest due date');
select is((select cardinality(checklist) from template_tasks where template_id = (select id from t_tpl) and title = 'Prepare payroll inputs'), 5, 'checklists saved into the template');

-- Admin can edit templates.
select lives_ok($$ update template_tasks set title = 'Renamed' where template_id = (select id from t_tpl) and position = 1 $$, 'admin edits template tasks');
select lives_ok($$ delete from project_templates where id = (select id from t_tpl) $$, 'admin deletes a template');
reset role;

select * from finish();
rollback;
