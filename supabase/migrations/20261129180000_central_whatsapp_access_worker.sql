-- Encontre+ Access Orchestrator: durable worker leases and verified removal confirmation.
-- This migration is additive. It does not disable existing dispatchers or cron jobs.


-- One global lease protects the single Baileys session even if Railway is
-- accidentally scaled to more than one replica.
create table if not exists public.whatsapp_access_worker_lock (
  id boolean primary key default true check (id = true),
  locked_by text,
  locked_at timestamptz,
  lease_expires_at timestamptz,
  lease_token uuid
);
insert into public.whatsapp_access_worker_lock(id) values (true)
on conflict (id) do nothing;
alter table public.whatsapp_access_worker_lock enable row level security;
revoke all on public.whatsapp_access_worker_lock from public, anon, authenticated;

alter table public.access_operations
  add column if not exists locked_by text,
  add column if not exists locked_at timestamptz,
  add column if not exists lease_expires_at timestamptz,
  add column if not exists lease_token uuid;

create index if not exists access_operations_worker_claim_idx
  on public.access_operations (status, next_retry_at, created_at)
  where operation_type in ('add', 'remove');

create index if not exists access_operations_worker_lease_idx
  on public.access_operations (lease_expires_at)
  where status = 'processing';

create or replace function public.clear_whatsapp_access_operation_lease()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if new.status <> 'processing' then
    new.locked_by := null;
    new.locked_at := null;
    new.lease_expires_at := null;
    new.lease_token := null;
  end if;
  return new;
end;
$function$;

drop trigger if exists trg_clear_whatsapp_access_operation_lease on public.access_operations;
create trigger trg_clear_whatsapp_access_operation_lease
before update on public.access_operations
for each row execute function public.clear_whatsapp_access_operation_lease();

