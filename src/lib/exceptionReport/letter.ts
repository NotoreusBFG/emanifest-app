import { getHandlerSignatureStatus, type Address, type Handler, type Manifest } from "@/lib/rcrainfo/types";

/**
 * Pure helpers (no server-only imports) shared by the review screen's live
 * preview, the send action and the PDF copy, so what the user reviews is
 * built by the same code that is sent.
 */

export interface LetterParty {
  name: string;
  epaSiteId: string;
  address: string;
  contact: string | null;
  /** Contact email on file in RCRAInfo, if any (prefill only). */
  email: string | null;
  signedAt: string | null;
}

export interface LetterWasteLine {
  lineNumber: number;
  description: string;
  quantity: string;
  dot: string | null;
  wasteCodes: string | null;
}

/** Everything about the manifest the letter and PDF need. Plain JSON so it can cross to the client. */
export interface ExceptionLetterData {
  mtn: string;
  status: string;
  shippedDate: string | null;
  daysElapsed: number;
  generator: LetterParty;
  transporters: LetterParty[];
  facility: LetterParty;
  wasteLines: LetterWasteLine[];
  /** Two-letter state of the generator's site; picks the state agency. */
  generatorState: string | null;
  /** Email on file for the designated facility, if RCRAInfo has one. */
  facilityEmailOnFile: string | null;
}

