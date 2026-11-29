import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { as, EMAIL, ids, makeDb, seedWorld, type Who, type World } from './harness';

// Migration 0064: a coordinator holds one ID card across their teams, not a manager pass per team.

let w: World;
beforeAll(async () => { w = await seedWorld(await makeDb()); });
beforeEach(async () => { w = await seedWorld(w.db); });
afterAll(async () => w.db.close());

const DENIED = { code: '42501' };
const BAD = { code: '22023' };
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 7)]).toString('base64');
const call = async <T = any>(who: Who | null, sql: string, params: unknown[] = []): Promise<T> => (await as(w.db, who, (q) => q(`select ${sql} r`, params))).rows[0].r;
const teamPasses = (who: Who = 'mgr1', team = w.team1) => call(who, 'team_passes($1,$2)', [w.eventId, team]);
const myPass = (who: Who) => call(who, 'my_pass($1)', [w.eventId]);
const importRows = (rows: Array<{ team: string; name: string; email: string; role: string }>) =>
  call('organiser', 'import_team_accounts($1,$2::jsonb,false)', [w.eventId, JSON.stringify(rows.map((r, i) => ({ row: i + 1, ...r })))]);
/** Makes `coord` the coordinator of the given teams (by number), as the import does. */
const coordinate = (...teams: string[]) => importRows(teams.map((team) => ({ team, name: 'Priya Menon', email: EMAIL.coord, role: 'coordinator' })));
const passesOf = async (who: Who) => (await w.db.query<any>('select id,kind,team_id from passes where event_id=$1 and user_id=$2 order by kind', [w.eventId, ids[who]])).rows;
const coordPass = async () => (await passesOf('coord')).find((p) => p.kind === 'coordinator');
const dropRole = (who: Who, team: string) => w.db.query("delete from event_roles where event_id=$1 and user_id=$2 and team_id=$3 and role='team_manager'", [w.eventId, ids[who], team]);
const unmark = (team: string) => w.db.query("update event_roles set coordinator=false where event_id=$1 and user_id=$2 and team_id=$3 and role='team_manager'", [w.eventId, ids.coord, team]);
const stepNow = () => Math.floor(Date.now() / 30000);
const mac = (secret: string, pass: string, step: number) => createHmac('sha256', Buffer.from(secret, 'hex')).update(`SRI1|${pass}|${step}`).digest('hex').slice(0, 16).toUpperCase();
const code = (secret: string, pass: string, step = stepNow()) => `SRI1.${pass.replace(/-/g, '').toUpperCase()}.${step}.${mac(secret, pass, step)}`;
const check = (c: string, id: string | null = null) => call('organiser', 'check_pass($1,$2,$3,$4,$5)', [w.eventId, c, 'Main gate', id, 'phone-a']);
const schools = (one: string, two: string) => w.db.query('update teams set school=case when id=$1 then $2 else $3 end where id in ($1,$4)', [w.team1, one, two, w.team2]);

it('a coordinator of two teams has one pass', async () => {
  await coordinate('1', '2');
  expect((await passesOf('coord')).map((p) => [p.kind, p.team_id])).toEqual([['coordinator', null]]);
  const mine = await myPass('coord');
  expect(mine.state).toBe('ready');
  expect(mine.passes).toEqual([expect.objectContaining({ kind: 'coordinator', role: 'Coordinator', name: '', status: 'new' })]);
  const id = (await coordPass()).id;
  // The coordinator and staff see it among either team's passes; the team's own manager does not.
  for (const team of [w.team1, w.team2]) {
    expect((await teamPasses('coord', team)).passes.filter((p: any) => p.kind === 'coordinator')).toEqual([expect.objectContaining({ id, mine: true, role: 'Coordinator', accountId: null })]);
    expect((await teamPasses('organiser', team)).passes.filter((p: any) => p.kind === 'coordinator')).toEqual([expect.objectContaining({ id, mine: false })]);
    expect((await teamPasses('chair', team)).passes.some((p: any) => p.id === id)).toBe(true);
  }
  expect((await teamPasses('mgr1')).passes.some((p: any) => p.id === id)).toBe(false);
  expect((await teamPasses('mgr2', w.team2)).passes.some((p: any) => p.id === id)).toBe(false);
  // Only the coordinator and staff act on it.
  for (const who of ['mgr1', 'mgr2', 'judgeV', 'outsider', null] as const) {
    for (const [fn, args] of [['pass_link($1)', [id]], ['reset_pass($1)', [id]], ['present_pass($1)', [id]], ['set_manager_pass_name($1,$2)', [id, 'Someone']],
      ['set_pass_portrait($1,$2,$3)', [id, jpeg, null]], ['set_pass_portrait($1,$2)', [id, jpeg]], ['my_pass_link($1)', [id]]] as const)
      await expect(call(who, fn, [...args]), `${who} ${fn}`).rejects.toMatchObject(DENIED);
  }
  await call('coord', 'set_manager_pass_name($1,$2)', [id, 'Priya Menon']);
  await call('coord', 'set_pass_portrait($1,$2,$3)', [id, jpeg, null]);
  expect(await call<string>('coord', 'my_pass_link($1)', [id])).toMatch(/^[0-9a-f]{64}$/);
  expect(await call<string>('organiser', 'pass_link($1)', [id])).toMatch(/^[0-9a-f]{64}$/);
  await call('chair', 'set_manager_pass_name($1,$2)', [id, 'Priya  Menon ']);
  expect((await myPass('coord')).passes[0]).toMatchObject({ name: 'Priya Menon', portrait: jpeg, status: 'sent' });
});

