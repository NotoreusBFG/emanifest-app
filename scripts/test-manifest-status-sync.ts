/**
 * Offline checks for the manifest status sync (daily job + "Refresh from EPA") and the dashboard's open
 * manifests groups. No network, no database: npx tsx scripts/test-manifest-status-sync.ts
 */
import assert from "node:assert/strict";
import { AGE_GROUPS, ageGroupFor, groupOpenManifests, type OpenManifestFields } from "../src/lib/manifestSync/openManifests";
import {
  orderCandidates,
  runStatusSync,
  snapshotChanges,
  snapshotFromManifest,
  type MirrorSnapshot,
  type SyncCandidate,
  type SyncDeps,
} from "../src/lib/manifestSync/sync";
import { manualStageFor, MANUAL_FIRST_DAY } from "../src/lib/exceptionReport/followup";
import { storedKeyFingerprint } from "../src/lib/manifestSync/fingerprint";
import { checkJobSecret } from "../src/lib/jobs/secret";
import type { Manifest } from "../src/lib/rcrainfo/types";
import { daysSince, exceptionClockStart } from "../src/lib/exceptionReportTiming";
import { deriveOnboardingStepStatuses, deriveOverallOnboardingStatus } from "../src/lib/onboardingStatus";
import type { OnboardingProgress } from "../src/services/onboardingRepository";

const NOW = Date.parse("2026-12-10T15:00:00Z");
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000 - 3_600_000).toISOString();
const signed = (when: string) => [{ signer: { firstName: "A", lastName: "B" }, signatureDate: when }];

function row(days: number | null, partial: Partial<OpenManifestFields> & { id?: string } = {}): OpenManifestFields & { id: string } {
  return {
    id: partial.id ?? `m${days}`,
    epa_status: "InTransit",
    generator_signed_at: days === null ? null : daysAgo(days + 1),
    first_transporter_signed_at: days === null ? null : daysAgo(days),
    transporter_signed_at: days === null ? null : daysAgo(days),
    facility_signed_at: null,
    ...partial,
  };
}

function manifest(mtn: string, partial: Record<string, unknown> = {}): Manifest {
  return {
    manifestTrackingNumber: mtn,
    status: "InTransit",
    generator: { epaSiteId: "VAD1", name: "Gen", siteAddress: { state: { code: "va" } }, electronicSignaturesInfo: signed(daysAgo(41)) },
    transporters: [{ epaSiteId: "VAT1", name: "Haul", order: 1, electronicSignaturesInfo: signed(daysAgo(40)) }],
    designatedFacility: { epaSiteId: "OHF1", name: "Facility" },
    ...partial,
  } as unknown as Manifest;
}

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log("ok  -", name);
}

class Rejected extends Error {
  constructor(public kind: "locked" | "invalid_credentials") {
    super(kind);
  }
}

function deps(options: {
  owners?: Record<string, "no_credentials" | "key_rejected_earlier">;
  fail?: (userId: string, mtn: string) => Error | null;
  delayMs?: number;
} = {}) {
  const reads: string[] = [];
  const saved: string[] = [];
  const rejected: string[] = [];
  const signedIn: string[] = [];
  const ownerCalls: string[] = [];
  const d: SyncDeps = {
    async owner(userId) {
      ownerCalls.push(userId);
      const reason = options.owners?.[userId];
      if (reason) return { ok: false, reason };
      return {
        ok: true,
        read: async (mtn) => {
          reads.push(`${userId}:${mtn}`);
          if (options.delayMs) await new Promise((r) => setTimeout(r, options.delayMs));
          const err = options.fail?.(userId, mtn);
          if (err) throw err;
          return manifest(mtn);
        },
      };
    },
    async save(userId, m) {
      saved.push(`${userId}:${m.manifestTrackingNumber}`);
      return { changed: m.manifestTrackingNumber.endsWith("C"), received: m.manifestTrackingNumber.endsWith("R") };
    },
    classify: (err) => (err instanceof Rejected ? err.kind : "other"),
    async onRejected(userId) {
      rejected.push(userId);
    },
    async onSignedIn(userId) {
      signedIn.push(userId);
    },
  };
  return { d, reads, saved, rejected, signedIn, ownerCalls };
}

const cand = (userId: string, epaMtn: string, checkedAt: string | null = null): SyncCandidate => ({ userId, epaMtn, checkedAt });

