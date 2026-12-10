/**
 * Sends one follow-up email and records it, and runs the daily job. All outside effects are passed in, so
 * the rules that keep a facility from being emailed twice (or at the wrong time) are testable offline.
 */
import type { Manifest } from "../rcrainfo/types";
import { daysSince } from "../exceptionReportTiming";
import { buildFacilityEmail, eligibility, autoStageFor, STAGE_DAY, AUTO_WINDOW_DAYS, type FollowupStage } from "./followup";
import { extractLetterData, getManifestSignDates } from "./letter";
import { buildManifestCopyPdf } from "./pdf";
import { resolveFacilityDelivery, type ExceptionSettings } from "./recipients";

export type FollowupStatus = "sending" | "sent" | "failed" | "no_facility_email";

export interface FollowupRecipients {
  facility?: string | null;
  transporters?: string[];
  cc?: string[];
  deliveredTo?: string[];
}

export interface FollowupRecord {
  userId: string;
  epaMtn: string;
  stage: FollowupStage;
  trigger: "auto" | "manual";
  status: FollowupStatus;
  recipients: FollowupRecipients;
  subject: string | null;
  testMode: boolean;
  providerId: string | null;
}

export interface SendDeps {
  getContactEmails(epaSiteIds: string[]): Promise<Map<string, string>>;
  /** Stages already emailed (counted by the test-mode rule), including an automatic send still in progress. */
  sentStages(userId: string, mtn: string, testMode: boolean): Promise<Set<FollowupStage>>;
  /** Insert a row; returns its id, or null when the one-automatic-send-per-stage index refused it. */
  insert(record: FollowupRecord): Promise<string | null>;
  /** Only the job calls this (users have no update policy). */
  finish(id: string, status: "sent" | "failed", providerId: string | null): Promise<void>;
  hasNoEmailRow(userId: string, mtn: string, stage: FollowupStage): Promise<boolean>;
  send(email: { to: string[]; cc: string[]; replyTo: string; subject: string; text: string; attachments: { filename: string; content: Uint8Array }[] }): Promise<string | null>;
}

export type SendOutcome =
  | { kind: "sent"; stage: FollowupStage; testMode: boolean; deliveredTo: string[]; warning?: string }
  | { kind: "already" }
  | { kind: "no_facility_email" }
  | { kind: "skipped"; reason: string }
  | { kind: "failed"; reason: string };

/** `manifest` must be the copy just read from RCRAInfo. */
export async function sendFacilityFollowup(
  deps: SendDeps,
  input: { userId: string; userEmail: string; manifest: Manifest; trigger: "auto" | "manual"; settings: ExceptionSettings; now?: number }
): Promise<SendOutcome> {
  const { userId, userEmail, manifest, trigger, settings } = input;
  const dates = getManifestSignDates(manifest);
  const due = eligibility({ dates, status: manifest.status }, trigger, input.now ?? Date.now());
  if (!due.ok) return { kind: "skipped", reason: due.reason };

  const data = extractLetterData(manifest, due.days);
  const mtn = data.mtn;
  if (trigger === "auto" && (await deps.sentStages(userId, mtn, settings.testMode)).has(due.stage)) return { kind: "already" };

  const stored = await deps.getContactEmails([data.facility.epaSiteId, ...data.transporters.map((t) => t.epaSiteId)]);
  const facility = stored.get(data.facility.epaSiteId) ?? data.facility.email ?? "";
  const transporters = data.transporters.map((t) => ({ name: t.name, email: stored.get(t.epaSiteId) ?? t.email ?? "" }));
  const base = { userId, epaMtn: mtn, stage: due.stage, trigger, testMode: settings.testMode };

  const delivery = resolveFacilityDelivery(settings, { facility, transporters }, userEmail);
  if (!delivery.ok) {
    if (delivery.error !== "No facility email on file.") return { kind: "failed", reason: delivery.error };
    if (!(await deps.hasNoEmailRow(userId, mtn, due.stage))) {
      await deps.insert({ ...base, status: "no_facility_email", recipients: {}, subject: null, providerId: null });
    }
    return { kind: "no_facility_email" };
  }

  const email = buildFacilityEmail({
    data,
    stage: due.stage,
    days: due.days,
    shipDate: manifest.shippedDate ?? dates.firstTransporterSignedAt,
    senderEmail: userEmail,
  });
  const subject = delivery.subjectPrefix + email.subject;
  const record = {
    ...base,
    subject,
    recipients: {
      facility,
      transporters: transporters.map((t) => t.email.trim()).filter(Boolean),
      cc: delivery.cc,
      deliveredTo: delivery.to,
    },
  };

  // Automatic: claim the stage BEFORE sending, so two runs at once cannot both send.
  let claim: string | null = null;
  if (trigger === "auto") {
    claim = await deps.insert({ ...record, status: "sending", providerId: null });
    if (!claim) return { kind: "already" };
  }

  let providerId: string | null;
  try {
    providerId = await deps.send({
      to: delivery.to,
      cc: delivery.cc,
      replyTo: userEmail,
      subject,
      text: delivery.banner + email.text,
      attachments: [{ filename: `manifest-${mtn}.pdf`, content: buildManifestCopyPdf(data) }],
    });
  } catch (err) {
    if (claim) await deps.finish(claim, "failed", null);
    return { kind: "failed", reason: `The email could not be sent: ${err instanceof Error ? err.message : "unknown error"}` };
  }

  const sent = { kind: "sent" as const, stage: due.stage, testMode: delivery.testMode, deliveredTo: delivery.to };
  try {
    if (claim) await deps.finish(claim, "sent", providerId);
    else if (!(await deps.insert({ ...record, status: "sent", providerId }))) throw new Error("not recorded");
  } catch {
    return { ...sent, warning: "The email was sent, but saving the record failed." };
  }
  return sent;
}