it('marking an existing team manager moves their door checks', async () => {
  const own = (await teamPasses('mgr1')).passes.find((p: any) => p.kind === 'manager');
  await call('mgr1', 'set_manager_pass_name($1,$2)', [own.id, 'Meera Nair']);
  const secret = await call<string>('mgr1', 'present_pass($1)', [own.id]);
  const checkId = randomUUID();
  expect((await check(code(secret, own.id), checkId)).result).toBe('genuine');
  await importRows([{ team: '1', name: 'Meera Nair', email: EMAIL.mgr1, role: 'coordinator' }]);
  const now = await passesOf('mgr1');
  expect(now.map((p) => p.kind)).toEqual(['coordinator']);
  expect((await w.db.query<any>('select pass_id from pass_checks where id=$1', [checkId])).rows[0].pass_id).toBe(now[0].id);
  // The name they gave their pass comes with it, so it can be shown straight away.
  expect((await myPass('mgr1')).passes).toEqual([expect.objectContaining({ passId: now[0].id, kind: 'coordinator', name: 'Meera Nair', role: 'Coordinator' })]);
  expect((await call('organiser', 'pass_arrivals($1)', [w.eventId])).coordinators).toEqual([expect.objectContaining({ passId: now[0].id, gate: 'Main gate' })]);
});

it('with one team the card is that team\'s', async () => {
  const doc = { timezone: 'Asia/Kolkata', days: [{ date: '2026-12-12', opens: '08:00', closes: '18:00' }], streams: [{ id: 's1', name: 'Stream A' }, { id: 's2', name: 'Stream B' }],
    allocations: [{ teamId: w.team1, streamId: 's2' }, { teamId: w.team2, streamId: 's1' }], exemptions: [], resources: [],
    activities: [{ id: 'a1', title: 'Racing', kind: 'racing', scope: 'stream', streamId: 's2', teamIds: [], panel: null, start: '2026-12-12T05:45:00.000Z', end: '2026-12-12T06:15:00.000Z', point: false, resourceIds: [], location: 'Track 1' }] };
  await w.db.query('insert into event_schedules(event_id,revision,draft,published,published_at) values($1,1,$2::jsonb,$2::jsonb,now())', [w.eventId, JSON.stringify(doc)]);
  await schools('Delhi Public School', 'Other School');
  await coordinate('1');
  const card = (await myPass('coord')).passes[0];
  expect(card).toMatchObject({ kind: 'coordinator', role: 'Coordinator', team: { number: '1', name: 'Team One', school: 'Delhi Public School' }, stream: { name: 'Stream B', index: 1 } });
  expect(card.teams).toEqual([{ id: w.team1, number: '1', name: 'Team One', school: 'Delhi Public School' }]);
  expect(card.activities).toEqual([{ title: 'Racing', kind: 'racing', start: '2026-12-12T05:45:00.000Z', end: '2026-12-12T06:15:00.000Z', location: 'Track 1', teamNumber: '1' }]);
});

