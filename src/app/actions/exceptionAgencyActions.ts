"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/requireAdmin";
import { isValidEmail } from "@/lib/exceptionReport/letter";
import {
  deleteExceptionContact,
  saveExceptionSettings,
  setAgencyStateLetter,
  setAutoFacilityEmails,
  upsertExceptionAgency,
  upsertExceptionContact,
} from "@/services/exceptionReportRepository";

/** Admin-only (also enforced by RLS): set a state's agency name and the address exception letters go to. A blank email clears it. */
export async function saveExceptionAgencyAction(formData: FormData) {
  const { supabase } = await requireAdmin();
  const stateCode = String(formData.get("stateCode") ?? "").trim().toUpperCase();
  const agencyName = String(formData.get("agencyName") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim();
  if (!/^[A-Z]{2}$/.test(stateCode)) throw new Error("Use a two-letter state code.");
  if (!agencyName) throw new Error("Enter the agency name.");
  if (email && !isValidEmail(email)) throw new Error("That email address isn't valid.");
  const error = await upsertExceptionAgency(supabase, { stateCode, agencyName, email: email || null });
  if (error) throw new Error(error);
  revalidatePath("/admin");
}

/**
 * Admin-only: the test-mode switch. While on, every letter goes only to the test address. Turning it off sends
 * letters to the real agency, facility and transporter addresses, so it needs an explicit confirmation.
 */
export async function saveExceptionSettingsAction(formData: FormData) {
  const { supabase } = await requireAdmin();
  const testMode = String(formData.get("testMode") ?? "on") !== "off";
  const testAddress = String(formData.get("testAddress") ?? "").trim();
  const confirm = String(formData.get("confirmLive") ?? "").trim();
  if (testAddress && !isValidEmail(testAddress)) throw new Error("The test address isn't a valid email address.");
  if (testMode && !testAddress) throw new Error("Test mode needs a test address, otherwise nothing can be sent.");
  if (!testMode && confirm !== "SEND TO REAL RECIPIENTS") {
    throw new Error('To turn test mode off, type SEND TO REAL RECIPIENTS in the confirmation box.');
  }
  const error = await saveExceptionSettings(supabase, { testMode, testAddress: testAddress || null });
  if (error) throw new Error(error);
  revalidatePath("/admin");
}

/** Admin-only: stored default email for a designated facility or transporter, by EPA site ID. */
export async function saveExceptionContactAction(formData: FormData) {
  const { supabase } = await requireAdmin();
  const epaSiteId = String(formData.get("epaSiteId") ?? "").trim().toUpperCase();
  const kind = String(formData.get("kind") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim();
  if (!/^[A-Z0-9]{3,20}$/.test(epaSiteId)) throw new Error("Enter the EPA site ID (letters and numbers).");
  if (kind !== "facility" && kind !== "transporter") throw new Error("Choose facility or transporter.");
  if (!name) throw new Error("Enter the company name.");
  if (!isValidEmail(email)) throw new Error("That email address isn't valid.");
  const error = await upsertExceptionContact(supabase, { epaSiteId, kind, name, email });
  if (error) throw new Error(error);
  revalidatePath("/admin");
}

export async function deleteExceptionContactAction(formData: FormData) {
  const { supabase } = await requireAdmin();
  const epaSiteId = String(formData.get("epaSiteId") ?? "").trim().toUpperCase();
  if (!epaSiteId) throw new Error("Missing EPA site ID.");
  const error = await deleteExceptionContact(supabase, epaSiteId);
  if (error) throw new Error(error);
  revalidatePath("/admin");
}

/** Admin-only: the "Automatic facility emails (day 35 and day 45)" switch. */
export async function saveAutoFacilityEmailsAction(formData: FormData) {
  const { supabase } = await requireAdmin();
  const error = await setAutoFacilityEmails(supabase, String(formData.get("enabled")) === "true");
  if (error) throw new Error(error);
  revalidatePath("/admin");
}

/** Admin-only: "Send state agency letter" for one state. */
export async function saveStateLetterAction(formData: FormData) {
  const { supabase } = await requireAdmin();
  const stateCode = String(formData.get("stateCode") ?? "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(stateCode)) throw new Error("Use a two-letter state code.");
  const error = await setAgencyStateLetter(supabase, stateCode, String(formData.get("enabled")) === "true");
  if (error) throw new Error(error);
  revalidatePath("/admin");
  revalidatePath("/dashboard");
}
