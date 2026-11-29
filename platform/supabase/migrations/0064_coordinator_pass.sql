-- A coordinator holds one Paddock Pass across their teams.
-- A coordinator is a team manager whose team_manager role carries the coordinator mark (0062), usually for several
-- teams of a school. Until now each of those roles gave a separate manager pass per team. A coordinator now has one
-- pass per event, belonging to no one team: kind 'coordinator', with no team. It reads 'Coordinator', its card lists
-- every team they coordinate, and only they and the event's organisers and Chair can manage it. The name rule of a
-- manager pass applies unchanged: until named it cannot be shown or sent.
--
-- Lock order (0063), with the coordinator pass's place in it: (1) the event row (key share), events in ascending id;
-- (2) each team's sync lock, pass_sync_lock, teams in ascending id; (2b) the event's coordinator lock,
-- pass_coordinator_lock, events in ascending id; (3) only then pass and account rows.
-- A coordinator pass spans teams, so it cannot sit under any one team's lock: it has its own, one per event, and a
-- transaction takes it only after every team lock it will take, and only when coordinator work is pending (a pass to
-- create or remove, or a manager pass to fold into it or out of it), decided under the team's lock and re-checked by
-- every statement under the coordinator lock. A sync, page load, sign-in or import with nothing to change for a
-- coordinator never takes it, so a coordinated event's teams still sync side by side. A transaction that brings several teams in line
-- (My ID card, a sign-in, an import) therefore takes all their team locks first; one that spans events (a sign-in)
-- takes the coordinator locks it may need, in ascending event id, before writing anything. Under the coordinator lock
-- the only rows written without their team's lock are the coordinator pass and its door checks; a team's own rows
-- (its student and manager passes, its accounts) are written only under that team's lock, so a sync may write them
-- before it takes the coordinator lock without anyone waiting the other way. Managing the pass itself (link, reset,
-- show, name, portrait) and the door take the event and then the pass row alone, as for any pass.
--
-- Known residual inversions, left as they are: a statement that cascades over several role rows at once can take team
-- locks out of this order. Deleting an auth user removes their role rows across events in one statement, and each row's
-- pass_follow_roles trigger takes its event and team in the order the rows are deleted, not ascending; deleting a team
-- while its passes sync can meet a sync that holds the team lock and waits on the team's rows. Either can deadlock with
-- a concurrent sync. Postgres then aborts one side, which can simply be retried; nothing is left half-written.

-- ---------------------------------------------------------------------------------------------------------------
-- The coordinator's pass: no team, the coordinator's account, one per person per event.
alter table passes alter column team_id drop not null,
 drop constraint passes_kind_check, add constraint passes_kind_check check(kind in ('student','manager','coordinator')),
 drop constraint passes_check1, add constraint passes_user_check check((kind in ('manager','coordinator'))=(user_id is not null)),
 add constraint passes_team_check check((kind='coordinator')=(team_id is null));
create unique index passes_coordinator on passes(event_id,user_id) where kind='coordinator';

-- The event's coordinator lock (step 2b of the lock order). The only place its key is written.
create function pass_coordinator_lock(p_event uuid) returns void language sql security definer set search_path = public, pg_temp as $$
 select pg_advisory_xact_lock(hashtext('stem_racing_pass_coordinator:'||p_event::text))
$$;

-- The teams a person coordinates at the event, in team-number order.
create function pass_coordinator_teams(p_event uuid,p_user uuid) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'number',t.number,'name',t.name,'school',t.school)
   order by case when t.number ~ '^[0-9]{1,9}$' then t.number::int end nulls last,t.number,t.id),'[]')
 from teams t where t.event_id=p_event
  and exists(select 1 from event_roles r where r.event_id=p_event and r.team_id=t.id and r.user_id=p_user and r.role='team_manager' and r.coordinator)