it('with two teams in different schools', async () => {
  const doc = { timezone: 'Asia/Kolkata', days: [{ date: '2026-12-12', opens: '08:00', closes: '18:00' }], streams: [{ id: 's1', name: 'Stream A' }, { id: 's2', name: 'Stream B' }],
    allocations: [{ teamId: w.team1, streamId: 's2' }, { teamId: w.team2, streamId: 's1' }], exemptions: [], resources: [],
    activities: [
      { id: 'a1', title: 'Racing B', kind: 'racing', scope: 'stream', streamId: 's2', teamIds: [], panel: null, start: '2026-12-12T05:45:00.000Z', end: '2026-12-12T06:15:00.000Z', point: false, resourceIds: [], location: 'Track 1' },
      { id: 'a2', title: 'Racing A', kind: 'racing', scope: 'stream', streamId: 's1', teamIds: [], panel: null, start: '2026-12-12T04:00:00.000Z', end: '2026-12-12T04:30:00.000Z', point: false, resourceIds: [], location: 'Track 2' }] };
  await w.db.query('insert into event_schedules(event_id,revision,draft,published,published_at) values($1,1,$2::jsonb,$2::jsonb,now())', [w.eventId, JSON.stringify(doc)]);
  await schools('Delhi Public School', 'Modern School');
  await coordinate('2', '1');
  const card = (await myPass('coord')).passes[0];
  expect(card.team).toEqual({ number: null, name: 'Delhi Public School and others', school: '' });
  expect(card.stream).toBeNull();
  expect(card.teams.map((t: any) => t.number)).toEqual(['1', '2']);
  expect(card.activities.map((a: any) => [a.title, a.teamNumber])).toEqual([['Racing A', '2'], ['Racing B', '1']]);
  // One school for both: just its name.
  await schools('Delhi Public School', 'Delhi Public School');
  expect((await myPass('coord')).passes[0].team).toEqual({ number: null, name: 'Delhi Public School', school: '' });
});

it('losing the last team removes the pass; losing one of two keeps it with one team', async () => {
  await coordinate('1', '2');
  const id = (await coordPass()).id;
  await dropRole('coord', w.team2);
  expect((await coordPass()).id).toBe(id);
  expect((await myPass('coord')).passes[0].teams.map((t: any) => t.number)).toEqual(['1']);
  await dropRole('coord', w.team1);
  expect(await coordPass()).toBeUndefined();
  expect(await myPass('coord')).toEqual({ state: 'none', passes: [] });
});

it('clearing the mark gives back a manager pass, and the coordinator pass goes with the last mark', async () => {
  await coordinate('1', '2');
  const id = (await coordPass()).id;
  await call('coord', 'set_manager_pass_name($1,$2)', [id, 'Priya Menon']);
  const checkId = randomUUID();
  expect((await check(code(await call<string>('coord', 'present_pass($1)', [id]), id), checkId)).result).toBe('genuine');
  await unmark(w.team1);
  expect((await passesOf('coord')).map((p) => [p.kind, p.team_id])).toEqual([['coordinator', null], ['manager', w.team1]]);
  await unmark(w.team2);
  const now = await passesOf('coord');
  expect(now.map((p) => p.kind)).toEqual(['manager', 'manager']);
  // The coordinator pass's door checks stay with her.
  expect(now.map((p) => p.id)).toContain((await w.db.query<any>('select pass_id from pass_checks where id=$1', [checkId])).rows[0].pass_id);
  expect((await myPass('coord')).passes.map((p: any) => [p.kind, p.role])).toEqual([['manager', 'Team Manager'], ['manager', 'Team Manager']]);
});

