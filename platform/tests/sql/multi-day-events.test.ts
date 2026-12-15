import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { as, denied, makeDb, seedWorld, type Who, type World } from './harness';

// Migration 0067: an event may run for up to a week, set by organisers and Chairs only.

let w: World;
beforeAll(async () => { w = await seedWorld(await makeDb()); });
beforeEach(async () => { w = await seedWorld(w.db); });
afterAll(async () => w.db.close());

const setDates = (who: Who | null, start: string | null, end: string | null = null) =>
  as(w.db, who, (q) => q('select * from set_event_dates($1,$2,$3)', [w.eventId, start, end]));
const row = async () => (await w.db.query<any>('select starts_on, ends_on from events where id=$1', [w.eventId])).rows[0];
const day = (d: unknown) => new Date(d as string).toISOString().slice(0, 10);

describe('multi-day events', () => {
  it('lets an organiser or Chair set a two-day and a three-day event', async () => {
    await setDates('organiser', '2027-02-27', '2027-02-28');
    expect(day((await row()).ends_on)).toBe('2027-02-28');
    await setDates('chair', '2027-03-05', '2027-03-07');
    const r = await row();
    expect([day(r.starts_on), day(r.ends_on)]).toEqual(['2027-03-05', '2027-03-07']);
  });
  it('allows a week, counting both days, and no more', async () => {
    await setDates('organiser', '2027-03-01', '2027-03-07');
    expect(day((await row()).ends_on)).toBe('2027-03-07');
    await expect(setDates('organiser', '2027-03-01', '2027-03-08')).rejects.toMatchObject({ code: '22023' });
  });
  it('rejects a last day before the first, and a missing first day', async () => {
    await expect(setDates('organiser', '2027-03-05', '2027-03-04')).rejects.toMatchObject({ code: '22023' });
    await expect(setDates('organiser', null, '2027-03-04')).rejects.toMatchObject({ code: '22023' });
  });
  it('treats the same last day as a single day, and clears the end with null', async () => {
    await setDates('organiser', '2027-03-05', '2027-03-05');
    expect((await row()).ends_on).toBeNull();
    await setDates('organiser', '2027-03-05', '2027-03-06');
    await setDates('organiser', '2027-03-05', null);
    expect((await row()).ends_on).toBeNull();
  });
  it('keeps the table itself to a week, whatever writes it', async () => {
    await expect(w.db.query('update events set starts_on=$2, ends_on=$3 where id=$1', [w.eventId, '2027-03-01', '2027-03-09'])).rejects.toThrow(/event_length_one_week/);
    await expect(w.db.query('update events set starts_on=null, ends_on=$2 where id=$1', [w.eventId, '2027-03-09'])).rejects.toThrow(/event_length_one_week/);
  });
  it('is closed to everyone else', async () => {
    for (const who of ['judgeV', 'mgr1', 'outsider', null] as (Who | null)[]) await denied(setDates(who, '2027-03-01', '2027-03-02'));
  });
  it('is readable by signed-in users and signed-out visitors', async () => {
    await setDates('organiser', '2027-03-01', '2027-03-03');
    expect(day((await as(w.db, 'mgr1', (q) => q('select ends_on from events where id=$1', [w.eventId]))).rows[0].ends_on)).toBe('2027-03-03');
    const anonStart = (await as(w.db, null, (q) => q('select starts_on from events'))).rows.length;
    const anonEnd = (await as(w.db, null, (q) => q('select ends_on from events'))).rows.length;
    expect(anonEnd).toBe(anonStart);
  });
});
