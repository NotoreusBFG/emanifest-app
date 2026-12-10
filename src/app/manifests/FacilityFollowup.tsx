"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { sendFacilityEmailAction } from "@/app/actions/followupActions";
import type { FollowupHistory } from "@/services/followupRepository";
import { daysSince } from "@/lib/exceptionReportTiming";

/**
 * "Facility emailed on <date> (day N)", "No facility email on file", and the manual button. N is the manifest's
 * real age when that email went out, counted from `clockStart` (the exception-report clock's start), not the
 * name of the email stage: a manual send on day 115 is the day 45 email but says "day 115".
 */
export function FacilityFollowup({
  mtn,
  history,
  canSend,
  clockStart,
  onSent,
}: {
  mtn: string;
  history: FollowupHistory;
  /** Start of the exception-report clock; without it the age is left out rather than guessed. */
  clockStart: string | null;
  canSend: boolean;
  onSent?: () => void;
}) {
  const router = useRouter();
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [isPending, startTransition] = useTransition();
  const sent = (["day35", "day45"] as const).flatMap((stage) => {
    const row = history.sent[stage];
    return row ? [{ stage, ...row }] : [];
  });

  if (!sent.length && !history.noFacilityEmail && !canSend) return null;

  const send = () =>
    startTransition(async () => {
      setResult(await sendFacilityEmailAction(mtn));
      onSent?.();
      router.refresh();
    });

  return (
    <span className="inline-flex flex-wrap items-center gap-2 text-xs">
      {sent.map((s) => (
        <span key={s.stage} className="font-semibold" style={{ color: "#2e7d32" }}>
          Facility emailed on {new Date(s.sentAt).toLocaleDateString()}
          {ageAt(clockStart, s.sentAt) !== null ? ` (day ${ageAt(clockStart, s.sentAt)})` : ""}
          {s.testMode ? " · test mode" : ""}
        </span>
      ))}
      {history.noFacilityEmail && <span className="font-semibold text-amber-700">No facility email on file</span>}
      {canSend && (
        <button
          type="button"
          onClick={send}
          disabled={isPending}
          className="rounded border border-brand-blue px-2 py-1 font-semibold text-brand-blue hover:bg-brand-tint disabled:opacity-60"
        >
          {isPending ? "Sending..." : sent.length ? "Email facility again" : "Email facility"}
        </button>
      )}
      {result && <span className={result.ok ? "text-green-700" : "text-red-600"}>{result.message}</span>}
    </span>
  );
}

/** Days on the exception clock at the moment `sentAt`, or null when either date is missing. */
function ageAt(clockStart: string | null, sentAt: string): number | null {
  const at = Date.parse(sentAt);
  if (!clockStart || Number.isNaN(at)) return null;
  const days = daysSince(clockStart, at);
  return days !== null && days >= 0 ? days : null;
}
