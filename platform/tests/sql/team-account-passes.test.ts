import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { as, EMAIL, ids, makeDb, seedWorld, type Who, type World } from './harness';

// Migration 0063: a student's account holds their own Paddock Pass, and a matched team manager has only that one.

let w: World;
beforeAll(async () => { w = await seedWorld(await makeDb()); });
beforeEach(async () => { w = await seedWorld(w.db); });
afterAll(async () => w.db.close());

const DENIED = { code: '42501' };
const BAD = { code: '22023' };
const photo = (seed: string) => Buffer.from(`portrait-${seed}`).toString('base64');
const member = (id: string, name: string, role = 'Design Engineer', pic = id) => ({ id, name, role, fileName: `${id}.jpg`, photoMime: 'image/jpeg', photoBase64: photo(pic) });
const setMembers = (list: unknown[], team = w.team1, event = w.eventId) => w.db.query(
  'insert into team_media_details(event_id,team_id,members) values($1,$2,$3::jsonb) on conflict(event_id,team_id) do update set members=excluded.members', [event, team, JSON.stringify(list)]);
const call = async <T = any>(who: Who | null, sql: string, params: unknown[] = []): Promise<T> => (await as(w.db, who, (q) => q(`select ${sql} r`, params))).rows[0].r;
const teamPasses = (who: Who = 'mgr1', team = w.team1) => call(who, 'team_passes($1,$2)', [w.eventId, team]);
const passOf = async (name: string, who: Who = 'mgr1', team = w.team1) => (await teamPasses(who, team)).passes.find((p: any) => p.name === name);
const save = (who: Who, name: string, email: string, team = w.team1, account: string | null = null) =>
  call<string>(who, 'save_team_account($1,$2,$3,$4,$5)', [w.eventId, team, account, name, email]);
const signIn = (who: Who) => call(who, 'claim_invitations()');
const heldBy = async (account: string) => (await w.db.query<any>('select pass_id from team_accounts where id=$1', [account])).rows[0].pass_id;
const match = (who: Who, account: string, pass: string | null) => call(who, 'set_team_account_pass($1,$2)', [account, pass]);
const myPass = (who: Who) => call(who, 'my_pass($1)', [w.eventId]);
const stepNow = () => Math.floor(Date.now() / 30000);
const mac = (secret: string, pass: string, step: number) => createHmac('sha256', Buffer.from(secret, 'hex')).update(`SRI1|${pass}|${step}`).digest('hex').slice(0, 16).toUpperCase();
const code = (secret: string, pass: string, step = stepNow()) => `SRI1.${pass.replace(/-/g, '').toUpperCase()}.${step}.${mac(secret, pass, step)}`;
beforeEach(async () => { await setMembers([member('m1', 'Asha Rao'), member('m2', 'Dev Shah', 'Team Principal')]); });

it('an account is matched to the pass with the same name, ignoring case and spacing', async () => {
  const asha = await save('mgr1', 'asha   RAO', EMAIL.member1);
  const pass = await passOf('Asha Rao');
  expect(await heldBy(asha)).toBe(pass.id);
  // Each side shows the other.
  expect(pass.accountId).toBe(asha);
  expect((await call<any[]>('mgr1', 'list_team_accounts($1,$2)', [w.eventId, w.team1])).find((a) => a.accountId === asha).passId).toBe(pass.id);
  // An account made before the member list is matched when the list is saved.
  const dev = await save('mgr2', 'Dev  Shah', EMAIL.member1b, w.team2);
  expect(await heldBy(dev)).toBeNull();
  await setMembers([member('t2', 'dev shah')], w.team2);
  expect(await heldBy(dev)).toBe((await passOf('dev shah', 'mgr2', w.team2)).id);
});

