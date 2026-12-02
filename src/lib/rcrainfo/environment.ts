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
