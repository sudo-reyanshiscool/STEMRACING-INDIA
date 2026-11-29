// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TeamRow } from '../../src/api';
import { teamPicker } from '../../src/ui/team-picker';

const team = (n: number): TeamRow => ({ id: `t${n}`, eventId: 'e1', number: String(n), name: `Team ${n}`, school: '' });
const [one, two, three] = [team(1), team(2), team(3)];
const KEY = 'stem-racing-india-team:e1';
const choose = (element: HTMLElement, id: string) => { const s = element.querySelector('select')!; s.value = id; s.dispatchEvent(new Event('change', { bubbles: true })); };
afterEach(() => { localStorage.clear(); document.body.replaceChildren(); vi.restoreAllMocks(); });

describe('the team picker', () => {
  it('is nothing at all for one team, which is simply the current one', () => {
    const picker = teamPicker('e1', [two], () => { throw new Error('nothing to choose'); });
    expect(picker.element).toBeNull();
    expect(picker.current).toBe('t2');
  });

  it('offers each team by number and name, on the first one to begin with', () => {
    const picker = teamPicker('e1', [one, two, three], () => undefined);
    expect(picker.current).toBe('t1');
    const select = picker.element!.querySelector('select')!;
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([['t1', '1 · Team 1'], ['t2', '2 · Team 2'], ['t3', '3 · Team 3']]);
    expect(select.value).toBe('t1');
    expect(picker.element!.textContent).toContain('Team');
  });

  it('tells the page which team was chosen and remembers it for the next page of the event', () => {
    const chosen: string[] = [];
    const first = teamPicker('e1', [one, two, three], (id) => chosen.push(id));
    choose(first.element!, 't3');
    expect(chosen).toEqual(['t3']);
    expect(localStorage.getItem(KEY)).toBe('t3');
    const next = teamPicker('e1', [one, two, three], () => undefined);
    expect(next.current).toBe('t3');
    expect(next.element!.querySelector('select')!.value).toBe('t3');
  });

  it('keeps each event’s choice apart', () => {
    choose(teamPicker('e1', [one, two], () => undefined).element!, 't2');
    expect(teamPicker('e2', [one, two], () => undefined).current).toBe('t1');
  });

  it('ignores a remembered team it was not given', () => {
    localStorage.setItem(KEY, 'not-a-team-here');
    const picker = teamPicker('e1', [one, two], () => undefined);
    expect(picker.current).toBe('t1');
    expect(picker.element!.querySelector('select')!.value).toBe('t1');
    localStorage.setItem(KEY, 't3');   // a real team, but not one of this person's
    expect(teamPicker('e1', [one, two], () => undefined).current).toBe('t1');
  });

  it('works when the browser will not store anything', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    const chosen: string[] = [];
    const picker = teamPicker('e1', [one, two], (id) => chosen.push(id));
    expect(picker.current).toBe('t1');
    expect(() => choose(picker.element!, 't2')).not.toThrow();
    expect(chosen).toEqual(['t2']);
  });

  it('keeps two pickers on one page in step, so the sections of a page never disagree', () => {
    const a = teamPicker('e1', [one, two], () => undefined), seen: string[] = [];
    const b = teamPicker('e1', [one, two], (id) => seen.push(id));
    document.body.append(a.element!, b.element!);
    choose(a.element!, 't2');
    expect(b.element!.querySelector('select')!.value).toBe('t2');
    expect(seen).toEqual(['t2']);
  });

  it('copes with no teams', () => {
    expect(teamPicker('e1', [], () => undefined)).toEqual({ element: null, current: '' });
  });
});
