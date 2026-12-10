import Link from "next/link";
import { FacilityFollowup } from "@/app/manifests/FacilityFollowup";
import { letterAccess } from "@/lib/exceptionReport/recipients";
import { manualStageFor } from "@/lib/exceptionReport/followup";
import { shipmentDatesOf, type AgeGroup, type OpenManifestGroups } from "@/lib/manifestSync/openManifests";
import { exceptionClockStart } from "@/lib/exceptionReportTiming";
import type { RejectionKind } from "@/lib/manifestSync/sync";
import type { FollowupHistory } from "@/services/followupRepository";
import type { LocalManifestRecord } from "@/services/manifestRepository";
import { RefreshFromEpaButton } from "./RefreshFromEpaButton";

const TONE: Record<AgeGroup["tone"], { border: string; heading: string; background: string }> = {
  neutral: { border: "#d1d5db", heading: "#374151", background: "#ffffff" },
  info: { border: "#2563eb", heading: "#1e40af", background: "#eff6ff" },
  warn: { border: "#a15c00", heading: "#7a4600", background: "#fff4e0" },
  danger: { border: "#c0392b", heading: "#8a2a1f", background: "#fdecea" },
};

const NO_HISTORY: FollowupHistory = { sent: {}, noFacilityEmail: false };

function checkedLine(m: LocalManifestRecord): string {
  const at = m.epa_checked_at ?? m.last_synced_at;
  return at ? `Checked with EPA ${new Date(at).toLocaleDateString()}` : "Not checked with EPA yet";
}

export interface OpenManifestsSectionProps {
  grouped: OpenManifestGroups<LocalManifestRecord>;
  followups: Map<string, FollowupHistory>;
  /** Only the manifest's owner can email the facility (a team member sees the rows without the button). */
  canEmail: boolean;
  letterStates: Set<string>;
  isAdmin: boolean;
  testMode: boolean;
  sentLetters: Map<string, { sentAt: string }>;
  /** The daily check stopped for this account because EPA refused its saved key. */
  keyRejection: { at: string; kind: RejectionKind } | null;
}

