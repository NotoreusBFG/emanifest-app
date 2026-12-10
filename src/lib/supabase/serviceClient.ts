import { createClient } from "@supabase/supabase-js";

/**
 * SERVICE-ROLE client: bypasses row-level security. Only for the scheduled exception follow-up job, which
 * runs with nobody signed in. Never import this from a "use server" file or anything the browser loads,
 * and filter EVERY query by the manifest owner's user id.
 */
export function createServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