$$;
-- Whether a team's sync has coordinator work: a marked team manager with no coordinator pass, or still with a manager
-- pass for this team; or a team manager of this team who holds a coordinator pass but no longer has the mark anywhere.
-- Asked under the team's lock, where its own marks cannot change (pass_follow_roles takes that lock too).
create function pass_coordinator_work(p_event uuid,p_team uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
 select exists(select 1 from event_roles r where r.event_id=p_event and r.team_id=p_team and r.role='team_manager' and (
  (r.coordinator and (not exists(select 1 from passes k where k.event_id=p_event and k.kind='coordinator' and k.user_id=r.user_id)
    or exists(select 1 from passes m where m.event_id=p_event and m.team_id=p_team and m.kind='manager' and m.user_id=r.user_id)))
  or (not r.coordinator and exists(select 1 from passes k where k.event_id=p_event and k.kind='coordinator' and k.user_id=r.user_id)
    and not exists(select 1 from event_roles x where x.event_id=p_event and x.user_id=r.user_id and x.role='team_manager' and x.coordinator))))
$$;
-- What a coordinator's card shows for "team": the team itself when there is one, else the first team's school (and others).
create function pass_coordinator_team(ts jsonb) returns jsonb language sql immutable set search_path = public, pg_temp as $$
 select case when jsonb_array_length(ts)=1 then (ts->0)-'id'
  else jsonb_build_object('number',null,'school','','name',btrim(coalesce(ts->0->>'school','')
   ||case when exists(select 1 from jsonb_array_elements(ts) x where x->>'school' is distinct from ts->0->>'school') then ' and others' else '' end)) end
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- Who holds a pass (0060). A coordinator's pass is good while they hold the mark on at least one team.
create or replace function pass_holder(p passes) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
 select case when p.kind='manager' then (select jsonb_build_object('name',p.holder_name,'role','Team Manager')
  where exists(select 1 from event_roles r where r.event_id=p.event_id and r.team_id=p.team_id and r.user_id=p.user_id and r.role='team_manager'))
 when p.kind='coordinator' then (select jsonb_build_object('name',p.holder_name,'role','Coordinator')
  where exists(select 1 from event_roles r where r.event_id=p.event_id and r.user_id=p.user_id and r.role='team_manager' and r.coordinator))
 else (select jsonb_build_object('name',btrim(regexp_replace(coalesce(m->>'name',''),'\s+',' ','g')),'role',btrim(coalesce(m->>'role','')))
  from team_media_details d, jsonb_array_elements(d.members) m where d.event_id=p.event_id and d.team_id=p.team_id and m->>'id'=p.member_id limit 1) end
$$;
create or replace function pass_holders(p_event uuid) returns table(pass_id uuid,name text,role text) language sql stable security definer set search_path = public, pg_temp as $$
 with mem as materialized (select distinct on (d.team_id,m->>'id') d.team_id,m->>'id' id,btrim(regexp_replace(coalesce(m->>'name',''),'\s+',' ','g')) name,btrim(coalesce(m->>'role','')) role
  from team_media_details d cross join lateral jsonb_array_elements(d.members) m where d.event_id=p_event order by d.team_id,m->>'id')
 select p.id,mem.name,mem.role from passes p join mem on mem.team_id=p.team_id and mem.id=p.member_id where p.event_id=p_event and p.kind='student'
 union all
 select p.id,p.holder_name,'Team Manager' from passes p where p.event_id=p_event and p.kind='manager'
  and exists(select 1 from event_roles r where r.event_id=p.event_id and r.team_id=p.team_id and r.user_id=p.user_id and r.role='team_manager')
 union all
 select p.id,p.holder_name,'Coordinator' from passes p where p.event_id=p_event and p.kind='coordinator'
  and exists(select 1 from event_roles r where r.event_id=p.event_id and r.user_id=p.user_id and r.role='team_manager' and r.coordinator)
$$;

-- The pass, for someone allowed to manage it (0059). The event first, then the row, as the lock order says. A coordinator's
-- pass belongs to no one team: only its holder and the event's organisers and Chair manage it, never a team's manager.
create or replace function pass_guard(p_pass uuid) returns passes language plpgsql security definer set search_path = public, pg_temp as $$
declare p passes;
begin
 perform 1 from events where id=(select event_id from passes where id=p_pass) for key share;
 select * into p from passes where id=p_pass for update;
 if p.id is null then raise exception 'passes are for the team and event organisers' using errcode='42501'; end if;
 if p.kind='coordinator' then
  if auth.uid() is null or not event_active(p.event_id)
   or not (pass_staff(p.event_id) or (p.user_id=auth.uid() and not platform_spectator() and pass_holder(p) is not null)) then
   raise exception 'passes are for the team and event organisers' using errcode='42501';
  end if;
 else
  perform pass_team_access(p.event_id,p.team_id);
 end if;
 return p;
end $$;
-- The caller's own pass (0063): a coordinator's own, like a manager's.
create or replace function owns_pass(p passes) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
 select p.id is not null and auth.uid() is not null and event_active(p.event_id) and pass_holder(p) is not null
  and case when p.kind in ('manager','coordinator') then p.user_id=auth.uid()
   else exists(select 1 from team_accounts a where a.pass_id=p.id and a.event_id=p.event_id and a.team_id=p.team_id and a.user_id=auth.uid()) end
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- Keeping it in line. The coordinator pass exists while its person holds the mark on at least one team at the event.
-- Run under the coordinator lock; the caller holds any team locks it needs already.
create function coordinator_pass_sync(p_event uuid,p_user uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
 perform 1 from events where id=p_event for key share;
 perform pass_coordinator_lock(p_event);
 if exists(select 1 from event_roles r where r.event_id=p_event and r.user_id=p_user and r.role='team_manager' and r.coordinator) then
  insert into passes(event_id,kind,user_id) values(p_event,'coordinator',p_user) on conflict(event_id,user_id) where kind='coordinator' do nothing;
 else
  delete from passes where event_id=p_event and kind='coordinator' and user_id=p_user;
 end if;
end $$;

-- The account half of a sync (0063), with coordinators. A team manager with the mark has no pass for this team: its door
-- checks (and its name and portrait, when the coordinator pass has none) go to their coordinator pass, and it goes.
-- When the mark has gone from every team, that comes back the other way into their pass for this team.
create or replace function pass_sync_tail(p_event uuid,p_team uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare u uuid; coord boolean;
begin
 perform match_team_accounts(p_event,p_team);
 -- Coordinator work pending on this team: the coordinator lock (step 2b), after this team's. Each statement below
 -- re-checks under it, as another team's sync may have made or removed the pass meanwhile.
 coord:=pass_coordinator_work(p_event,p_team);
 if coord then
  perform pass_coordinator_lock(p_event);
  for u in select distinct r.user_id from event_roles r where r.event_id=p_event and r.team_id=p_team and r.role='team_manager' and r.coordinator order by 1 loop
   perform coordinator_pass_sync(p_event,u);
  end loop;
  update passes k set holder_name=case when k.holder_name='' then p.holder_name else k.holder_name end,portrait=coalesce(k.portrait,p.portrait)
   from passes p join event_roles r on r.event_id=p.event_id and r.team_id=p.team_id and r.user_id=p.user_id and r.role='team_manager' and r.coordinator
   where p.event_id=p_event and p.team_id=p_team and p.kind='manager' and k.event_id=p_event and k.kind='coordinator' and k.user_id=p.user_id
    and ((k.holder_name='' and p.holder_name<>'') or (k.portrait is null and p.portrait is not null));
  update pass_checks c set pass_id=k.id from passes p join passes k on k.event_id=p.event_id and k.kind='coordinator' and k.user_id=p.user_id
   join event_roles r on r.event_id=p.event_id and r.team_id=p.team_id and r.user_id=p.user_id and r.role='team_manager' and r.coordinator
   where c.pass_id=p.id and p.event_id=p_event and p.team_id=p_team and p.kind='manager';
  delete from passes p using event_roles r where p.event_id=p_event and p.team_id=p_team and p.kind='manager'
   and r.event_id=p_event and r.team_id=p_team and r.user_id=p.user_id and r.role='team_manager' and r.coordinator;
 end if;
 -- A team manager signed in to an account matched to a live student pass carries that pass alone. Their door checks move
 -- to it first. While the student pass is orphaned (its member gone, perhaps being corrected) they keep, or get back, the manager pass.
 update pass_checks c set pass_id=a.pass_id from passes p join team_accounts a on a.event_id=p.event_id and a.team_id=p.team_id and a.user_id=p.user_id
  join passes s on s.id=a.pass_id and s.orphaned_at is null
  where c.pass_id=p.id and p.event_id=p_event and p.team_id=p_team and p.kind='manager';
 delete from passes p using team_accounts a join passes s on s.id=a.pass_id and s.orphaned_at is null where p.event_id=p_event and p.team_id=p_team and p.kind='manager'
  and a.event_id=p_event and a.team_id=p_team and a.user_id=p.user_id;
 insert into passes(event_id,team_id,kind,user_id) select distinct p_event,p_team,'manager',r.user_id from event_roles r
  where r.event_id=p_event and r.team_id=p_team and r.role='team_manager' and not r.coordinator
   and not exists(select 1 from team_accounts a join passes s on s.id=a.pass_id and s.orphaned_at is null where a.event_id=p_event and a.team_id=p_team and a.user_id=r.user_id)
  on conflict(event_id,team_id,user_id) where kind='manager' do nothing;
 delete from passes where event_id=p_event and team_id=p_team and kind='manager'
  and user_id not in (select r.user_id from event_roles r where r.event_id=p_event and r.team_id=p_team and r.role='team_manager');
 if coord then
  -- A team manager of this team whose mark has gone from every team: back into their pass for this team, then the coordinator pass goes.
  update passes p set holder_name=case when p.holder_name='' then k.holder_name else p.holder_name end,portrait=coalesce(p.portrait,k.portrait)
   from passes k where k.event_id=p_event and k.kind='coordinator' and p.event_id=p_event and p.team_id=p_team and p.kind='manager' and p.user_id=k.user_id
    and not exists(select 1 from event_roles r where r.event_id=p_event and r.user_id=k.user_id and r.role='team_manager' and r.coordinator)
    and ((p.holder_name='' and k.holder_name<>'') or (p.portrait is null and k.portrait is not null));
  update pass_checks c set pass_id=p.id from passes k join passes p on p.event_id=k.event_id and p.team_id=p_team and p.kind='manager' and p.user_id=k.user_id
   where c.pass_id=k.id and k.event_id=p_event and k.kind='coordinator'
    and not exists(select 1 from event_roles r where r.event_id=p_event and r.user_id=k.user_id and r.role='team_manager' and r.coordinator);
  for u in select k.user_id from passes k where k.event_id=p_event and k.kind='coordinator'
    and exists(select 1 from event_roles r where r.event_id=p_event and r.team_id=p_team and r.user_id=k.user_id and r.role='team_manager')
    and not exists(select 1 from event_roles r where r.event_id=p_event and r.user_id=k.user_id and r.role='team_manager' and r.coordinator) order by 1 loop
   perform coordinator_pass_sync(p_event,u);
  end loop;
 end if;
end $$;

-- A team manager who is removed loses their pass, and whatever they were showing on the team's behalf stops with them
-- (0060). Now also: a coordinator's mark set or cleared, or a coordinator removed from a team, brings their passes in
-- line there and then. A change of display name alone does nothing. The event and the team are taken first, as the
-- team's rows are written here; a pass problem never fails the role change.
create or replace function pass_follow_roles() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare kept boolean;
begin
 if tg_op='UPDATE' and (new.event_id,new.user_id,new.role,new.team_id,new.coordinator) is not distinct from (old.event_id,old.user_id,old.role,old.team_id,old.coordinator) then
  return null;
 end if;
 if old.role<>'team_manager' or old.team_id is null then return null; end if;
 perform 1 from events where id=old.event_id for key share;
 perform pass_sync_lock(old.team_id);
 kept:=exists(select 1 from event_roles r where r.event_id=old.event_id and r.team_id=old.team_id and r.user_id=old.user_id and r.role='team_manager');
 if not kept then
  update passes set claim_hash=null,holder_secret=null,presenter_secret=null,claimed_at=null,link_sent_at=null
   where event_id=old.event_id and team_id=old.team_id and kind='manager' and user_id=old.user_id;
  update passes set presenter_secret=null where event_id=old.event_id and team_id=old.team_id and kind='student' and presenter_secret is not null;
 end if;
 if old.coordinator or (tg_op='UPDATE' and new.coordinator) then
  begin
   if kept then perform pass_sync_accounts(old.event_id,old.team_id); end if;
   perform coordinator_pass_sync(old.event_id,old.user_id);
  exception when others then
   raise warning 'passes not brought in line for team %: %',old.team_id,sqlerrm;
  end;
 end if;
 return null;
end $$;

-- The caller's passes at the event, and why there are none (0063), with their coordinator pass. Every lock is taken
-- first: the event, then the teams to bring in line in ascending id, so the coordinator lock any of them takes comes after them all.
create or replace function my_pass(p_event uuid) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare t uuid; tms uuid[]; coord boolean; p passes; ps jsonb:='[]'; st text;
begin
 if auth.uid() is null or not event_active(p_event) then return jsonb_build_object('state','none','passes',ps); end if;
 -- Bring a team in line first only when something is waiting there: an account left unmatched on a team with a member
 -- list (it may have been added before anything synced the team; or its pass is orphaned), a team manager whose manager
 -- pass is missing or should have gone, or a coordinator who still has a manager pass for a team they coordinate. A student
 -- whose account already holds its live pass takes no lock and writes nothing.
 select coalesce(array_agg(x order by x),'{}') into tms from (
  select a.team_id x from team_accounts a where a.event_id=p_event and a.user_id=auth.uid() and not a.no_auto_match
   and (a.pass_id is null or exists(select 1 from passes o where o.id=a.pass_id and o.orphaned_at is not null))
   and team_has_member_list(p_event,a.team_id)
  union select r.team_id from event_roles r where r.event_id=p_event and r.user_id=auth.uid() and r.role='team_manager' and r.team_id is not null
   and case when r.coordinator then exists(select 1 from passes x where x.event_id=p_event and x.team_id=r.team_id and x.kind='manager' and x.user_id=auth.uid())
    else exists(select 1 from passes x where x.event_id=p_event and x.team_id=r.team_id and x.kind='manager' and x.user_id=auth.uid())
     = exists(select 1 from team_accounts a join passes s on s.id=a.pass_id and s.orphaned_at is null where a.event_id=p_event and a.team_id=r.team_id and a.user_id=auth.uid()) end) q;
 -- Their coordinator pass is missing, or should have gone.
 coord:=exists(select 1 from event_roles r where r.event_id=p_event and r.user_id=auth.uid() and r.role='team_manager' and r.coordinator)
  <> exists(select 1 from passes x where x.event_id=p_event and x.kind='coordinator' and x.user_id=auth.uid());
 if cardinality(tms)>0 or coord then perform 1 from events where id=p_event for key share; end if;
 foreach t in array tms loop perform pass_sync_lock(t); end loop;
 foreach t in array tms loop
  begin
   perform pass_sync_accounts(p_event,t);
  exception when others then
   raise warning 'passes not brought in line for team %: %',t,sqlerrm;
  end;
 end loop;
 if coord then
  begin
   perform coordinator_pass_sync(p_event,auth.uid());
  exception when others then
   raise warning 'coordinator pass not brought in line: %',sqlerrm;
  end;
 end if;
 for p in select x.* from passes x left join teams tm on tm.id=x.team_id where x.event_id=p_event
  and ((x.kind in ('manager','coordinator') and x.user_id=auth.uid()) or (x.kind='student' and x.id in (select a.pass_id from team_accounts a where a.event_id=p_event and a.user_id=auth.uid())))
  order by case x.kind when 'student' then 0 when 'manager' then 1 else 2 end,tm.number,x.id loop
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

-- Claiming on sign-in (0063), with coordinators. The teams are worked out first: the unclaimed accounts' teams, and the
-- teams of the address's team_manager invitations (a coordinator's mark that changes there brings that team in line).
-- Then every lock, in the file's order: the events, those teams, and the coordinator lock of each event where there is
-- coordinator work: an invitation of this address carrying the mark, a mark of theirs without its pass, or coordinator
-- work on one of their account teams. A student signing in with none of these takes no coordinator lock. Only the
-- accounts of teams worked out here are claimed. Last, the coordinator pass at each event where the address holds the
-- mark and has no pass yet.
create or replace function claim_event_invitations() returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare n int:=0; inv record; me text; accounts int; evs uuid[]; tms uuid[]; evts uuid[]; locks uuid[]; i int; x uuid;
begin
 select lower(btrim(email)) into me from auth.users where id=auth.uid() and email_confirmed_at is not null;
 if me is null or me='' then return 0; end if;
 select coalesce(array_agg(event_id order by team_id),'{}'),coalesce(array_agg(team_id order by team_id),'{}') into evs,tms
  from (select distinct event_id,team_id from team_accounts where email=me and user_id is null and event_active(event_id)) q;
 select coalesce(array_agg(distinct y order by y),'{}') into locks from (select unnest(tms) y
  union select team_id from invitations where email=me and role='team_manager' and team_id is not null and event_active(event_id)) q;
 select coalesce(array_agg(distinct y order by y),'{}') into evts from (select event_id y from invitations where email=me union select unnest(evs)) q;
 perform 1 from events where id=any(evts) order by id for key share;
 foreach x in array locks loop perform pass_sync_lock(x); end loop;
 for x in select y from unnest(evts) y where event_active(y) and (exists(select 1 from invitations v where v.event_id=y and v.email=me and v.coordinator)
   or (exists(select 1 from event_roles r where r.event_id=y and r.user_id=auth.uid() and r.role='team_manager' and r.coordinator)
    and not exists(select 1 from passes k where k.event_id=y and k.kind='coordinator' and k.user_id=auth.uid()))
   or exists(select 1 from unnest(evs,tms) a(e,t) where a.e=y and pass_coordinator_work(a.e,a.t))) order by y loop
  perform pass_coordinator_lock(x);
 end loop;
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
 for x in select distinct r.event_id from event_roles r where r.user_id=auth.uid() and r.role='team_manager' and r.coordinator and r.event_id=any(evts) and event_active(r.event_id)
   and not exists(select 1 from passes k where k.event_id=r.event_id and k.kind='coordinator' and k.user_id=auth.uid()) order by 1 loop
  begin
   perform coordinator_pass_sync(x,auth.uid());
  exception when others then
   raise warning 'coordinator pass not brought in line for event %: %',x,sqlerrm;
  end;
 end loop;
 return n+accounts;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- The card (0059). A coordinator's lists every team they coordinate; with one team it is that team's card, stream and
-- all, and with several it names the school and carries every team's activities, each with its team number.
create or replace function pass_card_data(p passes) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare h jsonb:=pass_holder(p); s jsonb; ts jsonb;
begin
 if p.kind<>'coordinator' then
  s:=pass_schedule(p.event_id,p.team_id);
  return jsonb_build_object('passId',p.id,'kind',p.kind,'name',h->>'name','role',h->>'role',
   'team',(select jsonb_build_object('number',number,'name',name,'school',school) from teams where id=p.team_id),
   'event',(select jsonb_build_object('id',id,'name',name,'startsOn',starts_on,'days',s->'days') from events where id=p.event_id),
   'stream',s->'stream','activities',s->'activities','timezone',s->>'timezone',
   'portrait',case when p.portrait is null then null else pass_b64(p.portrait) end,
   'pulseKey',encode(pass_pulse(p.event_id),'hex'),'now',floor(extract(epoch from clock_timestamp())*1000)::bigint);
 end if;
 ts:=pass_coordinator_teams(p.event_id,p.user_id);
 s:=pass_schedule(p.event_id,case when jsonb_array_length(ts)=1 then (ts->0->>'id')::uuid end);
 return jsonb_build_object('passId',p.id,'kind',p.kind,'name',h->>'name','role',h->>'role','team',pass_coordinator_team(ts),'teams',ts,
  'event',(select jsonb_build_object('id',id,'name',name,'startsOn',starts_on,'days',s->'days') from events where id=p.event_id),
  'stream',s->'stream',
  'activities',(select coalesce(jsonb_agg(a.v||jsonb_build_object('teamNumber',t.v->>'number') order by (a.v->>'start')::timestamptz,t.o,a.o),'[]')
   from jsonb_array_elements(ts) with ordinality t(v,o) cross join lateral jsonb_array_elements(pass_schedule(p.event_id,(t.v->>'id')::uuid)->'activities') with ordinality a(v,o)),
  'timezone',s->>'timezone',
  'portrait',case when p.portrait is null then null else pass_b64(p.portrait) end,
  'pulseKey',encode(pass_pulse(p.event_id),'hex'),'now',floor(extract(epoch from clock_timestamp())*1000)::bigint);
end $$;

-- The Paddock Passes page (0063). A coordinator's pass is listed with each team they coordinate, but only for them
-- (as theirs) and for the event's organisers and Chair: a team's own managers neither see it nor act on it. Its row
-- carries its own card's team, teams, stream and activities (pass_card_data, without the portrait and keys the row
-- has already or does not need), as the page's team is only one of hers. Student and manager rows are as before.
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
    'mine',(p.user_id is not distinct from auth.uid() and p.kind in ('manager','coordinator')) or (p.kind='student' and ta.user_id is not null and ta.user_id=auth.uid()),
    'accountId',ta.id)
    ||case when p.kind='coordinator' then jsonb_build_object('card',pass_card_data(p)-'portrait'-'pulseKey'-'now') else '{}'::jsonb end
    order by p.kind,coalesce(o.n,0),p.created_at,p.id),'[]')
   from passes p cross join lateral (select pass_holder(p) h) x
   left join team_accounts ta on ta.pass_id=p.id
   left join lateral (select m.ordinality n from team_media_details d, jsonb_array_elements(d.members) with ordinality m where d.event_id=p_event and d.team_id=p_team and m.value->>'id'=p.member_id limit 1) o on true
   where p.event_id=p_event and x.h is not null and (p.team_id=p_team
    or (p.kind='coordinator' and p.team_id is null and (p.user_id=auth.uid() or pass_staff(p_event))
     and exists(select 1 from event_roles r where r.event_id=p_event and r.team_id=p_team and r.user_id=p.user_id and r.role='team_manager' and r.coordinator)))));
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Naming, sending and showing. A coordinator names their own pass with set_manager_pass_name (0059), and until it has
-- a name it is neither sent nor shown (0061/0063), as for a manager.
create or replace function set_manager_pass_name(p_pass uuid,p_name text) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare p passes; n text:=btrim(regexp_replace(coalesce(p_name,''),'\s+',' ','g'));
begin
 p:=pass_guard(p_pass);
 if p.kind not in ('manager','coordinator') or char_length(n) not between 1 and 100 then
  raise exception 'enter the %''s name, up to 100 characters',case when p.kind='coordinator' then 'coordinator' else 'manager' end using errcode='22023';
 end if;
 if p.user_id is distinct from auth.uid() and not pass_staff(p.event_id) then raise exception 'a manager names their own pass' using errcode='42501'; end if;
 update passes set holder_name=n where id=p.id;
