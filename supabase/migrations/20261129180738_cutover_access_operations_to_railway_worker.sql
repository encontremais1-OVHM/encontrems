-- Encontre+ cutover: Railway is now the only consumer of access_operations.
-- Keep the five-minute expiry job as a producer; remove SQL-side dispatch paths.
do $$
declare
  v_job record;
begin
  for v_job in
    select jobid from cron.job
    where command ilike '%run_whatsapp_access_worker%'
       or command ilike '%process_pending_whatsapp_adds%'
  loop
    perform cron.unschedule(v_job.jobid);
  end loop;
end;
$$;

drop trigger if exists trg_dispatch_whatsapp_access_for_subscription on public.subscriptions;

create or replace function public.process_pending_whatsapp_adds(p_operation_id uuid default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
begin
  -- Legacy entry point intentionally disabled after Railway worker cutover.
  -- Registration triggers still enqueue rows; Railway alone consumes them.
  return 0;
end;
$function$;

create or replace function public.run_whatsapp_access_worker()
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
begin
  -- Legacy SQL worker intentionally disabled. Railway is the sole executor.
  return 0;
end;
$function$;

create or replace function public.dispatch_whatsapp_access_worker()
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  -- No direct dispatch from database triggers after Railway cutover.
  return;
end;
$function$;
