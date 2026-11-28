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
