// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { peopleScreen } from '../../src/ui/people';
import { teamAccountsSection } from '../../src/ui/team-accounts';
import { EMAILS, makeCtx, text, world } from './helpers';

afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });

async function open(who: string = EMAILS.org) {
  const w = await world();
  await w.api.signIn(who);
  const { ctx } = makeCtx(w.api);
  const teams = await w.api.listTeams(w.ev.id);
  const el = await teamAccountsSection(ctx, w.ev.id, teams);
  document.body.append(el);
  return { ...w, ctx, el };
}
const choose = async (el: HTMLElement, csv: string) => {
  const input = el.querySelector('input[type=file]') as HTMLInputElement;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File([csv], 'accounts.csv', { type: 'text/csv' })] });
  input.dispatchEvent(new Event('change'));
  await vi.waitFor(() => expect((el.querySelector('[data-preview]') as HTMLElement).hidden).toBe(false));
};
const button = (el: HTMLElement, label: RegExp) => [...el.querySelectorAll('button')].find((b) => label.test(b.getAttribute('aria-label') ?? b.textContent ?? '')) as HTMLButtonElement;

describe('team accounts section', () => {
  it('previews a good file from a dry run, then imports once and refreshes the list', async () => {
    const { api, ev, el } = await open();
    const spy = vi.spyOn(api, 'importTeamAccounts');
    await choose(el, 'Team,Name,Email\n1,Asha Rao,asha@x.test\n2,Ben Lee,ben@x.test\n');
    expect(text(el)).toContain('2 to add, 0 to change, 0 unchanged');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][2]).toBe(true);
    expect((await api.listTeamAccounts(ev.id)).map((a) => a.email)).toEqual([EMAILS.mgr]); // the dry run wrote nothing
    const confirm = button(el, /^Import 2/);
    expect(confirm.disabled).toBe(false);
    confirm.click();
    await vi.waitFor(() => expect(text(el)).toContain('Asha Rao'));
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy.mock.calls[1][2]).toBe(false);
    expect(text(el)).toContain('asha@x.test');
    expect(text(el)).toContain('Not signed in');
    expect(button(el, /^Import 2/)?.disabled ?? true).toBe(true);
  });
  it('shows server errors by spreadsheet row and keeps confirm disabled', async () => {
    const { el } = await open();
    await choose(el, 'Team,Name,Email\n1,Asha,asha@x.test\n999,Ben,ben@x.test\n');
    expect(text(el)).toContain('Row 3: Team 999 is not in this event.');
    expect(button(el, /^Import/).disabled).toBe(true);
  });
  it('shows parser problems without asking the server', async () => {
    const { api, el } = await open();
    const spy = vi.spyOn(api, 'importTeamAccounts');
    await choose(el, 'Team,Name,Email,Role\n1,Asha,asha@x.test,Captain\n');
    expect(text(el)).toContain('Row 2: role must be Member, Team manager or Coordinator.');
    expect(spy).not.toHaveBeenCalled();
    expect(button(el, /^Import/).disabled).toBe(true);
  });
  it('names who loses team manager access', async () => {
    const { el } = await open();
    await choose(el, `Team,Name,Email,Role\n1,Mia Das,${EMAILS.mgr},Member\n`);
    expect(text(el)).toContain('Loses team manager access: Mia Das (team 1)');
    expect(button(el, /^Import/).disabled).toBe(false);
  });
  it('lists accounts by team with kind and sign-in status; managers without an account have no controls', async () => {
    const { api, ev, t2, el, ctx } = await open();
    await api.importTeamAccounts(ev.id, [{ row: 2, team: '2', name: 'Ben Lee', email: 'ben@x.test', role: 'member' }], false);
    const again = await teamAccountsSection(ctx, ev.id, await api.listTeams(ev.id));
    const items = [...again.querySelectorAll('li')];
    const mgr = items.find((li) => text(li).includes(EMAILS.mgr))!;
    expect(text(mgr)).toContain('Team manager');
    expect(mgr.querySelector('button')).toBeNull();
    const ben = items.find((li) => text(li).includes('ben@x.test'))!;
    expect(text(ben)).toContain('Member');
    expect(text(ben)).toContain('Not signed in');
    expect(ben.querySelector('button')).not.toBeNull();
    expect(text(again)).toContain(`Team ${t2.number}`);
    void el;
  });
  it('says whether each account’s ID card is matched, and nothing of the kind for a coordinator or a manager with no account', async () => {
    const { api, ev, t1, ctx } = await open();
    (api as any).compulsoryAssets.set(`${ev.id}:${t1.id}`, { memberPortraits: [
      { id: 'm1', name: 'Asha Rao', role: 'Design Engineer', fileName: 'm1.jpg', photoMime: 'image/jpeg', photoBase64: btoa('pic-m1') },
      { id: 'm2', name: 'Hema Lead', role: 'Team Principal', fileName: 'm2.jpg', photoMime: 'image/jpeg', photoBase64: btoa('pic-m2') }] });
    await api.importTeamAccounts(ev.id, [
      { row: 1, team: '1', name: 'Asha Rao', email: 'asha@x.test', role: '' },
      { row: 2, team: '1', name: 'Nobody Listed', email: 'nobody@x.test', role: '' },
      { row: 3, team: '1', name: 'Hema Lead', email: 'head@x.test', role: 'manager' },
      { row: 4, team: '1', name: 'Ravi Head', email: 'ravi@x.test', role: 'manager' },
      { row: 5, team: '1', name: 'Ms Iyer', email: 'teacher@x.test', role: 'coordinator' }], false);
    const el = await teamAccountsSection(ctx, ev.id, await api.listTeams(ev.id));
    const item = (s: string) => [...el.querySelectorAll('li')].find((li) => text(li).includes(s))!;
    expect(text(item('asha@x.test'))).toContain('ID card matched');
    expect(text(item('nobody@x.test'))).toContain('ID card not matched');
    expect(text(item('head@x.test'))).toContain('Team manager');
    expect(text(item('head@x.test'))).toContain('ID card matched');
    expect(text(item('ravi@x.test'))).toContain('ID card not matched');
    expect(text(item('teacher@x.test'))).toContain('Coordinator');
    expect(text(item('teacher@x.test'))).not.toContain('ID card');
    expect(text(item(EMAILS.mgr))).not.toContain('ID card');
  });
  it('adds, corrects and removes a student, and shows a refusal in the error region', async () => {
    const { api, ev, el, t1, t2 } = await open();
    const add = el.querySelector('form[data-add]') as HTMLFormElement;
    const set = (name: string, v: string) => { (add.querySelector(`[name=${name}]`) as HTMLInputElement).value = v; };
    set('team', t2.id); set('name', 'Cara'); set('email', 'cara@x.test');
    add.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(text(el)).toContain('cara@x.test'));
    set('team', t1.id); set('name', 'Cara again'); set('email', 'cara@x.test');
    add.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(text(el.querySelector('[data-error]')!)).toContain('This address is already on team 2.'));
    expect(el.querySelector<HTMLElement>('[data-error]')!.hidden).toBe(false);

    button(el, /^Correct Cara/).click();
    const edit = el.querySelector('form[data-edit]') as HTMLFormElement;
    (edit.querySelector('[name=name]') as HTMLInputElement).value = 'Cara Nair';
    edit.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(text(el)).toContain('Cara Nair'));

    const ask = vi.spyOn(window, 'confirm').mockReturnValue(true);
    button(el, /^Remove Cara/).click();
    await vi.waitFor(() => expect(text(el)).not.toContain('Cara Nair'));
    expect(ask).toHaveBeenCalledWith("Remove Cara Nair's account?");
    expect(await api.listTeamAccounts(ev.id, t2.id)).toEqual([]);
  });
  it('warns that removing a team manager account removes team access', async () => {
    const { api, ev, el, t1 } = await open();
    await api.importTeamAccounts(ev.id, [{ row: 2, team: '1', name: 'Mia Das', email: EMAILS.mgr, role: 'manager' }], false);
    const again = await teamAccountsSection(makeCtx(api).ctx, ev.id, await api.listTeams(ev.id));
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    button(again, /^Remove Mia/).click();
    expect(ask).toHaveBeenCalledWith(`Remove Mia Das? They will lose team manager access to team ${t1.number}.`);
    void el;
  });
});

describe('people page', () => {
  it('shows the section to organisers and the Chair only', async () => {
    for (const [who, shown] of [[EMAILS.org, true], [EMAILS.chair, true], [EMAILS.mgr, false], [EMAILS.judge, false]] as const) {
      const { api, ev } = await world();
      await api.signIn(who);
      const el = await peopleScreen(makeCtx(api).ctx, ev.id);
      expect(text(el).includes('Team accounts'), who).toBe(shown);
    }
  });
  it('does not show it to a platform spectator', async () => {
    const { api, ev } = await world();
    await api.signIn('owner@platform.invalid');
    await api.inviteOrganiser('viewer@x.test', 'spectator');
    await api.signIn('viewer@x.test'); await api.claimInvitations();
    expect((await api.myRoles(ev.id)).map((r) => r.role)).toEqual(['spectator']);
    const el = await peopleScreen(makeCtx(api).ctx, ev.id);
    expect(text(el)).not.toContain('Team accounts');
  });
});
