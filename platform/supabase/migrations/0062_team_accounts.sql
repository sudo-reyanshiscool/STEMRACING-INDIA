-- Team member accounts: every student on a team can have their own login.
-- A team manager (or organiser) adds a student by email; the row waits with no user until that address signs in
-- verified, and claiming fills the user in. Nothing here is readable through the table; reads go through functions.

create table team_accounts (
 id uuid primary key default gen_random_uuid(),
 event_id uuid not null,
 team_id uuid not null,
 email text not null check(email=lower(btrim(email)) and char_length(email)<=254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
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
  coalesce((select a.name from team_accounts a where a.event_id=c.event_id and a.team_id=c.team_id and a.user_id=c.submitted_by limit 1),
   (select nullif(btrim(r.display_name),'') from event_roles r where r.event_id=c.event_id and r.team_id=c.team_id and r.user_id=c.submitted_by and r.role='team_manager' limit 1),
   case when exists(select 1 from event_roles r where r.event_id=c.event_id and r.team_id=c.team_id and r.user_id=c.submitted_by and r.role='team_manager') then 'Team manager' else 'Former team member' end)
 from team_concerns c where c.event_id=p_event and (is_chair_or_organiser(p_event) or platform_spectator() or on_team(p_event,c.team_id));
end $$;
revoke execute on function list_team_concerns(uuid),submit_team_concern(uuid,uuid,judging_panel,text),resolve_team_concern(uuid,uuid,text) from public,anon,authenticated;
grant execute on function list_team_concerns(uuid),submit_team_concern(uuid,uuid,judging_panel,text),resolve_team_concern(uuid,uuid,text) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- Managing team accounts. Organisers and the Chair manage every team's accounts and import them from a sheet; a team
-- manager manages their own team's members but not the head student's (manager) account. A team manager or
-- coordinator is held as a team_manager role, or an invitation until the address signs in verified; an address that
-- has already signed in is given the role at once. Audit rows name the team, never an address.

-- Staff for accounts: the event's organisers and Chair. A platform spectator reads, so never manages accounts.
create function team_accounts_staff(ev uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
 select is_chair_or_organiser(ev) and not platform_spectator()
$$;
-- The address holds, or is invited to, team_manager for the team (with or without the coordinator mark).
create function holds_team_manager(ev uuid,t uuid,addr text) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
 select exists(select 1 from event_roles r left join auth.users u on u.id=r.user_id where r.event_id=ev and r.team_id=t and r.role='team_manager'
  and addr in (lower(btrim(r.email)),lower(btrim(u.email))))
 or exists(select 1 from invitations where event_id=ev and team_id=t and role='team_manager' and email=addr)
$$;
-- The address holds, or is invited to, a role other than team_manager at the event.
create function event_staff_address(ev uuid,addr text) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
 select exists(select 1 from event_roles r left join auth.users u on u.id=r.user_id where r.event_id=ev and r.role<>'team_manager'
  and addr in (lower(btrim(r.email)),lower(btrim(u.email))))
 or exists(select 1 from invitations where event_id=ev and role<>'team_manager' and email=addr)
$$;
-- Give the address team_manager for the team, marked or not: its role if it has one, a role if it has signed in, else an invitation.
create function ensure_team_manager(ev uuid,t uuid,addr text,nm text,mark boolean) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid;
begin
 update event_roles r set coordinator=mark from auth.users u where u.id=r.user_id and r.event_id=ev and r.team_id=t and r.role='team_manager'
  and addr in (lower(btrim(r.email)),lower(btrim(u.email))) and r.coordinator<>mark;
 if not exists(select 1 from event_roles r left join auth.users u on u.id=r.user_id where r.event_id=ev and r.team_id=t and r.role='team_manager'
  and addr in (lower(btrim(r.email)),lower(btrim(u.email)))) then
  select id into uid from auth.users where lower(btrim(email))=addr and email_confirmed_at is not null order by id limit 1;
  if uid is null then
   insert into invitations(event_id,email,role,team_id,display_name,coordinator) values(ev,addr,'team_manager',t,nm,mark)
    on conflict(event_id,email,role,panel,team_id) do update set coordinator=excluded.coordinator where invitations.coordinator<>excluded.coordinator;
   return;
  end if;
  insert into event_roles(event_id,user_id,role,team_id,email,display_name,coordinator) values(ev,uid,'team_manager',t,addr,nm,mark)
   on conflict(event_id,user_id,role,panel,team_id) do update set coordinator=excluded.coordinator;
 end if;
 delete from invitations where event_id=ev and team_id=t and role='team_manager' and email=addr;
end $$;
-- Take team_manager for the team away from the address: its role and any invitation.
create function drop_team_manager(ev uuid,t uuid,addr text) returns void language sql security definer set search_path = public, pg_temp as $$
 delete from event_roles r where r.event_id=ev and r.team_id=t and r.role='team_manager'
  and addr in (lower(btrim(r.email)),(select lower(btrim(u.email)) from auth.users u where u.id=r.user_id));
 delete from invitations where event_id=ev and team_id=t and role='team_manager' and email=addr;
$$;
revoke execute on function team_accounts_staff(uuid),holds_team_manager(uuid,uuid,text),event_staff_address(uuid,text),
 ensure_team_manager(uuid,uuid,text,text,boolean),drop_team_manager(uuid,uuid,text) from public,anon,authenticated;

-- Everyone on the team side of one team (or of every team, for staff): coordinators, managers and members.
create function list_team_accounts(p_event uuid,p_team uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
 if not (team_accounts_staff(p_event) or (p_team is not null and manages_team(p_event,p_team) and not platform_spectator())) then
  raise exception 'only event staff or the team''s manager can see its accounts' using errcode='42501';
 end if;
 return (with mgr as (
   select distinct on (team_id,addr) * from (
    select r.team_id,coalesce(lower(btrim(r.email)),lower(btrim(u.email))) addr,lower(btrim(u.email)) alt,r.display_name nm,r.coordinator mark,true signed
     from event_roles r left join auth.users u on u.id=r.user_id where r.event_id=p_event and r.role='team_manager' and (p_team is null or r.team_id=p_team)
    union all select i.team_id,i.email,i.email,i.display_name,i.coordinator,false from invitations i
     where i.event_id=p_event and i.role='team_manager' and (p_team is null or i.team_id=p_team)) m
   where addr is not null order by team_id,addr,signed desc),
  acc as (select a.id,a.team_id,a.name,a.email,a.user_id is not null signed from team_accounts a where a.event_id=p_event and (p_team is null or a.team_id=p_team)),
  people as (
   select null::uuid id,m.team_id,'coordinator' kind,m.nm name,m.addr email,m.signed from mgr m where m.mark
   union all select null,m.team_id,'manager',m.nm,m.addr,m.signed from mgr m
    where not m.mark and not exists(select 1 from acc a where a.team_id=m.team_id and a.email in (m.addr,m.alt))
   union all select a.id,a.team_id,case when exists(select 1 from mgr m where m.team_id=a.team_id and a.email in (m.addr,m.alt)) then 'manager' else 'member' end,
    a.name,a.email,a.signed from acc a)
  select coalesce(jsonb_agg(jsonb_build_object('accountId',p.id,'teamId',p.team_id,'kind',p.kind,'name',p.name,'email',p.email,'signedIn',p.signed)
   order by case when t.number ~ '^[0-9]{1,9}$' then t.number::int end nulls last,t.number,t.id,
    case p.kind when 'coordinator' then 0 when 'manager' then 1 else 2 end,lower(p.name),p.email),'[]'::jsonb)
  from people p join teams t on t.id=p.team_id);
end $$;

-- Add (no account given) or correct one student account. A new address waits to be claimed by its own verified sign-in.
create function save_team_account(p_event uuid,p_team uuid,p_account uuid,p_name text,p_email text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare staff boolean; nm text:=btrim(coalesce(p_name,'')); addr text:=lower(btrim(coalesce(p_email,''))); old team_accounts; other team_accounts; other_no text; result uuid;
begin
 perform 1 from events where id=p_event for update;
 staff:=team_accounts_staff(p_event);
 if not exists(select 1 from teams where id=p_team and event_id=p_event) or not (staff or (manages_team(p_event,p_team) and not platform_spectator())) then
  raise exception 'only event staff or the team''s manager can change its accounts' using errcode='42501';
 end if;
 if p_account is not null then
  select * into old from team_accounts where id=p_account and event_id=p_event and team_id=p_team for update;
  if not found then raise exception 'only event staff or the team''s manager can change its accounts' using errcode='42501'; end if;
  if not staff and holds_team_manager(p_event,p_team,old.email) then
   raise exception 'only event staff can change the team manager''s account' using errcode='42501';
  end if;
 end if;
 if char_length(nm) not between 1 and 100 then raise exception 'enter a name of up to 100 characters' using errcode='22023'; end if;
 if char_length(addr)>254 or addr !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then raise exception 'enter a valid email address' using errcode='22023'; end if;
 if old.id is null and (select count(*) from team_accounts where event_id=p_event and team_id=p_team)>=12 then
  raise exception 'a team has at most 12 student accounts' using errcode='22023';
 end if;
 if old.id is null or old.email<>addr then
  select * into other from team_accounts where event_id=p_event and email=addr;
  if found then
   select number into other_no from teams where id=other.team_id;
   if other.team_id=p_team then raise exception 'This address already has an account on the team.' using errcode='22023'; end if;
   -- Only staff learn where else an address is; a team manager cannot probe other teams or the staff list.
   if not staff then raise exception 'This address cannot be added to the team.' using errcode='22023'; end if;
   raise exception 'This address is already on team %.',other_no using errcode='22023';
  end if;
  if event_staff_address(p_event,addr) then
   if not staff then raise exception 'This address cannot be added to the team.' using errcode='22023'; end if;
   raise exception 'This address is already event staff.' using errcode='22023';
  end if;
  if exists(select 1 from event_roles r left join auth.users u on u.id=r.user_id where r.event_id=p_event and r.team_id=p_team and r.role='team_manager' and r.coordinator
   and addr in (lower(btrim(r.email)),lower(btrim(u.email))))
  or exists(select 1 from invitations where event_id=p_event and team_id=p_team and role='team_manager' and coordinator and email=addr) then
   raise exception 'A coordinator cannot also be a student on the team.' using errcode='22023';
  end if;
 end if;
 if old.id is null then
  insert into team_accounts(event_id,team_id,email,name) values(p_event,p_team,addr,nm) returning id into result;
  perform audit_write(p_event,'add','team_accounts',result::text,jsonb_build_object('team',p_team));
  return result;
 end if;
 -- A new address signs the old one out until the new one claims the account.
 update team_accounts set name=nm,email=addr,user_id=case when email=addr then user_id end where id=old.id;
 -- Staff correcting the head student's address move their team_manager access with it.
 if old.email<>addr and holds_team_manager(p_event,p_team,old.email) then
  perform drop_team_manager(p_event,p_team,old.email);
  perform ensure_team_manager(p_event,p_team,addr,nm,false);
 end if;
 perform audit_write(p_event,'change','team_accounts',old.id::text,jsonb_build_object('team',p_team));
 return old.id;
end $$;

create function remove_team_account(p_account uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare a team_accounts; staff boolean;
begin
 select * into a from team_accounts where id=p_account;
 if found then
  perform 1 from events where id=a.event_id for update;
  select * into a from team_accounts where id=p_account for update;
 end if;
 if a.id is null or not (team_accounts_staff(a.event_id) or (manages_team(a.event_id,a.team_id) and not platform_spectator())) then
  raise exception 'only event staff or the team''s manager can change its accounts' using errcode='42501';
 end if;
 staff:=team_accounts_staff(a.event_id);
 if holds_team_manager(a.event_id,a.team_id,a.email) then
  if not staff then raise exception 'only event staff can change the team manager''s account' using errcode='42501'; end if;
  perform drop_team_manager(a.event_id,a.team_id,a.email);
 end if;
 delete from team_accounts where id=a.id;
 perform audit_write(a.event_id,'remove','team_accounts',a.id::text,jsonb_build_object('team',a.team_id));
end $$;

-- Import a sheet of {row, team, name, email, role}. Every row is checked in one pass and every bad row reported; a dry
-- run writes nothing, and a real run with any bad row raises and writes nothing. Rows already as stored are unchanged.
create function import_team_accounts(p_event uuid,p_rows jsonb,p_dry boolean) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v jsonb; result jsonb; item record; problems int;
begin
 perform 1 from events where id=p_event for update;
 if not team_accounts_staff(p_event) then raise exception 'only event staff can import team accounts' using errcode='42501'; end if;
 if p_rows is null or jsonb_typeof(p_rows)<>'array' then raise exception 'send the rows as a list' using errcode='22023'; end if;
 if jsonb_array_length(p_rows)>2000 then raise exception 'import at most 2000 rows at once' using errcode='22023'; end if;
 with src as (
  select e.ord::int ord,
   case when jsonb_typeof(e.x->'row')='number' and (e.x->>'row')::numeric between 0 and 1000000 then floor((e.x->>'row')::numeric)::int else e.ord::int end rn,
   btrim(case when jsonb_typeof(e.x->'team') in ('string','number') then e.x->>'team' else '' end) team_text,
   btrim(case when jsonb_typeof(e.x->'name')='string' then e.x->>'name' else '' end) name,
   lower(btrim(case when jsonb_typeof(e.x->'email')='string' then e.x->>'email' else '' end)) addr,
   lower(btrim(case when jsonb_typeof(e.x->'role')='string' then e.x->>'role' else '' end)) role
  from jsonb_array_elements(p_rows) with ordinality e(x,ord)),
 tm as (select distinct on (lower(btrim(number))) lower(btrim(number)) k,id,number from teams where event_id=p_event order by lower(btrim(number)),id),
 a as (select s.*,tm.id team_id,tm.number team_no,s.role<>'coordinator' student,
   char_length(s.addr)<=254 and s.addr ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' addr_ok,
   s.role in ('','member','manager','coordinator') role_ok,char_length(s.name) between 1 and 100 name_ok
  from src s left join tm on tm.k=lower(s.team_text)),
 b as (select a.*,team_id is not null and addr_ok and role_ok and name_ok ok from a),
 c as (select b.*,row_number() over (partition by ok,team_id,addr order by ord) dup_n,
   first_value(team_id) over (partition by ok and student,addr order by ord) first_team,
   first_value(team_no) over (partition by ok and student,addr order by ord) first_team_no
  from b),
 -- Who already holds team_manager, and who holds another role, matched on the role's address and its user's.
 role_addr as (select r.team_id,r.role,r.coordinator,lower(btrim(m.addr)) addr from event_roles r left join auth.users u on u.id=r.user_id
   cross join lateral (values(r.email),(u.email)) m(addr) where r.event_id=p_event and m.addr is not null),
 mg as (select team_id,addr,bool_or(coordinator) marked,bool_or(not coordinator) unmarked from (
   select team_id,addr,coordinator from role_addr where role='team_manager'
   union all select team_id,email,coordinator from invitations where event_id=p_event and role='team_manager') m group by 1,2),
 staff as (select addr from role_addr where role<>'team_manager' union select email from invitations where event_id=p_event and role<>'team_manager'),
 d as (select c.*,ex.team_id ex_team,ex_t.number ex_team_no,ex.name ex_name,coalesce(mg.marked,false) marked,coalesce(mg.unmarked,false) unmarked,st.addr is not null is_staff,
   case when c.team_id is null then format('Team %s is not in this event.',team_text)
    when not addr_ok then 'Row has an address that is not an email address.'
    when not role_ok then 'Row has a role that is not member, manager or coordinator.'
    when not name_ok then 'Row needs a name of up to 100 characters.'
    when dup_n>1 then format('This address appears twice for team %s.',team_no)
    when student and first_team<>c.team_id then format('This address is already on team %s.',first_team_no)
    when student and ex.team_id<>c.team_id then format('This address is already on team %s.',ex_t.number) end err1
  from c left join team_accounts ex on ex.event_id=p_event and ex.email=c.addr left join teams ex_t on ex_t.id=ex.team_id
  left join mg on mg.team_id=c.team_id and mg.addr=c.addr left join staff st on st.addr=c.addr),
 -- Students a team would have: its accounts whose address is not in the file for it, and the file's good student rows.
 kept as (select x.team_id,count(*) n from team_accounts x left join (select distinct team_id,addr from d where team_id is not null) f on f.team_id=x.team_id and f.addr=x.email
   where x.event_id=p_event and f.addr is null group by 1),
 e as (select d.*,count(*) filter (where err1 is null and student) over (partition by d.team_id) n_file from d),
 f as (select e.*,coalesce(err1,
   case when student and n_file+coalesce(k.n,0)>12 then format('Team %s would have more than 12 students.',team_no) end,
   case when is_staff then 'This address is already event staff.' end,
   case when (role='coordinator' and ex_team=e.team_id) or (role='' and marked) then 'A coordinator cannot also be a student on the team.' end) err
  from e left join kept k on k.team_id=e.team_id),
 g as (select f.*,
   case when err is not null then null
    when role='coordinator' then case when marked and not unmarked then 'unchanged' when marked or unmarked then 'changed' else 'added' end
    when ex_team is distinct from team_id then 'added'
    when ex_name=name and not (role='member' and (marked or unmarked)) and not (role='manager' and not (unmarked and not marked)) then 'unchanged'
    else 'changed' end outcome,
   err is null and role='member' and (marked or unmarked) demote
  from f)
 select jsonb_agg(jsonb_build_object('ord',ord,'rn',rn,'team_id',team_id,'team_no',team_no,'addr',addr,'name',name,'role',role,'err',err,'outcome',outcome,'demote',demote)) into v from g;
 v:=coalesce(v,'[]');
 select jsonb_build_object('added',count(*) filter (where outcome='added'),'changed',count(*) filter (where outcome='changed'),'unchanged',count(*) filter (where outcome='unchanged'),
  'demoted',coalesce(jsonb_agg(jsonb_build_object('team',team_no,'name',name,'email',addr) order by rn,ord) filter (where demote),'[]'),
  'errors',coalesce(jsonb_agg(jsonb_build_object('row',rn,'message',err) order by rn,ord) filter (where err is not null),'[]')) into result
 from jsonb_to_recordset(v) r(ord int,rn int,team_no text,addr text,name text,err text,outcome text,demote boolean);
 -- Anything but an explicit false is a dry run.
 if p_dry is distinct from false then return result; end if;
 problems:=jsonb_array_length(result->'errors');
 if problems>0 then raise exception 'the sheet has % row(s) with problems; nothing was imported',problems using errcode='22023',detail=(result->'errors')::text; end if;
 insert into team_accounts(event_id,team_id,email,name)
  select p_event,team_id,addr,name from jsonb_to_recordset(v) r(team_id uuid,addr text,name text,role text,outcome text) where role<>'coordinator' and outcome<>'unchanged'
  on conflict(event_id,team_id,email) do update set name=excluded.name where team_accounts.name<>excluded.name;
 delete from event_roles r using jsonb_to_recordset(v) x(team_id uuid,addr text,demote boolean)
  where x.demote and r.event_id=p_event and r.role='team_manager' and r.team_id=x.team_id
  and x.addr in (lower(btrim(r.email)),(select lower(btrim(u.email)) from auth.users u where u.id=r.user_id));
 delete from invitations i using jsonb_to_recordset(v) x(team_id uuid,addr text,demote boolean)
  where x.demote and i.event_id=p_event and i.role='team_manager' and i.team_id=x.team_id and i.email=x.addr;
 for item in select * from jsonb_to_recordset(v) r(team_id uuid,addr text,name text,role text,outcome text) where role in ('manager','coordinator') and outcome<>'unchanged' loop
  perform ensure_team_manager(p_event,item.team_id,item.addr,item.name,item.role='coordinator');
 end loop;
 for item in select distinct team_id from jsonb_to_recordset(v) r(team_id uuid,outcome text) where outcome in ('added','changed') loop
  perform audit_write(p_event,'import','team_accounts',item.team_id::text,jsonb_build_object('team',item.team_id));
 end loop;
 return result;
end $$;
revoke execute on function list_team_accounts(uuid,uuid),save_team_account(uuid,uuid,uuid,text,text),remove_team_account(uuid),import_team_accounts(uuid,jsonb,boolean) from public,anon,authenticated;
grant execute on function list_team_accounts(uuid,uuid),save_team_account(uuid,uuid,uuid,text,text),remove_team_account(uuid),import_team_accounts(uuid,jsonb,boolean) to authenticated;
