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
  agency: string;
  facility: string;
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
    if (!seen.has(lower(a))) {
      seen.add(lower(a));
      out.push(a.trim());
    }
  }
  return out;
}

export function resolveDelivery(settings: ExceptionSettings, intended: IntendedRecipients, userEmail: string): Delivery {
  const agency = intended.agency.trim();
  const facility = intended.facility.trim();
  const transporters = intended.transporters.map((t) => ({ name: t.name, email: t.email.trim() })).filter((t) => t.email);

  if (agency && !isValidEmail(agency)) return { ok: false, error: "Enter a valid email address for the state agency." };
  if (facility && !isValidEmail(facility)) return { ok: false, error: "Enter a valid email address for the designated facility." };
  for (const t of transporters) {
    if (!isValidEmail(t.email)) return { ok: false, error: `Enter a valid email address for transporter ${t.name}, or clear it.` };
  }

  if (settings.testMode) {
    const testAddress = settings.testAddress?.trim() ?? "";
    if (!testAddress || !isValidEmail(testAddress)) {
      return { ok: false, error: "Exception report test mode is on but no valid test address is saved. An admin sets it on the Admin page. Nothing was sent." };
    }
    const intendedLines = [
      `  State agency: ${agency || "(none)"}`,
      `  Designated facility: ${facility || "(none)"}`,
      ...(transporters.length ? transporters.map((t) => `  Transporter ${t.name}: ${t.email}`) : ["  Transporters: (none)"]),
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
  if (!facility) return { ok: false, error: "Enter a valid email address for the designated facility." };
  const to = uniq([agency, facility, ...transporters.map((t) => t.email)]);
  return {
    ok: true,
    testMode: false,
    to,
    cc: uniq([userEmail]).filter((a) => !to.some((x) => lower(x) === lower(a))),
    subjectPrefix: "",
    banner: "",
  };
}