it('two students with the same name are left alone', async () => {
  await setMembers([member('m1', 'Asha K'), member('m3', 'Asha K', 'Engineer', 'other'), member('m2', 'Dev Shah')]);
  const a = await save('mgr1', 'Asha K', 'asha1@x.test'), b = await save('mgr1', 'Asha K', 'asha2@x.test');
  await teamPasses();
  expect([await heldBy(a), await heldBy(b)]).toEqual([null, null]);
  // Two accounts and only one member of that name: still neither.
  await setMembers([member('m1', 'Asha K'), member('m2', 'Dev Shah')]);
  await teamPasses();
  expect([await heldBy(a), await heldBy(b)]).toEqual([null, null]);
});

it('a hand match', async () => {
  await setMembers([member('m1', 'Asha K'), member('m2', 'Dev Shah')]);
  const a = await save('mgr1', 'Asha K', 'asha1@x.test'), b = await save('mgr1', 'Asha K', 'asha2@x.test');
  const pass = await passOf('Asha K');
  await match('mgr1', a, pass.id);
  expect(await heldBy(a)).toBe(pass.id);
  expect(await heldBy(b)).toBeNull();
  // Taken back by hand.
  await match('organiser', a, null);
  expect(await heldBy(a)).toBeNull();
  // A team manager may match their own account too.
  const own = await save('organiser', 'Meera Nair', EMAIL.mgr1);
  await match('mgr1', own, (await passOf('Dev Shah')).id);
  expect(await heldBy(own)).toBe((await passOf('Dev Shah')).id);
});

it('a hand match to another team\'s pass is refused', async () => {
  await setMembers([member('t2', 'Ravi Kumar')], w.team2);
  const other = await passOf('Ravi Kumar', 'mgr2', w.team2);
  const a = await save('mgr1', 'Ravi Kumar', EMAIL.member1);
  await expect(match('mgr1', a, other.id)).rejects.toMatchObject(BAD);
  await expect(match('organiser', a, other.id)).rejects.toMatchObject(BAD);
  // Not a student pass: a team manager's own.
  const mgrPass = (await teamPasses()).passes.find((p: any) => p.kind === 'manager');
  await expect(match('organiser', a, mgrPass.id)).rejects.toMatchObject(BAD);
  await expect(match('organiser', a, randomUUID())).rejects.toMatchObject(BAD);
  expect(await heldBy(a)).toBeNull();
});

it('a pass someone else holds is refused', async () => {
  const asha = await save('mgr1', 'Asha Rao', EMAIL.member1), other = await save('mgr1', 'A Rao', EMAIL.member1b);
  const pass = await passOf('Asha Rao');
  expect(await heldBy(asha)).toBe(pass.id);
  await expect(match('mgr1', other, pass.id)).rejects.toMatchObject(BAD);
  expect(await heldBy(other)).toBeNull();
});

it('a member cannot match', async () => {
  const asha = await save('mgr1', 'A Rao', EMAIL.member1);
  await signIn('member1');
  const pass = await passOf('Asha Rao');
  await expect(match('member1', asha, pass.id)).rejects.toMatchObject(DENIED);
  await expect(match('mgr2', asha, pass.id)).rejects.toMatchObject(DENIED);
  await expect(match('outsider', randomUUID(), pass.id)).rejects.toMatchObject(DENIED);
  expect(await heldBy(asha)).toBeNull();
});

it('the match survives a correction made as two saves', async () => {
  const asha = await save('mgr1', 'Asha Rao', EMAIL.member1);
  const pass = await passOf('Asha Rao');
  expect(pass.status).toBe('new');
  await setMembers([member('m2', 'Dev Shah', 'Team Principal')]);
  // Not on a phone, no link out: before accounts this pass went at once. An account holds it now.
  expect(await heldBy(asha)).toBe(pass.id);
  await setMembers([member('m2', 'Dev Shah', 'Team Principal'), member('m9', 'Asha Rao', 'Design Engineer', 'retaken')]);
  expect(await heldBy(asha)).toBe(pass.id);
  expect((await w.db.query<any>('select pass_holder(p) h from passes p where id=$1', [pass.id])).rows[0].h).toEqual({ name: 'Asha Rao', role: 'Design Engineer' });
});

