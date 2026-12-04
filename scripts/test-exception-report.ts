/**
 * Offline checks for the exception report letter and PDF (no network, no email, no RCRAInfo).
 * Run: npx tsx scripts/test-exception-report.ts
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExceptionLetter, copyList, extractLetterData, getManifestSignDates, isValidEmail } from "../src/lib/exceptionReport/letter";
import { resolveDelivery, countsAsSent, FAIL_CLOSED_SETTINGS } from "../src/lib/exceptionReport/recipients";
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
        // no wasteDescription: RCRAInfo omits it from hazardous lines on read-back
        quantity: { quantity: 55, unitOfMeasurement: { code: "G", description: "Gallons" } },
        dotInformation: { printedDotInformation: "UN1993, Waste flammable liquids, n.o.s., 3, PG II", idNumber: { code: "UN1993" } },
        hazardousWaste: { federalWasteCodes: [{ code: "D001" }, { code: "F003" }] },
      },
      {
        lineNumber: 2,
        dotHazardous: false,
        wasteDescription: "Non-hazardous oily water",
        quantity: { quantity: 200, unitOfMeasurement: { code: "P", description: "Pounds" } },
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
    "Line 1: UN1993, Waste flammable liquids",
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

/** Text of a PDF via pdftotext, or the raw bytes when poppler is not installed. */
function pdfText(pdf: Buffer): string {
  const file = join(mkdtempSync(join(tmpdir(), "exc-pdf-")), "m.pdf");
  writeFileSync(file, pdf);
  const out = spawnSync("pdftotext", [file, "-"], { encoding: "utf8" });
  return out.status === 0 ? out.stdout : pdf.toString("latin1");
}

