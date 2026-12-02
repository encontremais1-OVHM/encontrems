-- Multi-admin WhatsApp profiles and one-shot access dispatch.
-- One active Baileys socket is selected at a time; saved auth folders remain per profile.

alter table public.whatsapp_connections
  add column if not exists phone_e164 text,
  add column if not exists is_selected boolean not null default false,
  add column if not exists is_admin_verified boolean not null default false,
  add column if not exists admin_verified_at timestamptz;

-- Preserve the existing Railway /data/whatsapp-auth directory for the
-- previously connected profile. New profiles receive independent UUID folders.
with legacy_profile as (
  select id
  from public.whatsapp_connections
  where session_reference is null
  order by last_connected_at desc nulls last, created_at asc
  limit 1
)
update public.whatsapp_connections c
set session_reference = 'legacy-root',
    is_selected = false,
    is_admin_verified = false,
    admin_verified_at = null,
    updated_at = now()
from legacy_profile l
where c.id = l.id;

update public.whatsapp_connections
set session_reference = gen_random_uuid()::text,
    is_selected = false,
    is_admin_verified = false,
    admin_verified_at = null,
    updated_at = now()
where session_reference is null;

create unique index if not exists whatsapp_connections_session_reference_uidx
  on public.whatsapp_connections(session_reference)
  where session_reference is not null;

-- The backend currently runs one live socket, so only one administrator
-- profile can be selected globally. Other saved profiles remain reconnectable.
create unique index if not exists whatsapp_connections_one_selected_uidx
  on public.whatsapp_connections(is_selected)
  where is_selected = true;

create index if not exists whatsapp_connections_selected_ready_idx
  on public.whatsapp_connections(connection_status, is_admin_verified)
  where is_selected = true;

alter table public.access_operations
  drop constraint if exists access_operations_status_check;

alter table public.access_operations
  add constraint access_operations_status_check
  check (status in (
    'queued',
    'processing',
    'awaiting_confirmation',
    'succeeded',
    'failed',
    'retry_pending',
    'cancelled'
  ));

