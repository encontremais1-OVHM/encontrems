-- Store live WhatsApp group metadata separately from Encontre+ member memberships.
-- Counts are populated only after a successful Baileys groupMetadata read.

alter table public.whatsapp_groups
  add column if not exists whatsapp_participants_count integer,
  add column if not exists whatsapp_participants_synced_at timestamptz,
  add column if not exists admin_is_participant boolean,
  add column if not exists admin_is_group_admin boolean,
  add column if not exists metadata_sync_status text not null default 'pending',
  add column if not exists metadata_sync_error text;

alter table public.whatsapp_groups
  drop constraint if exists whatsapp_groups_metadata_sync_status_check;

alter table public.whatsapp_groups
  add constraint whatsapp_groups_metadata_sync_status_check
  check (metadata_sync_status in ('pending', 'verified', 'not_member', 'failed'));

comment on column public.whatsapp_groups.whatsapp_participants_count is
  'Live participant count read from WhatsApp group metadata; distinct from Encontre+ registered memberships.';
comment on column public.whatsapp_groups.whatsapp_participants_synced_at is
  'Timestamp of the latest successful live WhatsApp participant-count read.';
comment on column public.whatsapp_groups.admin_is_participant is
  'Whether the currently selected connected WhatsApp administrator was found in this group participant list during the latest metadata sync.';
comment on column public.whatsapp_groups.admin_is_group_admin is
  'Whether the selected WhatsApp administrator has admin permissions in this individual group.';
