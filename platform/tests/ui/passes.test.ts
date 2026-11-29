// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../src/api';
import { eventNav } from '../../src/ui/event-nav';
import { passesScreen } from '../../src/ui/passes';
import { parseHash, routeHref } from '../../src/ui/router';
import { makeCtx, text } from './helpers';
import { JPEG, PASS_EMAILS, passWorld, settle, useNodeCrypto } from './pass-helpers';

beforeAll(useNodeCrypto);
const leavers: Array<() => void> = [];
async function open(w: Awaited<ReturnType<typeof passWorld>>, deps: Parameters<typeof passesScreen>[2] = {}) {
  const { ctx, leaves } = makeCtx(w.api);
  const root = await passesScreen(ctx, w.ev.id, { origin: 'https://events.example.test', shader: false, confirm: () => true, makePortrait: async () => null, ...deps });
  document.body.append(root); leavers.push(...leaves);
  await settle();
  return root;
}
const names = (root: Element) => [...root.querySelectorAll('.passes-row .pass-card__name')].map(text);
const button = (root: Element, label: string) => [...root.querySelectorAll('button')].find((b) => text(b).trim() === label) as HTMLButtonElement;
const pick = async (root: Element, name: string) => { ([...root.querySelectorAll('.passes-row__item')].find((i) => text(i).includes(name)) as HTMLElement).click(); await settle(); };
afterEach(() => { leavers.splice(0).forEach((f) => f()); document.body.replaceChildren(); vi.restoreAllMocks(); });

