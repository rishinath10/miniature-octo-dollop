-- DDS Team — deleting a staff member (super admin).
-- The login is removed for good, but the person's attendance, check-ins and task history stay
-- under their name for HR / PDPA records. Their unfinished tasks become unassigned.
-- (The auth account itself is scrubbed and banned by the admin-users Edge Function.)

alter table public.profiles add column deleted_at timestamptz;

-- Called by the admin-users Edge Function (service role) after the login has been removed.
create or replace function public.finalize_staff_deletion(p_user uuid, p_actor uuid, p_email text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_att uuid;
begin
  if not exists (select 1 from public.profiles where id = p_actor and role = 'super_admin' and is_active) then
    raise exception 'Only the super admin can delete staff' using errcode = '42501';
  end if;
  if p_user = p_actor then
    raise exception 'You cannot delete yourself' using errcode = 'P0001';
  end if;

  -- Close any open attendance so it doesn't linger.
  for v_att in select id from public.attendance where staff_id = p_user and clock_out_at is null loop
    perform public.auto_close_attendance(v_att);
  end loop;
  delete from public.checkins where staff_id = p_user and status = 'pending';

  -- Unfinished tasks go back to the pool (logged as the super admin).
  perform set_config('app.actor_id', p_actor::text, true);
  update public.tasks set assignee_id = null where assignee_id = p_user and status <> 'done';
  update public.subtasks set assignee_id = null where assignee_id = p_user;
  perform set_config('app.actor_id', '', true);

  delete from public.push_subscriptions where user_id = p_user;
  delete from public.task_views where user_id = p_user;

  -- Keep the profile (and so all history) with the original email for the record.
  -- is_active = false also triggers the "last active super admin" guard if needed.
  update public.profiles
     set is_active = false,
         deleted_at = now(),
         email = coalesce(p_email, email),
         must_change_password = false,
         telegram_chat_id = null,
         telegram_link_code = null
   where id = p_user;
end;
$$;

revoke execute on function public.finalize_staff_deletion(uuid, uuid, text) from public, anon, authenticated;

-- Keep the display email when the auth email is scrubbed for a deleted account.
create or replace function public.handle_user_email_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.email is distinct from old.email
     and not exists (select 1 from public.profiles where id = new.id and deleted_at is not null)
     and coalesce(new.email, '') not like 'deleted+%@deleted.invalid' then
    update public.profiles set email = coalesce(new.email, '') where id = new.id;
  end if;
  return new;
end;
$$;

-- Deleted people never come back through a normal update.
create or replace function public.guard_deleted_profile()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.deleted_at is not null and (new.is_active or new.deleted_at is null) then
    raise exception 'This account was deleted and cannot be reactivated. Add the person again instead.'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger profiles_guard_deleted before update on public.profiles
  for each row execute function public.guard_deleted_profile();

-- People picker: deleted people stay in the list so history shows their names.
drop function public.people();
create function public.people()
returns table (id uuid, full_name text, role public.user_role, is_active boolean, deleted boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.full_name, p.role, p.is_active, p.deleted_at is not null
    from public.profiles p
   where public.is_active_user()
   order by p.full_name;
$$;
revoke execute on function public.people() from public, anon;
grant execute on function public.people() to authenticated;
