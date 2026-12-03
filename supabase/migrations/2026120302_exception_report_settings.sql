-- Exception report delivery settings (feature branch exception-report-send).
--
-- exception_report_settings: one row. While test_mode is true (the default, and what the app assumes if
-- the row is missing) every exception letter goes ONLY to test_address, whoever the real recipients are.
-- An admin switches test mode off on the Admin page at go-live. If test mode is on and test_address is
-- blank or invalid the app refuses to send (fails closed).
--
-- exception_report_contacts: stored default emails for designated facilities and transporters, keyed by
-- EPA site ID. Used as the prefill (ahead of the email on file in RCRAInfo) and only reach real people
-- once test mode is off. State agency defaults live in exception_report_agencies (migration 2026120301).
--
-- exception_reports.test_mode: rows written while test mode was on. They are kept as a record but do not
-- count as "Exception report sent" on a manifest.

create table if not exists public.exception_report_settings (
  id boolean primary key default true check (id),
  test_mode boolean not null default true,
  test_address text,
  updated_at timestamptz not null default now()
);

alter table public.exception_report_settings enable row level security;
revoke all on public.exception_report_settings from anon;

drop policy if exists "Signed-in users can read exception settings" on public.exception_report_settings;
create policy "Signed-in users can read exception settings"
  on public.exception_report_settings for select to authenticated
  using (auth.uid() is not null);

drop policy if exists "Admins can add exception settings" on public.exception_report_settings;
create policy "Admins can add exception settings"
  on public.exception_report_settings for insert to authenticated
  with check (public.is_admin_caller());

drop policy if exists "Admins can change exception settings" on public.exception_report_settings;
create policy "Admins can change exception settings"
  on public.exception_report_settings for update to authenticated
  using (public.is_admin_caller())
  with check (public.is_admin_caller());

insert into public.exception_report_settings (id, test_mode, test_address)
values (true, true, 'matt.gemmell@outlook.com')
on conflict (id) do nothing;

create table if not exists public.exception_report_contacts (
  epa_site_id text primary key check (length(epa_site_id) between 3 and 20),
  kind text not null check (kind in ('facility', 'transporter')),
  name text not null,
  email text not null,
  updated_at timestamptz not null default now()
);

alter table public.exception_report_contacts enable row level security;
revoke all on public.exception_report_contacts from anon;

drop policy if exists "Signed-in users can read exception contacts" on public.exception_report_contacts;
create policy "Signed-in users can read exception contacts"
  on public.exception_report_contacts for select to authenticated
  using (auth.uid() is not null);

drop policy if exists "Admins can add exception contacts" on public.exception_report_contacts;
create policy "Admins can add exception contacts"
  on public.exception_report_contacts for insert to authenticated
  with check (public.is_admin_caller());

drop policy if exists "Admins can change exception contacts" on public.exception_report_contacts;
create policy "Admins can change exception contacts"
  on public.exception_report_contacts for update to authenticated
  using (public.is_admin_caller())
  with check (public.is_admin_caller());

drop policy if exists "Admins can delete exception contacts" on public.exception_report_contacts;
create policy "Admins can delete exception contacts"
  on public.exception_report_contacts for delete to authenticated
  using (public.is_admin_caller());

alter table public.exception_reports add column if not exists test_mode boolean not null default false;

-- Production DEQ address for the test period (Matt, 2026-12-03). Only fills it in if it is still blank.
-- Test mode sends everything to the test address anyway; replace this with the real DEQ address on the
-- Admin page at go-live.
update public.exception_report_agencies
set email = 'matt.gemmell@outlook.com', updated_at = now()
where state_code = 'VA' and email is null;