it('a matched team manager has one pass', async () => {
  const own = await save('organiser', 'Dev Shah', EMAIL.mgr1);
  await signIn('mgr1');
  const passes = (await teamPasses()).passes;
  expect(passes.filter((p: any) => p.kind === 'manager')).toEqual([]);
  const dev = passes.find((p: any) => p.name === 'Dev Shah');
  expect(dev).toMatchObject({ kind: 'student', mine: true, accountId: own });
  expect(passes.find((p: any) => p.name === 'Asha Rao').mine).toBe(false);
  expect(await myPass('mgr1')).toMatchObject({ state: 'ready', passes: [{ passId: dev.id, kind: 'student', name: 'Dev Shah' }] });
});

it('a team manager\'s door checks survive the swap', async () => {
  const mgrPass = (await teamPasses()).passes.find((p: any) => p.kind === 'manager');
  await call('mgr1', 'set_manager_pass_name($1,$2)', [mgrPass.id, 'Dev Shah']);
  const secret = await call<string>('mgr1', 'present_pass($1)', [mgrPass.id]);
  const checkId = randomUUID();
  expect((await call('organiser', 'check_pass($1,$2,$3,$4,$5)', [w.eventId, code(secret, mgrPass.id), 'Main gate', checkId, 'phone-a'])).result).toBe('genuine');
  await save('organiser', 'Dev Shah', EMAIL.mgr1);
  // Matched, but not yet signed in as that account: the manager pass stays until they are.
  expect((await teamPasses()).passes.some((p: any) => p.id === mgrPass.id)).toBe(true);
  await signIn('mgr1');
  const dev = await passOf('Dev Shah');
  expect((await w.db.query<any>('select count(*)::int n from passes where id=$1', [mgrPass.id])).rows[0].n).toBe(0);
  expect((await w.db.query<any>('select pass_id from pass_checks where id=$1', [checkId])).rows[0].pass_id).toBe(dev.id);
  expect((await call('organiser', 'pass_arrivals($1)', [w.eventId])).arrived).toEqual([
    expect.objectContaining({ passId: dev.id, kind: 'student', name: 'Dev Shah', gate: 'Main gate' }),
  ]);
});

it('a team manager who is never matched keeps their pass', async () => {
  const own = await save('organiser', 'Meera Nair', EMAIL.mgr1);
  await signIn('mgr1');
  const mgrPass = (await teamPasses()).passes.find((p: any) => p.kind === 'manager');
  expect(mgrPass).toMatchObject({ mine: true, accountId: null });
  expect(await heldBy(own)).toBeNull();
  expect((await myPass('mgr1')).passes.map((p: any) => [p.passId, p.kind])).toEqual([[mgrPass.id, 'manager']]);
  // Matched by hand, then taken back: the manager pass comes back.
  await match('mgr1', own, (await passOf('Dev Shah')).id);
  expect((await teamPasses()).passes.filter((p: any) => p.kind === 'manager')).toEqual([]);
  await match('mgr1', own, null);
  expect((await teamPasses()).passes.filter((p: any) => p.kind === 'manager')).toHaveLength(1);
});

it('a matched team manager whose pass is cleared away gets a manager pass again', async () => {
  const own = await save('organiser', 'Dev Shah', EMAIL.mgr1);
  await signIn('mgr1');
  const dev = await passOf('Dev Shah');
  await setMembers([member('m1', 'Asha Rao')]);
  // Kept for a week while the member may be being corrected, and still theirs.
  expect(await heldBy(own)).toBe(dev.id);
  await w.db.query('update passes set orphaned_at=orphaned_at-interval \'8 days\' where id=$1', [dev.id]);
  const passes = (await teamPasses()).passes;
  expect(await heldBy(own)).toBeNull();
  expect(passes.filter((p: any) => p.kind === 'manager')).toEqual([expect.objectContaining({ mine: true })]);
});

