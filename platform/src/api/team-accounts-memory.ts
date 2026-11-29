import { ApiError, type RoleRow, type Session } from './types';
import {
  MAX_IMPORT_ROWS, checkSave, listAccounts, planImport,
  type AccountImportRow, type AccountsWorld, type ManagerEntry, type StoredAccount, type TeamAccount,
} from './team-accounts';

/** What the in-memory API tells the accounts store: who is asking, and the manager roles it keeps itself. */
export interface AccountsHost {
  me(): Session | null;
  /** Organiser or Chair (a platform spectator is neither). */
  staff(eventId: string): boolean;
  manages(eventId: string, teamId: string): boolean;
  spectator(eventId: string): boolean;
  active(eventId: string): boolean;
  teams(eventId: string): Array<{ id: string; number: string }>;
  managers(eventId: string): ManagerEntry[];
  staffAddresses(eventId: string): Array<string | null>;
  /** Gives the address team_manager for the team (coordinator true or false), or takes it away (null). */
  setManager(eventId: string, teamId: string, email: string, name: string, coordinator: boolean | null): void;
}

const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const DENIED = "only event staff or the team's manager can change its accounts";
let seq = 0;

/** The in-memory twin of the team account functions in 0062_team_accounts.sql: same rules, same messages. */
export class MemoryTeamAccounts {
  private accounts: StoredAccount[] = [];
  constructor(private host: AccountsHost) {}

  private world(eventId: string): AccountsWorld {
    return {
      teams: this.host.teams(eventId), accounts: this.accounts.filter((a) => a.eventId === eventId), managers: this.host.managers(eventId),
      staff: new Set(this.host.staffAddresses(eventId).map((a) => (a ?? '').trim().toLowerCase()).filter(Boolean)),
    };
  }
  private access(eventId: string, teamId: string | undefined, denied = DENIED): boolean {
    const staff = this.host.staff(eventId);
    if (!staff && !(teamId && this.host.manages(eventId, teamId))) throw new ApiError('forbidden', denied);
    return staff;
  }

  /** The stored accounts of one team, and one account by id, for the passes that match them. */
  forTeam(eventId: string, teamId: string): StoredAccount[] { return this.accounts.filter((a) => a.eventId === eventId && a.teamId === teamId); }
  find(accountId: string): StoredAccount | undefined { return this.accounts.find((a) => a.id === accountId); }
  /** Signing in claims every account with that address. */
  claim(email: string, userId: string) { for (const a of this.accounts) if (a.email === email) a.userId = userId; }
  dropTeam(teamId: string) { this.accounts = this.accounts.filter((a) => a.teamId !== teamId); }
  /** The student's own memberships, as the roles the app shows them under. A platform spectator is only a spectator. */
  memberRows(eventId: string): RoleRow[] {
    const me = this.host.me();
    if (!me || !this.host.active(eventId) || this.host.spectator(eventId)) return [];
    return this.accounts.filter((a) => a.eventId === eventId && a.email === me.email)
      .map((a) => ({ id: `member:${eventId}:${a.teamId}`, eventId, userId: me.userId, role: 'team_member' as const, panel: null, teamId: a.teamId, email: me.email, name: a.name }));
  }

  async list(eventId: string, teamId?: string): Promise<TeamAccount[]> {
    const staff = this.access(eventId, teamId, "only event staff or the team's manager can see its accounts");
    // A team manager reads the addresses of the team's accounts and their own, not the coordinator's or other managers'.
    const me = this.host.me()?.email ?? null;
    return copy(listAccounts(this.world(eventId), teamId).map((a) => (staff || a.accountId || a.email === me ? a : { ...a, email: null })));
  }
  async save(eventId: string, teamId: string, input: { accountId?: string; name: string; email: string }): Promise<string> {
    const world = this.world(eventId);
    if (!world.teams.some((t) => t.id === teamId)) throw new ApiError('forbidden', DENIED);
    const staff = this.access(eventId, teamId);
    const old = input.accountId ? world.accounts.find((a) => a.id === input.accountId && a.teamId === teamId) : undefined;
    if (input.accountId && !old) throw new ApiError('forbidden', DENIED);
    const holds = (addr: string) => world.managers.some((m) => m.teamId === teamId && m.email === addr);
    if (old && !staff && holds(old.email)) throw new ApiError('forbidden', "only event staff can change the team manager's account");
    const { name, email } = checkSave(world, teamId, old, input.name, input.email, staff);
    if (!old) { const id = `account-${++seq}`; this.accounts.push({ id, eventId, teamId, email, name, userId: null }); return id; }
    const was = old.email, moves = was !== email && holds(was);
    Object.assign(old, { name, email, ...(was !== email ? { userId: null } : {}) });
    if (moves) { this.host.setManager(eventId, teamId, was, name, null); this.host.setManager(eventId, teamId, email, name, false); }
    return old.id;
  }
  async remove(accountId: string): Promise<void> {
    const a = this.accounts.find((x) => x.id === accountId);
    if (!a) throw new ApiError('forbidden', DENIED);
    const staff = this.access(a.eventId, a.teamId);
    if (this.world(a.eventId).managers.some((m) => m.teamId === a.teamId && m.email === a.email)) {
      if (!staff) throw new ApiError('forbidden', "only event staff can change the team manager's account");
      this.host.setManager(a.eventId, a.teamId, a.email, a.name, null);
    }
    this.accounts = this.accounts.filter((x) => x.id !== accountId);
  }
  async import(eventId: string, rows: AccountImportRow[], dryRun: boolean) {
    if (!this.host.staff(eventId)) throw new ApiError('forbidden', 'only event staff can import team accounts');
    if (!Array.isArray(rows)) throw new ApiError('invalid', 'send the rows as a list');
    if (rows.length > MAX_IMPORT_ROWS) throw new ApiError('invalid', `import at most ${MAX_IMPORT_ROWS} rows at once`);
    const { rows: plan, result } = planImport(this.world(eventId), rows);
    // Anything but an explicit false is a dry run.
    if (dryRun !== false) return copy(result);
    if (result.errors.length) throw new ApiError('invalid', `the sheet has ${result.errors.length} row(s) with problems; nothing was imported`);
    for (const p of plan) {
      const team = p.team!.id;
      if (p.role !== 'coordinator' && p.outcome !== 'unchanged') {
        const old = this.accounts.find((a) => a.eventId === eventId && a.teamId === team && a.email === p.addr);
        if (old) old.name = p.name; else this.accounts.push({ id: `account-${++seq}`, eventId, teamId: team, email: p.addr, name: p.name, userId: null });
      }
      if (p.demote) this.host.setManager(eventId, team, p.addr, p.name, null);
      if ((p.role === 'manager' || p.role === 'coordinator') && p.outcome !== 'unchanged') this.host.setManager(eventId, team, p.addr, p.name, p.role === 'coordinator');
    }
    return copy(result);
  }
}
