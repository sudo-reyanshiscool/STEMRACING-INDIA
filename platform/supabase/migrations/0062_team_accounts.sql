-- Team member accounts: every student on a team can have their own login.
-- A team manager (or organiser) adds a student by email; the row waits with no user until that address signs in
-- verified, and claiming fills the user in. Nothing here is readable through the table; reads go through functions.

create table team_accounts (
 id uuid primary key default gen_random_uuid(),
 event_id uuid not null,
 team_id uuid not null,
 email text not null check(email=lower(btrim(email)) and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
 name text not null check(name=btrim(name) and char_length(name) between 1 and 100),
 user_id uuid references auth.users(id) on delete set null,
 created_by uuid not null default auth.uid(),
 created_at timestamptz not null default now(),
 constraint team_accounts_team_event foreign key(team_id,event_id) references teams(id,event_id) on delete cascade,
 constraint team_accounts_team_email unique(event_id,team_id,email),
 -- One team per student per event.
 constraint team_accounts_event_email unique(event_id,email)
);
create index team_accounts_event_user on team_accounts(event_id,user_id);
create index team_accounts_event_team on team_accounts(event_id,team_id);
alter table team_accounts enable row level security;
revoke all on team_accounts from public,anon,authenticated;

-- A coordinator is a team manager who looks after several teams for a school.
alter table event_roles add column coordinator boolean not null default false,
 add constraint roles_coordinator check(not coordinator or role='team_manager');
alter table invitations add column coordinator boolean not null default false,
 add constraint inv_coordinator check(not coordinator or role='team_manager');

-- On a team: its manager, or a signed-in student on it, while the event is active.
create function on_team(ev uuid,t uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
 select manages_team(ev,t) or (event_active(ev) and exists(select 1 from team_accounts where event_id=ev and team_id=t and user_id=auth.uid()))
$$;
-- On the team side of an event: a team manager there, or a student with an account there.
create function team_side(ev uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
 select event_active(ev) and (exists(select 1 from event_roles where event_id=ev and user_id=auth.uid() and role='team_manager')
  or exists(select 1 from team_accounts where event_id=ev and user_id=auth.uid()))
$$;
create function my_team_memberships(p_event uuid) returns table("teamId" uuid,name text)
language sql stable security definer set search_path = public, pg_temp as $$
 select a.team_id,a.name from team_accounts a where a.event_id=p_event and a.user_id=auth.uid() and event_active(p_event)
$$;

create or replace function is_member(ev uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
 select event_active(ev) and (platform_manager() or platform_spectator() or exists(select 1 from event_roles where event_id=ev and user_id=auth.uid())
  or exists(select 1 from team_accounts where event_id=ev and user_id=auth.uid()))
$$;

create or replace function effective_event_roles(p_event uuid) returns setof event_roles
language sql stable security definer set search_path = public, pg_temp as $$
 select r.* from event_roles r where r.event_id=p_event and r.user_id=auth.uid() and event_active(p_event)
 union all
 select md5(p_event::text||auth.uid()::text||v.role::text)::uuid,p_event,auth.uid(),v.role,null::judging_panel,null::uuid,u.email,''::text,false
 from (values('organiser'::app_role),('chair'::app_role)) v(role),auth.users u
 where u.id=auth.uid() and has_role(p_event,v.role)
 and not exists(select 1 from event_roles r where r.event_id=p_event and r.user_id=auth.uid() and r.role=v.role)
$$;

create or replace function claim_event_invitations() returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare n int:=0; inv record; me text; accounts int;
begin
 select lower(btrim(email)) into me from auth.users where id=auth.uid() and email_confirmed_at is not null;
 if me is null or me='' then return 0; end if;
 for inv in select * from invitations where email=me and event_active(event_id) for update loop
  insert into event_roles(event_id,user_id,role,panel,team_id,email,display_name,coordinator)
   values(inv.event_id,auth.uid(),inv.role,inv.panel,inv.team_id,me,inv.display_name,inv.coordinator)
   on conflict(event_id,user_id,role,panel,team_id) do update
    set display_name=case when excluded.display_name<>'' then excluded.display_name else event_roles.display_name end,
     coordinator=event_roles.coordinator or excluded.coordinator;
  if inv.display_name<>'' then update event_roles set display_name=inv.display_name where event_id=inv.event_id and user_id=auth.uid(); end if;
  delete from invitations where id=inv.id; n:=n+1;
 end loop;
 update team_accounts set user_id=auth.uid() where email=me and user_id is null and event_active(event_id);
 get diagnostics accounts=row_count;
 return n+accounts;
end $$;

revoke execute on function on_team(uuid,uuid),team_side(uuid),my_team_memberships(uuid) from public,anon,authenticated;
grant execute on function on_team(uuid,uuid),team_side(uuid),my_team_memberships(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- What a member reads: what their team manager reads, for their own team only. Each object below is its latest
-- definition with only the "manages this team" test widened to "on this team" (and the bare manager test to
-- "on the team side"). Every write keeps its manager test, so members are refused uploads, branding and passes.

-- Policies: the event's teams, and the released scorecards, penalties and inspections of their team.
-- scorecard_scores and scorecard_feedback defer to the scorecards policy, so they follow it unchanged.
-- teams_select also serves signed-out visitors, so on_team is callable by anon like manages_team (false without a user).
grant execute on function on_team(uuid,uuid) to anon;
drop policy teams_select on teams;
create policy teams_select on teams for select to anon, authenticated
  using (event_released(event_id) or sees_all_teams(event_id) or on_team(event_id, id));
drop policy cards_select on scorecards;
create policy cards_select on scorecards for select to authenticated using (
 judge_id=auth.uid() or is_chair_or_organiser(event_id) or leads_panel(event_id,panel)
 or (status='submitted' and (
   (panel='scrutineering' and specification_visible(event_id))
   or (event_released(event_id) and on_team(event_id,team_id))
 ))
);
drop policy penalties_select on penalties;
create policy penalties_select on penalties for select to authenticated
  using (is_chair_or_organiser(event_id) or (event_released(event_id) and on_team(event_id, team_id)));
drop policy inspections_select on technical_inspections;
create policy inspections_select on technical_inspections for select to authenticated using (
  inspector_id = auth.uid()
  or is_chair_or_organiser(event_id)
  or (status = 'submitted' and (
    specification_visible(event_id)
    or (event_released(event_id) and on_team(event_id, team_id))
  ))
);

-- Released results (0011).
create or replace function released_results(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare s ranking_snapshots; visible_rows jsonb;
begin
 if auth.uid() is null or not event_released(p_event) then return null; end if;
 if not team_side(p_event) then return null; end if;
 select * into s from ranking_snapshots where event_id=p_event and released order by created_at desc,id desc limit 1;
 if not found then return null; end if;
 select coalesce(jsonb_agg(r order by ord),'[]') into visible_rows from jsonb_array_elements(s.rows) with ordinality as item(r,ord)
   where on_team(p_event,(r->>'teamId')::uuid);
 return jsonb_build_object('id',s.id,'event_id',s.event_id,'created_at',s.created_at,'ruleset_id',s.ruleset_id,'input_hash',s.input_hash,'rows',visible_rows,'released',true);
end $$;
revoke execute on function released_results(uuid) from public,anon,authenticated;
grant execute on function released_results(uuid) to authenticated;

-- Penalties and submissions (0037; submission_state_without_email is 0037's submission_state, renamed in 0038).
create or replace function list_event_penalties(p_event uuid)
returns table(id text,event_id uuid,team_id uuid,points numeric,reason text)
language sql stable security definer set search_path = public, pg_temp as $$
 select * from all_event_penalties(p_event) where event_active(p_event) and (is_chair_or_organiser(p_event) or platform_spectator() or (on_team(p_event,team_id) and (event_released(p_event) or id like 'submission:%')))
$$;
create or replace function submission_state_without_email(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
 if not event_active(p_event) or not (is_chair_or_organiser(p_event) or platform_spectator() or team_side(p_event)) then raise exception 'submissions unavailable' using errcode='42501'; end if;
 return jsonb_build_object('revision',coalesce((select revision from submission_settings where event_id=p_event),0),
 'rules',coalesce((select rules from submission_settings where event_id=p_event),'[{"kind":"design_portfolio","deadline":null,"pointsPerHour":5},{"kind":"enterprise_portfolio","deadline":null,"pointsPerHour":5},{"kind":"project_portfolio","deadline":null,"pointsPerHour":5}]'::jsonb),
 'rows',(select coalesce(jsonb_agg(jsonb_build_object('teamId',team_id,'kind',kind,'submittedAt',submitted_at,'deadline',deadline,'points',points,'status',status)),'[]') from portfolio_submission_rows(p_event) where is_chair_or_organiser(p_event) or platform_spectator() or on_team(p_event,team_id)));
end $$;
revoke execute on function list_event_penalties(uuid),submission_state_without_email(uuid) from public,anon,authenticated;
grant execute on function list_event_penalties(uuid) to authenticated;

-- The team's published schedule (0040).
create or replace function my_schedule(p_event uuid) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare s event_schedules;result jsonb:='[]';t record;items jsonb;stream text;
begin
 if not event_active(p_event) or not team_side(p_event) then raise exception 'team account required' using errcode='42501'; end if;
 select * into s from event_schedules where event_id=p_event;
 for t in select id from teams where event_id=p_event and on_team(p_event,id) loop
  stream:=null;items:='[]';
  if s.published is not null then
   select st->>'name' into stream from jsonb_array_elements(s.published->'streams') st join jsonb_array_elements(s.published->'allocations') x on st->>'id'=x->>'streamId' where x->>'teamId'=t.id::text;
   select coalesce(jsonb_agg(a||jsonb_build_object('teamIds',case when a->>'scope'='teams' then jsonb_build_array(t.id) else '[]'::jsonb end,'resourceNames',(select coalesce(jsonb_agg(r->>'name'),'[]') from jsonb_array_elements(s.published->'resources') r where a->'resourceIds' @> jsonb_build_array(r->>'id'))) order by (a->>'start')::timestamptz,a->>'id'),'[]') into items from jsonb_array_elements(s.published->'activities') a where t.id=any(schedule_activity_teams(p_event,s.published,a)) and not (a->>'kind'='judging' and schedule_team_exempt(s.published,t.id,a->>'panel'));
  end if;
  result:=result||jsonb_build_array(jsonb_build_object('teamId',t.id,'stream',stream,'activities',items));
 end loop;
 return jsonb_build_object('timezone',coalesce(s.published->>'timezone','Asia/Kolkata'),'publishedAt',s.published_at,'teams',result);
end $$;
revoke execute on function my_schedule(uuid) from public,anon,authenticated;
grant execute on function my_schedule(uuid) to authenticated;

-- Team files (0036). list_team_files keeps its is_member gate and filters through this.
create or replace function reads_team_file(p_event uuid,p_team uuid,p_kind text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
 select event_active(p_event) and (is_chair_or_organiser(p_event) or platform_spectator() or on_team(p_event,p_team) or
 (not is_conflicted(p_event,p_team) and not exists(select 1 from judge_exemptions where event_id=p_event and team_id=p_team and judge_id=auth.uid()) and case when p_kind='logo' then is_member(p_event) and sees_all_teams(p_event)
 else judge_can_score(p_event,case p_kind when 'design_portfolio' then 'design_engineering'::judging_panel when 'enterprise_portfolio' then 'enterprise'::judging_panel else 'project_management'::judging_panel end,p_team)
 or leads_panel(p_event,case p_kind when 'design_portfolio' then 'design_engineering'::judging_panel when 'enterprise_portfolio' then 'enterprise'::judging_panel else 'project_management'::judging_panel end) end))
$$;
revoke execute on function reads_team_file(uuid,uuid,text) from public,anon,authenticated;

-- Team media (0044): reading is for anyone on the team; writing stays with the manager and staff.
create or replace function media_access(p_event uuid,p_team uuid,p_write boolean default false) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
 if auth.uid() is null or not event_active(p_event) or not exists(select 1 from teams where id=p_team and event_id=p_event)
 or not (is_chair_or_organiser(p_event) or (not p_write and platform_spectator()) or case when p_write then manages_team(p_event,p_team) else on_team(p_event,p_team) end)
 or (p_write and platform_spectator()) then raise exception 'only your team or event staff may access media' using errcode='42501'; end if;
 if p_write and event_released(p_event) then raise exception 'results released' using errcode='55000'; end if;
end $$;
revoke execute on function media_access(uuid,uuid,boolean) from public,anon,authenticated;

-- Team branding (0052) reads through media_access, which now lets members read; branding stays with the manager.
create or replace function team_branding_profile(p_event uuid,p_team uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare s jsonb; a jsonb:='[]'; members jsonb:='[]'; missing jsonb:='[]'; f jsonb; m jsonb;k text;field text;label text;p team_photos;r jsonb;
begin
 perform media_access(p_event,p_team,false);
 if not (is_chair_or_organiser(p_event) or platform_spectator() or manages_team(p_event,p_team)) then raise exception 'only your team or event staff may access media' using errcode='42501'; end if;
 s:=get_compulsory_assets(p_event,p_team);
 for k,field,label in select * from (values
 ('team_logo','teamLogo','Team logo'),('car_render_fl','carRenderFL','Car render · front-left'),
 ('car_render_fr','carRenderFR','Car render · front-right'),('car_model_3d','carModel3D','3D car model'),('model_materials','modelMaterials','Materials and textures')) v(k,f,l) loop
  f:=s->field;
  if f is not null and f<>'null'::jsonb then a:=a||jsonb_build_array(f||jsonb_build_object('key',k,'label',label,'width',f->'width','height',f->'height'));
  else missing:=missing||jsonb_build_array(k);end if;
 end loop;
 select * into p from team_photos where event_id=p_event and team_id=p_team;
 if p.original_content is not null then
  a:=a||jsonb_build_array(jsonb_build_object('key','official_photo_original','label','Official team photograph · original','name',p.original_name,'mime',p.original_mime,'size',octet_length(p.original_content),'revision',p.revision,'updatedAt',p.uploaded_at,'width',p.original_width,'height',p.original_height));
 else missing:=missing||'"official_photo"'::jsonb;end if;
 if p.approval_status='approved' and p.approved_content is not null then
  a:=a||jsonb_build_array(jsonb_build_object('key','official_photo_approved','label','Team cutout · approved for broadcast','name','team-approved.png','mime','image/png','size',octet_length(p.approved_content),'revision',p.revision,'updatedAt',p.approved_at,'width',p.approved_width,'height',p.approved_height));
 end if;
 if s->'teamColours' is null or s->'teamColours'='null'::jsonb then missing:=missing||'"team_colours"'::jsonb;end if;
 for m in select value from jsonb_array_elements(s->'memberPortraits') loop
  k:='portrait:'||(m->>'id');
  members:=members||jsonb_build_array(jsonb_build_object('id',m->>'id','name',m->>'name','role',m->>'role','assetKey',k));
  a:=a||jsonb_build_array(jsonb_build_object('key',k,'label','Portrait · '||(m->>'name'),'name',m->>'fileName','mime',m->>'photoMime','size',octet_length(decode(m->>'photoBase64','base64')),'revision',s->'revision','updatedAt',m->>'updatedAt','width',null,'height',null));
 end loop;
 if jsonb_array_length(members)=0 then missing:=missing||'"member_portraits"'::jsonb;end if;
 f:=s->'schoolLogo';
 if f is not null and f<>'null'::jsonb then a:=a||jsonb_build_array(f||jsonb_build_object('key','school_logo','label','School logo','width',f->'width','height',f->'height'));
 else missing:=missing||'"school_logo"'::jsonb;end if;
 if coalesce(s->>'schoolName','')='' then missing:=missing||'"school_name"'::jsonb;end if;
 select jsonb_build_object('schemaVersion',1,'eventId',e.id,'eventName',e.name,'competitionLevel',e.competition_level,
 'team',jsonb_build_object('id',t.id,'eventId',t.event_id,'number',t.number,'name',t.name,'school',coalesce(t.school,'')),
 'colours',s->'teamColours','members',members,'assets',a,'missing',missing,'completedCount',10-jsonb_array_length(missing),'totalCount',10)
 into r from events e join teams t on t.event_id=e.id where e.id=p_event and t.id=p_team;
 return r||jsonb_build_object('version',md5(r::text||coalesce(p.version::text,'')||coalesce((s->>'revision'),'')));
end $$;
-- Replacing a function drops its per-function settings; restore the bounded timeout.
revoke execute on function team_branding_profile(uuid,uuid) from public,anon,authenticated;
grant execute on function team_branding_profile(uuid,uuid) to authenticated;
alter function team_branding_profile(uuid,uuid) set statement_timeout = '30s';

-- Team photographs (0044, 0041): the read paths only.
-- What is_member meant before team accounts (0035): holds a role at the event, or is a platform manager or spectator.
-- Used where is_member opened another team's data, so a student alone does not get it; a real role keeps its access.
create function holds_event_role(ev uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
 select event_active(ev) and (platform_manager() or platform_spectator() or exists(select 1 from event_roles where event_id=ev and user_id=auth.uid()))
$$;
revoke execute on function holds_event_role(uuid) from public,anon,authenticated;
create or replace function reads_team_photo(p_event uuid,p_team uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
 select auth.uid() is not null and event_active(p_event) and (is_chair_or_organiser(p_event) or platform_spectator() or on_team(p_event,p_team))
$$;
create or replace function list_team_photos(p_event uuid)
returns table(
  id uuid,
  "eventId" uuid,
  "teamId" uuid,
  revision integer,
  version integer,
  "originalName" text,
  "originalMime" text,
  "originalSize" integer,
  "originalWidth" integer,
  "originalHeight" integer,
  "originalPath" text,
  "processedPath" text,
  "processedSize" integer,
  "processedWidth" integer,
  "processedHeight" integer,
  "approvedPath" text,
  "approvedSize" integer,
  "approvedWidth" integer,
  "approvedHeight" integer,
  "processingStatus" text,
  "approvalStatus" text,
  "processingError" text,
  "retryCount" integer,
  "mediaConsent" boolean,
  "uploadedAt" timestamptz,
  "processedAt" timestamptz,
  "approvedAt" timestamptz,
  "approvedBy" uuid,
  "correctionNotes" text,
  "hasOriginal" boolean,
  "hasProcessed" boolean,
  "hasApproved" boolean
)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not event_active(p_event) then raise exception 'event inactive' using errcode='42501'; end if;
  if not (is_chair_or_organiser(p_event) or platform_spectator() or team_side(p_event)) then
    raise exception 'media assets unavailable' using errcode='42501';
  end if;

  return query
  select
    p.id, p.event_id, p.team_id, p.revision, p.version,
    p.original_name, p.original_mime, p.original_size, p.original_width, p.original_height,
    p.original_path, p.processed_path, p.processed_size, p.processed_width, p.processed_height,
    p.approved_path, p.approved_size, p.approved_width, p.approved_height,
    p.processing_status, p.approval_status, p.processing_error, p.retry_count,
    p.media_consent, p.uploaded_at, p.processed_at, p.approved_at, p.approved_by, p.correction_notes,
    p.original_content is not null as "hasOriginal",
    p.processed_content is not null as "hasProcessed",
    p.approved_content is not null as "hasApproved"
  from team_photos p
  where p.event_id = p_event
    and (is_chair_or_organiser(p_event) or platform_spectator() or on_team(p_event, p.team_id));
end $$;
create or replace function download_team_photo(p_event uuid, p_team uuid, p_which text)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  p team_photos;
  cnt bytea;
  mime text;
  name text;
  size integer;
  w integer;
  h integer;
begin
  if not event_active(p_event) then raise exception 'event inactive' using errcode='42501'; end if;
  select * into p from team_photos where event_id = p_event and team_id = p_team;
  if p.id is null then raise exception 'photo not found' using errcode='42501'; end if;

  if p_which = 'original' then
    if not (is_chair_or_organiser(p_event) or on_team(p_event, p_team)) then
      raise exception 'only event staff or your team may access the original photograph' using errcode='42501';
    end if;
    cnt := p.original_content;
    mime := p.original_mime;
    name := p.original_name;
    size := p.original_size;
    w := p.original_width;
    h := p.original_height;
  elsif p_which = 'processed' then
    if not (is_chair_or_organiser(p_event) or platform_spectator() or on_team(p_event, p_team)) then
      raise exception 'access denied' using errcode='42501';
    end if;
    if p.processed_content is null then raise exception 'processed cutout not ready' using errcode='42501'; end if;
    cnt := p.processed_content;
    mime := 'image/png';
    name := replace(p.original_name, substring(p.original_name from '\.[^.]+$'), '') || '-cutout.png';
    size := p.processed_size;
    w := p.processed_width;
    h := p.processed_height;
  elsif p_which = 'approved' then
    if not (is_chair_or_organiser(p_event) or platform_spectator() or on_team(p_event, p_team) or holds_event_role(p_event) or event_released(p_event)) then
      raise exception 'access denied' using errcode='42501';
    end if;
    if p.approved_content is null or p.approval_status <> 'approved' then
      raise exception 'approved photo unavailable' using errcode='42501';
    end if;
    cnt := p.approved_content;
    mime := 'image/png';
    name := replace(p.original_name, substring(p.original_name from '\.[^.]+$'), '') || '-approved.png';
    size := p.approved_size;
    w := p.approved_width;
    h := p.approved_height;
  else
    raise exception 'invalid photo target' using errcode='22023';
  end if;

  return jsonb_build_object(
    'teamId', p_team,
    'which', p_which,
    'mime', mime,
    'name', name,
    'size', coalesce(size, octet_length(cnt)),
    'width', w,
    'height', h,
    'base64', replace(encode(cnt, 'base64'), E'\n', '')
  );
end $$;
revoke execute on function reads_team_photo(uuid,uuid),list_team_photos(uuid),download_team_photo(uuid,uuid,text) from public,anon,authenticated;
grant execute on function list_team_photos(uuid),download_team_photo(uuid,uuid,text) to authenticated;
alter function download_team_photo(uuid,uuid,text) set statement_timeout = '45s';

-- Team feedback (0025, 0036). Several people on a team may now send it, so each concern names its sender.
create or replace function submit_team_concern(p_event uuid,p_team uuid,p_panel judging_panel,p_message text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
 if not exists(select 1 from events where id=p_event and deleted_at is null)
 or not on_team(p_event,p_team) then
  raise exception 'only your team may submit feedback' using errcode='42501';
 end if;
 if not exists(select 1 from teams where id=p_team and event_id=p_event) or p_message is null or length(btrim(p_message)) not between 1 and 4000 or p_panel is null then
  raise exception 'invalid feedback' using errcode='22023';
 end if;
 insert into team_concerns(event_id,team_id,submitted_by,panel,message) values(p_event,p_team,auth.uid(),p_panel,btrim(p_message));
end $$;
drop function list_team_concerns(uuid);
create function list_team_concerns(p_event uuid)
returns table (id uuid, "eventId" uuid, "teamId" uuid, panel judging_panel, message text, status text, response text, "createdAt" timestamptz, "sentBy" text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
 if not exists(select 1 from events where events.id=p_event and deleted_at is null)
 or not (is_chair_or_organiser(p_event) or platform_spectator() or team_side(p_event)) then
  raise exception 'feedback unavailable' using errcode='42501';
 end if;
 return query select c.id,c.event_id,c.team_id,c.panel,c.message,c.status,c.response,c.created_at,
  coalesce((select a.name from team_accounts a where a.event_id=c.event_id and a.team_id=c.team_id and a.user_id=c.submitted_by),
   (select nullif(btrim(r.display_name),'') from event_roles r where r.event_id=c.event_id and r.team_id=c.team_id and r.user_id=c.submitted_by and r.role='team_manager' limit 1),
   'Team manager')
 from team_concerns c where c.event_id=p_event and (is_chair_or_organiser(p_event) or platform_spectator() or on_team(p_event,c.team_id));
end $$;
revoke execute on function list_team_concerns(uuid),submit_team_concern(uuid,uuid,judging_panel,text),resolve_team_concern(uuid,uuid,text) from public,anon,authenticated;
grant execute on function list_team_concerns(uuid),submit_team_concern(uuid,uuid,judging_panel,text),resolve_team_concern(uuid,uuid,text) to authenticated;
