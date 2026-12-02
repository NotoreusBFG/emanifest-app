import { NoCredentialsError } from "@/services/manifestService";
import { RcrainfoApiError, RcrainfoConfigError } from "@/lib/rcrainfo/types";
import { isApiIdLocked } from "@/lib/rcrainfo/client";

// A handful of RCRAInfo error messages are common enough (and confusing
// enough raw) to warrant a friendlier rewrite. Anything not matched here
// falls through to the raw JSON — deliberately not guessing at a friendly
// message for shapes we haven't actually seen and confirmed live.
function friendlyRcrainfoMessage(body: unknown): string | null {
  if (typeof body !== "object" || body === null || !("message" in body)) return null;
  const message = (body as { message?: unknown }).message;
  if (typeof message !== "string") return null;

  if (message.includes("Site Services Permission")) {
    return "You don't have signing permission for this site. Check with your RCRAInfo account admin to confirm you've been granted Site Services Permission for it.";
  }

  return null;
}

/**
 * Shared between manifestActions.ts and driverSignActions.ts — pulled out
 * of manifestActions.ts (a "use server" file, whose exports must all be
 * async Server Actions) since this is a plain synchronous helper.
 */
export function formatRcrainfoError(err: unknown): string {
  if (err instanceof NoCredentialsError) return err.message;
  if (err instanceof RcrainfoConfigError) return err.message;
  if (err instanceof RcrainfoApiError) {
    const env = err.meta?.environment === "prod" ? "production" : err.meta?.environment === "preprod" ? "preprod (test)" : null;
    const where = env ? ` on EPA ${env}` : "";
    const errorId = (err.body as { errorId?: unknown } | null)?.errorId;
    const ref = typeof errorId === "string" ? ` EPA reference: ${errorId}.` : "";

    if (isApiIdLocked(err.body)) {
      const wait = err.meta?.blocked ? " ManifestMate has stopped calling EPA with it so the lock is not extended." : "";
      return (
        `RCRAInfo has locked this API ID${where} after repeated failed sign-ins.${wait} ` +
        `A Site Manager must regenerate the API key in RCRAInfo (Tools menu, API) and save the new key in Settings.${ref}`
      );
    }
    if (err.meta?.authStage) {
      const again = err.meta.blocked
        ? ` ManifestMate is not retrying until you save a different key${err.meta.retryAfter ? " (or after about " + Math.max(1, Math.ceil((err.meta.retryAfter - Date.now()) / 60000)) + " min)" : ""}.`
        : "";
      return `RCRAInfo rejected the saved API ID and key${where} (status ${err.status}).${again} Check them in Settings.${ref}`;
    }
    // Save/update validation error bodies have an inconsistent shape
    // (sometimes a flat {message,field,value}, sometimes a nested report) —
    // shown raw rather than guessing a structure that might be wrong.
    return (
      friendlyRcrainfoMessage(err.body) ??
      `RCRAInfo error (${err.status})${where}: ${JSON.stringify(err.body)}`
    );
  }
  return err instanceof Error ? err.message : "Unknown error.";
}