end $$;
create or replace function pass_issue_link(p passes) returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare token text:=encode(pass_random(),'hex');
begin
 if p.kind='manager' and p.holder_name='' then raise exception 'add the manager''s name to the pass first' using errcode='22023'; end if;
 if p.kind='coordinator' and p.holder_name='' then raise exception 'add the coordinator''s name to the pass first' using errcode='22023'; end if;
 update passes set claim_hash=sha256(convert_to(token,'utf8')),holder_secret=null,claimed_at=null,link_sent_at=clock_timestamp(),
  resets=resets+case when p.holder_secret is null then 0 else 1 end where id=p.id;
 perform audit_write(p.event_id,'pass_link','passes',p.id::text,null);
 return token;
end $$;
create or replace function present_pass(p_pass uuid) returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare p passes;
begin
 p:=pass_guard(p_pass);
 if p.kind='manager' and p.holder_name='' then raise exception 'add the manager''s name to the pass first' using errcode='22023'; end if;
 if p.kind='coordinator' and p.holder_name='' then raise exception 'add the coordinator''s name to the pass first' using errcode='22023'; end if;
 if p.presenter_secret is null then update passes set presenter_secret=pass_random() where id=p.id returning * into p; end if;
 return encode(p.presenter_secret,'hex');
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- The door (0061). A coordinator's pass says so, with every team it covers.
create or replace function check_pass(p_event uuid,p_code text,p_gate text default '',p_check uuid default null,p_device text default '') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare c text:=upper(btrim(coalesce(p_code,''))); parts text[]; p passes; st bigint; signer text; prior pass_checks; h jsonb; outcome text; first_seen timestamptz; tz text;
 device_id text:=left(coalesce(p_device,''),64); ts jsonb;