/* ---------------------------------------------------------------- daily job */

export interface Candidate {
  userId: string;
  epaMtn: string;
  generatorSignedAt: string | null;
  firstTransporterSignedAt: string | null;
  createdAt: string;
}

/** Extra days a manifest with no known order-1 date is still read, so a late sync isn't missed. */
const UNKNOWN_DATE_SLACK = 30;

/** Cheap pre-filter on the local mirror; the live read decides. Known dates first, oldest first. */
export function pickCandidates(rows: Candidate[], now: number = Date.now()): Candidate[] {
  const last = STAGE_DAY.day45 + AUTO_WINDOW_DAYS - 1;
  const known: [number, Candidate][] = [];
  const unknown: [number, Candidate][] = [];
  for (const c of rows) {
    if (c.firstTransporterSignedAt) {
      const d = daysSince(c.firstTransporterSignedAt, now);
      if (d !== null && autoStageFor(d)) known.push([d, c]);
    } else {
      // The transporter signs on or after the generator, so days-since-this is never less than the clock.
      const d = daysSince(c.generatorSignedAt ?? c.createdAt, now);
      if (d !== null && d >= STAGE_DAY.day35 && d <= last + UNKNOWN_DATE_SLACK) unknown.push([d, c]);
    }
  }
  const oldestFirst = (a: [number, Candidate], b: [number, Candidate]) => b[0] - a[0];
  return [...known.sort(oldestFirst), ...unknown.sort(oldestFirst)].map(([, c]) => c);
}

export type Owner = { email: string; read(mtn: string): Promise<Manifest> };

export interface JobDeps extends SendDeps {
  autoEnabled(): Promise<boolean>;
  settings(): Promise<ExceptionSettings>;
  candidates(): Promise<Candidate[]>;
  /** Null when this owner gets no automatic emails (account type, not approved, no saved credentials). */
  owner(userId: string): Promise<Owner | null>;
  /** Bring the mirror up to date with what was just read. */
  syncMirror(userId: string, manifest: Manifest): Promise<void>;
  /** True when the error is EPA rejecting the sign-in itself. */
  isAuthFailure(err: unknown): boolean;
  pause(): Promise<void>;
}

export interface JobResult {
  enabled: boolean;
  checked: number;
  sent: number;
  alreadySent: number;
  noFacilityEmail: number;
  skipped: number;
  failed: number;
  /** Left for the next run because of the time or send limit. */
  deferred: number;
}

export async function runFollowupJob(
  deps: JobDeps,
  limits: { maxSends: number; budgetMs: number; now?: () => number } = { maxSends: 20, budgetMs: 25_000 }
): Promise<JobResult> {
  const result: JobResult = { enabled: false, checked: 0, sent: 0, alreadySent: 0, noFacilityEmail: 0, skipped: 0, failed: 0, deferred: 0 };
  if (!(await deps.autoEnabled())) return result;
  result.enabled = true;

  const clock = limits.now ?? Date.now;
  const started = clock();
  const settings = await deps.settings();
  const candidates = pickCandidates(await deps.candidates(), started);
  const owners = new Map<string, Owner | null>();

  for (const [i, c] of candidates.entries()) {
    if (result.sent >= limits.maxSends || clock() - started >= limits.budgetMs) {
      result.deferred = candidates.length - i;
      break;
    }
    try {
      // Known date and that stage already emailed: no need to call EPA.
      if (c.firstTransporterSignedAt) {
        const stage = autoStageFor(daysSince(c.firstTransporterSignedAt, started)!);
        if (stage && (await deps.sentStages(c.userId, c.epaMtn, settings.testMode)).has(stage)) {
          result.alreadySent++;
          continue;
        }
      }
      if (!owners.has(c.userId)) owners.set(c.userId, await deps.owner(c.userId));
      const owner = owners.get(c.userId);
      if (!owner) {
        result.skipped++;
        continue;
      }

      let manifest: Manifest;
      result.checked++;
      try {
        manifest = await owner.read(c.epaMtn);
      } catch (err) {
        // One rejected sign-in stops all of this owner's reads: EPA locks an API ID after three.
        if (deps.isAuthFailure(err)) owners.set(c.userId, null);
        result.skipped++;
        continue;
      }
      await deps.syncMirror(c.userId, manifest);

      const outcome = await sendFacilityFollowup(deps, {
        userId: c.userId,
        userEmail: owner.email,
        manifest,
        trigger: "auto",
        settings,
        now: started,
      });
      if (outcome.kind === "sent") {
        result.sent++;
        await deps.pause();
      } else if (outcome.kind === "already") result.alreadySent++;
      else if (outcome.kind === "no_facility_email") result.noFacilityEmail++;
      else if (outcome.kind === "skipped") result.skipped++;
      else result.failed++;
    } catch (err) {
      console.error("exception follow-up failed for one manifest:", err instanceof Error ? err.message : "unknown error");
      result.failed++;
    }
  }
  return result;
}
