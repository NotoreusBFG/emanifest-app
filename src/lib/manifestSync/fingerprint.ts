import { createHash } from "node:crypto";

/** Fingerprint of the ENCRYPTED stored key: changes whenever new keys are saved, reveals nothing. */
export function storedKeyFingerprint(encryptedId: string, encryptedKey: string): string {
  return createHash("sha256").update(`${encryptedId}:${encryptedKey}`).digest("hex").slice(0, 32);
}
