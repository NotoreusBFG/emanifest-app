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

export type RcrainfoErrorKind = "locked" | "invalid_credentials" | "other";

export interface RcrainfoErrorInfo {
  kind: RcrainfoErrorKind;
  /** Plain-language headline for the user. */
  message: string;
  /** Small technical line (EPA system, status, code, errorId) for a "details" footnote; null when there's nothing useful. */
  details: string | null;
}

export const RCRAINFO_LOCKED_MESSAGE =
  "Your RCRAInfo API key needs to be regenerated. The API ID is locked after too many failed attempts.";
export const RCRAINFO_INVALID_MESSAGE =
  "Your RCRAInfo API ID or key isn't valid. Check them in Settings or regenerate the key.";

function detailsLine(err: RcrainfoApiError): string {
  const body = (err.body ?? {}) as { code?: unknown; errorId?: unknown };
  const env = err.meta?.environment === "prod" ? "EPA production" : err.meta?.environment === "preprod" ? "EPA preprod" : "EPA";
  const parts = [env, `status ${err.status}`];
  if (typeof body.code === "string") parts.push(body.code);
  if (typeof body.errorId === "string") parts.push(`ref ${body.errorId}`);
  return parts.join(" · ");
}

/** Auth-type failures: EPA's E_Security* codes (other than the lock) or a 401/403 from the sign-in step. */
function isCredentialRejection(err: RcrainfoApiError): boolean {
  const code = String((err.body as { code?: unknown } | null)?.code ?? "").toLowerCase();
  return code.startsWith("e_security") || (err.meta?.authStage === true && [400, 401, 403].includes(err.status));
}

/**
 * Turns any error from an RCRAInfo call into a plain message, a kind (so the
 * page can show the Regenerate/Settings links), and a small details line.
 * Lock-guard cooldown errors (meta.blocked) read exactly like the real ones.
 */
export function describeRcrainfoError(err: unknown): RcrainfoErrorInfo {
  if (err instanceof NoCredentialsError || err instanceof RcrainfoConfigError) {
    return { kind: "other", message: err.message, details: null };
  }
  if (err instanceof RcrainfoApiError) {
    if (isApiIdLocked(err.body)) return { kind: "locked", message: RCRAINFO_LOCKED_MESSAGE, details: detailsLine(err) };
    if (isCredentialRejection(err)) {
      return { kind: "invalid_credentials", message: RCRAINFO_INVALID_MESSAGE, details: detailsLine(err) };
    }
    const friendly = friendlyRcrainfoMessage(err.body);
    if (friendly) return { kind: "other", message: friendly, details: detailsLine(err) };
    const text = (err.body as { message?: unknown } | null)?.message;
    return {
      kind: "other",
      // Save/update validation bodies have an inconsistent shape, so without a plain `message`
      // the raw body is still shown rather than guessing a structure that might be wrong.
      message:
        typeof text === "string" && text.trim()
          ? `RCRAInfo couldn't complete that request: ${text.trim()}`
          : `RCRAInfo error (${err.status}): ${JSON.stringify(err.body)}`,
      details: detailsLine(err),
    };
  }
  return { kind: "other", message: err instanceof Error ? err.message : "Unknown error.", details: null };
}

/**
 * Shared between manifestActions.ts and driverSignActions.ts — pulled out
 * of manifestActions.ts (a "use server" file, whose exports must all be
 * async Server Actions) since this is a plain synchronous helper.
 * Returns the plain headline only; the technical details go to the server log.
 */
export function formatRcrainfoError(err: unknown): string {
  const info = describeRcrainfoError(err);
  if (err instanceof RcrainfoApiError && !err.meta?.blocked && info.details) {
    console.error(`[rcrainfo] ${info.kind}: ${info.details}`);
  }
  return info.message;
}