it('my_pass states', async () => {
  await save('mgr1', 'Asha Rao', EMAIL.member1);
  await save('mgr1', 'Nobody Listed', EMAIL.member1b);
  await save('mgr2', 'Ravi Kumar', EMAIL.member2, w.team2);
  for (const who of ['member1', 'member1b', 'member2'] as Who[]) await signIn(who);
  const asha = await passOf('Asha Rao');
  const ready = await myPass('member1');
  expect(ready.state).toBe('ready');
  expect(ready.passes).toHaveLength(1);
  expect(ready.passes[0]).toMatchObject({ passId: asha.id, kind: 'student', name: 'Asha Rao', role: 'Design Engineer', team: { number: '1' }, status: 'new', claimedAt: null });
  for (const secret of ['secret', 'holder', 'presenter', 'claimHash']) expect(ready.passes[0]).not.toHaveProperty(secret);
  expect(await myPass('member1b')).toEqual({ state: 'unmatched', passes: [] });
  expect(await myPass('member2')).toEqual({ state: 'no-list', passes: [] });
  await setMembers([], w.team2);
  expect(await myPass('member2')).toEqual({ state: 'no-list', passes: [] });
  expect(await myPass('outsider')).toEqual({ state: 'none', passes: [] });
  // Once the pass is on a phone, the card says so.
  await call(null, 'claim_pass($1,$2)', [asha.id, await call<string>('member1', 'my_pass_link($1)', [asha.id])]);
  expect((await myPass('member1')).passes[0]).toMatchObject({ status: 'claimed', claimedAt: expect.any(String) });
});

it('a member makes a link for their own pass only', async () => {
  await save('mgr1', 'Asha Rao', EMAIL.member1);
  await save('mgr1', 'Dev Shah', EMAIL.member1b);
  await signIn('member1');
  const asha = await passOf('Asha Rao'), dev = await passOf('Dev Shah');
  const token = await call<string>('member1', 'my_pass_link($1)', [asha.id]);
  expect(token).toMatch(/^[0-9a-f]{64}$/);
  expect((await call(null, 'claim_pass($1,$2)', [asha.id, token])).card).toMatchObject({ passId: asha.id, name: 'Asha Rao' });
  let teammate: any, unknown: any;
  try { await call('member1', 'my_pass_link($1)', [dev.id]); } catch (e) { teammate = e; }
  try { await call('member1', 'my_pass_link($1)', [randomUUID()]); } catch (e) { unknown = e; }
  expect(teammate).toMatchObject(DENIED);
  expect(unknown).toMatchObject(DENIED);
  expect(teammate.message).toBe(unknown.message);
  // A team manager sends a student's pass with pass_link, not as their own; their own manager pass they may.
  await expect(call('mgr1', 'my_pass_link($1)', [asha.id])).rejects.toMatchObject(DENIED);
  const mgrPass = (await teamPasses()).passes.find((p: any) => p.kind === 'manager');
  await expect(call('mgr1', 'my_pass_link($1)', [mgrPass.id])).rejects.toMatchObject(BAD);
  await call('mgr1', 'set_manager_pass_name($1,$2)', [mgrPass.id, 'Meera Nair']);
  expect(await call<string>('mgr1', 'my_pass_link($1)', [mgrPass.id])).toMatch(/^[0-9a-f]{64}$/);
  await expect(call('organiser', 'my_pass_link($1)', [mgrPass.id])).rejects.toMatchObject(DENIED);
});

it('a removed account lets go of its pass', async () => {
  const asha = await save('mgr1', 'Asha Rao', EMAIL.member1);
  await signIn('member1');
  expect((await myPass('member1')).state).toBe('ready');
  await call('mgr1', 'remove_team_account($1)', [asha]);
  expect(await myPass('member1')).toEqual({ state: 'none', passes: [] });
  expect((await passOf('Asha Rao')).accountId).toBeNull();
});

