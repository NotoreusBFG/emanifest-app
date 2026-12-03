/**
 * Offline checks for the exception report letter and PDF (no network, no email, no RCRAInfo).
 * Run: npx tsx scripts/test-exception-report.ts
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExceptionLetter, extractLetterData, getManifestSignDates, isValidEmail } from "../src/lib/exceptionReport/letter";
import { resolveDelivery, FAIL_CLOSED_SETTINGS } from "../src/lib/exceptionReport/recipients";
import { buildManifestCopyPdf } from "../src/lib/exceptionReport/pdf";
import { getExceptionReportAlert } from "../src/lib/exceptionReportTiming";
import type { Manifest } from "../src/lib/rcrainfo/types";

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const signed = (when: string) => [{ signer: { firstName: "A", lastName: "B" }, signatureDate: when }];

function manifest(partial: Record<string, unknown> = {}): Manifest {
  return {
    manifestTrackingNumber: "100091912ELC",
    status: "InTransit",
    shippedDate: daysAgo(70),
    submissionType: "FullElectronic",
    import: false,
    export: false,
    generator: {
      epaSiteId: "VAD000000001",
      name: "Acme (Plating) Co.",
      siteAddress: { address1: "1 Main St", city: "Richmond", state: { code: "VA" }, zip: "23219" },
      contact: { firstName: "Pat", lastName: "Lee", email: "pat@acme.test", phone: { number: "804-555-0100" } },
      electronicSignaturesInfo: signed(daysAgo(70)),
    },
    transporters: [{ epaSiteId: "VAR000000002", name: "Haul & Co", order: 1, electronicSignaturesInfo: signed(daysAgo(69)) }],
    designatedFacility: { epaSiteId: "OHD000000003", name: "Facility (East)", contact: { email: " ops@facility.test " } },
    wastes: [
      {
        lineNumber: 1,
        dotHazardous: true,
        wasteDescription: "Spent solvent – “xylene” (50% ) \\ test",
        quantity: { quantity: 55, unitOfMeasurement: { code: "G", description: "Gallons" } },
        dotInformation: { printedDotInformation: "UN1993, Waste flammable liquids, n.o.s., 3, PG II", idNumber: { code: "UN1993" } },
        hazardousWaste: { federalWasteCodes: [{ code: "D001" }, { code: "F003" }] },
      },
    ],
    ...partial,
  } as unknown as Manifest;
}

function check(name: string, fn: () => void) {
  fn();
  console.log("ok  -", name);
}

check("due stage detected from a live manifest; not due when facility signed", () => {
  const m = manifest();
  const d = getManifestSignDates(m);
  const alert = getExceptionReportAlert(d.generatorSignedAt, d.transporterSignedAt, d.facilitySignedAt, m.status);
  assert.equal(alert?.stage, "file");
  const recent = manifest({
    generator: { ...m.generator, electronicSignaturesInfo: signed(daysAgo(10)) },
    transporters: [{ ...m.transporters[0], electronicSignaturesInfo: signed(daysAgo(9)) }],
  });
  const r = getManifestSignDates(recent);
  assert.equal(getExceptionReportAlert(r.generatorSignedAt, r.transporterSignedAt, r.facilitySignedAt, recent.status), null);
  const received = manifest({ designatedFacility: { ...m.designatedFacility, electronicSignaturesInfo: signed(daysAgo(5)) } });
  const rd = getManifestSignDates(received);
  assert.equal(getExceptionReportAlert(rd.generatorSignedAt, rd.transporterSignedAt, rd.facilitySignedAt, received.status), null);
});

check("letter has the required content and uses the facility email on file (trimmed)", () => {
  const data = extractLetterData(manifest(), 70);
  assert.equal(data.facilityEmailOnFile, "ops@facility.test");
  assert.equal(data.generatorState, "VA");
  const { subject, text } = buildExceptionLetter({
    data,
    stepsTaken: "Called Haul & Co on 12/1; they confirmed delivery on 11/20.",
    agencyName: "Virginia Department of Environmental Quality",
    senderEmail: "me@acme.test",
  });
  assert.match(subject, /100091912ELC/);
  for (const needle of [
    "signed copy of the manifest has not come back",
    "100091912ELC",
    "Acme (Plating) Co.",
    "Haul & Co",
    "Facility (East)",
    "Line 1: Spent solvent",
    "UN1993",
    "D001, F003",
    "Called Haul & Co on 12/1",
    "send us the signed copy of this manifest, or to tell us its status",
    "me@acme.test",
    "Virginia Department of Environmental Quality",
  ]) {
    assert.ok(text.includes(needle), `letter is missing: ${needle}`);
  }
  assert.ok(!/@gov|\.gov/.test(text), "no agency address may be hard-coded in the letter");
  const empty = buildExceptionLetter({ data, stepsTaken: "  ", agencyName: null, senderEmail: "me@acme.test" });
  assert.match(empty.text, /\[Describe what you have done/);
});

check("email validation", () => {
  for (const ok of ["a@b.co", "first.last+tag@sub.example.org"]) assert.ok(isValidEmail(ok), ok);
  for (const bad of ["", "a@b", "a b@c.com", "a@b.com, c@d.com", "<a@b.com>", "a@b.com;x"]) assert.ok(!isValidEmail(bad), bad);
});

check("PDF is well-formed, with special characters and a long waste list over several pages", () => {
  const many = Array.from({ length: 60 }, (_, i) => ({
    lineNumber: i + 1,
    dotHazardous: false,
    wasteDescription: `Line ${i + 1} (parens) \\ backslash – dash “quotes” ${"long text ".repeat(12)}`,
    quantity: { quantity: i + 1, unitOfMeasurement: { code: "P" } },
  }));
  const data = extractLetterData(manifest({ wastes: many }), 70);
  const pdf = buildManifestCopyPdf(data, new Date("2026-12-02T12:00:00Z"));
  assert.equal(pdf.subarray(0, 8).toString(), "%PDF-1.4");
  assert.match(pdf.subarray(-6).toString(), /%%EOF/);
  const dir = mkdtempSync(join(tmpdir(), "exc-pdf-"));
  const file = join(dir, "m.pdf");
  writeFileSync(file, pdf);
  const info = spawnSync("pdfinfo", [file], { encoding: "utf8" });
  if (info.status === 0) {
    assert.match(info.stdout, /Pages:\s+([2-9]|\d\d)/, "expected several pages");
    const txt = spawnSync("pdftotext", [file, "-"], { encoding: "utf8" }).stdout;
    assert.match(txt, /100091912ELC/);
    assert.match(txt, /Acme \(Plating\) Co\./);
    assert.match(txt, /Line 60/);
    assert.match(txt, /not EPA's printed manifest form/);
  } else {
    console.log("    (pdfinfo not available; structural checks only)");
  }
});

console.log("\nAll exception report checks passed.");

const intended = {
  agency: "deq@state.test",
  facility: "ops@facility.test",
  transporters: [{ name: "Haul & Co", email: "dispatch@haul.test" }, { name: "Other Hauler", email: "" }],
};

check("test mode: only the test address in To, user CC'd, nobody real gets mail", () => {
  const r = resolveDelivery({ testMode: true, testAddress: "matt.gemmell@outlook.com" }, intended, "user@client.test");
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.to, ["matt.gemmell@outlook.com"]);
  assert.deepEqual(r.cc, ["user@client.test"]);
  assert.equal(r.testMode, true);
  assert.equal(r.subjectPrefix, "[TEST] ");
  const everyone = [...r.to, ...r.cc].join(" ");
  for (const real of ["deq@state.test", "ops@facility.test", "dispatch@haul.test"]) assert.ok(!everyone.includes(real));
  // the banner names who it would have gone to
  for (const real of ["deq@state.test", "ops@facility.test", "dispatch@haul.test"]) assert.ok(r.banner.includes(real));
});

check("test mode: the user is not CC'd twice when they are the test address", () => {
  const r = resolveDelivery({ testMode: true, testAddress: "Matt@X.test" }, intended, "matt@x.test");
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.cc, []);
});

check("test mode fails closed: missing row, blank or invalid address refuse to send", () => {
  assert.equal(resolveDelivery(FAIL_CLOSED_SETTINGS, intended, "u@c.test").ok, false);
  assert.equal(resolveDelivery({ testMode: true, testAddress: "" }, intended, "u@c.test").ok, false);
  assert.equal(resolveDelivery({ testMode: true, testAddress: "not-an-email" }, intended, "u@c.test").ok, false);
});

check("test mode does not require agency or facility addresses; bad typed addresses still rejected", () => {
  const blank = { agency: "", facility: "", transporters: [] };
  assert.ok(resolveDelivery({ testMode: true, testAddress: "t@x.test" }, blank, "u@c.test").ok);
  assert.equal(resolveDelivery({ testMode: true, testAddress: "t@x.test" }, { ...blank, agency: "bad" }, "u@c.test").ok, false);
});

check("live mode: agency, facility and transporters get it; blank agency/facility refused; transporters optional", () => {
  const r = resolveDelivery({ testMode: false, testAddress: "t@x.test" }, intended, "user@client.test");
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.to, ["deq@state.test", "ops@facility.test", "dispatch@haul.test"]);
  assert.deepEqual(r.cc, ["user@client.test"]);
  assert.equal(r.banner, "");
  assert.equal(r.subjectPrefix, "");
  assert.equal(resolveDelivery({ testMode: false, testAddress: null }, { ...intended, agency: "" }, "u@c.test").ok, false);
  assert.equal(resolveDelivery({ testMode: false, testAddress: null }, { ...intended, facility: "" }, "u@c.test").ok, false);
  assert.ok(resolveDelivery({ testMode: false, testAddress: null }, { ...intended, transporters: [] }, "u@c.test").ok);
  assert.equal(resolveDelivery({ testMode: false, testAddress: null }, { ...intended, transporters: [{ name: "X", email: "nope" }] }, "u@c.test").ok, false);
});

check("live mode de-duplicates recipients", () => {
  const r = resolveDelivery({ testMode: false, testAddress: null }, { agency: "a@x.test", facility: "A@x.test", transporters: [] }, "a@x.test");
  assert.ok(r.ok);
  if (r.ok) {
    assert.deepEqual(r.to, ["a@x.test"]);
    assert.deepEqual(r.cc, []);
  }
});

check("parties carry the RCRAInfo contact email for prefill", () => {
  const m = manifest({ transporters: [{ epaSiteId: "VAR000000002", name: "Haul & Co", order: 1, contact: { email: " d@haul.test " }, electronicSignaturesInfo: signed(daysAgo(69)) }] });
  assert.equal(extractLetterData(m, 70).transporters[0].email, "d@haul.test");
});
