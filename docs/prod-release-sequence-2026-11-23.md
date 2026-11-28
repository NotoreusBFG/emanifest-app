# Prod migration sequence: security hardening + label_prints (prepared 2026-11-23)

Addendum to `docs/prod-release-plan.md` (the living dev→main plan).

> **Status 2026-11-28: Phase 1 (schema) was applied to production on 2026-11-23. Do not push again.** Smoke tests
> (Phase 1 step 5) and Phase 2 are open; the current state is at the top of `prod-release-plan.md`. Everything below is
> the record as written before the push.

Prod = `kbevffgffynemttuqcfh`. Sandbox = `fjyqhbnmfhlryehmeiyb` (CLI is linked to Sandbox; keep it that way, pass
`--project-ref` for read-only prod queries).

## Where things stood before the push (checked 2026-11-23)

| | Production | Sandbox |
|---|---|---|
| Migrations pending (by version) | **36** | 0 |
| Advisor: anon / signed-in definer fns | 34 / 44 | 41 / 62 (after `2026112101`) |
| Mutable search_path | 3 | 0 |
| `label_prints` | table does not exist yet | private + `get_label_by_id` |

Correction to an earlier message of mine: production **does** have the Nov 9 sign-link migrations `2026110901` and
`2026110903` (and `main` has the matching code, commit `e481514`). It does not have `2026110902`, which is marked
dev/sandbox-only in its header but is part of the pending set because it only touches functions created by the dev migrations.

The 36 pending = the 32 dev-only migrations from the plan (`20260908` … `2026092602`) + `2026110401` (exception-report
reminders table; no `main` code reads it) + `2026110902` + `2026112101` + `2026112102`.
`migration list` also shows five duplicate-version rows (`20260906`, `20260917`, `20260918`, `20260921`, `20260926`): a
local-only and a remote-only row with the same version. That is the same-day-filename gotcha in the plan's Pre-flight step 8;
compare by version set, not by row, and expect `db push --dry-run` to list exactly the 36.

## Why the two new migrations are safe to ship in Phase 1 (schema before code)

Checked against `origin/main`, the code production runs today:
- Every RPC `main` calls that `2026112101` takes away from anon is a signed-in function: `approve_profile`,
  `create_*_token`, `list_pending_profiles`, `list_manifests_for_transporter_owner`, `list_transporter_invites_for_owner`,
  `cancel_transporter_registration_invite`, `revoke_transporter_for_inviting_generator`. The signed-out token flows are all
  on the allowlist, so sign, sign-generator, register-transporter, manage-transporter and unsubscribe links keep working.
- `main` never references `label_prints` or `getLabelPrint`, so `2026112102` (which creates the table's final policies
  after `20260910` makes it) cannot affect `main`.
- Version order puts `2026112101` after every migration that creates a function or policy, so its loops see them all.
- `2026112101` also changes default privileges: **functions created by any later migration are not executable by anon**.
  A future signed-out RPC must `grant execute ... to anon` explicitly.

## Sequence

**Pre-flight**
1. Backup: checked 2026-11-23 via `supabase backups list`: **PITR is off**; daily physical backups are on (newest
   2026-11-23 05:37 UTC, 7 on record). A restore can only go back to a daily point, so take a manual logical dump
   (`supabase db dump --linked --project-ref ...` or `pg_dump`) immediately before the push and note its path.
2. `cd ~/emanifest-app && git status` is clean of unrelated changes; `dev` tip contains `dbcba5b`.
3. `scripts/release-drift-check.sh`; if `dev` moved since 2026-11-23, re-read any new migration.
4. Read once by hand (plan item 7): `20260921_create_waste_profile_documents`, `2026092201_create_lab_packs`,
   `2026092206_waste_line_edit_delegate_data_access`, `2026092208_add_via_to_waste_line_edit_tokens`, and
   `2026110902` (it rewrites functions; confirm `CREATE OR REPLACE` signatures match the ones `20260922xx` created).

**Phase 1: schema only (prod keeps serving `main`)**
1. `npx supabase link --project-ref kbevffgffynemttuqcfh`
2. `npx supabase db push --dry-run --include-all` must list exactly the 36. Stop if not. **`--include-all` is required**:
   prod's newest remote migration is `2026110903`, so without it the CLI refuses ("local migration files to be inserted
   before the last migration on remote"). Dry-run verified 2026-11-23 with `--linked --project-ref kbevffgffynemttuqcfh`
   (read-only, no re-link needed): exactly 36, in version order, `20260908` first, `2026112102` last.
3. `npx supabase db push --include-all`, then **immediately** `npx supabase link --project-ref fjyqhbnmfhlryehmeiyb`.
   Because Nov 9 `0901/0903` were applied to prod ahead of the September migrations, confirm after the push that
   `claim_waste_line_edit_token` and the other `0901` functions still contain `claimed_at` (`pg_get_functiondef`):
   no September migration redefines them (checked), so they should be untouched.
4. Verify (read-only, `--project-ref kbevffgffynemttuqcfh`):
   - `migration list` shows no version gaps.
   - Advisor: Mutable search_path = 0; anon definer fns = only the allowlist (about 30 on prod, since prod has fewer token
     functions than Sandbox); the 4 feature flags exist with `enabled=false`.
   - `select has_function_privilege('anon','public.is_admin_caller()','execute')` is false.
   - `curl` the REST API with the anon key: `/rest/v1/label_prints?select=id` returns `[]`.
5. Smoke-test **old code against the new schema** on hazwastemanifestmate.com: the plan's Phase 1 step 4 list, plus signed
   out: open a driver sign link, a generator sign link, a waste-line-edit link, `/register-transporter`, an unsubscribe link,
   `/login` and sign-up (the `handle_new_user_profile` trigger must still create the profile row).
6. Watch 24h (prod-admin check, Supabase logs). Gate: all pass, no new errors.

**Phase 2: code (`dev` → `main`)**: unchanged from the plan. Extra checks for this release:
- `/labels/{id}` works signed out on the production alias after deploy; creating a label signed in works.
- Re-run the advisor and `scripts/release-drift-check.sh`.

**Phase 3: flags**: unchanged.

## Rollback (all reversible, no data touched)

Run through `supabase db query --linked --project-ref ...` or a new migration, never by hand in the dashboard.

```sql
-- re-open anon on a specific function if a signed-out flow breaks
grant execute on function public.<name>(<args>) to anon;
-- undo the policy re-targeting for one policy
alter policy "<name>" on public.<table> to public;
-- restore the public label list (not recommended)
create policy "label_prints_select_public" on public.label_prints for select using (true);
```
`handle_new_user_profile`: `grant execute on function public.handle_new_user_profile() to authenticated;` only if sign-up
breaks (it should not; the trigger runs as the function owner).

## Open items
- Leaked-password protection is off on prod; decision depends on the Supabase org plan (Dashboard → Billing). If Pro:
  Authentication → Providers → Email → Password security.
- `~/prod-ops`: `db_health` and the RLS audit for ManifestMate still read the linked project (Sandbox). Fix by temporarily
  linking, or give `checks_cli.py` a `--db-url` path.
- Vercel Preview on `emanifest-app` shares the prod DB; do not click through destructive flows on previews.
- Per memory/plan: no merge or `db push` to prod without Matt's explicit go-ahead.