begin
 if not pass_staff(p_event) then raise exception 'door checks are for event organisers' using errcode='42501'; end if;
 if c !~ '^SRI1\.[0-9A-F]{32}\.[0-9]{1,12}\.[0-9A-F]{16}$' then return jsonb_build_object('result','unknown'); end if;
 parts:=string_to_array(c,'.'); st:=parts[3]::bigint;
 select * into p from passes where id=parts[2]::uuid;
 if p.id is null then return jsonb_build_object('result','unknown'); end if;
 if p.event_id<>p_event then return jsonb_build_object('result','wrong_event'); end if;
 perform pg_advisory_xact_lock(hashtext('stem_racing_pass_check:'||p.id::text));
 h:=pass_holder(p); signer:=pass_signer(p,st,parts[4]);
 if h is null or signer is null then return jsonb_build_object('result','invalid'); end if;
 if abs(st-pass_step())>1 then return jsonb_build_object('result','expired'); end if;
 select coalesce(published->>'timezone','Asia/Kolkata') into tz from event_schedules where event_id=p_event; tz:=coalesce(tz,'Asia/Kolkata');
 -- The holder's phone and the manager's make different codes in the same window, so a repeat is judged per signer.
 select * into prior from pass_checks where pass_id=p.id and step=st and presenter=(signer='presenter' and p.kind='student') order by scanned_at limit 1;
 select min(scanned_at) into first_seen from pass_checks where pass_id=p.id and result='genuine' and id is distinct from prior.id
  and (scanned_at at time zone tz)::date=(clock_timestamp() at time zone tz)::date;
 -- The very same code again is how a passed-back screenshot looks, unless it is this scanner reading it twice.
 outcome:=case when prior.id is null then 'genuine' when prior.result='genuine' and prior.device=device_id and prior.scanned_at>clock_timestamp()-interval '5 seconds' then 'same' else 'replay' end;
 if outcome<>'same' then
  insert into pass_checks(id,pass_id,event_id,step,result,presenter,gate,device,scanned_at,scanned_by)
  values(coalesce(p_check,gen_random_uuid()),p.id,p_event,st,outcome,signer='presenter' and p.kind='student',left(btrim(coalesce(p_gate,'')),40),device_id,clock_timestamp(),auth.uid())
  on conflict(id) do nothing;
 end if;
 if p.kind='coordinator' then ts:=pass_coordinator_teams(p.event_id,p.user_id); end if;
 return jsonb_build_object('result',case when outcome='same' then 'genuine' else outcome end,'presenter',signer='presenter' and p.kind='student','firstSeenToday',first_seen,
  'holder',h||jsonb_build_object('kind',p.kind,
   'team',case when p.kind='coordinator' then pass_coordinator_team(ts)-'school' else (select jsonb_build_object('number',number,'name',name) from teams where id=p.team_id) end,
   'stream',case when p.kind='coordinator' then (select pass_stream(published,(ts->0->>'id')::uuid) from event_schedules where event_id=p_event and jsonb_array_length(ts)=1)
    else (select pass_stream(published,p.team_id) from event_schedules where event_id=p_event) end,
   'portrait',case when p.portrait is null then null else pass_b64(p.portrait) end)
   ||case when p.kind='coordinator' then jsonb_build_object('teams',ts) else '{}'::jsonb end);
