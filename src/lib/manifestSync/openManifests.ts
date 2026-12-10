/**
 * The dashboard's "Open manifests" section: every manifest without a facility signature, grouped by how
 * long it has been on the road. Days count on the exception-report clock (exceptionReportTiming.ts): from
 * the initial transporter's signature, else the generator's. Manifests no transporter has signed yet have
 * no clock and are listed separately.
 */
import { CLOSED_STATUSES, exceptionClockDays, type ShipmentDates } from "../exceptionReportTiming";

export type AgeGroupId = "open" | "check" | "followup" | "prepare" | "file";

export interface AgeGroup {
  id: AgeGroupId;
  from: number;
  /** Inclusive; Infinity for the last group. */
  to: number;
  title: string;
  range: string;
  action: string;
  tone: "neutral" | "info" | "warn" | "danger";
}

export const AGE_GROUPS: AgeGroup[] = [
  {
    id: "open",
    from: 0,
    to: 30,
    title: "In transit",
    range: "0 to 30 days",
    action: "No action needed yet.",
    tone: "neutral",
  },
  {
    id: "check",
    from: 31,
    to: 44,
    title: "Check on it",
    range: "31 to 44 days",
    action: "Email the facility to confirm receipt and sign the manifest in e-Manifest.",
    tone: "info",
  },
  {
    id: "followup",
    from: 45,
    to: 51,
    title: "Follow up now",
    range: "45 to 51 days",
    action:
      "Email the facility again and contact the transporter. Large quantity generators must search for the waste from day 45.",
    tone: "warn",
  },
  {
    id: "prepare",
    from: 52,
    to: 59,
    title: "Prepare the exception report",
    range: "52 to 59 days",
    action: "Print the exception memo and record the steps taken to find the waste.",
    tone: "warn",
  },
  {
    id: "file",
    from: 60,
    to: Infinity,
    title: "File the exception report",
    range: "60 days or more",
    action:
      "Small and large quantity generators file the exception report in e-Manifest. The exception memo lists the steps.",
    tone: "danger",
  },
];

export function ageGroupFor(days: number): AgeGroup {
  return AGE_GROUPS.find((g) => days >= g.from && days <= g.to) ?? AGE_GROUPS[0];
}

export interface OpenManifestFields {
  epa_status: string | null;
  generator_signed_at: string | null;
  first_transporter_signed_at: string | null;
  transporter_signed_at: string | null;
  facility_signed_at: string | null;
}

export function shipmentDatesOf(m: OpenManifestFields): ShipmentDates {
  return {
    generatorSignedAt: m.generator_signed_at,
    firstTransporterSignedAt: m.first_transporter_signed_at,
    transporterSignedAt: m.transporter_signed_at,
    facilitySignedAt: m.facility_signed_at,
  };
}

/** Open: no facility signature, and not Signed, Corrected or Deleted. */
export function isOpen(m: OpenManifestFields): boolean {
  return !m.facility_signed_at && !(m.epa_status && CLOSED_STATUSES.includes(m.epa_status));
}

export interface OpenManifestGroups<T> {
  groups: { group: AgeGroup; items: { row: T; days: number }[] }[];
  notShipped: T[];
  openCount: number;
}

/** Every age group is returned, empty or not, oldest manifest first inside each. */
export function groupOpenManifests<T extends OpenManifestFields>(rows: T[], now: number = Date.now()): OpenManifestGroups<T> {
  const groups = AGE_GROUPS.map((group) => ({ group, items: [] as { row: T; days: number }[] }));
  const notShipped: T[] = [];
  let openCount = 0;
  for (const row of rows) {
    if (!isOpen(row)) continue;
    openCount++;
    const days = exceptionClockDays(shipmentDatesOf(row), row.epa_status, now);
    if (days === null) {
      notShipped.push(row);
      continue;
    }
    const age = Math.max(0, days);
    groups[AGE_GROUPS.indexOf(ageGroupFor(age))].items.push({ row, days: age });
  }
  for (const g of groups) g.items.sort((a, b) => b.days - a.days);
  return { groups, notShipped, openCount };
}
