-- Team drivers: each team nominates one of its members (from the member portraits in team media) as its driver.
-- The team's manager, the Organiser or the Chair sets it. Event staff (Organiser, Chair, read-only spectator) see every
-- team's driver and download the driver portraits. Nothing here is readable through the table; reads go through functions.

create table team_drivers (
 event_id uuid not null,
 team_id uuid not null,
 member_id text not null check(member_id ~ '^[A-Za-z0-9_-]{1,100}$'),
 -- The name when nominated, so a driver later removed from the member list can still be named as removed.
 member_name text not null check(char_length(member_name) between 1 and 100),
 nominated_by uuid not null default auth.uid(),
 nominated_at timestamptz not null default clock_timestamp(),
 primary key(event_id,team_id),
 foreign key(team_id,event_id) references teams(id,event_id) on delete cascade
);
alter table team_drivers enable row level security;
revoke all on team_drivers from public,anon,authenticated;
create trigger spectator_read_only before insert or update or delete on team_drivers for each row execute function spectator_write_guard();

-- The nominated member as the team's media currently lists them, or a "removed" marker when they are no longer listed.
create function driver_entry(p_event uuid,p_team uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
 select case when d.member_id is null then null
  when m is null then jsonb_build_object('memberId',d.member_id,'name',d.member_name,'role','','hasPortrait',false,'removed',true,'nominatedAt',d.nominated_at)
  else jsonb_build_object('memberId',d.member_id,'name',m->>'name','role',m->>'role','hasPortrait',coalesce(m->>'photoBase64','')<>'','removed',false,'nominatedAt',d.nominated_at) end
 from (select 1) one
 left join team_drivers d on d.event_id=p_event and d.team_id=p_team
 left join lateral (select x from team_media_details t cross join lateral jsonb_array_elements(t.members) x
  where t.event_id=p_event and t.team_id=p_team and x->>'id'=d.member_id limit 1) mm(m) on true
$$;
revoke execute on function driver_entry(uuid,uuid) from public,anon,authenticated;

-- Event staff only: the Organiser, the Chair and the read-only platform spectator.
create function drivers_staff(p_event uuid) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
 if auth.uid() is null or not event_active(p_event) or not (is_chair_or_organiser(p_event) or platform_spectator()) then
  raise exception 'only event staff may see every team''s driver' using errcode='42501'; end if;
end $$;
revoke execute on function drivers_staff(uuid) from public,anon,authenticated;

-- Anyone who may read the team's media: its own team, or event staff.
create function team_driver(p_event uuid,p_team uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
 perform media_access(p_event,p_team,false);
 return driver_entry(p_event,p_team);
end $$;
revoke execute on function team_driver(uuid,uuid) from public,anon,authenticated;
grant execute on function team_driver(uuid,uuid) to authenticated;

-- The team's manager, the Organiser or the Chair. A null member clears the nomination.
create function set_team_driver(p_event uuid,p_team uuid,p_member text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare m jsonb;
begin
 perform 1 from events where id=p_event for update;
 perform media_access(p_event,p_team,true);
 if p_member is null then
  delete from team_drivers where event_id=p_event and team_id=p_team;
  return null;
 end if;
 select x into m from team_media_details t cross join lateral jsonb_array_elements(t.members) x
  where t.event_id=p_event and t.team_id=p_team and x->>'id'=p_member limit 1;
 if m is null then raise exception 'choose a driver from your team members' using errcode='22023'; end if;
 insert into team_drivers(event_id,team_id,member_id,member_name) values(p_event,p_team,p_member,m->>'name')
 on conflict(event_id,team_id) do update set member_id=excluded.member_id,member_name=excluded.member_name,nominated_by=auth.uid(),nominated_at=clock_timestamp();
 return driver_entry(p_event,p_team);
end $$;
revoke execute on function set_team_driver(uuid,uuid,text) from public,anon,authenticated;
grant execute on function set_team_driver(uuid,uuid,text) to authenticated;

-- Every team at the event with its driver, or null where none is nominated.
create function list_event_drivers(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
 perform drivers_staff(p_event);
 return coalesce((select jsonb_agg(jsonb_build_object('teamId',t.id,'number',t.number,'name',t.name,'school',coalesce(t.school,''),'driver',driver_entry(p_event,t.id)) order by t.number,t.id)
  from teams t where t.event_id=p_event),'[]'::jsonb);
end $$;
revoke execute on function list_event_drivers(uuid) from public,anon,authenticated;
grant execute on function list_event_drivers(uuid) to authenticated;

-- The nominated driver's portrait, for event staff.
create function download_driver_portrait(p_event uuid,p_team uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare d team_drivers; m jsonb;
begin
 perform drivers_staff(p_event);
 select * into d from team_drivers where event_id=p_event and team_id=p_team;
 if d.member_id is null then raise exception 'no driver nominated' using errcode='P0002'; end if;
 select x into m from team_media_details t cross join lateral jsonb_array_elements(t.members) x
  where t.event_id=p_event and t.team_id=p_team and x->>'id'=d.member_id limit 1;
 if m is null or coalesce(m->>'photoBase64','')='' then raise exception 'driver portrait unavailable' using errcode='P0002'; end if;
 return jsonb_build_object('teamId',p_team,'memberId',d.member_id,'name',m->>'name','fileName',m->>'fileName','mime',m->>'photoMime','base64',m->>'photoBase64');
end $$;
revoke execute on function download_driver_portrait(uuid,uuid) from public,anon,authenticated;
grant execute on function download_driver_portrait(uuid,uuid) to authenticated;
alter function download_driver_portrait(uuid,uuid) set statement_timeout = '30s';
