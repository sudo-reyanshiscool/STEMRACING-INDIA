import { currentStep, importSecret, macFor, parsePassCode, toHex } from '../pass/code';
import { teamActivities, type ScheduleDoc } from '../scheduling';
import type { TeamMemberPortrait } from './compulsory-assets';
import type { CheckOptions, DoorList, MyPass, PassArrivals, PassCardData, PassCheckResult, PassHolder, PassKind, PassStream, PassTeam, QueuedCheck, TeamPass, TeamPasses } from './passes';
import type { StoredAccount } from './team-accounts';
import { ApiError, type EventRow, type TeamRow } from './types';

/** What the in-memory passes need to know about the rest of the in-memory backend. */
export interface PassHost {
  userId(): string | null;
  /** Organisers and the Chair, never spectators. */
  staff(eventId: string): boolean;
  manages(eventId: string, teamId: string): boolean;
  /** Any role at the event other than team manager or spectator. */
  eventStaff(eventId: string): boolean;
  /** Undefined for a deleted or unknown event. */
  event(eventId: string): EventRow | undefined;
  team(eventId: string, teamId: string): TeamRow | undefined;
  members(eventId: string, teamId: string): TeamMemberPortrait[];
  managers(eventId: string, teamId: string): string[];
  /** The people holding team_manager with the coordinator mark at the event, and the teams they hold it on. */
  coordinators(eventId: string): Array<{ userId: string; teamIds: string[] }>;
  schedule(eventId: string): ScheduleDoc | null;
  /** The signed-in person's address, lower case. */
  email(): string | null;
  /** The ids of an event's teams. */
  teams(eventId: string): string[];
  /** The address a user signed in with. */
  emailOf(eventId: string, userId: string): string | null;
  /** A team's student accounts, and one account by id. */
  accounts(eventId: string, teamId: string): StoredAccount[];
  account(accountId: string): StoredAccount | undefined;
}

interface Pass {
  /** A coordinator's pass belongs to no one team: its `teamId` is ''. */
  id: string; eventId: string; teamId: string; kind: PassKind; memberId: string | null; userId: string | null; holderName: string;
  nameKey: string; sourceHash: string; portrait: string | null; portraitHash: string | null; token: string | null; holder: string | null; presenter: string | null;
  linkSentAt: string | null; claimedAt: string | null; created: number;
  /** When a student pass was first found without its member. Kept a week in case the member is being corrected. */
  orphanedAt: number | null;
  /** The account this student pass belongs to. */
  accountId: string | null;
}
/** A match made or removed by hand. It holds while the account keeps the name and address it had then. */
interface Hand { passId: string | null; name: string; email: string }
interface Check extends QueuedCheck { eventId: string }

const forbidden = (message = 'Passes are for the team and event organisers') => new ApiError('forbidden', message);
const randomHex = (bytes: number) => toHex(crypto.getRandomValues(new Uint8Array(bytes)));
const uuid = () => crypto.randomUUID();
const nameKey = (n: string) => n.trim().replace(/\s+/g, ' ').toLowerCase();
const tidy = (n: string) => n.trim().replace(/\s+/g, ' ');
/** A short fingerprint of a picture, standing in for the database's md5. */
const fingerprint = (text: string) => { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0; return `${text.length.toString(16)}-${h.toString(16)}`; };

const ORPHAN_DAYS = 7;
/** Team-number order: numbers as numbers first, then the rest as text. */
const byNumber = (a: TeamRow, b: TeamRow) => {
  const n = (t: TeamRow) => (/^[0-9]{1,9}$/.test(t.number) ? Number(t.number) : null), x = n(a), y = n(b);
  return (x === null ? 1 : 0) - (y === null ? 1 : 0) || (x !== null && y !== null ? x - y : 0) || a.number.localeCompare(b.number) || a.id.localeCompare(b.id);
};
const blank = (eventId: string, teamId: string, kind: PassKind, userId: string | null, memberId: string | null, created: number): Pass => ({
  id: uuid(), eventId, teamId, kind, memberId, userId, holderName: '', nameKey: '', sourceHash: '', portrait: null, portraitHash: null,
  token: null, holder: null, presenter: null, linkSentAt: null, claimedAt: null, created, orphanedAt: null, accountId: null });

