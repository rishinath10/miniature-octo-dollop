-- Public holidays: used by the monthly HR report (a holiday is not a working day,
-- so nobody is counted absent on it). Admins add and remove them on the Reports page.
create table public.public_holidays (
  holiday_date date primary key,
  name         text not null check (length(trim(name)) between 1 and 100),
  created_by   uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at   timestamptz not null default now()
);

alter table public.public_holidays enable row level security;
create policy holidays_select on public.public_holidays for select to authenticated using (public.is_active_user());
create policy holidays_insert on public.public_holidays for insert to authenticated with check (public.is_admin());
create policy holidays_update on public.public_holidays for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy holidays_delete on public.public_holidays for delete to authenticated using (public.is_admin());
grant select, insert, update, delete on public.public_holidays to authenticated;

insert into public.public_holidays (holiday_date, name, created_by) values
  ('2026-12-25', 'Christmas Day', null)
on conflict do nothing;
