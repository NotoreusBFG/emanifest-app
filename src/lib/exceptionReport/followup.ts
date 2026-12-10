/**
 * Day-35 and day-45 "has it arrived?" emails to the designated facility: which stage is due, and the
 * wording. Pure (no server imports) so it can be tested offline.
 */
import { CLOSED_STATUSES, SHIPPED_STATUSES, exceptionClockDays } from "../exceptionReportTiming";
import type { ExceptionLetterData } from "./letter";

export type FollowupStage = "day35" | "day45";
export const STAGE_DAY: Record<FollowupStage, number> = { day35: 35, day45: 45 };
/** An automatic stage only covers manifests that reached that day within the last this-many days. */
export const AUTO_WINDOW_DAYS = 7;

export function autoStageFor(days: number): FollowupStage | null {
  for (const stage of ["day45", "day35"] as const) {
    if (days >= STAGE_DAY[stage] && days < STAGE_DAY[stage] + AUTO_WINDOW_DAYS) return stage;
  }
  return null;
}

/** First day the manual "Email facility" button is offered (the dashboard's "Check on it" group). */
export const MANUAL_FIRST_DAY = 31;

/**
 * The manual button has no window: from day 31 it uses the day-35 wording (confirm receipt, sign in
 * e-Manifest), and the later wording once day 45 has passed.
 */
export function manualStageFor(days: number): FollowupStage | null {
  if (days >= STAGE_DAY.day45) return "day45";
  return days >= MANUAL_FIRST_DAY ? "day35" : null;
}

export interface LiveShipment {
  dates: Parameters<typeof exceptionClockDays>[0];
  status: string;
}

/** Why a freshly read manifest gets no email, or the clock day when it may. */
export function eligibility(m: LiveShipment, trigger: "auto" | "manual", now: number = Date.now()):
  | { ok: false; reason: string }
  | { ok: true; days: number; stage: FollowupStage } {
  if (m.dates.facilitySignedAt) return { ok: false, reason: "The facility has already signed this manifest." };
  if (CLOSED_STATUSES.includes(m.status)) return { ok: false, reason: `This manifest is ${m.status}.` };
  // Automatic emails only for waste EPA shows as on the road or at the facility.
  if (trigger === "auto" && !SHIPPED_STATUSES.includes(m.status)) return { ok: false, reason: `Status is ${m.status}.` };
  const days = exceptionClockDays(m.dates, m.status, now);
  if (days === null) return { ok: false, reason: "This shipment has not left the site." };
  const stage = trigger === "auto" ? autoStageFor(days) : manualStageFor(days);
  return stage ? { ok: true, days, stage } : { ok: false, reason: `No email is due at day ${days}.` };
}

export function buildFacilityEmail(input: {
  data: ExceptionLetterData;
  stage: FollowupStage;
  days: number;
  shipDate: string | null;
  senderEmail: string;
}): { subject: string; text: string } {
  const { data: d, stage, days, shipDate, senderEmail } = input;
  // No user name is stored, so the sender is the generator's contact on the manifest.
  const senderName = d.generator.contact?.split(" · ")[0]?.trim() || d.generator.name;
  const body =
    stage === "day35"
      ? `We haven't received confirmation that manifest ${d.mtn} arrived at your facility. Can you please confirm the date it was received? If it has been received, please also sign and submit it in EPA's e-Manifest system so the status updates.`
      : `It has been ${days} days since manifest ${d.mtn} was shipped, and we still have no record that your facility received it. Please sign and submit it in EPA's e-Manifest system as soon as possible, or we will need to file an exception report.`;
  return {
    subject:
      stage === "day35"
        ? `Please confirm receipt of manifest ${d.mtn}`
        : `Manifest ${d.mtn}: still no record of receipt after ${days} days`,
    text: [
      body,
      "",
      `Generator: ${d.generator.name} (EPA ID ${d.generator.epaSiteId})`,
      `Ship date: ${shipDate ? new Date(shipDate).toISOString().slice(0, 10) : "not recorded"}`,
      `Sender: ${senderName}, ${senderEmail}`,
      "",
      "A copy of the manifest is attached. Please reply to this email.",
    ].join("\n"),
  };
}