export function formatAddress(a: Address | undefined): string {
  if (!a) return "";
  const street = [a.streetNumber, a.address1].filter(Boolean).join(" ");
  const cityLine = [a.city, a.state?.code ?? a.foreignState?.code].filter(Boolean).join(", ");
  return [street, a.address2, [cityLine, a.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
}

function contactLine(h: Handler): string | null {
  const c = h.contact;
  if (!c) return null;
  const name = [c.firstName, c.lastName].filter(Boolean).join(" ");
  const parts = [name, c.phone?.number, c.email].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

function toParty(h: Handler): LetterParty {
  return {
    name: h.name,
    epaSiteId: h.epaSiteId,
    address: formatAddress(h.siteAddress ?? h.mailingAddress),
    contact: contactLine(h),
    email: h.contact?.email?.trim() || null,
    signedAt: getHandlerSignatureStatus(h).signatureDate ?? null,
  };
}

/** When the initial transporter (order 1, else the lowest order listed) signed; null if it hasn't. */
export function firstTransporterSignedAt(transporters: Handler[] | undefined): string | null {
  const first = [...(transporters ?? [])].sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity))[0];
  if (!first) return null;
  const status = getHandlerSignatureStatus(first);
  return status.signed ? status.signatureDate ?? null : null;
}

/** Signature timestamps in the shape the exception-report timing rule expects. Transporter = latest, only once ALL have signed. */
export function getManifestSignDates(manifest: Pick<Manifest, "generator" | "transporters" | "designatedFacility">) {
  const gen = getHandlerSignatureStatus(manifest.generator);
  const fac = getHandlerSignatureStatus(manifest.designatedFacility);
  const transporters = manifest.transporters ?? [];
  const statuses = transporters.map(getHandlerSignatureStatus);
  let transporterSignedAt: string | null = null;
  if (statuses.length > 0 && statuses.every((s) => s.signed)) {
    transporterSignedAt = statuses.reduce<string | null>(
      (latest, s) => (s.signatureDate && (!latest || s.signatureDate > latest) ? s.signatureDate : latest),
      null
    );
  }
  return {
    generatorSignedAt: gen.signed ? gen.signatureDate ?? null : null,
    firstTransporterSignedAt: firstTransporterSignedAt(transporters),
    transporterSignedAt,
    facilitySignedAt: fac.signed ? fac.signatureDate ?? null : null,
  };
}

export function extractLetterData(manifest: Manifest, daysElapsed: number): ExceptionLetterData {
  const wasteLines: LetterWasteLine[] = (manifest.wastes ?? []).map((w) => {
    const codes = [...(w.hazardousWaste?.federalWasteCodes ?? []), ...(w.hazardousWaste?.generatorWasteCodes ?? [])]
      .map((c) => c.code)
      .filter(Boolean);
    const unit = w.quantity?.unitOfMeasurement;
    // RCRAInfo drops wasteDescription from hazardous lines on read-back (see
    // MANIFEST_SCHEMA.md), so the printed DOT description comes first.
    const dot = w.dotInformation?.printedDotInformation?.trim() || null;
    return {
      lineNumber: w.lineNumber,
      description: dot || w.wasteDescription?.trim() || `Waste line ${w.lineNumber}`,
      quantity: w.quantity ? `${w.quantity.quantity} ${unit?.description ?? unit?.code ?? ""}`.trim() : "",
      dot,
      wasteCodes: codes.length ? codes.join(", ") : null,
    };
  });
  const email = manifest.designatedFacility.contact?.email?.trim();
  return {
    mtn: manifest.manifestTrackingNumber,
    status: manifest.status,
    shippedDate: manifest.shippedDate ?? null,
    daysElapsed,
    generator: toParty(manifest.generator),
    transporters: (manifest.transporters ?? []).map(toParty),
    facility: toParty(manifest.designatedFacility),
    wasteLines,
    generatorState: manifest.generator.siteAddress?.state?.code?.toUpperCase() ?? null,
    facilityEmailOnFile: email ? email : null,
  };
}

const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;
export function isValidEmail(value: string): boolean {
  return value.length <= 254 && EMAIL_RE.test(value);
}

/** The "Copy:" line of the letter, shared by the review screen's preview and the send action. */
export function copyList(data: ExceptionLetterData, copyFacility: boolean, copyTransporter: boolean): string[] {
  return [
    ...(copyFacility ? [`Designated facility: ${data.facility.name}`] : []),
    ...(copyTransporter ? data.transporters.map((t) => `Transporter: ${t.name}`) : []),
  ];
}

export interface BuildLetterInput {
  data: ExceptionLetterData;
  stepsTaken: string;
  agencyName: string | null;
  senderEmail: string;
  /** Who is copied, e.g. "Designated facility: ACME TSDF". Empty when only the agency receives it. */
  copies?: string[];
  /** The sender's own free-text note, added to the letter as written. */
  note?: string;
}

export function buildExceptionLetter({ data, stepsTaken, agencyName, senderEmail, copies = [], note = "" }: BuildLetterInput): {
  subject: string;
  text: string;
} {
  const d = data;
  const steps = stepsTaken.trim() || "[Describe what you have done to track the shipment.]";
  const line = (p: LetterParty) =>
    [`${p.name} (EPA ID ${p.epaSiteId})`, p.address, p.contact].filter(Boolean).join("\n    ");

  const transporters = d.transporters.length
    ? d.transporters.map((t, i) => `  Transporter ${i + 1}: ${line(t)}`).join("\n")
    : "  Transporter: none listed";
  const wastes = d.wasteLines.length
    ? d.wasteLines
        .map((w) =>
          [
            `  Line ${w.lineNumber}: ${w.description}`,
            w.quantity ? `    Quantity: ${w.quantity}` : null,
            w.dot && w.dot !== w.description ? `    DOT description: ${w.dot}` : null,
            w.wasteCodes ? `    Waste codes: ${w.wasteCodes}` : null,
          ]
            .filter(Boolean)
            .join("\n")
        )
        .join("\n")
    : "  No waste lines listed";

  const subject = `Exception report: signed copy of manifest ${d.mtn} not received`;
  const text = [
    `To: ${agencyName || "State environmental agency"}`,
    ...(copies.length ? [`Copy: ${copies.join("; ")}`] : []),
    "",
    `RE: Exception report notice, manifest tracking number ${d.mtn}`,
    "",
    `${d.generator.name} (EPA ID ${d.generator.epaSiteId}) shipped hazardous waste under the manifest above. ` +
      `The signed copy of the manifest has not come back from the designated facility, ` +
      `${d.daysElapsed} days after the shipment was signed. This notice is sent under 40 CFR 262.42.`,
    "",
    "MANIFEST DETAILS",
    `  Manifest tracking number: ${d.mtn}`,
    `  Generator: ${line(d.generator)}`,
    transporters,
    `  Designated facility: ${line(d.facility)}`,
    "",
    "WASTE",
    wastes,
    "",
    "WHAT HAS BEEN DONE TO TRACK THE SHIPMENT",
    steps,
    "",
    ...(note.trim() ? ["NOTE FROM THE SENDER", note.trim(), ""] : []),
    "REQUEST TO THE DESIGNATED FACILITY",
    `We ask ${d.facility.name} to send us the signed copy of this manifest, or to tell us its status ` +
      `(received, rejected or not received), as soon as possible.`,
    "",
    "A PDF copy of the manifest is attached. Please reply to this email; replies go to " + senderEmail + ".",
    "",
    "Sincerely,",
    d.generator.contact?.split(" · ")[0] || d.generator.name,
    d.generator.name,
    senderEmail,
  ].join("\n");
  return { subject, text };
}
