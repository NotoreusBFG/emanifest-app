import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { isAdminEmail } from "@/lib/admin";
import { listFeatureFlags } from "@/services/featureFlagRepository";
import { toggleFeatureFlagAction } from "@/app/actions/featureFlagActions";
import { listPendingAccounts } from "@/services/profileRepository";
import {
  approveAccountAction,
  rejectAccountAction,
  listRejectedAccountsAction,
} from "@/app/actions/accountApprovalActions";
import { getMyAdminRole, listAdmins } from "@/services/adminRepository";
import { listAccountsForTier } from "@/services/entitlementRepository";
import { AdminsSection } from "./AdminsSection";
import { TiersSection } from "./TiersSection";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import {
  getAutoFacilityEmails,
  getExceptionSettings,
  listExceptionAgencies,
  listExceptionContacts,
} from "@/services/exceptionReportRepository";
import {
  deleteExceptionContactAction,
  saveAutoFacilityEmailsAction,
  saveExceptionAgencyAction,
  saveExceptionContactAction,
  saveExceptionSettingsAction,
  saveStateLetterAction,
} from "@/app/actions/exceptionAgencyActions";

const FLAG_LABELS: Record<string, { label: string; description: string }> = {
  mm2_ui: {
    label: "Multi-role accounts + sidebar nav",
    description:
      "Generator/transporter account types, the transporter dashboard, and the new sidebar nav. Off means everyone sees today's single top-nav layout regardless of account type.",
  },
  generator_manifest_search: {
    label: "Search manifests by generator",
    description:
      "The \"By generator\" mode on the manifest lookup page — searches EPA's live records by generator name/EPA ID, with status/date-range filters and a printable waste-line table. Off means only the existing by-tracking-number lookup is shown.",
  },
  manifestmate_wizard_generator: {
    label: "ManifestMate Wizard — generator accounts",
    description:
      "Upload approved waste profile PDFs and have the Wizard draft ManifestMate profiles from them, for generator-type accounts. Off hides the Wizard button on the Waste profiles dashboard for this audience. Requires AI_GATEWAY_API_KEY to actually extract anything — the button still appears when this is on even if that key is missing, but extraction will show a clear \"not configured\" error until it's set. Also requires the account to be at Plus tier or above (see Account tiers below) — this flag alone isn't enough as of 2026-09-26.",
  },
  manifestmate_wizard_third_party: {
    label: "ManifestMate Wizard — third-party accounts",
    description:
      "Same as above, for third-party accounts (against their approved customer list instead of managed sites). Also requires Plus tier or above.",
  },
  manifestmate_labpack_wizard_generator: {
    label: "Segregation Wizard — lab packs",
    description:
      "Paste a chemical inventory on /lab-packs/wizard and get a reviewable, editable draft of drum groupings, DOT shipping descriptions, waste codes, and warnings, ported from the lab-pack-segregation Claude Code skill. Off hides the Wizard for generator accounts. Local-first: checks EPA/NLM databases before ever calling AI, and only for chemicals it can't resolve locally -- still requires AI_GATEWAY_API_KEY for that fallback path. Also requires the account to be at Pro tier (see Account tiers below) — the flag alone isn't enough.",
  },
  manifest_wizard: {
    label: "Manifest Wizard — guided setup",
    description:
      "A series of pop-up steps (Generator → Transporter → Designated facility → waste lines, one at a time) at /manifests/new/wizard, then hands off to the same review screen and Save/Save & Sign buttons /manifests/new already uses. Purely manual UI, no AI involved -- free tier, no minimum tier required, unlike the two wizards above.",
  },
};

