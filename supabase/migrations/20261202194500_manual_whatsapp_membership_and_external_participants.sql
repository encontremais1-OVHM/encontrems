-- Encontre+ manual WhatsApp operations.
-- Participant reconciliation is initiated by a human administrator, never by a background scan.
alter table public.group_memberships
  add column if not exists confirmation_source text,
  add column if not exists confirmed_by_email text,
  add column if not exists confirmed_at timestamptz,
  add column if not exists confirmation_note text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname='group_memberships_confirmation_source_check'
      and conrelid='public.group_memberships'::regclass
  ) then
    alter table public.group_memberships
      add constraint group_memberships_confirmation_source_check
      check (confirmation_source is null or confirmation_source in ('whatsapp_webhook','manual_admin'));
  end if;
end $$;

create table if not exists public.whatsapp_participant_import_batches (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references public.communities(id),
  whatsapp_group_id uuid not null references public.whatsapp_groups(id),
  source_label text not null default 'Lista manual',
  imported_by_email text,
  rows_received integer not null default 0 check (rows_received >= 0),
  registered_matches integer not null default 0 check (registered_matches >= 0),
  external_count integer not null default 0 check (external_count >= 0),
  created_at timestamptz not null default now()
);

create table if not exists public.whatsapp_external_participants (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references public.communities(id),
  whatsapp_group_id uuid not null references public.whatsapp_groups(id),
  phone_e164 text not null check (phone_e164 ~ '^[0-9]{8,15}$'),
  display_name text,
  member_id uuid references public.members(id),
  import_batch_id uuid references public.whatsapp_participant_import_batches(id),
  source text not null default 'manual_admin_import',
  is_protected boolean not null default false,
  last_imported_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (whatsapp_group_id, phone_e164)
);

create index if not exists whatsapp_external_participants_community_idx
  on public.whatsapp_external_participants(community_id, last_imported_at desc);
create index if not exists whatsapp_external_participants_protected_idx
  on public.whatsapp_external_participants(whatsapp_group_id, is_protected);

alter table public.whatsapp_participant_import_batches enable row level security;
alter table public.whatsapp_external_participants enable row level security;
revoke all on public.whatsapp_participant_import_batches from public, anon, authenticated;
revoke all on public.whatsapp_external_participants from public, anon, authenticated;
grant all on public.whatsapp_participant_import_batches to service_role;
grant all on public.whatsapp_external_participants to service_role;
