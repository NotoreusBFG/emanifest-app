import type { SupabaseClient } from "@supabase/supabase-js";

export interface ExceptionAgency {
  stateCode: string;
  agencyName: string;
  email: string | null;
}

export interface SentExceptionReport {
  epaMtn: string;
  sentAt: string;
  recipients: { agency: string | null; facility: string; cc: string };
}

export async function getExceptionAgency(supabase: SupabaseClient, stateCode: string): Promise<ExceptionAgency | null> {
  const { data } = await supabase
    .from("exception_report_agencies")
    .select("state_code, agency_name, email")
    .eq("state_code", stateCode.toUpperCase())
    .maybeSingle();
  if (!data) return null;
  return { stateCode: data.state_code, agencyName: data.agency_name, email: data.email?.trim() || null };
}

export async function listExceptionAgencies(supabase: SupabaseClient): Promise<ExceptionAgency[]> {
  const { data } = await supabase
    .from("exception_report_agencies")
    .select("state_code, agency_name, email")
    .order("state_code");
  return (data ?? []).map((r) => ({ stateCode: r.state_code, agencyName: r.agency_name, email: r.email?.trim() || null }));
}

export async function upsertExceptionAgency(
  supabase: SupabaseClient,
  agency: { stateCode: string; agencyName: string; email: string | null }
): Promise<string | null> {
  const { error } = await supabase.from("exception_report_agencies").upsert(
    {
      state_code: agency.stateCode.toUpperCase(),
      agency_name: agency.agencyName,
      email: agency.email,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "state_code" }
  );
  return error ? error.message : null;
}

/** Newest sent letter per manifest for this user (a resend adds a row; the newest wins). */
export async function getLatestSentByMtn(supabase: SupabaseClient, userId: string): Promise<Map<string, SentExceptionReport>> {
  const { data } = await supabase
    .from("exception_reports")
    .select("epa_mtn, sent_at, recipients")
    .eq("user_id", userId)
    .order("sent_at", { ascending: false })
    .limit(1000);
  const out = new Map<string, SentExceptionReport>();
  for (const r of data ?? []) {
    if (!out.has(r.epa_mtn)) out.set(r.epa_mtn, { epaMtn: r.epa_mtn, sentAt: r.sent_at, recipients: r.recipients });
  }
  return out;
}

export async function getLatestSent(supabase: SupabaseClient, userId: string, mtn: string): Promise<SentExceptionReport | null> {
  const { data } = await supabase
    .from("exception_reports")
    .select("epa_mtn, sent_at, recipients")
    .eq("user_id", userId)
    .eq("epa_mtn", mtn)
    .order("sent_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data ? { epaMtn: data.epa_mtn, sentAt: data.sent_at, recipients: data.recipients } : null;
}

export async function recordSentExceptionReport(
  supabase: SupabaseClient,
  row: {
    userId: string;
    epaMtn: string;
    recipients: SentExceptionReport["recipients"];
    subject: string;
    stepsTaken: string;
    letterText: string;
    emailProviderId: string | null;
  }
): Promise<string | null> {
  const { error } = await supabase.from("exception_reports").insert({
    user_id: row.userId,
    epa_mtn: row.epaMtn,
    recipients: row.recipients,
    subject: row.subject,
    steps_taken: row.stepsTaken,
    letter_text: row.letterText,
    email_provider_id: row.emailProviderId,
  });
  return error ? error.message : null;
}
