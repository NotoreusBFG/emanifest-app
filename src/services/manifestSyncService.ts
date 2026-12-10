import type { SupabaseClient } from "@supabase/supabase-js";
import { describeRcrainfoError } from "@/lib/rcrainfo/formatError";
import { CLOSED_STATUSES } from "@/lib/exceptionReportTiming";
import {
  snapshotChanges,
  snapshotFromManifest,
  type MirrorSnapshot,
  type OwnerAccess,
  type RejectionKind,
  type SaveResult,
  type SyncCandidate,
  type SyncDeps,
} from "@/lib/manifestSync/sync";
import { getRcrainfoClientForUser } from "@/services/manifestService";
import { recordKeyRejected, recordKeyVerified } from "@/services/onboardingRepository";
import { storedKeyFingerprint } from "@/lib/manifestSync/fingerprint";
import type { Manifest } from "@/lib/rcrainfo/types";

const SNAPSHOT_COLUMNS =
  "epa_status, generator_signed_at, transporter_signed_at, first_transporter_signed_at, facility_signed_at, generator_state";

/**
 * Writes what EPA just said about one manifest to the owner's mirror row. Always stamps epa_checked_at
 * (which on its own does not move updated_at, see migration 2026121001); everything else only when it
 * changed. Works with a user's session client (RLS) or the service client.
 */
export async function saveEpaSnapshot(db: SupabaseClient, userId: string, manifest: Manifest): Promise<SaveResult> {
  const { data: row, error } = await db
    .from("manifests")
    .select(SNAPSHOT_COLUMNS)
    .eq("user_id", userId)
    .eq("epa_mtn", manifest.manifestTrackingNumber)
    .maybeSingle();
  if (error) throw new Error(`Could not read the manifest: ${error.message}`);
  if (!row) return { changed: false, received: false };
  const current = row as MirrorSnapshot;
  const changes = snapshotChanges(current, snapshotFromManifest(manifest));
  const changed = Object.keys(changes).length > 0;
  const now = new Date().toISOString();
  const { error: updateError } = await db
    .from("manifests")
    .update({ ...changes, epa_checked_at: now, ...(changed ? { last_synced_at: now } : {}) })
    .eq("user_id", userId)
    .eq("epa_mtn", manifest.manifestTrackingNumber);
  if (updateError) throw new Error(`Could not save the manifest: ${updateError.message}`);
  return { changed, received: !current.facility_signed_at && !!changes.facility_signed_at };
}

/** Open manifests (no facility signature, not closed) as sync candidates; one account or all of them. */
export async function listOpenSyncCandidates(db: SupabaseClient, userId?: string): Promise<SyncCandidate[]> {
  const out: SyncCandidate[] = [];
  for (let from = 0; ; from += 1000) {
    let query = db
      .from("manifests")
      .select("user_id, epa_mtn, epa_status, epa_checked_at")
      .is("facility_signed_at", null)
      .order("id")
      .range(from, from + 999);
    if (userId) query = query.eq("user_id", userId);
    const { data, error } = await query;
    if (error) throw new Error(`Could not list manifests: ${error.message}`);
    for (const r of data ?? []) {
      if (r.epa_status && CLOSED_STATUSES.includes(r.epa_status)) continue;
      out.push({ userId: r.user_id, epaMtn: r.epa_mtn, checkedAt: r.epa_checked_at });
    }
    if (!data || data.length < 1000) return out;
  }
}

export function classifyRcrainfoError(err: unknown): RejectionKind | "other" {
  const kind = describeRcrainfoError(err).kind;
  return kind === "locked" || kind === "invalid_credentials" ? kind : "other";
}


export interface SyncState {
  keyRejectedAt: string | null;
  keyRejectedKind: RejectionKind | null;
  rejectedKeyFingerprint: string | null;
  lastRefreshAt: string | null;
  lastRefreshRemaining: number;
}

export async function getSyncState(db: SupabaseClient, userId: string): Promise<SyncState | null> {
  const { data } = await db
    .from("manifest_sync_state")
    .select("key_rejected_at, key_rejected_kind, rejected_key_fingerprint, last_refresh_at, last_refresh_remaining")
    .eq("user_id", userId)
    .maybeSingle();
  if (!data) return null;
  return {
    keyRejectedAt: data.key_rejected_at,
    keyRejectedKind: data.key_rejected_kind,
    rejectedKeyFingerprint: data.rejected_key_fingerprint,
    lastRefreshAt: data.last_refresh_at,
    lastRefreshRemaining: data.last_refresh_remaining ?? 0,
  };
}

export async function upsertSyncState(db: SupabaseClient, userId: string, values: Record<string, unknown>): Promise<void> {
  const { error } = await db
    .from("manifest_sync_state")
    .upsert({ user_id: userId, ...values, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (error) throw new Error(`Could not save the sync state: ${error.message}`);
}

const CLEAR_REJECTION = { key_rejected_at: null, key_rejected_kind: null, rejected_key_fingerprint: null };

/**
 * The daily job's view of each account. `db` is the service-role client; every query is filtered to one
 * account. Own saved keys only: no delegation fallback, no shared key.
 */
export function dailySyncDeps(db: SupabaseClient): SyncDeps {
  const fingerprints = new Map<string, string>();
  const hadRejection = new Set<string>();
  return {
    async owner(userId): Promise<OwnerAccess> {
      const { data: creds } = await db
        .from("user_credentials")
        .select("epa_api_id, epa_api_key")
        .eq("user_id", userId)
        .maybeSingle();
      if (!creds?.epa_api_id || !creds?.epa_api_key) return { ok: false, reason: "no_credentials" };
      const fingerprint = storedKeyFingerprint(creds.epa_api_id, creds.epa_api_key);
      fingerprints.set(userId, fingerprint);
      const state = await getSyncState(db, userId);
      if (state?.rejectedKeyFingerprint) {
        if (state.rejectedKeyFingerprint === fingerprint) return { ok: false, reason: "key_rejected_earlier" };
        hadRejection.add(userId);
      }
      const client = await getRcrainfoClientForUser(db, userId);
      return { ok: true, read: (mtn) => client.getManifest(mtn) };
    },
    save: (userId, manifest) => saveEpaSnapshot(db, userId, manifest),
    classify: classifyRcrainfoError,
    async onRejected(userId, kind) {
      if (kind === "invalid_credentials") await recordKeyRejected(db, userId);
      await upsertSyncState(db, userId, {
        key_rejected_at: new Date().toISOString(),
        key_rejected_kind: kind,
        rejected_key_fingerprint: fingerprints.get(userId) ?? null,
      });
    },
    async onSignedIn(userId) {
      // The saved key works: the setup panel shows it verified, and an old rejection is forgotten.
      await recordKeyVerified(db, userId);
      if (hadRejection.has(userId)) await upsertSyncState(db, userId, CLEAR_REJECTION);
    },
  };
}

export { CLEAR_REJECTION, storedKeyFingerprint };
