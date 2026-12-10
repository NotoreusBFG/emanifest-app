import { NextResponse } from "next/server";
import { checkJobSecret } from "@/lib/jobs/secret";
import { createServiceClient } from "@/lib/supabase/serviceClient";
import { runFollowupJob } from "@/lib/exceptionReport/followupSend";
import { jobDeps } from "@/services/followupService";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Daily day-35 / day-45 facility emails. Public on purpose (a scheduler calls it) and guarded by the
 * x-job-secret header. Returns counts only: no names, addresses or tracking numbers.
 */
export async function POST(request: Request) {
  const check = checkJobSecret(request.headers.get("x-job-secret"), process.env.EXCEPTION_JOB_SECRET);
  if (check === "unconfigured") return NextResponse.json({ error: "Job is not configured." }, { status: 503 });
  if (check !== "ok") return NextResponse.json({ error: "Not authorized." }, { status: 401 });

  const db = createServiceClient();
  if (!db) return NextResponse.json({ error: "Job is not configured." }, { status: 503 });

  try {
    return NextResponse.json(await runFollowupJob(jobDeps(db)));
  } catch (err) {
    console.error("exception follow-up job failed:", err instanceof Error ? err.message : "unknown error");
    return NextResponse.json({ error: "The job failed. See the server log." }, { status: 500 });
  }
}