it('a pass problem never fails a save, an import or a sign-in', async () => {
  // Any matching fails while this trigger is in place.
  await w.db.exec(`create function pass_test_refuse() returns trigger language plpgsql as $$ begin raise exception 'refused for the test'; end $$;
    create trigger pass_test_refuse before update of pass_id on team_accounts for each row execute function pass_test_refuse();`);
  try {
    const asha = await save('mgr1', 'Asha Rao', EMAIL.member1);
    expect(await heldBy(asha)).toBeNull();
    expect(await call('organiser', 'import_team_accounts($1,$2::jsonb,false)', [w.eventId, JSON.stringify([{ row: 1, team: '1', name: 'Dev Shah', email: EMAIL.member1b, role: '' }])])).toMatchObject({ added: 1, errors: [] });
    expect((await w.db.query<any>('select pass_id from team_accounts where event_id=$2 and email=$1', [EMAIL.member1b, w.eventId])).rows[0].pass_id).toBeNull();
    expect(await signIn('member1')).toBeGreaterThan(0);
    expect((await w.db.query<any>('select user_id from team_accounts where id=$1', [asha])).rows[0].user_id).toBe(ids.member1);
  } finally {
    await w.db.exec('drop trigger pass_test_refuse on team_accounts; drop function pass_test_refuse();');
  }
  // The next sync matches them.
  await teamPasses();
  expect(await heldBy((await w.db.query<any>('select id from team_accounts where event_id=$2 and email=$1', [EMAIL.member1, w.eventId])).rows[0].id)).toBe((await passOf('Asha Rao')).id);
});

it('an import matches the accounts it adds', async () => {
  await call('organiser', 'import_team_accounts($1,$2::jsonb,false)', [w.eventId, JSON.stringify([{ row: 1, team: '1', name: 'Asha Rao', email: EMAIL.member1, role: '' }])]);
  expect((await w.db.query<any>('select pass_id from team_accounts where event_id=$2 and email=$1', [EMAIL.member1, w.eventId])).rows[0].pass_id).toBe((await passOf('Asha Rao')).id);
});

it('checks who may change accounts before locking the event', async () => {
  for (const fn of ['save_team_account', 'remove_team_account', 'import_team_accounts']) {
    const src: string = (await w.db.query<any>('select prosrc from pg_proc where proname=$1', [fn])).rows[0].prosrc;
    expect(src.indexOf('42501'), fn).toBeGreaterThan(0);
    expect(src.indexOf('42501'), fn).toBeLessThan(src.indexOf('from events where id='));
  }
});

it('an import of 400 rows onto teams with member lists matches them all in one call', async () => {
  for (let n = 3; n <= 50; n++) await w.db.query('insert into teams(event_id,number,name) values($1,$2,$3)', [w.eventId, String(n), `Team ${n}`]);
  const teams = (await w.db.query<{ id: string; number: string }>('select id,number from teams where event_id=$1', [w.eventId])).rows;
  // Portraits of about 1 MB that do not compress: about 400 MB of member data across the event. The import must not read it.
  const pics = Array.from({ length: 8 }, () => randomBytes(750_000).toString('base64'));
  for (const t of teams) await setMembers(Array.from({ length: 8 }, (_, s) => ({ ...member(`s${s}`, `Student ${t.number}-${s + 1}`), photoBase64: pics[s] + t.number })), t.id);
  const rows = teams.flatMap((t) => Array.from({ length: 8 }, (_, s) => ({ row: 0, team: t.number, name: `Student ${t.number}-${s + 1}`, email: `s${t.number}-${s}@x.test`, role: s === 0 ? 'manager' : '' })));
  const started = Date.now();
  expect(await call('organiser', 'import_team_accounts($1,$2::jsonb,false)', [w.eventId, JSON.stringify(rows)])).toMatchObject({ added: 400, errors: [] });
  const took = Date.now() - started;
  if (process.env.SHOW_TIMING) console.log(`400-row import with 1 MB portraits: ${took} ms`);
  expect(took).toBeLessThan(8000);
  expect((await w.db.query<any>('select count(pass_id)::int n from team_accounts where event_id=$1', [w.eventId])).rows[0].n).toBe(400);
});