check("waste names: no 'undefined'; DOT description once on a hazardous line, wasteDescription on a non-hazardous one", () => {
  const data = extractLetterData(manifest(), 70);
  const { text } = buildExceptionLetter({ data, stepsTaken: "Called them.", agencyName: null, senderEmail: "me@acme.test" });
  const dot = "UN1993, Waste flammable liquids, n.o.s., 3, PG II";
  for (const [where, out] of [["letter", text], ["PDF", pdfText(buildManifestCopyPdf(data))]] as const) {
    assert.ok(!out.includes("undefined"), `${where} contains "undefined"`);
    assert.equal(out.split(dot).length - 1, 1, `${where}: DOT description should appear exactly once`);
    assert.ok(out.includes(`Line 1: ${dot}`), `${where}: line 1 should be named by its DOT description`);
    assert.ok(out.includes("Line 2: Non-hazardous oily water"), `${where}: line 2 should show its wasteDescription`);
  }
  // blank values fall through to the next choice; a DOT line is kept only when it differs
  const blank = extractLetterData(
    manifest({ wastes: [{ lineNumber: 3, wasteDescription: "  ", dotInformation: { printedDotInformation: " " } }] }),
    70
  );
  assert.equal(blank.wasteLines[0].description, "Waste line 3");
  assert.equal(blank.wasteLines[0].dot, null);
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
  copyFacility: false,
  facility: "ops@facility.test",
  copyTransporter: false,
  transporters: [{ name: "Haul & Co", email: "dispatch@haul.test" }, { name: "Other Hauler", email: "" }],
};
const TEST = { testMode: true, testAddress: "matt.gemmell@outlook.com" };
const LIVE = { testMode: false, testAddress: null };
const REAL = ["deq@state.test", "ops@facility.test", "dispatch@haul.test"];

check("test mode: only the test address in To, user CC'd, nobody real gets mail (even with both copies ticked)", () => {
  for (const ticks of [{}, { copyFacility: true, copyTransporter: true }]) {
    const r = resolveDelivery(TEST, { ...intended, ...ticks }, "user@client.test");
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.deepEqual(r.to, ["matt.gemmell@outlook.com"]);
    assert.deepEqual(r.cc, ["user@client.test"]);
    assert.equal(r.subjectPrefix, "[TEST] ");
    const everyone = [...r.to, ...r.cc].join(" ");
    for (const real of REAL) assert.ok(!everyone.includes(real));
    assert.ok(r.banner.includes("deq@state.test"));
  }
  const both = resolveDelivery(TEST, { ...intended, copyFacility: true, copyTransporter: true }, "u@c.test");
  assert.ok(both.ok && both.banner.includes("ops@facility.test") && both.banner.includes("dispatch@haul.test"));
  const none = resolveDelivery(TEST, intended, "u@c.test");
  assert.ok(none.ok && none.banner.includes("not ticked") && !none.banner.includes("ops@facility.test"));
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

check("test mode does not need an agency address; a bad typed address is still rejected", () => {
  const blank = { ...intended, agency: "", facility: "", transporters: [] };
  assert.ok(resolveDelivery(TEST, blank, "u@c.test").ok);
  assert.equal(resolveDelivery(TEST, { ...blank, agency: "bad" }, "u@c.test").ok, false);
  assert.equal(resolveDelivery(TEST, { ...blank, copyFacility: true, facility: "bad" }, "u@c.test").ok, false);
});

check("live mode default: the agency alone is To, only the user is CC'd; unticked copies are never mailed", () => {
  const r = resolveDelivery(LIVE, intended, "user@client.test");
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.to, ["deq@state.test"]);
  assert.deepEqual(r.cc, ["user@client.test"]);
  assert.equal(r.banner, "");
  // an invalid address in an UNTICKED box is ignored, not an error
  assert.ok(resolveDelivery(LIVE, { ...intended, facility: "garbage" }, "u@c.test").ok);
});

check("live mode: ticked copies are CC'd; ticked with no address is refused; agency required", () => {
  const f = resolveDelivery(LIVE, { ...intended, copyFacility: true }, "user@client.test");
  assert.ok(f.ok && f.to.length === 1 && f.cc.join() === "user@client.test,ops@facility.test");
  const t = resolveDelivery(LIVE, { ...intended, copyTransporter: true }, "user@client.test");
  assert.ok(t.ok && t.cc.join() === "user@client.test,dispatch@haul.test");
  const both = resolveDelivery(LIVE, { ...intended, copyFacility: true, copyTransporter: true }, "user@client.test");
  assert.ok(both.ok && both.cc.length === 3 && both.to.join() === "deq@state.test");
  assert.equal(resolveDelivery(LIVE, { ...intended, copyFacility: true, facility: "" }, "u@c.test").ok, false);
  assert.equal(resolveDelivery(LIVE, { ...intended, copyTransporter: true, transporters: [{ name: "X", email: "" }] }, "u@c.test").ok, false);
  assert.equal(resolveDelivery(LIVE, { ...intended, copyTransporter: true, transporters: [{ name: "X", email: "nope" }] }, "u@c.test").ok, false);
  assert.equal(resolveDelivery(LIVE, { ...intended, agency: "" }, "u@c.test").ok, false);
});

check("live mode de-duplicates recipients", () => {
  const r = resolveDelivery(LIVE, { ...intended, agency: "a@x.test", copyFacility: true, facility: "A@x.test" }, "a@x.test");
  assert.ok(r.ok);
  if (r.ok) {
    assert.deepEqual(r.to, ["a@x.test"]);
    assert.deepEqual(r.cc, []);
  }
});

check("letter: copy line and the sender's note appear only when given", () => {
  const data = extractLetterData(manifest(), 70);
  const plain = buildExceptionLetter({ data, stepsTaken: "Called them.", agencyName: "Virginia DEQ", senderEmail: "me@acme.test" });
  assert.ok(!plain.text.includes("Copy:") && !plain.text.includes("NOTE FROM THE SENDER"));
  assert.match(plain.text, /^To: Virginia DEQ\n/);
  const full = buildExceptionLetter({
    data,
    stepsTaken: "Called them.",
    agencyName: "Virginia DEQ",
    senderEmail: "me@acme.test",
    copies: copyList(data, true, true),
    note: "  Please call me at 804-555-0100.  ",
  });
  assert.match(full.text, /Copy: Designated facility: Facility \(East\); Transporter: Haul & Co/);
  assert.match(full.text, /NOTE FROM THE SENDER\nPlease call me at 804-555-0100\.\n/);
  assert.ok(full.text.indexOf("Called them.") < full.text.indexOf("NOTE FROM THE SENDER"));
  assert.deepEqual(copyList(data, false, false), []);
});

check("test sends count as sent while test mode is on, and stop counting once it is off", () => {
  const rows = [{ id: 1, test_mode: true }, { id: 2, test_mode: false }];
  assert.equal(countsAsSent(rows, true).length, 2);
  assert.deepEqual(countsAsSent(rows, false).map((r) => r.id), [2]);
  assert.equal(countsAsSent([{ id: 3, test_mode: true }], false).length, 0);
});

check("parties carry the RCRAInfo contact email for prefill", () => {
  const m = manifest({ transporters: [{ epaSiteId: "VAR000000002", name: "Haul & Co", order: 1, contact: { email: " d@haul.test " }, electronicSignaturesInfo: signed(daysAgo(69)) }] });
  assert.equal(extractLetterData(m, 70).transporters[0].email, "d@haul.test");
});
