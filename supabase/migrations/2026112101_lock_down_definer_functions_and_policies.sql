-- Security hardening from the Supabase security advisor (2026-11-21).
--
--  1. SECURITY DEFINER functions: anon keeps EXECUTE only on the signed-out
--     token flows and the three public lookups; everything else is revoked
--     from PUBLIC/anon. authenticated keeps EXECUTE only where it had it.
--  2. handle_new_user_profile() is an auth.users trigger function; nobody
--     needs to call it through the API.
--  3. New functions in public are no longer executable by anon/PUBLIC.
--  4. Policies written for the {public} role are re-targeted to
--     authenticated (they all depend on auth.uid()/admin checks, so anon
--     already got nothing back). Exceptions that stay open on purpose:
--     feature_flags_select_all, label_prints_select_public.
--  5. Fixed search_path on the trigger/helper functions the advisor flagged.
--
-- Guarded with existence checks so the same file runs on production (47
-- definer functions) and the sandbox (66).

-- 1 + 2 ---------------------------------------------------------------
do $$
declare
  r record;
  auth_had boolean;
begin
  for r in
    select p.oid, p.oid::regprocedure as sig
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.prosecdef
      and p.proname <> all (array[
        -- signed-out token flows (unguessable token is the credential)
        'claim_driver_sign_token','claim_generator_sign_token',
        'claim_transporter_registration_token','claim_waste_line_edit_token',
        'complete_transporter_registration',
        'get_driver_sign_session','get_generator_sign_session',
        'get_mmin_for_claimed_generator_token','get_mmin_for_claimed_token',
        'get_mmin_for_claimed_waste_line_token',
        'get_owner_credentials_for_token','get_owner_credentials_for_waste_line_token',
        'get_transporter_credentials_for_token','get_transporter_management_session',
        'get_transporter_notify_contact_by_management_token',
        'get_transporter_registration_session','get_waste_line_edit_session',
        'record_driver_sign_result','record_generator_sign_result',
        'record_generator_sign_via_waste_line_token','record_manifest_edit_consent',
        'release_driver_sign_token','release_generator_sign_token',
        'release_transporter_registration_token','release_waste_line_edit_token',
        'release_waste_line_edit_token_after_peek',
        'revoke_transporter_by_management_token','unrevoke_transporter_by_management_token',
        'set_manifest_generator_signed_at_for_token','set_manifest_transporter_signed_at_for_token',
        'get_customer_connection_request','get_mirrored_manifest_for_waste_line_token',
        'link_lab_pack_to_manifest_line_for_waste_line_token',
        'list_lab_pack_jobs_for_waste_line_token','list_lab_packs_for_waste_line_token',
        'list_waste_profiles_for_waste_line_token','respond_to_customer_connection',
        'upsert_waste_line_metadata_for_waste_line_token',
        -- public lookups / links used signed out
        'get_transporter_for_generator','has_pending_transporter_invite','unsubscribe_lead_email'
      ])
  loop
    auth_had := has_function_privilege('authenticated', r.oid, 'EXECUTE');
    execute format('revoke execute on function %s from public, anon', r.sig);
    if auth_had then
      execute format('grant execute on function %s to authenticated', r.sig);
    end if;
  end loop;
end $$;

do $$
begin
  if to_regprocedure('public.handle_new_user_profile()') is not null then
    revoke execute on function public.handle_new_user_profile() from public, anon, authenticated;
  end if;
end $$;

-- 3 -------------------------------------------------------------------
alter default privileges in schema public revoke execute on functions from public, anon;

-- 4 -------------------------------------------------------------------
do $$
declare r record;
begin
  for r in
    select schemaname, tablename, policyname
    from pg_policies
    where schemaname in ('public','storage')
      and roles = array['public']::name[]
      and policyname not in ('feature_flags_select_all','label_prints_select_public')
  loop
    execute format('alter policy %I on %I.%I to authenticated',
                   r.policyname, r.schemaname, r.tablename);
  end loop;
end $$;

-- 5 -------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'public.is_active_delegate_for(uuid)',
    'public.is_active_team_member_for(uuid)',
    'public.set_updated_at()',
    'public.set_manifests_updated_at()'
  ] loop
    if to_regprocedure(f) is not null then
      execute format('alter function %s set search_path = public, pg_temp', f);
    end if;
  end loop;
end $$;
