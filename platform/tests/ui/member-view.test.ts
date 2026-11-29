// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { eventHomeScreen } from '../../src/ui/event-home';
import { eventNav } from '../../src/ui/event-nav';
import { eventsScreen } from '../../src/ui/events';
import { myScheduleScreen } from '../../src/ui/scheduling';
import { resultsScreen } from '../../src/ui/results';
import { scoresScreen } from '../../src/ui/scores';
import { racingScreen } from '../../src/ui/racing';
import { teamFilesScreen } from '../../src/ui/team-files';
import { submissionsScreen } from '../../src/ui/submissions';
import { teamFeedbackScreen } from '../../src/ui/team-feedback';
import { EMAILS, makeCtx, releaseResults, text, world } from './helpers';

const MEMBER = 'asha@x.test';
afterEach(() => document.body.replaceChildren());

/** The usual event with one student, Asha K, on team 1. Leaves the session signed in as that student. */
async function withMember() {
  const w = await world();
  await w.api.signIn(EMAILS.org);
  await w.api.importTeamAccounts(w.ev.id, [{ row: 1, team: '1', name: 'Asha K', email: MEMBER, role: 'member' }], false);
  await w.api.signIn(MEMBER);
  return w;
}
/** The app's standard not-available screen. */
const notAvailable = (el: HTMLElement) => el.getAttribute('aria-label') === 'Off the Track';
const links = async (api: Awaited<ReturnType<typeof withMember>>['api'], evId: string) => {
  const [event, roles] = await Promise.all([api.getEvent(evId), api.myRoles(evId)]);
  return [...eventNav(event!, roles, 'event').querySelectorAll('a')].map((a) => text(a));
};

