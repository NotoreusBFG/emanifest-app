"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { getExceptionReportSentAction } from "@/app/actions/exceptionReportActions";
import { getExceptionReportAlert } from "@/lib/exceptionReportTiming";
import { getManifestSignDates } from "@/lib/exceptionReport/letter";
import type { Manifest } from "@/lib/rcrainfo/types";

/**
 * "Send exception report" on the manifest page. Shown only in the red "Exception Report due"
 * stage; once a letter has gone out it shows the sent date with a small resend link instead.
 */
export function ExceptionReportAction({ manifest }: { manifest: Manifest }) {
  const mtn = manifest.manifestTrackingNumber;
  const dates = getManifestSignDates(manifest);
  const alert = getExceptionReportAlert(dates.generatorSignedAt, dates.transporterSignedAt, dates.facilitySignedAt, manifest.status);
  const due = alert?.stage === "file";

  const [sent, setSent] = useState<{ sentAt: string } | null | undefined>(undefined);
  useEffect(() => {
    if (!due) return;
    let cancelled = false;
    getExceptionReportSentAction(mtn).then((s) => {
      if (!cancelled) setSent(s);
    });
    return () => {
      cancelled = true;
    };
  }, [due, mtn]);

  if (!due || sent === undefined) return null;

  const href = `/manifests/exception-report?mtn=${encodeURIComponent(mtn)}`;
  if (sent) {
    return (
      <p style={{ margin: "8px 0", fontSize: "14px", color: "#2e7d32" }}>
        ✔ Exception report sent {new Date(sent.sentAt).toLocaleDateString()}{" "}
        <Link href={`${href}&resend=1`} style={{ color: "#6b7280", fontSize: "12px", textDecoration: "underline" }}>
          Resend
        </Link>
      </p>
    );
  }
  return (
    <p style={{ margin: "8px 0" }}>
      <Link
        href={href}
        style={{
          display: "inline-block",
          background: "#c0392b",
          color: "white",
          borderRadius: "4px",
          padding: "6px 12px",
          fontSize: "13px",
          fontWeight: 600,
          textDecoration: "none",
        }}
      >
        Send exception report
      </Link>{" "}
      <span style={{ fontSize: "12px", color: "#c0392b" }}>{alert!.label}</span>
    </p>
  );
}