it('a hand unmatch stays unmatched, a hand match stays matched, and a new name is matched again', async () => {
  const asha = await save('mgr1', 'Asha Rao', EMAIL.member1), dev = await save('mgr1', 'Devansh', EMAIL.member1b);
  const ashaPass = await passOf('Asha Rao'), devPass = await passOf('Dev Shah');
  expect(await heldBy(asha)).toBe(ashaPass.id);
  // The name is unique on the team, yet the manager says this account is not that member.
  await match('mgr1', asha, null);
  // A differently named account matched by hand.
  await match('mgr1', dev, devPass.id);
  const settle = async () => {
    await teamPasses();
    await setMembers([member('m1', 'Asha Rao'), member('m2', 'Dev Shah', 'Team Principal'), member('m3', 'Ravi Kumar')]);
    await save('mgr1', 'Ravi Kumar', 'ravi@x.test');
  };
  await settle();
  expect(await heldBy(asha)).toBeNull();
  expect(await heldBy(dev)).toBe(devPass.id);
  // Correcting the account's name hands it back to matching by name.
  await save('mgr1', 'Asha  Rao', EMAIL.member1, w.team1, asha);
  expect(await heldBy(asha)).toBe(ashaPass.id);
  // So does a changed name from an import.
  await match('organiser', asha, null);
  await teamPasses();
  expect(await heldBy(asha)).toBeNull();
  await call('organiser', 'import_team_accounts($1,$2::jsonb,false)', [w.eventId, JSON.stringify([{ row: 1, team: '1', name: 'asha rao', email: EMAIL.member1, role: '' }])]);
  expect(await heldBy(asha)).toBe(ashaPass.id);
});

it('a student whose account holds its pass reads it without a lock or a write', async () => {
  await save('mgr1', 'Asha Rao', EMAIL.member1);
  await signIn('member1');
  await w.db.exec(`create function pass_test_no_write() returns trigger language plpgsql as $$ begin raise exception 'written for the test'; end $$;
    create trigger pass_test_no_write_passes before insert or update or delete on passes for each statement execute function pass_test_no_write();
    create trigger pass_test_no_write_accounts before insert or update or delete on team_accounts for each statement execute function pass_test_no_write();`);
  try {
    const got = (await as(w.db, 'member1', (q) => q(`select s.r, (select count(*)::int from pg_locks where locktype='advisory' and pid=pg_backend_pid()) n
      from (select my_pass($1) r offset 0) s`, [w.eventId]))).rows[0];
    expect(got.r.state).toBe('ready');
    expect(got.n).toBe(0);
  } finally {
    await w.db.exec('drop trigger pass_test_no_write_passes on passes; drop trigger pass_test_no_write_accounts on team_accounts; drop function pass_test_no_write();');
  }
  // An unmatched account on a team with a list does sync, and takes the team's lock to do it.
  await save('mgr1', 'Nobody Listed', EMAIL.member1b);
  await signIn('member1b');
  const other = (await as(w.db, 'member1b', (q) => q(`select s.r, (select count(*)::int from pg_locks where locktype='advisory' and pid=pg_backend_pid()) n
    from (select my_pass($1) r offset 0) s`, [w.eventId]))).rows[0];
  expect(other.r.state).toBe('unmatched');
  expect(other.n).toBe(1);
});

it('one lock key, written once', async () => {
  const fns = (await w.db.query<any>("select proname from pg_proc where pronamespace='public'::regnamespace and prosrc like '%stem_racing_pass_sync%'")).rows.map((r: any) => r.proname);
  expect(fns).toEqual(['pass_sync_lock']);
});

