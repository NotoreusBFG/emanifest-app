"use client";

import { Suspense, useActionState, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  lookupManifestAction,
  refetchManifestAction,
  listStoredDocumentsAction,
  listRecentManifestSearchesAction,
  getWasteLineMetadataAction,
  type LookupManifestState,
  type StoredDocument,
} from "@/app/actions/manifestActions";
import type { RecentManifestSearch } from "@/services/manifestRepository";
import { getHandlerSignatureStatus, type Handler, type Manifest } from "@/lib/rcrainfo/types";
import { brand } from "@/lib/brandColors";
import { inputStyle, primaryButtonStyle, primaryLinkButtonStyle } from "@/lib/formStyles";
import { Card } from "@/components/ui/Card";
import { BackButton } from "@/components/BackButton";
import { SignManifestPanel } from "./SignManifestPanel";
import { SendForSignature } from "@/components/SendForSignature";
import { ExceptionReportAction } from "./ExceptionReportAction";
import { findActiveLdrNoticeAction } from "@/app/actions/ldrActions";
import type { LdrNotice, LdrWasteLineEntry } from "@/lib/ldr/types";
import { formatElapsedHours, getTransporterTimingInfo, TRANSPORTER_TIMING_COLOR } from "@/lib/transporterTiming";
import { GeneratorSearchPanel, type ResolvedGenerator } from "./GeneratorSearchPanel";
import { GeneratorManifestResults } from "./GeneratorManifestResults";
import { PrintLabelsFromManifestPanel } from "./PrintLabelsFromManifestPanel";

interface ManifestLookupPageClientProps {
  /** From the `generator_manifest_search` admin feature flag, resolved
   * server-side in page.tsx (a client component can't read it directly —
   * getFeatureFlag needs a server Supabase client). When off, the "By
   * generator" toggle doesn't render at all and the page behaves exactly as
   * it did before this feature existed, rather than showing a broken/dead
   * toggle. */
  generatorSearchEnabled: boolean;
}

// useSearchParams() (for the ?mtn= deep link from /dashboard) requires a
// Suspense boundary in the App Router, or the build fails.
export function ManifestLookupPageClient({ generatorSearchEnabled }: ManifestLookupPageClientProps) {
  return (
    <Suspense fallback={null}>
      <ManifestLookupPageInner generatorSearchEnabled={generatorSearchEnabled} />
    </Suspense>
  );
}

