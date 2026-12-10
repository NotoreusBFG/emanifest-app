'use server'

import { upsertEpaCredentials, upsertDefaultEmergencyPhone, getDefaultEmergencyPhone } from '@/services/epaService';
import { createClient } from '@/lib/supabase/server';
import { markCredentialsSaved } from '@/services/onboardingRepository';
import { revalidatePath } from 'next/cache';
import { getRcrainfoSignInUrl } from '@/lib/rcrainfo/environment';

type ActionState = { success: boolean; error?: string; message?: string } | null;

/**
 * This "Messenger" handles the interaction between the
 * user's form and our database service [2].
 */
export async function saveEpaSettingsAction(prevState: ActionState, formData: FormData) {
  // The Settings fields use names that don't look like username/password so browser password
  // managers leave them alone; the old names are still read in case an older page is open.
  // Pasted keys often carry a trailing space or newline, which EPA reports as "Invalid API Id".
  const apiId = String(formData.get('rcra_api_identifier') ?? formData.get('apiId') ?? '').trim();
  const apiKey = String(formData.get('rcra_api_secret_value') ?? formData.get('apiKey') ?? '').trim();

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { success: false, error: 'Not logged in' };
  if (!apiId || !apiKey) return { success: false, error: 'Enter both the API ID and the key.' };

  const result = await upsertEpaCredentials(supabase, user.id, apiId, apiKey);

  if (result.success) {
    // The dashboard's setup panel shows these as saved; the next EPA sign-in with them marks them verified.
    await markCredentialsSaved(supabase, user.id);
    revalidatePath('/settings');
    revalidatePath('/dashboard');
    return { success: true, message: 'Saved successfully!' };
  }

  return { success: false, error: result.error };
}

/**
 * Independent of saveEpaSettingsAction on purpose -- see
 * upsertDefaultEmergencyPhone's comment for why this is its own
 * form/action rather than folded into the API credentials save.
 */
export async function saveDefaultEmergencyPhoneAction(prevState: ActionState, formData: FormData) {
  const phone = formData.get('defaultEmergencyPhone') as string;

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { success: false, error: 'Not logged in' };

  const result = await upsertDefaultEmergencyPhone(supabase, user.id, phone);

  if (result.success) {
    revalidatePath('/settings');
    return { success: true, message: 'Saved!' };
  }

  return { success: false, error: result.error };
}

/**
 * Read-only -- used to pre-fill the Settings page's emergency phone field
 * and as the manifest form's default-fill source. Unlike the API
 * credentials (write-only, never redisplayed), this isn't a secret, so
 * it's fine to read back.
 */
export async function getDefaultEmergencyPhoneAction(): Promise<string | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  return getDefaultEmergencyPhone(supabase, user.id);
}

/**
 * Where "Regenerate key" should send the user: RCRAInfo's sign-in for the
 * environment this deployment uses, or null if RCRAINFO_ENV isn't configured.
 * Not a secret; signed-out callers get null anyway.
 */
export async function getRcrainfoSignInUrlAction(): Promise<string | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  return getRcrainfoSignInUrl();
}