async function main() {
  await check("age groups: edges, no gaps, no overlap", () => {
    const at = (d: number) => ageGroupFor(d).id;
    assert.deepEqual(
      [0, 30, 31, 44, 45, 51, 52, 59, 60, 400].map(at),
      ["open", "open", "check", "check", "followup", "followup", "prepare", "prepare", "file", "file"]
    );
    for (let day = 0; day <= 120; day++) {
      assert.equal(AGE_GROUPS.filter((g) => day >= g.from && day <= g.to).length, 1, `day ${day} in exactly one group`);
    }
  });

  await check("open manifests: grouped, oldest first, received/closed left out, unshipped separate", () => {
    const rows = [
      row(10),
      row(33, { id: "a" }),
      row(40, { id: "b" }),
      row(47),
      row(55),
      row(61),
      row(90),
      row(70, { facility_signed_at: daysAgo(2) }),
      row(70, { id: "closed", epa_status: "Corrected" }),
      row(null, { id: "pending", epa_status: "Scheduled" }),
    ];
    const g = groupOpenManifests(rows, NOW);
    assert.equal(g.openCount, 8);
    const ids = Object.fromEntries(g.groups.map((x) => [x.group.id, x.items.map((i) => i.days)]));
    assert.deepEqual(ids, { open: [10], check: [40, 33], followup: [47], prepare: [55], file: [90, 61] });
    assert.deepEqual(g.notShipped.map((r) => r.id), ["pending"]);
  });

  await check("days fall back to the generator signature when the order-1 date is unknown", () => {
    const g = groupOpenManifests([row(null, { id: "x", generator_signed_at: daysAgo(46), transporter_signed_at: daysAgo(45) })], NOW);
    assert.equal(g.groups.find((x) => x.group.id === "followup")?.items[0]?.days, 46);
  });

  await check("Email facility is offered from day 31", () => {
    assert.equal(MANUAL_FIRST_DAY, 31);
    assert.deepEqual([30, 31, 44, 45].map(manualStageFor), [null, "day35", "day35", "day45"]);
    assert.equal(ageGroupFor(MANUAL_FIRST_DAY).id, "check", "button starts where the 'Check on it' group starts");
  });

  await check("snapshot: status, signatures, order-1 date and state read from EPA", () => {
    const s = snapshotFromManifest(
      manifest("1R", { status: "Signed", designatedFacility: { epaSiteId: "F", name: "F", electronicSignaturesInfo: signed(daysAgo(1)) } })
    );
    assert.equal(s.epa_status, "Signed");
    assert.equal(s.facility_signed_at, daysAgo(1));
    assert.equal(s.first_transporter_signed_at, daysAgo(40));
    assert.equal(s.transporter_signed_at, daysAgo(40));
    assert.equal(s.generator_state, "VA");
  });

  await check("changes: only new or different values; EPA lag never wipes a signature we hold", () => {
    const current: MirrorSnapshot = {
      epa_status: "InTransit",
      generator_signed_at: "2026-10-30T10:00:00Z",
      transporter_signed_at: "2026-10-31T10:00:00.000Z",
      first_transporter_signed_at: null,
      facility_signed_at: null,
      generator_state: "VA",
    };
    assert.deepEqual(snapshotChanges(current, { ...current, transporter_signed_at: "2026-10-31T10:00:00Z" }), {}, "same instant, other format");
    assert.deepEqual(snapshotChanges(current, { ...current, generator_signed_at: null, transporter_signed_at: null }), {});
    assert.deepEqual(
      snapshotChanges(current, { ...current, epa_status: "Signed", facility_signed_at: "2026-12-09T00:00:00Z" }),
      { epa_status: "Signed", facility_signed_at: "2026-12-09T00:00:00Z" }
    );
  });

  await check("run: oldest-checked first, never-checked before all", () => {
    const order = orderCandidates([cand("u", "B", daysAgo(1)), cand("u", "A", daysAgo(5)), cand("u", "N", null)]).map((c) => c.epaMtn);
    assert.deepEqual(order, ["N", "A", "B"]);
  });

  await check("run: reads every open manifest of every account and counts changes and receipts", async () => {
    const f = deps();
    const r = await runStatusSync(f.d, [cand("u1", "1C"), cand("u1", "2R"), cand("u2", "3"), cand("u2", "4C")], { concurrency: 3, budgetMs: 10_000 });
    assert.deepEqual([r.checked, r.changed, r.received, r.failed, r.skipped, r.remaining], [4, 2, 1, 0, 0, 0]);
    assert.deepEqual(f.ownerCalls.sort(), ["u1", "u2"], "one sign-in setup per account");
    assert.deepEqual(f.signedIn.sort(), ["u1", "u2"]);
  });

  await check("run: a rejected key stops that account at once, records it once, other accounts carry on", async () => {
    const f = deps({ fail: (u) => (u === "bad" ? new Rejected("invalid_credentials") : null) });
    const list = [cand("bad", "1"), cand("bad", "2"), cand("bad", "3"), cand("bad", "4"), cand("ok", "5"), cand("ok", "6")];
    const r = await runStatusSync(f.d, list, { concurrency: 1, budgetMs: 10_000 });
    assert.equal(f.reads.filter((x) => x.startsWith("bad:")).length, 1, "exactly one EPA call with the bad key");
    assert.deepEqual(f.rejected, ["bad"]);
    assert.deepEqual(r.rejected, [{ userId: "bad", kind: "invalid_credentials" }]);
    assert.deepEqual([r.checked, r.skipped], [2, 4]);
  });

  await check("run: with 3 reads at once, a rejection still costs at most 3 calls and one record", async () => {
    const f = deps({ fail: () => new Rejected("locked"), delayMs: 5 });
    const r = await runStatusSync(f.d, Array.from({ length: 10 }, (_, i) => cand("bad", `${i}`)), { concurrency: 3, budgetMs: 10_000 });
    assert.ok(f.reads.length <= 3, `reads: ${f.reads.length}`);
    assert.deepEqual(f.rejected, ["bad"]);
    assert.equal(r.rejected[0].kind, "locked");
    assert.equal(r.skipped, 10);
  });

  await check("run: accounts with no keys, or a key rejected earlier, are not read at all", async () => {
    const f = deps({ owners: { none: "no_credentials", old: "key_rejected_earlier" } });
    const r = await runStatusSync(f.d, [cand("none", "1"), cand("old", "2"), cand("ok", "3")], { concurrency: 2, budgetMs: 10_000 });
    assert.deepEqual(f.reads, ["ok:3"]);
    assert.deepEqual([r.checked, r.skipped, r.rejected.length], [1, 2, 0]);
  });

  await check("run: an ordinary read error is counted and the run continues", async () => {
    const f = deps({ fail: (_u, mtn) => (mtn === "2" ? new Error("404") : null) });
    const r = await runStatusSync(f.d, [cand("u", "1"), cand("u", "2"), cand("u", "3")], { concurrency: 1, budgetMs: 10_000 });
    assert.deepEqual([r.checked, r.failed, r.rejected.length], [2, 1, 0]);
  });

  await check("run: the time budget leaves the rest for next time", async () => {
    let t = 0;
    const f = deps();
    const r = await runStatusSync(f.d, Array.from({ length: 6 }, (_, i) => cand("u", `${i}`)), {
      concurrency: 1,
      budgetMs: 3,
      now: () => t++,
    });
    assert.ok(r.remaining > 0 && r.checked + r.remaining === 6, JSON.stringify(r));
  });

  await check("key fingerprint changes when new keys are saved, and never contains them", () => {
    const a = storedKeyFingerprint("enc-id-1", "enc-key-1");
    assert.equal(a, storedKeyFingerprint("enc-id-1", "enc-key-1"));
    assert.notEqual(a, storedKeyFingerprint("enc-id-1", "enc-key-2"));
    assert.ok(!a.includes("enc"));
  });

  await check("cron secret: unset or short refuses, wrong is 401, right passes", () => {
    const secret = "x".repeat(32);
    assert.equal(checkJobSecret("anything", undefined), "unconfigured");
    assert.equal(checkJobSecret("short", "short"), "unconfigured");
    assert.equal(checkJobSecret(null, secret), "wrong");
    assert.equal(checkJobSecret("y".repeat(32), secret), "wrong");
    assert.equal(checkJobSecret(secret, secret), "ok");
  });

  await check("facility email label: age at send counts from the clock start, not the stage name", () => {
    const start = exceptionClockStart({ generatorSignedAt: daysAgo(116), firstTransporterSignedAt: daysAgo(115) });
    assert.equal(start, daysAgo(115));
    // Sent just now on a manifest picked up 115 days ago: day 115, even though it is the "day45" email.
    assert.equal(daysSince(start, NOW), 115);
    // Sent 70 days ago: day 45.
    assert.equal(daysSince(start, NOW - 70 * 86_400_000), 45);
    // Falls back to the generator's signature.
    assert.equal(exceptionClockStart({ generatorSignedAt: daysAgo(40) }), daysAgo(40));
    assert.equal(exceptionClockStart({}), null);
  });

  await check("setup panel: a verified key completes every step; saved-only is yellow; nothing is red", () => {
    const empty: OnboardingProgress = {
      cdxAccountDoneAt: null, epaIdRequestedAt: null, epaIdNumber: null, esaCompletedAt: null,
      apiKeyGeneratedAt: null, apiCredentialsEnteredAt: null, apiCredentialsValidatedAt: null,
    };
    assert.equal(deriveOverallOnboardingStatus(deriveOnboardingStepStatuses(empty)), "red");
    const saved = deriveOnboardingStepStatuses({ ...empty, apiCredentialsEnteredAt: daysAgo(0) });
    assert.equal(saved.apiCredentials, "failed");
    assert.equal(deriveOverallOnboardingStatus(saved), "yellow");
    const verified = deriveOnboardingStepStatuses({ ...empty, apiCredentialsEnteredAt: daysAgo(0), apiCredentialsValidatedAt: daysAgo(0) });
    assert.deepEqual(Object.values(verified), ["done", "done", "done", "done", "done"]);
    assert.equal(deriveOverallOnboardingStatus(verified), "green");
  });

  console.log(`\nAll ${passed} status sync checks passed.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
