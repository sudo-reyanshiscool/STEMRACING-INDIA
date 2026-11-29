/**
 * Team accounts: the students (members) on a team, its manager and its coordinator. The live rules are SQL functions
 * (supabase/migrations/0062_team_accounts.sql); this file has the shared types and, for the in-memory API, the same
 * rules over plain arrays, with the database's messages word for word.
 */
import { ApiError } from './types';

export type AccountKind = 'member' | 'manager' | 'coordinator';
/** accountId is null for a coordinator and for a team manager with no account row. passId is the student pass the account is matched to. */
/**
 * One person on a team's side. `email` is null on a row with no account (a coordinator or a team manager) when the
 * reader is not event staff: a team manager reads the addresses of their team's accounts and their own, not the others'.
 * `passId` is the live student pass an account holds, or null.
 */
export interface TeamAccount { accountId: string | null; teamId: string; kind: AccountKind; name: string; email: string | null; signedIn: boolean; passId: string | null }
export interface AccountImportRow { row: number; team: string; name: string; email: string; role: '' | AccountKind }
export interface AccountImportResult {
  added: number; changed: number; unchanged: number;
  demoted: Array<{ team: string; name: string; email: string }>;
  errors: Array<{ row: number; message: string }>;
}

export const MAX_STUDENTS = 12;
export const MAX_IMPORT_ROWS = 2000;
const ADDRESS = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const validAddress = (addr: string) => addr.length <= 254 && ADDRESS.test(addr);

export interface StoredAccount { id: string; eventId: string; teamId: string; email: string; name: string; userId: string | null }
/** A team manager or coordinator: a role, or an invitation not yet claimed (signed false). */
export interface ManagerEntry { teamId: string; email: string; name: string; coordinator: boolean; signed: boolean }
/** What the rules need to know about one event. */
export interface AccountsWorld {
  teams: Array<{ id: string; number: string }>;
  accounts: StoredAccount[];
  managers: ManagerEntry[];
  /** Lower-cased addresses holding, or invited to, any role other than team manager. */
  staff: Set<string>;
}
export interface PlannedRow { team: { id: string; number: string } | null; addr: string; name: string; role: string; error: string | null; outcome: 'added' | 'changed' | 'unchanged' | null; demote: boolean }

const teamNumber = (n: string) => n.trim().toLowerCase();

/** Everyone on the team side, in the database's order: team number (numeric first), then coordinator, manager, member. */
export function listAccounts(w: AccountsWorld, teamId?: string): TeamAccount[] {
  const mgr = new Map<string, ManagerEntry>();
  for (const m of w.managers) {
    if (teamId && m.teamId !== teamId) continue;
    const key = `${m.teamId}\n${m.email}`, old = mgr.get(key);
    if (!old || (m.signed && !old.signed)) mgr.set(key, m);
  }
  const people: Array<TeamAccount & { order: number }> = [];
  const accounts = w.accounts.filter((a) => !teamId || a.teamId === teamId);
  for (const m of mgr.values()) {
    if (m.coordinator) people.push({ accountId: null, teamId: m.teamId, kind: 'coordinator', name: m.name, email: m.email, signedIn: m.signed, passId: null, order: 0 });
    else if (!accounts.some((a) => a.teamId === m.teamId && a.email === m.email)) people.push({ accountId: null, teamId: m.teamId, kind: 'manager', name: m.name, email: m.email, signedIn: m.signed, passId: null, order: 1 });
  }
  for (const a of accounts) {
    const kind: AccountKind = [...mgr.values()].some((m) => m.teamId === a.teamId && m.email === a.email) ? 'manager' : 'member';
    people.push({ accountId: a.id, teamId: a.teamId, kind, name: a.name, email: a.email, signedIn: a.userId !== null, passId: null, order: kind === 'manager' ? 1 : 2 });
  }
  const no = (id: string) => w.teams.find((t) => t.id === id)?.number ?? '';
  const num = (id: string) => (/^[0-9]{1,9}$/.test(no(id)) ? Number(no(id)) : Infinity);
  people.sort((a, b) => num(a.teamId) - num(b.teamId) || (no(a.teamId) < no(b.teamId) ? -1 : no(a.teamId) > no(b.teamId) ? 1 : 0) || a.order - b.order
    || (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0) || ((a.email ?? '') < (b.email ?? '') ? -1 : (a.email ?? '') > (b.email ?? '') ? 1 : 0));
  return people.map(({ order: _order, ...person }) => person);
}

/**
 * Adding or correcting one student, in the SQL's order. Staff learn why an address is refused; a team manager gets one
 * vague message so they cannot probe other teams or the staff list. Throws an 'invalid' ApiError carrying the message to show.
 */
export function checkSave(w: AccountsWorld, teamId: string, old: StoredAccount | undefined, name: string, email: string, staff: boolean): { name: string; email: string } {
  const nm = name.trim(), addr = email.trim().toLowerCase();
  if (nm.length < 1 || nm.length > 100) throw new ApiError('invalid', 'enter a name of up to 100 characters');
  if (!validAddress(addr)) throw new ApiError('invalid', 'enter a valid email address');
  if (!old && w.accounts.filter((a) => a.teamId === teamId).length >= MAX_STUDENTS) throw new ApiError('invalid', `a team has at most ${MAX_STUDENTS} student accounts`);
  if (!old || old.email !== addr) {
    const other = w.accounts.find((a) => a.email === addr);
    if (other) {
      if (other.teamId === teamId) throw new ApiError('invalid', 'This address already has an account on the team.');
      if (!staff) throw new ApiError('invalid', 'This address cannot be added to the team.');
      throw new ApiError('invalid', `This address is already on team ${w.teams.find((t) => t.id === other.teamId)?.number}.`);
    }
    if (w.staff.has(addr)) throw new ApiError('invalid', staff ? 'This address is already event staff.' : 'This address cannot be added to the team.');
    if (w.managers.some((m) => m.teamId === teamId && m.coordinator && m.email === addr)) throw new ApiError('invalid', 'A coordinator cannot also be a student on the team.');
  }
  return { name: nm, email: addr };
}

