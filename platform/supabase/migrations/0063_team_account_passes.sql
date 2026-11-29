-- Team member accounts hold their own Paddock Pass.
-- A student's account is matched to the student pass with the same name on their team, or by hand by the team manager
-- or an organiser. A signed-in student then fetches a link for their own pass, with no team manager in between. A team
-- manager whose account is matched to a student pass carries only that one: their manager pass goes, and its door
-- checks move to the student pass first.
--
-- Lock order. Every path here that touches passes or accounts takes its locks in this order, so no two can wait on each
-- other: (1) the event row (key share; an account change takes it for update), events in ascending id; (2) each team's
-- sync lock, pass_sync_lock, teams in ascending id; (3) only then pass and account rows. Saving a team's details takes
-- the event first too, then fires the full sync, which follows the same order.

-- ---------------------------------------------------------------------------------------------------------------
-- The account's pass. Deleting the pass lets go of it; one pass is held by at most one account.
alter table team_accounts add column pass_id uuid references passes(id) on delete set null;
create unique index team_accounts_pass on team_accounts(pass_id) where pass_id is not null;
-- Set by a hand match or a hand unmatch, which is the last word: matching by name then leaves the account alone. Cleared
-- when the account's name or address changes.
alter table team_accounts add column no_auto_match boolean not null default false;
-- Claiming on sign-in looks up the address's unclaimed accounts on every sign-in and every navigation.
create index team_accounts_unclaimed_email on team_accounts(email) where user_id is null;

-- One team's sync lock (step 2 of the lock order). The only place its key is written.
create function pass_sync_lock(p_team uuid) returns void language sql security definer set search_path = public, pg_temp as $$
 select pg_advisory_xact_lock(hashtext('stem_racing_pass_sync:'||p_team::text))
