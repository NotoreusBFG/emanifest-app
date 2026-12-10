"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getRcrainfoClientForAction } from "@/services/manifestService";
import { formatRcrainfoError } from "@/lib/rcrainfo/formatError";
import { getRcrainfoSignInUrl } from "@/lib/rcrainfo/environment";
import { getExceptionReportAlert } from "@/lib/exceptionReportTiming";
import { isAdminEmail } from "@/lib/admin";
import { sendEmailWithOptions, EmailNotConfiguredError } from "@/lib/email/resendClient";
import {
  buildExceptionLetter,
  extractLetterData,
  copyList,
  getManifestSignDates,
  type ExceptionLetterData,
} from "@/lib/exceptionReport/letter";
import { buildManifestCopyPdf } from "@/lib/exceptionReport/pdf";
import { letterAccess, resolveDelivery, type LetterAccess } from "@/lib/exceptionReport/recipients";
import {
  getContactEmails,
  getExceptionAgency,
  getExceptionSettings,
  getLatestSent,
  recordSentExceptionReport,
  type SentExceptionReport,
} from "@/services/exceptionReportRepository";
import type { Manifest } from "@/lib/rcrainfo/types";

const LETTER_OFF = "The state agency letter is off for this state. Print the exception memo and file the report in e-Manifest.";

export type ExceptionReportDraft = {
  /** "admin-test": off for this state, visible to an admin only while test mode is on. */
  access: Exclude<LetterAccess, "off">;
  data: ExceptionLetterData;
  userEmail: string;
  agencyName: string | null;
  /** From the per-state setting; null when the state has no address saved yet (the user types one). */
  agencyEmail: string | null;
  stateCode: string | null;
  facilityEmail: string | null;
  /** Transporters on the manifest with the best known email (stored default, else RCRAInfo contact). */
  transporters: { epaSiteId: string; name: string; email: string | null }[];
  /** While true, the letter goes only to testAddress. */
  testMode: boolean;
  testAddress: string | null;
  previouslySent: SentExceptionReport | null;
  /** RCRAInfo sign-in for the environment in use, for the "file it in e-Manifest" link. */
  rcrainfoUrl: string | null;
};

export type PrepareResult = { success: true; draft: ExceptionReportDraft } | { success: false; error: string };

/**
 * Loads the live manifest and confirms it is in the red "Exception Report due" stage.
 * Always built from RCRAInfo's own data, never from anything the browser sends.
 */
type DueManifest =
  | { ok: false; error: string }
  | {
      ok: true;
      supabase: Awaited<ReturnType<typeof createClient>>;
      user: { id: string; email: string };
      manifest: Manifest;
      daysElapsed: number;
    };

async function loadDueManifest(mtn: string): Promise<DueManifest> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const email = user?.email;
  if (!user || !email) return { ok: false, error: "Not logged in." };

  let manifest: Manifest;
  try {
    const { client } = await getRcrainfoClientForAction(supabase, user.id);
    manifest = await client.getManifest(mtn);
  } catch (err) {
    return { ok: false, error: formatRcrainfoError(err) };
  }

  const dates = getManifestSignDates(manifest);
  const alert = getExceptionReportAlert(dates, manifest.status);
  if (!alert || alert.stage !== "file") {
    return { ok: false, error: "This manifest isn't at the Exception Report due stage, so there is nothing to send." };
  }
  return { ok: true, supabase, user: { id: user.id, email }, manifest, daysElapsed: alert.daysElapsed };
}

export async function prepareExceptionReportAction(mtn: string): Promise<PrepareResult> {
  const loaded = await loadDueManifest(mtn.trim());
  if (!loaded.ok) return { success: false, error: loaded.error };
  const { supabase, user, manifest, daysElapsed } = loaded;

  const data = extractLetterData(manifest, daysElapsed);
  const agency = data.generatorState ? await getExceptionAgency(supabase, data.generatorState) : null;
  const previouslySent = await getLatestSent(supabase, user.id, data.mtn);
  const settings = await getExceptionSettings(supabase);
  const access = letterAccess(agency?.sendStateLetter ?? false, isAdminEmail(user.email), settings.testMode);
  if (access === "off") return { success: false, error: LETTER_OFF };
  const stored = await getContactEmails(supabase, [data.facility.epaSiteId, ...data.transporters.map((t) => t.epaSiteId)]);

  return {
    success: true,
    draft: {
      access,
      data,
      userEmail: user.email,
      agencyName: agency?.agencyName ?? null,
      agencyEmail: agency?.email ?? null,
      stateCode: data.generatorState,
      facilityEmail: stored.get(data.facility.epaSiteId) ?? data.facilityEmailOnFile,
      transporters: data.transporters.map((t) => ({
        epaSiteId: t.epaSiteId,
        name: t.name,
        email: stored.get(t.epaSiteId) ?? t.email,
      })),
      testMode: settings.testMode,
      testAddress: settings.testAddress,
      previouslySent,
      rcrainfoUrl: getRcrainfoSignInUrl(),
    },
  };
}

