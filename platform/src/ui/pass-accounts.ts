import type { TeamAccount, TeamPass } from '../api';
import type { Ctx } from './ctx';
import { h } from './dom';

export interface PassAccountsOptions {
  ctx: Ctx;
  eventId: string;
  /** Organisers and the Chair. A team manager cannot correct or remove another manager's account. */
  staff: boolean;
  teamId: () => string;
  ask: (question: string) => boolean;
  /** One write at a time, with its progress and any refusal shown in the page's own status line. */
  act: (label: string, work: () => Promise<void>) => Promise<void>;
  /** Reads the passes and accounts again and repaints. */
  reload: () => Promise<void>;
  repaint: () => void;
  busy: () => boolean;
}

/**
 * The account that belongs to each student's card on the Paddock Passes page, with the controls to add, correct, match
 * and remove it. The page is closed to students, so showing the address here shows it only to the team's manager and staff.
 */
export function passAccounts(o: PassAccountsOptions) {
  let accounts: TeamAccount[] = [], failed = false, loads = 0;
  let adding: string | null = null, editing: string | null = null;

  const account = (pass: TeamPass) => (pass.accountId ? accounts.find((a) => a.accountId === pass.accountId) : undefined);
  /** Accounts that no card has yet. */
  const unmatched = () => accounts.filter((a) => a.accountId && !a.passId && a.kind !== 'coordinator');
  const button = (label: string, run: () => void, style = 'btn--ghost') =>
    h('button', { type: 'button', class: `btn btn--small ${style}`, disabled: o.busy(), onclick: run }, label);

  const addForm = (pass: TeamPass) => {
    const email = h('input', { type: 'email', name: 'email', autocomplete: 'off', required: true });
    return h('form', { class: 'passes-account__form', novalidate: true,
      onsubmit: (e: Event) => {
        e.preventDefault();
        if (!email.value.trim()) return;
        // The name is the card's own, and the new account is matched to the card without a second step.
        void o.act('Adding the account…', async () => {
          const id = await o.ctx.api.saveTeamAccount(o.eventId, o.teamId(), { name: pass.name, email: email.value });
          // The account exists from here on, so the list is read again whether or not the match goes through.
          try { await o.ctx.api.setTeamAccountPass(id, pass.id); }
          finally { adding = null; await o.reload(); }
        });
      } },
      h('label', { class: 'field' }, h('span', { class: 'field__label' }, `Email address for ${pass.name}`), email),
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn--small btn--secondary', disabled: o.busy() }, 'Save account'),
        button('Cancel', () => { adding = null; o.repaint(); })));
  };

  const editForm = (pass: TeamPass, a: TeamAccount) => {
    const name = h('input', { type: 'text', name: 'name', maxlength: '100', autocomplete: 'off', value: a.name });
    const email = h('input', { type: 'email', name: 'email', autocomplete: 'off', value: a.email ?? '' });
    return h('form', { class: 'passes-account__form', novalidate: true,
      onsubmit: (e: Event) => {
        e.preventDefault();
        void o.act('Saving the account…', async () => {
          await o.ctx.api.saveTeamAccount(o.eventId, o.teamId(), { accountId: a.accountId!, name: name.value, email: email.value });
          editing = null; await o.reload();
        });
      } },
      h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Name'), name),
      h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Email address'), email),
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn--small btn--secondary', disabled: o.busy() }, 'Save'),
        button('Cancel', () => { editing = null; o.repaint(); })));
  };

  function section(pass: TeamPass): HTMLElement {
    if (failed) return h('div', { class: 'passes-account stack' }, h('p', { class: 'passes-account__line' }, 'Accounts could not be loaded'));
    const a = account(pass);
    const line = h('p', { class: 'passes-account__line' }, a ? `Account: ${a.email} · ${a.signedIn ? 'Signed in' : 'Not signed in'}` : 'No account');
    const controls: Array<Node | null> = [];
    if (!a) {
      if (adding === pass.id) return h('div', { class: 'passes-account stack' }, line, addForm(pass));
      controls.push(button('Add account', () => { adding = pass.id; editing = null; o.repaint(); }, 'btn--secondary'));
      const free = unmatched();
      if (free.length) {
        const pick = h('select', { 'aria-label': `Match ${pass.name} to an account`, disabled: o.busy(),
          onchange: () => { const id = pick.value; if (id) void o.act('Matching the account…', async () => { await o.ctx.api.setTeamAccountPass(id, pass.id); await o.reload(); }); } },
          h('option', { value: '' }, 'Match to…'), free.map((x) => h('option', { value: x.accountId! }, `${x.name} · ${x.email}`)));
        controls.push(pick);
      }
    } else {
      if (editing === pass.id) return h('div', { class: 'passes-account stack' }, line, editForm(pass, a));
      // Only organisers and the Chair change a team manager's own account.
      const own = a.kind !== 'manager' || o.staff;
      if (own) controls.push(button('Correct', () => { editing = pass.id; adding = null; o.repaint(); }));
      controls.push(button('Unmatch', () => void o.act('Unmatching the account…', async () => { await o.ctx.api.setTeamAccountPass(a.accountId!, null); await o.reload(); })));
      if (own) controls.push(button('Remove', () => {
        if (!o.ask(`Remove ${a.name || a.email}’s account? They will no longer be able to sign in to the team.`)) return;
        void o.act('Removing the account…', async () => { await o.ctx.api.removeTeamAccount(a.accountId!); await o.reload(); });
      }));
    }
    return h('div', { class: 'passes-account stack' }, line, h('div', { class: 'actions' }, controls));
  }

  return {
    section,
    async load(): Promise<void> {
      // Only the latest ask counts: a slow answer for a team the page has left must not be painted over the new one.
      const mine = ++loads;
      let got: TeamAccount[] | null = null;
      try { got = await o.ctx.api.listTeamAccounts(o.eventId, o.teamId()); } catch { got = null; }
      if (mine !== loads) return;
      accounts = got ?? []; failed = got === null;
    },
    clear(): void { loads++; accounts = []; failed = false; adding = null; editing = null; },
  };
}