$$;
-- Whether the team has submitted a non-empty member list, read from the stored size so the portraits are not read.
-- An empty array is stored in at most the size of a bare '[]'; any member makes it larger.
create function team_has_member_list(p_event uuid,p_team uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
 select exists(select 1 from team_media_details where event_id=p_event and team_id=p_team and coalesce(pg_column_size(members),0)>pg_column_size('[]'::jsonb))
$$;

-- Match each of the team's unmatched accounts to the one live, unheld student pass with the same name. A name that two
-- unmatched accounts share, or that two such passes share, is left for the team manager to match by hand, so two
-- students with the same name are never guessed at and never given one pass between them. An account matched or
-- unmatched by hand is never changed here, but still counts when deciding whether a name is shared.
-- An account whose pass is orphaned (its member removed, perhaps re-added under a corrected name and so a new pass)
-- counts as unmatched here, on the Paddock Passes page and in My ID card, so it is never stranded on a pass that is gone.
create function match_team_accounts(p_event uuid,p_team uuid) returns void language sql security definer set search_path = public, pg_temp as $$
 with acc as (select a.id,pass_name_key(a.name) k,a.no_auto_match hand from team_accounts a where a.event_id=p_event and a.team_id=p_team
   and (a.pass_id is null or exists(select 1 from passes o where o.id=a.pass_id and o.orphaned_at is not null))),
 one_acc as (select k,min(id::text)::uuid id from acc group by k having count(*)=1 and not bool_or(hand)),
 free as (select p.id,p.name_key k from passes p where p.event_id=p_event and p.team_id=p_team and p.kind='student' and p.orphaned_at is null and p.name_key<>''
   and not exists(select 1 from team_accounts x where x.pass_id=p.id)),
 one_pass as (select k,min(id::text)::uuid id from free group by k having count(*)=1)
 update team_accounts a set pass_id=op.id from one_acc oa join one_pass op on op.k=oa.k where a.id=oa.id
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- The account half of a sync, run under the caller's locks: match accounts by name, then the team's manager passes.
create function pass_sync_tail(p_event uuid,p_team uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
 perform match_team_accounts(p_event,p_team);
 -- A team manager signed in to an account matched to a live student pass carries that pass alone. Their door checks move
 -- to it first. While the student pass is orphaned (its member gone, perhaps being corrected) they keep, or get back, the manager pass.
 update pass_checks c set pass_id=a.pass_id from passes p join team_accounts a on a.event_id=p.event_id and a.team_id=p.team_id and a.user_id=p.user_id
  join passes s on s.id=a.pass_id and s.orphaned_at is null
  where c.pass_id=p.id and p.event_id=p_event and p.team_id=p_team and p.kind='manager';
 delete from passes p using team_accounts a join passes s on s.id=a.pass_id and s.orphaned_at is null where p.event_id=p_event and p.team_id=p_team and p.kind='manager'
  and a.event_id=p_event and a.team_id=p_team and a.user_id=p.user_id;
 insert into passes(event_id,team_id,kind,user_id) select distinct p_event,p_team,'manager',r.user_id from event_roles r
  where r.event_id=p_event and r.team_id=p_team and r.role='team_manager'
   and not exists(select 1 from team_accounts a join passes s on s.id=a.pass_id and s.orphaned_at is null where a.event_id=p_event and a.team_id=p_team and a.user_id=r.user_id)
  on conflict(event_id,team_id,user_id) where kind='manager' do nothing;
 delete from passes where event_id=p_event and team_id=p_team and kind='manager'
  and user_id not in (select r.user_id from event_roles r where r.event_id=p_event and r.team_id=p_team and r.role='team_manager');
end $$;

-- Brings the team's passes in line with its members, managers and accounts (0060, with the account rules added).
create or replace function pass_sync(p_event uuid,p_team uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare m jsonb; live text[]; hit uuid; h text; nk text;
begin
 -- The event first, as saving a team's details does, so the two can never wait on each other. Then one sync per team at a time.
 perform 1 from events where id=p_event for key share;
 perform pass_sync_lock(p_team);
 select coalesce(array_agg(x->>'id'),'{}') into live from team_media_details d, jsonb_array_elements(d.members) x where d.event_id=p_event and d.team_id=p_team;
 for m in select x from team_media_details d, jsonb_array_elements(d.members) x where d.event_id=p_event and d.team_id=p_team loop
  h:=md5(coalesce(m->>'photoBase64','')); nk:=pass_name_key(m->>'name');
  if exists(select 1 from passes where event_id=p_event and team_id=p_team and kind='student' and member_id=m->>'id') then
   update passes set name_key=nk,source_hash=h,orphaned_at=null where event_id=p_event and team_id=p_team and kind='student' and member_id=m->>'id'
    and (name_key<>nk or source_hash is distinct from h or orphaned_at is not null);
  else
   -- Correcting a member removes and re-adds them under a new id. The same portrait or the same name is the same person,
   -- except that a pass an account holds follows only its name: that account is a person, and a portrait alone could hand it someone else's pass.
   select id into hit from passes x where event_id=p_event and team_id=p_team and kind='student' and not (member_id=any(live))
    and ((source_hash=h and coalesce(m->>'photoBase64','')<>'' and not exists(select 1 from team_accounts a where a.pass_id=x.id)) or (name_key=nk and nk<>''))
    order by (source_hash=h) desc,created_at limit 1;
   if hit is not null then update passes set member_id=m->>'id',name_key=nk,source_hash=h,orphaned_at=null where id=hit;
   else insert into passes(event_id,team_id,kind,member_id,name_key,source_hash) values(p_event,p_team,'student',m->>'id',nk,h); end if;
  end if;
 end loop;
 -- A pass whose member has gone is refused everywhere from this moment. One that reached a phone, has a link out, or is
 -- held by an account is kept for a week: the member may be part-way through being corrected, and comes back under a new id.
 update passes set orphaned_at=clock_timestamp() where event_id=p_event and team_id=p_team and kind='student' and not (member_id=any(live)) and orphaned_at is null;
 delete from passes p where p.event_id=p_event and p.team_id=p_team and p.kind='student' and not (p.member_id=any(live))
  and ((p.holder_secret is null and p.claim_hash is null and not exists(select 1 from team_accounts a where a.pass_id=p.id)) or p.orphaned_at<clock_timestamp()-interval '7 days');
 perform pass_sync_tail(p_event,p_team);
end $$;

-- The light sync: accounts and managers only, without reading the member list. For account changes, sign-in and
-- My ID card; the member list is followed by the full sync, from its own trigger and from the Paddock Passes page.
create function pass_sync_accounts(p_event uuid,p_team uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
 perform 1 from events where id=p_event for key share;
 perform pass_sync_lock(p_team);
 perform pass_sync_tail(p_event,p_team);
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Links. pass_link's token-making, shared with my_pass_link so the two cannot drift apart.
create function pass_issue_link(p passes) returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare token text:=encode(pass_random(),'hex');
begin
 if p.kind='manager' and p.holder_name='' then raise exception 'add the manager''s name to the pass first' using errcode='22023'; end if;
 update passes set claim_hash=sha256(convert_to(token,'utf8')),holder_secret=null,claimed_at=null,link_sent_at=clock_timestamp(),
  resets=resets+case when p.holder_secret is null then 0 else 1 end where id=p.id;
 perform audit_write(p.event_id,'pass_link','passes',p.id::text,null);
 return token;
end $$;
-- A fresh single-use link (0061). Any earlier link stops working, and so does the phone that held the pass.
-- The pass's event is taken (key share) before the pass row, as the file's lock order says, so the link's audit row cannot
-- wait on the event while a member-list save holds the event and waits on this pass.
create or replace function pass_link(p_pass uuid) returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare p passes;
begin
 perform 1 from events where id=(select event_id from passes where id=p_pass) for key share;
 p:=pass_guard(p_pass);
 if p.kind='manager' and p.user_id is distinct from auth.uid() and not pass_staff(p.event_id) then raise exception 'a manager sends their own pass to their own phone' using errcode='42501'; end if;
 return pass_issue_link(p);
end $$;
-- The caller's own pass: the student pass their account holds, or their own manager pass, while it is live.
create function owns_pass(p passes) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
 select p.id is not null and auth.uid() is not null and event_active(p.event_id) and pass_holder(p) is not null
  and case when p.kind='manager' then p.user_id=auth.uid()
   else exists(select 1 from team_accounts a where a.pass_id=p.id and a.event_id=p.event_id and a.team_id=p.team_id and a.user_id=auth.uid()) end
$$;
-- A signed-in student, or team manager, puts their own pass on their phone. An unknown pass reads the same as someone else's.
-- The event before the pass row, as in pass_link.
create function my_pass_link(p_pass uuid) returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare p passes;
begin
 select * into p from passes where id=p_pass;
 if not coalesce(owns_pass(p),false) then raise exception 'this is not your pass' using errcode='42501'; end if;
 perform 1 from events where id=p.event_id for key share;
 select * into p from passes where id=p_pass for update;
 if not coalesce(owns_pass(p),false) then raise exception 'this is not your pass' using errcode='42501'; end if;
 return pass_issue_link(p);
end $$;

-- Opened from the link, with no account (0059). The event before the pass row, as in pass_link: the card's pulse key may
-- be written for the event.
create or replace function claim_pass(p_pass uuid,p_token text) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare p passes;
begin
 perform 1 from events where id=(select event_id from passes where id=p_pass) for key share;
 select * into p from passes where id=p_pass and claim_hash is not null and claim_hash=sha256(convert_to(coalesce(p_token,''),'utf8')) for update;
 if p.id is null or not event_active(p.event_id) or pass_holder(p) is null then raise exception 'pass link not valid' using errcode='42501'; end if;
 update passes set holder_secret=pass_random(),claim_hash=null,claimed_at=clock_timestamp() where id=p.id returning * into p;
 return jsonb_build_object('secret',encode(p.holder_secret,'hex'),'card',pass_card_data(p));
end $$;

-- The caller's passes at the event, and why there are none.
create function my_pass(p_event uuid) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare t uuid; p passes; ps jsonb:='[]'; st text;
begin
 if auth.uid() is null or not event_active(p_event) then return jsonb_build_object('state','none','passes',ps); end if;
 -- Bring a team in line first only when something is waiting there: an account left unmatched on a team with a member
 -- list (it may have been added before anything synced the team; or its pass is orphaned), or a team manager whose manager
 -- pass is missing or should have gone. A student whose account already holds its live pass takes no lock and writes nothing.
 for t in select a.team_id from team_accounts a where a.event_id=p_event and a.user_id=auth.uid() and not a.no_auto_match
   and (a.pass_id is null or exists(select 1 from passes o where o.id=a.pass_id and o.orphaned_at is not null))
   and team_has_member_list(p_event,a.team_id)
  union select r.team_id from event_roles r where r.event_id=p_event and r.user_id=auth.uid() and r.role='team_manager' and r.team_id is not null
   and exists(select 1 from passes x where x.event_id=p_event and x.team_id=r.team_id and x.kind='manager' and x.user_id=auth.uid())
    = exists(select 1 from team_accounts a join passes s on s.id=a.pass_id and s.orphaned_at is null where a.event_id=p_event and a.team_id=r.team_id and a.user_id=auth.uid())
  order by 1 loop
  begin
   perform pass_sync_accounts(p_event,t);
  exception when others then
   raise warning 'passes not brought in line for team %: %',t,sqlerrm;
  end;
 end loop;
 for p in select x.* from passes x join teams tm on tm.id=x.team_id where x.event_id=p_event
  and ((x.kind='manager' and x.user_id=auth.uid()) or (x.kind='student' and x.id in (select a.pass_id from team_accounts a where a.event_id=p_event and a.user_id=auth.uid())))
  order by x.kind='manager',tm.number,x.id loop
  if pass_holder(p) is not null then
   ps:=ps||jsonb_build_array(pass_card_data(p)||jsonb_build_object('status',case when p.holder_secret is not null then 'claimed' when p.claim_hash is not null then 'sent' else 'new' end,
    'claimedAt',p.claimed_at));
  end if;
 end loop;
 st:=case when jsonb_array_length(ps)>0 then 'ready'
  when exists(select 1 from team_accounts a where a.event_id=p_event and a.user_id=auth.uid() and team_has_member_list(p_event,a.team_id)) then 'unmatched'
  when exists(select 1 from team_accounts a where a.event_id=p_event and a.user_id=auth.uid()) then 'no-list'
  else 'none' end;
 return jsonb_build_object('state',st,'passes',ps);
end $$;

-- Match an account to a student pass of its team by hand, or take its pass back (null). Either is the last word:
-- matching by name leaves the account alone afterwards, until its name or address changes.
create function set_team_account_pass(p_account uuid,p_pass uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare a team_accounts;
begin
 select * into a from team_accounts where id=p_account;
 if a.id is null then raise exception 'passes are for the team and event organisers' using errcode='42501'; end if;
 perform pass_team_access(a.event_id,a.team_id);
 -- The file's lock order, so a match cannot race the team's sync.
 perform 1 from events where id=a.event_id for key share;
 perform pass_sync_lock(a.team_id);
 select * into a from team_accounts where id=p_account for update;
 if a.id is null then raise exception 'passes are for the team and event organisers' using errcode='42501'; end if;
 if p_pass is not null and not exists(select 1 from passes p where p.id=p_pass and p.event_id=a.event_id and p.team_id=a.team_id and p.kind='student' and p.orphaned_at is null
  and not exists(select 1 from team_accounts x where x.pass_id=p.id and x.id<>a.id)) then
  raise exception 'choose a student pass of this team that no other account holds' using errcode='22023';
 end if;
 update team_accounts set pass_id=p_pass,no_auto_match=true where id=a.id;
 perform audit_write(a.event_id,'match','team_accounts',a.id::text,jsonb_build_object('team',a.team_id));
 perform pass_sync_accounts(a.event_id,a.team_id);
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- The Paddock Passes page (0061): each pass says which account holds it, and a student pass held by the caller's account is theirs.
create or replace function team_passes(p_event uuid,p_team uuid) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare s jsonb;
begin
 perform pass_team_access(p_event,p_team); perform pass_sync(p_event,p_team);
 s:=pass_schedule(p_event,p_team);
 return jsonb_build_object('now',floor(extract(epoch from clock_timestamp())*1000)::bigint,
  'team',(select jsonb_build_object('id',id,'number',number,'name',name,'school',school) from teams where id=p_team),
  'event',(select jsonb_build_object('id',id,'name',name,'startsOn',starts_on,'days',s->'days') from events where id=p_event),
  'stream',s->'stream','activities',s->'activities','timezone',s->>'timezone','pulseKey',encode(pass_pulse(p_event),'hex'),
  'passes',(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'kind',p.kind,'memberId',p.member_id,'name',x.h->>'name','role',x.h->>'role',
    'status',case when p.holder_secret is not null then 'claimed' when p.claim_hash is not null then 'sent' else 'new' end,
    'claimedAt',p.claimed_at,'linkSentAt',p.link_sent_at,'portrait',case when p.portrait is null then null else pass_b64(p.portrait) end,
    'portraitStale',p.kind='student' and (p.portrait is null or p.portrait_hash is distinct from p.source_hash),'sourceHash',p.source_hash,
    'mine',(p.user_id is not distinct from auth.uid() and p.kind='manager') or (p.kind='student' and ta.user_id is not null and ta.user_id=auth.uid()),
    'accountId',ta.id)
    order by p.kind,coalesce(o.n,0),p.created_at,p.id),'[]')
   from passes p cross join lateral (select pass_holder(p) h) x
   left join team_accounts ta on ta.pass_id=p.id
   left join lateral (select m.ordinality n from team_media_details d, jsonb_array_elements(d.members) with ordinality m where d.event_id=p_event and d.team_id=p_team and m.value->>'id'=p.member_id limit 1) o on true
   where p.event_id=p_event and p.team_id=p_team and x.h is not null));
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Accounts (0062), now bringing passes in line. A pass problem never fails a sign-in, a save or an import: the team's
-- passes are brought in line the next time anything syncs them.

-- Claiming on sign-in. The unclaimed accounts' teams are worked out first, then every lock is taken in the file's order:
-- the events of this address's invitations and of those accounts, then the accounts' teams. Only the accounts of teams
-- worked out here are claimed, so an account added meanwhile waits for the next sign-in rather than being claimed out of
-- order (or on an event this call never locked).
create or replace function claim_event_invitations() returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare n int:=0; inv record; me text; accounts int; evs uuid[]; tms uuid[]; i int;
begin
 select lower(btrim(email)) into me from auth.users where id=auth.uid() and email_confirmed_at is not null;
 if me is null or me='' then return 0; end if;
 select coalesce(array_agg(event_id order by team_id),'{}'),coalesce(array_agg(team_id order by team_id),'{}') into evs,tms
  from (select distinct event_id,team_id from team_accounts where email=me and user_id is null and event_active(event_id)) x;
 perform 1 from events where id in (select event_id from invitations where email=me union select unnest(evs)) order by id for key share;
 for i in 1..coalesce(array_length(tms,1),0) loop perform pass_sync_lock(tms[i]); end loop;
 for inv in select * from invitations where email=me and event_active(event_id) for update loop
  insert into event_roles(event_id,user_id,role,panel,team_id,email,display_name,coordinator)
   values(inv.event_id,auth.uid(),inv.role,inv.panel,inv.team_id,me,inv.display_name,inv.coordinator)
   on conflict(event_id,user_id,role,panel,team_id) do update
    set display_name=case when excluded.display_name<>'' then excluded.display_name else event_roles.display_name end,
     coordinator=event_roles.coordinator or excluded.coordinator;
  if inv.display_name<>'' then update event_roles set display_name=inv.display_name where event_id=inv.event_id and user_id=auth.uid(); end if;
  delete from invitations where id=inv.id; n:=n+1;
 end loop;
 update team_accounts set user_id=auth.uid() where email=me and user_id is null and event_active(event_id) and team_id=any(tms);
 get diagnostics accounts=row_count;
 for i in 1..coalesce(array_length(tms,1),0) loop
  begin
   perform pass_sync_accounts(evs[i],tms[i]);
  exception when others then
   raise warning 'passes not brought in line for team %: %',tms[i],sqlerrm;
  end;
 end loop;
 return n+accounts;
end $$;

-- Everyone on the team side, now with the pass each account holds (none while that pass is orphaned, so the account is
-- offered for matching again). Nobody whose identity is private (the platform owner, a hidden administrator) is listed
-- to anyone but themselves. A team manager reads the addresses of their team's accounts only: the coordinator and the
-- other team managers are listed without one.
create or replace function list_team_accounts(p_event uuid,p_team uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare staff boolean:=team_accounts_staff(p_event);
begin
 if not (staff or (p_team is not null and manages_team(p_event,p_team) and not platform_spectator())) then
  raise exception 'only event staff or the team''s manager can see its accounts' using errcode='42501';
 end if;
 return (with mgr as (
   select distinct on (team_id,addr) * from (
    select r.team_id,coalesce(lower(btrim(r.email)),lower(btrim(u.email))) addr,lower(btrim(u.email)) alt,r.display_name nm,r.coordinator mark,true signed,r.user_id uid
     from event_roles r left join auth.users u on u.id=r.user_id where r.event_id=p_event and r.role='team_manager' and (p_team is null or r.team_id=p_team)
      and (r.user_id=auth.uid() or organiser_identity_visible(r.user_id,coalesce(r.email,u.email)))
    union all select i.team_id,i.email,i.email,i.display_name,i.coordinator,false,null::uuid from invitations i
     where i.event_id=p_event and i.role='team_manager' and (p_team is null or i.team_id=p_team) and organiser_identity_visible(null,i.email)) m
   where addr is not null order by team_id,addr,signed desc),
  acc as (select a.id,a.team_id,a.name,a.email,a.user_id is not null signed,
    case when exists(select 1 from passes o where o.id=a.pass_id and o.orphaned_at is null) then a.pass_id end pass_id
   from team_accounts a where a.event_id=p_event and (p_team is null or a.team_id=p_team)
    and (a.user_id=auth.uid() or organiser_identity_visible(a.user_id,a.email))),
  people as (
   select null::uuid id,m.team_id,'coordinator' kind,m.nm name,m.addr email,m.signed,null::uuid pass_id,m.uid from mgr m where m.mark
   union all select null,m.team_id,'manager',m.nm,m.addr,m.signed,null,m.uid from mgr m
    where not m.mark and not exists(select 1 from acc a where a.team_id=m.team_id and a.email in (m.addr,m.alt))
   union all select a.id,a.team_id,case when exists(select 1 from mgr m where m.team_id=a.team_id and a.email in (m.addr,m.alt)) then 'manager' else 'member' end,
    a.name,a.email,a.signed,a.pass_id,null from acc a)
  select coalesce(jsonb_agg(jsonb_build_object('accountId',p.id,'teamId',p.team_id,'kind',p.kind,'name',p.name,
    'email',case when p.id is null and not staff and p.uid is distinct from auth.uid() then null else p.email end,'signedIn',p.signed,'passId',p.pass_id)
   order by case when t.number ~ '^[0-9]{1,9}$' then t.number::int end nulls last,t.number,t.id,
    case p.kind when 'coordinator' then 0 when 'manager' then 1 else 2 end,lower(p.name),p.email),'[]'::jsonb)
  from people p join teams t on t.id=p.team_id);
end $$;

-- Add or correct one student account. Who may is checked before the event is locked; the team's passes follow.
create or replace function save_team_account(p_event uuid,p_team uuid,p_account uuid,p_name text,p_email text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare staff boolean; nm text:=btrim(coalesce(p_name,'')); addr text:=lower(btrim(coalesce(p_email,''))); old team_accounts; other team_accounts; other_no text; result uuid;
begin
 staff:=team_accounts_staff(p_event);
 if not exists(select 1 from teams where id=p_team and event_id=p_event) or not (staff or (manages_team(p_event,p_team) and not platform_spectator())) then
  raise exception 'only event staff or the team''s manager can change its accounts' using errcode='42501';
 end if;
 perform 1 from events where id=p_event for update;
 perform pass_sync_lock(p_team);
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
   -- Nor do staff learn that a private identity (the platform owner, a hidden administrator) holds a role here.
   if not staff or not organiser_identity_visible((select id from auth.users where lower(btrim(email))=addr order by id limit 1),addr) then
    raise exception 'This address cannot be added to the team.' using errcode='22023';
   end if;
   raise exception 'This address is already event staff.' using errcode='22023';
  end if;
  if exists(select 1 from event_roles r left join auth.users u on u.id=r.user_id where r.event_id=p_event and r.team_id=p_team and r.role='team_manager' and r.coordinator
   and addr in (lower(btrim(r.email)),lower(btrim(u.email))))
  or exists(select 1 from invitations where event_id=p_event and team_id=p_team and role='team_manager' and coordinator and email=addr) then
   raise exception 'A coordinator cannot also be a student on the team.' using errcode='22023';
  end if;
  -- A team manager cannot take over another team manager's address (only staff can undo that); their own they may add.
  if not staff and (exists(select 1 from event_roles r left join auth.users u on u.id=r.user_id where r.event_id=p_event and r.team_id=p_team and r.role='team_manager'
    and r.user_id is distinct from auth.uid() and addr in (lower(btrim(r.email)),lower(btrim(u.email))))
   or exists(select 1 from invitations where event_id=p_event and team_id=p_team and role='team_manager' and email=addr
    and email is distinct from (select lower(btrim(email)) from auth.users where id=auth.uid()))) then
   raise exception 'This address cannot be added to the team.' using errcode='22023';
  end if;
 end if;
 if old.id is null then
  insert into team_accounts(event_id,team_id,email,name) values(p_event,p_team,addr,nm) returning id into result;
  perform audit_write(p_event,'add','team_accounts',result::text,jsonb_build_object('team',p_team));
 else
  -- A new address signs the old one out until the new one claims the account.
  -- A new name or address is matched by name again, whatever was done by hand before.
  update team_accounts set name=nm,email=addr,user_id=case when email=addr then user_id end,
   no_auto_match=no_auto_match and name=nm and email=addr where id=old.id;
  -- Staff correcting the head student's address move their team_manager access with it.
  if old.email<>addr and holds_team_manager(p_event,p_team,old.email) then
   perform drop_team_manager(p_event,p_team,old.email);
   perform ensure_team_manager(p_event,p_team,addr,nm,false);
  end if;
  perform audit_write(p_event,'change','team_accounts',old.id::text,jsonb_build_object('team',p_team));
  result:=old.id;
 end if;
 begin
  perform pass_sync_accounts(p_event,p_team);
 exception when others then
  raise warning 'passes not brought in line for team %: %',p_team,sqlerrm;
 end;
 return result;
end $$;

-- Who may is checked before the event is locked.
create or replace function remove_team_account(p_account uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare a team_accounts; staff boolean;
begin
 select * into a from team_accounts where id=p_account;
 if a.id is null or not (team_accounts_staff(a.event_id) or (manages_team(a.event_id,a.team_id) and not platform_spectator())) then
  raise exception 'only event staff or the team''s manager can change its accounts' using errcode='42501';
 end if;
 perform 1 from events where id=a.event_id for update;
 perform pass_sync_lock(a.team_id);
 select * into a from team_accounts where id=p_account for update;
 if a.id is null then raise exception 'only event staff or the team''s manager can change its accounts' using errcode='42501'; end if;
 staff:=team_accounts_staff(a.event_id);
 if holds_team_manager(a.event_id,a.team_id,a.email) then
  if not staff then raise exception 'only event staff can change the team manager''s account' using errcode='42501'; end if;
  perform drop_team_manager(a.event_id,a.team_id,a.email);
 end if;
 delete from team_accounts where id=a.id;
 perform audit_write(a.event_id,'remove','team_accounts',a.id::text,jsonb_build_object('team',a.team_id));
end $$;

-- Import a sheet (0062). Who may is checked before the event is locked; each team the import changed has its passes brought in line.
create or replace function import_team_accounts(p_event uuid,p_rows jsonb,p_dry boolean) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v jsonb; result jsonb; item record; problems int;
begin
 if not team_accounts_staff(p_event) then raise exception 'only event staff can import team accounts' using errcode='42501'; end if;
 perform 1 from events where id=p_event for update;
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
   case when is_staff then case when organiser_identity_visible((select u.id from auth.users u where lower(btrim(u.email))=e.addr order by u.id limit 1),e.addr)
    then 'This address is already event staff.' else 'This address cannot be added to the team.' end end,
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
 -- The sheet's teams' sync locks, in ascending team id, before any account row is written.
 for item in select distinct team_id from jsonb_to_recordset(v) r(team_id uuid) where team_id is not null order by team_id loop
  perform pass_sync_lock(item.team_id);
 end loop;
 -- A new name is matched by name again, whatever was done by hand before.
 insert into team_accounts(event_id,team_id,email,name)
  select p_event,team_id,addr,name from jsonb_to_recordset(v) r(team_id uuid,addr text,name text,role text,outcome text) where role<>'coordinator' and outcome<>'unchanged'
  on conflict(event_id,team_id,email) do update set name=excluded.name,no_auto_match=false where team_accounts.name<>excluded.name;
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
  begin
   perform pass_sync_accounts(p_event,item.team_id);
  exception when others then
   raise warning 'passes not brought in line for team %: %',item.team_id,sqlerrm;
  end;
 end loop;
 return result;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Team feedback (0062): a sender whose identity is private (the platform owner, a hidden administrator) reads as the
-- generic "Team manager", never by name.
create or replace function list_team_concerns(p_event uuid)
returns table (id uuid, "eventId" uuid, "teamId" uuid, panel judging_panel, message text, status text, response text, "createdAt" timestamptz, "sentBy" text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
 if not exists(select 1 from events where events.id=p_event and deleted_at is null)
 or not (is_chair_or_organiser(p_event) or platform_spectator() or team_side(p_event)) then
  raise exception 'feedback unavailable' using errcode='42501';
 end if;
 return query select c.id,c.event_id,c.team_id,c.panel,c.message,c.status,c.response,c.created_at,
  case when not organiser_identity_visible(c.submitted_by,(select u.email from auth.users u where u.id=c.submitted_by)) then 'Team manager' else
  coalesce((select a.name from team_accounts a where a.event_id=c.event_id and a.team_id=c.team_id and a.user_id=c.submitted_by limit 1),
   (select nullif(btrim(r.display_name),'') from event_roles r where r.event_id=c.event_id and r.team_id=c.team_id and r.user_id=c.submitted_by and r.role='team_manager' limit 1),
   case when exists(select 1 from event_roles r where r.event_id=c.event_id and r.team_id=c.team_id and r.user_id=c.submitted_by and r.role='team_manager') then 'Team manager' else 'Former team member' end) end
 from team_concerns c where c.event_id=p_event and (is_chair_or_organiser(p_event) or platform_spectator() or on_team(p_event,c.team_id));
end $$;

-- Team photographs (0062): who approved one is told to event staff only, never to the team side.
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
    p.media_consent, p.uploaded_at, p.processed_at, p.approved_at,
    case when is_chair_or_organiser(p_event) or platform_spectator() then p.approved_by end, p.correction_notes,
    p.original_content is not null as "hasOriginal",
    p.processed_content is not null as "hasProcessed",
    p.approved_content is not null as "hasApproved"
  from team_photos p
  where p.event_id = p_event
    and (is_chair_or_organiser(p_event) or platform_spectator() or on_team(p_event, p.team_id));
end $$;

-- ---------------------------------------------------------------------------------------------------------------
revoke execute on function pass_sync_lock(uuid),team_has_member_list(uuid,uuid),pass_sync_tail(uuid,uuid),pass_sync_accounts(uuid,uuid),
 match_team_accounts(uuid,uuid),pass_sync(uuid,uuid),pass_issue_link(passes),pass_link(uuid),owns_pass(passes),my_pass_link(uuid),my_pass(uuid),claim_pass(uuid,text),
 set_team_account_pass(uuid,uuid),team_passes(uuid,uuid),claim_event_invitations(),list_team_accounts(uuid,uuid),save_team_account(uuid,uuid,uuid,text,text),
 remove_team_account(uuid),import_team_accounts(uuid,jsonb,boolean),list_team_concerns(uuid),list_team_photos(uuid) from public,anon,authenticated;
grant execute on function pass_link(uuid),my_pass_link(uuid),my_pass(uuid),set_team_account_pass(uuid,uuid),team_passes(uuid,uuid),list_team_accounts(uuid,uuid),
 save_team_account(uuid,uuid,uuid,text,text),remove_team_account(uuid),import_team_accounts(uuid,jsonb,boolean),list_team_concerns(uuid),list_team_photos(uuid) to authenticated;
-- The student's phone has no account (0059).
grant execute on function claim_pass(uuid,text) to anon,authenticated;