export type SendExceptionReportInput = {
  mtn: string;
  stepsTaken: string;
  agencyEmail: string;
  facilityEmail: string;
  /** "Copy the disposal facility (TSDF)" ticked. Unticked means the facility is not copied. */
  copyFacility: boolean;
  /** "Copy the transporter of record" ticked. Unticked means no transporter is copied. */
  copyTransporter: boolean;
  /** Per-transporter emails, used only when copyTransporter is true. */
  transporterEmails: { epaSiteId: string; email: string }[];
  /** The sender's own note, added to the letter. */
  note: string;
  /** Must be true to send again after one has already gone out. */
  resend: boolean;
};

export type SendResult =
  | { success: true; sentAt: string; warning?: string; testMode: boolean; deliveredTo: string[] }
  | { success: false; error: string };

export async function sendExceptionReportAction(input: SendExceptionReportInput): Promise<SendResult> {
  const stepsTaken = String(input.stepsTaken ?? "").trim();
  const agencyEmail = String(input.agencyEmail ?? "").trim();
  const facilityEmail = String(input.facilityEmail ?? "").trim();

  if (!stepsTaken) return { success: false, error: "Describe what has been done to track the shipment before sending." };
  const note = String(input.note ?? "").trim();
  if (note.length > 2000) return { success: false, error: "Your note is too long (2000 characters max)." };
  if (stepsTaken.length > 4000) return { success: false, error: "The steps taken text is too long (4000 characters max)." };

  const loaded = await loadDueManifest(String(input.mtn ?? "").trim());
  if (!loaded.ok) return { success: false, error: loaded.error };
  const { supabase, user, manifest, daysElapsed } = loaded;

  const data = extractLetterData(manifest, daysElapsed);
  const previous = await getLatestSent(supabase, user.id, data.mtn);
  if (previous && !input.resend) {
    return { success: false, error: "An exception report has already been sent for this manifest. Choose resend to send another." };
  }

  const agency = data.generatorState ? await getExceptionAgency(supabase, data.generatorState) : null;
  const settings = await getExceptionSettings(supabase);
  // Enforced here, not just hidden in the screens: this action is a public endpoint.
  if (letterAccess(agency?.sendStateLetter ?? false, isAdminEmail(user.email), settings.testMode) === "off") {
    return { success: false, error: LETTER_OFF };
  }

  // Only transporters actually on this manifest can receive anything; the browser's list is matched by EPA ID.
  const typed = new Map((Array.isArray(input.transporterEmails) ? input.transporterEmails : []).map((t) => [String(t.epaSiteId), String(t.email ?? "")]));
  const transporters = data.transporters.map((t) => ({ name: t.name, email: typed.get(t.epaSiteId) ?? "" }));

  const copyFacility = input.copyFacility === true;
  const copyTransporter = input.copyTransporter === true;
  const delivery = resolveDelivery(
    settings,
    { agency: agencyEmail, copyFacility, facility: facilityEmail, copyTransporter, transporters },
    user.email
  );
  if (!delivery.ok) return { success: false, error: delivery.error };

  const letter = buildExceptionLetter({
    data,
    stepsTaken,
    agencyName: agency?.agencyName ?? null,
    senderEmail: user.email,
    copies: copyList(data, copyFacility, copyTransporter),
    note,
  });
  const subject = delivery.subjectPrefix + letter.subject;
  const body = delivery.banner + letter.text;
  const pdf = buildManifestCopyPdf(data);

  let providerId: string | null;
  try {
    providerId = await sendEmailWithOptions({
      to: delivery.to,
      cc: delivery.cc,
      replyTo: user.email,
      subject,
      text: body,
      attachments: [{ filename: `manifest-${data.mtn}.pdf`, content: pdf }],
    });
  } catch (err) {
    if (err instanceof EmailNotConfiguredError) return { success: false, error: err.message };
    return { success: false, error: `The email could not be sent: ${err instanceof Error ? err.message : "unknown error"}. Nothing was marked as sent.` };
  }

  const sentAt = new Date().toISOString();
  const recordError = await recordSentExceptionReport(supabase, {
    userId: user.id,
    epaMtn: data.mtn,
    recipients: {
      agency: agencyEmail || null,
      facility: copyFacility ? facilityEmail || null : null,
      transporters: copyTransporter ? transporters.map((t) => t.email).filter(Boolean) : [],
      cc: delivery.cc,
      deliveredTo: delivery.to,
    },
    subject,
    stepsTaken,
    letterText: body,
    emailProviderId: providerId,
    testMode: delivery.testMode,
  });
  revalidatePath("/dashboard");
  revalidatePath("/manifests");
  if (recordError) {
    return {
      success: true,
      sentAt,
      warning: `The email was sent, but saving the record failed (${recordError}). Keep your CC copy as proof.`,
      testMode: delivery.testMode,
      deliveredTo: delivery.to,
    };
  }
  return { success: true, sentAt, testMode: delivery.testMode, deliveredTo: delivery.to };
}
