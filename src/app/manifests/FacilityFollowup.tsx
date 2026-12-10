"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { sendFacilityEmailAction } from "@/app/actions/followupActions";
import type { FollowupHistory } from "@/services/followupRepository";

/** "Facility emailed on <date> (day 35 / 45)", "No facility email on file", and the manual button. */
export function FacilityFollowup({
  mtn,
  history,
  canSend,
  onSent,
}: {
  mtn: string;
  history: FollowupHistory;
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
          Facility emailed on {new Date(s.sentAt).toLocaleDateString()} ({s.stage === "day35" ? "day 35" : "day 45"})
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