it('the door', async () => {
  await coordinate('1', '2');
  const id = (await coordPass()).id;
  await call('coord', 'set_manager_pass_name($1,$2)', [id, 'Priya Menon']);
  await call('coord', 'set_pass_portrait($1,$2,$3)', [id, jpeg, null]);
  const phone = await call(null, 'claim_pass($1,$2)', [id, await call<string>('coord', 'my_pass_link($1)', [id])]);
  expect(phone.card).toMatchObject({ passId: id, kind: 'coordinator', name: 'Priya Menon', role: 'Coordinator' });
  const step = stepNow();
  expect((await call(null, 'pass_card($1,$2,$3)', [id, step, mac(phone.secret, id, step)])).teams).toHaveLength(2);
  const got = await check(code(phone.secret, id));
  expect(got).toMatchObject({ result: 'genuine', presenter: false, holder: { kind: 'coordinator', name: 'Priya Menon', role: 'Coordinator', team: { number: null }, stream: null, portrait: jpeg } });
  expect(got.holder.teams.map((t: any) => t.number)).toEqual(['1', '2']);
  const list = await call('organiser', 'door_list($1)', [w.eventId]);
  const entry = list.passes.find((p: any) => p.id === id);
  expect(entry).toMatchObject({ kind: 'coordinator', name: 'Priya Menon', role: 'Coordinator', team: { number: null }, stream: null, holder: phone.secret, hasPortrait: true });
  expect(entry.teams.map((t: any) => t.number)).toEqual(['1', '2']);
  expect(await call('organiser', 'door_portraits($1,null,40)', [w.eventId])).toEqual([{ id, portrait: jpeg }]);
  // Offline checks upload for it like any other.
  expect(await call('organiser', 'record_pass_checks($1,$2::jsonb)', [w.eventId, JSON.stringify([{ id: randomUUID(), passId: id, step, result: 'genuine', presenter: false, gate: 'Gate 2', device: 'x', scannedAt: new Date().toISOString() }])])).toBe(1);
  const arrivals = await call('organiser', 'pass_arrivals($1)', [w.eventId]);
  expect(arrivals.arrived.some((a: any) => a.passId === id)).toBe(false);
  expect(arrivals.coordinators).toEqual([expect.objectContaining({ passId: id, name: 'Priya Menon', kind: 'coordinator', gate: 'Main gate' })]);
  expect(arrivals.coordinators[0].teams.map((t: any) => t.number)).toEqual(['1', '2']);
  expect(arrivals.total).toBe(3);
});

it('an unnamed coordinator pass cannot be sent', async () => {
  await coordinate('1', '2');
  const id = (await coordPass()).id;
  await expect(call('coord', 'my_pass_link($1)', [id])).rejects.toMatchObject(BAD);
  await expect(call('organiser', 'pass_link($1)', [id])).rejects.toMatchObject(BAD);
  await expect(call('coord', 'present_pass($1)', [id])).rejects.toMatchObject(BAD);
  for (const bad of ['', '   ', 'x'.repeat(101)]) await expect(call('coord', 'set_manager_pass_name($1,$2)', [id, bad])).rejects.toMatchObject(BAD);
  await call('coord', 'set_manager_pass_name($1,$2)', [id, 'Priya Menon']);
  expect(await call<string>('coord', 'present_pass($1)', [id])).toMatch(/^[0-9a-f]{64}$/);
});

it('the existing unmarked team manager is untouched', async () => {
  await coordinate('1', '2');
  const own = (await teamPasses('mgr1')).passes.find((p: any) => p.kind === 'manager');
  expect(own).toMatchObject({ role: 'Team Manager', mine: true });
  await call('mgr1', 'set_manager_pass_name($1,$2)', [own.id, 'Meera Nair']);
  expect(await check(code(await call<string>('mgr1', 'present_pass($1)', [own.id]), own.id))).toMatchObject({
    result: 'genuine', holder: { kind: 'manager', role: 'Team Manager', name: 'Meera Nair', team: { number: '1', name: 'Team One' } } });
  expect((await call('organiser', 'door_list($1)', [w.eventId])).passes.find((p: any) => p.id === own.id)).not.toHaveProperty('teams');
  expect((await myPass('mgr1')).passes).toEqual([expect.not.objectContaining({ teams: expect.anything() })]);
});

it('a coordinator who signs in has their pass at once', async () => {
  for (const team of [w.team1, w.team2]) await w.db.query("insert into invitations(event_id,email,role,team_id,display_name,coordinator) values($1,$2,'team_manager',$3,'Priya Menon',true)", [w.eventId, EMAIL.coord, team]);
  expect(await call('coord', 'claim_invitations()')).toBe(2);
  expect((await passesOf('coord')).map((p) => [p.kind, p.team_id])).toEqual([['coordinator', null]]);
  // Opening the team's page makes no manager pass for them.
  await teamPasses('coord', w.team1);
  expect((await passesOf('coord')).map((p) => p.kind)).toEqual(['coordinator']);
});