export function OpenManifestsSection(props: OpenManifestsSectionProps) {
  const { grouped, keyRejection } = props;
  return (
    <section aria-labelledby="open-manifests-heading" className="mb-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 id="open-manifests-heading" className="text-2xl font-bold text-brand-navy">
            Open manifests
          </h1>
          <p className="mt-1 text-sm text-gray-600">
            {grouped.openCount === 0
              ? "Nothing open: every manifest has a facility signature or is closed."
              : `${grouped.openCount} without a facility signature, grouped by days since the transporter picked the waste up. Checked with EPA daily.`}
          </p>
        </div>
        <RefreshFromEpaButton />
      </div>

      {keyRejection && (
        <div role="alert" className="mt-3 rounded-md border border-red-300 bg-red-50 px-4 py-2 text-sm text-red-800">
          EPA {keyRejection.kind === "locked" ? "locked" : "refused"} your saved RCRAInfo key on{" "}
          {new Date(keyRejection.at).toLocaleDateString()}, so the daily check is paused for your account. Save new keys
          in{" "}
          <Link href="/settings" className="font-semibold underline">
            Settings
          </Link>{" "}
          to restart it.
        </div>
      )}

      {grouped.openCount > 0 && (
        <div className="mt-4 flex flex-col gap-3">
          {grouped.groups.map(({ group, items }) => (
            <GroupCard key={group.id} group={group} items={items} {...props} />
          ))}
          {grouped.notShipped.length > 0 && (
            <details className="rounded-md border border-gray-200 bg-white px-4 py-2 text-sm">
              <summary className="cursor-pointer font-semibold text-gray-700">
                Not shipped yet ({grouped.notShipped.length}): no transporter signature, so the clock hasn&apos;t started
              </summary>
              <ul className="mt-2 flex flex-col gap-1">
                {grouped.notShipped.map((m) => (
                  <li key={m.id} className="text-gray-700">
                    <Link href={`/manifests?mtn=${encodeURIComponent(m.epa_mtn)}`} className="font-semibold text-brand-blue hover:underline">
                      {m.epa_mtn}
                    </Link>{" "}
                    <span className="text-gray-500">
                      {m.generator_name ?? "Generator"} → {m.designated_facility_name ?? "facility"} · {m.epa_status ?? "status unknown"}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </section>
  );
}

function GroupCard({
  group,
  items,
  followups,
  canEmail,
  letterStates,
  isAdmin,
  testMode,
  sentLetters,
}: OpenManifestsSectionProps & { group: AgeGroup; items: { row: LocalManifestRecord; days: number }[] }) {
  const tone = TONE[group.tone];
  return (
    <div className="rounded-md border-l-4 border px-4 py-3" style={{ borderColor: tone.border, background: tone.background }}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-bold" style={{ color: tone.heading }}>
          {group.title} <span className="font-normal text-gray-600">· {group.range}</span>
        </h2>
        <span className="text-sm font-semibold" style={{ color: tone.heading }}>
          {items.length}
        </span>
      </div>
      {items.length > 0 && <p className="mt-1 text-xs text-gray-700">{group.action}</p>}
      {items.length === 0 ? (
        <p className="mt-1 text-xs text-gray-500">None.</p>
      ) : (
        <ul className="mt-2 flex flex-col divide-y divide-gray-200 rounded bg-white">
          {items.map(({ row: m, days }) => {
            const memoHref = `/manifests/exception-memo?mtn=${encodeURIComponent(m.epa_mtn)}`;
            const letter = letterAccess(letterStates.has(m.generator_state ?? ""), isAdmin, testMode);
            const sentLetter = sentLetters.get(m.epa_mtn);
            const showEmail = group.id !== "open";
            return (
              <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <div className="min-w-0">
                  <Link href={`/manifests?mtn=${encodeURIComponent(m.epa_mtn)}`} className="font-semibold text-brand-blue hover:underline">
                    {m.epa_mtn}
                  </Link>
                  <span className="ml-2 rounded bg-gray-100 px-1.5 py-0.5 text-xs font-semibold text-gray-700">
                    Day {days}
                  </span>
                  <p className="truncate text-xs text-gray-600">
                    {m.generator_name ?? "Generator"} → {m.designated_facility_name ?? "facility"}
                    {group.id === "followup" && m.transporter_names ? ` · Transporter: ${m.transporter_names}` : ""}
                  </p>
                  <p className="text-xs text-gray-400">{checkedLine(m)}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {(group.id === "prepare" || group.id === "file") && (
                    <Link
                      href={memoHref}
                      className="rounded px-2 py-1 text-xs font-semibold text-white hover:opacity-90"
                      style={{ background: group.id === "file" ? "#c0392b" : "#a15c00" }}
                    >
                      {group.id === "file" ? "File: print exception memo" : "Print exception memo"}
                    </Link>
                  )}
                  {group.id === "file" && sentLetter && (
                    <span className="text-xs font-semibold" style={{ color: "#2e7d32" }}>
                      ✔ Letter sent {new Date(sentLetter.sentAt).toLocaleDateString()}
                    </span>
                  )}
                  {group.id === "file" && letter !== "off" && (
                    <Link
                      href={`/manifests/exception-report?mtn=${encodeURIComponent(m.epa_mtn)}${sentLetter ? "&resend=1" : ""}`}
                      className="text-xs font-semibold text-brand-blue underline"
                    >
                      {sentLetter ? "Resend state letter" : "Email the state agency"}
                      {letter === "admin-test" ? " (off for this state)" : ""}
                    </Link>
                  )}
                  {showEmail && (
                    <FacilityFollowup
                      mtn={m.epa_mtn}
                      history={followups.get(m.epa_mtn) ?? NO_HISTORY}
                      canSend={canEmail && manualStageFor(days) !== null}
                      clockStart={exceptionClockStart(shipmentDatesOf(m))}
                    />
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
