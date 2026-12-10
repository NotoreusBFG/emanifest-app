/**
 * Status sync: re-read open manifests from EPA and save what changed. Shared by the daily job
 * (/api/cron/manifest-status-sync, every account) and the dashboard's "Refresh from EPA" button (one
 * account). All outside effects are passed in, so the rules are testable offline.
 *
 * EPA locks an API ID after three failed sign-ins. So the first rejected sign-in for an account stops every
 * further read for that account in the run; nothing is retried.
 */
import { getManifestSignDates } from "../exceptionReport/letter";
import type { Manifest } from "../rcrainfo/types";

/** Columns the sync owns on the manifests mirror. */
export interface MirrorSnapshot {
  epa_status: string | null;
  generator_signed_at: string | null;
  transporter_signed_at: string | null;
  first_transporter_signed_at: string | null;
  facility_signed_at: string | null;
  generator_state: string | null;
}

export function snapshotFromManifest(manifest: Manifest): MirrorSnapshot {
  const dates = getManifestSignDates(manifest);
  return {
    epa_status: manifest.status ? String(manifest.status) : null,
    generator_signed_at: dates.generatorSignedAt,
    transporter_signed_at: dates.transporterSignedAt,
    first_transporter_signed_at: dates.firstTransporterSignedAt,
    facility_signed_at: dates.facilitySignedAt,
    generator_state: manifest.generator?.siteAddress?.state?.code?.toUpperCase() ?? null,
  };
}

const sameValue = (a: string | null, b: string | null) =>
  a === b || (!!a && !!b && !Number.isNaN(Date.parse(a)) && Date.parse(a) === Date.parse(b));

/**
 * What to write. A value EPA no longer reports never wipes one we hold: EPA's read can lag a signature
 * this app just recorded (see recordManifestLocally), so only new or changed values are written.
 */
export function snapshotChanges(current: MirrorSnapshot, next: MirrorSnapshot): Partial<MirrorSnapshot> {
  const out: Partial<MirrorSnapshot> = {};
  for (const key of Object.keys(next) as (keyof MirrorSnapshot)[]) {
    const value = next[key];
    if (value !== null && !sameValue(value, current[key])) out[key] = value;
  }
  return out;
}

export interface SaveResult {
  changed: boolean;
  /** The facility signature is new with this read. */
  received: boolean;
}

export interface SyncCandidate {
  userId: string;
  epaMtn: string;
  /** When EPA was last asked; null first. */
  checkedAt: string | null;
}

export type RejectionKind = "locked" | "invalid_credentials";

export type OwnerAccess =
  | { ok: true; read(mtn: string): Promise<Manifest> }
  | { ok: false; reason: "no_credentials" | "key_rejected_earlier" };

export interface SyncDeps {
  /** Called at most once per account per run. */
  owner(userId: string): Promise<OwnerAccess>;
  save(userId: string, manifest: Manifest): Promise<SaveResult>;
  /** "locked" or "invalid_credentials" when EPA refused the account's key; anything else is "other". */
  classify(err: unknown): RejectionKind | "other";
  /** Optional: record the rejection (the daily job does, the button reports it to the user instead). */
  onRejected?(userId: string, kind: RejectionKind): Promise<void>;
  /** Optional: an account signed in fine this run. */
  onSignedIn?(userId: string): Promise<void>;
}

export interface SyncResult {
  checked: number;
  changed: number;
  received: number;
  failed: number;
  /** Manifests not read because their account has no saved keys or its key was rejected earlier. */
  skipped: number;
  /** Left for the next run (time budget). */
  remaining: number;
  rejected: { userId: string; kind: RejectionKind }[];
}

export interface SyncLimits {
  concurrency: number;
  budgetMs: number;
  now?: () => number;
}

/** Oldest-checked first, never-checked before everything. */
export function orderCandidates(rows: SyncCandidate[]): SyncCandidate[] {
  const t = (c: SyncCandidate) => (c.checkedAt ? Date.parse(c.checkedAt) || 0 : -Infinity);
  return [...rows].sort((a, b) => t(a) - t(b));
}

export async function runStatusSync(deps: SyncDeps, candidates: SyncCandidate[], limits: SyncLimits): Promise<SyncResult> {
  const clock = limits.now ?? Date.now;
  const started = clock();
  const result: SyncResult = { checked: 0, changed: 0, received: 0, failed: 0, skipped: 0, remaining: 0, rejected: [] };
  const queue = orderCandidates(candidates);
  const owners = new Map<string, Promise<OwnerAccess>>();
  const stopped = new Set<string>();
  const signedIn = new Set<string>();
  let next = 0;

  const access = (userId: string) => {
    let p = owners.get(userId);
    if (!p) {
      p = deps.owner(userId).catch((): OwnerAccess => ({ ok: false, reason: "no_credentials" }));
      owners.set(userId, p);
    }
    return p;
  };

  const worker = async () => {
    while (next < queue.length) {
      if (clock() - started >= limits.budgetMs) return;
      const c = queue[next++];
      if (stopped.has(c.userId)) {
        result.skipped++;
        continue;
      }
      const owner = await access(c.userId);
      if (!owner.ok) {
        result.skipped++;
        continue;
      }
      let manifest: Manifest;
      try {
        manifest = await owner.read(c.epaMtn);
      } catch (err) {
        const kind = deps.classify(err);
        if (kind === "other") {
          result.failed++;
          continue;
        }
        // Count this one as skipped, and every later one for this account.
        result.skipped++;
        if (!stopped.has(c.userId)) {
          stopped.add(c.userId);
          result.rejected.push({ userId: c.userId, kind });
          await deps.onRejected?.(c.userId, kind);
        }
        continue;
      }
      result.checked++;
      if (!signedIn.has(c.userId)) {
        signedIn.add(c.userId);
        await deps.onSignedIn?.(c.userId);
      }
      try {
        const saved = await deps.save(c.userId, manifest);
        if (saved.changed) result.changed++;
        if (saved.received) result.received++;
      } catch {
        result.failed++;
      }
    }
  };

  await Promise.all(Array.from({ length: Math.max(1, limits.concurrency) }, worker));
  result.remaining = queue.length - next;
  return result;
}
