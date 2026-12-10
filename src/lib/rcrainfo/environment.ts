import { RcrainfoConfigError, type RcrainfoEnvironment } from "./types";

/**
 * Which EPA system this deployment talks to. Fails closed: a missing or
 * misspelled RCRAINFO_ENV used to fall back to preprod silently, so a
 * production deploy with a lost variable would have written manifests to EPA's
 * sandbox without anyone noticing. Whitespace and case are forgiven ("Prod ");
 * anything else is an error.
 */
export function getRcrainfoEnvironment(raw: string | undefined = process.env.RCRAINFO_ENV): RcrainfoEnvironment {
  const value = raw?.trim().toLowerCase();
  if (value === "prod" || value === "preprod") return value;
  throw new RcrainfoConfigError(
    'RCRAInfo is not configured: RCRAINFO_ENV must be set to "prod" or "preprod" in Vercel. Ask the administrator to set it and redeploy.'
  );
}

const SIGN_IN_URLS = {
  preprod: "https://rcrainfopreprod.epa.gov/rcrainfo/",
  prod: "https://rcrainfo.epa.gov/rcrainfo/",
} as const;

/**
 * RCRAInfo sign-in page for the environment this deployment actually uses
 * (so "Regenerate key" opens the same system the saved key belongs to).
 * Returns null when RCRAINFO_ENV is not configured, so the UI shows no link
 * instead of guessing.
 */
export function getRcrainfoSignInUrl(raw: string | undefined = process.env.RCRAINFO_ENV): string | null {
  try {
    return SIGN_IN_URLS[getRcrainfoEnvironment(raw)];
  } catch {
    return null;
  }
}
