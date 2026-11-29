import { ApiError, type TeamRow } from '../api';
import type { AccountImportResult, AccountKind, AccountImportRow, TeamAccount } from '../api/team-accounts';
import { MAX_CSV_BYTES, type CsvProblem } from '../import/teamsCsv';
import { parseAccountsCsv } from '../import/accountsCsv';
import { actionErrorText } from './actions';
import type { Ctx } from './ctx';
import { h } from './dom';

const KIND_LABEL: Record<AccountKind, string> = { member: 'Member', manager: 'Team manager', coordinator: 'Coordinator' };
const MAX_SHOWN = 50;

/**
 * Organisers and the Chair: load students' addresses from a sheet (checked by a server dry run before anything is
 * saved) and add, correct or remove a student by hand. Student addresses are shown here and nowhere else.
 * No invitation email is sent from this section.
 */
export async function teamAccountsSection(ctx: Ctx, eventId: string, teams: TeamRow[]): Promise<HTMLElement> {
  let alive = true, token = 0, busy = false;
  let accounts: TeamAccount[] = [];
  let ready: AccountImportRow[] | null = null;
  let editing: string | null = null;
  ctx.onLeave(() => { alive = false; token++; });
  const teamOf = (id: string) => teams.find((t) => t.id === id);

  const file = h('input', { type: 'file', accept: '.csv,text/csv', 'aria-label': 'Accounts CSV file' });
  const preview = h('div', { class: 'stack', 'data-preview': '', hidden: true });
  const error = h('p', { class: 'alert', role: 'alert', 'data-error': '', hidden: true });
  const status = h('p', { class: 'small', role: 'status', hidden: true });
  const confirm = h('button', { class: 'btn btn--primary', type: 'button', disabled: true }, 'Import accounts');
  const clear = h('button', { class: 'btn btn--ghost', type: 'button' }, 'Clear file');
  const listHolder = h('div', { class: 'stack' });

  const showError = (message: string) => { error.textContent = message; error.hidden = false; };
  const failText = (e: unknown, fallback?: string) => e instanceof ApiError && e.code === 'invalid' ? e.message : actionErrorText(e, {
    network: fallback ?? 'Could not reach the server. Check the list below before trying again; the change may already have happened.',
  });
  /** A lapsed session re-renders (and lands on sign-in); anything else is shown here, never thrown. */
  const fail = (e: unknown, fallback?: string) => {
    if (!alive) return;
    if (e instanceof ApiError && e.code === 'unauthenticated') { ctx.rerender(); return; }
    showError(failText(e, fallback));
  };
  const lock = (on: boolean) => {
    busy = on;
    for (const b of [...listHolder.querySelectorAll('button'), ...addForm.querySelectorAll('button'), clear]) b.disabled = on;
    file.disabled = on;
    confirm.disabled = on || !ready;
  };
  /** One write at a time. */
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    error.hidden = true; status.hidden = true;
    lock(true);
    try { await action(); } catch (e) { fail(e); } finally { if (alive) lock(false); }
  };
  const reload = async () => {
    try { accounts = await ctx.api.listTeamAccounts(eventId); } catch (e) {
      if (alive) fail(e, 'The change was saved, but the list could not be refreshed. Reload the page to see it.');
      return;
    }
    if (alive) render();
  };

  const reset = () => {
    token++; ready = null; file.value = ''; preview.hidden = true; preview.replaceChildren();
    confirm.disabled = true; confirm.textContent = 'Import accounts'; error.hidden = true; status.hidden = true;
  };
  const problemText = (p: CsvProblem) => `${p.row ? `Row ${p.row}: ` : ''}${p.message}`;
  const show = (rows: AccountImportRow[], errors: CsvProblem[], ignored: string[], result: AccountImportResult | null) => {
    const bad = errors.length > 0;
    ready = !bad && rows.length > 0 ? rows : null;
    confirm.textContent = `Import ${rows.length} row${rows.length === 1 ? '' : 's'}`;
    confirm.disabled = !ready || busy;
    preview.hidden = false;
    preview.replaceChildren(...[
      bad ? h('div', { class: 'alert stack', role: 'alert' },
        h('strong', null, 'Nothing has been imported. Fix these rows and choose the corrected file.'),
        h('ul', null, errors.slice(0, MAX_SHOWN).map((e) => h('li', null, problemText(e)))),
        errors.length > MAX_SHOWN ? h('p', null, `${errors.length - MAX_SHOWN} more problems in this file.`) : null) : null,
      result && !bad ? h('p', null, `${result.added} to add, ${result.changed} to change, ${result.unchanged} unchanged`) : null,
      result && result.demoted.length ? h('ul', { class: 'notice' }, result.demoted.map((d) => h('li', null, `Loses team manager access: ${d.name} (team ${d.team})`))) : null,
      ignored.length ? h('p', { class: 'small muted' }, `Other columns will be ignored: ${ignored.join(', ')}.`) : null,
    ].filter((n) => n !== null));
  };

  file.addEventListener('change', async () => {
    if (busy) return;
    const mine = ++token;
    ready = null; confirm.disabled = true; preview.hidden = true; error.hidden = true; status.hidden = true;
    const selected = file.files?.[0];
    if (!selected) return;
    if (selected.size > MAX_CSV_BYTES) { showError('Choose a CSV file smaller than 1 MB.'); return; }
    status.textContent = 'Checking the file…'; status.hidden = false;
    try {
      const text = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error('Could not read file')); reader.readAsText(selected, 'UTF-8');
      });
      const parsed = parseAccountsCsv(text);
      if (parsed.errors.length || !parsed.rows.length) {
        if (!alive || mine !== token) return;
        status.hidden = true; show(parsed.rows, parsed.errors, parsed.ignoredColumns, null); return;
      }
      const result = await ctx.api.importTeamAccounts(eventId, parsed.rows, true);
      if (!alive || mine !== token) return;
      status.hidden = true;
      show(parsed.rows, result.errors.map((e) => ({ row: e.row, message: e.message })), parsed.ignoredColumns, result);
    } catch (e) {
      if (!alive || mine !== token) return;
      status.hidden = true;
      if (e instanceof ApiError && e.code !== 'invalid') fail(e, 'Could not reach the server to check this file. Try again.'); else showError('Could not read or check this file. Choose a UTF-8 CSV and try again.');
    }
  });
  clear.addEventListener('click', () => { if (!busy) reset(); });
  confirm.addEventListener('click', async () => {
    const rows = ready;
    if (busy || !rows) return;
    error.hidden = true; status.hidden = true;
    lock(true);
    let saved = false;
    try {
      const out = await ctx.api.importTeamAccounts(eventId, rows, false);
      saved = true;
      if (!alive) return;
      reset();
      status.textContent = `Imported: ${out.added} added, ${out.changed} changed, ${out.unchanged} unchanged. No invitation emails were sent.`; status.hidden = false;
      await reload();
    } catch (e) {
      if (!alive) return;
      if (saved) { showError('The accounts were imported, but the list could not be refreshed. Reload the page to see them.'); return; }
      ready = null; confirm.disabled = true;
      if (e instanceof ApiError && e.code === 'invalid') showError(`${e.message} Nothing was imported. Choose the file again to check it.`);
      else fail(e, 'Could not reach the server. Check the list below, then choose the file again; the import may already have happened.');
    } finally { if (alive) lock(false); }
  });

  // Add one student.
  const teamSelect = h('select', { name: 'team', required: true }, h('option', { value: '' }, 'Choose a team'), teams.map((t) => h('option', { value: t.id }, `Team ${t.number} · ${t.name}`)));
  const addName = h('input', { name: 'name', type: 'text', maxlength: 100, autocomplete: 'off' });
  const addEmail = h('input', { name: 'email', type: 'email', autocomplete: 'off' });
  const addForm: HTMLFormElement = h('form', { class: 'form', 'data-add': '', novalidate: true },
    h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Team'), teamSelect),
    h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Student name'), addName),
    h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Student email address'), addEmail),
    h('button', { class: 'btn btn--primary', type: 'submit' }, 'Add student'));
  addForm.addEventListener('submit', (e) => {
    e.preventDefault();
    void run(async () => {
      if (!teamSelect.value || !addName.value.trim() || !addEmail.value.trim()) { showError('Choose a team and enter the student’s name and email address.'); return; }
      await ctx.api.saveTeamAccount(eventId, teamSelect.value, { name: addName.value, email: addEmail.value });
      addName.value = ''; addEmail.value = '';
      await reload();
    });
  });

  const row = (a: TeamAccount): HTMLElement => {
    const who = a.name || a.email || KIND_LABEL[a.kind];
    const team = teamOf(a.teamId);
    // An account's ID card is matched to a name on the team list, or not yet; a coordinator's card is not matched to a name.
    const card = a.accountId ? h('span', { class: 'tag' }, a.passId ? 'ID card matched' : 'ID card not matched') : null;
    const head = [h('strong', null, who), a.name && a.email ? h('span', { class: 'muted small' }, a.email) : null,
      h('span', { class: 'tag' }, KIND_LABEL[a.kind]), card, h('span', { class: 'muted small' }, a.signedIn ? 'Signed in' : 'Not signed in')];
    const id = a.accountId;
    // A coordinator, or a team manager with no student account: managed with the role and invitation controls on this page.
    if (!id) return h('li', null, head);
    if (editing === id) {
      const name = h('input', { name: 'name', type: 'text', maxlength: 100, value: a.name, autocomplete: 'off' });
      const email = h('input', { name: 'email', type: 'email', value: a.email ?? '', autocomplete: 'off' });
      const form: HTMLFormElement = h('form', { class: 'form', 'data-edit': '', novalidate: true },
        h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Name'), name),
        h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Email address'), email),
        h('div', { class: 'actions' },
          h('button', { class: 'btn btn--primary btn--small', type: 'submit' }, 'Save'),
          h('button', { class: 'btn btn--ghost btn--small', type: 'button', onclick: () => { if (!busy) { editing = null; render(); } } }, 'Cancel')));
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        void run(async () => {
          if (!name.value.trim() || !email.value.trim()) { showError('Enter a name and an email address.'); return; }
          await ctx.api.saveTeamAccount(eventId, a.teamId, { accountId: id, name: name.value, email: email.value });
          editing = null;
          await reload();
        });
      });
      return h('li', null, form);
    }
    const question = a.kind === 'manager' ? `Remove ${who}? They will lose team manager access to team ${team?.number ?? ''}.` : `Remove ${who}'s account?`;
    return h('li', null, head, h('div', { class: 'actions' },
      h('button', { class: 'btn btn--ghost btn--small', type: 'button', 'aria-label': `Correct ${who}`, onclick: () => { if (!busy) { editing = id; render(); } } }, 'Correct'),
      h('button', { class: 'btn btn--ghost btn--small', type: 'button', 'aria-label': `Remove ${who}`, onclick: () => {
        if (busy || !window.confirm(question)) return;
        void run(async () => { await ctx.api.removeTeamAccount(id); editing = null; await reload(); });
      } }, 'Remove')));
  };
  const render = () => {
    const order = [...new Set(accounts.map((a) => a.teamId))];
    listHolder.replaceChildren(...(order.length ? order.map((teamId) => {
      const t = teamOf(teamId);
      return h('div', { class: 'stack', 'data-team': teamId }, h('h3', null, t ? `Team ${t.number} · ${t.name}` : 'Team'),
        h('ul', { class: 'list' }, accounts.filter((a) => a.teamId === teamId).map(row)));
    }) : [h('p', { class: 'muted' }, 'No team accounts yet.')]));
    if (busy) lock(true);
  };

  try { accounts = await ctx.api.listTeamAccounts(eventId); } catch (e) { fail(e, 'Could not load the team accounts. Reload the page to try again.'); }
  render();

  return h('section', { class: 'section stack', 'aria-label': 'Team accounts' },
    h('h2', null, 'Team accounts'),
    h('p', { class: 'muted' }, 'Give each student their own sign-in. Choose a CSV with team number, name and email columns, plus an optional role (Member, Team manager or Coordinator). The server checks the file first and nothing is saved until you confirm. No invitation email is sent from here.'),
    h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Choose CSV file'), file),
    status, error, preview, h('div', { class: 'actions' }, confirm, clear),
    h('h3', null, 'Add a student'), addForm,
    listHolder);
}