it('deleting one of their teams keeps the pass with the other', async () => {
  await coordinate('1', '2');
  const id = (await coordPass()).id;
  await call('organiser', 'delete_team($1,$2,$3)', [w.eventId, w.team2, '2']);
  expect((await coordPass()).id).toBe(id);
  expect((await myPass('coord')).passes[0].teams.map((t: any) => t.number)).toEqual(['1']);
});

it('one coordinator lock key, written once', async () => {
  const fns = (await w.db.query<any>("select proname from pg_proc where pronamespace='public'::regnamespace and prosrc like '%stem_racing_pass_coordinator%'")).rows.map((r: any) => r.proname);
  expect(fns).toEqual(['pass_coordinator_lock']);
});

// Fix round 1: the coordinator lock is taken only when there is coordinator work.
/** Runs `sql` as `who` in one transaction and says whether the event's coordinator lock was held at its end. */
async function coordinatorLockHeld(who: Who | null, sql: string, params: unknown[] = []): Promise<boolean> {
  const run = async (q: (s: string, p?: unknown[]) => Promise<{ rows: any[] }>) => {
    await q('begin');
    try {
      await q(sql, params);
      return (await q(`select exists(select 1 from pg_locks l, (select hashtext('stem_racing_pass_coordinator:'||$1::text)::bigint k) h
        where l.locktype='advisory' and l.pid=pg_backend_pid() and l.objsubid=1 and l.objid=(h.k & 4294967295)::oid and l.classid=((h.k>>32) & 4294967295)::oid) held`, [w.eventId])).rows[0].held;
    } finally { await q('commit'); }
  };
  return who === null ? run((s, p) => w.db.query(s, p) as any) : as(w.db, who, run);
}
const memberList = JSON.stringify([{ id: 'm1', name: 'Asha Rao', role: 'Design Engineer', fileName: 'm1.jpg', photoMime: 'image/jpeg', photoBase64: Buffer.from('p').toString('base64') }]);

it('a coordinated team syncs without the coordinator lock when nothing would change', async () => {
  await coordinate('1', '2');
  await call('mgr1', 'save_team_account($1,$2,$3,$4,$5)', [w.eventId, w.team1, null, 'Asha Rao', EMAIL.member1]);
  // The check sees the lock when it is taken.
  expect(await coordinatorLockHeld(null, 'select pass_coordinator_lock($1)', [w.eventId])).toBe(true);
  expect(await coordinatorLockHeld(null, 'insert into team_media_details(event_id,team_id,members) values($1,$2,$3::jsonb) on conflict(event_id,team_id) do update set members=excluded.members',
    [w.eventId, w.team1, memberList])).toBe(false);
  expect(await coordinatorLockHeld('mgr1', 'select team_passes($1,$2)', [w.eventId, w.team1])).toBe(false);
  expect(await coordinatorLockHeld('coord', 'select team_passes($1,$2)', [w.eventId, w.team2])).toBe(false);
  expect(await coordinatorLockHeld('organiser', 'select team_passes($1,$2)', [w.eventId, w.team1])).toBe(false);
  expect(await coordinatorLockHeld('coord', 'select my_pass($1)', [w.eventId])).toBe(false);
  expect(await coordinatorLockHeld('member1', 'select claim_invitations()')).toBe(false);
  expect((await w.db.query<any>('select user_id from team_accounts where email=$1', [EMAIL.member1])).rows[0].user_id).toBe(ids.member1);
  expect(await coordinatorLockHeld('organiser', 'select import_team_accounts($1,$2::jsonb,false)',
    [w.eventId, JSON.stringify([{ row: 1, team: '2', name: 'Dev Shah', email: EMAIL.member2, role: '' }])])).toBe(false);
  expect((await coordPass())).toBeDefined();
});

