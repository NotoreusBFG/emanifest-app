-- Exception report letters (feature branch exception-report-send). NOT applied anywhere yet.
--
-- exception_report_agencies: one row per state with the address of the state agency that gets the
-- letter. Nothing is hard-coded in the app. Virginia DEQ is seeded with a BLANK email on purpose:
-- Matt confirms the address, then sets it on the admin page. Readable by any signed-in user (the
-- review screen prefills from it); only admins can add or change rows.
--
-- exception_reports: one row per letter sent (a resend adds another row). The newest row per
-- manifest is what marks it "Exception report sent". Written only by the send action as the
-- signed-in user; users read only their own rows. No update or delete.

create table if not exists public.exception_report_agencies (
  state_code text primary key check (state_code ~ '^[A-Z]{2}$'),
  agency_name text not null,
  email text,
  updated_at timestamptz not null default now()
);

alter table public.exception_report_agencies enable row level security;
revoke all on public.exception_report_agencies from anon;

drop policy if exists "Signed-in users can read exception agencies" on public.exception_report_agencies;
create policy "Signed-in users can read exception agencies"
  on public.exception_report_agencies for select to authenticated
  using (auth.uid() is not null);

drop policy if exists "Admins can add exception agencies" on public.exception_report_agencies;
create policy "Admins can add exception agencies"
  on public.exception_report_agencies for insert to authenticated
  with check (public.is_admin_caller());

drop policy if exists "Admins can change exception agencies" on public.exception_report_agencies;
create policy "Admins can change exception agencies"
  on public.exception_report_agencies for update to authenticated
  using (public.is_admin_caller())
  with check (public.is_admin_caller());

insert into public.exception_report_agencies (state_code, agency_name, email)
values ('VA', 'Virginia Department of Environmental Quality', null)
on conflict (state_code) do nothing;

create table if not exists public.exception_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  epa_mtn text not null,
  sent_at timestamptz not null default now(),
  recipients jsonb not null,
  subject text not null,
  steps_taken text not null,
  letter_text text not null,
  email_provider_id text
);

create index if not exists exception_reports_user_mtn_idx
  on public.exception_reports (user_id, epa_mtn, sent_at desc);

alter table public.exception_reports enable row level security;
revoke all on public.exception_reports from anon;

drop policy if exists "Users can read their own exception reports" on public.exception_reports;
create policy "Users can read their own exception reports"
  on public.exception_reports for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can record their own exception reports" on public.exception_reports;
create policy "Users can record their own exception reports"
  on public.exception_reports for insert to authenticated
  with check (auth.uid() = user_id);
