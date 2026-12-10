import type { SupabaseClient } from "@supabase/supabase-js";
import type { Candidate, FollowupRecipients, FollowupRecord, FollowupStatus } from "@/lib/exceptionReport/followupSend";
import type { FollowupStage } from "@/lib/exceptionReport/followup";
import { countsAsSent } from "@/lib/exceptionReport/recipients";
import { CLOSED_STATUSES } from "@/lib/exceptionReportTiming";

export interface FollowupRow {
  epaMtn: string;
  stage: FollowupStage;
  status: FollowupStatus;
  testMode: boolean;
  createdAt: string;
  recipients: FollowupRecipients;
}

/** This owner's follow-up rows, newest first. `mtn` narrows to one manifest. */
export async function listFollowups(db: SupabaseClient, userId: string, mtn?: string): Promise<FollowupRow[]> {
  let query = db
    .from("exception_followups")
    .select("epa_mtn, stage, status, test_mode, created_at, recipients")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(1000);
  if (mtn) query = query.eq("epa_mtn", mtn);
  const { data, error } = await query;
  if (error) throw new Error(`Could not read follow-up records: ${error.message}`);
  return (data ?? []).map((r) => ({
    epaMtn: r.epa_mtn,
    stage: r.stage,
    status: r.status,
    testMode: !!r.test_mode,
    createdAt: r.created_at,
    recipients: r.recipients ?? {},
  }));
}

export interface FollowupHistory {
  /** Latest send per stage, counted by the test-mode rule. */
  sent: Partial<Record<FollowupStage, { sentAt: string; testMode: boolean }>>;
  /** The latest attempt found no facility email and nothing has gone out since. */
  noFacilityEmail: boolean;
}

export function summarizeFollowups(rows: FollowupRow[], testModeOn: boolean): FollowupHistory {
  const sent: FollowupHistory["sent"] = {};
  const counted = countsAsSent(rows.map((r) => ({ ...r, test_mode: r.testMode })), testModeOn);
  for (const r of counted) {
    if (r.status === "sent" && !sent[r.stage]) sent[r.stage] = { sentAt: r.createdAt, testMode: r.testMode };
  }
  const latest = counted.find((r) => r.status === "sent" || r.status === "no_facility_email");
  return { sent, noFacilityEmail: latest?.status === "no_facility_email" };
}

export async function insertFollowup(db: SupabaseClient, r: FollowupRecord): Promise<string | null> {
  const { data, error } = await db
    .from("exception_followups")
    .insert({
      user_id: r.userId,
      epa_mtn: r.epaMtn,
      stage: r.stage,
      trigger_kind: r.trigger,
      status: r.status,
      recipients: r.recipients,
      subject: r.subject,
      test_mode: r.testMode,
      email_provider_id: r.providerId,
    })
    // Users may insert but the select policy still returns their own row.
    .select("id")
    .single();
  if (error) {
    // 23505 = the one-automatic-send-per-stage index: someone else has this stage.
    if (error.code === "23505") return null;
    throw new Error(`Could not record the follow-up: ${error.message}`);
  }
  return data.id;
}

export async function finishFollowup(db: SupabaseClient, id: string, status: "sent" | "failed", providerId: string | null): Promise<void> {
  const { error } = await db.from("exception_followups").update({ status, email_provider_id: providerId }).eq("id", id);
  if (error) throw new Error(`Could not update the follow-up: ${error.message}`);
}

/** Every unsigned, open manifest in the mirror (paged: one request returns at most 1,000 rows). Job only. */
export async function listOpenManifests(db: SupabaseClient): Promise<Candidate[]> {
  const out: Candidate[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from("manifests")
      .select("user_id, epa_mtn, epa_status, generator_signed_at, first_transporter_signed_at, created_at")
      .is("facility_signed_at", null)
      .order("created_at")
      .order("id")
      .range(from, from + 999);
    if (error) throw new Error(`Could not list manifests: ${error.message}`);
    for (const r of data ?? []) {
      if (r.epa_status && CLOSED_STATUSES.includes(r.epa_status)) continue;
      out.push({
        userId: r.user_id,
        epaMtn: r.epa_mtn,
        generatorSignedAt: r.generator_signed_at,
        firstTransporterSignedAt: r.first_transporter_signed_at,
        createdAt: r.created_at,
      });
    }
    if (!data || data.length < 1000) return out;
  }
}

export async function getMemoText(db: SupabaseClient, userId: string, mtn: string): Promise<{ stepsTaken: string; note: string } | null> {
  const { data } = await db.from("exception_memos").select("steps_taken, note").eq("user_id", userId).eq("epa_mtn", mtn).maybeSingle();
  return data ? { stepsTaken: data.steps_taken, note: data.note } : null;
}

export async function saveMemoText(db: SupabaseClient, userId: string, mtn: string, stepsTaken: string, note: string): Promise<string | null> {
  const { error } = await db
    .from("exception_memos")
    .upsert({ user_id: userId, epa_mtn: mtn, steps_taken: stepsTaken, note, updated_at: new Date().toISOString() }, { onConflict: "user_id,epa_mtn" });
  return error ? error.message : null;
}
