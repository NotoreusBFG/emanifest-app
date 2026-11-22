-- label_prints was readable by anyone holding the public anon key
-- (label_prints_select_public: for select using (true)), so the whole table --
-- generator names/addresses, EPA IDs, waste descriptions, facilities, manifest
-- numbers -- could be listed without knowing any id. The drum-label QR page
-- (/labels/{id}) and the label scanner only ever need ONE row by its id.
--
-- Fix: drop the blanket SELECT and add
--   * get_label_by_id(uuid): anon + authenticated, returns exactly one label
--     (same columns the page already used; user_id is not returned);
--   * owner / active-team-member SELECT policies, because the app's inserts do
--     `.insert(...).select("*")` and need to read their own rows back.

drop policy if exists "label_prints_select_public" on public.label_prints;

create policy "label_prints_select_own" on public.label_prints
  for select to authenticated using (auth.uid() = user_id);

create policy "label_prints_select_team" on public.label_prints
  for select to authenticated using (public.is_active_team_member_for(user_id));

create or replace function public.get_label_by_id(p_id uuid)
returns table (
  id uuid, waste_profile_id uuid, mm_profile_number text, profile_name text,
  proper_shipping_name text, waste_description text, dot_hazardous boolean,
  is_rcra_waste boolean, hazard_class text, packing_group text, id_number_code text,
  federal_waste_code text, physical_state text, is_ignitable boolean,
  is_corrosive boolean, is_reactive boolean, is_toxic boolean,
  disposal_facility_name text, disposal_facility_epa_id text,
  disposal_facility_profile_number text, generator_name text, generator_address text,
  generator_epa_id text, manifest_tracking_number text, line_reference text,
  accumulation_start_date date, created_at timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select l.id, l.waste_profile_id, l.mm_profile_number, l.profile_name,
         l.proper_shipping_name, l.waste_description, l.dot_hazardous,
         l.is_rcra_waste, l.hazard_class, l.packing_group, l.id_number_code,
         l.federal_waste_code, l.physical_state, l.is_ignitable,
         l.is_corrosive, l.is_reactive, l.is_toxic,
         l.disposal_facility_name, l.disposal_facility_epa_id,
         l.disposal_facility_profile_number, l.generator_name, l.generator_address,
         l.generator_epa_id, l.manifest_tracking_number, l.line_reference,
         l.accumulation_start_date, l.created_at
  from public.label_prints l
  where l.id = p_id;
$$;

revoke execute on function public.get_label_by_id(uuid) from public;
grant execute on function public.get_label_by_id(uuid) to anon, authenticated;
