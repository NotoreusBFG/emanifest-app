/**
 * Offline checks for the day-35 / day-45 facility emails, the daily job and the day-60 memo
 * (no network, no email, no database, no RCRAInfo).
 * Run: npx tsx scripts/test-exception-followups.ts
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exceptionClockDays, getExceptionReportAlert } from "../src/lib/exceptionReportTiming";
import { autoStageFor, buildFacilityEmail, eligibility, manualStageFor } from "../src/lib/exceptionReport/followup";
import {
  pickCandidates,
  runFollowupJob,
  sendFacilityFollowup,
  type FollowupRecord,
  type JobDeps,
} from "../src/lib/exceptionReport/followupSend";
import { extractLetterData, getManifestSignDates } from "../src/lib/exceptionReport/letter";
import { buildMemoPdf, buildMemoSections, filingSteps, type MemoInput } from "../src/lib/exceptionReport/memo";
import { letterAccess, resolveFacilityDelivery } from "../src/lib/exceptionReport/recipients";
import { checkJobSecret } from "../src/lib/jobs/secret";
import { epaLinkFrom } from "../src/lib/rcrainfo/client";
import type { Manifest } from "../src/lib/rcrainfo/types";

const NOW = Date.parse("2026-12-04T15:00:00Z");
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000 - 3_600_000).toISOString();
const signed = (when: string) => [{ signer: { firstName: "A", lastName: "B" }, signatureDate: when }];

function manifest(days: number, partial: Record<string, unknown> = {}): Manifest {
  return {
    manifestTrackingNumber: "100091912ELC",
    status: "InTransit",
    shippedDate: daysAgo(days),
    generator: {
      epaSiteId: "VAD000000001",
      name: "Acme Plating",
      siteAddress: { state: { code: "VA" } },
      contact: { firstName: "Pat", lastName: "Lee", email: "pat@acme.test" },
      electronicSignaturesInfo: signed(daysAgo(days + 3)),
    },
    transporters: [
      { epaSiteId: "VAR000000003", name: "Second Haul", order: 2 },
      { epaSiteId: "VAR000000002", name: "Haul & Co", order: 1, contact: { email: "dispatch@haul.test" }, electronicSignaturesInfo: signed(daysAgo(days)) },
    ],
    designatedFacility: { epaSiteId: "OHD000000004", name: "East Facility", contact: { email: "ops@facility.test" } },
    wastes: [{ lineNumber: 1, dotInformation: { printedDotInformation: "UN1993, Waste flammable liquids" } }],
    ...partial,
  } as unknown as Manifest;
}

const TEST_MODE = { testMode: true, testAddress: "test@matt.test" };
const LIVE = { testMode: false, testAddress: null };

function fakes(options: { enabled?: boolean; settings?: typeof LIVE | typeof TEST_MODE; manifests?: Manifest[]; sendFails?: boolean } = {}) {
  const rows: (FollowupRecord & { id: string })[] = [];
  const mail: Parameters<JobDeps["send"]>[0][] = [];
  const reads: string[] = [];
  const stored = new Map<string, string>();
  const manifests = options.manifests ?? [manifest(35)];
  const deps: JobDeps = {
    autoEnabled: async () => options.enabled ?? true,
    settings: async () => options.settings ?? LIVE,
    candidates: async () =>
      manifests.map((m) => ({
        userId: "u1",
        epaMtn: m.manifestTrackingNumber,
        generatorSignedAt: getManifestSignDates(m).generatorSignedAt,
        firstTransporterSignedAt: getManifestSignDates(m).firstTransporterSignedAt,
        createdAt: daysAgo(80),
      })),
    owner: async () => ({
      email: "user@acme.test",
      read: async (mtn) => {
        reads.push(mtn);
        return manifests.find((m) => m.manifestTrackingNumber === mtn)!;
      },
    }),
    syncMirror: async () => {},
    isAuthFailure: (err) => err instanceof Error && err.message === "auth",
    pause: async () => {},
    getContactEmails: async () => stored,
    sentStages: async (_u, mtn, testMode) =>
      new Set(
        rows
          .filter((r) => r.epaMtn === mtn && ["sent", "sending"].includes(r.status) && (testMode || !r.testMode))
          .map((r) => r.stage)
      ),
    insert: async (r) => {
      const clash = r.trigger === "auto" && ["sending", "sent"].includes(r.status) &&
        rows.some((x) => x.trigger === "auto" && ["sending", "sent"].includes(x.status) && x.epaMtn === r.epaMtn && x.stage === r.stage && x.testMode === r.testMode);
      if (clash) return null;
      rows.push({ ...r, id: String(rows.length) });
      return String(rows.length - 1);
    },
    finish: async (id, status, providerId) => {
      Object.assign(rows[Number(id)], { status, providerId });
    },
    hasNoEmailRow: async (_u, mtn, stage) => rows.some((r) => r.epaMtn === mtn && r.stage === stage && r.status === "no_facility_email"),
    send: async (email) => {
      if (options.sendFails) throw new Error("resend down");
      mail.push(email);
      return "id-" + mail.length;
    },
  };
  return { deps, rows, mail, reads, stored };
}

const limits = { maxSends: 20, budgetMs: 25_000, now: () => NOW };
let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log("ok  -", name);
}

async function main() {
  await check("clock starts at the order-1 transporter signature, else the generator's", () => {
    const d = getManifestSignDates(manifest(35));
    assert.equal(d.firstTransporterSignedAt, daysAgo(35));
    assert.equal(d.transporterSignedAt, null, "second transporter has not signed");
    assert.equal(exceptionClockDays(d, "InTransit", NOW), 35);
    assert.equal(exceptionClockDays({ generatorSignedAt: daysAgo(50) }, "InTransit", NOW), 50);
    assert.equal(exceptionClockDays({ generatorSignedAt: daysAgo(50) }, "Scheduled", NOW), null, "never left the site");
    assert.equal(getExceptionReportAlert(d, "InTransit", NOW + 10 * 86_400_000)?.stage, "search");
    assert.equal(getExceptionReportAlert(d, "InTransit", NOW + 25 * 86_400_000)?.stage, "file");
  });

  await check("7-day window edges, and the manual button has none", () => {
    for (const [day, stage] of [[34, null], [35, "day35"], [41, "day35"], [42, null], [44, null], [45, "day45"], [51, "day45"], [52, null]] as const) {
      assert.equal(autoStageFor(day), stage, `day ${day}`);
    }
    assert.deepEqual([30, 31, 34, 35, 44, 45, 200].map(manualStageFor), [null, "day35", "day35", "day35", "day35", "day45", "day45"]);
  });

  await check("signed or closed manifests get nothing; automatic needs an on-the-road status", () => {
    const dates = { firstTransporterSignedAt: daysAgo(35) };
    for (const status of ["Signed", "Corrected", "Deleted"]) assert.equal(eligibility({ dates, status }, "manual", NOW).ok, false);
    assert.equal(eligibility({ dates: { ...dates, facilitySignedAt: daysAgo(1) }, status: "InTransit" }, "auto", NOW).ok, false);
    assert.equal(eligibility({ dates, status: "Scheduled" }, "auto", NOW).ok, false);
    assert.equal(eligibility({ dates, status: "ReadyForSignature" }, "auto", NOW).ok, true);
  });

  await check("both bodies, with sender, generator, ship date and the actual day count", () => {
    const data = extractLetterData(manifest(35), 35);
    const a = buildFacilityEmail({ data, stage: "day35", days: 35, shipDate: "2026-10-30T10:00:00Z", senderEmail: "u@a.test" });
    assert.ok(a.text.startsWith("We haven't received confirmation that manifest 100091912ELC arrived at your facility."));
    for (const needle of ["Acme Plating (EPA ID VAD000000001)", "Ship date: 2026-10-30", "Sender: Pat Lee, u@a.test"]) assert.ok(a.text.includes(needle), needle);
    const b = buildFacilityEmail({ data, stage: "day45", days: 70, shipDate: null, senderEmail: "u@a.test" });
    assert.ok(b.text.startsWith("It has been 70 days since manifest 100091912ELC was shipped"));
    assert.ok(b.text.includes("or we will need to file an exception report."));
  });

  await check("facility delivery: test mode never reaches a real address; live copies only transporters with an email", () => {
    const intended = { facility: "ops@facility.test", transporters: [{ name: "A", email: "a@haul.test" }, { name: "B", email: "" }, { name: "C", email: "junk" }] };
    const t = resolveFacilityDelivery(TEST_MODE, intended, "user@acme.test");
    assert.ok(t.ok);
    if (t.ok) {
      assert.deepEqual([...t.to, ...t.cc], ["test@matt.test", "user@acme.test"]);
      assert.equal(t.subjectPrefix, "[TEST] ");
      assert.ok(t.banner.includes("ops@facility.test") && t.banner.includes("a@haul.test"));
    }
    const l = resolveFacilityDelivery(LIVE, intended, "user@acme.test");
    assert.ok(l.ok && l.to.join() === "ops@facility.test" && l.cc.join() === "a@haul.test");
    assert.equal(resolveFacilityDelivery(LIVE, { ...intended, facility: "" }, "u@a.test").ok, false);
    assert.equal(resolveFacilityDelivery({ testMode: true, testAddress: null }, intended, "u@a.test").ok, false);
  });

  await check("job: switch off reads and sends nothing", async () => {
    const f = fakes({ enabled: false });
    const r = await runFollowupJob(f.deps, limits);
    assert.equal(r.enabled, false);
    assert.equal(f.reads.length + f.mail.length + f.rows.length, 0);
  });

  await check("job: one email per stage, however often it runs; reply-to, copy and attachment", async () => {
    const f = fakes();
    assert.equal((await runFollowupJob(f.deps, limits)).sent, 1);
    const again = await runFollowupJob(f.deps, limits);
    assert.equal(again.sent, 0);
    assert.equal(again.alreadySent, 1);
    assert.equal(f.mail.length, 1);
    assert.equal(f.reads.length, 1, "no EPA call once the stage is known to be sent");
    const m = f.mail[0];
    assert.deepEqual(m.to, ["ops@facility.test"]);
    assert.deepEqual(m.cc, ["dispatch@haul.test"]);
    assert.equal(m.replyTo, "user@acme.test");
    assert.equal(m.attachments[0].filename, "manifest-100091912ELC.pdf");
    assert.equal(f.rows[0].status, "sent");
  });

  await check("job: two runs at the same time send once", async () => {
    const f = fakes();
    f.deps.sentStages = async () => new Set(); // both runs miss the earlier check; the unique claim must stop the second
    await Promise.all([runFollowupJob(f.deps, limits), runFollowupJob(f.deps, limits)]);
    assert.equal(f.mail.length, 1);
  });

  await check("job: stored email wins; day-35 test send stops counting once test mode is off", async () => {
    const f = fakes({ settings: TEST_MODE });
    f.stored.set("OHD000000004", "stored@facility.test");
    await runFollowupJob(f.deps, limits);
    assert.deepEqual(f.mail[0].to, ["test@matt.test"]);
    assert.ok(f.mail[0].subject.startsWith("[TEST] "));
    assert.ok(f.mail[0].text.includes("stored@facility.test"));
    f.deps.settings = async () => LIVE;
    await runFollowupJob(f.deps, limits);
    assert.deepEqual(f.mail[1].to, ["stored@facility.test"]);
  });

  await check("job: a skipped day-35 still gets day-45; old manifests are left to the button", async () => {
    const f = fakes({ manifests: [manifest(45)] });
    await runFollowupJob(f.deps, limits);
    assert.equal(f.rows[0].stage, "day45");
    const old = fakes({ manifests: [manifest(43)] });
    assert.equal((await runFollowupJob(old.deps, limits)).sent, 0);
    assert.equal(old.reads.length, 0);
  });

  await check("job: live read wins (facility signed since the last sync; read failure; rejected sign-in)", async () => {
    const f = fakes();
    const stale = await f.deps.candidates();
    const nowSigned = manifest(35, { designatedFacility: { epaSiteId: "OHD000000004", name: "East", electronicSignaturesInfo: signed(daysAgo(1)) } });
    f.deps.candidates = async () => stale;
    f.deps.owner = async () => ({ email: "u@a.test", read: async () => nowSigned });
    assert.equal((await runFollowupJob(f.deps, limits)).sent, 0);

    let calls = 0;
    const two = fakes({ manifests: [manifest(35), manifest(36, { manifestTrackingNumber: "100091913ELC" })] });
    two.deps.owner = async () => ({ email: "u@a.test", read: async () => { calls++; throw new Error("auth"); } });
    const r = await runFollowupJob(two.deps, limits);
    assert.equal(calls, 1, "one rejected sign-in must not be retried for the next manifest");
    assert.equal(r.sent, 0);
    assert.equal(r.skipped, 2);
  });

  await check("job: no facility email is skipped and noted once; a failed send is retried next run", async () => {
    const f = fakes({ manifests: [manifest(35, { designatedFacility: { epaSiteId: "OHD000000004", name: "East" } })] });
    assert.equal((await runFollowupJob(f.deps, limits)).noFacilityEmail, 1);
    await runFollowupJob(f.deps, limits);
    assert.deepEqual(f.rows.map((r) => r.status), ["no_facility_email"]);
    assert.equal(f.mail.length, 0);

    const broken = fakes({ sendFails: true });
    assert.equal((await runFollowupJob(broken.deps, limits)).failed, 1);
    assert.equal(broken.rows[0].status, "failed");
    broken.deps.send = async () => "ok";
    assert.equal((await runFollowupJob(broken.deps, limits)).sent, 1);
  });

  await check("job: send limit defers the rest", async () => {
    const f = fakes({ manifests: [manifest(35), manifest(36, { manifestTrackingNumber: "100091913ELC" })] });
    const r = await runFollowupJob(f.deps, { ...limits, maxSends: 1 });
    assert.equal(r.sent, 1);
    assert.equal(r.deferred, 1);
  });

  await check("manual send records a row and may repeat, outside the window too", async () => {
    const f = fakes();
    const input = { userId: "u1", userEmail: "user@acme.test", manifest: manifest(80), trigger: "manual" as const, settings: LIVE, now: NOW };
    assert.equal((await sendFacilityFollowup(f.deps, input)).kind, "sent");
    assert.equal((await sendFacilityFollowup(f.deps, input)).kind, "sent");
    assert.deepEqual(f.rows.map((r) => [r.trigger, r.stage, r.status]), [["manual", "day45", "sent"], ["manual", "day45", "sent"]]);
  });

  await check("candidate pre-filter: unknown transporter date is read for a limited time", () => {
    const row = (age: number) => ({ userId: "u", epaMtn: String(age), generatorSignedAt: daysAgo(age), firstTransporterSignedAt: null, createdAt: daysAgo(age) });
    assert.deepEqual(pickCandidates([row(20), row(35), row(81), row(82)], NOW).map((c) => c.epaMtn), ["81", "35"]);
  });

  await check("state letter access", () => {
    assert.equal(letterAccess(true, false, false), "on");
    assert.equal(letterAccess(false, false, true), "off");
    assert.equal(letterAccess(false, true, true), "admin-test");
    assert.equal(letterAccess(false, true, false), "off");
  });

  await check("job secret and e-Manifest link", () => {
    const secret = "x".repeat(32);
    assert.equal(checkJobSecret(secret, secret), "ok");
    assert.equal(checkJobSecret("nope", secret), "wrong");
    assert.equal(checkJobSecret(null, secret), "wrong");
    assert.equal(checkJobSecret("", undefined), "unconfigured");
    assert.equal(checkJobSecret("short", "short"), "unconfigured");
    const url = "https://rcrainfopreprod.epa.gov/rcrainfo/action/industry/secured/e-manifest/links/VATESTGEN001/sign/100032437ELC";
    assert.equal(epaLinkFrom(url), url);
    assert.equal(epaLinkFrom({ url }), url);
    for (const bad of ["http://rcrainfo.epa.gov/x", "https://epa.gov.evil.test/x", "javascript:alert(1)", null, {}]) assert.equal(epaLinkFrom(bad), null);
  });

  await check("memo: timeline, test sends labelled, filing steps, manifest copy appended, no 'undefined'", () => {
    const memo: MemoInput = {
      data: extractLetterData(manifest(61), 61),
      firstTransporterSignedAt: daysAgo(61),
      emails: [
        { stage: "day45", sentAt: daysAgo(16), testMode: false, facility: "ops@facility.test", transporters: ["a@haul.test"], deliveredTo: ["ops@facility.test"] },
        { stage: "day35", sentAt: daysAgo(26), testMode: true, facility: "ops@facility.test", transporters: [], deliveredTo: ["test@matt.test"] },
      ],
      letters: [],
      stepsTaken: "Called the facility twice.",
      note: "Dock log requested.",
      generatedAt: new Date(NOW),
    };
    const text = buildMemoSections(memo).flatMap((s) => [s.title, ...s.lines]).join("\n");
    assert.ok(text.indexOf("Day-35 email sent in TEST MODE") < text.indexOf("Day-45 email to the designated facility (ops@facility.test)"));
    assert.ok(text.includes("The facility did not receive it."));
    for (const needle of ["Called the facility twice.", "Dock log requested.", "262.42(d)", "only through e-Manifest", '"Create / Manage Reports"', '"Sign & Submit"']) {
      assert.ok(text.includes(needle), needle);
    }
    assert.ok(!text.includes("undefined"));
    assert.equal(filingSteps("100091912ELC", "VAD000000001").length, 9);
    const file = join(mkdtempSync(join(tmpdir(), "memo-")), "memo.pdf");
    writeFileSync(file, buildMemoPdf(memo));
    const out = spawnSync("pdftotext", [file, "-"], { encoding: "utf8" });
    if (out.status === 0) {
      assert.ok(out.stdout.includes("Exception Report memo: manifest 100091912ELC"));
      assert.ok(out.stdout.indexOf("Manifest copy: 100091912ELC") > out.stdout.indexOf("How to file the Exception Report"));
      assert.ok(!out.stdout.includes("undefined"));
    } else console.log("    (pdftotext not available)");
  });

  console.log(`\nAll ${passed} follow-up checks passed.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