create or replace function public.claim_whatsapp_access_operation(
  p_worker_id text,
  p_lease_seconds integer default 180
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_claimed record;
  v_global_token uuid;
  v_global_lock record;
begin
  -- Stop exhausted operations instead of leaving them permanently eligible.
  update public.access_operations
  set status = 'failed',
      next_retry_at = null,
      last_error = coalesce(last_error, 'Limite de 12 tentativas atingido; requer revisão operacional.'),
      locked_by = null,
      locked_at = null,
      lease_expires_at = null,
      lease_token = null,
      updated_at = pg_catalog.now()
  where operation_type in ('add', 'remove')
    and attempts >= 12
    and (
      status in ('queued', 'retry_pending')
      or (status = 'processing' and (lease_expires_at is null or lease_expires_at <= pg_catalog.now()))
    )
    and (next_retry_at is null or next_retry_at <= pg_catalog.now());

  update public.group_memberships gm
  set status = 'failed', updated_at = pg_catalog.now()
  from public.access_operations ao
  where ao.member_id = gm.member_id
    and ao.whatsapp_group_id = gm.whatsapp_group_id
    and ao.operation_type = 'add'
    and ao.status = 'failed'
    and ao.attempts >= 12
    and gm.status in ('pending_invitation', 'invited');

  if coalesce(length(trim(p_worker_id)), 0) < 3 or length(p_worker_id) > 128 then
    raise exception 'invalid_worker_id';
  end if;
  if p_lease_seconds < 30 or p_lease_seconds > 900 then
    raise exception 'invalid_lease_seconds';
  end if;

  select * into v_global_lock
  from public.whatsapp_access_worker_lock
  where id = true
  for update;

  if v_global_lock.locked_by is not null
     and v_global_lock.lease_expires_at is not null
     and v_global_lock.lease_expires_at > pg_catalog.now() then
    return null;
  end if;

  v_global_token := pg_catalog.gen_random_uuid();
  update public.whatsapp_access_worker_lock
  set locked_by = p_worker_id,
      locked_at = pg_catalog.now(),
      lease_expires_at = pg_catalog.now() + pg_catalog.make_interval(secs => p_lease_seconds),
      lease_token = v_global_token
  where id = true;

  with candidate as (
    select ao.id
    from public.access_operations ao
    join public.group_memberships gm
      on gm.member_id = ao.member_id
     and gm.whatsapp_group_id = ao.whatsapp_group_id
    join public.whatsapp_groups wg on wg.id = ao.whatsapp_group_id
    join public.members m on m.id = ao.member_id
    where ao.operation_type in ('add', 'remove')
      and ao.attempts < 12
      and (
        ao.status in ('queued', 'retry_pending')
        or (
          ao.status = 'processing'
          and (ao.lease_expires_at is null or ao.lease_expires_at <= pg_catalog.now())
        )
      )
      and (ao.next_retry_at is null or ao.next_retry_at <= pg_catalog.now())
      and wg.is_active = true
      and (
        (
          ao.operation_type = 'add'
          and gm.status in ('pending_invitation', 'invited')
          and wg.group_type in ('community', 'subgroup')
          and exists (
            select 1
            from public.subscriptions s
            where s.member_id = ao.member_id
              and s.community_id = wg.community_id
              and s.status in ('pending', 'active', 'grace_period')
              and (
                s.status = 'pending'
                or s.grace_ends_at is null
                or s.grace_ends_at >= pg_catalog.now()
              )
          )
          and (
            wg.group_type = 'community'
            or exists (
              select 1
              from public.group_memberships cm
              join public.whatsapp_groups cg on cg.id = cm.whatsapp_group_id
              where cm.member_id = ao.member_id
                and cg.community_id = wg.community_id
                and cg.group_type = 'community'
                and cm.status = 'joined'
            )
          )
        )
        or (
          ao.operation_type = 'remove'
          and gm.status = 'removal_pending'
          and wg.group_type in ('community', 'subgroup')
        )
      )
    order by ao.created_at asc, ao.id asc
    limit 1
    for update of ao skip locked
  ),
  claimed as (
    update public.access_operations ao
    set status = 'processing',
        attempts = ao.attempts + 1,
        locked_by = p_worker_id,
        locked_at = pg_catalog.now(),
        lease_expires_at = pg_catalog.now() + pg_catalog.make_interval(secs => p_lease_seconds),
        lease_token = v_global_token,
        updated_at = pg_catalog.now()
    from candidate c
    where ao.id = c.id
    returning ao.*
  )
  select
    c.id,
    c.member_id,
    c.whatsapp_group_id,
    c.operation_type,
    c.status,
    c.attempts,
    c.idempotency_key,
    c.lease_token,
    wg.external_group_id,
    wg.group_type,
    wg.community_id,
    gm.status as membership_status,
    pg_catalog.regexp_replace(coalesce(m.phone_e164, m.phone), '[^0-9]', '', 'g') as phone
  into v_claimed
  from claimed c
  join public.whatsapp_groups wg on wg.id = c.whatsapp_group_id
  join public.group_memberships gm
    on gm.member_id = c.member_id
   and gm.whatsapp_group_id = c.whatsapp_group_id
  join public.members m on m.id = c.member_id;

  if not found then
    update public.whatsapp_access_worker_lock
    set locked_by = null, locked_at = null, lease_expires_at = null, lease_token = null
    where id = true and locked_by = p_worker_id and lease_token = v_global_token;
    return null;
  end if;

  return pg_catalog.jsonb_build_object(
    'id', v_claimed.id,
    'member_id', v_claimed.member_id,
    'whatsapp_group_id', v_claimed.whatsapp_group_id,
    'operation_type', v_claimed.operation_type,
    'status', v_claimed.status,
    'attempts', v_claimed.attempts,
    'idempotency_key', v_claimed.idempotency_key,
    'lease_token', v_claimed.lease_token,
    'external_group_id', v_claimed.external_group_id,
    'group_type', v_claimed.group_type,
    'community_id', v_claimed.community_id,
    'membership_status', v_claimed.membership_status,
    'phone', v_claimed.phone
  );
end;
$function$;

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
set search_path = ''
as $function$
declare
  v_op public.access_operations%rowtype;
  v_delay integer := greatest(15, least(coalesce(p_retry_seconds, 30), 86400));
begin
  if p_outcome not in ('dispatched', 'retry', 'permanent_failure') then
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

  if p_outcome = 'dispatched' then
    update public.access_operations
    set status = 'processing',
        next_retry_at = pg_catalog.now() + pg_catalog.make_interval(secs => v_delay),
        external_operation_id = coalesce(p_external_operation_id, external_operation_id),
        last_error = coalesce(p_error, 'Pedido enviado; a aguardar confirmação real do WhatsApp.'),
        locked_by = null,
        locked_at = null,
        lease_expires_at = null,
        lease_token = null,
        updated_at = pg_catalog.now()
    where id = p_operation_id;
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
  end if;

  update public.whatsapp_access_worker_lock
  set locked_by = null, locked_at = null, lease_expires_at = null, lease_token = null
  where id = true and locked_by = p_worker_id and lease_token = p_lease_token;

  return pg_catalog.jsonb_build_object('ok', true, 'status', case
    when p_outcome = 'dispatched' then 'processing'
    when p_outcome = 'retry' then 'retry_pending'
    else 'failed'
  end);
end;
$function$;

create or replace function public.confirm_whatsapp_participant_removed(
  p_event_id text,
  p_external_group_id text,
  p_participant_phone text,
  p_occurred_at timestamptz default pg_catalog.now()
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_phone text;
  v_group public.whatsapp_groups%rowtype;
  v_member public.members%rowtype;
  v_membership public.group_memberships%rowtype;
  v_inserted integer;
  v_subscription_id uuid;
  v_when timestamptz := coalesce(p_occurred_at, pg_catalog.now());
begin
  v_phone := pg_catalog.regexp_replace(coalesce(p_participant_phone, ''), '[^0-9]', '', 'g');
  if coalesce(p_event_id, '') = ''
     or coalesce(p_external_group_id, '') = ''
     or v_phone !~ '^[0-9]{8,15}$' then
    raise exception 'invalid_whatsapp_removal_confirmation';
  end if;

  insert into public.whatsapp_webhook_events(event_id, event_type, external_group_id, participant_phone)
  values (p_event_id, 'whatsapp.participant_removed', p_external_group_id, v_phone)
  on conflict (event_id) do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    return pg_catalog.jsonb_build_object('ok', true, 'duplicate', true);
  end if;

  select * into v_group
  from public.whatsapp_groups
  where external_group_id = p_external_group_id
  limit 1;
  if not found then raise exception 'whatsapp_group_not_found'; end if;

  select * into v_member
  from public.members
  where pg_catalog.regexp_replace(coalesce(phone_e164, phone), '[^0-9]', '', 'g') = v_phone
  limit 1;
  if not found then raise exception 'member_not_found'; end if;

  select * into v_membership
  from public.group_memberships
  where member_id = v_member.id and whatsapp_group_id = v_group.id
  for update;
  if not found then raise exception 'membership_not_found'; end if;

  if v_membership.status not in ('joined', 'removal_pending') then
    return pg_catalog.jsonb_build_object('ok', true, 'ignored', true, 'reason', 'membership_not_removal_pending');
  end if;

  if not exists (
    select 1 from public.access_operations ao
    where ao.member_id = v_member.id
      and ao.whatsapp_group_id = v_group.id
      and ao.operation_type = 'remove'
      and ao.status in ('queued', 'processing', 'retry_pending', 'failed')
  ) then
    return pg_catalog.jsonb_build_object('ok', true, 'ignored', true, 'reason', 'no_authorized_removal_operation');
  end if;

  update public.group_memberships
  set status = 'removed',
      removed_at = coalesce(removed_at, v_when),
      last_synced_at = pg_catalog.now(),
      external_participant_id = v_phone || '@s.whatsapp.net',
      updated_at = pg_catalog.now()
  where id = v_membership.id;

  update public.access_operations
  set status = 'succeeded',
      executed_at = coalesce(executed_at, pg_catalog.now()),
      next_retry_at = null,
      last_error = null,
      locked_by = null,
      locked_at = null,
      lease_expires_at = null,
      lease_token = null,
      updated_at = pg_catalog.now()
  where member_id = v_member.id
    and whatsapp_group_id = v_group.id
    and operation_type = 'remove'
    and status in ('queued', 'processing', 'retry_pending', 'failed');

  select s.id into v_subscription_id
  from public.subscriptions s
  where s.member_id = v_member.id
    and s.community_id = v_group.community_id
  order by s.created_at desc
  limit 1;

  if v_subscription_id is not null then
    perform public.finalize_subscription_expiry(v_subscription_id);
  end if;

  update public.whatsapp_webhook_events
  set processed_at = pg_catalog.now(),
      result = pg_catalog.jsonb_build_object(
        'member_id', v_member.id,
        'group_id', v_group.id,
        'group_type', v_group.group_type,
        'membership_removed', true
      )
  where event_id = p_event_id;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'duplicate', false,
    'member_id', v_member.id,
    'group_id', v_group.id,
    'group_type', v_group.group_type,
    'membership_removed', true
  );
end;
$function$;

revoke all on function public.claim_whatsapp_access_operation(text, integer) from public, anon, authenticated;
revoke all on function public.finish_whatsapp_access_operation(uuid, text, uuid, text, text, integer, text) from public, anon, authenticated;
revoke all on function public.confirm_whatsapp_participant_removed(text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.claim_whatsapp_access_operation(text, integer) to service_role;
grant execute on function public.finish_whatsapp_access_operation(uuid, text, uuid, text, text, integer, text) to service_role;
grant execute on function public.confirm_whatsapp_participant_removed(text, text, text, timestamptz) to service_role;
