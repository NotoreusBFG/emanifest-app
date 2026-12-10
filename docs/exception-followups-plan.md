# Exception follow-ups: Part 2 plan (2026-12-04, for approval; no code written)

Base: `main` at `be96bbe` (Part 1, live).

## 0. What the code does today that affects the design

- `manifests.epa_mtn` is unique: one owner per manifest, the first user whose lookup saved it. Transporter,
  facility and third-party users can own rows too, not only generators (see question 1).
- The mirror stores `transporter_signed_at` = latest signature once ALL transporters signed. It has no
  order-1 date and no generator state. Both are added below.
- The job has no signed-in session, so every table read it needs is blocked by RLS. A service-role client
  is required.
- No user name is stored anywhere (question 4).
- `SUPABASE_SERVICE_ROLE_KEY` is not set in Vercel production (checked by variable names only).

## 1. Files

New
- `supabase/migrations/2026120401_exception_followups.sql`
- `src/lib/exceptionReport/followup.ts` (pure: stage and 7-day window, email bodies, delivery)
- `src/lib/exceptionReport/memo.ts` (memo content and filing steps, EPA page cited in a comment)
- `src/lib/supabase/serviceClient.ts` (plain server module, not "use server")
- `src/services/followupRepository.ts`, `src/services/followupService.ts` (re-read, recipients, send, record;
  shared by the job and the manual button; every query filtered by the manifest owner's id)
- `src/app/api/jobs/exception-followups/route.ts` (POST only)
- `src/app/actions/followupActions.ts` (manual send, save memo text)
- `src/app/manifests/exception-memo/page.tsx` and its form (printable page)
- `src/app/api/manifests/[mtn]/exception-memo/route.ts` (PDF download; signed-in, own manifest)
- `scripts/test-exception-followups.ts`

Changed
- `src/lib/exceptionReportTiming.ts` (clock = order-1 transporter signature, else generator)
- `src/lib/exceptionReport/{letter,pdf,recipients}.ts` (order-1 date, memo PDF with page break, facility delivery rule)
- `src/app/actions/exceptionReportActions.ts` (new clock; refuse the state letter server-side when off for
  that state, except an admin while test mode is on)
- `src/app/actions/exceptionAgencyActions.ts`, `src/services/exceptionReportRepository.ts` (two new switches)
- `src/services/manifestRepository.ts` (fill the two new mirror columns)
- `src/lib/rcrainfo/client.ts` (UI link method)
- `src/app/admin/page.tsx`, `src/app/dashboard/page.tsx`, `src/app/manifests/ExceptionReportAction.tsx`,
  `src/app/manifests/exception-report/page.tsx`
- `docs/go-live-checklist.md`

No new packages.

## 2. Migration SQL

```sql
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
```

Apply it BEFORE the code deploys. Existing manifests have no order-1 date until their next sync; until then
the dashboard falls back to the generator date (flags slightly early). The job fills it on each live read.

## 3. Environment variables (you set both in Vercel, Production, then redeploy)

- `EXCEPTION_JOB_SECRET`: new, long random value; sent by the scheduler in header `x-job-secret`.
- `SUPABASE_SERVICE_ROLE_KEY`: the app does not have it today.

The endpoint compares SHA-256 digests with `timingSafeEqual`, refuses everything if the secret is unset,
returns only counts, and logs no secret.

## 4. How the job gets RCRAInfo credentials

Take candidate manifests (facility not signed, status not Signed/Corrected/Deleted, near day 35 or 45).
For each owner, read only that owner's `user_credentials` row with the service client, decrypt with the
existing `ENCRYPTION_SECRET_KEY` (the current `getEpaCredentials(client, userId)`), and build a client with
those keys. No delegation fallback and no shared key. No saved credentials: skip. One rejected sign-in:
skip all of that owner's manifests for the run (protects against EPA's 3-failure lock). Unapproved
accounts are skipped. Each manifest is re-read live right before sending; facility signed or read failed
means skip. A time budget and per-run cap keep the call short; the rest go next day, inside the 7-day window.

Window: day 35 email when day 35 to 41; day 45 email when day 45 to 51.

## 5. Exception report API: none found

- USEPA/e-manifest, `docs/Services`: authentication, user, Lookup, Site, and Manifest (save, update, delete,
  get, search, sign, correct, revert, attachments, UI link, billing, states, other, validation). Nothing for
  exception reports. A code search of the repo for "exception report" returns 0 results.
- `src/lib/rcrainfo/client.ts` has no such method; `docs/go-live-checklist.md` says the same.
- Not checked: EPA's live Swagger page (returns 401 without a sign-in).
- So no API submission path will be built.

Filing steps for the memo come from EPA's own industry help topic (file dated 2026-06-26):
https://rcrainfo.epa.gov/rcrainfo-help/application/industryHelp/SiteDashboard/EManifest/UG-eManifestExceptionReport.htm
1. Sign in to RCRAInfo (needs e-Manifest Certifier or Site Manager permission for the generator site).
2. On the "My Sites" tab, select the site. Click the "e-Manifest" tab.
3. From the "Other Actions" drop-down choose "Create / Manage Reports".
4. From the "View" drop-down (upper right) choose "Exception Reports".
5. Click "Create Exception Report" and enter the Manifest Tracking Number.
6. Complete the required fields (red asterisk), including the efforts to locate the waste and the results.
   For paper manifests, upload a legible copy.
7. Click "Sign & Submit". A submitted report cannot be revised or deleted.
EPA also says a report cannot be submitted until 60 days have passed since shipment.

Rule text checked on eCFR (40 CFR 262.42, as of 2026-12-01): (a)(3), (b)(2) and (d) match your description.

## 6. Test steps

1. Offline script: clock (order 1, fallback), window edges (34/35/41/42, 44/45/51/52), skipped statuses, both
   bodies, recipients (stored email first, no facility email, transporter without email), test mode never
   reaches a real address, state letter off/on/admin-in-test, memo PDF has steps, dates and no "undefined".
2. `npm run lint`, `npx tsc --noEmit`, both test scripts, one at a time.
3. Migration on sandbox first, then production, by hand in the dashboard. Check that anon gets nothing and a
   second user sees no rows.
4. Production, switch OFF: POST without and with a wrong secret gets 401; with the right secret, sends
   nothing and says the switch is off.
5. Manual "Email facility" with test mode ON: arrives at the test address with [TEST]; row recorded;
   dashboard shows "Facility emailed on <date>".
6. Switch ON once (test mode still ON), call the job twice: second call sends nothing. Switch back OFF.
7. Memo: print page, PDF download, "Open this manifest in e-Manifest" link and its fallback.

## Questions (my recommendation in brackets)

1. Automatic emails for whose manifests? A facility or transporter user who looked a manifest up can own the
   row. [Only owners whose account type is generator or third party.]
2. Test mode today sends to the test address AND CCs the signed-in user; your note says "only" the test
   address. [Keep as it is.] In live mode I would not CC the user on facility emails, since you did not ask.
3. If order 1 has not signed, the generator date is the fallback. [Also require status In Transit or Ready
   for Signature for automatic emails, so nothing goes out for waste that never left.]
4. "Sender's name": none is stored. [Generator contact name from the manifest, plus the account email.]
5. A manual send long after day 45 would still say "It has been 45 days". [Use the actual day count.]
6. Scheduler: check your Zapier plan allows a POST with a custom header (I believe "Webhooks by Zapier"
   needs a paid plan). [If not, a daily timer on your PC or Vercel Cron; Cron would change POST to GET.]
