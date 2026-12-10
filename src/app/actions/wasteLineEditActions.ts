"use server";

import { headers } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { RcrainfoClient } from "@/lib/rcrainfo/client";
import { getRcrainfoEnvironment } from "@/lib/rcrainfo/environment";
import { formatRcrainfoError } from "@/lib/rcrainfo/formatError";
import { buildWasteLinesFromFormData } from "@/lib/rcrainfo/buildManifestInput";
import { timingSafeCompareCode } from "@/lib/verificationCode";
import { sendSms, SmsNotConfiguredError } from "@/lib/sms/twilioClient";
import { sendEmail, EmailNotConfiguredError } from "@/lib/email/resendClient";
import { getRcrainfoClientForUser } from "@/services/manifestService";
import { recordManifestLocally } from "@/services/manifestRepository";
import { certificationTextFor } from "@/lib/rcrainfo/certificationText";
import { updateManifestGeneratorSignedAt } from "@/services/generatorSignRepository";
import { currentOrigin } from "./driverSignActions";
import type { FederalWasteCode } from "@/lib/rcrainfo/types";
import {
  createWasteLineEditToken,
  getWasteLineEditSession,
  claimWasteLineEditToken,
  releaseWasteLineEditToken,
  getManifestMminForWasteLineToken,
  getOwnerCredentialsForWasteLineToken,
  recordManifestEditConsent,
  recordGeneratorSignViaWasteLineToken,
  listWasteProfilesForWasteLineToken,
  listLabPacksForWasteLineToken,
  listLabPackJobsForWasteLineToken,
  linkLabPackToManifestLineForWasteLineToken,
  upsertWasteLineMetadataForWasteLineToken,
  releaseWasteLineEditTokenAfterPeek,
  getMirroredManifestForWasteLineToken,
  type WasteLineEditSession,
} from "@/services/wasteLineEditRepository";
import type { WasteProfile } from "@/services/wasteProfileRepository";
import type { LabPack, LabPackJob } from "@/lib/labPack/types";

function clientFor(credentials: { apiId: string; apiKey: string }) {
  return new RcrainfoClient({
    environment: getRcrainfoEnvironment(),
    credentials,
  });
}

export type CreateWasteLineEditLinkState =
  | { success: true; link: string; smsSent: boolean; emailSent: boolean; smsError?: string; emailError?: string }
  | { success: false; error: string };

/**
 * Owner-facing: invites someone to add/edit ONLY this manifest's waste
 * lines — no ManifestMate account needed, one-time link. Live-fetches the
 * manifest for the display-snapshot names (never trusts a caller-supplied
 * name). The MMIN itself is never put in the SMS/email — the owner reads
 * it off the manifest's own dashboard card and relays it separately, same
 * principle as every other MMIN-gated flow.
 */