// Review fixes to 0063.
it('a matched team manager keeps their manager pass while their student pass is orphaned, and gives it up when it is live again', async () => {
  const own = await save('organiser', 'Dev Shah', EMAIL.mgr1);
  await signIn('mgr1');
  const dev = await passOf('Dev Shah');
  expect((await teamPasses()).passes.filter((p: any) => p.kind === 'manager')).toEqual([]);
  // The member is removed: the pass is kept for a week and still held, but it is not live, so the manager pass comes back.
  await setMembers([member('m1', 'Asha Rao')]);
  expect(await heldBy(own)).toBe(dev.id);
  const back = (await teamPasses()).passes.filter((p: any) => p.kind === 'manager');
  expect(back).toEqual([expect.objectContaining({ mine: true })]);
  expect((await myPass('mgr1')).passes.map((p: any) => p.kind)).toEqual(['manager']);
  // Its door checks follow when the member comes back and the student pass is live again.
  await call('mgr1', 'set_manager_pass_name($1,$2)', [back[0].id, 'Dev Shah']);
  const secret = await call<string>('mgr1', 'present_pass($1)', [back[0].id]);
  const checkId = randomUUID();
  expect((await call('organiser', 'check_pass($1,$2,$3,$4,$5)', [w.eventId, code(secret, back[0].id), 'Main gate', checkId, 'phone-a'])).result).toBe('genuine');
  await setMembers([member('m1', 'Asha Rao'), member('m7', 'Dev Shah', 'Team Principal', 'retaken')]);
  expect((await teamPasses()).passes.filter((p: any) => p.kind === 'manager')).toEqual([]);
  expect((await w.db.query<any>('select pass_id from pass_checks where id=$1', [checkId])).rows[0].pass_id).toBe(dev.id);
});

it('an orphaned pass an account holds is re-linked by name only, never by portrait alone', async () => {
  const asha = await save('mgr1', 'Asha Rao', EMAIL.member1);
  const held = await passOf('Asha Rao');
  expect(await heldBy(asha)).toBe(held.id);
  // A different person with Asha's portrait: not Asha's pass.
  await setMembers([member('m2', 'Dev Shah', 'Team Principal'), member('m8', 'Someone Else', 'Design Engineer', 'm1')]);
  const other = await passOf('Someone Else');
  expect(other.id).not.toBe(held.id);
  expect(await heldBy(asha)).toBe(held.id);
  // The same name is the same person, whatever the portrait.
  await setMembers([member('m2', 'Dev Shah', 'Team Principal'), member('m8', 'Someone Else', 'Design Engineer', 'm1'), member('m9', 'asha rao', 'Design Engineer', 'retaken')]);
  expect((await passOf('asha rao')).id).toBe(held.id);
  // A pass no account holds still follows its portrait.
  const devPass = await passOf('Dev Shah');
  await setMembers([member('m8', 'Someone Else', 'Design Engineer', 'm1'), member('m9', 'asha rao', 'Design Engineer', 'retaken'), member('m10', 'Devendra Shah', 'Team Principal', 'm2')]);
  expect((await passOf('Devendra Shah')).id).toBe(devPass.id);
});

it('takes the event before any pass row or team lock, and works out the teams before locking the events', async () => {
  const src = async (fn: string) => (await w.db.query<any>('select prosrc from pg_proc where proname=$1 order by oid desc limit 1', [fn])).rows[0].prosrc as string;
  const claim = await src('claim_event_invitations');
  expect(claim.indexOf('into evs,tms')).toBeGreaterThan(0);
  expect(claim.indexOf('into evs,tms')).toBeLessThan(claim.indexOf('for key share'));
  expect(claim.indexOf('for key share')).toBeLessThan(claim.indexOf('pass_sync_lock'));
  for (const fn of ['pass_link', 'my_pass_link', 'claim_pass']) {
    const s = await src(fn);
    const row = Math.min(...['for update', 'pass_guard('].map((k) => s.indexOf(k)).filter((i) => i >= 0));
    expect(s.indexOf('for key share'), fn).toBeGreaterThan(0);
    expect(s.indexOf('for key share'), fn).toBeLessThan(row);
  }
});

// Final review I1: an account whose pass is orphaned counts as unmatched everywhere.
/** Asha's account holds her pass; she is then removed and added again as "Asha Rao Kumar" with the same portrait. */
async function reAddedUnderCorrectedName() {
  const asha = await save('mgr1', 'Asha Rao', EMAIL.member1);
  await signIn('member1');
  const old = await passOf('Asha Rao');
  expect(await heldBy(asha)).toBe(old.id);
  await setMembers([member('m2', 'Dev Shah', 'Team Principal')]);
  await setMembers([member('m2', 'Dev Shah', 'Team Principal'), member('m9', 'Asha Rao Kumar', 'Design Engineer', 'm1')]);
  const fresh = await passOf('Asha Rao Kumar');
  expect(fresh.id).not.toBe(old.id);
  return { asha, old, fresh };
}

