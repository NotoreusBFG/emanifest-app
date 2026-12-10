"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { describeRcrainfoError, RCRAINFO_INVALID_MESSAGE, RCRAINFO_LOCKED_MESSAGE } from "@/lib/rcrainfo/formatError";
import { runStatusSync, type RejectionKind } from "@/lib/manifestSync/sync";
import { getRcrainfoClientForAction } from "@/services/manifestService";
import { recordKeyRejected, recordKeyVerified } from "@/services/onboardingRepository";
import {
  CLEAR_REJECTION,
  classifyRcrainfoError,
  getSyncState,
  listOpenSyncCandidates,
  saveEpaSnapshot,
  storedKeyFingerprint,
  upsertSyncState,
} from "@/services/manifestSyncService";

/** One full refresh per user per 5 minutes. A refresh cut short by the time budget can be continued at once. */
const REFRESH_COOLDOWN_MS = 5 * 60_000;
/** Stays well inside the page's 60-second limit. */
const REFRESH_BUDGET_MS = 40_000;

export type RefreshResult = {
  ok: boolean;
  message: string;
  /** Set when EPA refused the key, so the button can show the Settings / Regenerate links. */
  rejected?: RejectionKind;
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "Refresh from EPA": re-reads the signed-in user's open manifests (their workspace's, for a team member). */
export async function refreshFromEpaAction(): Promise<RefreshResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, message: "Not logged in." };

  const state = await getSyncState(supabase, user.id);
  if (state?.lastRefreshAt && state.lastRefreshRemaining === 0) {
    const wait = REFRESH_COOLDOWN_MS - (Date.now() - Date.parse(state.lastRefreshAt));
    if (wait > 0) {
      const minutes = Math.ceil(wait / 60_000);
      return { ok: false, message: `Refreshed a moment ago. You can refresh again in ${plural(minutes, "minute")}.` };
    }
  }

  let resolved;
  try {
    resolved = await getRcrainfoClientForAction(supabase, user.id);
  } catch (err) {
    return { ok: false, message: describeRcrainfoError(err).message };
  }
  const { client, effectiveUserId } = resolved;
  const ownKeys = effectiveUserId === user.id;

  const candidates = await listOpenSyncCandidates(supabase, effectiveUserId);
  // Recorded before the run, so a second click during it is refused too.
  await upsertSyncState(supabase, user.id, { last_refresh_at: new Date().toISOString(), last_refresh_remaining: 0 });
  if (!candidates.length) return { ok: true, message: "No open manifests to check." };

  const result = await runStatusSync(
    {
      owner: async () => ({ ok: true, read: (mtn) => client.getManifest(mtn) }),
      save: (userId, manifest) => saveEpaSnapshot(supabase, userId, manifest),
      classify: classifyRcrainfoError,
      // Only the key's owner can record or clear the daily job's skip (their own row).
      async onRejected(_userId, kind) {
        if (!ownKeys) return;
        if (kind === "invalid_credentials") await recordKeyRejected(supabase, user.id);
        const { data: creds } = await supabase
          .from("user_credentials")
          .select("epa_api_id, epa_api_key")
          .eq("user_id", user.id)
          .maybeSingle();
        await upsertSyncState(supabase, user.id, {
          key_rejected_at: new Date().toISOString(),
          key_rejected_kind: kind,
          rejected_key_fingerprint:
            creds?.epa_api_id && creds?.epa_api_key ? storedKeyFingerprint(creds.epa_api_id, creds.epa_api_key) : null,
        });
      },
      async onSignedIn() {
        if (!ownKeys) return;
        await recordKeyVerified(supabase, user.id);
        if (state?.keyRejectedAt) await upsertSyncState(supabase, user.id, CLEAR_REJECTION);
      },
    },
    candidates,
    { concurrency: 3, budgetMs: REFRESH_BUDGET_MS }
  );

  await upsertSyncState(supabase, user.id, { last_refresh_remaining: result.remaining });
  revalidatePath("/dashboard");

  const rejected = result.rejected[0];
  if (rejected) {
    const headline = rejected.kind === "locked" ? RCRAINFO_LOCKED_MESSAGE : RCRAINFO_INVALID_MESSAGE;
    const done = result.checked ? ` ${plural(result.checked, "manifest")} were checked before that.` : "";
    return { ok: false, rejected: rejected.kind, message: `${headline} EPA refused the key, so the refresh stopped and nothing was retried.${done}` };
  }

  const parts = [`Checked ${result.checked} of ${plural(candidates.length, "open manifest")}.`];
  parts.push(result.changed ? `${result.changed} updated${result.received ? `, ${result.received} now received by the facility` : ""}.` : "No changes.");
  if (result.failed) parts.push(`${result.failed} could not be read from EPA.`);
  if (result.remaining) parts.push(`${result.remaining} not checked yet: click Refresh from EPA again to continue.`);
  return { ok: result.failed === 0, message: parts.join(" ") };
}
