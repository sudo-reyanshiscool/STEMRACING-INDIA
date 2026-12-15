-- The permanent owner stays private on Paddock Passes too. A manager or coordinator pass held by the owner showed the
-- name the owner typed on it to every event organiser and Chair (door list, arrivals, team lists, pass checks). That
-- name now reads blank to any other signed-in reader. The owner sees it, and so does whoever holds the pass link
-- (signed out), so the owner's own card is unchanged. The pass still works and is still checked at the door.
create function pass_name_visible(p_user uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
 select auth.uid() is null or is_platform_owner() or not exists(select 1 from platform_owner o where o.user_id=p_user)
$$;
revoke execute on function pass_name_visible(uuid) from public,anon,authenticated;

create or replace function pass_holder(p passes) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
 select case when p.kind='manager' then (select jsonb_build_object('name',case when pass_name_visible(p.user_id) then p.holder_name else '' end,'role','Team Manager')
  where exists(select 1 from event_roles r where r.event_id=p.event_id and r.team_id=p.team_id and r.user_id=p.user_id and r.role='team_manager'))
 when p.kind='coordinator' then (select jsonb_build_object('name',case when pass_name_visible(p.user_id) then p.holder_name else '' end,'role','Coordinator')
  where exists(select 1 from event_roles r where r.event_id=p.event_id and r.user_id=p.user_id and r.role='team_manager' and r.coordinator))
 else (select jsonb_build_object('name',btrim(regexp_replace(coalesce(m->>'name',''),'\s+',' ','g')),'role',btrim(coalesce(m->>'role','')))
  from team_media_details d, jsonb_array_elements(d.members) m where d.event_id=p.event_id and d.team_id=p.team_id and m->>'id'=p.member_id limit 1) end
$$;

create or replace function pass_holders(p_event uuid) returns table(pass_id uuid,name text,role text) language sql stable security definer set search_path = public, pg_temp as $$
 with mem as materialized (select distinct on (d.team_id,m->>'id') d.team_id,m->>'id' id,btrim(regexp_replace(coalesce(m->>'name',''),'\s+',' ','g')) name,btrim(coalesce(m->>'role','')) role
  from team_media_details d cross join lateral jsonb_array_elements(d.members) m where d.event_id=p_event order by d.team_id,m->>'id')
 select p.id,mem.name,mem.role from passes p join mem on mem.team_id=p.team_id and mem.id=p.member_id where p.event_id=p_event and p.kind='student'
 union all
 select p.id,case when pass_name_visible(p.user_id) then p.holder_name else '' end,'Team Manager' from passes p where p.event_id=p_event and p.kind='manager'
  and exists(select 1 from event_roles r where r.event_id=p.event_id and r.team_id=p.team_id and r.user_id=p.user_id and r.role='team_manager')
 union all
 select p.id,case when pass_name_visible(p.user_id) then p.holder_name else '' end,'Coordinator' from passes p where p.event_id=p_event and p.kind='coordinator'
  and exists(select 1 from event_roles r where r.event_id=p.event_id and r.user_id=p.user_id and r.role='team_manager' and r.coordinator)
$$;