/** An in-memory copy of the rules in migrations 0059 to 0064, for tests and the offline showcase. */
export class MemoryPasses {
  private passes: Pass[] = [];
  private checks: Check[] = [];
  private pulse = new Map<string, string>();
  private seq = 0;
  private hands = new Map<string, Hand>();
  constructor(private host: PassHost, private now: () => number = Date.now) {}

  private pulseKey(eventId: string): string {
    if (!this.pulse.has(eventId)) this.pulse.set(eventId, randomHex(32));
    return this.pulse.get(eventId)!;
  }
  private teamAccess(eventId: string, teamId: string): void {
    if (!this.host.userId() || !this.host.event(eventId) || !this.host.team(eventId, teamId) || !(this.host.staff(eventId) || this.host.manages(eventId, teamId))) throw forbidden();
  }
  private guard(passId: string): Pass {
    const p = this.passes.find((x) => x.id === passId);
    if (!p) throw forbidden();
    if (p.kind === 'coordinator') {
      // Her own pass, or the event's organisers and Chair: never a team's manager.
      this.follow(p.eventId);
      if (!this.passes.includes(p) || !this.host.userId() || !this.host.event(p.eventId) || !(this.host.staff(p.eventId) || (p.userId === this.host.userId() && this.holderOf(p)))) throw forbidden();
      return p;
    }
    this.teamAccess(p.eventId, p.teamId);
    this.follow(p.eventId);
    return p;
  }
  private doorAccess(eventId: string): void {
    if (!this.host.userId() || !this.host.event(eventId) || !this.host.staff(eventId)) throw forbidden('Door checks are for event organisers');
  }
  /** The teams a person coordinates at the event, in team-number order. */
  private coordTeams(eventId: string, userId: string | null): TeamRow[] {
    const ids = this.host.coordinators(eventId).find((c) => c.userId === userId)?.teamIds ?? [];
    return ids.map((id) => this.host.team(eventId, id)).filter((t): t is TeamRow => !!t).sort(byNumber);
  }
  private holderOf(p: Pass): { name: string; role: string } | null {
    if (p.kind === 'coordinator') return this.coordTeams(p.eventId, p.userId).length ? { name: p.holderName, role: 'Coordinator' } : null;
    if (p.kind === 'manager') return this.host.managers(p.eventId, p.teamId).includes(p.userId!) ? { name: p.holderName, role: 'Team Manager' } : null;
    const m = this.host.members(p.eventId, p.teamId).find((x) => x.id === p.memberId);
    return m ? { name: tidy(m.name), role: m.role.trim() } : null;
  }
  private streamOf(eventId: string, teamId: string): PassStream | null {
    const doc = this.host.schedule(eventId);
    const streamId = doc?.allocations.find((a) => a.teamId === teamId)?.streamId;
    const index = doc ? doc.streams.findIndex((s) => s.id === streamId) : -1;
    return doc && index >= 0 ? { name: doc.streams[index].name, index } : null;
  }
  private schedule(eventId: string, teamId: string): Pick<PassCardData, 'stream' | 'activities' | 'timezone'> & { days: string[] } {
    const doc = this.host.schedule(eventId);
    if (!doc) return { stream: null, activities: [], timezone: 'Asia/Kolkata', days: [] };
    return { stream: this.streamOf(eventId, teamId), timezone: doc.timezone, days: doc.days.map((d) => d.date).sort(),
      activities: teamActivities(doc, teamId).map((a) => ({ title: a.title, kind: a.kind, start: a.start, end: a.end, location: a.location ?? '' })) };
  }
  /** What a coordinator's card and the door show for her teams: the team itself when there is one, else the first team's school (and others). */
  private coordinated(p: Pass) {
    const ts = this.coordTeams(p.eventId, p.userId), first = ts[0], one = ts.length === 1;
    const teams: PassTeam[] = ts.map((t) => ({ id: t.id, number: t.number, name: t.name, school: t.school }));
    const team = one ? { number: first.number, name: first.name, school: first.school }
      : { number: null, name: first.school + (ts.some((t) => t.school !== first.school) ? ' and others' : ''), school: '' };
    return { ts, first, one, teams, team };
  }
  private card(p: Pass): PassCardData {
    const h = this.holderOf(p)!, e = this.host.event(p.eventId)!;
    if (p.kind === 'coordinator') {
      const { ts, first, one, teams, team } = this.coordinated(p), base = this.schedule(p.eventId, first.id);
      const activities = ts.flatMap((t, o) => this.schedule(p.eventId, t.id).activities.map((a, i) => ({ a: { ...a, teamNumber: t.number }, o, i })))
        .sort((x, y) => Date.parse(x.a.start) - Date.parse(y.a.start) || x.o - y.o || x.i - y.i).map((x) => x.a);
      return { passId: p.id, kind: p.kind, name: h.name, role: h.role, team, teams, event: { id: e.id, name: e.name, startsOn: e.startsOn, days: base.days },
        stream: one ? base.stream : null, activities, timezone: base.timezone, portrait: p.portrait, pulseKey: this.pulseKey(p.eventId), now: this.now() };
    }
    const t = this.host.team(p.eventId, p.teamId)!, s = this.schedule(p.eventId, p.teamId);
    return { passId: p.id, kind: p.kind, name: h.name, role: h.role, team: { number: t.number, name: t.name, school: t.school }, event: { id: e.id, name: e.name, startsOn: e.startsOn, days: s.days },
      stream: s.stream, activities: s.activities, timezone: s.timezone, portrait: p.portrait, pulseKey: this.pulseKey(p.eventId), now: this.now() };
  }
  /**
   * A coordinator has one pass while she holds the mark on at least one team. A manager pass she had for a team she
   * coordinates is folded into it (its name, portrait and door checks), and goes. When the mark has gone from every
   * team, the pass goes the other way into the manager pass for a team she still manages.
   */
  private syncCoordinators(eventId: string): void {
    const marked = new Map(this.host.coordinators(eventId).map((c) => [c.userId, c.teamIds]));
    const ofEvent = () => this.passes.filter((p) => p.eventId === eventId);
    const coordinatorPass = (userId: string | null) => ofEvent().find((p) => p.kind === 'coordinator' && p.userId === userId);
    for (const userId of marked.keys()) if (!coordinatorPass(userId)) this.passes.push(blank(eventId, '', 'coordinator', userId, null, ++this.seq));
    const gone = new Set<string>();
    for (const m of ofEvent().filter((p) => p.kind === 'manager' && marked.get(p.userId!)?.includes(p.teamId))) {
      const k = coordinatorPass(m.userId)!;
      if (!k.holderName && m.holderName) k.holderName = m.holderName;
      if (!k.portrait && m.portrait) { k.portrait = m.portrait; k.portraitHash = m.portraitHash; }
      for (const c of this.checks) if (c.passId === m.id) c.passId = k.id;
      gone.add(m.id);
    }
    for (const k of ofEvent().filter((p) => p.kind === 'coordinator' && !marked.has(p.userId!))) {
      const teams = this.host.teams(eventId).filter((t) => this.host.team(eventId, t) && this.host.managers(eventId, t).includes(k.userId!))
        .map((t) => this.host.team(eventId, t)!).sort(byNumber);
      teams.forEach((team, n) => {
        let m = ofEvent().find((p) => p.kind === 'manager' && p.teamId === team.id && p.userId === k.userId);
        if (!m) { m = blank(eventId, team.id, 'manager', k.userId, null, ++this.seq); this.passes.push(m); }
        if (!m.holderName) m.holderName = k.holderName;
        if (!m.portrait && k.portrait) { m.portrait = k.portrait; m.portraitHash = k.portraitHash; }
        if (n === 0) for (const c of this.checks) if (c.passId === k.id) c.passId = m.id;
      });
      gone.add(k.id);
    }
    if (gone.size) { this.passes = this.passes.filter((p) => !gone.has(p.id)); this.checks = this.checks.filter((c) => !gone.has(c.passId)); }
  }
  private sync(eventId: string, teamId: string, opened = true): void {
    this.syncCoordinators(eventId);
    const members = this.host.members(eventId, teamId), live = new Set(members.map((m) => m.id));
    const mine = () => this.passes.filter((p) => p.eventId === eventId && p.teamId === teamId);
    for (const m of members) {
      const hash = fingerprint(m.photoBase64 ?? ''), key = nameKey(m.name);
      const existing = mine().find((p) => p.kind === 'student' && p.memberId === m.id);
      if (existing) { existing.nameKey = key; existing.sourceHash = hash; existing.orphanedAt = null; continue; }
      const orphans = mine().filter((p) => p.kind === 'student' && !live.has(p.memberId!));
      // A pass an account holds follows only its name: a portrait alone could hand it to someone else (0063).
      const hit = orphans.find((p) => !!m.photoBase64 && p.sourceHash === hash && !p.accountId) ?? orphans.find((p) => key !== '' && p.nameKey === key);
      if (hit) { hit.memberId = m.id; hit.nameKey = key; hit.sourceHash = hash; hit.orphanedAt = null; }
      else this.passes.push({ id: uuid(), eventId, teamId, kind: 'student', memberId: m.id, userId: null, holderName: '', nameKey: key, sourceHash: hash, portrait: null, portraitHash: null,
        token: null, holder: null, presenter: null, linkSentAt: null, claimedAt: null, created: ++this.seq, orphanedAt: null, accountId: null });
    }
    const managers = this.host.managers(eventId, teamId);
    // A coordinator holds her one pass instead of a manager pass for each of her teams.
    const coordinators = new Set(this.host.coordinators(eventId).filter((c) => c.teamIds.includes(teamId)).map((c) => c.userId));
    for (const userId of managers) if (!coordinators.has(userId) && !mine().some((p) => p.kind === 'manager' && p.userId === userId))
      this.passes.push(blank(eventId, teamId, 'manager', userId, null, ++this.seq));
    // A pass whose member has gone is refused from now on. One that reached a phone, has a link out or is held by an account is kept a week.
    const now = this.now(), orphan = (p: Pass) => p.kind === 'student' && !live.has(p.memberId!);
    for (const p of mine()) if (orphan(p) && p.orphanedAt === null) p.orphanedAt = now;
    // A manager who is removed takes with them whatever they were showing on the team's behalf.
    if (mine().some((p) => p.kind === 'manager' && !managers.includes(p.userId!))) for (const p of mine()) if (p.kind === 'student') p.presenter = null;
    this.match(eventId, teamId);
    const gone = new Set(mine().filter((p) => (p.kind === 'student'
      ? orphan(p) && ((p.holder === null && p.token === null && !p.accountId) || now - p.orphanedAt! > ORPHAN_DAYS * 86_400_000) : opened && !managers.includes(p.userId!))).map((p) => p.id));
    this.passes = this.passes.filter((p) => !gone.has(p.id));
    this.checks = this.checks.filter((c) => !gone.has(c.passId));
  }
  /** The hand match still in force for an account, or undefined once its name or address has changed. */
  private hand(a: StoredAccount): Hand | undefined {
    const hand = this.hands.get(a.id);
    return hand && hand.name === a.name && hand.email === a.email ? hand : undefined;
  }
  /**
   * Matches students' accounts to their passes by name, ignoring case and spacing, where there is no doubt. A hand match
   * or unmatch is left alone. An account whose pass is orphaned counts as unmatched, and lets go of it when matched to a live one (0063).
   */
  private match(eventId: string, teamId: string): void {
    const accounts = this.host.accounts(eventId, teamId);
    const students = () => this.passes.filter((p) => p.eventId === eventId && p.teamId === teamId && p.kind === 'student');
    for (const p of students()) {
      const a = p.accountId ? accounts.find((x) => x.id === p.accountId) : undefined;
      if (p.accountId && (!a || (!this.hand(a) && nameKey(a.name) !== p.nameKey))) p.accountId = null;
    }
    const held = (a: StoredAccount) => students().some((p) => p.accountId === a.id && p.orphanedAt === null);
    for (const p of students()) {
      if (p.accountId || !p.nameKey || p.orphanedAt !== null) continue;
      const sameAccounts = accounts.filter((a) => !held(a) && nameKey(a.name) === p.nameKey);
      const samePasses = students().filter((q) => !q.accountId && q.orphanedAt === null && q.nameKey === p.nameKey);
      if (sameAccounts.length === 1 && samePasses.length === 1 && !this.hand(sameAccounts[0])) {
        for (const q of students()) if (q.accountId === sameAccounts[0].id) q.accountId = null;
        p.accountId = sameAccounts[0].id;
      }
    }
  }
  /** The database brings passes in line whenever a team's members or managers change. Here that happens on the way in. */
  private follow(eventId: string): void {
    this.syncCoordinators(eventId);
    for (const key of new Set(this.passes.filter((p) => p.eventId === eventId).map((p) => p.teamId))) if (this.host.team(eventId, key)) this.sync(eventId, key, false);
  }