it('an account whose member is re-added under a corrected name is listed unmatched, and can be matched by hand', async () => {
  const { asha, fresh } = await reAddedUnderCorrectedName();
  expect(fresh.accountId).toBeNull();
  const listed = (await call<any[]>('mgr1', 'list_team_accounts($1,$2)', [w.eventId, w.team1])).find((a) => a.accountId === asha);
  expect(listed.passId).toBeNull();
  expect((await call<any[]>('organiser', 'list_team_accounts($1,$2)', [w.eventId, w.team1])).find((a) => a.accountId === asha).passId).toBeNull();
  expect(await myPass('member1')).toEqual({ state: 'unmatched', passes: [] });
  await match('mgr1', asha, fresh.id);
  expect(await heldBy(asha)).toBe(fresh.id);
  expect((await passOf('Asha Rao Kumar')).accountId).toBe(asha);
  expect((await myPass('member1')).passes.map((p: any) => p.passId)).toEqual([fresh.id]);
});

it('an account whose member is re-added under a corrected name is matched again when its own name is corrected', async () => {
  const { asha, fresh } = await reAddedUnderCorrectedName();
  await save('mgr1', 'Asha Rao Kumar', EMAIL.member1, w.team1, asha);
  expect(await heldBy(asha)).toBe(fresh.id);
  expect((await call<any[]>('mgr1', 'list_team_accounts($1,$2)', [w.eventId, w.team1])).find((a) => a.accountId === asha).passId).toBe(fresh.id);
  expect((await myPass('member1')).passes.map((p: any) => p.passId)).toEqual([fresh.id]);
});

it('my_pass brings in line an account whose pass is orphaned', async () => {
  const { asha, fresh } = await reAddedUnderCorrectedName();
  // The account's name is corrected directly, with nothing syncing the team: My ID card does it.
  await w.db.query('update team_accounts set name=$2 where id=$1', [asha, 'Asha Rao Kumar']);
  expect((await myPass('member1')).passes.map((p: any) => p.passId)).toEqual([fresh.id]);
  expect(await heldBy(asha)).toBe(fresh.id);
});

it('two same-name students re-added under a corrected name are still left alone', async () => {
  await setMembers([member('m1', 'Asha K'), member('m3', 'Asha K', 'Engineer', 'other'), member('m2', 'Dev Shah')]);
  const a = await save('mgr1', 'Asha K', 'asha1@x.test'), b = await save('mgr1', 'Asha K', 'asha2@x.test');
  const [p1, p3] = (await teamPasses()).passes.filter((p: any) => p.name === 'Asha K');
  await match('mgr1', a, p1.id);
  await match('mgr1', b, p3.id);
  // Both removed and added again as "Asha Kumar" with their portraits, then both accounts corrected to match.
  await setMembers([member('m2', 'Dev Shah')]);
  await setMembers([member('m2', 'Dev Shah'), member('m11', 'Asha Kumar', 'Design Engineer', 'm1'), member('m13', 'Asha Kumar', 'Engineer', 'other')]);
  await save('mgr1', 'Asha Kumar', 'asha1@x.test', w.team1, a);
  await save('mgr1', 'Asha Kumar', 'asha2@x.test', w.team1, b);
  await teamPasses();
  const fresh = (await teamPasses()).passes.filter((p: any) => p.name === 'Asha Kumar');
  expect(fresh).toHaveLength(2);
  expect(fresh.map((p: any) => p.accountId)).toEqual([null, null]);
  const listed = (await call<any[]>('mgr1', 'list_team_accounts($1,$2)', [w.eventId, w.team1])).filter((x) => x.accountId === a || x.accountId === b);
  expect(listed.map((x) => x.passId)).toEqual([null, null]);
});
