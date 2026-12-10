import Image from "next/image";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { decryptMmin, listManifestIdsWithDocuments, listManifestsForUser } from "@/services/manifestRepository";
import { listActiveLdrNoticesByMtn } from "@/services/ldrRepository";
import { listDriverSignInfoByMtn } from "@/services/driverSignRepository";
import { listGeneratorSignInfoByMtn } from "@/services/generatorSignRepository";
import { getOnboardingProgress } from "@/services/onboardingRepository";
import { resolveEffectiveUserId, getActiveTeamMembershipForUser } from "@/services/teamRepository";
import { getSiteFilterOptions } from "@/lib/siteFilterOptions";
import { SiteFilterLinks } from "@/components/SiteFilterLinks";
import { brand } from "@/lib/brandColors";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { SendForSignature } from "@/components/SendForSignature";
import { getExceptionSettings, getLatestSentByMtn, listStateLetterStates } from "@/services/exceptionReportRepository";
import { listFollowups, summarizeFollowups, type FollowupRow } from "@/services/followupRepository";
import { FacilityFollowup } from "@/app/manifests/FacilityFollowup";
import { isAdminEmail } from "@/lib/admin";
import { letterAccess } from "@/lib/exceptionReport/recipients";
import { manualStageFor } from "@/lib/exceptionReport/followup";
import { AccountStatusCard } from "@/components/AccountStatusCard";
import { deriveManifestBadge } from "@/lib/manifestStatusBadge";
import { exceptionClockDays, exceptionClockStart, getExceptionReportAlert } from "@/lib/exceptionReportTiming";
import { groupOpenManifests } from "@/lib/manifestSync/openManifests";
import { getSyncState } from "@/services/manifestSyncService";
import { OpenManifestsSection } from "./OpenManifestsSection";
import { formatElapsedHours, getTransporterTimingInfo, TRANSPORTER_TIMING_COLOR } from "@/lib/transporterTiming";

/**
 * Reads from the local `manifests` mirror table rather than RCRAInfo's API
 * — no live per-row API calls needed to render a list, unlike the lookup
 * page which always fetches fresh from EPA for full detail. Data here can
 * lag slightly behind EPA's actual current status until the next time a
 * given manifest is looked up or signed (see `recordManifestLocally` in
 * manifestRepository.ts for how the mirror gets refreshed).
 */