it('takes the coordinator lock where a pass is made, folded in or removed', async () => {
  await coordinate('1', '2');
  // A missing coordinator pass, made by My ID card.
  await w.db.query("delete from passes where event_id=$1 and kind='coordinator'", [w.eventId]);
  expect(await coordinatorLockHeld('coord', 'select my_pass($1)', [w.eventId])).toBe(true);
  expect(await coordPass()).toBeDefined();
  // A team manager marked: their manager pass is folded into a new coordinator pass.
  await teamPasses('mgr1');
  expect(await coordinatorLockHeld('organiser', 'select import_team_accounts($1,$2::jsonb,false)',
    [w.eventId, JSON.stringify([{ row: 1, team: '1', name: 'Meera Nair', email: EMAIL.mgr1, role: 'coordinator' }])])).toBe(true);
  expect((await passesOf('mgr1')).map((p) => p.kind)).toEqual(['coordinator']);
  // The last mark cleared: the pass goes on the team's sync.
  await w.db.query("update event_roles set coordinator=false where event_id=$1 and user_id=$2", [w.eventId, ids.coord]);
  expect(await coordPass()).toBeUndefined();
  // A stale coordinator pass (mark cleared without a sync) is removed by the next sync of the team, under the lock.
  await w.db.query("insert into passes(event_id,kind,user_id) values($1,'coordinator',$2)", [w.eventId, ids.coord]);
  expect(await coordinatorLockHeld('organiser', 'select team_passes($1,$2)', [w.eventId, w.team1])).toBe(true);
  expect(await coordPass()).toBeUndefined();
  // A coordinator signing in for the first time.
  await w.db.query("delete from event_roles where event_id=$1 and user_id=$2", [w.eventId, ids.coord]);
  await w.db.query("insert into invitations(event_id,email,role,team_id,display_name,coordinator) values($1,$2,'team_manager',$3,'Priya Menon',true)", [w.eventId, EMAIL.coord, w.team2]);
  expect(await coordinatorLockHeld('coord', 'select claim_invitations()')).toBe(true);
  expect(await coordPass()).toBeDefined();
});

// Final review fixes.
it('the Paddock Passes page carries a coordinator\'s own card, and nothing new on any other pass', async () => {
  await schools('Delhi Public School', 'Modern School');
  await coordinate('1', '2');
  for (const [who, team] of [['coord', w.team1], ['coord', w.team2], ['organiser', w.team1]] as [Who, string][]) {
    const page = await teamPasses(who, team);
    const own = page.passes.find((p: any) => p.kind === 'coordinator');
    expect(own.card.teams.map((t: any) => t.number), `${who} ${team}`).toEqual(['1', '2']);
    expect(own.card.team, `${who} ${team}`).toEqual({ number: null, name: 'Delhi Public School and others', school: '' });
    expect(own.card).toHaveProperty('activities');
    expect(own.card).toHaveProperty('stream', null);
    for (const secret of ['portrait', 'pulseKey', 'now']) expect(own.card).not.toHaveProperty(secret);
    for (const other of page.passes.filter((p: any) => p.kind !== 'coordinator')) expect(other).not.toHaveProperty('card');
  }
  // With one team, the card is that team's.
  await dropRole('coord', w.team2);
  expect((await teamPasses('coord', w.team1)).passes.find((p: any) => p.kind === 'coordinator').card.team).toEqual({ number: '1', name: 'Team One', school: 'Delhi Public School' });
});

it('student and manager rows of the Paddock Passes page have no card', async () => {
  await w.db.query('insert into team_media_details(event_id,team_id,members) values($1,$2,$3::jsonb)', [w.eventId, w.team1, memberList]);
  const passes = (await teamPasses('mgr1')).passes;
  expect(passes.map((p: any) => p.kind).sort()).toEqual(['manager', 'student']);
  for (const p of passes) expect(p).not.toHaveProperty('card');
});

it('a coordinator is asked for her own name, and a blank first school reads without a leading space', async () => {
  await coordinate('1', '2');
  const id = (await coordPass()).id;
  await expect(call('coord', 'set_manager_pass_name($1,$2)', [id, ''])).rejects.toMatchObject({ code: '22023', message: 'enter the coordinator\'s name, up to 100 characters' });
  const own = (await teamPasses('mgr1')).passes.find((p: any) => p.kind === 'manager');
  await expect(call('mgr1', 'set_manager_pass_name($1,$2)', [own.id, ''])).rejects.toMatchObject({ code: '22023', message: 'enter the manager\'s name, up to 100 characters' });
  await schools('', 'Modern School');
  expect((await myPass('coord')).passes[0].team).toEqual({ number: null, name: 'and others', school: '' });
});
