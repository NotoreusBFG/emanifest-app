import { isValidEmail } from "./letter";

/**
 * Who an exception letter is actually delivered to. Pure (no server imports) so the rules are testable offline.
 *
 * Test mode (the default): everything goes ONLY to the test address, whoever the intended recipients are,
 * with the sender CC'd. The intended recipients are listed in a banner at the top of the letter so the test
 * email shows what would have happened. Fails closed: test mode with no valid test address refuses to send.
 * Live mode: the agency and facility are required, transporters are optional; each address must be valid.
 */
export interface ExceptionSettings {
  testMode: boolean;
  testAddress: string | null;
}

/** What the app assumes when the settings row is missing or unreadable: test mode on, no address, so no sending. */
export const FAIL_CLOSED_SETTINGS: ExceptionSettings = { testMode: true, testAddress: null };

export interface IntendedRecipients {
  /** State agency: the default recipient (To). */
  agency: string;
  /** "Copy the disposal facility" ticked? The facility is CC'd only when true. */
  copyFacility: boolean;
  facility: string;
  /** "Copy the transporter of record" ticked? Transporters on the manifest are CC'd only when true. */
  copyTransporter: boolean;
  transporters: { name: string; email: string }[];
}

export type Delivery =
  | { ok: false; error: string }
  | {
      ok: true;
      testMode: boolean;
      to: string[];
      cc: string[];
      subjectPrefix: string;
      /** Text placed above the letter in test mode; empty in live mode. */
      banner: string;
    };

const lower = (s: string) => s.trim().toLowerCase();

function uniq(list: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const a of list) {
    if (a.trim() && !seen.has(lower(a))) {
      seen.add(lower(a));
      out.push(a.trim());
    }
  }
  return out;
}

export function resolveDelivery(settings: ExceptionSettings, intended: IntendedRecipients, userEmail: string): Delivery {
  const agency = intended.agency.trim();
  const facility = intended.copyFacility ? intended.facility.trim() : "";
  const transporters = intended.copyTransporter
    ? intended.transporters.map((t) => ({ name: t.name, email: t.email.trim() })).filter((t) => t.email)
    : [];

  if (agency && !isValidEmail(agency)) return { ok: false, error: "Enter a valid email address for the state agency." };
  if (facility && !isValidEmail(facility)) return { ok: false, error: "Enter a valid email address for the disposal facility, or untick the copy." };
  for (const t of transporters) {
    if (!isValidEmail(t.email)) return { ok: false, error: `Enter a valid email address for transporter ${t.name}, or untick the copy.` };
  }

  if (settings.testMode) {
    const testAddress = settings.testAddress?.trim() ?? "";
    if (!testAddress || !isValidEmail(testAddress)) {
      return { ok: false, error: "Exception report test mode is on but no valid test address is saved. An admin sets it on the Admin page. Nothing was sent." };
    }
    const intendedLines = [
      `  To (state agency): ${agency || "(none)"}`,
      `  Copy disposal facility: ${intended.copyFacility ? facility || "(ticked, but no address)" : "not ticked"}`,
      `  Copy transporter: ${
        intended.copyTransporter
          ? transporters.length
            ? transporters.map((t) => `${t.name} <${t.email}>`).join(", ")
            : "(ticked, but no address)"
          : "not ticked"
      }`,
    ];
    return {
      ok: true,
      testMode: true,
      to: [testAddress],
      cc: uniq([userEmail]).filter((a) => lower(a) !== lower(testAddress)),
      subjectPrefix: "[TEST] ",
      banner: [
        "*** TEST MODE: this email was sent only to the test address. ***",
        "If test mode were off it would have gone to:",
        ...intendedLines,
        "-----------------------------------------------------------------",
        "",
        "",
      ].join("\n"),
    };
  }

  if (!agency) return { ok: false, error: "Enter a valid email address for the state agency." };
  if (intended.copyFacility && !facility) return { ok: false, error: "Enter an email address for the disposal facility, or untick the copy." };
  if (intended.copyTransporter && !transporters.length) {
    return { ok: false, error: "There is no email address for the transporter. Type one, or untick the copy." };
  }
  const to = [agency];
  return {
    ok: true,
    testMode: false,
    to,
    cc: uniq([userEmail, facility, ...transporters.map((t) => t.email)]).filter((a) => lower(a) !== lower(agency)),
    subjectPrefix: "",
    banner: "",
  };
}

/**
 * Which stored letters count as "Exception report sent". Test-mode sends count while test mode is on (so the
 * button goes away during testing); once test mode is switched off they stop counting, so a real letter can
 * still be sent for those manifests.
 */
export function countsAsSent<T extends { test_mode?: boolean | null }>(rows: T[], testModeOn: boolean): T[] {
  return rows.filter((r) => testModeOn || !r.test_mode);
}
