"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { getExceptionPanelAction, type ExceptionPanel } from "@/app/actions/followupActions";
import { exceptionClockDays, exceptionClockStart, getExceptionReportAlert } from "@/lib/exceptionReportTiming";
import { manualStageFor } from "@/lib/exceptionReport/followup";
import { getManifestSignDates } from "@/lib/exceptionReport/letter";
import type { Manifest } from "@/lib/rcrainfo/types";
import { FacilityFollowup } from "./FacilityFollowup";

/**
 * Exception follow-up on the manifest page: facility emails from day 31, and in the red "Exception Report
 * due" stage the memo, plus the state agency letter where that state has it switched on.
 */
export function ExceptionReportAction({ manifest }: { manifest: Manifest }) {
  const mtn = manifest.manifestTrackingNumber;
  const stateCode = manifest.generator.siteAddress?.state?.code ?? null;
  const dates = getManifestSignDates(manifest);
  const days = exceptionClockDays(dates, manifest.status);
  const alert = getExceptionReportAlert(dates, manifest.status);
  const due = alert?.stage === "file";
  const canEmail = days !== null && manualStageFor(days) !== null;

  const [loaded, setLoaded] = useState<{ mtn: string; panel: ExceptionPanel | null } | null>(null);
  const load = useCallback(() => {
    getExceptionPanelAction(mtn, stateCode).then((panel) => setLoaded({ mtn, panel }));
  }, [mtn, stateCode]);
  useEffect(() => load(), [load]);

  // The panel belongs to one manifest; never show it beside another while the next one loads.
  const panel = loaded?.mtn === mtn ? loaded.panel : null;
  if (!panel) return null;
  const followup = <FacilityFollowup key={mtn} mtn={mtn} history={panel.history} canSend={canEmail && panel.owned} clockStart={exceptionClockStart(dates)} onSent={load} />;
  if (!due) return <p style={{ margin: "8px 0" }}>{followup}</p>;

  const letterHref = `/manifests/exception-report?mtn=${encodeURIComponent(mtn)}`;
  return (
    <div style={{ margin: "8px 0" }} className="flex flex-wrap items-center gap-3">
      <span style={{ fontSize: "12px", color: "#c0392b" }}>{alert!.label}</span>
      <Link
        href={`/manifests/exception-memo?mtn=${encodeURIComponent(mtn)}`}
        className="rounded px-3 py-1.5 text-xs font-semibold text-white"
        style={{ background: "#c0392b" }}
      >
        Print exception memo
      </Link>
      {panel.letterSentAt && (
        <span style={{ fontSize: "12px", color: "#2e7d32" }}>✔ Exception report sent {new Date(panel.letterSentAt).toLocaleDateString()}</span>
      )}
      {panel.letterAccess !== "off" && (
        <Link href={panel.letterSentAt ? `${letterHref}&resend=1` : letterHref} className="text-xs font-semibold text-brand-blue underline">
          {panel.letterSentAt ? "Resend letter" : "Email a letter to the state agency"}
          {panel.letterAccess === "admin-test" ? " (Off for this state)" : ""}
        </Link>
      )}
      {followup}
    </div>
  );
}