describe('the Paddock Passes page', () => {
  it('shows a manager their own team as cards, their own pass first, with no team to choose', async () => {
    const w = await passWorld();
    const root = await open(w);
    expect(text(root.querySelector('h1')!)).toBe('Paddock Passes');
    expect(names(root)).toEqual(['Team Manager', 'Asha Rao', 'Dev Shah']);
    expect(root.querySelector('select')).toBeNull();
    expect(text(root.querySelector('.passes-row .pass-card__number')!)).toBe('1');
  });

  it('makes a link to send to a student’s phone, with a code to scan', async () => {
    const w = await passWorld();
    const root = await open(w);
    await pick(root, 'Asha Rao');
    expect(text(root.querySelector('.passes-panel')!)).toContain('Not sent yet');
    button(root, 'Send to phone').click(); await settle();
    const link = (root.querySelector('.passes-send input') as HTMLInputElement).value;
    expect(link).toMatch(/^https:\/\/events\.example\.test\/pass\/#[0-9a-f-]{36}\.[0-9a-f]{64}$/);
    expect(root.querySelector('.passes-send canvas')).not.toBeNull();
    expect(text(root.querySelector('.passes-panel')!)).toContain('Link sent');
    const [id, token] = link.split('#')[1].split('.');
    expect((await w.api.claimPass(id, token)).card.name).toBe('Asha Rao');   // the link really opens the pass
  });

  it('asks before replacing a pass that is already on a phone', async () => {
    const w = await passWorld();
    const phone = await w.onPhone('Asha Rao');
    const confirm = vi.fn(() => false);
    const root = await open(w, { confirm });
    await pick(root, 'Asha Rao');
    expect(text(root.querySelector('.passes-panel')!)).toContain('On a phone since');
    button(root, 'Send to phone').click(); await settle();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(root.querySelector('.passes-send')).toBeNull();
    await w.api.signIn(PASS_EMAILS.org);
    expect((await w.api.checkPass(w.ev.id, await phone.code())).result).toBe('genuine');   // the phone still works
  });

  it('resets a pass after asking, so the old phone stops working', async () => {
    const w = await passWorld();
    const phone = await w.onPhone('Dev Shah');
    const confirm = vi.fn(() => true);
    const root = await open(w, { confirm });
    await pick(root, 'Dev Shah');
    button(root, 'Reset pass').click(); await settle();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(text(root.querySelector('.passes-panel')!)).toContain('Not sent yet');
    await w.api.signIn(PASS_EMAILS.org);
    expect((await w.api.checkPass(w.ev.id, await phone.code())).result).toBe('invalid');
  });

  it('shows a student’s pass full screen from the manager’s phone, with a working entry code', async () => {
    const w = await passWorld();
    const root = await open(w);
    await pick(root, 'Asha Rao');
    button(root, 'Show this pass').click(); await settle();
    const show = document.querySelector('.passes-show')!;
    expect(show.getAttribute('role')).toBe('dialog');
    expect(text(show.querySelector('.pass-card__name')!)).toBe('Asha Rao');
    (show.querySelector('.pass-card') as HTMLElement).click(); await settle();
    const code = (show.querySelector('.pass-card__qr-tile canvas') as HTMLCanvasElement).dataset.code!;
    await w.api.signIn(PASS_EMAILS.org);
    expect(await w.api.checkPass(w.ev.id, code)).toMatchObject({ result: 'genuine', presenter: true });
    button(show, 'Close').click();
    expect(document.querySelector('.passes-show')).toBeNull();
  });

  it('lets the manager put their name on their own pass', async () => {
    const w = await passWorld();
    const root = await open(w);
    const input = root.querySelector('.passes-panel input[type="text"]') as HTMLInputElement;
    input.value = '  Meera   Iyer ';
    button(root, 'Save name').click(); await settle();
    expect(names(root)[0]).toBe('Meera Iyer');
    expect(button(root, 'Show my pass')).toBeTruthy();
    expect(button(root, 'Send to phone')).toBeUndefined();
  });

  it('asks a manager for their name before their pass can be shown or sent', async () => {
    const w = await passWorld();
    const root = await open(w);
    expect(button(root, 'Show my pass').disabled).toBe(true);
    expect(button(root, 'Send to my phone').disabled).toBe(true);
    expect(text(root.querySelector('.passes-panel')!)).toContain('Add your name first');
    const input = root.querySelector('.passes-panel input[type="text"]') as HTMLInputElement;
    input.value = 'Meera Iyer';
    button(root, 'Save name').click(); await settle();
    expect(button(root, 'Show my pass').disabled).toBe(false);
    expect(button(root, 'Send to my phone').disabled).toBe(false);
    expect(text(root.querySelector('.passes-panel')!)).not.toContain('Add your name first');
  });

  it('does not call a card\'s portrait up to date if the member\'s picture changed while it was being made', async () => {
    const w = await passWorld();
    const key = `${w.ev.id}:${w.t1.id}`, assets = (w.api as unknown as { compulsoryAssets: Map<string, { memberPortraits: Array<Record<string, string>> }> }).compulsoryAssets;
    // While the page is shrinking Asha's portrait, the team replaces it on the submission page.
    const makePortrait = vi.fn(async () => {
      const list = assets.get(key)!.memberPortraits;
      assets.set(key, { memberPortraits: list.map((m) => (m.id === 'm1' ? { ...m, photoBase64: btoa('retaken') } : m)) });
      return JPEG;
    });
    await open(w, { makePortrait });
    const asha = (await w.api.teamPasses(w.ev.id, w.t1.id)).passes.find((p) => p.name === 'Asha Rao')!;
    expect(asha.portrait).toBe(JPEG);
    expect(asha.portraitStale).toBe(true);   // so it is made again, from the new picture, next time the page opens
  });

  it('lets a manager send their own pass to their phone, where it works without signal', async () => {
    const w = await passWorld();
    await w.api.setManagerPassName((await w.api.teamPasses(w.ev.id, w.t1.id)).passes[0].id, 'Meera Iyer');
    const root = await open(w);
    expect(text(root.querySelector('.passes-panel')!)).toContain('Send it to your phone');
    button(root, 'Send to my phone').click(); await settle();
    const link = (root.querySelector('.passes-send input') as HTMLInputElement).value;
    expect(text(root.querySelector('.passes-send')!)).toContain('Point your phone camera at this code');
    expect(text(root.querySelector('.passes-panel')!)).toContain('Link sent');
    const [id, token] = link.split('#')[1].split('.');
    expect((await w.api.claimPass(id, token)).card).toMatchObject({ kind: 'manager', role: 'Team Manager' });
    // An organiser at the help desk can do the same for a manager; another person's pass says whose it is.
    await w.api.signIn(PASS_EMAILS.org);
    const desk = await open(w);
    expect(text(desk.querySelector('.passes-panel')!)).toContain('On a phone since');
    expect(button(desk, 'Send to their phone')).toBeTruthy();
  });

  it('keeps a shown pass in step with the server clock, not this phone’s', async () => {
    const w = await passWorld();
    vi.spyOn(w.api, 'passClock').mockImplementation(async () => Date.now() + 90_000);
    const root = await open(w);
    await pick(root, 'Asha Rao');
    button(root, 'Show this pass').click(); await settle();
    const show = document.querySelector('.passes-show')!;
    (show.querySelector('.pass-card') as HTMLElement).click(); await settle();
    const code = (show.querySelector('.pass-card__qr-tile canvas') as HTMLCanvasElement).dataset.code!;
    expect(Number(code.split('.')[2])).toBe(Math.floor((Date.now() + 90_000) / 30_000));
    button(show, 'Close').click();
  });

  it('makes the small portrait for each card from the submitted one', async () => {
    const w = await passWorld();
    const makePortrait = vi.fn(async () => JPEG);
    const root = await open(w, { makePortrait });
    await settle(12);
    expect(makePortrait).toHaveBeenCalledTimes(2);
    expect(root.querySelectorAll('.passes-row .pass-card__photo img')).toHaveLength(2);
    expect((await w.api.teamPasses(w.ev.id, w.t1.id)).passes.filter((p) => p.portraitStale)).toHaveLength(0);
  });

  it('gives organisers and the Chair a team to choose, as a help desk', async () => {
    const w = await passWorld();
    await w.api.signIn(PASS_EMAILS.org);
    const root = await open(w);
    const select = root.querySelector('select') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['1 · Velocity', '2 · Apex']);
    expect(names(root)).toEqual(['Team Manager', 'Asha Rao', 'Dev Shah']);
    select.value = w.t2.id; select.dispatchEvent(new Event('change')); await settle();
    expect(names(root)).toEqual([]);
    expect(text(root)).toContain('No passes for this team yet');
  });

  it('is not there for judges', async () => {
    const w = await passWorld();
    await w.api.signIn(PASS_EMAILS.judge);
    expect(text(await open(w))).toContain('Paddock Passes are available to your team and event organisers');
  });
});

