import { describe, expect, it } from 'vitest';
import { checkEventDates, MAX_EVENT_DAYS } from '../../src/api';
import { eventDates } from '../../src/ui/shell';
import { EMAILS, world } from '../ui/helpers';

describe('event dates', () => {
  it('accepts one to seven days and nothing else', () => {
    expect(MAX_EVENT_DAYS).toBe(7);
    expect(checkEventDates('2027-02-27', null)).toBeNull();
    expect(checkEventDates('2027-02-27', '')).toBeNull();
    expect(checkEventDates('2027-02-27', '2027-02-28')).toBeNull();
    expect(checkEventDates('2027-02-27', '2027-03-05')).toBeNull();
    expect(checkEventDates('2027-02-27', '2027-03-06')).toMatch(/at most 7 days/);
    expect(checkEventDates('2027-02-27', '2027-02-26')).toMatch(/before the first day/);
    expect(checkEventDates('2027-02-30', null)).toMatch(/first day/);
    expect(checkEventDates('2027-02-27', '2027-13-01')).toMatch(/last day/);
    expect(checkEventDates('', null)).toMatch(/first day/);
  });
  it('shows a range the short way', () => {
    expect(eventDates('2027-02-27')).toBe('27 Feb 2027');
    expect(eventDates('2027-02-27', null)).toBe('27 Feb 2027');
    expect(eventDates('2027-02-27', '2027-02-27')).toBe('27 Feb 2027');
    expect(eventDates('2027-02-27', '2027-02-28')).toBe('27–28 Feb 2027');
    expect(eventDates('2027-02-28', '2027-03-02')).toBe('28 Feb – 2 Mar 2027');
    expect(eventDates('2026-12-30', '2027-01-02')).toBe('30 Dec 2026 – 2 Jan 2027');
  });
  it('lets only an organiser or Chair set dates in the demo', async () => {
    const { api, ev } = await world();
    await expect(api.setEventDates(ev.id, { startsOn: '2027-02-27', endsOn: '2027-02-28' })).rejects.toMatchObject({ code: 'forbidden' });
    await api.signIn(EMAILS.judge);
    await expect(api.setEventDates(ev.id, { startsOn: '2027-02-27', endsOn: '2027-02-28' })).rejects.toMatchObject({ code: 'forbidden' });
    await api.signIn(EMAILS.org);
    const two = await api.setEventDates(ev.id, { startsOn: '2027-02-27', endsOn: '2027-02-28' });
    expect([two.startsOn, two.endsOn]).toEqual(['2027-02-27', '2027-02-28']);
    await expect(api.setEventDates(ev.id, { startsOn: '2027-02-27', endsOn: '2027-03-09' })).rejects.toMatchObject({ code: 'invalid' });
    expect((await api.getEvent(ev.id))?.endsOn).toBe('2027-02-28');
    const one = await api.setEventDates(ev.id, { startsOn: '2027-02-27', endsOn: null });
    expect(one.endsOn).toBeUndefined();
  });
});
