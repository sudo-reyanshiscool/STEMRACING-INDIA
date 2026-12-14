import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { as, EMAIL, ids, makeDb, seedWorld, type Who, type World } from './harness';

// The permanent owner ('admin' in the harness) stays invisible to everyone else, including when the owner also holds
// a team role or a Paddock Pass. Each reader below sees no trace of the owner's address, id or display name.

let w: World;
beforeAll(async () => { w = await seedWorld(await makeDb()); });
beforeEach(async () => { w = await seedWorld(w.db); });
afterAll(async () => w.db.close());

const call = async (who: Who | null, sql: string, params: unknown[] = []): Promise<any> => (await as(w.db, who, (q) => q(`select ${sql} r`, params))).rows[0].r;
const traces = (v: unknown) => { const s = JSON.stringify(v ?? null).toLowerCase(); return [EMAIL.admin.toLowerCase(), ids.admin, 'owner person'].filter((t) => s.includes(t)); };

beforeEach(async () => {
  await w.db.query(`insert into event_roles(id,event_id,user_id,role,team_id,email,display_name,coordinator) values(gen_random_uuid(),$1,$2,'team_manager',$3,$4,'Owner Person',true)`, [w.eventId, ids.admin, w.team1, EMAIL.admin]);
  await call('admin', 'team_passes($1,$2)', [w.eventId, w.team1]);
});

it('hides the owner from every other reader of passes and team accounts', async () => {
  // Guard against a vacuous pass: the owner really holds a coordinator pass, and the owner can see it.
  expect((await w.db.query<any>(`select count(*)::int n from passes where event_id=$1 and user_id=$2`, [w.eventId, ids.admin])).rows[0].n).toBeGreaterThan(0);
  await w.db.query(`update passes set holder_name='Owner Person' where user_id=$1`, [ids.admin]);
  expect(traces(await call('admin', 'door_list($1)', [w.eventId]))).not.toEqual([]);
  let succeeded = 0;
  for (const who of ['organiser', 'chair', 'mgr1', 'mgr2', 'judgeV', 'outsider'] as Who[]) {
    const reads: [string, () => Promise<unknown>][] = [
      ['door_list', () => call(who, 'door_list($1)', [w.eventId])],
      ['pass_arrivals', () => call(who, 'pass_arrivals($1)', [w.eventId])],
      ['team_passes', () => call(who, 'team_passes($1,$2)', [w.eventId, w.team1])],
      ['list_team_accounts', () => call(who, 'list_team_accounts($1,$2)', [w.eventId, w.team1])],
      ['event_roles', async () => (await as(w.db, who, (q) => q('select * from event_roles'))).rows],
      ['platform_access_private_directory', () => call(who, 'platform_access_private_directory()')],
    ];
    for (const [name, read] of reads) {
      let v: unknown; try { v = await read(); } catch { continue; }
      succeeded++;
      expect(traces(v), `${who} / ${name}`).toEqual([]);
    }
  }
  expect(succeeded).toBeGreaterThan(8);
});

it('still shows the owner their own pass name', async () => {
  await w.db.query(`update passes set holder_name='Owner Person' where user_id=$1`, [ids.admin]);
  expect(traces(await call('admin', 'door_list($1)', [w.eventId]))).toContain('owner person');
});
