// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { compulsoryAssetsSection } from '../../src/ui/compulsory-assets';
import { passesScreen } from '../../src/ui/passes';
import { resultsScreen } from '../../src/ui/results';
import { submissionsScreen } from '../../src/ui/submissions';
import { teamBrandingScreen } from '../../src/ui/team-branding';
import { teamFeedbackScreen } from '../../src/ui/team-feedback';
import { teamFilesScreen } from '../../src/ui/team-files';
import { teamPhotoUploadSection } from '../../src/ui/team-photo-upload';
import { makeCtx, text } from './helpers';
import { PASS_EMAILS, passWorld, settle, useNodeCrypto } from './pass-helpers';

beforeAll(useNodeCrypto);
const COORD = 'coord@x.test';
const leavers: Array<() => void> = [];
afterEach(() => { leavers.splice(0).forEach((f) => f()); document.body.replaceChildren(); localStorage.clear(); vi.restoreAllMocks(); });

/** A coordinator for teams 1 and 2, signed in, whose last choice (on some other page) was team 2. */
async function coordinator(remember = true) {
  const w = await passWorld();
  await w.api.signIn(PASS_EMAILS.org);
  await w.api.importTeamAccounts(w.ev.id, ['1', '2'].map((team, i) => ({ row: i + 1, team, name: 'Priya Menon', email: COORD, role: 'coordinator' as const })), false);
  await w.api.signIn(COORD); await w.api.claimInvitations();
  if (remember) localStorage.setItem(`stem-racing-india-team:${w.ev.id}`, w.t2.id);
  const { ctx, leaves } = makeCtx(w.api);
  leavers.push(...leaves);
  return { w, ctx };
}
const pickers = (root: ParentNode) => [...root.querySelectorAll<HTMLSelectElement>('select[data-team-picker]')];
const choose = (select: HTMLSelectElement, id: string) => { select.value = id; select.dispatchEvent(new Event('change', { bubbles: true })); };

describe('every team page opens a two-team coordinator on the team she chose last', () => {
  it('Paddock Passes', async () => {
    const { w, ctx } = await coordinator();
    const spy = vi.spyOn(w.api, 'teamPasses');
    const root = await passesScreen(ctx, w.ev.id, { shader: false, makePortrait: async () => null });
    document.body.append(root); await settle();
    expect(pickers(root).map((s) => s.value)).toEqual([w.t2.id]);
    expect(spy).toHaveBeenCalledWith(w.ev.id, w.t2.id);
    expect(spy).not.toHaveBeenCalledWith(w.ev.id, w.t1.id);
    // Choosing again reloads, and the next page hears of it.
    choose(pickers(root)[0], w.t1.id); await settle();
    expect(spy).toHaveBeenLastCalledWith(w.ev.id, w.t1.id);
    expect(localStorage.getItem(`stem-racing-india-team:${w.ev.id}`)).toBe(w.t1.id);
  });

  it('Team branding', async () => {
    const { w, ctx } = await coordinator();
    const spy = vi.spyOn(w.api, 'teamBrandingProfile');
    const root = await teamBrandingScreen(ctx, w.ev.id);
    document.body.append(root);
    expect(pickers(root).map((s) => s.value)).toEqual([w.t2.id]);
    expect(spy).toHaveBeenCalledWith(w.ev.id, w.t2.id);
    choose(pickers(root)[0], w.t1.id); await settle();
    expect(spy).toHaveBeenLastCalledWith(w.ev.id, w.t1.id);
  });

  it('Team feedback sends the concern for the team in the picker', async () => {
    const { w, ctx } = await coordinator();
    const send = vi.spyOn(w.api, 'submitTeamConcern');
    const root = await teamFeedbackScreen(ctx, w.ev.id);
    document.body.append(root);
    expect(pickers(root).map((s) => s.value)).toEqual([w.t2.id]);
    (root.querySelector('#concern-message') as HTMLTextAreaElement).value = 'The lights went out.';
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true })); await settle();
    expect(send).toHaveBeenCalledWith(w.ev.id, w.t2.id, expect.any(String), 'The lights went out.');
  });

  it('Team files', async () => {
    const { w, ctx } = await coordinator();
    const root = await teamFilesScreen(ctx, w.ev.id);
    document.body.append(root);
    expect(pickers(root).map((s) => s.value)).toEqual([w.t2.id]);
  });

  it('Submissions: each section follows the one team, and a change in one carries to the others', async () => {
    const { w, ctx } = await coordinator();
    const media = vi.spyOn(w.api, 'getCompulsoryAssets');
    const root = await submissionsScreen(ctx, w.ev.id);
    document.body.append(root); await settle();
    expect(pickers(root)).toHaveLength(3);   // upload, photograph and compulsory media
    expect(pickers(root).map((s) => s.value)).toEqual([w.t2.id, w.t2.id, w.t2.id]);
    expect(media).toHaveBeenCalledWith(w.ev.id, w.t2.id);
    choose(pickers(root)[0], w.t1.id); await settle();
    expect(pickers(root).map((s) => s.value)).toEqual([w.t1.id, w.t1.id, w.t1.id]);
    expect(media).toHaveBeenLastCalledWith(w.ev.id, w.t1.id);
  });

  it('the media and photograph sections on their own', async () => {
    const { w, ctx } = await coordinator();
    const teams = await w.api.listTeams(w.ev.id);
    const ids = teams.map((t) => t.id);
    const media = await compulsoryAssetsSection(ctx, w.ev.id, teams, ids, false, ids);
    const photo = await teamPhotoUploadSection(ctx, w.ev.id, teams, ids, false, ids);
    document.body.append(media, photo); await settle();
    expect(pickers(document.body).map((s) => s.value)).toEqual([w.t2.id, w.t2.id]);
  });

  it('opens on the first team when nothing has been chosen yet, and when storage is off', async () => {
    const { w, ctx } = await coordinator(false);
    const root = await teamBrandingScreen(ctx, w.ev.id);
    expect(pickers(root).map((s) => s.value)).toEqual([w.t1.id]);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    const again = await teamBrandingScreen(ctx, w.ev.id);
    document.body.append(again);
    expect(pickers(again).map((s) => s.value)).toEqual([w.t1.id]);
    expect(() => choose(pickers(again)[0], w.t2.id)).not.toThrow();
  });

  it('keeps one team, one control: a manager of one team sees no picker, as before', async () => {
    const w = await passWorld();   // the team manager of team 1 only
    const { ctx, leaves } = makeCtx(w.api); leavers.push(...leaves);
    const root = await passesScreen(ctx, w.ev.id, { shader: false, makePortrait: async () => null });
    expect(pickers(root)).toHaveLength(0);
    expect(root.querySelector('select')).toBeNull();
    const branding = await teamBrandingScreen(ctx, w.ev.id);
    expect(pickers(branding)).toHaveLength(0);
    expect(branding.querySelector('select[aria-label="Branding team"]')).not.toBeNull();   // that page has always shown its one team
  });

  it('Results lists every team of a coordinator, so it has no team to choose', async () => {
    const { w, ctx } = await coordinator();
    const root = await resultsScreen(ctx, w.ev.id);
    expect(pickers(root)).toHaveLength(0);
    expect(text(root)).not.toContain('undefined');
  });
});
