// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { myPassScreen } from '../../src/ui/my-pass';
import { makeCtx, text } from './helpers';
import { PASS_EMAILS, passWorld, settle, useNodeCrypto } from './pass-helpers';

beforeAll(useNodeCrypto);
const leavers: Array<() => void> = [];
const ASHA = 'asha@x.test';
afterEach(() => { leavers.splice(0).forEach((f) => f()); document.body.replaceChildren(); vi.restoreAllMocks(); });

type World = Awaited<ReturnType<typeof passWorld>>;
/** Adds a student account on a team (as the organiser), then signs in as the given person. */
async function account(w: World, teamId: string, name: string, email: string, as: string) {
  await w.api.signIn(PASS_EMAILS.org);
  const id = await w.api.saveTeamAccount(w.ev.id, teamId, { name, email });
  await w.api.signIn(as);
  return id;
}
async function open(w: World, deps: Parameters<typeof myPassScreen>[2] = {}) {
  const { ctx, leaves } = makeCtx(w.api);
  const go = vi.fn();
  const root = await myPassScreen(ctx, w.ev.id, { origin: 'https://events.example.test', shader: false, go, ...deps });
  document.body.append(root); leavers.push(...leaves);
  await settle();
  return { root, go };
}
const button = (root: Element, label: string) => [...root.querySelectorAll('button')].find((b) => text(b).trim() === label) as HTMLButtonElement | undefined;