describe('what a team member sees of an event', () => {
  it("a member's menu", async () => {
    const { api, ev } = await withMember();
    expect(await links(api, ev.id)).toEqual(['Event', 'My ID card', 'My Schedule', 'Submissions', 'Team feedback']);
    await releaseResults(api, ev.id);
    expect(await links(api, ev.id)).toEqual(['Event', 'My ID card', 'My Schedule', 'Submissions', 'Team feedback', 'Scores', 'Race control', 'Results']);
  });

  it("a member's event home is the ordinary page with their tiles", async () => {
    const { api, ev } = await withMember();
    const { ctx } = makeCtx(api);
    const tiles = async () => [...(await eventHomeScreen(ctx, ev.id)).querySelectorAll('a.tile h3')].map((h) => text(h));
    expect(await tiles()).toEqual(['My ID card', 'My Schedule', 'Submissions', 'Team feedback']);
    await releaseResults(api, ev.id);
    expect(await tiles()).toEqual(['My ID card', 'My Schedule', 'Scores', 'Race control', 'Submissions', 'Team feedback', 'Results']);
  });

  it('the events list does not promise a member a garage', async () => {
    const { api } = await withMember();
    const { ctx } = makeCtx(api);
    expect(text(await eventsScreen(ctx))).not.toContain('team garage');
    await api.signIn(EMAILS.mgr);
    expect(text(await eventsScreen(ctx))).toContain('team garage');
  });

  it("a member's submissions page has nothing to press", async () => {
    const { api, ev } = await withMember();
    const { ctx } = makeCtx(api);
    const calls: string[] = [];
    for (const name of ['submissionGuideState', 'uploadTeamFile', 'uploadTeamPhoto', 'uploadCompulsoryAsset', 'sendSubmissionConfirmation'] as const) {
      const original = api[name].bind(api) as (...a: unknown[]) => unknown;
      (api as unknown as Record<string, unknown>)[name] = (...a: unknown[]) => { calls.push(name); return original(...a); };
    }
    const screen = await submissionsScreen(ctx, ev.id);
    document.body.append(screen);
    expect(screen.querySelector('input[type=file]')).toBeNull();
    expect([...screen.querySelectorAll('button')].filter((b) => /upload|replace|delete|remove|send receipt/i.test(text(b)))).toEqual([]);
    expect(text(screen)).toContain('Your team manager or coordinator submits for the team.');
    expect(calls).toEqual([]);
  });

  it("a team manager's submissions page is unchanged", async () => {
    const { api, ev } = await world();
    const screen = await submissionsScreen(makeCtx(api).ctx, ev.id);
    document.body.append(screen);
    expect(screen.querySelector('input[type=file]')).not.toBeNull();
    expect(text(screen)).not.toContain('submits for the team');
  });

  it('shows the submission rows of their own team only', async () => {
    const { api, ev, t1 } = await withMember();
    const screen = await submissionsScreen(makeCtx(api).ctx, ev.id);
    expect(text(screen)).toContain(`${t1.number} · ${t1.name}`);
    expect(text(screen)).not.toContain('2 · Two');
  });

  it('feedback shows who sent it', async () => {
    const { api, ev, t1 } = await withMember();
    const { ctx } = makeCtx(api);
    let screen = await teamFeedbackScreen(ctx, ev.id);
    expect([...screen.querySelectorAll('#concern-team option')].map((o) => (o as HTMLOptionElement).value)).toEqual([t1.id]);
    screen.querySelector<HTMLTextAreaElement>('textarea')!.value = 'The timer stopped early.';
    screen.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(ctx.rerender).toHaveBeenCalled());
    screen = await teamFeedbackScreen(ctx, ev.id);
    expect(text(screen)).toContain('The timer stopped early.');
    expect(text(screen)).toContain('Sent by Asha K');
    await api.signIn(EMAILS.mgr);
    expect(text(await teamFeedbackScreen(ctx, ev.id))).toContain('Sent by Asha K');
  });

  it("a team manager's own concern is signed Team manager", async () => {
    const { api, ev, t1 } = await world();
    await api.submitTeamConcern(ev.id, t1.id, 'verbal', 'Late start.');
    expect(text(await teamFeedbackScreen(makeCtx(api).ctx, ev.id))).toContain('Sent by Team manager');
  });

  it('a member sees their team’s results after release, and the not-found screen before', async () => {
    const { api, ev, t1 } = await withMember();
    const { ctx } = makeCtx(api);
    expect(text(await resultsScreen(ctx, ev.id))).toContain('have not been released');
    expect(notAvailable(await resultsScreen(ctx, ev.id))).toBe(true);
    await releaseResults(api, ev.id, [{ teamId: t1.id, number: '1', name: 'One', rank: 1, total: 80, tied: false, areas: {}, penalties: 0 } as never]);
    const after = await resultsScreen(ctx, ev.id);
    expect(notAvailable(after)).toBe(false);
    expect(text(after)).toContain('Your team');
    expect(text(after)).toContain('Team 1 · One');
  });

  it('a member gets Scores and Race control only after release', async () => {
    const { api, ev } = await withMember();
    const { ctx } = makeCtx(api);
    expect(notAvailable(await scoresScreen(ctx, ev.id))).toBe(true);
    expect(notAvailable(await racingScreen(ctx, ev.id))).toBe(true);
    await releaseResults(api, ev.id);
    expect(notAvailable(await scoresScreen(ctx, ev.id))).toBe(false);
    expect(notAvailable(await racingScreen(ctx, ev.id))).toBe(false);
  });

  it("a member's team files page lets them look, not change", async () => {
    const { api, ev } = await withMember();
    const screen = await teamFilesScreen(makeCtx(api).ctx, ev.id);
    expect(screen.querySelector('input[type=file]')).toBeNull();
    expect(text(screen)).toContain('Available files');
  });

  it('removed while signed in: every page ends on the not-available screen', async () => {
    const { api, ev } = await withMember();
    const { ctx } = makeCtx(api);
    // Results released, so every page a member has is open to them before they are removed.
    await releaseResults(api, ev.id);
    const screens = [myScheduleScreen, submissionsScreen, teamFeedbackScreen, resultsScreen, scoresScreen, racingScreen, teamFilesScreen];
    for (const screen of screens) expect(notAvailable(await screen(ctx, ev.id)), screen.name).toBe(false);
    expect((await myScheduleScreen(ctx, ev.id)).querySelector('h1')?.textContent).toBe('My Schedule');
    await api.signIn(EMAILS.org);
    const account = (await api.listTeamAccounts(ev.id)).find((a) => a.kind === 'member')!;
    await api.removeTeamAccount(account.accountId!);
    await api.signIn(MEMBER);
    for (const screen of screens.filter((x) => x !== resultsScreen)) {
      const el = await screen(ctx, ev.id);
      expect(notAvailable(el), screen.name).toBe(true);
    }
    // Released results are public: the removed member sees exactly what anyone signed in with no part in the event sees.
    const theirs = text(await resultsScreen(ctx, ev.id));
    await api.signIn('nobody@x.test');
    expect(theirs).toBe(text(await resultsScreen(ctx, ev.id)));
    await api.signIn(MEMBER);
    expect(await api.myRoles(ev.id)).toEqual([]);
  });
});
