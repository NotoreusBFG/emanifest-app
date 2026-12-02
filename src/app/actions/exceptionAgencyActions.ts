"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/requireAdmin";
import { isValidEmail } from "@/lib/exceptionReport/letter";
import { upsertExceptionAgency } from "@/services/exceptionReportRepository";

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