end $$;

-- Everything a scanner needs offline (0060). A coordinator's entry has the same secrets as any other, with its teams.
create or replace function door_list(p_event uuid) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare d jsonb;
begin
 if not pass_staff(p_event) then raise exception 'door checks are for event organisers' using errcode='42501'; end if;
 select published into d from event_schedules where event_id=p_event;
 return jsonb_build_object('now',floor(extract(epoch from clock_timestamp())*1000)::bigint,'timezone',coalesce(d->>'timezone','Asia/Kolkata'),'pulseKey',encode(pass_pulse(p_event),'hex'),
  'passes',(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'kind',p.kind,'name',x.name,'role',x.role,
    'team',case when p.kind='coordinator' then pass_coordinator_team(k.ts)-'school' else jsonb_build_object('number',t.number,'name',t.name) end,
    'stream',case when p.kind='coordinator' then case when jsonb_array_length(k.ts)=1 then pass_stream(d,(k.ts->0->>'id')::uuid) end else pass_stream(d,p.team_id) end,
    'holder',encode(p.holder_secret,'hex'),'presenter',encode(p.presenter_secret,'hex'),'hasPortrait',p.portrait is not null)
    ||case when p.kind='coordinator' then jsonb_build_object('teams',k.ts) else '{}'::jsonb end order by t.number,p.kind,p.created_at,p.id),'[]')
   from pass_holders(p_event) x join passes p on p.id=x.pass_id left join teams t on t.id=p.team_id
   left join lateral (select pass_coordinator_teams(p.event_id,p.user_id) ts where p.kind='coordinator') k on true));