/** The import's verdict on every row, in the SQL's rule order, and what a real run would do with it. */
export function planImport(w: AccountsWorld, input: AccountImportRow[]): { rows: PlannedRow[]; result: AccountImportResult } {
  const src = input.map((x: Partial<AccountImportRow> & { row?: unknown }, i) => {
    const ord = i + 1, raw = x?.row;
    return {
      ord, rn: typeof raw === 'number' && raw >= 0 && raw <= 1000000 ? Math.floor(raw) : ord,
      teamText: (typeof x?.team === 'string' || typeof x?.team === 'number' ? String(x.team) : '').trim(),
      name: (typeof x?.name === 'string' ? x.name : '').trim(),
      addr: (typeof x?.email === 'string' ? x.email : '').trim().toLowerCase(),
      role: (typeof x?.role === 'string' ? x.role : '').trim().toLowerCase(),
    };
  });
  const a = src.map((s) => {
    const team = w.teams.find((t) => teamNumber(t.number) === s.teamText.toLowerCase()) ?? null;
    const roleOk = ['', 'member', 'manager', 'coordinator'].includes(s.role), nameOk = s.name.length >= 1 && s.name.length <= 100;
    return { ...s, team, student: s.role !== 'coordinator', addrOk: validAddress(s.addr), roleOk, nameOk, ok: !!team && validAddress(s.addr) && roleOk && nameOk };
  });
  const firstOf = (key: (r: (typeof a)[number]) => string) => { const m = new Map<string, (typeof a)[number]>(); for (const r of a) if (!m.has(key(r))) m.set(key(r), r); return (r: (typeof a)[number]) => m.get(key(r))!; };
  const firstDup = firstOf((r) => `${r.ok}|${r.team?.id}|${r.addr}`), firstAddr = firstOf((r) => `${r.ok && r.student}|${r.addr}`);
  const mgrAt = (teamId: string, addr: string) => { const hit = w.managers.filter((m) => m.teamId === teamId && m.email === addr); return { marked: hit.some((m) => m.coordinator), unmarked: hit.some((m) => !m.coordinator) }; };
  const err1 = a.map((r) => {
    const ex = w.accounts.find((x) => x.email === r.addr);
    if (!r.team) return `Team ${r.teamText} is not in this event.`;
    if (!r.addrOk) return 'Row has an address that is not an email address.';
    if (!r.roleOk) return 'Row has a role that is not member, manager or coordinator.';
    if (!r.nameOk) return 'Row needs a name of up to 100 characters.';
    if (firstDup(r) !== r) return `This address appears twice for team ${r.team.number}.`;
    const first = firstAddr(r);
    if (r.student && first.team!.id !== r.team.id) return `This address is already on team ${first.team!.number}.`;
    if (r.student && ex && ex.teamId !== r.team.id) return `This address is already on team ${w.teams.find((t) => t.id === ex.teamId)?.number}.`;
    return null;
  });
  // Students a team would have: accounts whose address the file does not list for it, plus the file's good student rows.
  const kept = (teamId: string) => w.accounts.filter((x) => x.teamId === teamId && !a.some((r) => r.team?.id === teamId && r.addr === x.email)).length;
  const rows: PlannedRow[] = a.map((r, i) => {
    const ex = w.accounts.find((x) => x.email === r.addr), { marked, unmarked } = r.team ? mgrAt(r.team.id, r.addr) : { marked: false, unmarked: false };
    const exTeam = ex?.teamId;
    const nFile = r.team ? a.filter((q, j) => q.team?.id === r.team!.id && err1[j] === null && q.student).length : 0;
    const error = err1[i]
      ?? (r.student && r.team && nFile + kept(r.team.id) > MAX_STUDENTS ? `Team ${r.team.number} would have more than ${MAX_STUDENTS} students.` : null)
      ?? (w.staff.has(r.addr) ? 'This address is already event staff.' : null)
      ?? ((r.role === 'coordinator' && exTeam === r.team?.id) || (r.role === '' && marked) ? 'A coordinator cannot also be a student on the team.' : null);
    let outcome: PlannedRow['outcome'] = null;
    if (!error) {
      if (r.role === 'coordinator') outcome = marked && !unmarked ? 'unchanged' : marked || unmarked ? 'changed' : 'added';
      else if (exTeam !== r.team!.id) outcome = 'added';
      else if (ex!.name === r.name && !(r.role === 'member' && (marked || unmarked)) && !(r.role === 'manager' && !(unmarked && !marked))) outcome = 'unchanged';
      else outcome = 'changed';
    }
    return { team: r.team, addr: r.addr, name: r.name, role: r.role, error, outcome, demote: !error && r.role === 'member' && (marked || unmarked) };
  });
  const count = (o: string) => rows.filter((r) => r.outcome === o).length;
  const order = a.map((r, i) => ({ r, i })).sort((x, y) => x.r.rn - y.r.rn || x.r.ord - y.r.ord);
  return {
    rows,
    result: {
      added: count('added'), changed: count('changed'), unchanged: count('unchanged'),
      demoted: order.filter(({ i }) => rows[i].demote).map(({ r, i }) => ({ team: rows[i].team!.number, name: r.name, email: r.addr })),
      errors: order.filter(({ i }) => rows[i].error).map(({ r, i }) => ({ row: r.rn, message: rows[i].error! })),
    },
  };
}