  private ownAccount(p: Pass): boolean {
    const email = this.host.email();
    return p.kind === 'student' && !!p.accountId && !!email && this.host.account(p.accountId)?.email === email;
  }
  /** The signed-in person's own: their manager pass, or the student pass their account is matched to. */
  private mine(p: Pass): boolean { return p.kind === 'student' ? this.ownAccount(p) : p.userId === this.host.userId(); }
  /** A team manager whose account is matched to their own place on the team list holds that student pass, not a manager pass. */
  private superseded(p: Pass): boolean {
    if (p.kind !== 'manager' || !p.userId) return false;
    const email = this.host.emailOf(p.eventId, p.userId);
    return !!email && this.passes.some((q) => q.eventId === p.eventId && q.teamId === p.teamId && q.kind === 'student' && q.orphanedAt === null && !!q.accountId && this.host.account(q.accountId)?.email === email);
  }

  /** A coordinator's row on the Paddock Passes page carries what her own card shows, as the page's team is only one of hers. */
  private ownCard(p: Pass): NonNullable<TeamPass['card']> {
    const { team, teams, stream, activities } = this.card(p);
    return { team, teams, stream, activities };
  }
  async teamPasses(eventId: string, teamId: string): Promise<TeamPasses> {
    this.teamAccess(eventId, teamId); this.sync(eventId, teamId);
    const e = this.host.event(eventId)!, t = this.host.team(eventId, teamId)!, s = this.schedule(eventId, teamId), order = this.host.members(eventId, teamId).map((m) => m.id);
    // A coordinator's pass is listed for each team she coordinates, to her and to staff, never to a team's own manager.
    const hers = (p: Pass) => p.kind === 'coordinator' && (this.host.staff(eventId) || p.userId === this.host.userId()) && this.coordTeams(eventId, p.userId).some((t) => t.id === teamId);
    const rows = this.passes.filter((p) => p.eventId === eventId && (p.teamId === teamId || hers(p)) && this.holderOf(p) && !this.superseded(p))
      .sort((a, b) => a.kind.localeCompare(b.kind) || order.indexOf(a.memberId ?? '') - order.indexOf(b.memberId ?? '') || a.created - b.created);
    const passes: TeamPass[] = rows.map((p) => { const h = this.holderOf(p)!; return { id: p.id, kind: p.kind, memberId: p.memberId, name: h.name, role: h.role,
      status: p.holder ? 'claimed' : p.token ? 'sent' : 'new', claimedAt: p.claimedAt, linkSentAt: p.linkSentAt, portrait: p.portrait,
      portraitStale: p.kind === 'student' && (p.portrait === null || p.portraitHash !== p.sourceHash), sourceHash: p.kind === 'student' ? p.sourceHash : null, mine: this.mine(p),
      accountId: p.kind === 'student' ? p.accountId : null, ...(p.kind === 'coordinator' ? { card: this.ownCard(p) } : {}) }; });
    return { now: this.now(), team: { id: t.id, number: t.number, name: t.name, school: t.school }, event: { id: e.id, name: e.name, startsOn: e.startsOn, days: s.days },
      stream: s.stream, activities: s.activities, timezone: s.timezone, pulseKey: this.pulseKey(eventId), passes };
  }
  async setPassPortrait(passId: string, jpeg: string, source?: string | null): Promise<void> {
    const p = this.guard(passId);
    if (p.kind !== 'student' && p.userId !== this.host.userId() && !this.host.staff(p.eventId)) throw forbidden('A manager adds their own portrait');
    let bytes: string;
    try { bytes = atob(jpeg); } catch { throw new ApiError('invalid', 'The portrait must be a JPEG'); }
    if (bytes.length < 4 || bytes.length > 65536 || !bytes.startsWith('\xff\xd8\xff')) throw new ApiError('invalid', 'The portrait must be a JPEG of at most 64 KB');
    p.portrait = jpeg; p.portraitHash = source ?? p.sourceHash;
  }
  async setManagerPassName(passId: string, name: string): Promise<void> {
    const p = this.guard(passId), n = tidy(name);
    if (p.kind === 'student' || n.length < 1 || n.length > 100) throw new ApiError('invalid', 'Enter the manager’s name, up to 100 characters');
    if (p.userId !== this.host.userId() && !this.host.staff(p.eventId)) throw forbidden('A manager names their own pass');
    p.holderName = n;
  }
  async passLink(passId: string): Promise<string> {
    const p = this.guard(passId);
    if (p.kind !== 'student' && p.userId !== this.host.userId() && !this.host.staff(p.eventId)) throw forbidden('A manager sends their own pass to their own phone');
    return this.issue(p);
  }
  /** A manager's or coordinator's pass with no name on it would read as genuine at the door and belong to nobody in particular. */
  private named(p: Pass): void {
    if (p.kind !== 'student' && !p.holderName) throw new ApiError('invalid', `Add the ${p.kind === 'coordinator' ? 'coordinator' : 'manager'}’s name to the pass first`);
  }
  private issue(p: Pass): string {
    this.named(p);
    p.token = randomHex(32); p.holder = null; p.claimedAt = null; p.linkSentAt = new Date(this.now()).toISOString();
    return p.token;
  }
  /** The signed-in person's own cards: the student pass their account is matched to and, for a manager with none, their manager pass. */
  async myPass(eventId: string): Promise<MyPass> {
    const email = this.host.email();
    if (!this.host.userId() || !email || !this.host.event(eventId)) return { state: 'none', passes: [] };
    const own: Pass[] = [];
    let unmatched = false, noList = false, onTeam = false;
    this.syncCoordinators(eventId);
    const coordinated = this.host.coordinators(eventId).find((c) => c.userId === this.host.userId())?.teamIds ?? [];
    for (const t of this.host.teams(eventId)) {
      this.sync(eventId, t, false);
      const accounts = this.host.accounts(eventId, t).filter((a) => a.email === email);
      const manages = this.host.managers(eventId, t).includes(this.host.userId()!);
      if (!accounts.length && !manages) continue;
      onTeam = true;
      if (coordinated.includes(t)) continue;   // her one pass below stands for every team she coordinates
      const students = this.passes.filter((p) => p.eventId === eventId && p.teamId === t && p.kind === 'student' && this.ownAccount(p) && this.holderOf(p));
      const manager = manages && !students.length ? this.passes.filter((p) => p.eventId === eventId && p.teamId === t && p.kind === 'manager' && p.userId === this.host.userId() && this.holderOf(p)) : [];
      own.push(...students, ...manager);
      if (!students.length && !manager.length) { if (this.host.members(eventId, t).length === 0) noList = true; else unmatched = true; }
    }
    const coordinator = this.passes.find((p) => p.eventId === eventId && p.kind === 'coordinator' && p.userId === this.host.userId() && this.holderOf(p));
    if (coordinator) own.push(coordinator);
    const passes = own.map((p) => ({ ...this.card(p), status: (p.holder ? 'claimed' : p.token ? 'sent' : 'new') as 'new' | 'sent' | 'claimed', claimedAt: p.claimedAt }));
    return { state: !onTeam ? 'none' : passes.length ? 'ready' : noList ? 'no-list' : unmatched ? 'unmatched' : 'none', passes };
  }
  async myPassLink(passId: string): Promise<string> {
    const p = this.passes.find((x) => x.id === passId);
    if (!p || !this.host.userId() || !this.holderOf(p) || !this.mine(p)) throw forbidden('This is not your pass');
    return this.issue(p);
  }
  /** What an account is matched to, after bringing the team's passes in line. */
  passOfAccount(eventId: string, teamId: string, accountId: string): string | null {
    if (this.host.team(eventId, teamId)) this.sync(eventId, teamId, false);
    return this.passes.find((p) => p.accountId === accountId && p.orphanedAt === null)?.id ?? null;
  }
  async setTeamAccountPass(accountId: string, passId: string | null): Promise<void> {
    const a = this.host.account(accountId);
    if (!a) throw forbidden('only event staff or the team’s manager can change its accounts');
    this.teamAccess(a.eventId, a.teamId);
    this.sync(a.eventId, a.teamId, false);
    const students = this.passes.filter((p) => p.eventId === a.eventId && p.teamId === a.teamId && p.kind === 'student');
    const target = passId === null ? null : students.find((p) => p.id === passId);
    if (passId !== null && !target) throw new ApiError('invalid', 'That pass is not on this team’s list.');
    for (const p of students) if (p.accountId === accountId) p.accountId = null;
    if (target) {
      const other = target.accountId ? this.host.account(target.accountId) : undefined;
      if (other) this.hands.set(other.id, { passId: null, name: other.name, email: other.email });
      target.accountId = accountId;
    }
    this.hands.set(accountId, { passId, name: a.name, email: a.email });
  }
  async resetPass(passId: string): Promise<void> {
    const p = this.guard(passId);
    p.token = null; p.holder = null; p.presenter = null; p.claimedAt = null; p.linkSentAt = null;
  }
  async presentPass(passId: string): Promise<string> {
    const p = this.guard(passId);
    this.named(p);
    // Everyone allowed to show a pass shares one secret, so a second person, or a reload, does not stop the first.
    p.presenter ??= randomHex(32);
    return p.presenter;
  }
  /** What the student's phone does with its link. No account is involved. */
  async claimPass(passId: string, token: string): Promise<{ secret: string; card: PassCardData }> {
    const found = this.passes.find((x) => x.id === passId);
    if (found) this.follow(found.eventId);
    const p = this.passes.find((x) => x.id === passId && x.token !== null && x.token === token);
    if (!p || !this.host.event(p.eventId) || !this.holderOf(p)) throw new ApiError('forbidden', 'pass link not valid');
    p.holder = randomHex(32); p.token = null; p.claimedAt = new Date(this.now()).toISOString();
    return { secret: p.holder, card: this.card(p) };
  }
  private async signer(p: Pass, step: number, mac: string): Promise<'holder' | 'presenter' | null> {
    for (const who of ['holder', 'presenter'] as const) { const secret = p[who]; if (secret && await macFor(await importSecret(secret), p.id, step) === mac.toUpperCase()) return who; }
    return null;
  }
  async passCard(passId: string, step: number, mac: string): Promise<PassCardData> {
    const found = this.passes.find((x) => x.id === passId);
    if (found) this.follow(found.eventId);
    const p = this.passes.find((x) => x.id === passId);
    if (!p || Math.abs(step - currentStep(this.now())) > 1 || !this.host.event(p.eventId) || !this.holderOf(p) || !(await this.signer(p, step, mac))) throw new ApiError('forbidden', 'pass not valid');
    return this.card(p);
  }
  private holder(p: Pass): PassHolder {
    const h = this.holderOf(p)!;
    if (p.kind === 'coordinator') {
      const { first, one, teams, team } = this.coordinated(p);
      return { ...h, kind: p.kind, team: { number: team.number, name: team.name }, teams, stream: one ? this.streamOf(p.eventId, first.id) : null, portrait: p.portrait };
    }
    const t = this.host.team(p.eventId, p.teamId)!;
    return { ...h, kind: p.kind, team: { number: t.number, name: t.name }, stream: this.streamOf(p.eventId, p.teamId), portrait: p.portrait };
  }
  private today(eventId: string, at: number): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: this.host.schedule(eventId)?.timezone ?? 'Asia/Kolkata' }).format(new Date(at));
  }
  async checkPass(eventId: string, code: string, options: CheckOptions = {}): Promise<PassCheckResult> {
    this.doorAccess(eventId); this.follow(eventId);
    const parsed = parsePassCode(code);
    const p = parsed && this.passes.find((x) => x.id === parsed.passId);
    if (!parsed || !p) return { result: 'unknown' };
    if (p.eventId !== eventId) return { result: 'wrong_event' };
    const who = await this.signer(p, parsed.step, parsed.mac);
    if (!this.holderOf(p) || !who) return { result: 'invalid' };
    if (Math.abs(parsed.step - currentStep(this.now())) > 1) return { result: 'expired' };
    const presenter = who === 'presenter' && p.kind === 'student', device = options.device ?? '', now = this.now();
    const prior = this.checks.filter((c) => c.passId === p.id && c.step === parsed.step && c.presenter === presenter).sort((a, b) => a.scannedAt.localeCompare(b.scannedAt))[0];
    const earlier = this.checks.filter((c) => c.passId === p.id && c.result === 'genuine' && c !== prior && this.today(eventId, Date.parse(c.scannedAt)) === this.today(eventId, now)).map((c) => c.scannedAt).sort()[0] ?? null;
    const same = !!prior && prior.result === 'genuine' && prior.device === device && Date.parse(prior.scannedAt) > now - 5000;
    const result = !prior || same ? 'genuine' : 'replay';
    if (!same) this.checks.push({ id: options.checkId ?? uuid(), eventId, passId: p.id, step: parsed.step, result, presenter, gate: (options.gate ?? '').trim().slice(0, 40), device, scannedAt: new Date(now).toISOString() });
    return { result, presenter, firstSeenToday: earlier, holder: this.holder(p) };
  }
  /** Passes in the door's order: by team number, and coordinators, who have no one team, last. */
  private listed(eventId: string): Pass[] {
    const number = (p: Pass) => (p.kind === 'coordinator' ? null : this.host.team(eventId, p.teamId)!.number);
    return this.passes.filter((p) => p.eventId === eventId && this.holderOf(p)).sort((a, b) => {
      const x = number(a), y = number(b);
      return (x === null ? 1 : 0) - (y === null ? 1 : 0) || (x !== null && y !== null ? x.localeCompare(y) : 0) || a.kind.localeCompare(b.kind) || a.created - b.created;
    });
  }
  async doorList(eventId: string): Promise<DoorList> {
    this.doorAccess(eventId); this.follow(eventId);
    return { now: this.now(), timezone: this.host.schedule(eventId)?.timezone ?? 'Asia/Kolkata', pulseKey: this.pulseKey(eventId),
      passes: this.listed(eventId).map((p) => { const h = this.holder(p); return { id: p.id, kind: p.kind, name: h.name, role: h.role, team: h.team, ...(h.teams ? { teams: h.teams } : {}), stream: h.stream, holder: p.holder, presenter: p.presenter, hasPortrait: p.portrait !== null }; }) };
  }
  async doorPortraits(eventId: string, after: string | null = null): Promise<Array<{ id: string; portrait: string }>> {
    this.doorAccess(eventId);
    return this.passes.filter((p) => p.eventId === eventId && p.portrait !== null && (after === null || p.id > after)).sort((a, b) => a.id.localeCompare(b.id)).slice(0, 40).map((p) => ({ id: p.id, portrait: p.portrait! }));
  }
  async recordPassChecks(eventId: string, checks: QueuedCheck[]): Promise<number> {
    this.doorAccess(eventId);
    if (!Array.isArray(checks) || checks.length > 500) throw new ApiError('invalid', 'Send up to 500 checks at a time');
    let added = 0;
    for (const c of checks) {
      if (!this.passes.some((p) => p.id === c.passId && p.eventId === eventId) || !['genuine', 'replay'].includes(c.result) || this.checks.some((x) => x.id === c.id)) continue;
      this.checks.push({ ...c, eventId, scannedAt: new Date(Math.min(Date.parse(c.scannedAt), this.now())).toISOString() }); added++;
    }
    return added;
  }
  async passArrivals(eventId: string): Promise<PassArrivals> {
    this.doorAccess(eventId); this.follow(eventId);
    const day = this.today(eventId, this.now()), listed = this.listed(eventId);
    const firstToday = (p: Pass) => this.checks.filter((c) => c.passId === p.id && c.result === 'genuine' && this.today(eventId, Date.parse(c.scannedAt)) === day).sort((a, b) => a.scannedAt.localeCompare(b.scannedAt))[0];
    const newest = (a: { firstSeen: string }, b: { firstSeen: string }) => b.firstSeen.localeCompare(a.firstSeen);
    const arrived = listed.flatMap((p) => {
      const first = firstToday(p);
      if (!first || p.kind === 'coordinator') return [];
      const h = this.holder(p);
      return [{ passId: p.id, name: h.name, kind: p.kind as 'student' | 'manager', teamNumber: h.team.number!, teamName: h.team.name, firstSeen: first.scannedAt, gate: first.gate }];
    }).sort(newest);
    const coordinators = listed.flatMap((p) => {
      const first = p.kind === 'coordinator' ? firstToday(p) : undefined;
      return first ? [{ passId: p.id, name: this.holder(p).name, kind: 'coordinator' as const, teams: this.coordinated(p).teams, firstSeen: first.scannedAt, gate: first.gate }] : [];
    }).sort(newest);
    return { day, total: listed.length, arrived, coordinators };
  }
  async passPulseKey(eventId: string): Promise<string> {
    if (!this.host.userId() || !this.host.event(eventId) || !this.host.eventStaff(eventId)) throw forbidden('The pass reference is for event staff');
    return this.pulseKey(eventId);
  }
}