describe('a coordinator’s pass on the Paddock Passes page', () => {
  const COORD = 'coord@x.test';
  async function withCoordinator() {
    const w = await passWorld();
    await w.api.signIn(PASS_EMAILS.org);
    await w.api.importTeamAccounts(w.ev.id, ['1', '2'].map((team, i) => ({ row: i + 1, team, name: 'Priya Menon', email: COORD, role: 'coordinator' as const })), false);
    await w.api.signIn(COORD); await w.api.claimInvitations();
    return w;
  }
  const panel = (root: Element) => text(root.querySelector('.passes-panel')!);

  it('is hers to name, send and show, listed first on each of her teams, with a team picker for the two', async () => {
    const w = await withCoordinator();
    const root = await open(w);
    expect(root.querySelectorAll('select[data-team-picker]')).toHaveLength(1);
    expect(names(root)).toEqual(['Coordinator', 'Team Manager', 'Asha Rao', 'Dev Shah']);   // hers first, saying what it is where the name goes; then the team's own manager
    expect((root.querySelector('.passes-row__item .pass-card__role') as HTMLElement).hidden).toBe(true);
    expect(text(root.querySelector('.passes-panel h2')!)).toBe('Coordinator');
    expect(panel(root)).toContain('Add your name first. Your pass can be shown or sent once it has your name on it.');
    expect(button(root, 'Show my pass').disabled).toBe(true);
    expect(button(root, 'Send to my phone').disabled).toBe(true);
    (root.querySelector('.passes-panel input[type="text"]') as HTMLInputElement).value = 'Priya Menon';
    button(root, 'Save name').click(); await settle();
    expect(names(root)).toEqual(['Priya Menon', 'Team Manager', 'Asha Rao', 'Dev Shah']);
    expect(panel(root)).toContain('Coordinator · Your own pass.');
    button(root, 'Send to my phone').click(); await settle();
    const [id, token] = (root.querySelector('.passes-send input') as HTMLInputElement).value.split('#')[1].split('.');
    expect((await w.api.claimPass(id, token)).card).toMatchObject({ kind: 'coordinator', name: 'Priya Menon', team: { number: null } });
    const select = root.querySelector('select[data-team-picker]') as HTMLSelectElement;
    select.value = w.t2.id; select.dispatchEvent(new Event('change')); await settle();
    expect(names(root)[0]).toBe('Priya Menon');   // the same one pass on the other team
  });

  it('lets organisers name and send it for her, in words about a coordinator', async () => {
    const w = await withCoordinator();
    await w.api.signIn(PASS_EMAILS.org);
    const root = await open(w);
    await pick(root, 'Coordinator');
    expect(panel(root)).toContain('Add the coordinator’s name first. The pass can be shown or sent once it has a name on it.');
    expect(text(root.querySelector('.passes-panel label')!)).toBe('The coordinator’s name on the pass');
    expect(button(root, 'Send to their phone').disabled).toBe(true);
    (root.querySelector('.passes-panel input[type="text"]') as HTMLInputElement).value = 'Priya Menon';
    button(root, 'Save name').click(); await settle();
    expect(panel(root)).toContain('The coordinator’s own pass. They can send it to their phone, or show it from this page.');
    button(root, 'Send to their phone').click(); await settle();
    expect(text(root.querySelector('.passes-send')!)).toContain('Keep it between you and the coordinator.');
  });

  it('draws her card as hers across both teams, in the row and when shown, not as the page team’s', async () => {
    const w = await withCoordinator();
    const root = await open(w);
    const first = root.querySelector('.passes-row__item')!;
    expect(first.querySelector('.pass-card__number')!.classList.contains('is-multi')).toBe(true);
    expect(text(first.querySelector('.pass-card__number')!)).toBe('1 2');
    expect(text(first.querySelector('.pass-card__stream')!)).toBe('Coordinator');
    expect(text(first.querySelector('.pass-card__label')!)).toBe('Teams 1, 2');
    (root.querySelector('.passes-panel input[type="text"]') as HTMLInputElement).value = 'Priya Menon';
    button(root, 'Save name').click(); await settle();
    button(root, 'Show my pass').click(); await settle();
    const shown = document.querySelector('.passes-show')!;
    expect(shown.querySelector('.pass-card__number')!.classList.contains('is-multi')).toBe(true);
    expect(text(shown.querySelector('.pass-card__stream')!)).toBe('Coordinator');
    // A team manager's card on the same page is still the team's own.
    (shown.querySelector('.passes-show__close') as HTMLButtonElement).click();
    const mgr = [...root.querySelectorAll('.passes-row__item')].find((i) => text(i).includes('Team Manager'))!;
    expect(mgr.querySelector('.pass-card__number')!.classList.contains('is-multi')).toBe(false);
    expect(text(mgr.querySelector('.pass-card__number')!)).toBe('1');
  });

  it('turns to a coordinator’s new pass with no name on it, to ask for the name', async () => {
    const w = await passWorld();
    await w.api.signIn(PASS_EMAILS.org);
    const root = await open(w);
    await pick(root, 'Asha Rao');
    // Meanwhile a coordinator is marked on the team and signs in: her pass is new on the next reload.
    await w.api.importTeamAccounts(w.ev.id, [{ row: 1, team: '1', name: 'Priya Menon', email: COORD, role: 'coordinator' }], false);
    await w.api.signIn(COORD); await w.api.claimInvitations();
    await w.api.signIn(PASS_EMAILS.org);
    button(root, 'Send to phone').click(); await settle();
    expect(text(root.querySelector('.passes-panel h2')!)).toBe('Coordinator');
    expect(panel(root)).toContain('Add the coordinator’s name first.');
  });

  it('is never listed for a team’s own manager', async () => {
    const w = await withCoordinator();
    await w.api.signIn(PASS_EMAILS.mgr);
    const root = await open(w);
    expect(names(root)).toEqual(['Team Manager', 'Asha Rao', 'Dev Shah']);
  });
});

