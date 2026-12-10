-- Exception follow-ups: day-35 / day-45 facility emails, day-60 memo, per-state agency letter switch.
-- Apply by hand in the Supabase dashboard BEFORE deploying the code that uses it. Safe to re-run.
-- Both new switches default to off.

alter table public.manifests
  add column if not exists first_transporter_signed_at timestamptz,
  add column if not exists generator_state text;

alter table public.exception_report_settings
  add column if not exists auto_facility_emails boolean not null default false;

-- Existing admin-only insert/update policies on this table cover the new column.
alter table public.exception_report_agencies
  add column if not exists send_state_letter boolean not null default false;

create table if not exists public.exception_followups (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  epa_mtn text not null,
  stage text not null check (stage in ('day35', 'day45')),
  trigger_kind text not null check (trigger_kind in ('auto', 'manual')),
  status text not null check (status in ('sending', 'sent', 'failed', 'no_facility_email')),
  recipients jsonb not null default '{}'::jsonb,
  subject text,
  test_mode boolean not null,
  email_provider_id text,
  created_at timestamptz not null default now()
);

create index if not exists exception_followups_user_mtn_idx
  on public.exception_followups (user_id, epa_mtn, created_at desc);

-- One automatic email per manifest per stage, even if the job is called twice at once.
-- test_mode is in the key so a test send stops counting when test mode goes off.
create unique index if not exists exception_followups_one_auto_idx
  on public.exception_followups (user_id, epa_mtn, stage, test_mode)
  where trigger_kind = 'auto' and status in ('sending', 'sent');

alter table public.exception_followups enable row level security;
revoke all on public.exception_followups from anon;

drop policy if exists "Users can read their own follow-ups" on public.exception_followups;
create policy "Users can read their own follow-ups"
  on public.exception_followups for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can record their own manual follow-ups" on public.exception_followups;
create policy "Users can record their own manual follow-ups"
  on public.exception_followups for insert to authenticated
  with check (
    auth.uid() = user_id
    and trigger_kind = 'manual'
    and exists (select 1 from public.manifests m
                where m.epa_mtn = exception_followups.epa_mtn and m.user_id = auth.uid())
  );
-- No update or delete policy on purpose: users cannot rewrite what was sent.

create table if not exists public.exception_memos (
  user_id uuid not null references auth.users(id) on delete cascade,
  epa_mtn text not null,
  steps_taken text not null default '' check (length(steps_taken) <= 4000),
  note text not null default '' check (length(note) <= 2000),
  updated_at timestamptz not null default now(),
  primary key (user_id, epa_mtn)
);

alter table public.exception_memos enable row level security;
revoke all on public.exception_memos from anon;

drop policy if exists "Users can read their own memos" on public.exception_memos;
create policy "Users can read their own memos"
  on public.exception_memos for select to authenticated using (auth.uid() = user_id);

drop policy if exists "Users can add their own memos" on public.exception_memos;
create policy "Users can add their own memos"
  on public.exception_memos for insert to authenticated with check (auth.uid() = user_id);

drop policy if exists "Users can change their own memos" on public.exception_memos;
create policy "Users can change their own memos"
  on public.exception_memos for update to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
