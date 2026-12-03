import type { SupabaseClient } from "@supabase/supabase-js";
import { FAIL_CLOSED_SETTINGS, countsAsSent, type ExceptionSettings } from "@/lib/exceptionReport/recipients";

export interface ExceptionAgency {
  stateCode: string;
  agencyName: string;
  email: string | null;
}

export interface SentExceptionReport {
  epaMtn: string;
  sentAt: string;
  /** True when it was sent in test mode (only the test address got it). */
  testMode: boolean;
  recipients: {
    agency?: string | null;
    facility?: string | null;
    transporters?: string[];
    cc?: string | string[];
    /** Where the email was actually delivered (differs from the above in test mode, which is never stored as "sent"). */
    deliveredTo?: string[];
  };
}

export interface ExceptionContact {
  epaSiteId: string;
  kind: "facility" | "transporter";
  name: string;
  email: string;
}

/** Test mode on and no address when the row is missing or unreadable, so a broken setting can never send to real people. */
export async function getExceptionSettings(supabase: SupabaseClient): Promise<ExceptionSettings> {
  const { data, error } = await supabase.from("exception_report_settings").select("test_mode, test_address").eq("id", true).maybeSingle();
  if (error || !data) return FAIL_CLOSED_SETTINGS;
  return { testMode: data.test_mode !== false, testAddress: data.test_address?.trim() || null };
}

export async function saveExceptionSettings(supabase: SupabaseClient, settings: ExceptionSettings): Promise<string | null> {
  const { error } = await supabase
    .from("exception_report_settings")
    .upsert({ id: true, test_mode: settings.testMode, test_address: settings.testAddress, updated_at: new Date().toISOString() }, { onConflict: "id" });
  return error ? error.message : null;
}

export async function listExceptionContacts(supabase: SupabaseClient): Promise<ExceptionContact[]> {
  const { data } = await supabase.from("exception_report_contacts").select("epa_site_id, kind, name, email").order("kind").order("name");
  return (data ?? []).map((r) => ({ epaSiteId: r.epa_site_id, kind: r.kind, name: r.name, email: r.email }));
}

/** Stored default emails for these EPA site IDs (lower priority than nothing, higher than RCRAInfo's own contact). */
export async function getContactEmails(supabase: SupabaseClient, epaSiteIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(epaSiteIds.filter(Boolean))];
  if (!ids.length) return new Map();
  const { data } = await supabase.from("exception_report_contacts").select("epa_site_id, email").in("epa_site_id", ids);
  return new Map((data ?? []).map((r) => [r.epa_site_id as string, r.email as string]));
}

export async function upsertExceptionContact(supabase: SupabaseClient, c: ExceptionContact): Promise<string | null> {
  const { error } = await supabase
    .from("exception_report_contacts")
    .upsert({ epa_site_id: c.epaSiteId, kind: c.kind, name: c.name, email: c.email, updated_at: new Date().toISOString() }, { onConflict: "epa_site_id" });
  return error ? error.message : null;
}

export async function deleteExceptionContact(supabase: SupabaseClient, epaSiteId: string): Promise<string | null> {
  const { error } = await supabase.from("exception_report_contacts").delete().eq("epa_site_id", epaSiteId);
  return error ? error.message : null;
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
  const settings = await getExceptionSettings(supabase);
  const { data } = await supabase
    .from("exception_reports")
    .select("epa_mtn, sent_at, recipients, test_mode")
    .eq("user_id", userId)
    .order("sent_at", { ascending: false })
    .limit(1000);
  const out = new Map<string, SentExceptionReport>();
  for (const r of countsAsSent(data ?? [], settings.testMode)) {
    if (!out.has(r.epa_mtn)) out.set(r.epa_mtn, { epaMtn: r.epa_mtn, sentAt: r.sent_at, recipients: r.recipients, testMode: !!r.test_mode });
  }
  return out;
}

export async function getLatestSent(supabase: SupabaseClient, userId: string, mtn: string): Promise<SentExceptionReport | null> {
  const settings = await getExceptionSettings(supabase);
  const { data } = await supabase
    .from("exception_reports")
    .select("epa_mtn, sent_at, recipients, test_mode")
    .eq("user_id", userId)
    .eq("epa_mtn", mtn)
    .order("sent_at", { ascending: false })
    .limit(200);
  const r = countsAsSent(data ?? [], settings.testMode)[0];
  return r ? { epaMtn: r.epa_mtn, sentAt: r.sent_at, recipients: r.recipients, testMode: !!r.test_mode } : null;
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
    testMode: boolean;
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
    test_mode: row.testMode,
  });
  return error ? error.message : null;
}