export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<{ highlight?: string }>;
}) {
  const { highlight } = await searchParams;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Combines the env-var allowlist (ADMIN_EMAILS, redeploy-only) with the
  // DB-granted role (admin_users.role, grantable at runtime by a super
  // admin below) -- see AccountBadges' comment in layout.tsx for the same
  // reasoning.
  const dbAdminRole = user ? await getMyAdminRole(supabase) : null;
  const myAdminRole = dbAdminRole ?? (isAdminEmail(user?.email) ? "admin" : null);
  if (!myAdminRole) {
    redirect("/");
  }

  const flags = await listFeatureFlags(supabase);
  const pendingAccounts = await listPendingAccounts(supabase);
  const rejectedAccounts = await listRejectedAccountsAction();
  const admins = await listAdmins(supabase);
  const accountsForTier = await listAccountsForTier(supabase);
  const agencies = await listExceptionAgencies(supabase);
  const exceptionSettings = await getExceptionSettings(supabase);
  const exceptionContacts = await listExceptionContacts(supabase);
  const autoFacilityEmails = await getAutoFacilityEmails(supabase);

  return (
    <div className="mx-auto w-full max-w-2xl px-6 py-10">
      <div className="flex items-start justify-between gap-4">
        <h1 className="text-2xl font-bold text-brand-navy">Admin</h1>
        <Button href="/admin/leads" variant="secondary">
          Lead tracker
        </Button>
      </div>

      <div className="mt-8">
        <h2 className="text-xl font-bold text-brand-navy">
          Pending accounts{pendingAccounts.length > 0 ? ` (${pendingAccounts.length})` : ""}
        </h2>
        <p className="mt-1 text-gray-600">
          New generator and third-party signups wait here until approved — they can&apos;t reach the app until then.
        </p>

        {pendingAccounts.length === 0 ? (
          <p className="mt-4 text-sm text-gray-500">No accounts waiting on approval.</p>
        ) : (
          <div className="mt-4 flex flex-col gap-3">
            {pendingAccounts.map((account) => (
              <Card
                key={account.userId}
                className={`p-5 ${account.userId === highlight ? "ring-2 ring-brand-blue" : ""}`}
              >
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="font-bold text-brand-navy break-all">{account.email}</p>
                    <p className="mt-1 text-xs text-gray-400">
                      Signed up {new Date(account.createdAt).toLocaleString()}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <form action={rejectAccountAction}>
                      <input type="hidden" name="userId" value={account.userId} />
                      <button
                        type="submit"
                        className="rounded-full border-2 border-red-500 px-5 py-2 text-sm font-semibold text-red-600 hover:bg-red-50"
                      >
                        Reject
                      </button>
                    </form>
                    <form action={approveAccountAction}>
                      <input type="hidden" name="userId" value={account.userId} />
                      <button
                        type="submit"
                        className="rounded-full px-5 py-2 text-sm font-semibold text-white bg-gradient-to-r from-brand-blue to-brand-green hover:opacity-90"
                      >
                        Approve
                      </button>
                    </form>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        )}

        {rejectedAccounts.length > 0 && (
          <details className="mt-4">
            <summary className="cursor-pointer text-sm font-medium text-gray-500">
              Rejected accounts ({rejectedAccounts.length})
            </summary>
            <div className="mt-3 flex flex-col gap-3">
              {rejectedAccounts.map((account) => (
                <Card key={account.userId} className="p-5">
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <p className="font-bold text-brand-navy break-all">{account.email}</p>
                      <p className="mt-1 text-xs text-gray-400">
                        Rejected {new Date(account.rejectedAt).toLocaleString()}
                      </p>
                    </div>
                    <form action={approveAccountAction} className="shrink-0">
                      <input type="hidden" name="userId" value={account.userId} />
                      <button
                        type="submit"
                        className="rounded-full px-5 py-2 text-sm font-semibold text-white bg-gradient-to-r from-brand-blue to-brand-green hover:opacity-90"
                      >
                        Approve anyway
                      </button>
                    </form>
                  </div>
                </Card>
              ))}
            </div>
          </details>
        )}
      </div>


      <div className="mt-10">
        <h2 className="text-xl font-bold text-brand-navy">Exception report delivery</h2>
        <Card className={`mt-3 p-4 ${exceptionSettings.testMode ? "border-l-4 border-red-500" : "border-l-4 border-green-600"}`}>
          <p className="text-sm font-semibold">
            {exceptionSettings.testMode
              ? `Test mode is ON: every exception letter goes only to ${exceptionSettings.testAddress ?? "(no address saved, so nothing can be sent)"}.`
              : "Test mode is OFF: letters go to the real agency, facility and transporter addresses."}
          </p>
          <form action={saveExceptionSettingsAction} className="mt-3 grid gap-2 sm:grid-cols-2">
            <label className="text-xs text-gray-600">
              Mode
              <select name="testMode" defaultValue={exceptionSettings.testMode ? "on" : "off"} className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm">
                <option value="on">Test mode on (safe)</option>
                <option value="off">Test mode off (real recipients)</option>
              </select>
            </label>
            <label className="text-xs text-gray-600">
              Test address
              <input name="testAddress" type="email" defaultValue={exceptionSettings.testAddress ?? ""} className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm" />
            </label>
            <label className="text-xs text-gray-600 sm:col-span-2">
              Only to turn test mode off: type SEND TO REAL RECIPIENTS
              <input name="confirmLive" autoComplete="off" className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm" />
            </label>
            <div className="sm:col-span-2">
              <button type="submit" className="rounded-full border-2 border-brand-blue px-4 py-1.5 text-sm font-semibold text-brand-blue hover:bg-brand-tint">
                Save delivery setting
              </button>
            </div>
          </form>
        </Card>
        <Card className="mt-3 flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-brand-navy">Automatic facility emails (day 35 and day 45)</p>
            <p className="mt-1 text-sm text-gray-600">
              Currently <strong>{autoFacilityEmails ? "ON" : "OFF"}</strong>. When on, the daily job emails the designated
              facility. Test mode above applies to these emails too.
            </p>
          </div>
          <form action={saveAutoFacilityEmailsAction}>
            <input type="hidden" name="enabled" value={(!autoFacilityEmails).toString()} />
            <button type="submit" className="rounded-full border-2 border-brand-blue px-4 py-1.5 text-sm font-semibold text-brand-blue hover:bg-brand-tint">
              {autoFacilityEmails ? "Turn off" : "Turn on"}
            </button>
          </form>
        </Card>
        <Card className="mt-3 p-4">
          <p className="text-sm font-semibold text-brand-navy">Before going live (docs/go-live-checklist.md)</p>
          <ul className="mt-1 list-disc pl-5 text-sm text-gray-700">
            <li>Fill in the real state agency address for each state below (Virginia is the test address for now).</li>
            <li>Add default emails for the designated facilities and transporters you ship to (below).</li>
            <li>Then switch test mode off here.</li>
          </ul>
        </Card>

        <h3 className="mt-6 text-lg font-bold text-brand-navy">Default facility and transporter emails</h3>
        <p className="mt-1 text-gray-600">
          Stored by EPA site ID. They prefill the review screen ahead of the email on file in RCRAInfo and only reach the
          company once test mode is off.
        </p>
        <div className="mt-3 flex flex-col gap-3">
          {exceptionContacts.map((c) => (
            <Card key={c.epaSiteId} className="flex flex-wrap items-center justify-between gap-2 p-3">
              <span className="text-sm">
                <strong>{c.name}</strong> ({c.kind}, {c.epaSiteId}): {c.email}
              </span>
              <form action={deleteExceptionContactAction}>
                <input type="hidden" name="epaSiteId" value={c.epaSiteId} />
                <button type="submit" className="text-sm text-red-600 underline">Remove</button>
              </form>
            </Card>
          ))}
          <Card className="p-4">
            <form action={saveExceptionContactAction} className="grid gap-2 sm:grid-cols-[8rem_1fr_1fr_1fr_auto] sm:items-end">
              <label className="text-xs text-gray-600">
                Type
                <select name="kind" className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm">
                  <option value="facility">Facility</option>
                  <option value="transporter">Transporter</option>
                </select>
              </label>
              <label className="text-xs text-gray-600">
                EPA site ID
                <input name="epaSiteId" required placeholder="VAD000000000" className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm uppercase" />
              </label>
              <label className="text-xs text-gray-600">
                Company name
                <input name="name" required className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm" />
              </label>
              <label className="text-xs text-gray-600">
                Email
                <input name="email" type="email" required className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm" />
              </label>
              <button type="submit" className="rounded-full border-2 border-brand-blue px-4 py-1.5 text-sm font-semibold text-brand-blue hover:bg-brand-tint">
                Save
              </button>
            </form>
          </Card>
        </div>
      </div>

      <div className="mt-10">
        <h2 className="text-xl font-bold text-brand-navy">Exception report agencies</h2>
        <p className="mt-1 text-gray-600">
          The state agency address that exception report letters go to, by generator state. Nothing is built in: a state
          with no address makes the sender type one. Leave the email blank to clear it.
        </p>
        <div className="mt-4 flex flex-col gap-3">
          {[...agencies, { stateCode: "", agencyName: "", email: null, sendStateLetter: false }].map((a) => (
            <Card key={a.stateCode || "new"} className="p-4">
              <form action={saveExceptionAgencyAction} className="grid gap-2 sm:grid-cols-[4rem_1fr_1fr_auto] sm:items-end">
                <label className="text-xs text-gray-600">
                  State
                  <input name="stateCode" defaultValue={a.stateCode} readOnly={!!a.stateCode} maxLength={2} required placeholder="VA"
                    className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm uppercase" />
                </label>
                <label className="text-xs text-gray-600">
                  Agency name
                  <input name="agencyName" defaultValue={a.agencyName} required
                    className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm" />
                </label>
                <label className="text-xs text-gray-600">
                  Email {a.stateCode && !a.email && <span className="text-amber-700">(not set)</span>}
                  <input name="email" type="email" defaultValue={a.email ?? ""}
                    className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm" />
                </label>
                <button type="submit" className="rounded-full border-2 border-brand-blue px-4 py-1.5 text-sm font-semibold text-brand-blue hover:bg-brand-tint">
                  {a.stateCode ? "Save" : "Add state"}
                </button>
              </form>
              {a.stateCode && (
                <form action={saveStateLetterAction} className="mt-3 flex flex-wrap items-center gap-3 border-t border-gray-100 pt-3">
                  <input type="hidden" name="stateCode" value={a.stateCode} />
                  <input type="hidden" name="enabled" value={(!a.sendStateLetter).toString()} />
                  <span className="text-sm text-gray-700">
                    Send state agency letter: <strong>{a.sendStateLetter ? "ON" : "OFF"}</strong>
                  </span>
                  <button type="submit" className="text-sm font-semibold text-brand-blue underline">
                    {a.sendStateLetter ? "Turn off" : "Turn on"}
                  </button>
                </form>
              )}
            </Card>
          ))}
        </div>
      </div>

      <div className="mt-10">
        <h2 className="text-xl font-bold text-brand-navy">Feature flags</h2>
        <p className="mt-1 text-gray-600">
          Toggle risky/in-progress features on or off in production, instantly — no redeploy needed.
        </p>
      </div>

      <div className="mt-4 flex flex-col gap-3">
        {flags.map((flag) => {
          const meta = FLAG_LABELS[flag.key] ?? { label: flag.key, description: "" };
          return (
            <Card key={flag.key} className="p-5">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="font-bold text-brand-navy">{meta.label}</p>
                  {meta.description && <p className="mt-1 text-sm text-gray-600">{meta.description}</p>}
                  <p className="mt-2 text-xs text-gray-400">
                    Currently: <span className="font-semibold">{flag.enabled ? "ON" : "OFF"}</span> · last
                    changed {new Date(flag.updatedAt).toLocaleString()}
                  </p>
                </div>
                <form action={toggleFeatureFlagAction} className="shrink-0">
                  <input type="hidden" name="key" value={flag.key} />
                  <input type="hidden" name="enabled" value={(!flag.enabled).toString()} />
                  <button
                    type="submit"
                    className={`rounded-full px-5 py-2 text-sm font-semibold transition ${
                      flag.enabled
                        ? "border-2 border-red-500 text-red-600 hover:bg-red-50"
                        : "text-white bg-gradient-to-r from-brand-blue to-brand-green hover:opacity-90"
                    }`}
                  >
                    {flag.enabled ? "Turn off" : "Turn on"}
                  </button>
                </form>
              </div>
            </Card>
          );
        })}
      </div>

      <div className="mt-10">
        <TiersSection initialAccounts={accountsForTier} />
      </div>

      <div className="mt-10">
        <AdminsSection initialAdmins={admins} myAdminRole={myAdminRole} />
      </div>
    </div>
  );
}
