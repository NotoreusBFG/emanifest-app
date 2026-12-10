"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { isAdminEmail } from "@/lib/admin";
import { formatRcrainfoError } from "@/lib/rcrainfo/formatError";
import { sendFacilityFollowup } from "@/lib/exceptionReport/followupSend";
import { letterAccess, type LetterAccess } from "@/lib/exceptionReport/recipients";
import { getProfileGate } from "@/services/profileRepository";
import { getRcrainfoClientForUser } from "@/services/manifestService";
import { getExceptionAgency, getExceptionSettings, getLatestSent } from "@/services/exceptionReportRepository";
import { listFollowups, saveMemoText, summarizeFollowups, type FollowupHistory } from "@/services/followupRepository";
import { sendDeps } from "@/services/followupService";
import type { Manifest } from "@/lib/rcrainfo/types";

/** Stops a double click or a repeated call from mailing the same facility over and over. */
const MANUAL_COOLDOWN_MS = 10 * 60_000;
const MTN_RE = /^[0-9]{9}[A-Z]{3}$/;

async function signedIn() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user?.email ? { supabase, userId: user.id, email: user.email } : null;
}

async function ownsManifest(supabase: Awaited<ReturnType<typeof createClient>>, userId: string, mtn: string) {
  const { data } = await supabase.from("manifests").select("id").eq("user_id", userId).eq("epa_mtn", mtn).maybeSingle();
  return !!data;
}

export type FacilityEmailResult = { ok: boolean; message: string };

/** The "Email facility" button. Recipients come from stored contacts and RCRAInfo, never from the browser. */
export async function sendFacilityEmailAction(mtnInput: string): Promise<FacilityEmailResult> {
  const mtn = String(mtnInput ?? "").trim().toUpperCase();
  if (!MTN_RE.test(mtn)) return { ok: false, message: "That isn't a manifest tracking number." };
  const me = await signedIn();
  if (!me) return { ok: false, message: "Not logged in." };
  const { supabase, userId, email } = me;
  if (!(await getProfileGate(supabase, userId)).approved) return { ok: false, message: "Your account isn't approved yet." };
  if (!(await ownsManifest(supabase, userId, mtn))) return { ok: false, message: "This manifest isn't on your dashboard." };

  try {
    const recent = (await listFollowups(supabase, userId, mtn)).find((r) => r.status === "sent");
    if (recent && Date.now() - Date.parse(recent.createdAt) < MANUAL_COOLDOWN_MS) {
      return { ok: false, message: "The facility was emailed a few minutes ago. Wait 10 minutes before sending again." };
    }

    let manifest: Manifest;
    try {
      const client = await getRcrainfoClientForUser(supabase, userId);
      manifest = await client.getManifest(mtn);
    } catch (err) {
      return { ok: false, message: `${formatRcrainfoError(err)} Nothing was sent.` };
    }

    const outcome = await sendFacilityFollowup(sendDeps(supabase), {
      userId,
      userEmail: email,
      manifest,
      trigger: "manual",
      settings: await getExceptionSettings(supabase),
    });
    revalidatePath("/dashboard");
    revalidatePath("/manifests");
    switch (outcome.kind) {
      case "sent": {
        const where = outcome.testMode
          ? `TEST email sent to ${outcome.deliveredTo.join(", ")} only. The facility was not emailed.`
          : `Email sent to ${outcome.deliveredTo.join(", ")}.`;
        return { ok: true, message: outcome.warning ? `${where} ${outcome.warning}` : where };
      }
      case "no_facility_email":
        return { ok: false, message: "No facility email on file. Nothing was sent." };
      case "already":
        return { ok: false, message: "That email has already gone out." };
      default:
        return { ok: false, message: `${outcome.reason} Nothing was sent.` };
    }
  } catch (err) {
    console.error("sendFacilityEmailAction failed:", err instanceof Error ? err.message : "unknown error");
    return { ok: false, message: "Something went wrong. Check the manifest before trying again." };
  }
}

export type ExceptionPanel = {
  /** Only the manifest's owner can email the facility. */
  owned: boolean;
  history: FollowupHistory;
  letterSentAt: string | null;
  letterAccess: LetterAccess;
};

/** What the manifest page needs beside the live record. The state code only decides what is shown; sending re-checks. */
export async function getExceptionPanelAction(mtn: string, stateCode: string | null): Promise<ExceptionPanel | null> {
  const me = await signedIn();
  if (!me) return null;
  const { supabase, userId, email } = me;
  const settings = await getExceptionSettings(supabase);
  const agency = stateCode ? await getExceptionAgency(supabase, String(stateCode)) : null;
  const sent = await getLatestSent(supabase, userId, mtn.trim());
  let history: FollowupHistory = { sent: {}, noFacilityEmail: false };
  try {
    history = summarizeFollowups(await listFollowups(supabase, userId, mtn.trim()), settings.testMode);
  } catch (err) {
    console.error("getExceptionPanelAction:", err instanceof Error ? err.message : "unknown error");
  }
  return {
    owned: await ownsManifest(supabase, userId, mtn.trim()),
    history,
    letterSentAt: sent?.sentAt ?? null,
    letterAccess: letterAccess(agency?.sendStateLetter ?? false, isAdminEmail(email), settings.testMode),
  };
}

export async function saveExceptionMemoAction(mtnInput: string, stepsTaken: string, note: string): Promise<FacilityEmailResult> {
  const mtn = String(mtnInput ?? "").trim().toUpperCase();
  if (!MTN_RE.test(mtn)) return { ok: false, message: "That isn't a manifest tracking number." };
  const me = await signedIn();
  if (!me) return { ok: false, message: "Not logged in." };
  const steps = String(stepsTaken ?? "").trim();
  const text = String(note ?? "").trim();
  if (steps.length > 4000 || text.length > 2000) return { ok: false, message: "That text is too long." };
  const error = await saveMemoText(me.supabase, me.userId, mtn, steps, text);
  if (error) return { ok: false, message: `Not saved: ${error}` };
  revalidatePath("/manifests/exception-memo");
  return { ok: true, message: "Saved." };
}
