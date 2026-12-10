/**
 * Wires the follow-up rules to Supabase, RCRAInfo and Resend. Plain server module, NOT "use server":
 * nothing here may be callable from a browser.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { JobDeps, SendDeps } from "@/lib/exceptionReport/followupSend";
import { saveEpaSnapshot } from "@/services/manifestSyncService";
import { sendEmailWithOptions } from "@/lib/email/resendClient";
import { RcrainfoApiError } from "@/lib/rcrainfo/types";
import { getRcrainfoClientForUser } from "@/services/manifestService";
import { getContactEmails, getExceptionSettings } from "@/services/exceptionReportRepository";
import {
  finishFollowup,
  insertFollowup,
  listFollowups,
  listOpenManifests,
  summarizeFollowups,
} from "@/services/followupRepository";

/** Account types that ship waste and so may have automatic emails sent in their name. */
const AUTO_ACCOUNT_TYPES = ["generator", "third_party"];

export function sendDeps(db: SupabaseClient): SendDeps {
  return {
    getContactEmails: (ids) => getContactEmails(db, ids),
    async sentStages(userId, mtn, testMode) {
      const rows = await listFollowups(db, userId, mtn);
      const done = new Set(Object.keys(summarizeFollowups(rows, testMode).sent) as ("day35" | "day45")[]);
      // A claimed send that never finished also blocks: better no email than two.
      for (const r of rows) if (r.status === "sending" && r.testMode === testMode) done.add(r.stage);
      return done;
    },
    insert: (record) => insertFollowup(db, record),
    finish: (id, status, providerId) => finishFollowup(db, id, status, providerId),
    async hasNoEmailRow(userId, mtn, stage) {
      return (await listFollowups(db, userId, mtn)).some((r) => r.status === "no_facility_email" && r.stage === stage);
    },
    send: (email) => sendEmailWithOptions(email),
  };
}

/** `db` is the service-role client; every query below is filtered to one owner. */
export function jobDeps(db: SupabaseClient): JobDeps {
  return {
    ...sendDeps(db),
    // Throws on a read error, so a wrong key shows up as a failed job and not as "switched off".
    async autoEnabled() {
      const { data, error } = await db.from("exception_report_settings").select("auto_facility_emails").eq("id", true).maybeSingle();
      if (error) throw new Error(`Could not read the settings: ${error.message}`);
      return data?.auto_facility_emails === true;
    },
    settings: () => getExceptionSettings(db),
    candidates: () => listOpenManifests(db),
    async owner(userId) {
      const { data: profile } = await db.from("profiles").select("account_type, approved_at").eq("user_id", userId).maybeSingle();
      if (!profile || !AUTO_ACCOUNT_TYPES.includes(profile.account_type)) return null;
      if (profile.account_type === "generator" && !profile.approved_at) return null;
      const { data } = await db.auth.admin.getUserById(userId);
      const email = data.user?.email;
      if (!email) return null;
      try {
        // The owner's own saved keys only: no delegation fallback, no shared key.
        const client = await getRcrainfoClientForUser(db, userId);
        return { email, read: (mtn) => client.getManifest(mtn) };
      } catch {
        return null;
      }
    },
    // Same save step as the daily status sync and the Refresh from EPA button.
    syncMirror: async (userId, manifest) => {
      await saveEpaSnapshot(db, userId, manifest);
    },
    isAuthFailure: (err) => err instanceof RcrainfoApiError && !!err.meta?.authStage,
    // Resend allows only a couple of requests a second.
    pause: () => new Promise((resolve) => setTimeout(resolve, 600)),
  };
}
