-- DDS Team — attendance and check-ins are for staff only.
-- The super admin (owner) and admins (MD) manage the team; they don't clock in.

create or replace function public.attendance_staff_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (select role from public.profiles where id = new.staff_id) <> 'staff' then
    raise exception 'Only staff clock in. Admins and the super admin don''t use the attendance tracker.'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger attendance_staff_only before insert on public.attendance
  for each row execute function public.attendance_staff_only();

-- If an admin ever had an open day (before this rule), close it so nothing is scheduled.
do $$
declare v uuid;
begin
  for v in
    select a.id from public.attendance a join public.profiles p on p.id = a.staff_id
     where a.clock_out_at is null and p.role <> 'staff'
  loop
    perform public.auto_close_attendance(v);
  end loop;
end;
$$;
delete from public.checkins c using public.profiles p
 where p.id = c.staff_id and p.role <> 'staff' and c.status = 'pending';
