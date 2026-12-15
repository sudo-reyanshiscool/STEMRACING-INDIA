-- Events can run for more than one day: an optional last day, at most a week after the first (seven days counting both).
-- Nationals runs three days and Regionals two. An event with no end date is a single day, as before.
alter table events add column ends_on date;
alter table events add constraint event_length_one_week check (ends_on is null or (starts_on is not null and ends_on >= starts_on and ends_on <= starts_on + 6));
grant select (ends_on) on events to anon, authenticated;

-- Organisers and Chairs set both dates together, so the pair is always checked as one.
create function set_event_dates(p_event uuid,p_starts_on date,p_ends_on date default null) returns events
language plpgsql security definer set search_path = public, pg_temp as $$
declare e events;
begin
 if auth.uid() is null then raise exception 'sign in required' using errcode='28000'; end if;
 select * into e from events where id=p_event for update;
 if not found or not event_active(p_event) or not (has_role(p_event,'organiser') or has_role(p_event,'chair')) or platform_spectator() then raise exception 'only organisers and Chairs can change event dates' using errcode='42501'; end if;
 if p_starts_on is null then raise exception 'the first day is required' using errcode='22023'; end if;
 if not isfinite(p_starts_on) or (p_ends_on is not null and not isfinite(p_ends_on)) then raise exception 'dates must be real dates' using errcode='22023'; end if;
 if p_ends_on is not null and p_ends_on<p_starts_on then raise exception 'the last day cannot be before the first day' using errcode='22023'; end if;
 if p_ends_on is not null and p_ends_on>p_starts_on+6 then raise exception 'an event can run for at most seven days' using errcode='22023'; end if;
 update events set starts_on=p_starts_on,ends_on=case when p_ends_on=p_starts_on then null else p_ends_on end where id=p_event returning * into e;
 perform audit_write(p_event,'event_dates','events',p_event::text,jsonb_build_object('startsOn',e.starts_on,'endsOn',e.ends_on));
 return e;
end $$;
revoke execute on function set_event_dates(uuid,date,date) from public,anon,authenticated;
grant execute on function set_event_dates(uuid,date,date) to authenticated;