describe('My ID card', () => {
  it('shows a matched student their card, and adds it to this phone through a single-use link', async () => {
    const w = await passWorld();
    await account(w, w.t1.id, 'Asha Rao', ASHA, ASHA);
    const { root, go } = await open(w);
    expect(text(root.querySelector('h1')!)).toBe('My ID card');
    expect(text(root.querySelector('.pass-card__name')!)).toBe('Asha Rao');
    expect(text(root)).not.toContain('On a phone since');
    button(root, 'Add to this phone')!.click(); await settle();
    expect(go).toHaveBeenCalledTimes(1);
    const url = go.mock.calls[0][0] as string;
    expect(url).toMatch(/^https:\/\/events\.example\.test\/pass\/#[0-9a-f-]{36}\.[0-9a-f]{64}$/);
    const [id, token] = url.split('#')[1].split('.');
    expect((await w.api.claimPass(id, token)).card.name).toBe('Asha Rao');   // the link opens her own pass
  });

  it('warns that adding a card already on a phone takes it off that phone', async () => {
    const w = await passWorld();
    await account(w, w.t1.id, 'Asha Rao', ASHA, ASHA);
    await w.onPhone('Asha Rao');
    const { root, go } = await open(w, { confirm: () => true });
    expect(text(root)).toMatch(/On a phone since .+\. Adding it here takes it off that phone\./);
    expect(go).not.toHaveBeenCalled();
    button(root, 'Add to this phone')!.click(); await settle();
    expect((await w.api.myPass(w.ev.id)).passes[0].status).toBe('sent');
  });

  it('asks before taking a card off a phone, and leaves it there when the answer is no', async () => {
    const w = await passWorld();
    await account(w, w.t1.id, 'Asha Rao', ASHA, ASHA);
    const phone = await w.onPhone('Asha Rao');
    const confirm = vi.fn(() => false);
    const { root, go } = await open(w, { confirm });
    button(root, 'Add to this phone')!.click(); await settle();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(go).not.toHaveBeenCalled();
    expect((await w.api.myPass(w.ev.id)).passes[0].status).toBe('claimed');
    await w.api.signIn(PASS_EMAILS.org);
    expect((await w.api.checkPass(w.ev.id, await phone.code())).result).toBe('genuine');
  });

  it('warns about a card whose link has been sent but not opened, and asks before making another', async () => {
    const w = await passWorld();
    await account(w, w.t1.id, 'Asha Rao', ASHA, ASHA);
    const mine = (await w.api.myPass(w.ev.id)).passes[0];
    await w.api.myPassLink(mine.passId);
    const confirm = vi.fn(() => true);
    const { root, go } = await open(w, { confirm });
    expect(text(root)).toContain('This card has been sent to a phone. Adding it here takes it off that phone.');
    button(root, 'Add to this phone')!.click(); await settle();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(go).toHaveBeenCalledTimes(1);
  });

  it('does not ask, or warn, about a card that is not on a phone', async () => {
    const w = await passWorld();
    await account(w, w.t1.id, 'Asha Rao', ASHA, ASHA);
    const confirm = vi.fn(() => false);
    const { root, go } = await open(w, { confirm });
    expect(text(root)).not.toContain('takes it off that phone');
    button(root, 'Add to this phone')!.click(); await settle();
    expect(confirm).not.toHaveBeenCalled();
    expect(go).toHaveBeenCalledTimes(1);
  });

  it('says so when the account is not matched to a name on the list', async () => {
    const w = await passWorld();
    await account(w, w.t1.id, 'Somebody Else', 'other@x.test', 'other@x.test');
    const { root } = await open(w);
    expect(text(root)).toContain('Your ID card is not ready. Ask your team manager to match your account to your name on the team list.');
    expect(button(root, 'Add to this phone')).toBeUndefined();
  });

  it('says so when the team has not submitted its member list', async () => {
    const w = await passWorld();
    await account(w, w.t2.id, 'Nia Das', 'nia@x.test', 'nia@x.test');
    const { root } = await open(w);
    expect(text(root)).toContain('Your team has not submitted its member list yet.');
    expect(button(root, 'Add to this phone')).toBeUndefined();
  });

  it('asks an unnamed team manager for their name before the card and the button', async () => {
    const w = await passWorld();
    const { root } = await open(w);
    expect(root.querySelector('.pass-card')).toBeNull();
    expect(button(root, 'Add to this phone')).toBeUndefined();
    const input = root.querySelector('input[type="text"]') as HTMLInputElement;
    input.value = ' Meera  Iyer ';
    button(root, 'Save name')!.click(); await settle();
    expect(text(root.querySelector('.pass-card__name')!)).toBe('Meera Iyer');
    expect(button(root, 'Add to this phone')).toBeTruthy();
  });

  describe('a coordinator', () => {
    const COORD = 'coord@x.test';
    async function coordinator(w: World, teams: string[]) {
      await w.api.signIn(PASS_EMAILS.org);
      await w.api.importTeamAccounts(w.ev.id, teams.map((team, i) => ({ row: i + 1, team, name: 'Priya Menon', email: COORD, role: 'coordinator' as const })), false);
      await w.api.signIn(COORD); await w.api.claimInvitations();
    }

    it('asks for her name before the card, with the manager’s wording, and then shows one card for both her teams', async () => {
      const w = await passWorld();
      await coordinator(w, ['1', '2']);
      const { root } = await open(w);
      expect(root.querySelector('.pass-card')).toBeNull();
      expect(button(root, 'Add to this phone')).toBeUndefined();
      expect(text(root)).toContain('Add your name first. Your ID card appears once it has your name on it.');
      (root.querySelector('input[type="text"]') as HTMLInputElement).value = ' Priya  Menon ';
      button(root, 'Save name')!.click(); await settle();
      expect(root.querySelectorAll('.pass-card')).toHaveLength(1);
      expect(text(root.querySelector('.pass-card__name')!)).toBe('Priya Menon');
      expect(text(root.querySelector('.pass-card__role')!)).toBe('Coordinator');
      expect(text(root.querySelector('.pass-card__number')!)).toBe('1 2');
      expect(text(root.querySelector('.pass-card__stream')!)).toBe('Coordinator');
      expect(button(root, 'Add to this phone')).toBeTruthy();
    });

    it('adds her card to this phone through a single-use link to her own pass', async () => {
      const w = await passWorld();
      await coordinator(w, ['1']);
      const mine = (await w.api.myPass(w.ev.id)).passes[0];
      await w.api.setManagerPassName(mine.passId, 'Priya Menon');
      const { root, go } = await open(w);
      expect(text(root.querySelector('.pass-card__role')!)).toBe('Coordinator');
      button(root, 'Add to this phone')!.click(); await settle();
      const [id, token] = (go.mock.calls[0][0] as string).split('#')[1].split('.');
      expect((await w.api.claimPass(id, token)).card).toMatchObject({ kind: 'coordinator', name: 'Priya Menon' });
    });
  });

  it('gives a team manager who is on the team list the student card and no separate manager card', async () => {
    const w = await passWorld();
    await w.api.signIn(PASS_EMAILS.org);
    const id = await w.api.saveTeamAccount(w.ev.id, w.t1.id, { name: 'Dev Shah', email: PASS_EMAILS.mgr });
    await w.api.signIn(PASS_EMAILS.mgr);
    const got = await w.api.myPass(w.ev.id);
    expect(got.state).toBe('ready');
    expect(got.passes.map((p) => [p.kind, p.name])).toEqual([['student', 'Dev Shah']]);
    expect((await w.api.teamPasses(w.ev.id, w.t1.id)).passes.map((p) => p.kind)).toEqual(['student', 'student']);
    expect(id).toBeTruthy();
  });

  it('refuses a link for anyone else’s pass', async () => {
    const w = await passWorld();
    await account(w, w.t1.id, 'Asha Rao', ASHA, ASHA);
    await w.api.signIn(PASS_EMAILS.mgr);
    const dev = (await w.api.teamPasses(w.ev.id, w.t1.id)).passes.find((p) => p.name === 'Dev Shah')!;
    await w.api.signIn(ASHA);
    await expect(w.api.myPassLink(dev.id)).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('keeps a hand unmatch until the account changes', async () => {
    const w = await passWorld();
    const id = await account(w, w.t1.id, 'Asha Rao', ASHA, PASS_EMAILS.mgr);
    expect((await w.api.listTeamAccounts(w.ev.id, w.t1.id)).find((a) => a.accountId === id)!.passId).not.toBeNull();
    await w.api.setTeamAccountPass(id, null);
    expect((await w.api.listTeamAccounts(w.ev.id, w.t1.id)).find((a) => a.accountId === id)!.passId).toBeNull();
    await w.api.signIn(ASHA);
    expect((await w.api.myPass(w.ev.id)).state).toBe('unmatched');
  });

  it('is not for people who are not on a team', async () => {
    const w = await passWorld();
    await w.api.signIn(PASS_EMAILS.org);
    const { root } = await open(w);
    expect(root.getAttribute('aria-label')).toBe('Off the Track');
  });
});
