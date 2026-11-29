import { describe, expect, it } from 'vitest';
import { ApiError, cardFor, parsePassLink, passLinkUrl } from '../../src/api';
import { MemoryApi } from '../../src/api/memory';
import { codeAt, importSecret, parsePassCode, passCode, macFor } from '../../src/pass/code';

const ORG = 'org@x.test', MGR = 'mgr@x.test', JUDGE = 'judge@x.test';
const JPEG = btoa('\xff\xd8\xff\xe0' + 'x'.repeat(40));
const member = (id: string, name: string, pic = id) => ({ id, name, role: 'Design Engineer', fileName: `${id}.jpg`, photoMime: 'image/jpeg', photoBase64: btoa(`pic-${pic}`) });

async function world() {
  const api = new MemoryApi();
  api.setCreatorAllowlist([ORG]);
  await api.signIn(ORG);
  const ev = await api.createEvent({ name: 'Regional', startsOn: '2026-12-12' });
  const t1 = await api.createTeam(ev.id, { number: '1', name: 'One', school: 'First School' });
  const t2 = await api.createTeam(ev.id, { number: '2', name: 'Two' });
  await api.invite(ev.id, { email: MGR, role: 'team_manager', teamId: t1.id });
  await api.invite(ev.id, { email: JUDGE, name: 'Judge', role: 'judge', panel: 'verbal' });
  for (const e of [MGR, JUDGE]) { await api.signIn(e); await api.claimInvitations(); }
  const setMembers = (list: unknown[]) => (api as any).compulsoryAssets.set(`${ev.id}:${t1.id}`, { memberPortraits: list });
  setMembers([member('m1', 'Asha Rao'), member('m2', 'Dev Shah')]);
  await api.signIn(MGR);
  return { api, ev, t1, t2, setMembers };
}
const refused = async (p: Promise<unknown>) => { try { await p; } catch (e) { if (e instanceof ApiError) return e.code; throw e; } return 'ok'; };