export async function createWasteLineEditLinkAction(
  mtn: string,
  recipientPhone: string | null,
  recipientEmail: string | null,
  allowSign: boolean,
  /** "scan" frames the SMS/email around scanning drum labels (the "Text to
   * scan" entry point) instead of the generic "add waste line details"
   * copy — same token, same /edit-waste-lines/[token] page (it already has
   * the QR scan button), just different wording for a recipient who's only
   * ever going to scan, not type anything in by hand. */
  messageVariant: "general" | "scan" = "general"
): Promise<CreateWasteLineEditLinkState> {
  if (!recipientPhone && !recipientEmail) {
    return { success: false, error: "Enter a phone number and/or an email address." };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "Not logged in." };

  try {
    const client = await getRcrainfoClientForUser(supabase, user.id);
    const manifest = await client.getManifest(mtn);

    const token = await createWasteLineEditToken(supabase, {
      manifestEpaMtn: manifest.manifestTrackingNumber,
      recipientPhone,
      recipientEmail,
      generatorName: manifest.generator.name || manifest.generator.epaSiteId,
      designatedFacilityName: manifest.designatedFacility.name || manifest.designatedFacility.epaSiteId,
      ownerNotifyEmail: user.email ?? null,
      allowSign,
      via: messageVariant === "scan" ? "scan" : "manual",
    });

    const origin = await currentOrigin();
    const link = `${origin}/edit-waste-lines/${token}`;
    const action = messageVariant === "scan" ? "scan drum labels for" : "add waste line details to";
    const message = allowSign
      ? `ManifestMate: you've been asked to ${action} manifest ${manifest.manifestTrackingNumber} AND sign it as the generator — ${link}`
      : `ManifestMate: you've been asked to ${action} manifest ${manifest.manifestTrackingNumber} — ${link}`;

    let smsSent = false;
    let emailSent = false;
    let smsError: string | undefined;
    let emailError: string | undefined;

    if (recipientPhone) {
      try {
        await sendSms(recipientPhone, message);
        smsSent = true;
      } catch (err) {
        if (!(err instanceof SmsNotConfiguredError)) {
          console.error("Waste-line-edit invite SMS failed (non-fatal, link still valid):", err);
        }
        smsError = err instanceof Error ? err.message : "Unknown SMS error.";
      }
    }

    if (recipientEmail) {
      try {
        const subject =
          messageVariant === "scan"
            ? `Scan drum labels for manifest ${manifest.manifestTrackingNumber}`
            : `Add waste line details to manifest ${manifest.manifestTrackingNumber}`;
        await sendEmail(recipientEmail, subject, message);
        emailSent = true;
      } catch (err) {
        if (!(err instanceof EmailNotConfiguredError)) {
          console.error("Waste-line-edit invite email failed (non-fatal, link still valid):", err);
        }
        emailError = err instanceof Error ? err.message : "Unknown email error.";
      }
    }

    return { success: true, link, smsSent, emailSent, smsError, emailError };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : "Unknown error." };
  }
}

export type WasteLineEditSessionState =
  | { success: true; session: WasteLineEditSession }
  | { success: false; error: string };

/** Anonymous-facing: loads the display snapshot for the public /edit-waste-lines/[token] page. No waste content — see get_waste_line_edit_session's comment. */
export async function getWasteLineEditSessionAction(token: string): Promise<WasteLineEditSessionState> {
  const supabase = await createClient();
  try {
    const session = await getWasteLineEditSession(supabase, token);
    if (!session) {
      return { success: false, error: "This link is no longer valid — it may be expired or already used." };
    }
    return { success: true, session };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : "Unknown error." };
  }
}

export type WasteLineFederalWasteCodeState =
  | { success: true; codes: FederalWasteCode[] }
  | { success: false; error: string };

/**
 * Anonymous-facing version of getFederalWasteCodesAction, for the
 * pre-claim delegate waste-line editor. This is static regulatory
 * reference data (567 codes, rarely changes, identical no matter whose
 * credentials fetch it) — originally gated behind resolving the manifest
 * OWNER's credentials via a CLAIMED token, but that's a real bug, not
 * just a v1 limitation: claiming only happens inside
 * submitWasteLineEditAction, i.e. on the SAME submit that includes the
 * waste lines themselves — there is no earlier point where the token is
 * ever claimed while the delegate is still filling in the form. That
 * meant this always failed on first (and every) load, so the federal
 * waste code field silently never had real options and every hazardous
 * line was submitted with none — confirmed live: two real delegate
 * attempts both failed with RCRAInfo's "Mandatory Field is not Provided.
 * At least one Federal Waste code must be provided."
 *
 * Fixed by using this app's own baseline RCRAINFO_API_ID/RCRAINFO_API_KEY
 * (already configured in Vercel, see .env.local's README) instead of the
 * manifest owner's — since the codes returned are identical regardless of
 * whose credentials ask for them, there's no reason this needs to be
 * owner-specific or gated on a claim at all. Same "no login needed for
 * non-sensitive shared reference data" reasoning already established for
 * searchHazmatAction.
 */
let cachedFederalWasteCodesForWasteLineEdit: FederalWasteCode[] | null = null;

export async function getFederalWasteCodesForWasteLineTokenAction(): Promise<WasteLineFederalWasteCodeState> {
  if (cachedFederalWasteCodesForWasteLineEdit) {
    return { success: true, codes: cachedFederalWasteCodesForWasteLineEdit };
  }

  try {
    const client = clientFor({ apiId: process.env.RCRAINFO_API_ID!, apiKey: process.env.RCRAINFO_API_KEY! });
    const codes = await client.getFederalWasteCodes();
    cachedFederalWasteCodesForWasteLineEdit = codes;
    return { success: true, codes };
  } catch (err) {
    return { success: false, error: formatRcrainfoError(err) };
  }
}

