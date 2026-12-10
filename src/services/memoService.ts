/** Loads everything the day-60 memo needs, for the signed-in user. Plain server module. */
import { createClient } from "@/lib/supabase/server";
import { formatRcrainfoError } from "@/lib/rcrainfo/formatError";
import { getRcrainfoSignInUrl } from "@/lib/rcrainfo/environment";
import { getExceptionReportAlert } from "@/lib/exceptionReportTiming";
import { extractLetterData, getManifestSignDates } from "@/lib/exceptionReport/letter";
import type { MemoInput } from "@/lib/exceptionReport/memo";
import { getRcrainfoClientForAction } from "@/services/manifestService";
import { getExceptionSettings, getLatestStepsTaken, listSentForManifest } from "@/services/exceptionReportRepository";
import { getMemoText, listFollowups } from "@/services/followupRepository";
import { countsAsSent } from "@/lib/exceptionReport/recipients";

export type LoadedMemo =
  | { ok: false; error: string; status: number }
  | { ok: true; memo: MemoInput; eManifestUrl: string | null; isDirectLink: boolean };

export async function loadMemo(mtnInput: string, options: { withLink?: boolean } = {}): Promise<LoadedMemo> {
  const mtn = mtnInput.trim().toUpperCase();
  if (!/^[0-9]{9}[A-Z]{3}$/.test(mtn)) return { ok: false, error: "That isn't a manifest tracking number.", status: 400 };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not logged in.", status: 401 };

  // RCRAInfo itself decides whether these credentials may see the manifest.
  let client;
  let manifest;
  try {
    client = (await getRcrainfoClientForAction(supabase, user.id)).client;
    manifest = await client.getManifest(mtn);
  } catch (err) {
    return { ok: false, error: formatRcrainfoError(err), status: 502 };
  }

  const dates = getManifestSignDates(manifest);
  const alert = getExceptionReportAlert(dates, manifest.status);
  if (!alert || alert.stage !== "file") {
    return { ok: false, error: "This manifest isn't at the Exception Report due stage.", status: 409 };
  }

  const settings = await getExceptionSettings(supabase);
  const followups = countsAsSent(
    (await listFollowups(supabase, user.id, mtn)).map((r) => ({ ...r, test_mode: r.testMode })),
    settings.testMode
  ).filter((r) => r.status === "sent");
  const letters = await listSentForManifest(supabase, user.id, mtn);
  const saved = await getMemoText(supabase, user.id, mtn);

  let eManifestUrl: string | null = null;
  let isDirectLink = false;
  if (options.withLink) {
    try {
      eManifestUrl = await client.getManifestViewLink(manifest.generator.epaSiteId, mtn);
      isDirectLink = !!eManifestUrl;
    } catch (err) {
      console.error("e-Manifest UI link failed:", err instanceof Error ? err.message : "unknown error");
    }
    eManifestUrl ??= getRcrainfoSignInUrl();
  }

  return {
    ok: true,
    eManifestUrl,
    isDirectLink,
    memo: {
      data: extractLetterData(manifest, alert.daysElapsed),
      firstTransporterSignedAt: dates.firstTransporterSignedAt,
      emails: followups.map((r) => ({
        stage: r.stage,
        sentAt: r.createdAt,
        testMode: r.testMode,
        facility: r.recipients.facility ?? null,
        transporters: r.recipients.transporters ?? [],
        deliveredTo: r.recipients.deliveredTo ?? [],
      })),
      letters: letters.map((l) => ({
        sentAt: l.sentAt,
        testMode: l.testMode,
        agency: l.recipients.agency ?? null,
        deliveredTo: l.recipients.deliveredTo ?? [],
      })),
      stepsTaken: saved ? saved.stepsTaken : await getLatestStepsTaken(supabase, user.id, mtn),
      note: saved?.note ?? "",
      generatedAt: new Date(),
    },
  };
}
