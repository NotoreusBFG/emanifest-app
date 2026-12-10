import { NextResponse } from "next/server";
import { checkJobSecret } from "@/lib/jobs/secret";
import { createServiceClient } from "@/lib/supabase/serviceClient";
import { runStatusSync } from "@/lib/manifestSync/sync";
import { dailySyncDeps, listOpenSyncCandidates } from "@/services/manifestSyncService";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Daily status sync (vercel.json cron): re-reads every open manifest of every account from EPA and saves
 * any change, including facility receipt. Separate from the follow-up email job; sends no email.
 *
 * Vercel Cron calls this with GET and "Authorization: Bearer <CRON_SECRET>". Each account is read with its
 * own saved keys. An account whose key EPA rejects is skipped from then on until new keys are saved.
 * Oldest-checked manifests go first; whatever the time budget leaves is first in line the next day.
 * Returns counts only: no names, addresses or tracking numbers.
 */
export async function GET(request: Request) {
  const header = request.headers.get("authorization");
  const provided = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : null;
  const check = checkJobSecret(provided, process.env.CRON_SECRET);
  if (check === "unconfigured") return NextResponse.json({ error: "Job is not configured." }, { status: 503 });
  if (check !== "ok") return NextResponse.json({ error: "Not authorized." }, { status: 401 });

  const db = createServiceClient();
  if (!db) return NextResponse.json({ error: "Job is not configured." }, { status: 503 });

  try {
    const candidates = await listOpenSyncCandidates(db);
    const result = await runStatusSync(dailySyncDeps(db), candidates, { concurrency: 3, budgetMs: 45_000 });
    return NextResponse.json({
      open: candidates.length,
      checked: result.checked,
      changed: result.changed,
      received: result.received,
      failed: result.failed,
      skipped: result.skipped,
      remaining: result.remaining,
      accountsRejected: result.rejected.length,
    });
  } catch (err) {
    console.error("manifest status sync failed:", err instanceof Error ? err.message : "unknown error");
    return NextResponse.json({ error: "The job failed. See the server log." }, { status: 500 });
  }
}