describe('in-memory passes follow the database rules', () => {
  it('lists a pass for the manager and each member, to the team and staff only', async () => {
    const { api, ev, t1, t2 } = await world();
    const mine = await api.teamPasses(ev.id, t1.id);
    expect(mine.passes.map((p) => [p.kind, p.name, p.status, p.mine])).toEqual([['manager', '', 'new', true], ['student', 'Asha Rao', 'new', false], ['student', 'Dev Shah', 'new', false]]);
    expect(cardFor(mine, mine.passes[1])).toMatchObject({ passId: mine.passes[1].id, name: 'Asha Rao', team: { number: '1', name: 'One', school: 'First School' }, event: { name: 'Regional' }, stream: null });
    expect(await refused(api.teamPasses(ev.id, t2.id))).toBe('forbidden');
    await api.signIn(JUDGE);
    expect(await refused(api.teamPasses(ev.id, t1.id))).toBe('forbidden');
    await api.signIn(ORG);
    expect((await api.teamPasses(ev.id, t1.id)).passes.map((p) => p.id)).toEqual(mine.passes.map((p) => p.id));
  });

  it('claims once, checks genuine, and stops the old phone after a new link', async () => {
    const { api, ev, t1 } = await world();
    const asha = (await api.teamPasses(ev.id, t1.id)).passes[1];
    const token = await api.passLink(asha.id);
    expect(parsePassLink(new URL(passLinkUrl('https://events.example/', asha.id, token)).hash)).toEqual({ passId: asha.id, token });
    expect(await refused(api.claimPass(asha.id, 'wrong'))).toBe('forbidden');
    const phone = await api.claimPass(asha.id, token);
    expect(await refused(api.claimPass(asha.id, token))).toBe('forbidden');
    const key = await importSecret(phone.secret), code = await codeAt(key, asha.id, Date.now());
    expect(await refused(api.checkPass(ev.id, code))).toBe('forbidden');   // a manager cannot run the door
    await api.signIn(ORG);
    expect(await api.checkPass(ev.id, code, { device: 'a' })).toMatchObject({ result: 'genuine', presenter: false, firstSeenToday: null, holder: { name: 'Asha Rao', kind: 'student', team: { number: '1' } } });
    expect((await api.checkPass(ev.id, code, { device: 'a' })).result).toBe('genuine');
    expect((await api.checkPass(ev.id, code, { device: 'b' })).result).toBe('replay');
    const step = parsePassCode(code)!.step;
    expect((await api.checkPass(ev.id, passCode(asha.id, step - 9, await macFor(key, asha.id, step - 9)))).result).toBe('expired');
    expect((await api.checkPass(ev.id, passCode(asha.id, step, '0'.repeat(16)))).result).toBe('invalid');
    expect((await api.checkPass(ev.id, 'hello')).result).toBe('unknown');
    expect((await api.passArrivals(ev.id))).toMatchObject({ total: 3, arrived: [{ passId: asha.id, name: 'Asha Rao' }] });
    expect((await api.doorList(ev.id)).passes.find((p) => p.id === asha.id)).toMatchObject({ holder: phone.secret, presenter: null });
    expect(await api.passCard(asha.id, step, await macFor(key, asha.id, step))).toMatchObject({ passId: asha.id });
    await api.signIn(MGR);
    await api.passLink(asha.id);
    await api.signIn(ORG);
    expect((await api.checkPass(ev.id, await codeAt(key, asha.id, Date.now()))).result).toBe('invalid');
  });

  it('keeps a pass through a correction and lets the manager show it', async () => {
    const { api, ev, t1, setMembers } = await world();
    const asha = (await api.teamPasses(ev.id, t1.id)).passes[1];
    setMembers([member('m9', 'Asha Rao-Iyer', 'm1'), member('m2', 'Dev Shah')]);
    expect((await api.teamPasses(ev.id, t1.id)).passes[1]).toMatchObject({ id: asha.id, name: 'Asha Rao-Iyer' });
    await api.setPassPortrait(asha.id, JPEG);
    expect(await refused(api.setPassPortrait(asha.id, btoa('not a jpeg')))).toBe('invalid');
    expect((await api.teamPasses(ev.id, t1.id)).passes[1]).toMatchObject({ portrait: JPEG, portraitStale: false });
    const own = (await api.teamPasses(ev.id, t1.id)).passes[0];
    await api.setManagerPassName(own.id, '  Meera   Nair ');
    expect(await refused(api.setManagerPassName(asha.id, 'x'))).toBe('invalid');
    const shown = await importSecret(await api.presentPass(asha.id)), mineKey = await importSecret(await api.presentPass(own.id));
    await api.signIn(ORG);
    expect(await api.checkPass(ev.id, await codeAt(shown, asha.id, Date.now()))).toMatchObject({ result: 'genuine', presenter: true });
    expect(await api.checkPass(ev.id, await codeAt(mineKey, own.id, Date.now()))).toMatchObject({ result: 'genuine', presenter: false, holder: { name: 'Meera Nair', role: 'Team Manager' } });
    expect(await api.passPulseKey(ev.id)).toMatch(/^[0-9a-f]{64}$/);
    await api.signIn(MGR);
    expect(await refused(api.passPulseKey(ev.id))).toBe('forbidden');
    await api.signIn(JUDGE);
    expect(await api.passPulseKey(ev.id)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('follows the team: a corrected member keeps the pass, a removed manager loses theirs', async () => {
    const { api, ev, t1, setMembers } = await world();
    const passes = (await api.teamPasses(ev.id, t1.id)).passes, own = passes[0], asha = passes[1];
    const phone = await importSecret((await api.claimPass(asha.id, await api.passLink(asha.id))).secret);
    await api.setManagerPassName(own.id, 'Meera Nair');
    const mine = await importSecret(await api.presentPass(own.id));
    // Removed, the page opened, then added again under a new id: still the same pass on the same phone.
    setMembers([member('m2', 'Dev Shah')]);
    expect((await api.teamPasses(ev.id, t1.id)).passes.map((p) => p.name)).toEqual(['Meera Nair', 'Dev Shah']);
    setMembers([member('m2', 'Dev Shah'), member('m9', 'Asha Rao', 'retaken')]);
    await api.signIn(ORG);
    expect(await api.checkPass(ev.id, await codeAt(phone, asha.id, Date.now()))).toMatchObject({ result: 'genuine', holder: { name: 'Asha Rao' } });
    expect((await api.checkPass(ev.id, await codeAt(mine, own.id, Date.now()))).result).toBe('genuine');
    const role = (await api.listRoles(ev.id)).find((r) => r.role === 'team_manager')!;
    await api.removeRole(role.id);
    expect((await api.checkPass(ev.id, await codeAt(mine, own.id, Date.now()), { device: 'b' })).result).toBe('invalid');
    expect((await api.doorList(ev.id)).passes.some((p) => p.id === own.id)).toBe(false);
  });

  it('keeps a small portrait marked out of date when the member\'s picture changed while it was being made', async () => {
    const { api, ev, t1, setMembers } = await world();
    const seen = (await api.teamPasses(ev.id, t1.id)).passes[1];
    expect(seen.sourceHash).toBeTruthy();
    expect(seen.sourceHash!.length).toBeLessThan(40);   // a fingerprint of the picture, not the picture
    setMembers([member('m1', 'Asha Rao', 'retaken'), member('m2', 'Dev Shah')]);
    await api.setPassPortrait(seen.id, JPEG, seen.sourceHash);
    const after = (await api.teamPasses(ev.id, t1.id)).passes[1];
    expect(after).toMatchObject({ portrait: JPEG, portraitStale: true });
    await api.setPassPortrait(seen.id, JPEG, after.sourceHash);
    expect((await api.teamPasses(ev.id, t1.id)).passes[1].portraitStale).toBe(false);
  });

  it('shares one presenter secret, and lets a manager send their own pass to their phone', async () => {
    const { api, ev, t1 } = await world();
    const passes = (await api.teamPasses(ev.id, t1.id)).passes, own = passes[0], asha = passes[1];
    const first = await api.presentPass(asha.id);
    expect(await api.presentPass(asha.id)).toBe(first);
    await api.signIn(ORG);
    expect(await api.presentPass(asha.id)).toBe(first);
    await api.signIn(MGR);
    await api.resetPass(asha.id);
    expect(await api.presentPass(asha.id)).not.toBe(first);
    // A manager's pass has nothing to show or send until it carries their name.
    expect(await refused(api.presentPass(own.id))).toBe('invalid');
    expect(await refused(api.passLink(own.id))).toBe('invalid');
    await api.setManagerPassName(own.id, 'Meera Nair');
    const token = await api.passLink(own.id);
    expect((await api.teamPasses(ev.id, t1.id)).passes[0]).toMatchObject({ kind: 'manager', status: 'sent' });
    const got = await api.claimPass(own.id, token);
    expect(got.card).toMatchObject({ kind: 'manager', role: 'Team Manager' });
    expect((await api.teamPasses(ev.id, t1.id)).passes[0]).toMatchObject({ status: 'claimed' });
  });
});

describe('in-memory accounts follow the orphaned-pass rule of 0063', () => {
  const MEMBER = 'member@x.test';
  it('lists an account whose member was re-added under a corrected name as unmatched, and matches it again by its corrected name', async () => {
    const { api, ev, t1, setMembers } = await world();
    const asha = await api.saveTeamAccount(ev.id, t1.id, { name: 'Asha Rao', email: MEMBER });
    const old = (await api.teamPasses(ev.id, t1.id)).passes.find((p) => p.name === 'Asha Rao')!;
    expect(old.accountId).toBe(asha);
    // Removed, then added again as "Asha Rao Kumar" with the same portrait: a new pass.
    setMembers([member('m2', 'Dev Shah')]);
    await api.teamPasses(ev.id, t1.id);
    setMembers([member('m2', 'Dev Shah'), member('m9', 'Asha Rao Kumar', 'm1')]);
    const fresh = (await api.teamPasses(ev.id, t1.id)).passes.find((p) => p.name === 'Asha Rao Kumar')!;
    expect(fresh.id).not.toBe(old.id);
    expect(fresh.accountId).toBeNull();
    expect((await api.listTeamAccounts(ev.id, t1.id)).find((a) => a.accountId === asha)!.passId).toBeNull();
    await api.saveTeamAccount(ev.id, t1.id, { accountId: asha, name: 'Asha Rao Kumar', email: MEMBER });
    expect((await api.listTeamAccounts(ev.id, t1.id)).find((a) => a.accountId === asha)!.passId).toBe(fresh.id);
  });
  it('keeps an orphaned pass an account holds while the member may be being corrected, and re-links it by name only', async () => {
    const { api, ev, t1, setMembers } = await world();
    const asha = await api.saveTeamAccount(ev.id, t1.id, { name: 'Asha Rao', email: MEMBER });
    const old = (await api.teamPasses(ev.id, t1.id)).passes.find((p) => p.name === 'Asha Rao')!;
    setMembers([member('m2', 'Dev Shah')]);
    await api.teamPasses(ev.id, t1.id);
    // Someone else with Asha's portrait does not get her pass; Asha back under her name does.
    setMembers([member('m2', 'Dev Shah'), member('m8', 'Someone Else', 'm1')]);
    expect((await api.teamPasses(ev.id, t1.id)).passes.find((p) => p.name === 'Someone Else')!.id).not.toBe(old.id);
    setMembers([member('m2', 'Dev Shah'), member('m8', 'Someone Else', 'm1'), member('m9', 'asha rao', 'retaken')]);
    const back = (await api.teamPasses(ev.id, t1.id)).passes.find((p) => p.name === 'asha rao')!;
    expect(back.id).toBe(old.id);
    expect(back.accountId).toBe(asha);
  });
});

describe('in-memory coordinator pass follows migration 0064', () => {
  const COORD = 'coord@x.test';
  /** Team 12 and 14 share a school; team 3 has another. A coordinator is marked on the teams named. */
  async function coordWorld(coordinates: Array<'12' | '14' | '3'> = ['12', '14']) {
    const api = new MemoryApi();
    api.setCreatorAllowlist([ORG]);
    await api.signIn(ORG);
    const ev = await api.createEvent({ name: 'Regional', startsOn: '2026-12-12' });
    const t12 = await api.createTeam(ev.id, { number: '12', name: 'Twelve', school: 'First School' });
    const t14 = await api.createTeam(ev.id, { number: '14', name: 'Fourteen', school: 'First School' });
    const t3 = await api.createTeam(ev.id, { number: '3', name: 'Three', school: 'Other School' });
    await api.invite(ev.id, { email: MGR, role: 'team_manager', teamId: t12.id });
    await api.invite(ev.id, { email: JUDGE, name: 'Judge', role: 'judge', panel: 'verbal' });
    for (const e of [MGR, JUDGE]) { await api.signIn(e); await api.claimInvitations(); }
    await api.signIn(ORG);
    const ids: Record<string, string> = { '12': t12.id, '14': t14.id, '3': t3.id };
    await api.importTeamAccounts(ev.id, coordinates.map((n, i) => ({ row: i + 1, team: n, name: 'Priya Menon', email: COORD, role: 'coordinator' as const })), false);
    await api.signIn(COORD); await api.claimInvitations();
    const own = async () => (await api.myPass(ev.id)).passes.find((p) => p.kind === 'coordinator')!;
    return { api, ev, t12, t14, t3, ids, own };
  }
  const publish = (api: MemoryApi, ev: { id: string }, teams: Array<{ id: string; stream: number; acts?: Array<[string, string]> }>) => {
    const streams = [{ id: 's1', name: 'Stream A' }, { id: 's2', name: 'Stream B' }];
    (api as any).schedules.set(ev.id, { revision: 1, draft: null, publishedAt: null, issues: [], history: [], published: {
      timezone: 'Asia/Kolkata', days: [{ date: '2026-12-12', opens: '08:00', closes: '18:00' }], streams, exemptions: [], resources: [],
      allocations: teams.map((t) => ({ teamId: t.id, streamId: streams[t.stream].id })),
      activities: teams.flatMap((t) => (t.acts ?? []).map(([title, start], i) => ({ id: `${t.id}-${i}`, title, kind: 'racing', scope: 'teams', streamId: null, teamIds: [t.id], panel: null, start, end: null, point: true, resourceIds: [], location: '' }))) } });
  };

  it('gives a coordinator on two teams one pass, with her teams in number order and the school where the team goes', async () => {
    const { api, ev, t12, t14, own } = await coordWorld(['14', '12']);
    expect((await api.myPass(ev.id)).state).toBe('ready');
    const pass = await own();
    expect(pass).toMatchObject({ kind: 'coordinator', name: '', role: 'Coordinator', status: 'new', stream: null,
      team: { number: null, name: 'First School', school: '' } });
    expect(pass.teams).toEqual([{ id: t12.id, number: '12', name: 'Twelve', school: 'First School' }, { id: t14.id, number: '14', name: 'Fourteen', school: 'First School' }]);
    expect((await api.myPass(ev.id)).passes).toHaveLength(1);   // no manager pass per team
  });

  it('says "and others" when her schools differ, and is the ordinary card with one team', async () => {
    const mixed = await coordWorld(['3', '12']);
    expect((await mixed.own()).team).toEqual({ number: null, name: 'Other School and others', school: '' });
    const one = await coordWorld(['3']);
    publish(one.api, one.ev, [{ id: one.t3.id, stream: 1 }]);
    expect(await one.own()).toMatchObject({ team: { number: '3', name: 'Three', school: 'Other School' }, stream: { name: 'Stream B', index: 1 } });
  });

  it('carries every team’s activities on the card with the team number, soonest first, and no stream with several teams', async () => {
    const { api, ev, t12, t14, own } = await coordWorld();
    publish(api, ev, [{ id: t12.id, stream: 0, acts: [['Racing A', '2026-12-12T06:00:00Z']] }, { id: t14.id, stream: 1, acts: [['Racing B', '2026-12-12T05:00:00Z']] }]);
    const card = await own();
    expect(card.activities.map((a) => [a.title, a.teamNumber])).toEqual([['Racing B', '14'], ['Racing A', '12']]);
    expect(card.stream).toBeNull();
    expect(card.event.days).toEqual(['2026-12-12']);
  });

  it('keeps the pass unsendable and unshowable until it has a name, like a manager’s', async () => {
    const { api, own } = await coordWorld();
    const pass = await own();
    expect(await refused(api.presentPass(pass.passId))).toBe('invalid');
    expect(await refused(api.myPassLink(pass.passId))).toBe('invalid');
    await api.setManagerPassName(pass.passId, ' Priya   Menon ');
    expect((await own()).name).toBe('Priya Menon');
    const token = await api.myPassLink(pass.passId);
    const got = await api.claimPass(pass.passId, token);
    expect(got.card).toMatchObject({ kind: 'coordinator', role: 'Coordinator', name: 'Priya Menon', team: { number: null } });
    expect((await own()).status).toBe('claimed');
  });

  it('lists her pass on the page of each of her teams for her and for staff, and never for a team’s manager', async () => {
    const { api, ev, t12, t14, t3, own } = await coordWorld();
    const id = (await own()).passId;
    for (const t of [t12, t14]) {
      const list = (await api.teamPasses(ev.id, t.id)).passes.filter((p) => p.kind === 'coordinator');
      expect(list).toEqual([expect.objectContaining({ id, role: 'Coordinator', mine: true })]);
    }
    expect(await refused(api.teamPasses(ev.id, t3.id))).toBe('forbidden');
    await api.signIn(ORG);
    expect((await api.teamPasses(ev.id, t14.id)).passes.find((p) => p.id === id)).toMatchObject({ kind: 'coordinator', mine: false });
    expect((await api.teamPasses(ev.id, t3.id)).passes.some((p) => p.kind === 'coordinator')).toBe(false);   // not one of her teams
    await api.signIn(MGR);   // a team manager of team 12 who is not a coordinator
    expect((await api.teamPasses(ev.id, t12.id)).passes.map((p) => p.kind)).not.toContain('coordinator');
  });

  it('carries her own card on the Paddock Passes page, and draws it from there as hers, not the page team’s', async () => {
    const { api, ev, t12, t14, own } = await coordWorld(['12', '14']);
    publish(api, ev, [{ id: t12.id, stream: 0, acts: [['Racing A', '2026-12-12T06:00:00Z']] }, { id: t14.id, stream: 1, acts: [['Racing B', '2026-12-12T05:00:00Z']] }]);
    const mine = await own();
    for (const t of [t12, t14]) {
      const page = await api.teamPasses(ev.id, t.id);
      const row = page.passes.find((p) => p.kind === 'coordinator')!;
      expect(row.card).toEqual({ team: mine.team, teams: mine.teams, stream: null, activities: mine.activities });
      expect(cardFor(page, row)).toMatchObject({ team: { number: null, name: 'First School' }, teams: mine.teams, stream: null, activities: mine.activities });
      for (const other of page.passes.filter((p) => p.kind !== 'coordinator')) expect(other).not.toHaveProperty('card');
    }
  });

  it('lets only her, or staff, manage her pass', async () => {
    const { api, own } = await coordWorld();
    const id = (await own()).passId;
    await api.signIn(MGR);
    for (const run of [() => api.resetPass(id), () => api.passLink(id), () => api.presentPass(id), () => api.setManagerPassName(id, 'X')]) expect(await refused(run())).toBe('forbidden');
    await api.signIn(ORG);
    await api.setManagerPassName(id, 'Priya Menon');
    expect(await refused(api.passLink(id))).toBe('ok');
  });

  it('shows the door a coordinator’s teams, lists her last, and counts her apart in the arrivals', async () => {
    const { api, ev, t12, own } = await coordWorld();
    const pass = await own();
    await api.setManagerPassName(pass.passId, 'Priya Menon');
    const phone = await api.claimPass(pass.passId, await api.myPassLink(pass.passId));
    const key = await importSecret(phone.secret);
    await api.signIn(MGR);
    await api.setManagerPassName((await api.teamPasses(ev.id, t12.id)).passes[0].id, 'Meera Nair');
    await api.signIn(ORG);
    const checked = await api.checkPass(ev.id, await codeAt(key, pass.passId, Date.now()), { gate: 'Main gate' });
    expect(checked).toMatchObject({ result: 'genuine', presenter: false, holder: { name: 'Priya Menon', role: 'Coordinator', kind: 'coordinator', team: { number: null, name: 'First School' }, stream: null } });
    expect(checked.holder!.teams!.map((t) => t.number)).toEqual(['12', '14']);
    const list = await api.doorList(ev.id);
    expect(list.passes.map((p) => p.kind)).toEqual(['manager', 'coordinator']);
    expect(list.passes[1]).toMatchObject({ id: pass.passId, team: { number: null, name: 'First School' }, hasPortrait: false, holder: phone.secret });
    expect(list.passes[1].teams!.map((t) => t.number)).toEqual(['12', '14']);
    expect(list.passes[0]).not.toHaveProperty('teams');
    const arrivals = await api.passArrivals(ev.id);
    expect(arrivals.arrived).toEqual([]);
    expect(arrivals.total).toBe(2);
    expect(arrivals.coordinators).toEqual([expect.objectContaining({ passId: pass.passId, name: 'Priya Menon', kind: 'coordinator', gate: 'Main gate' })]);
    expect(arrivals.coordinators[0].teams.map((t) => t.number)).toEqual(['12', '14']);
  });

  it('always reports a coordinators list, empty when none has arrived', async () => {
    const { api, ev } = await world();
    await api.signIn(ORG);
    expect((await api.passArrivals(ev.id)).coordinators).toEqual([]);
  });

  it('folds a team manager’s pass into the coordinator pass when the mark is set, keeping the name and the door checks', async () => {
    const { api, ev, t1 } = await world();
    const managerPass = (await api.teamPasses(ev.id, t1.id)).passes[0];
    await api.setManagerPassName(managerPass.id, 'Meera Nair');
    const phone = await api.claimPass(managerPass.id, await api.passLink(managerPass.id));
    await api.signIn(ORG);
    await api.checkPass(ev.id, await codeAt(await importSecret(phone.secret), managerPass.id, Date.now()));
    await api.importTeamAccounts(ev.id, [{ row: 1, team: '1', name: 'Meera Nair', email: MGR, role: 'coordinator' }], false);
    await api.signIn(MGR);
    const mine = (await api.myPass(ev.id)).passes;
    expect(mine.map((p) => [p.kind, p.name])).toEqual([['coordinator', 'Meera Nair']]);
    await api.signIn(ORG);
    expect((await api.passArrivals(ev.id)).coordinators.map((c) => c.name)).toEqual(['Meera Nair']);   // the earlier check moved across
    expect((await api.passArrivals(ev.id)).arrived).toEqual([]);
  });

  it('gives the coordinator pass back to a manager pass, name and all, once the mark is gone from every team', async () => {
    const { api, ev, own } = await coordWorld();
    const pass = await own();
    await api.setManagerPassName(pass.passId, 'Priya Menon');
    for (const r of (api as any).roles) if (r.role === 'team_manager' && r.email === COORD) delete r.coordinator;   // the mark cleared
    const mine = (await api.myPass(ev.id)).passes;
    expect(mine.map((p) => [p.kind, p.name, p.team.number])).toEqual([['manager', 'Priya Menon', '12'], ['manager', 'Priya Menon', '14']]);
    expect(await refused(api.myPassLink(pass.passId))).toBe('forbidden');
  });
});
