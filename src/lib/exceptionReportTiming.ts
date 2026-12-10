/**
 * Exception Report overdue alerts (40 CFR 262.42, as amended by the Third Rule).
 *
 * A generator who has not received the signed TSDF copy of a manifest must act
 * on a clock that runs from the day the initial transporter accepted the waste:
 *   - day 45: large quantity generators must search for the missing copy
 *     (contact the transporter / facility); small quantity generators are
 *     also advised to start checking here.
 *   - day 60: large AND small quantity generators must file an Exception Report.
 *     Since 12/1/2025 it is filed electronically in e-Manifest (Certifier role).
 *
 * Clock start: the initial transporter's (order 1) signature date. Only when we
 * don't have it, the generator's signature date, which is the same day or
 * earlier, so alerts can fire a little early but never late. A shipment counts
 * as having left only when a transporter has signed or EPA's status says so.
 *
 * Limits of this derivation (surfaced in the UI wording):
 *   - We do not know the generator's size. Very small quantity generators and
 *     PCB-only generators are not required to file. Wording says "if you are a
 *     small or large quantity generator".
 *   - The mirror can lag EPA; the alert asks the user to confirm in e-Manifest.
 */
export type ExceptionReportStage = "search" | "file";

export interface ExceptionReportAlert {
  stage: ExceptionReportStage;
  daysElapsed: number;
  daysToFile: number; // negative once past day 60
  label: string;
  detail: string;
}

export const EXCEPTION_SEARCH_DAYS = 45;
export const EXCEPTION_FILE_DAYS = 60;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface ShipmentDates {
  generatorSignedAt?: string | null;
  /** Signature of the initial transporter (order 1). */
  firstTransporterSignedAt?: string | null;
  /** Set only once ALL transporters have signed. */
  transporterSignedAt?: string | null;
  facilitySignedAt?: string | null;
}

/** Statuses on which nothing is outstanding. */
export const CLOSED_STATUSES = ["Signed", "Corrected", "Deleted"];
/** Statuses that show the waste really left the site. */
export const SHIPPED_STATUSES = ["InTransit", "ReadyForSignature"];

export function daysSince(iso: string | null | undefined, now: number = Date.now()): number | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime();
  return Number.isNaN(ms) ? null : Math.floor((now - ms) / MS_PER_DAY);
}

/** When the exception-report clock started: the first transporter's signature, else the generator's. */
export function exceptionClockStart(d: ShipmentDates): string | null {
  return d.firstTransporterSignedAt ?? d.generatorSignedAt ?? null;
}

/** Days on the exception-report clock, or null when nothing is outstanding or the waste has not left. */
export function exceptionClockDays(d: ShipmentDates, status: string | null | undefined, now: number = Date.now()): number | null {
  if (d.facilitySignedAt) return null;
  if (status && CLOSED_STATUSES.includes(status)) return null;
  const left = !!d.firstTransporterSignedAt || !!d.transporterSignedAt || (!!status && SHIPPED_STATUSES.includes(status));
  if (!left) return null;
  return daysSince(exceptionClockStart(d), now);
}

export function getExceptionReportAlert(
  dates: ShipmentDates,
  epaStatus: string | null | undefined,
  now: number = Date.now()
): ExceptionReportAlert | null {
  const daysElapsed = exceptionClockDays(dates, epaStatus, now);
  if (daysElapsed === null || daysElapsed < EXCEPTION_SEARCH_DAYS) return null;

  const daysToFile = EXCEPTION_FILE_DAYS - daysElapsed;
  if (daysElapsed >= EXCEPTION_FILE_DAYS) {
    return {
      stage: "file",
      daysElapsed,
      daysToFile,
      label: "Exception Report due",
      detail: `${daysElapsed} days since this shipment was signed and no signed facility copy is on record. Small and large quantity generators must file an Exception Report in e-Manifest (Certifier role) by day ${EXCEPTION_FILE_DAYS}. Confirm in e-Manifest first, since this list can lag EPA.`,
    };
  }
  return {
    stage: "search",
    daysElapsed,
    daysToFile,
    label: `Find signed copy (${daysToFile}d to file)`,
    detail: `${daysElapsed} days since this shipment was signed and no signed facility copy is on record. Large quantity generators must search for the missing copy now; an Exception Report is due at day ${EXCEPTION_FILE_DAYS} (${daysToFile} days left).`,
  };
}