export type UnlockWasteLineEditPickerDataState =
  | {
      success: true;
      profiles: WasteProfile[];
      labPacks: LabPack[];
      labPackJobs: LabPackJob[];
      /** The manifest's REAL designated-facility EPA ID, live-fetched here
       * — the delegate's client-side `facility` state otherwise only ever
       * has the display-snapshot NAME (never the EPA ID, see
       * EditWasteLinesForm.tsx's `mode="wasteLinesOnly"` render), which
       * would make every facility-mismatch check below (profile picker,
       * lab pack picker, QR scan) compare against an empty string and
       * always fail. */
      designatedFacilityEpaId: string;
    }
  | { success: false; error: string };

/**
 * Anonymous-facing: lets the delegate "unlock" the owner's saved waste
 * profiles and lab pack drums/jobs by proving they know the manifest's
 * MMIN, WITHOUT doing the real EPA update yet — that still only happens on
 * the separate final submitWasteLineEditAction call below, which
 * independently re-claims and re-verifies the MMIN from scratch.
 *
 * Reuses the exact same claim -> verify MMIN sequence
 * submitWasteLineEditAction uses. On a WRONG code: released via the
 * existing (penalized) releaseWasteLineEditToken, identical behavior to
 * today. On a CORRECT code: fetches the three lists, then releases via
 * releaseWasteLineEditTokenAfterPeek (no penalty) so the token is left
 * exactly as it was for the real final submit to claim again later.
 */
export async function unlockWasteLineEditPickerDataAction(
  token: string,
  mmin: string
): Promise<UnlockWasteLineEditPickerDataState> {
  const supabase = await createClient();

  const claimed = await claimWasteLineEditToken(supabase, token);
  if (!claimed) {
    return { success: false, error: "This link is no longer valid — it may be expired or already used." };
  }

  const actualMmin = await getManifestMminForWasteLineToken(supabase, claimed.tokenId);
  if (actualMmin === null) {
    await releaseWasteLineEditToken(supabase, claimed.tokenId);
    return {
      success: false,
      error: "This manifest hasn't been assigned a signing code yet — ask the owner to reopen it once, then try again.",
    };
  }
  if (!timingSafeCompareCode(mmin.trim(), actualMmin)) {
    await releaseWasteLineEditToken(supabase, claimed.tokenId);
    return { success: false, error: "Incorrect code — check with whoever sent you this link and try again." };
  }

  try {
    const credentials = await getOwnerCredentialsForWasteLineToken(supabase, claimed.tokenId);
    if (!credentials) {
      await releaseWasteLineEditTokenAfterPeek(supabase, claimed.tokenId);
      return { success: false, error: "This link is no longer valid." };
    }

    // Reads the manifest's designated-facility EPA ID from the local
    // mirror (recordManifestLocally) instead of a live RCRAInfo
    // getManifest() call — a manifest's designated facility never changes
    // after creation, so the mirror is a safe substitute for a value that
    // previously cost a real EPA API call on every Unlock click, even ones
    // that only wanted to scan a QR code. See
    // 2026092207_get_mirrored_manifest_for_waste_line_token.sql.
    const [profiles, labPacks, labPackJobs, mirrored] = await Promise.all([
      listWasteProfilesForWasteLineToken(supabase, claimed.tokenId),
      listLabPacksForWasteLineToken(supabase, claimed.tokenId),
      listLabPackJobsForWasteLineToken(supabase, claimed.tokenId),
      getMirroredManifestForWasteLineToken(supabase, claimed.tokenId),
    ]);

    await releaseWasteLineEditTokenAfterPeek(supabase, claimed.tokenId);

    if (!mirrored?.designatedFacilityEpaSiteId) {
      return {
        success: false,
        error:
          "Couldn't find this manifest's facility in ManifestMate's local records — ask the owner to look it up once, then try again.",
      };
    }

    return {
      success: true,
      profiles,
      labPacks,
      labPackJobs,
      designatedFacilityEpaId: mirrored.designatedFacilityEpaSiteId,
    };
  } catch (err) {
    // Leaves the token claimed rather than releasing it here — a failure
    // mid-unlock is transient/environmental, not a wrong code, so it
    // shouldn't count against failed_attempt_count either way. The
    // delegate can just retry Unlock; claimWasteLineEditToken's own
    // `used_at is null` guard means a stuck claimed row would otherwise
    // block that retry, so release without penalty here too.
    await releaseWasteLineEditTokenAfterPeek(supabase, claimed.tokenId);
    return { success: false, error: formatRcrainfoError(err) };
  }
}

