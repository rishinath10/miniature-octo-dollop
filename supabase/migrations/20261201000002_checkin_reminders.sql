-- Sends check-in reminders: every minute the scheduler asks the `push` Edge Function to
-- notify anyone whose check-in just became due. The function URL and service key are read
-- from Supabase Vault (written by the deploy's migrate job). Without them nothing is sent,
-- and the in-app reminder still works.

create extension if not exists pg_net;

create or replace function public.send_checkin_reminders()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_key text;
begin
  if not exists (select 1 from public.due_checkin_reminders()) then
    return;
  end if;
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'dds_functions_url';
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'dds_service_role_key';
  if v_url is null or v_key is null then
    return;
  end if;
  perform net.http_post(
    url     := v_url || '/push',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key, 'apikey', v_key),
    body    := jsonb_build_object('action', 'send_due'),
    timeout_milliseconds := 20000
  );
end;
$$;

revoke execute on function public.send_checkin_reminders() from public, anon, authenticated;

do $$
begin
  perform cron.schedule('dds-process-checkins', '* * * * *',
    'select public.process_checkins(); select public.send_checkin_reminders();');
exception when others then
  raise notice 'pg_cron not available (%).', sqlerrm;
end;
$$;
