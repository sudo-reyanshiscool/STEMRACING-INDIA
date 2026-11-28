import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/api';
import type { AccountImportRow } from '../../src/api/team-accounts';
import { MemoryApi } from '../../src/api/memory';

const ORG = 'org@x.test', MEMBER = 'member1@x.test', MEMBER2 = 'member2@x.test', MGR = 'mgr1@x.test', COORD = 'coord@x.test', JUDGE = 'judgev@x.test';
const rowOf = (n: number, team: string, name: string, email: string, role: AccountImportRow['role'] = ''): AccountImportRow => ({ row: n, team, name, email, role });

async function world() {
  const api = new MemoryApi();
  api.setCreatorAllowlist([ORG]);
  await api.signIn(ORG);
  const ev = await api.createEvent({ name: 'Nationals', startsOn: '2026-11-01' });
  const t1 = await api.createTeam(ev.id, { number: '1', name: 'One' });
  const t2 = await api.createTeam(ev.id, { number: '2', name: 'Two' });
  return { api, ev, t1, t2 };
}
const message = async (p: Promise<unknown>) => { try { await p; } catch (e) { if (e instanceof ApiError) return `${e.code}: ${e.message}`; throw e; } return 'ok'; };

describe('team accounts in memory', () => {
  it('gives an imported member a team_member role on their team', async () => {
    const { api, ev, t1 } = await world();
    const out = await api.importTeamAccounts(ev.id, [rowOf(1, '1', 'Asha', MEMBER, 'member')], false);
    expect(out).toMatchObject({ added: 1, changed: 0, unchanged: 0, demoted: [], errors: [] });
    await api.signIn(MEMBER);
    const roles = await api.myRoles(ev.id);
    expect(roles).toEqual([expect.objectContaining({ id: `member:${ev.id}:${t1.id}`, eventId: ev.id, role: 'team_member', panel: null, teamId: t1.id, email: MEMBER, name: 'Asha' })]);
    expect((await api.listEvents()).map(e => e.id)).toEqual([ev.id]);
  });
  it('writes nothing on a dry run, and counts a rerun as unchanged', async () => {
    const { api, ev, t1 } = await world();
    const rows = [rowOf(1, '1', 'Asha', MEMBER)];
    expect(await api.importTeamAccounts(ev.id, rows, true)).toMatchObject({ added: 1 });
    expect(await api.listTeamAccounts(ev.id, t1.id)).toEqual([]);
    await api.importTeamAccounts(ev.id, rows, false);
    expect(await api.importTeamAccounts(ev.id, rows, false)).toMatchObject({ added: 0, unchanged: 1 });
    expect(await api.importTeamAccounts(ev.id, [rowOf(1, '1', 'Asha K', MEMBER)], false)).toMatchObject({ changed: 1 });
    expect(await api.listTeamAccounts(ev.id)).toEqual([{ accountId: expect.any(String), teamId: t1.id, kind: 'member', name: 'Asha K', email: MEMBER, signedIn: false, passId: null }]);
  });
  it('rejects a real import with an unknown team and writes nothing', async () => {
    const { api, ev } = await world();
    const rows = [rowOf(1, '1', 'Asha', MEMBER), rowOf(2, '9', 'Ben', MEMBER2)];
    expect(await api.importTeamAccounts(ev.id, rows, true)).toMatchObject({ added: 1, errors: [{ row: 2, message: 'Team 9 is not in this event.' }] });
    const failure = await api.importTeamAccounts(ev.id, rows, false).catch((e) => e);
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure.code).toBe('invalid');
    expect(await api.listTeamAccounts(ev.id)).toEqual([]);
  });
  it('uses the database messages for the other rules', async () => {
    const { api, ev } = await world();
    const errs = async (rows: AccountImportRow[]) => (await api.importTeamAccounts(ev.id, rows, true)).errors.map(e => e.message);
    expect(await errs([rowOf(1, '1', 'A', 'nope')])).toEqual(['Row has an address that is not an email address.']);
    expect(await errs([rowOf(1, '1', 'A', MEMBER, 'boss' as never)])).toEqual(['Row has a role that is not member, manager or coordinator.']);
    expect(await errs([rowOf(1, '1', '  ', MEMBER)])).toEqual(['Row needs a name of up to 100 characters.']);
    expect(await errs([rowOf(1, '1', 'A', MEMBER), rowOf(2, '1', 'B', MEMBER.toUpperCase())])).toEqual(['This address appears twice for team 1.']);
    expect(await errs([rowOf(1, '1', 'A', MEMBER), rowOf(2, '2', 'B', MEMBER)])).toEqual(['This address is already on team 1.']);
    const many = Array.from({ length: 13 }, (_, i) => rowOf(i + 1, '1', `S${i}`, `s${i}@x.test`));
    // Like the database, every row of the over-full team is reported.
    expect(await errs(many)).toEqual(Array(13).fill('Team 1 would have more than 12 students.'));
    await api.importTeamAccounts(ev.id, [rowOf(1, '1', 'A', MEMBER)], false);
    expect(await errs([rowOf(1, '2', 'A', MEMBER)])).toEqual(['This address is already on team 1.']);
  });
  it('refuses staff addresses and keeps a coordinator out of the students', async () => {
    const { api, ev, t1 } = await world();
    await api.invite(ev.id, { email: JUDGE, name: 'J', role: 'judge', panel: 'verbal' });
    expect((await api.importTeamAccounts(ev.id, [rowOf(1, '1', 'J', JUDGE)], true)).errors).toEqual([{ row: 1, message: 'This address is already event staff.' }]);
    await api.importTeamAccounts(ev.id, [rowOf(1, '1', 'Coach', COORD, 'coordinator')], false);
    expect((await api.listTeamAccounts(ev.id, t1.id))).toEqual([expect.objectContaining({ accountId: null, kind: 'coordinator', email: COORD })]);
    expect((await api.importTeamAccounts(ev.id, [rowOf(1, '1', 'Coach', COORD)], true)).errors).toEqual([{ row: 1, message: 'A coordinator cannot also be a student on the team.' }]);
    expect(await message(api.saveTeamAccount(ev.id, t1.id, { name: 'Coach', email: COORD }))).toBe('invalid: A coordinator cannot also be a student on the team.');
  });
  it('demotes a manager listed as a member', async () => {
    const { api, ev, t1 } = await world();
    await api.importTeamAccounts(ev.id, [rowOf(1, '1', 'Head', MGR, 'manager')], false);
    expect(await api.listTeamAccounts(ev.id, t1.id)).toEqual([expect.objectContaining({ kind: 'manager', email: MGR })]);
    const dry = await api.importTeamAccounts(ev.id, [rowOf(1, '1', 'Head', MGR, 'member')], true);
    expect(dry).toMatchObject({ changed: 1, demoted: [{ team: '1', name: 'Head', email: MGR }] });
    await api.importTeamAccounts(ev.id, [rowOf(1, '1', 'Head', MGR, 'member')], false);
    expect(await api.listTeamAccounts(ev.id, t1.id)).toEqual([expect.objectContaining({ kind: 'member', email: MGR })]);
  });
  it('adds, corrects and removes one account, with the limit message', async () => {
    const { api, ev, t1 } = await world();
    const id = await api.saveTeamAccount(ev.id, t1.id, { name: 'Asha', email: MEMBER });
    expect(await api.saveTeamAccount(ev.id, t1.id, { accountId: id, name: 'Asha K', email: MEMBER2 })).toBe(id);
    expect((await api.listTeamAccounts(ev.id, t1.id))[0]).toMatchObject({ accountId: id, name: 'Asha K', email: MEMBER2 });
    await api.removeTeamAccount(id);
    expect(await api.listTeamAccounts(ev.id, t1.id)).toEqual([]);
    for (let i = 0; i < 12; i++) await api.saveTeamAccount(ev.id, t1.id, { name: `S${i}`, email: `s${i}@x.test` });
    expect(await message(api.saveTeamAccount(ev.id, t1.id, { name: 'Extra', email: 'extra@x.test' }))).toBe('invalid: a team has at most 12 student accounts');
  });
  it('lets only staff import, and a manager see only their own team', async () => {
    const { api, ev, t1, t2 } = await world();
    await api.importTeamAccounts(ev.id, [rowOf(1, '1', 'Head', MGR, 'manager'), rowOf(2, '2', 'Other', MEMBER2)], false);
    await api.signIn(MGR);
    await api.claimInvitations();
    expect(await message(api.importTeamAccounts(ev.id, [], true))).toMatch(/^forbidden/);
    expect(await message(api.listTeamAccounts(ev.id))).toMatch(/^forbidden/);
    expect(await message(api.listTeamAccounts(ev.id, t2.id))).toMatch(/^forbidden/);
    expect((await api.listTeamAccounts(ev.id, t1.id)).map(a => a.email)).toEqual([MGR]);
    await api.signIn(MEMBER2);
    expect(await message(api.listTeamAccounts(ev.id, t2.id))).toMatch(/^forbidden/);
  });
});