export type SubmitWasteLineEditState =
  | { success: true; wasteLineCount: number; signed: boolean; signError?: string }
  | { success: false; error: string }
  | null;

/**
 * Anonymous-facing: the delegate's real submission. Bound via
 * `.bind(null, token)` before being passed to `useActionState`
 * (EditWasteLinesForm.tsx), same pattern `/manifests/new` uses for
 * createManifestAction — `mmin` travels as a plain form field (`name="mmin"`)
 * rather than a separate argument, so the bound signature lines up with
 * what useActionState expects: `(prevState, formData) => ...`.
 *
 * Claims the token, verifies the MMIN (fail closed, same shape as
 * submitGeneratorSignAction), then — only on success — resolves owner
 * credentials, LIVE re-fetches the manifest (never trusts anything
 * client-submitted for generator/transporter/designated-facility, which
 * this form doesn't even collect — see ManifestFieldsForm's
 * mode="wasteLinesOnly"), replaces just `wastes` and appends the
 * delegate's per-line notes onto the EXISTING
 * additionalInfo.handlingInstructions (not rebuilt from scratch — avoids
 * re-deriving or duplicating the owner's original text or any
 * agency-authority certification already baked into that string from
 * creation time), then calls updateManifest() with the full object.
 * Applies directly to EPA once the MMIN is verified — no separate owner
 * review step (confirmed with user).
 */