function ManifestLookupPageInner({ generatorSearchEnabled }: ManifestLookupPageClientProps) {
  const [state, formAction, isPending] = useActionState<LookupManifestState, FormData>(
    lookupManifestAction,
    null
  );

  // Held separately from `state` so a post-sign refresh can update what's
  // displayed without re-running the lookup form's own action/pending state.
  const [manifest, setManifest] = useState<Manifest | null>(null);

  // Bumped after every successful lookup so <RecentSearches> knows to
  // refetch — it's the source that just wrote the new "most recent" row.
  const [recentSearchesVersion, setRecentSearchesVersion] = useState(0);

  // "By generator" mode — plain useState toggle, same pattern as
  // login/page.tsx's signin/signup switch (no dedicated Tabs component in
  // this app). Kept entirely separate from the MTN-lookup state above.
  // Forced back to "mtn" whenever the flag is off, in case it was ever set
  // to "generator" while the flag was on and then got turned off mid-session.
  const [lookupMode, setLookupMode] = useState<"mtn" | "generator">("mtn");
  const effectiveMode = generatorSearchEnabled ? lookupMode : "mtn";
  const [resolvedGenerator, setResolvedGenerator] = useState<ResolvedGenerator | null>(null);

  useEffect(() => {
    if (state?.success) {
      setManifest(state.manifest);
      setRecentSearchesVersion((v) => v + 1);
    }
  }, [state]);

  const refresh = async () => {
    if (!manifest) return;
    const fresh = await refetchManifestAction(manifest.manifestTrackingNumber);
    if (fresh.success) setManifest(fresh.manifest);
  };

  // Deep link from the dashboard (/manifests?mtn=...) — loads straight into
  // full detail without the user re-typing/pasting the MTN into the form.
  // Also how clicking a "Recent searches" entry works, since those are
  // plain links to this same route with a different ?mtn=.
  const searchParams = useSearchParams();
  const deepLinkMtn = searchParams.get("mtn");

  useEffect(() => {
    if (deepLinkMtn) {
      refetchManifestAction(deepLinkMtn).then((result) => {
        if (result.success) {
          setManifest(result.manifest);
          setRecentSearchesVersion((v) => v + 1);
        }
      });
    }
  }, [deepLinkMtn]);

  return (
    <div style={{ maxWidth: "600px", margin: "40px auto", fontFamily: "sans-serif" }}>
      <p className="no-print" style={{ display: "flex", justifyContent: "space-between" }}>
        <BackButton fallbackHref="/dashboard" />
        <Link href="/manifests/new" style={primaryLinkButtonStyle}>+ Create manifest</Link>
      </p>
      <h1 className="no-print" style={{ color: brand.navy }}>Look up a manifest</h1>

      {generatorSearchEnabled && (
        <p className="no-print" style={{ display: "flex", gap: "16px", fontSize: "14px", marginBottom: "12px" }}>
          <button
            type="button"
            onClick={() => setLookupMode("mtn")}
            style={{
              background: "none",
              border: "none",
              padding: 0,
              cursor: "pointer",
              fontWeight: effectiveMode === "mtn" ? 700 : 400,
              color: effectiveMode === "mtn" ? brand.navy : brand.blue,
              textDecoration: effectiveMode === "mtn" ? "none" : "underline",
            }}
          >
            By tracking number
          </button>
          <button
            type="button"
            onClick={() => setLookupMode("generator")}
            style={{
              background: "none",
              border: "none",
              padding: 0,
              cursor: "pointer",
              fontWeight: effectiveMode === "generator" ? 700 : 400,
              color: effectiveMode === "generator" ? brand.navy : brand.blue,
              textDecoration: effectiveMode === "generator" ? "none" : "underline",
            }}
          >
            By generator
          </button>
        </p>
      )}

      {effectiveMode === "mtn" && (
        <>
          <p style={{ color: "#666" }}>
            Enter an e-Manifest tracking number to see its current status.
          </p>

          <form action={formAction} style={{ display: "flex", gap: "10px", marginBottom: "20px" }}>
            <input
              name="mtn"
              type="text"
              placeholder="e.g. 100091730ELC"
              required
              style={{ ...inputStyle, flex: 1 }}
            />
            <button type="submit" disabled={isPending} style={primaryButtonStyle(isPending)}>
              {isPending ? "Looking up..." : "Look up"}
            </button>
          </form>

          {state && !state.success && (
            <div style={{ color: "red" }}>
              <p style={{ margin: 0 }}>❌ {state.error}</p>
              {(state.errorKind === "locked" || state.errorKind === "invalid_credentials") && (
                <p style={{ margin: "6px 0 0", fontSize: "14px" }}>
                  {state.regenerateUrl && (
                    <>
                      <a href={state.regenerateUrl} target="_blank" rel="noopener noreferrer" style={{ color: brand.blue, textDecoration: "underline" }}>
                        Regenerate key
                      </a>
                      {" · "}
                    </>
                  )}
                  <Link href="/settings" style={{ color: brand.blue, textDecoration: "underline" }}>
                    Go to Settings
                  </Link>
                </p>
              )}
              {state.errorDetails && (
                <p style={{ margin: "6px 0 0", fontSize: "12px", color: "#6b7280" }}>Details: {state.errorDetails}</p>
              )}
            </div>
          )}

          <RecentSearches refreshKey={recentSearchesVersion} />

          {manifest && <ManifestSummary manifest={manifest} onSigned={refresh} />}
        </>
      )}

      {effectiveMode === "generator" && (
        <>
          <p className="no-print" style={{ color: "#666" }}>
            Search all of EPA&apos;s live manifest records for a generator, by name or EPA ID — not
            just manifests you&apos;ve looked up in ManifestMate before.
          </p>

          <div className="no-print">
            <GeneratorSearchPanel onResolved={setResolvedGenerator} />
          </div>

          {resolvedGenerator && <GeneratorManifestResults resolved={resolvedGenerator} />}
        </>
      )}
    </div>
  );
}

/**
 * Last 10 manifests looked up, created, or signed through ManifestMate
 * (see listRecentManifestSearchesAction) — each entry is a plain link back
 * to this same page with a different ?mtn=, which the deep-link effect
 * above already knows how to load.
 */
