"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getRcrainfoClientForAction } from "@/services/manifestService";
import { formatRcrainfoError } from "@/lib/rcrainfo/formatError";
import { getRcrainfoSignInUrl } from "@/lib/rcrainfo/environment";
import { getExceptionReportAlert } from "@/lib/exceptionReportTiming";
import { sendEmailWithOptions, EmailNotConfiguredError } from "@/lib/email/resendClient";
import {
  buildExceptionLetter,
  extractLetterData,
  getManifestSignDates,
  isValidEmail,
  type ExceptionLetterData,
} from "@/lib/exceptionReport/letter";
import { buildManifestCopyPdf } from "@/lib/exceptionReport/pdf";
import {
  getExceptionAgency,
  getLatestSent,
  recordSentExceptionReport,
  type SentExceptionReport,
} from "@/services/exceptionReportRepository";
import type { Manifest } from "@/lib/rcrainfo/types";

export type ExceptionReportDraft = {
  data: ExceptionLetterData;
  userEmail: string;
  agencyName: string | null;
  /** From the per-state setting; null when the state has no address saved yet (the user types one). */
  agencyEmail: string | null;
  stateCode: string | null;
  facilityEmail: string | null;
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
  const alert = getExceptionReportAlert(
    dates.generatorSignedAt,
    dates.transporterSignedAt,
    dates.facilitySignedAt,
    manifest.status
  );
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

  return {
    success: true,
    draft: {
      data,
      userEmail: user.email,
      agencyName: agency?.agencyName ?? null,
      agencyEmail: agency?.email ?? null,
      stateCode: data.generatorState,
      facilityEmail: data.facilityEmailOnFile,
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
  /** Must be true to send again after one has already gone out. */
  resend: boolean;
};

export type SendResult =
  | { success: true; sentAt: string; warning?: string }
  | { success: false; error: string };

export async function sendExceptionReportAction(input: SendExceptionReportInput): Promise<SendResult> {
  const stepsTaken = String(input.stepsTaken ?? "").trim();
  const agencyEmail = String(input.agencyEmail ?? "").trim();
  const facilityEmail = String(input.facilityEmail ?? "").trim();

  if (!stepsTaken) return { success: false, error: "Describe what has been done to track the shipment before sending." };
  if (stepsTaken.length > 4000) return { success: false, error: "The steps taken text is too long (4000 characters max)." };
  if (!isValidEmail(agencyEmail)) return { success: false, error: "Enter a valid email address for the state agency." };
  if (!isValidEmail(facilityEmail)) return { success: false, error: "Enter a valid email address for the designated facility." };

  const loaded = await loadDueManifest(String(input.mtn ?? "").trim());
  if (!loaded.ok) return { success: false, error: loaded.error };
  const { supabase, user, manifest, daysElapsed } = loaded;

  const data = extractLetterData(manifest, daysElapsed);
  const previous = await getLatestSent(supabase, user.id, data.mtn);
  if (previous && !input.resend) {
    return { success: false, error: "An exception report has already been sent for this manifest. Choose resend to send another." };
  }

  const agency = data.generatorState ? await getExceptionAgency(supabase, data.generatorState) : null;
  const letter = buildExceptionLetter({ data, stepsTaken, agencyName: agency?.agencyName ?? null, senderEmail: user.email });
  const pdf = buildManifestCopyPdf(data);

  let providerId: string | null;
  try {
    providerId = await sendEmailWithOptions({
      to: [agencyEmail, facilityEmail],
      cc: [user.email],
      replyTo: user.email,
      subject: letter.subject,
      text: letter.text,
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
    recipients: { agency: agencyEmail, facility: facilityEmail, cc: user.email },
    subject: letter.subject,
    stepsTaken,
    letterText: letter.text,
    emailProviderId: providerId,
  });
  revalidatePath("/dashboard");
  revalidatePath("/manifests");
  if (recordError) {
    return {
      success: true,
      sentAt,
      warning: `The email was sent, but saving the record failed (${recordError}). Keep your CC copy as proof.`,
    };
  }
  return { success: true, sentAt };
}

/** Small read for the manifest page: has a letter already gone out for this manifest? */
export async function getExceptionReportSentAction(mtn: string): Promise<{ sentAt: string } | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const sent = await getLatestSent(supabase, user.id, mtn.trim());
  return sent ? { sentAt: sent.sentAt } : null;
}
