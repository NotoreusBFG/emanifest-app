import { createHash, timingSafeEqual } from "node:crypto";

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Constant-time check of a job secret header. A missing or very short configured secret refuses everything. */
export function checkJobSecret(provided: string | null, expected: string | undefined): "ok" | "wrong" | "unconfigured" {
  if (!expected || expected.length < 24) return "unconfigured";
  // Comparing digests keeps the buffers the same length whatever was sent.
  const same = timingSafeEqual(digest(provided ?? ""), digest(expected));
  return same && provided !== null ? "ok" : "wrong";
}