-- A successful HTTP response is only a submitted WhatsApp mutation, not proof
-- that the member joined. Park it until the signed participant event arrives.
-- Keep 'dispatched' as an accepted legacy outcome for older Railway workers.
create or replace function public.finish_whatsapp_access_operation(
  p_operation_id uuid,
  p_worker_id text,
  p_lease_token uuid,
  p_outcome text,
  p_error text default null,
  p_retry_seconds integer default null,
  p_external_operation_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_op public.access_operations%rowtype;
  v_delay integer := greatest(15, least(coalesce(p_retry_seconds, 30), 86400));
  v_final_status text;
begin
  if p_outcome not in ('dispatched', 'awaiting_confirmation', 'retry', 'permanent_failure') then
    raise exception 'invalid_access_operation_outcome';
  end if;

  select * into v_op
  from public.access_operations
  where id = p_operation_id
  for update;

  if not found then
    raise exception 'access_operation_not_found';
  end if;

  -- A confirmation webhook may finish the operation while the HTTP request is
  -- still returning. Treat that race as success, never as a stale retry.
  if v_op.status in ('succeeded', 'cancelled') then
    update public.whatsapp_access_worker_lock
    set locked_by = null, locked_at = null, lease_expires_at = null, lease_token = null
    where id = true and locked_by = p_worker_id and lease_token = p_lease_token;
    return pg_catalog.jsonb_build_object('ok', true, 'already_finalized', true, 'status', v_op.status);
  end if;

  if v_op.status <> 'processing'
     or v_op.locked_by is distinct from p_worker_id
     or v_op.lease_token is distinct from p_lease_token
     or not exists (
       select 1 from public.whatsapp_access_worker_lock l
       where l.id = true and l.locked_by = p_worker_id
         and l.lease_token = p_lease_token
         and l.lease_expires_at > pg_catalog.now()
     ) then
    raise exception 'stale_access_operation_lease';
  end if;

  if p_outcome in ('dispatched', 'awaiting_confirmation') then
    update public.access_operations
    set status = 'awaiting_confirmation',
        next_retry_at = null,
        external_operation_id = coalesce(p_external_operation_id, external_operation_id),
        last_error = left(coalesce(p_error, 'Pedido enviado; a aguardar confirmação real do WhatsApp.'), 300),
        locked_by = null,
        locked_at = null,
        lease_expires_at = null,
        lease_token = null,
        updated_at = pg_catalog.now()
    where id = p_operation_id;
    v_final_status := 'awaiting_confirmation';
  elsif p_outcome = 'retry' then
    update public.access_operations
    set status = 'retry_pending',
        next_retry_at = pg_catalog.now() + pg_catalog.make_interval(secs => v_delay),
        last_error = left(coalesce(p_error, 'Falha temporária no executor WhatsApp.'), 300),
        locked_by = null,
        locked_at = null,
        lease_expires_at = null,
        lease_token = null,
        updated_at = pg_catalog.now()
    where id = p_operation_id;
    v_final_status := 'retry_pending';
  else
    update public.access_operations
    set status = 'failed',
        next_retry_at = null,
        last_error = left(coalesce(p_error, 'Falha permanente na operação WhatsApp.'), 300),
        locked_by = null,
        locked_at = null,
        lease_expires_at = null,
        lease_token = null,
        updated_at = pg_catalog.now()
    where id = p_operation_id;

    if v_op.operation_type = 'add' then
      update public.group_memberships
      set status = 'failed', updated_at = pg_catalog.now()
      where member_id = v_op.member_id
        and whatsapp_group_id = v_op.whatsapp_group_id
        and status in ('pending_invitation', 'invited');
    end if;
    v_final_status := 'failed';
  end if;

  update public.whatsapp_access_worker_lock
  set locked_by = null, locked_at = null, lease_expires_at = null, lease_token = null
  where id = true and locked_by = p_worker_id and lease_token = p_lease_token;

  return pg_catalog.jsonb_build_object('ok', true, 'status', v_final_status);
end;
$function$;

-- Finalize the access operation only after the membership itself has been
-- accepted by the verified WhatsApp webhook (or by explicit admin confirmation).
create or replace function public.finalize_whatsapp_access_operation_on_join()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if new.status = 'joined' then
    if tg_op = 'INSERT' or old.status is distinct from 'joined' then
      update public.access_operations
      set status = 'succeeded',
          executed_at = coalesce(executed_at, pg_catalog.now()),
          last_error = null,
          next_retry_at = null,
          locked_by = null,
          locked_at = null,
          lease_expires_at = null,
          lease_token = null,
          updated_at = pg_catalog.now()
      where member_id = new.member_id
        and whatsapp_group_id = new.whatsapp_group_id
        and operation_type = 'add'
        and status in ('queued', 'processing', 'retry_pending', 'awaiting_confirmation', 'failed', 'cancelled');
    end if;
  end if;
  return new;
end;
$function$;

drop trigger if exists trg_finalize_whatsapp_access_operation_on_join on public.group_memberships;
create trigger trg_finalize_whatsapp_access_operation_on_join
after insert or update of status on public.group_memberships
for each row
execute function public.finalize_whatsapp_access_operation_on_join();

revoke all on function public.finalize_whatsapp_access_operation_on_join() from public, anon, authenticated;
grant execute on function public.finalize_whatsapp_access_operation_on_join() to service_role;


-- Restore only the eligible main-Community job that the temporary manual-only
-- policy cancelled. Subgroup jobs remain gated behind a confirmed Community join.
update public.access_operations ao
set status = 'queued',
    attempts = 0,
    external_operation_id = null,
    last_error = null,
    next_retry_at = null,
    executed_at = null,
    locked_by = null,
    locked_at = null,
    lease_expires_at = null,
    lease_token = null,
    updated_at = now()
from public.group_memberships gm
join public.whatsapp_groups wg on wg.id = gm.whatsapp_group_id
where ao.member_id = gm.member_id
  and ao.whatsapp_group_id = gm.whatsapp_group_id
  and ao.operation_type = 'add'
  and ao.status = 'cancelled'
  and gm.status = 'pending_invitation'
  and wg.group_type = 'community'
  and wg.is_active = true
  and exists (
    select 1 from public.subscriptions s
    where s.member_id = gm.member_id
      and s.community_id = wg.community_id
      and s.status in ('pending', 'active', 'grace_period')
      and (s.status = 'pending' or s.grace_ends_at is null or s.grace_ends_at >= now())
  );
