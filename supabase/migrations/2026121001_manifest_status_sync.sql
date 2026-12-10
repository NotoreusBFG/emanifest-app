-- Manifest status sync: daily job + "Refresh from EPA" button.
-- Safe to re-run.

-- When EPA was last asked about this manifest, whether or not anything changed.
alter table public.manifests
  add column if not exists epa_checked_at timestamptz;

-- updated_at orders the dashboard. A check that changes nothing (only epa_checked_at moves) must not
-- bump it, or every manifest would jump to the top after each daily run.
create or replace function public.set_manifests_updated_at()
returns trigger as $$
begin
  if tg_op = 'UPDATE'
     and (to_jsonb(new) - 'epa_checked_at' - 'updated_at') = (to_jsonb(old) - 'epa_checked_at' - 'updated_at') then
    new.updated_at = old.updated_at;
  else
    new.updated_at = now();
  end if;
  return new;
end;
$$ language plpgsql
-- Kept from 2026112101 (create or replace would otherwise drop it).
set search_path = public, pg_temp;

-- One row per account.
--   key_rejected_*: EPA rejected (or locked) this account's saved key during the daily sync. The job skips
--     the account while the saved key still has the same fingerprint, so a bad key is tried once, not
--     daily until EPA locks it. Saving new keys changes the fingerprint and clears the skip.
--     The fingerprint is a hash of the ENCRYPTED stored values, never of the key itself.
--   last_refresh_*: the "Refresh from EPA" button's repeat guard.
create table if not exists public.manifest_sync_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  key_rejected_at timestamptz,
  key_rejected_kind text check (key_rejected_kind in ('locked', 'invalid_credentials')),
  rejected_key_fingerprint text,
  last_refresh_at timestamptz,
  last_refresh_remaining integer not null default 0,
  updated_at timestamptz not null default now()
);

alter table public.manifest_sync_state enable row level security;
revoke all on public.manifest_sync_state from anon;

drop policy if exists "Users can read their own sync state" on public.manifest_sync_state;
create policy "Users can read their own sync state"
  on public.manifest_sync_state for select to authenticated using (auth.uid() = user_id);

drop policy if exists "Users can add their own sync state" on public.manifest_sync_state;
create policy "Users can add their own sync state"
  on public.manifest_sync_state for insert to authenticated with check (auth.uid() = user_id);

drop policy if exists "Users can change their own sync state" on public.manifest_sync_state;
create policy "Users can change their own sync state"
  on public.manifest_sync_state for update to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
