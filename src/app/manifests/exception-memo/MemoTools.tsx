"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveExceptionMemoAction } from "@/app/actions/followupActions";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";

const TEXTAREA =
  "mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-brand-blue focus:outline-none focus:ring-1 focus:ring-brand-blue";

export function MemoTools(props: {
  mtn: string;
  stepsTaken: string;
  note: string;
  eManifestUrl: string | null;
  isDirectLink: boolean;
}) {
  const router = useRouter();
  const [stepsTaken, setStepsTaken] = useState(props.stepsTaken);
  const [note, setNote] = useState(props.note);
  const [message, setMessage] = useState<{ ok: boolean; message: string } | null>(null);
  const [isPending, startTransition] = useTransition();
  const unsaved = stepsTaken !== props.stepsTaken || note !== props.note;

  const save = () =>
    startTransition(async () => {
      const result = await saveExceptionMemoAction(props.mtn, stepsTaken, note);
      setMessage(result);
      if (result.ok) router.refresh();
    });

  return (
    <div className="no-print mt-3 flex flex-col gap-4">
      <h1 className="text-2xl font-bold text-brand-navy">Exception report memo</h1>
      <Card className="border-l-4 border-amber-500 p-4">
        <p className="text-sm text-gray-700">
          This memo is for your files. It does not file the Exception Report: follow the steps at the end of the memo to
          file it in e-Manifest.
        </p>
        {props.eManifestUrl && (
          <p className="mt-2 text-sm">
            <a href={props.eManifestUrl} target="_blank" rel="noopener noreferrer" className="font-medium text-brand-blue underline">
              {props.isDirectLink ? "Open this manifest in e-Manifest" : "Sign in to RCRAInfo"}
            </a>
          </p>
        )}
      </Card>
      <Card className="p-5">
        <label className="block text-sm font-semibold text-brand-navy">
          Steps taken to locate the waste, and results
          <textarea value={stepsTaken} onChange={(e) => setStepsTaken(e.target.value)} rows={5} maxLength={4000} className={TEXTAREA} />
        </label>
        <label className="mt-3 block text-sm font-semibold text-brand-navy">
          Note (optional)
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={2000} className={TEXTAREA} />
        </label>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button type="button" onClick={save} disabled={isPending || !unsaved}>
            {isPending ? "Saving..." : "Save text"}
          </Button>
          <Button type="button" variant="secondary" onClick={() => window.print()} disabled={unsaved}>
            Print
          </Button>
          {!unsaved && (
            <a href={`/api/manifests/${encodeURIComponent(props.mtn)}/exception-memo`} className="text-sm font-medium text-brand-blue underline">
              Download PDF
            </a>
          )}
          {unsaved && <span className="text-sm text-amber-700">Save before printing or downloading.</span>}
          {message && <span className={`text-sm ${message.ok ? "text-green-700" : "text-red-600"}`}>{message.message}</span>}
        </div>
      </Card>
    </div>
  );
}