export async function submitWasteLineEditAction(
  token: string,
  prevState: SubmitWasteLineEditState,
  formData: FormData
): Promise<SubmitWasteLineEditState> {
  const mmin = (formData.get("mmin") as string) ?? "";
  const signerName = ((formData.get("signerName") as string) ?? "").trim();
  const signAcknowledged = formData.get("signAcknowledged") === "on";
  const supabase = await createClient();
  const headersList = await headers();
  const ipAddress =
    headersList.get("x-forwarded-for")?.split(",")[0]?.trim() ?? headersList.get("x-real-ip") ?? null;
  const userAgent = headersList.get("user-agent");

  // Claimed BEFORE the MMIN check and the RCRAInfo call, not after —
  // closes the double-submit race a naive "check then act" sequence would
  // leave open.
  const claimed = await claimWasteLineEditToken(supabase, token);
  if (!claimed) {
    return { success: false, error: "This link is no longer valid — it may be expired or already used." };
  }

  const recordResult = (outcome: { editSucceeded: boolean; epaReportId?: string; epaError?: string }, mminVerified: boolean) =>
    recordManifestEditConsent(supabase, {
      tokenId: claimed.tokenId,
      epaMtn: claimed.epaMtn,
      mminVerified,
      ipAddress,
      userAgent,
      ...outcome,
    });

  // MMIN gate — checked before resolving credentials or making any
  // RCRAInfo call, so a wrong code never spends a real EPA API round trip.
  // Fails CLOSED (not open) when no MMIN is set, same reasoning as
  // submitDriverSignAction/submitGeneratorSignAction's identical gates.
  const actualMmin = await getManifestMminForWasteLineToken(supabase, claimed.tokenId);
  if (actualMmin === null) {
    await releaseWasteLineEditToken(supabase, claimed.tokenId);
    await recordResult({ editSucceeded: false, epaError: "This manifest hasn't been assigned a signing code yet." }, false);
    return {
      success: false,
      error: "This manifest hasn't been assigned a signing code yet — ask the owner to reopen it once, then try again.",
    };
  }
  if (!timingSafeCompareCode(mmin.trim(), actualMmin)) {
    // Increments the EXISTING failed_attempt_count via releaseWasteLineEditToken
    // — same rate-limit convention every other token flow in this app uses.
    await releaseWasteLineEditToken(supabase, claimed.tokenId);
    await recordResult({ editSucceeded: false, epaError: "Incorrect MMIN." }, false);
    return { success: false, error: "Incorrect code — check with whoever sent you this link and try again." };
  }

  try {
    const credentials = await getOwnerCredentialsForWasteLineToken(supabase, claimed.tokenId);
    if (!credentials) {
      await releaseWasteLineEditToken(supabase, claimed.tokenId);
      await recordResult({ editSucceeded: false, epaError: "Owner credentials unavailable." }, true);
      return { success: false, error: "This link is no longer valid." };
    }

    const wasteResult = buildWasteLinesFromFormData(formData);
    if (wasteResult.error) {
      // Released, not left burned — a data-entry validation error is
      // exactly the kind of thing the delegate should be able to fix and
      // resubmit, same as submitDriverSignAction/submitGeneratorSignAction
      // release on any post-MMIN failure, not just a wrong code.
      await releaseWasteLineEditToken(supabase, claimed.tokenId);
      await recordResult({ editSucceeded: false, epaError: wasteResult.error }, true);
      return { success: false, error: wasteResult.error };
    }

    // Checked BEFORE updateManifest() runs — if this link also grants
    // signing power, the name + acknowledgment are required up front so a
    // missing one fails cleanly rather than leaving the waste lines saved
    // with no way to also complete the sign in the same request. The
    // delegate-facing form always renders these fields together when
    // allow_sign is true (EditWasteLinesForm.tsx), so hitting this means
    // client-side validation was bypassed somehow.
    if (claimed.allowSign && (!signerName || !signAcknowledged)) {
      await releaseWasteLineEditToken(supabase, claimed.tokenId);
      const error = "Your name and acknowledgment are required to sign this manifest.";
      await recordResult({ editSucceeded: false, epaError: error }, true);
      return { success: false, error };
    }

    const client = clientFor(credentials);

    // Live re-fetch — the ONLY source of truth for generator/transporter/
    // designated-facility, which this delegate form never collects at
    // all. updateManifest() requires the full object, so everything else
    // on this live copy is submitted back unchanged.
    const manifest = await client.getManifest(claimed.epaMtn);
    manifest.wastes = wasteResult.wastes;
    if (wasteResult.lineInstructionNotes.length > 0) {
      const existingInstructions = manifest.additionalInfo?.handlingInstructions ?? "";
      const combined = [existingInstructions, ...wasteResult.lineInstructionNotes].filter(Boolean).join(" | ");
      manifest.additionalInfo = { handlingInstructions: combined };
    }

    // A non-2xx response throws (caught below) rather than returning
    // per-entity errors inline — same behavior client.saveManifest()
    // already relies on in createManifestAction, confirmed live (see
    // MANIFEST_SCHEMA.md: error responses are the reliable spec here).
    const result = await client.updateManifest(manifest);

    await recordResult({ editSucceeded: true, epaReportId: result.reportId }, true);

    // Refreshes the local manifests mirror so the owner's dashboard
    // reflects this without needing a separate manual lookup — same call
    // every other manifest-changing action (create, sign) already makes.
    await recordManifestLocally(supabase, claimed.ownerUserId, manifest);

    // Same wastewater-category/lab-pack-link write-back
    // createManifestAction already does on the owner's own create path —
    // wasteResult.wasteLineMetadata is computed by buildWasteLinesFromFormData
    // regardless of caller, just unused here until now. Uses the
    // token-scoped RPCs (migration 2026092206) since this Supabase client
    // has no logged-in session to satisfy manifest_waste_line_metadata/
    // lab_packs' `auth.uid() = user_id` RLS directly.
    await upsertWasteLineMetadataForWasteLineToken(
      supabase,
      claimed.tokenId,
      wasteResult.wasteLineMetadata.map((l) => ({
        lineNumber: l.lineNumber,
        wastewaterCategory: l.wastewaterCategory,
        isLabPack: l.isLabPack,
        labPackId: l.labPackId,
      }))
    );
    await Promise.all(
      wasteResult.wasteLineMetadata
        .filter((l) => l.labPackId)
        .map((l) => linkLabPackToManifestLineForWasteLineToken(supabase, claimed.tokenId, l.labPackId!, l.lineNumber))
    );

    // Waste lines are now GENUINELY saved regardless of anything below —
    // this outer function must not throw/release the token past this
    // point in a way that suggests otherwise. The optional sign attempt
    // is a fully separate EPA call (signManifest, not updateManifest) with
    // its own independent success/failure — a real "not authorized" style
    // rejection here (already seen once live this session for a different
    // manifest) must not be reported as if the waste lines were lost too.
    let signed = false;
    let signError: string | undefined;

    if (claimed.allowSign) {
      try {
        const certification = certificationTextFor("Generator");
        const signResult = await client.signManifest({
          siteId: manifest.generator.epaSiteId,
          siteType: "Generator",
          printedSignatureName: signerName,
          printedSignatureDate: new Date().toISOString(),
          manifestTrackingNumbers: [claimed.epaMtn],
        });
        const report = signResult.manifestReports[0];
        if (report?.manifestError) {
          signError = report.manifestError.message;
          await recordGeneratorSignViaWasteLineToken(supabase, {
            tokenId: claimed.tokenId,
            epaMtn: claimed.epaMtn,
            siteId: manifest.generator.epaSiteId,
            signerName,
            certificationHeading: certification.heading,
            certificationText: certification.paragraphs.join("\n\n"),
            certificationIsVerbatim: certification.isVerbatim,
            ipAddress,
            userAgent,
            signSucceeded: false,
            epaError: signError,
            mminVerified: true,
          });
        } else {
          signed = true;
          await recordGeneratorSignViaWasteLineToken(supabase, {
            tokenId: claimed.tokenId,
            epaMtn: claimed.epaMtn,
            siteId: manifest.generator.epaSiteId,
            signerName,
            certificationHeading: certification.heading,
            certificationText: certification.paragraphs.join("\n\n"),
            certificationIsVerbatim: certification.isVerbatim,
            ipAddress,
            userAgent,
            signSucceeded: true,
            epaReportId: signResult.reportId,
            mminVerified: true,
          });
          await updateManifestGeneratorSignedAt(supabase, claimed.tokenId, new Date().toISOString());
        }
      } catch (signErr) {
        signError = formatRcrainfoError(signErr);
        console.error("Waste-line-edit combined sign attempt failed (non-fatal — waste lines already saved):", signErr);
      }
    }

    // Best-effort — the update already succeeded regardless of whether
    // this send works. Only channel available here is email (no
    // recipientPhone captured for the OWNER, unlike the delegate's own
    // contact info) — matches the "notify the inviting party" pattern
    // already used for transporter-registration completion.
    if (claimed.ownerNotifyEmail) {
      const notifyMessage = signed
        ? `ManifestMate: manifest ${claimed.epaMtn} had waste line details added AND was signed as Generator by ${signerName}.`
        : claimed.allowSign && signError
          ? `ManifestMate: waste line details were added to manifest ${claimed.epaMtn}, but the accompanying sign attempt failed (${signError}) — it still needs your signature.`
          : `ManifestMate: waste line details were just added to manifest ${claimed.epaMtn} — it may be ready to review and sign.`;
      try {
        await sendEmail(claimed.ownerNotifyEmail, `Manifest ${claimed.epaMtn} has new waste line details`, notifyMessage);
      } catch (err) {
        console.error("Waste-line-edit owner notification failed (non-fatal):", err);
      }
    }

    return { success: true, wasteLineCount: wasteResult.wastes.length, signed, signError };
  } catch (err) {
    // Released, not left burned — mirrors submitDriverSignAction/
    // submitGeneratorSignAction's catch blocks. An EPA validation error
    // (missing waste code, bad container type, etc.) is exactly the kind
    // of thing the delegate needs to fix and resubmit with the SAME link,
    // not a reason to force the owner to send a brand new invite.
    await releaseWasteLineEditToken(supabase, claimed.tokenId);
    const errorMessage = formatRcrainfoError(err);
    await recordResult({ editSucceeded: false, epaError: errorMessage }, true);
    return { success: false, error: errorMessage };
  }
}