function RecentSearches({ refreshKey }: { refreshKey: number }) {
  const [recent, setRecent] = useState<RecentManifestSearch[] | null>(null);

  useEffect(() => {
    listRecentManifestSearchesAction().then(setRecent);
  }, [refreshKey]);

  if (!recent || recent.length === 0) return null;

  return (
    <div style={{ marginBottom: "24px" }}>
      <p style={{ fontSize: "13px", fontWeight: 600, color: brand.navy, margin: "0 0 6px" }}>
        Recent searches
      </p>
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "2px" }}>
        {recent.map((r) => (
          <li key={r.epaMtn}>
            <Link
              href={`/manifests?mtn=${encodeURIComponent(r.epaMtn)}`}
              style={{
                display: "flex",
                justifyContent: "space-between",
                gap: "10px",
                fontSize: "13px",
                padding: "3px 0",
                color: brand.blue,
              }}
            >
              <span style={{ fontWeight: 600 }}>{r.epaMtn}</span>
              <span style={{ color: "#888", fontWeight: 400, textAlign: "right" }}>
                {r.generatorName ?? "—"} → {r.designatedFacilityName ?? "—"}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ManifestSummary({
  manifest,
  onSigned,
}: {
  manifest: Manifest;
  onSigned: () => void;
}) {
  return (
    <Card className="p-5">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px" }}>
        <h2 style={{ margin: 0, color: brand.navy, fontSize: "28px", fontWeight: 800 }}>
          {manifest.manifestTrackingNumber}
        </h2>
        <SendForSignature mtn={manifest.manifestTrackingNumber} />
      </div>
      <p>
        <strong>Status:</strong> {manifest.status}
        {" · "}
        <strong>Submission type:</strong> {manifest.submissionType}
      </p>
      <ExceptionReportAction manifest={manifest} />
      <p style={{ color: "#666", fontSize: "14px" }}>
        Created {formatDate(manifest.createdDate)} · Updated {formatDate(manifest.updatedDate)}
        {manifest.shippedDate && <> · Shipped {formatDate(manifest.shippedDate)}</>}
        {manifest.receivedDate && <> · Received {formatDate(manifest.receivedDate)}</>}
      </p>

      <h3 style={{ color: brand.navy }}>Signatures</h3>
      <ul style={{ listStyle: "none", padding: 0, margin: "0 0 16px" }}>
        <SignatureChecklistItem label={`Generator — ${manifest.generator.name}`} handler={manifest.generator} />
        {manifest.transporters.map((t, i) => (
          <SignatureChecklistItem
            key={i}
            label={`Transporter${t.order ? ` ${t.order}` : ""} — ${t.name}`}
            handler={t}
          />
        ))}
        <SignatureChecklistItem
          label={`Designated facility — ${manifest.designatedFacility.name}`}
          handler={manifest.designatedFacility}
        />
      </ul>

      <TransporterElapsedNote manifest={manifest} />

      <h3 style={{ color: brand.navy }}>Generator</h3>
      <p>{manifest.generator.name} ({manifest.generator.epaSiteId})</p>

      <h3 style={{ color: brand.navy }}>Transporter{manifest.transporters.length > 1 ? "s" : ""}</h3>
      <ul>
        {manifest.transporters.map((t, i) => (
          <li key={i}>
            {t.name} ({t.epaSiteId}){t.order ? ` — order ${t.order}` : ""}
          </li>
        ))}
      </ul>

      <h3 style={{ color: brand.navy }}>Designated facility</h3>
      <p>
        {manifest.designatedFacility.name} ({manifest.designatedFacility.epaSiteId})
      </p>

      <h3 style={{ color: brand.navy }}>Waste lines</h3>
      <LabPackLinkedWasteLines manifest={manifest} />

      <PrintLabelsFromManifestPanel manifest={manifest} />

      <LdrStatus manifest={manifest} />

      <a
        href={`/api/manifests/${manifest.manifestTrackingNumber}/attachments`}
        style={{ color: brand.blue }}
      >
        Download attachments (PDF + docs, .zip)
      </a>
      <p style={{ fontSize: "13px", color: "#888", marginTop: "2px" }}>
        Live from EPA — always current, but re-fetches from RCRAInfo every time.
      </p>

      <StoredDocumentsList manifestTrackingNumber={manifest.manifestTrackingNumber} />

      <SignManifestPanel manifest={manifest} onSigned={onSigned} />
    </Card>
  );
}

/**
 * Waste line list, with a "Print Packing Slip" link on any line loaded
 * from an existing /lab-packs drum -- lets the printed manifest be handed
 * out alongside its packing slip(s). Local ManifestMate document only, not
 * part of what RCRAInfo generates.
 */
function LabPackLinkedWasteLines({ manifest }: { manifest: Manifest }) {
  const [labPackIdByLine, setLabPackIdByLine] = useState<Record<number, string>>({});

  useEffect(() => {
    getWasteLineMetadataAction(manifest.manifestTrackingNumber).then((metadata) => {
      const map: Record<number, string> = {};
      for (const [lineNumber, meta] of Object.entries(metadata)) {
        if (meta.labPackId) map[Number(lineNumber)] = meta.labPackId;
      }
      setLabPackIdByLine(map);
    });
  }, [manifest.manifestTrackingNumber]);

  return (
    <ul style={{ listStyle: "none", padding: 0 }}>
      {(manifest.wastes ?? []).map((w) => {
        const description = w.dotInformation?.printedDotInformation ?? w.wasteDescription;
        const containerType = w.quantity.containerType?.description ?? w.quantity.containerType?.code ?? "—";
        const unit = w.quantity.unitOfMeasurement.description ?? w.quantity.unitOfMeasurement.code;
        const wasteCodes = [
          ...(w.hazardousWaste?.federalWasteCodes ?? []),
          ...(w.hazardousWaste?.generatorWasteCodes ?? []),
        ]
          .map((c) => c.code)
          .join(", ");

        return (
          <li key={w.lineNumber} style={{ marginBottom: "10px" }}>
            <div>
              <strong>9.{w.lineNumber}</strong> {description}
            </div>
            <div style={{ fontSize: "13px", color: "#666" }}>
              10. {w.quantity.containerNumber ?? "—"} {containerType} &nbsp;·&nbsp; 11. {w.quantity.quantity}{" "}
              &nbsp;·&nbsp; 12. {unit} &nbsp;·&nbsp; 13. {wasteCodes || "—"}
            </div>
            {labPackIdByLine[w.lineNumber] && (
              <Link href={`/lab-packs/${labPackIdByLine[w.lineNumber]}`} target="_blank" style={{ color: brand.blue, fontSize: "13px" }}>
                Print packing slip
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Simple first slice of the deferred "72-hour relay timing" feature (see
 * docs/NEXT_SESSION.md item 6) -- elapsed time since the LATEST
 * transporter signature (matching the same "latest of all transporters"
 * convention as the dashboard's local mirror), color-cued against a rough
 * 48h/72h scale. Renders nothing until at least one transporter has signed.
 */
function TransporterElapsedNote({ manifest }: { manifest: Manifest }) {
  const transporterSignedAt = manifest.transporters
    .map((t) => getHandlerSignatureStatus(t).signatureDate)
    .filter((d): d is string => !!d)
    .sort()
    .at(-1);
  const facilitySignedAt = getHandlerSignatureStatus(manifest.designatedFacility).signatureDate ?? null;

  const info = getTransporterTimingInfo(transporterSignedAt ?? null, facilitySignedAt);
  if (!info) return null;

  return (
    <p style={{ fontSize: "13px", color: TRANSPORTER_TIMING_COLOR[info.severity], marginTop: "-8px", marginBottom: "16px" }}>
      {info.delivered ? "Delivered " : ""}
      {formatElapsedHours(info.hours)}
      {info.delivered ? " after the last transporter signature" : " since the last transporter signature — still in transit"}
    </p>
  );
}

/**
 * Land Disposal Restriction status for this manifest (40 CFR 268.7(a)) --
 * see "ldr schema.md" at the repo root. Entirely separate from EPA's
 * e-Manifest system; this only checks ManifestMate's own `ldr_notices`
 * table for an active notice matching this manifest's generator, facility,
 * and waste codes. Renders nothing if the manifest has no hazardous waste
 * codes at all -- LDR notices don't apply to a shipment with none.
 */
function LdrStatus({ manifest }: { manifest: Manifest }) {
  const [notice, setNotice] = useState<LdrNotice | null | undefined>(undefined);

  const wasteLines: LdrWasteLineEntry[] = (() => {
    const codes = new Set<string>();
    for (const w of manifest.wastes ?? []) {
      for (const c of w.hazardousWaste?.federalWasteCodes ?? []) codes.add(c.code);
    }
    // Only epaHazardousWasteNumbers actually matters here (this feeds
    // computeWasteCodeKey for the active-notice lookup, not notice
    // creation) -- manifestLineNumber/howManaged are placeholders to
    // satisfy the type.
    return codes.size > 0
      ? [{ manifestLineNumber: null, epaHazardousWasteNumbers: Array.from(codes), howManaged: "A" as const, wastewaterCategory: "nonwastewater" as const }]
      : [];
  })();

  useEffect(() => {
    if (wasteLines.length === 0) {
      setNotice(null);
      return;
    }
    findActiveLdrNoticeAction(manifest.generator.epaSiteId, manifest.designatedFacility.epaSiteId, wasteLines).then(
      setNotice
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-check only when the manifest itself (and thus its waste codes) changes
  }, [manifest.manifestTrackingNumber]);

  if (wasteLines.length === 0 || notice === undefined) return null;

  return (
    <div style={{ margin: "16px 0", padding: "10px 14px", background: brand.tint, borderRadius: "6px", fontSize: "13px" }}>
      <strong style={{ color: brand.navy }}>Land Disposal Restriction (LDR):</strong>{" "}
      {notice ? (
        <span>
          ✅ Active notice on file (prepared {notice.preparedDate}
          {notice.certifications.length > 0
            ? `, with ${notice.certifications.length} certification${notice.certifications.length > 1 ? "s" : ""}`
            : ""}
          ).{" "}
          <Link href={`/ldr/${notice.id}`} style={{ color: brand.blue }}>
            View →
          </Link>
        </span>
      ) : (
        <span>
          No LDR notice on file for this generator/facility/waste combination yet.{" "}
          <Link href={`/ldr/new?mtn=${encodeURIComponent(manifest.manifestTrackingNumber)}`} style={{ color: brand.blue }}>
            File one →
          </Link>
        </span>
      )}
    </div>
  );
}

/**
 * Documents ManifestMate has already fetched and stored (currently:
 * populated after a successful sign — see fetchAndStoreManifestDocuments
 * in manifestRepository.ts). Separate from the "Download attachments"
 * link above, which always re-fetches live from EPA — this is the
 * "repository" half: works even if EPA's attachments endpoint is slow or
 * unavailable, since it's serving ManifestMate's own stored copy.
 */
function StoredDocumentsList({ manifestTrackingNumber }: { manifestTrackingNumber: string }) {
  const [documents, setDocuments] = useState<StoredDocument[] | null>(null);

  useEffect(() => {
    setDocuments(null);
    listStoredDocumentsAction(manifestTrackingNumber).then(setDocuments);
  }, [manifestTrackingNumber]);

  if (documents === null) return null;
  if (documents.length === 0) {
    return (
      <p style={{ fontSize: "13px", color: "#888", marginTop: "10px" }}>
        No documents stored yet — these get saved automatically the next time this manifest is signed.
      </p>
    );
  }

  return (
    <div style={{ marginTop: "10px" }}>
      <p style={{ fontWeight: 600, color: brand.navy, fontSize: "14px", marginBottom: "4px" }}>
        Stored documents
      </p>
      <ul style={{ margin: 0, paddingLeft: "20px" }}>
        {documents.map((doc) => (
          <li key={doc.filename}>
            <a href={doc.url} target="_blank" rel="noopener noreferrer" style={{ color: brand.blue }}>
              {doc.filename}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * See getHandlerSignatureStatus's comment in types.ts — a handler can have
 * a placeholder electronicSignaturesInfo entry before actually signing, so
 * this deliberately doesn't just check for the array's presence.
 */
function SignatureChecklistItem({ label, handler }: { label: string; handler: Handler }) {
  const status = getHandlerSignatureStatus(handler);
  return (
    <li style={{ display: "flex", alignItems: "baseline", gap: "8px", padding: "3px 0" }}>
      <span style={{ color: status.signed ? "green" : "#bbb", fontSize: "16px" }}>
        {status.signed ? "✅" : "⬜"}
      </span>
      <span>
        {label}
        {status.signed && (
          <span style={{ color: "#666", fontSize: "13px" }}>
            {" — "}
            {status.signerName ? `signed by ${status.signerName}` : "signed"}
            {status.signatureDate ? ` on ${formatDate(status.signatureDate)}` : ""}
          </span>
        )}
      </span>
    </li>
  );
}

function formatDate(iso?: string) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString();
}