end $$;

-- Who has arrived today (0060). Coordinators belong to no one team, so they are listed on their own, with their teams.
create or replace function pass_arrivals(p_event uuid) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare tz text; today date; who jsonb;
begin
 if not pass_staff(p_event) then raise exception 'door checks are for event organisers' using errcode='42501'; end if;
 select coalesce(published->>'timezone','Asia/Kolkata') into tz from event_schedules where event_id=p_event; tz:=coalesce(tz,'Asia/Kolkata');
 today:=(clock_timestamp() at time zone tz)::date;
 select coalesce(jsonb_object_agg(x.pass_id::text,x.name),'{}') into who from pass_holders(p_event) x;
 return jsonb_build_object('day',today,
  'total',(select count(*) from jsonb_object_keys(who)),
  'arrived',(select coalesce(jsonb_agg(jsonb_build_object('passId',p.id,'name',who->>p.id::text,'kind',p.kind,'teamNumber',t.number,'teamName',t.name,'firstSeen',f.scanned_at,'gate',f.gate) order by f.scanned_at desc,p.id),'[]')
   from passes p join teams t on t.id=p.team_id
   join lateral (select c.scanned_at,c.gate from pass_checks c where c.pass_id=p.id and c.result='genuine' and (c.scanned_at at time zone tz)::date=today order by c.scanned_at limit 1) f on true
   where p.event_id=p_event and who ? p.id::text),
  'coordinators',(select coalesce(jsonb_agg(jsonb_build_object('passId',p.id,'name',who->>p.id::text,'kind',p.kind,'teams',pass_coordinator_teams(p.event_id,p.user_id),'firstSeen',f.scanned_at,'gate',f.gate)
    order by f.scanned_at desc,p.id),'[]')
   from passes p
   join lateral (select c.scanned_at,c.gate from pass_checks c where c.pass_id=p.id and c.result='genuine' and (c.scanned_at at time zone tz)::date=today order by c.scanned_at limit 1) f on true
   where p.event_id=p_event and p.kind='coordinator' and who ? p.id::text));
end $$;

-- ---------------------------------------------------------------------------------------------------------------
revoke execute on function pass_coordinator_lock(uuid),pass_coordinator_work(uuid,uuid),pass_coordinator_teams(uuid,uuid),pass_coordinator_team(jsonb),pass_holder(passes),pass_holders(uuid),
 pass_guard(uuid),owns_pass(passes),coordinator_pass_sync(uuid,uuid),pass_sync_tail(uuid,uuid),pass_follow_roles(),my_pass(uuid),claim_event_invitations(),
 pass_card_data(passes),team_passes(uuid,uuid),set_manager_pass_name(uuid,text),pass_issue_link(passes),present_pass(uuid),
 check_pass(uuid,text,text,uuid,text),door_list(uuid),pass_arrivals(uuid) from public,anon,authenticated;
grant execute on function my_pass(uuid),team_passes(uuid,uuid),set_manager_pass_name(uuid,text),present_pass(uuid),
 check_pass(uuid,text,text,uuid,text),door_list(uuid),pass_arrivals(uuid) to authenticated;