describe('finding the pass pages', () => {
  const labels = (nav: Element) => [...nav.querySelectorAll('a')].map(text);
  it('lists them in the event menu for the people who can use them', async () => {
    const w = await passWorld();
    const event = (await w.api.getEvent(w.ev.id))!;
    await w.api.signIn(PASS_EMAILS.mgr);
    const manager = labels(eventNav(event, await w.api.myRoles(w.ev.id), 'event'));
    expect(manager).toContain('Paddock Passes');
    expect(manager).not.toContain('Door check');
    await w.api.signIn(PASS_EMAILS.chair);
    expect(labels(eventNav(event, await w.api.myRoles(w.ev.id), 'event'))).toEqual(expect.arrayContaining(['Paddock Passes', 'Door check']));
    await w.api.signIn(PASS_EMAILS.judge);
    const judge = labels(eventNav(event, await w.api.myRoles(w.ev.id), 'event'));
    expect(judge).not.toContain('Paddock Passes');
    expect(judge).not.toContain('Door check');
  });
  it('has an address for each', () => {
    expect(routeHref({ name: 'passes', eventId: 'e1' })).toBe('#/event/e1/passes');
    expect(parseHash('#/event/e1/door')).toEqual({ name: 'door', eventId: 'e1' });
  });
});

describe('accounts on the Paddock Passes page', () => {
  const ASHA = 'asha@x.test';
  const accountLine = (root: Element) => text(root.querySelector('.passes-account__line')!);
  const addAccount = async (root: Element, email: string) => {
    button(root, 'Add account').click(); await settle();
    (root.querySelector('.passes-account input[type="email"]') as HTMLInputElement).value = email;
    button(root, 'Save account').click(); await settle();
  };

  it('shows a card with no account, and adds one that is matched to the card', async () => {
    const w = await passWorld();
    const root = await open(w);
    await pick(root, 'Asha Rao');
    expect(accountLine(root)).toBe('No account');
    await addAccount(root, ASHA);
    expect(accountLine(root)).toBe(`Account: ${ASHA} · Not signed in`);
    expect(button(root, 'Add account')).toBeUndefined();
    const list = await w.api.listTeamAccounts(w.ev.id, w.t1.id);
    const asha = (await w.api.teamPasses(w.ev.id, w.t1.id)).passes.find((p) => p.name === 'Asha Rao')!;
    expect(list.find((a) => a.email === ASHA)).toMatchObject({ name: 'Asha Rao', passId: asha.id });
    expect(asha.accountId).toBe(list.find((a) => a.email === ASHA)!.accountId);
  });

  it('matches an unmatched account to a card, and unmatches it again', async () => {
    const w = await passWorld();
    await w.api.signIn(PASS_EMAILS.org);
    const id = await w.api.saveTeamAccount(w.ev.id, w.t1.id, { name: 'Ashok R', email: ASHA });
    await w.api.signIn(PASS_EMAILS.mgr);
    const root = await open(w);
    await pick(root, 'Asha Rao');
    const select = root.querySelector('.passes-account select') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['Match to…', `Ashok R · ${ASHA}`]);
    select.value = id; select.dispatchEvent(new Event('change')); await settle();
    expect(accountLine(root)).toContain(ASHA);
    button(root, 'Unmatch').click(); await settle();
    expect(accountLine(root)).toBe('No account');
    expect((await w.api.listTeamAccounts(w.ev.id, w.t1.id)).find((a) => a.accountId === id)!.passId).toBeNull();
  });

  it('shows a server refusal in the page’s status line instead of throwing', async () => {
    const w = await passWorld();
    const root = await open(w);
    await pick(root, 'Asha Rao');
    await addAccount(root, PASS_EMAILS.judge);
    expect(text(root.querySelector('.passes-status')!)).toBe('This address cannot be added to the team.');
    expect(accountLine(root)).toBe('No account');
  });

  it('corrects and removes a student’s account', async () => {
    const w = await passWorld();
    const root = await open(w);
    await pick(root, 'Asha Rao');
    await addAccount(root, ASHA);
    button(root, 'Correct').click(); await settle();
    (root.querySelector('.passes-account input[type="email"]') as HTMLInputElement).value = 'asha.r@x.test';
    button(root, 'Save').click(); await settle();
    expect(accountLine(root)).toContain('asha.r@x.test');
    button(root, 'Remove').click(); await settle();
    expect(accountLine(root)).toBe('No account');
    expect(await w.api.listTeamAccounts(w.ev.id, w.t1.id)).toEqual(expect.not.arrayContaining([expect.objectContaining({ kind: 'member' })]));
  });

  it('gives a team manager no way to correct or remove a manager’s account, and gives staff both', async () => {
    const w = await passWorld();
    await w.api.signIn(PASS_EMAILS.org);
    const id = await w.api.saveTeamAccount(w.ev.id, w.t1.id, { name: 'Dev Shah', email: PASS_EMAILS.mgr });
    expect(id).toBeTruthy();
    await w.api.signIn(PASS_EMAILS.mgr);
    let root = await open(w);
    await pick(root, 'Dev Shah');
    expect(accountLine(root)).toBe(`Account: ${PASS_EMAILS.mgr} · Signed in`);
    expect(button(root, 'Correct')).toBeUndefined();
    expect(button(root, 'Remove')).toBeUndefined();
    expect(button(root, 'Unmatch')).toBeTruthy();
    leavers.splice(0).forEach((f) => f()); document.body.replaceChildren();
    await w.api.signIn(PASS_EMAILS.org);
    root = await open(w);
    await pick(root, 'Dev Shah');
    expect(button(root, 'Correct')).toBeTruthy();
    expect(button(root, 'Remove')).toBeTruthy();
  });

  it('does not paint one team’s accounts after the page has moved to another team', async () => {
    const w = await passWorld();
    await w.api.signIn(PASS_EMAILS.org);
    await w.api.saveTeamAccount(w.ev.id, w.t1.id, { name: 'Asha Rao', email: ASHA });
    const root = await open(w);
    expect(root.querySelector('select')).not.toBeNull();
    const real = w.api.listTeamAccounts.bind(w.api);
    let release: (() => void) | undefined;
    vi.spyOn(w.api, 'listTeamAccounts').mockImplementation(async (eventId, teamId) => {
      if (teamId === w.t2.id) { await new Promise<void>((r) => { release = r; }); return [{ accountId: 'stray', teamId: w.t2.id, kind: 'member', name: 'Asha Rao', email: 'stray@x.test', signedIn: false, passId: null }]; }
      return real(eventId, teamId);
    });
    const select = root.querySelector('select') as HTMLSelectElement;
    select.value = w.t2.id; select.dispatchEvent(new Event('change')); await settle();   // a slow load for team 2 ...
    select.value = w.t1.id; select.dispatchEvent(new Event('change')); await settle();   // ... and back again before it lands
    release?.(); await settle();
    await pick(root, 'Asha Rao');
    expect(accountLine(root)).toBe(`Account: ${ASHA} · Not signed in`);
    expect(text(root)).not.toContain('stray@x.test');
  });

  it('says the accounts could not be loaded, rather than that there is none', async () => {
    const w = await passWorld();
    vi.spyOn(w.api, 'listTeamAccounts').mockRejectedValue(new Error('offline'));
    const root = await open(w);
    await pick(root, 'Asha Rao');
    expect(accountLine(root)).toBe('Accounts could not be loaded');
    expect(button(root, 'Add account')).toBeUndefined();
    expect(names(root)).toEqual(['Team Manager', 'Asha Rao', 'Dev Shah']);   // the cards still work
  });

  it('reloads the accounts when the account is saved but the match to the card is refused', async () => {
    const w = await passWorld();
    vi.spyOn(w.api, 'setTeamAccountPass').mockRejectedValue(new ApiError('invalid', 'That card cannot take an account.'));
    const root = await open(w);
    await pick(root, 'Asha Rao');
    await addAccount(root, ASHA);
    expect(text(root.querySelector('.passes-status')!)).toBe('That card cannot take an account.');
    expect(accountLine(root)).toBe(`Account: ${ASHA} · Not signed in`);   // saved, so the list shows it (the same name matches it again)
    expect(root.querySelector('.passes-account form')).toBeNull();        // and the add form has closed
  });

  it('asks for the name when a team manager’s own pass comes back after their account is unmatched', async () => {
    const w = await passWorld();
    await w.api.signIn(PASS_EMAILS.org);
    await w.api.saveTeamAccount(w.ev.id, w.t1.id, { name: 'Dev Shah', email: PASS_EMAILS.mgr });
    await w.api.signIn(PASS_EMAILS.mgr);
    const root = await open(w);
    expect(names(root)).toEqual(['Asha Rao', 'Dev Shah']);
    await pick(root, 'Dev Shah');
    button(root, 'Unmatch').click(); await settle();
    expect(names(root)).toContain('Team Manager');
    const panel = text(root.querySelector('.passes-panel')!);
    expect(panel).toContain('Add your name first.');
    expect(root.querySelector('.passes-panel input[type="text"]')).not.toBeNull();
    expect(button(root, 'Show my pass').disabled).toBe(true);
  });

  it('gives a student no Paddock Passes page, so their address stays with the team’s manager and staff', async () => {
    const w = await passWorld();
    await w.api.signIn(PASS_EMAILS.org);
    await w.api.saveTeamAccount(w.ev.id, w.t1.id, { name: 'Asha Rao', email: ASHA });
    await w.api.signIn(ASHA);
    const { ctx } = makeCtx(w.api);
    const root = await passesScreen(ctx, w.ev.id, { shader: false });
    expect(root.getAttribute('aria-label')).toBe('Off the Track');
    expect(text(root)).not.toContain(ASHA);
  });
});

