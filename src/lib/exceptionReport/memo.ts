/**
 * Day-60 Exception Report memo for the generator's own files: pure content shared by the printable page
 * and the PDF.
 */
import type { ExceptionLetterData } from "./letter";
import { manifestCopyRows, renderRows, type Row } from "./pdf";
import type { FollowupStage } from "./followup";

/**
 * EPA's own steps and button names, from the RCRAInfo Industry help topic "Exception Report"
 * (read 2026-12-04, file dated 2026-06-26):
 * https://rcrainfo.epa.gov/rcrainfo-help/application/industryHelp/SiteDashboard/EManifest/UG-eManifestExceptionReport.htm
 * Re-check that page before changing any quoted screen name.
 */
export function filingSteps(mtn: string, generatorEpaId: string): string[] {
  return [
    `Use an RCRAInfo account that has e-Manifest Certifier or Site Manager permission for site ${generatorEpaId}. Only those two permissions can create the report.`,
    `Sign in to RCRAInfo. On the "My Sites" tab, select site ${generatorEpaId}.`,
    `Click the "e-Manifest" tab.`,
    `From the "Other Actions" drop-down list, select "Create / Manage Reports".`,
    `From the "View" drop-down list in the upper right-hand corner, click "Exception Reports". Reports already filed for the site are listed here; check that this manifest isn't one of them.`,
    `Click the "Create Exception Report" button.`,
    `When prompted for the Manifest Tracking Number, enter ${mtn}. RCRAInfo shows whether the manifest is "Found", "Not Found" or "Awaiting Processing".`,
    `Complete every field marked with a red asterisk, including the explanation of the efforts taken to locate the hazardous waste and the results of those efforts (use the text in this memo). For a paper manifest, upload a legible copy.`,
    `Click the "Sign & Submit" button. A report cannot be revised or deleted once it is signed and submitted.`,
  ];
}

export const FILING_NOTES = [
  "Since December 1, 2025 EPA accepts Exception Reports only through e-Manifest (40 CFR 262.42(a)(3) and (b)(2)). Mailing or emailing this memo does not file the report.",
  "A signed electronic Exception Report kept in your e-Manifest account meets the record-keeping requirement (40 CFR 262.42(d)).",
  "RCRAInfo will not accept an Exception Report until 60 days have passed since the waste was shipped.",
];

export interface MemoEmail {
  stage: FollowupStage;
  sentAt: string;
  testMode: boolean;
  facility: string | null;
  transporters: string[];
  deliveredTo: string[];
}

export interface MemoLetter {
  sentAt: string;
  testMode: boolean;
  agency: string | null;
  deliveredTo: string[];
}

export interface MemoInput {
  data: ExceptionLetterData;
  firstTransporterSignedAt: string | null;
  emails: MemoEmail[];
  letters: MemoLetter[];
  stepsTaken: string;
  note: string;
  generatedAt: Date;
}

export interface MemoSection {
  title: string;
  lines: string[];
  numbered?: boolean;
}

const day = (iso: string | null) => (iso ? new Date(iso).toISOString().slice(0, 10) : "not recorded");
const party = (p: ExceptionLetterData["generator"]) =>
  [`${p.name} (EPA ID ${p.epaSiteId})`, p.address, p.contact].filter(Boolean).join(". ");

export function memoTitle(mtn: string): string {
  return `Exception Report memo: manifest ${mtn}`;
}

export function buildMemoSections(m: MemoInput): MemoSection[] {
  const d = m.data;
  const to = (list: (string | null)[]) => list.filter(Boolean).join(", ") || "no address recorded";
  const emails = [...m.emails]
    .sort((a, b) => a.sentAt.localeCompare(b.sentAt))
    .map((e) => {
      const label = `${day(e.sentAt)}: ${e.stage === "day35" ? "Day-35" : "Day-45"} email`;
      return e.testMode
        ? `${label} sent in TEST MODE, delivered only to ${to(e.deliveredTo)}. The facility did not receive it.`
        : `${label} to the designated facility (${to([e.facility])})${e.transporters.length ? `, copy to transporter(s) ${to(e.transporters)}` : ""}.`;
    });
  const letters = [...m.letters]
    .sort((a, b) => a.sentAt.localeCompare(b.sentAt))
    .map((l) =>
      l.testMode
        ? `${day(l.sentAt)}: State agency letter sent in TEST MODE, delivered only to ${to(l.deliveredTo)}. The agency did not receive it.`
        : `${day(l.sentAt)}: Letter emailed to the state agency (${to([l.agency])}).`
    );

  return [
    {
      title: "Manifest",
      lines: [
        `Manifest tracking number: ${d.mtn}`,
        `Status in e-Manifest: ${d.status}`,
        `Prepared ${day(m.generatedAt.toISOString())}, ${d.daysElapsed} days after the shipment was signed. No signature from the designated facility is on record.`,
      ],
    },
    { title: "Generator", lines: [party(d.generator)] },
    {
      title: "Transporters",
      lines: d.transporters.length ? d.transporters.map((t, i) => `Transporter ${i + 1}: ${party(t)}`) : ["None listed."],
    },
    { title: "Designated facility", lines: [party(d.facility)] },
    {
      title: "Waste lines",
      lines: d.wasteLines.length
        ? d.wasteLines.map((w) =>
            [`Line ${w.lineNumber}: ${w.description}`, w.quantity, w.wasteCodes ? `Waste codes ${w.wasteCodes}` : null].filter(Boolean).join(". ")
          )
        : ["None listed."],
    },
    {
      title: "Timeline",
      lines: [
        `${day(d.shippedDate)}: Shipped`,
        `${day(m.firstTransporterSignedAt)}: Initial transporter signed`,
        ...(emails.length ? emails : ["No day-35 or day-45 email was sent from ManifestMate."]),
        ...(letters.length ? letters : ["No letter was sent from ManifestMate."]),
      ],
    },
    { title: "Steps taken to locate the waste, and results", lines: [m.stepsTaken.trim() || "[Not written yet.]"] },
    ...(m.note.trim() ? [{ title: "Note", lines: [m.note.trim()] }] : []),
    { title: "How to file the Exception Report in e-Manifest", lines: filingSteps(d.mtn, d.generator.epaSiteId), numbered: true },
    { title: "Filing and record keeping", lines: FILING_NOTES },
  ];
}

export function buildMemoPdf(m: MemoInput): Buffer {
  const rows: Row[] = [{ text: memoTitle(m.data.mtn), bold: true, size: 16 }];
  for (const s of buildMemoSections(m)) {
    rows.push({ text: s.title, bold: true, size: 12, gap: 12 });
    s.lines.forEach((line, i) => rows.push({ text: s.numbered ? `${i + 1}. ${line}` : line, gap: 2 }));
  }
  const [first, ...rest] = manifestCopyRows(m.data, m.generatedAt);
  rows.push({ ...first, pageBreak: true }, ...rest);
  return renderRows(rows);
}