/** The "Refresh from EPA" server action runs under this page; it stops itself well before this. */
export const maxDuration = 60;

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ site?: string }>;
}) {
  const { site: siteFilter = "" } = await searchParams;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Team-aware: a team member's dashboard shows the team owner's shared
  // workspace, not their own (usually credential-less) account -- see
  // team_members' additive RLS policies. No blended view.
  const effectiveUserId = user ? await resolveEffectiveUserId(supabase, user.id) : null;
  const teamMembership = user ? await getActiveTeamMembershipForUser(supabase, user.id) : null;

  const allManifests = effectiveUserId ? await listManifestsForUser(supabase, effectiveUserId) : [];
  const siteOptions = effectiveUserId ? await getSiteFilterOptions(supabase, effectiveUserId) : [];
  // Filtered before any of the batched per-manifest lookups below, so
  // those only ever run against what's actually being shown -- cheaper,
  // not just fewer rows rendered.
  const manifests = siteFilter ? allManifests.filter((m) => m.generator_epa_site_id === siteFilter) : allManifests;
  const sentExceptionReports = user ? await getLatestSentByMtn(supabase, user.id) : new Map();

  // Both batched (one query each, not one per row) so the dashboard stays
  // fast and local-only regardless of list length -- see each function's
  // own comment for why.
  const manifestIdsWithDocuments = user
    ? await listManifestIdsWithDocuments(supabase, manifests.map((m) => m.id))
    : new Set<string>();
  const ldrNoticesByMtn = effectiveUserId
    ? await listActiveLdrNoticesByMtn(supabase, effectiveUserId, manifests.map((m) => m.epa_mtn))
    : {};
  const driverSignInfoByMtn = user
    ? await listDriverSignInfoByMtn(supabase, manifests.map((m) => m.epa_mtn))
    : {};
  const generatorSignInfoByMtn = user
    ? await listGeneratorSignInfoByMtn(supabase, manifests.map((m) => m.epa_mtn))
    : {};
  let onboardingProgress = effectiveUserId ? await getOnboardingProgress(supabase, effectiveUserId) : null;
  // Keys saved in Settings before Settings recorded it: show them as saved (not verified) rather than missing.
  if (onboardingProgress && effectiveUserId && !onboardingProgress.apiCredentialsEnteredAt) {
    const { data: savedKeys } = await supabase
      .from("user_credentials")
      .select("updated_at")
      .eq("user_id", effectiveUserId)
      .maybeSingle();
    if (savedKeys) onboardingProgress = { ...onboardingProgress, apiCredentialsEnteredAt: savedKeys.updated_at ?? "saved" };
  }
  const exceptionSettings = await getExceptionSettings(supabase);
  const letterStates = user ? await listStateLetterStates(supabase) : new Set<string>();
  const isAdmin = isAdminEmail(user?.email);
  // A failed read must not take the dashboard down.
  const followups = user ? await listFollowups(supabase, user.id).catch((): FollowupRow[] => []) : [];
  // Open manifests section (status sync). History and the button belong to the signed-in user's own rows.
  const grouped = groupOpenManifests(manifests);
  const followupHistory = new Map(
    grouped.groups.flatMap((g) => g.items).map(({ row }) => [
      row.epa_mtn,
      summarizeFollowups(followups.filter((f) => f.epaMtn === row.epa_mtn), exceptionSettings.testMode),
    ])
  );
  const syncState = user && effectiveUserId === user.id ? await getSyncState(supabase, user.id).catch(() => null) : null;
  const keyRejection =
    syncState?.keyRejectedAt && syncState.keyRejectedKind
      ? { at: syncState.keyRejectedAt, kind: syncState.keyRejectedKind }
      : null;
  const datesOf = (m: (typeof manifests)[number]) => ({
    generatorSignedAt: m.generator_signed_at,
    firstTransporterSignedAt: m.first_transporter_signed_at,
    transporterSignedAt: m.transporter_signed_at,
    facilitySignedAt: m.facility_signed_at,
  });

  const receivedCount = manifests.filter(
    (m) => deriveManifestBadge(m.generator_signed_at, m.transporter_signed_at, m.facility_signed_at)?.variant === "received"
  ).length;
  const overdueCount = manifests.filter(
    (m) => deriveManifestBadge(m.generator_signed_at, m.transporter_signed_at, m.facility_signed_at)?.variant === "overdue"
  ).length;
  const activeCount = manifests.length - receivedCount;
  const exceptionAlerts = allManifests
    .map((m) => ({
      mtn: m.epa_mtn,
      alert: getExceptionReportAlert(datesOf(m), m.epa_status),
    }))
    .filter((x): x is { mtn: string; alert: NonNullable<typeof x.alert> } => x.alert !== null);
  const filingDueCount = exceptionAlerts.filter((x) => x.alert.stage === "file").length;
  const searchCount = exceptionAlerts.length - filingDueCount;

  return (
    <div className="mx-auto w-full max-w-3xl px-6 py-10">
      {teamMembership && (
        <div className="mb-4 rounded-md bg-amber-50 border border-amber-200 px-4 py-2 text-sm text-amber-800">
          You&apos;re working in <strong>{teamMembership.ownerEmail}</strong>&apos;s workspace as a team
          member — everything you see and create here belongs to their account.
        </div>
      )}
      {user && (
        <OpenManifestsSection
          grouped={grouped}
          followups={followupHistory}
          canEmail={effectiveUserId === user.id}
          letterStates={letterStates}
          isAdmin={isAdmin}
          testMode={exceptionSettings.testMode}
          sentLetters={sentExceptionReports}
          keyRejection={keyRejection}
        />
      )}
      {user && onboardingProgress && (
        <div className="mb-6">
          <AccountStatusCard email={user.email ?? ""} progress={onboardingProgress} />
        </div>
      )}

      {exceptionAlerts.length > 0 && (
        <div
          role="alert"
          className="mb-6 rounded-md border px-4 py-3 text-sm"
          style={{
            backgroundColor: filingDueCount > 0 ? "#fdecea" : "#fff4e0",
            borderColor: filingDueCount > 0 ? "#c0392b" : "#a15c00",
            color: filingDueCount > 0 ? "#8a2a1f" : "#7a4600",
          }}
        >
          <strong>
            {filingDueCount > 0
              ? `${filingDueCount} manifest${filingDueCount === 1 ? "" : "s"} past 60 days with no signed facility copy: Exception Report due.`
              : ""}
            {filingDueCount > 0 && searchCount > 0 ? " " : ""}
            {searchCount > 0
              ? `${searchCount} manifest${searchCount === 1 ? "" : "s"} past 45 days: find the signed copy before day 60.`
              : ""}
          </strong>{" "}
          Since 12/1/2025, small and large quantity generators file Exception Reports electronically in e-Manifest
          (Certifier role, no fee). Very small quantity generators are not required to file. Statuses here can lag
          EPA, so confirm in e-Manifest before filing.{" "}
          <Link href="/university/manifests-and-dot" className="underline">
            How exception reports work
          </Link>
          <ul className="mt-2 list-disc pl-5">
            {exceptionAlerts.map(({ mtn, alert }) => (
              <li key={mtn}>
                <Link href={`/manifests?mtn=${encodeURIComponent(mtn)}`} className="font-semibold underline">
                  {mtn}
                </Link>{" "}
                — {alert.label}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-brand-navy">All your manifests</h2>
          <p className="mt-1 text-gray-600">
            Every manifest you&apos;ve saved or signed through ManifestMate, in one place.
          </p>
          {manifests.length > 0 && (
            <p className="mt-1 text-sm text-gray-500">
              {activeCount} active{overdueCount > 0 ? `, ${overdueCount} overdue` : ""}
            </p>
          )}
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" href="/scan">
            📷 Scan drums → add lines
          </Button>
          <Button href="/manifests/new">+ New manifest</Button>
        </div>
      </div>

      <SiteFilterLinks basePath="/dashboard" sites={siteOptions} current={siteFilter} />

      {manifests.length === 0 ? (
        <p className="mt-8 text-gray-600">
          No manifests yet —{" "}
          <Link href="/manifests/new" className="text-brand-blue hover:underline">
            create your first one
          </Link>
          .
        </p>
      ) : (
        <div className="mt-8 flex flex-col gap-3">
          {manifests.map((m) => {
            const badge = deriveManifestBadge(
              m.generator_signed_at,
              m.transporter_signed_at,
              m.facility_signed_at
            );
            const ldrNotice = ldrNoticesByMtn[m.epa_mtn];
            const driverInfo = driverSignInfoByMtn[m.epa_mtn];
            const generatorInfo = generatorSignInfoByMtn[m.epa_mtn];
            const mmin = decryptMmin(m.mmin_encrypted);
            const exceptionAlert = getExceptionReportAlert(datesOf(m), m.epa_status);
            const clockDays = exceptionClockDays(datesOf(m), m.epa_status);
            const letter = letterAccess(letterStates.has(m.generator_state ?? ""), isAdmin, exceptionSettings.testMode);
            const sentLetter = sentExceptionReports.get(m.epa_mtn);

            return (
              <Card key={m.id} className="p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link
                      href={`/manifests?mtn=${encodeURIComponent(m.epa_mtn)}`}
                      className="font-bold text-brand-blue hover:underline"
                    >
                      {m.epa_mtn}
                    </Link>
                    <p className="mt-0.5 truncate text-sm text-gray-600">
                      {m.generator_name ?? "—"} → {m.designated_facility_name ?? "—"}
                    </p>
                    {m.transporter_names && (
                      <p className="truncate text-xs text-gray-400">via {m.transporter_names}</p>
                    )}
                    {mmin && (
                      <p className="truncate text-xs font-semibold text-gray-500">🔑 MMIN: {mmin}</p>
                    )}
                    {generatorInfo && (
                      <p className="truncate text-xs text-gray-400">
                        📝 {generatorInfo.signerName} · {new Date(generatorInfo.signedAt).toLocaleDateString()}
                      </p>
                    )}
                    {driverInfo && (
                      <p className="truncate text-xs text-gray-400">
                        🚚 {driverInfo.driverName}
                        {driverInfo.driverIdNumber && ` · ID ${driverInfo.driverIdNumber}`}
                        {driverInfo.truckNumber && ` · Truck ${driverInfo.truckNumber}`}
                        {" · "}
                        {new Date(driverInfo.signedAt).toLocaleDateString()}
                      </p>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-3">
                    {badge && <Badge variant={badge.variant}>{badge.label}</Badge>}
                    <SignatureDots
                      generatorSignedAt={m.generator_signed_at}
                      transporterSignedAt={m.transporter_signed_at}
                      facilitySignedAt={m.facility_signed_at}
                    />
                    <div className="flex flex-col items-center gap-1.5">
                      {manifestIdsWithDocuments.has(m.id) && (
                        <Link
                          href={`/api/manifests/${encodeURIComponent(m.epa_mtn)}/attachments`}
                          title="View/print the signed manifest"
                          aria-label="View/print the signed manifest"
                          className="flex h-7 w-7 items-center justify-center rounded-full border text-sm"
                          style={{ borderColor: brand.blue }}
                        >
                          🖨️
                        </Link>
                      )}
                      {ldrNotice && (
                        <Link
                          href={`/ldr/${ldrNotice.id}`}
                          title="LDR notice on file — do not land dispose without required treatment"
                          aria-label="LDR notice on file"
                        >
                          <Image
                            src="/no-trash.jpeg"
                            alt="LDR notice on file"
                            width={28}
                            height={28}
                            className="h-7 w-7 rounded-full object-contain"
                          />
                        </Link>
                      )}
                    </div>
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <TransporterElapsed
                      transporterSignedAt={m.transporter_signed_at}
                      facilitySignedAt={m.facility_signed_at}
                    />
                    {exceptionAlert && (
                      <span
                        className="text-xs font-semibold"
                        title={exceptionAlert.detail}
                        style={{ color: exceptionAlert.stage === "file" ? "#c0392b" : "#a15c00" }}
                      >
                        ⚠ {exceptionAlert.label}
                      </span>
                    )}
                    {exceptionAlert?.stage === "file" && (
                      <>
                        <Link
                          href={`/manifests/exception-memo?mtn=${encodeURIComponent(m.epa_mtn)}`}
                          className="rounded px-2 py-1 text-xs font-semibold text-white hover:opacity-90"
                          style={{ background: "#c0392b" }}
                        >
                          Print exception memo
                        </Link>
                        {sentLetter && (
                          <span className="text-xs font-semibold" style={{ color: "#2e7d32" }}>
                            ✔ Exception report sent {new Date(sentLetter.sentAt).toLocaleDateString()}
                          </span>
                        )}
                        {letter !== "off" && (
                          <Link
                            href={`/manifests/exception-report?mtn=${encodeURIComponent(m.epa_mtn)}${sentLetter ? "&resend=1" : ""}`}
                            className="text-xs font-semibold text-brand-blue underline"
                          >
                            {sentLetter ? "Resend letter" : "Email a letter to the state agency"}
                            {letter === "admin-test" ? " (Off for this state)" : ""}
                          </Link>
                        )}
                      </>
                    )}
                    <FacilityFollowup
                      mtn={m.epa_mtn}
                      history={summarizeFollowups(followups.filter((f) => f.epaMtn === m.epa_mtn), exceptionSettings.testMode)}
                      canSend={clockDays !== null && manualStageFor(clockDays) !== null}
                      clockStart={exceptionClockStart(datesOf(m))}
                    />
                    {ldrNotice ? (
                      <Link
                        href={`/ldr/${ldrNotice.id}`}
                        className="text-xs font-semibold hover:underline"
                        style={{ color: brand.green }}
                      >
                        📋 LDR notice on file
                      </Link>
                    ) : (
                      <Link
                        href={`/ldr/new?mtn=${encodeURIComponent(m.epa_mtn)}`}
                        className="text-xs font-semibold hover:underline"
                        style={{ color: brand.blue }}
                      >
                        + Create LDR notice
                      </Link>
                    )}
                  </div>
                  <div className="flex items-center gap-3 text-xs text-gray-400">
                    <span>Updated {new Date(m.updated_at).toLocaleString()}</span>
                    {!m.generator_signed_at && (
                      <Link
                        href={`/scan?mtn=${encodeURIComponent(m.epa_mtn)}`}
                        className="whitespace-nowrap rounded border px-3 py-1.5 font-semibold hover:bg-brand-tint"
                        style={{ borderColor: brand.blue, color: brand.blue }}
                      >
                        📷 Scan drums
                      </Link>
                    )}
                    <SendForSignature mtn={m.epa_mtn} />
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Compact G/T/F checkmarks for the dashboard's overview cards — the full
 * checkmark-plus-name-plus-date version lives on the lookup page
 * (SignatureChecklistItem in manifests/page.tsx). Reads from the local
 * mirror's generator_signed_at/transporter_signed_at/facility_signed_at
 * columns rather than live EPA data, so it can lag slightly behind until
 * the manifest is next looked up or signed (recordManifestLocally is what
 * refreshes these). Kept alongside the new derived status Badge rather
 * than replaced by it (MM1.1 handoff) — it's the clearest per-handler
 * detail.
 */
function SignatureDots({
  generatorSignedAt,
  transporterSignedAt,
  facilitySignedAt,
}: {
  generatorSignedAt: string | null;
  transporterSignedAt: string | null;
  facilitySignedAt: string | null;
}) {
  const roles: Array<{ label: string; signedAt: string | null }> = [
    { label: "G", signedAt: generatorSignedAt },
    { label: "T", signedAt: transporterSignedAt },
    { label: "F", signedAt: facilitySignedAt },
  ];

  return (
    <span className="inline-flex gap-1.5">
      {roles.map((role) => (
        <span
          key={role.label}
          title={role.signedAt ? `Signed ${new Date(role.signedAt).toLocaleString()}` : "Not signed yet"}
          className="flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-bold"
          style={{
            color: role.signedAt ? "white" : "#999",
            backgroundColor: role.signedAt ? brand.green : "#eee",
          }}
        >
          {role.label}
        </span>
      ))}
    </span>
  );
}

/**
 * Simple first slice of the deferred "72-hour relay timing" feature (see
 * private-notes/NEXT_SESSION.md item 6) -- just surfaces elapsed time since
 * the last transporter signed, color-cued against a rough 48h/72h scale.
 * Renders nothing until a transporter has actually signed.
 */
function TransporterElapsed({
  transporterSignedAt,
  facilitySignedAt,
}: {
  transporterSignedAt: string | null;
  facilitySignedAt: string | null;
}) {
  const info = getTransporterTimingInfo(transporterSignedAt, facilitySignedAt);
  if (!info) return <span />;

  return (
    <div
      className="text-xs"
      style={{ color: TRANSPORTER_TIMING_COLOR[info.severity] }}
      title={
        info.delivered
          ? "Time between the last transporter signature and the facility's signature"
          : "Time since the last transporter signature -- still in transit"
      }
    >
      {info.delivered ? "Delivered after " : ""}
      {formatElapsedHours(info.hours)}
      {!info.delivered ? " in transit" : ""}
    </div>
  );
}
