"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { refreshFromEpaAction, type RefreshResult } from "@/app/actions/statusSyncActions";

/** "Refresh from EPA": re-checks this account's open manifests now. One EPA sign-in per click. */
export function RefreshFromEpaButton() {
  const router = useRouter();
  const [result, setResult] = useState<RefreshResult | null>(null);
  const [isPending, startTransition] = useTransition();

  const refresh = () =>
    startTransition(async () => {
      try {
        setResult(await refreshFromEpaAction());
      } catch {
        setResult({ ok: false, message: "The refresh didn't finish. Try again in a few minutes." });
      }
      router.refresh();
    });

  return (
    <div className="flex flex-col items-end gap-1 text-right">
      <button
        type="button"
        onClick={refresh}
        disabled={isPending}
        className="rounded border border-brand-blue px-3 py-1.5 text-sm font-semibold text-brand-blue hover:bg-brand-tint disabled:opacity-60"
      >
        {isPending ? "Checking with EPA..." : "↻ Refresh from EPA"}
      </button>
      {result && (
        <p className={`max-w-sm text-xs ${result.ok ? "text-green-700" : "text-red-600"}`} role="status">
          {result.message}
          {result.rejected && (
            <>
              {" "}
              <Link href="/settings" className="underline">
                Settings
              </Link>
            </>
          )}
        </p>
      )}
    </div>
  );
}
