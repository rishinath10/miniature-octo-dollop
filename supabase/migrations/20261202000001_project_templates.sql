-- DDS Team — project templates.
-- An admin picks a template, names the project, chooses who does the work and a start date;
-- the project is created with all its tasks, priorities, checklists and due dates.

create table public.project_templates (
  id           uuid primary key default gen_random_uuid(),
  name         text not null check (length(trim(name)) > 0),
  description  text not null default '',
  color        text not null default '#C8973F' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  created_by   uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create trigger project_templates_updated_at before update on public.project_templates
  for each row execute function public.set_updated_at();

create table public.template_tasks (
  id               uuid primary key default gen_random_uuid(),
  template_id      uuid not null references public.project_templates (id) on delete cascade,
  title            text not null check (length(trim(title)) > 0),
  description      text not null default '',
  priority         public.task_priority not null default 'normal',
  due_offset_days  int check (due_offset_days between 0 and 730),   -- days after the start date; null = no due date
  recurrence       public.recurrence_rule not null default 'none',
  checklist        text[] not null default '{}',
  position         double precision not null default 0,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint template_tasks_recurring_needs_due check (recurrence = 'none' or due_offset_days is not null)
);
create index template_tasks_template_idx on public.template_tasks (template_id, position);
create trigger template_tasks_updated_at before update on public.template_tasks
  for each row execute function public.set_updated_at();

-- Admins manage templates; staff don't need them.
alter table public.project_templates enable row level security;
alter table public.template_tasks enable row level security;
revoke all on public.project_templates, public.template_tasks from anon;
create policy project_templates_admin on public.project_templates for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy template_tasks_admin on public.template_tasks for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- Creates a project (and its tasks and checklists) from a template. Returns the project id.
create or replace function public.create_project_from_template(
  p_template  uuid,
  p_name      text,
  p_assignee  uuid,
  p_start     date
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  t        public.project_templates;
  tt       public.template_tasks;
  v_proj   uuid;
  v_task   uuid;
  v_item   text;
  i        int;
  v_actor  uuid := auth.uid();
begin
  if not public.is_admin() then
    raise exception 'Only admins can create projects' using errcode = '42501';
  end if;
  select * into t from public.project_templates where id = p_template;
  if not found then
    raise exception 'Template not found' using errcode = 'P0001';
  end if;
  if length(trim(coalesce(p_name, ''))) = 0 then
    raise exception 'Give the project a name' using errcode = 'P0001';
  end if;
  if p_assignee is not null and not exists (select 1 from public.profiles where id = p_assignee and is_active) then
    raise exception 'That person is not an active user' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.template_tasks where template_id = p_template) then
    raise exception 'This template has no tasks yet' using errcode = 'P0001';
  end if;

  insert into public.projects (name, description, owner_id, color)
  values (trim(p_name), t.description, v_actor, t.color)
  returning id into v_proj;

  for tt in select * from public.template_tasks where template_id = p_template order by position, created_at loop
    insert into public.tasks (project_id, title, description, assignee_id, priority, due_date, recurrence, created_by)
    values (v_proj, tt.title, tt.description, p_assignee, tt.priority,
            case when tt.due_offset_days is null then null else coalesce(p_start, public.local_today()) + tt.due_offset_days end,
            tt.recurrence, v_actor)
    returning id into v_task;
    i := 0;
    foreach v_item in array tt.checklist loop
      if length(trim(v_item)) > 0 then
        i := i + 1;
        insert into public.checklist_items (task_id, text, position) values (v_task, trim(v_item), i);
      end if;
    end loop;
  end loop;

  return v_proj;
end;
$$;

-- Saves an existing project's tasks as a new template (due dates become offsets from the
-- earliest due date, so the spacing is kept).
create or replace function public.save_project_as_template(p_project uuid, p_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  p       public.projects;
  v_tpl   uuid;
  v_base  date;
begin
  if not public.is_admin() then
    raise exception 'Only admins can create templates' using errcode = '42501';
  end if;
  select * into p from public.projects where id = p_project;
  if not found then
    raise exception 'Project not found' using errcode = 'P0001';
  end if;
  select min(due_date) into v_base from public.tasks where project_id = p_project and recurrence_parent_id is null;

  insert into public.project_templates (name, description, color)
  values (coalesce(nullif(trim(p_name), ''), p.name), p.description, p.color)
  returning id into v_tpl;

  insert into public.template_tasks (template_id, title, description, priority, due_offset_days, recurrence, checklist, position)
  select v_tpl, t.title, t.description, t.priority,
         case when t.due_date is null then null else least(greatest(t.due_date - v_base, 0), 730) end,
         case when t.due_date is null then 'none' else t.recurrence end,
         coalesce((select array_agg(c.text order by c.position) from public.checklist_items c where c.task_id = t.id), '{}'),
         row_number() over (order by t.due_date nulls last, t.position)
    from public.tasks t
   where t.project_id = p_project and t.recurrence_parent_id is null;

  return v_tpl;
end;
$$;

revoke execute on function public.create_project_from_template(uuid, text, uuid, date) from public, anon;
revoke execute on function public.save_project_as_template(uuid, text) from public, anon;
grant execute on function public.create_project_from_template(uuid, text, uuid, date) to authenticated;
grant execute on function public.save_project_as_template(uuid, text) to authenticated;

-- ===========================================================================
-- Starter templates (admins can edit or delete them in the app)
-- ===========================================================================
insert into public.project_templates (id, name, description, color) values
  ('7e000000-0000-4000-8000-000000000001', 'Vessel / client job',
   'Admin for one client job, from enquiry to payment: job file, quotation, PO, crew and logistics, documents, reporting, invoicing and close-out.', '#0E2240'),
  ('7e000000-0000-4000-8000-000000000002', 'Monthly finance close',
   'Month-end routine: supplier invoices, payments, customer collections, payroll inputs, reconciliations and the report to the MD. Start date = 1st of the month.', '#2563EB'),
  ('7e000000-0000-4000-8000-000000000003', 'New staff onboarding',
   'Everything for a new hire: documents, contract, statutory registrations, PDPA notice, accounts, PPE, induction and probation review. Start date = first working day.', '#059669'),
  ('7e000000-0000-4000-8000-000000000004', 'Office & compliance renewals',
   'Yearly company renewals and filings: SSM, licences, insurance, vendor registrations, tenancy, fire safety, audit and tax. Adjust due dates to DDS''s actual expiry dates.', '#C8973F')
on conflict (id) do nothing;

insert into public.template_tasks (template_id, position, title, description, priority, due_offset_days, recurrence, checklist) values
-- Vessel / client job
('7e000000-0000-4000-8000-000000000001', 1, 'Register job and open job file', 'Create the job record and folder before any work starts.', 'high', 0, 'none',
  array['Client enquiry / LOI / PO received', 'Job number assigned', 'Job folder created in Google Drive and shared with MD', 'Client contact person and billing details recorded']),
('7e000000-0000-4000-8000-000000000001', 2, 'Prepare and send quotation', 'Confirm scope with operations, price it, get MD approval, send.', 'high', 1, 'none',
  array['Scope of work confirmed with operations', 'Rates and third-party costs checked', 'MD approved quotation', 'Quotation sent to client (link in update)']),
('7e000000-0000-4000-8000-000000000001', 3, 'Follow up client acceptance / PO', 'Chase the client until a signed PO or acceptance is received.', 'high', 4, 'none',
  array['Follow-up email or call made', 'Signed PO / acceptance received', 'PO number recorded in job file']),
('7e000000-0000-4000-8000-000000000001', 4, 'Arrange crew and logistics', 'Book everything the team needs to mobilise.', 'high', 6, 'none',
  array['Crew list confirmed by operations', 'Flights / transport booked', 'Accommodation booked', 'Port / site passes applied', 'Travel insurance and PPE confirmed']),
('7e000000-0000-4000-8000-000000000001', 5, 'Collect certificates and job documents', 'Make sure every person and document needed on site is valid.', 'normal', 7, 'none',
  array['Crew certificates valid for the job period', 'Medical certificates valid', 'Permit to work / site documents received', 'Risk assessment / JSA filed', 'Vessel or site details recorded']),
('7e000000-0000-4000-8000-000000000001', 6, 'Send weekly progress update to client', 'Short status update while the job is running. Mark Done each week; the next one is created automatically. Set Repeat to "Does not repeat" when the job ends.', 'normal', 10, 'weekly',
  array['Progress summary from site', 'Update sent to client', 'Copy saved in job folder']),
('7e000000-0000-4000-8000-000000000001', 7, 'Collect service report and timesheets', 'Get signed paperwork from site at completion.', 'high', 21, 'none',
  array['Service report received', 'Timesheets signed by client representative', 'Photos / records saved in job folder']),
('7e000000-0000-4000-8000-000000000001', 8, 'Raise invoice', 'Invoice according to the PO and signed timesheets.', 'high', 23, 'none',
  array['Amounts match PO and timesheets', 'Supporting documents attached', 'Invoice sent to client', 'Invoice logged for follow-up']),
('7e000000-0000-4000-8000-000000000001', 9, 'Follow up payment', 'Chase payment when the invoice is due.', 'normal', 53, 'none',
  array['Reminder sent on due date', 'Payment received and recorded', 'Receipt / remittance filed']),
('7e000000-0000-4000-8000-000000000001', 10, 'Close out job file', 'Everything filed and the job closed.', 'low', 60, 'none',
  array['All documents in job folder', 'Costs vs quotation checked', 'Lessons / client feedback noted', 'Project set to Completed']),
-- Monthly finance close
('7e000000-0000-4000-8000-000000000002', 1, 'Collect and record supplier invoices', 'Gather all supplier invoices received for the month.', 'normal', 2, 'none',
  array['Email inbox and post checked', 'Invoices saved to finance folder', 'Invoices entered in the accounts list']),
('7e000000-0000-4000-8000-000000000002', 2, 'Match invoices to POs and delivery orders', 'Check each invoice before it is approved for payment.', 'normal', 4, 'none',
  array['Each invoice matched to PO / DO', 'Discrepancies queried with supplier', 'Approved invoices marked']),
('7e000000-0000-4000-8000-000000000002', 3, 'Prepare payment list for MD approval', 'List of supplier payments due this month.', 'high', 6, 'none',
  array['Payment list prepared with due dates', 'Cash position checked', 'MD approval received']),
('7e000000-0000-4000-8000-000000000002', 4, 'Process payments and send remittances', 'Pay approved invoices and notify suppliers.', 'high', 9, 'none',
  array['Payments made in online banking', 'Remittance advice sent', 'Payments recorded']),
('7e000000-0000-4000-8000-000000000002', 5, 'Chase overdue customer payments', 'Follow up all customer invoices past their due date.', 'high', 10, 'none',
  array['Ageing list reviewed', 'Reminders sent to customers', 'Promised payment dates noted for MD']),
('7e000000-0000-4000-8000-000000000002', 6, 'Prepare payroll inputs', 'Attendance, overtime, claims and changes for payroll.', 'high', 18, 'none',
  array['Attendance exported from DDS Team', 'Overtime and allowances confirmed', 'Staff claims checked with receipts', 'New joiners / leavers / salary changes noted', 'Inputs sent for payroll processing']),
('7e000000-0000-4000-8000-000000000002', 7, 'Statutory payments (EPF, SOCSO, EIS, PCB)', 'Monthly contributions and tax deductions, paid before the 15th of the following month.', 'urgent', 24, 'none',
  array['Contribution amounts checked', 'Payments submitted', 'Receipts saved']),
('7e000000-0000-4000-8000-000000000002', 8, 'Bank reconciliation', 'Reconcile all bank accounts for the month.', 'normal', 26, 'none',
  array['Bank statements downloaded', 'All transactions matched', 'Differences explained']),
('7e000000-0000-4000-8000-000000000002', 9, 'Petty cash reconciliation', 'Count and reconcile petty cash.', 'low', 26, 'none',
  array['Cash counted', 'Receipts matched', 'Top-up requested if needed']),
('7e000000-0000-4000-8000-000000000002', 10, 'Month-end summary to MD', 'Short summary: cash, payables, receivables, issues.', 'high', 28, 'none',
  array['Summary prepared', 'Sent to MD (link in update)']),
-- New staff onboarding
('7e000000-0000-4000-8000-000000000003', 1, 'Collect personal documents', 'Gather everything needed for HR and payroll records.', 'high', 0, 'none',
  array['Copy of IC / passport', 'Bank account details', 'EPF, SOCSO, EIS and income tax numbers', 'Emergency contact', 'Qualification and training certificates', 'Photo']),
('7e000000-0000-4000-8000-000000000003', 2, 'Employment contract signed', 'Prepare the offer / contract and get it signed by both sides.', 'high', 1, 'none',
  array['Contract prepared', 'Signed by MD', 'Signed by staff member', 'Copy filed']),
('7e000000-0000-4000-8000-000000000003', 3, 'PDPA and staff monitoring notice signed', 'Must be signed before the person starts using DDS Team.', 'urgent', 1, 'none',
  array['PDPA consent signed', 'Staff monitoring notice (DDS Team check-ins) signed', 'Copies filed']),
('7e000000-0000-4000-8000-000000000003', 4, 'Set up accounts and access', 'Give the new person the tools they need.', 'high', 2, 'none',
  array['Company email created', 'DDS Team account created (Staff page)', 'Google Drive folders shared', 'Shown how to install DDS Team and turn on reminders', 'Added to team chat groups']),
('7e000000-0000-4000-8000-000000000003', 5, 'Statutory registrations (EPF, SOCSO, EIS, LHDN)', 'Register the new employee with each agency.', 'high', 5, 'none',
  array['EPF', 'SOCSO', 'EIS', 'LHDN (PCB)']),
('7e000000-0000-4000-8000-000000000003', 6, 'Issue equipment and PPE', 'Laptop, phone, PPE and anything else needed.', 'normal', 3, 'none',
  array['Equipment issued and recorded', 'PPE issued (if site work)', 'Asset form signed']),
('7e000000-0000-4000-8000-000000000003', 7, 'Induction and safety briefing', 'Company introduction, policies and safety.', 'normal', 5, 'none',
  array['Company policies briefed', 'HSE induction done', 'Training / certificate gaps noted']),
('7e000000-0000-4000-8000-000000000003', 8, 'Probation review', 'Review performance before probation ends.', 'normal', 85, 'none',
  array['Feedback collected', 'Review meeting held with MD', 'Confirmation letter or extension issued']),
-- Office & compliance renewals
('7e000000-0000-4000-8000-000000000004', 1, 'SSM annual return', 'Annual return to SSM via the company secretary.', 'high', 30, 'none',
  array['Company secretary reminded', 'Documents provided', 'Return lodged and receipt filed']),
('7e000000-0000-4000-8000-000000000004', 2, 'Business premises licence renewal (MBPP)', 'Renew the local council licence for the Penang office.', 'high', 30, 'none',
  array['Renewal notice / expiry date checked', 'Payment made', 'New licence displayed and copy filed']),
('7e000000-0000-4000-8000-000000000004', 3, 'Company insurance renewals', 'Fire, public liability, group medical / personal accident, workmen''s compensation as applicable.', 'high', 45, 'none',
  array['Policies and expiry dates listed', 'Quotes compared', 'Renewed and policies filed']),
('7e000000-0000-4000-8000-000000000004', 4, 'Oil & gas vendor licence and registrations', 'Keep client vendor registrations (e.g. PETRONAS licence, client vendor portals) current.', 'urgent', 60, 'none',
  array['Expiry dates listed for each registration', 'Supporting documents updated', 'Renewal submitted', 'Approval received and filed']),
('7e000000-0000-4000-8000-000000000004', 5, 'Office tenancy and utilities', 'Tenancy renewal and utility accounts.', 'normal', 60, 'none',
  array['Tenancy expiry checked', 'Renewal agreed and signed', 'Utilities accounts up to date']),
('7e000000-0000-4000-8000-000000000004', 6, 'Fire extinguisher and safety equipment service', 'Annual service of fire safety equipment.', 'normal', 90, 'none',
  array['Service booked', 'Tags updated', 'First aid kit restocked']),
('7e000000-0000-4000-8000-000000000004', 7, 'Audit and tax filing coordination', 'Support the auditor and tax agent for the financial year.', 'high', 120, 'none',
  array['Documents requested by auditor provided', 'Audit queries answered', 'Form C / tax filing confirmed by tax agent']),
('7e000000-0000-4000-8000-000000000004', 8, 'Monthly office supplies check', 'Check and order office supplies.', 'low', 7, 'monthly',
  array['Stock checked', 'Order placed if needed'])
on conflict do nothing;
