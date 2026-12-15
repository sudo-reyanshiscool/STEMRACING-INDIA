import {managerOnly,garageHeader} from './team-garage';
import { memberOnly, teamIds } from './staff';
import { ApiError, type CardRow, type FeedbackRow, type PenaltyRow, type TeamRow } from '../api';
import type { RankRow, Ruleset } from '../engine';
import { errorText, notFound, tag } from './common';
import {resultDelivery} from './result-delivery';
import { jsonDownloads } from './json-downloads';
import type { Ctx } from './ctx';
import { h } from './dom';
import { eventDates } from './shell';
import { routeHref } from './router';

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
};
const num = (n: number) => String(Math.round(n * 10) / 10);
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Own team only. Cards arrive already limited by the Api to this manager's submitted, released cards; they are filtered
 * to the managed teams again here, so a person who also holds a staff role never sees other teams' detail.
 */
function teamSection(ruleset: Ruleset, team: TeamRow, row: RankRow | undefined, cards: CardRow[], penalties: PenaltyRow[], feedback: FeedbackRow[]): HTMLElement {
  const mine = cards.filter((c) => c.teamId === team.id && c.status === 'submitted');
  const areas = ruleset.areas.filter((a) => a.kind === 'scorecard' && (mine.some((c) => c.areaId === a.id) || row?.areas[a.id] != null));
  const ownPenalties = penalties.filter((p) => p.teamId === team.id);
  return h('article', { class: 'card garage-scorecard stack' },
    h('h3', { class: 'results-team' }, `Team ${team.number} · ${team.name}`),
    row
      ? h('p', null, `Rank ${row.rank}${row.tied ? ' (tied)' : ''}. Total ${num(row.total)} judged points`
        + (row.penalties > 0 ? `, after ${num(row.penalties)} penalty points.` : '.'))
      : h('p', { class: 'muted' }, 'Your team is not in this ranking.'),
    row?h('div',{class:'garage-score-metrics'},h('div',null,h('span',null,'Overall rank'),h('strong',null,`#${row.rank}`)),h('div',null,h('span',null,'Total points'),h('strong',null,num(row.total)))):null,
    areas.length === 0 ? h('p', { class: 'muted' }, 'No scorecards have been submitted for your team yet.') : null,
    ...areas.map((a) => {
      const list = mine.filter((c) => c.areaId === a.id).sort((x, y) => byText(x.judgeId, y.judgeId));
      const score = row?.areas[a.id];
      return h('section', { class: 'stack' },
        h('h4', null, a.name),
        h('p', null, score === null || score === undefined ? 'Not judged yet.' : `Area score: ${num(score)} of ${a.max}`),score!=null?h('meter',{class:'garage-score-meter',min:0,max:a.max,value:Math.max(0,Math.min(a.max,score)),'aria-label':`${a.name}: ${num(score)} of ${a.max}`}):null,
        ...list.map((c, i) => h('div', { class: 'stack' },
          h('p', { class: 'small muted' }, `Judge ${i + 1}`),
          h('ul', { class: 'list' }, a.criteria.map((cr) => h('li', null,
            h('strong', null, `${cr.name}: ${c.scores[cr.id] === undefined ? '—' : num(c.scores[cr.id])} / ${cr.max}`),
            c.comments[cr.id] ? h('span', { class: 'small results-comment' }, c.comments[cr.id]) : null))),
          ...feedback.filter((f) => f.cardId === c.id).flatMap((f) => [
            ['Overall Comment', f.overall], ['Key Strengths', f.strengths], ['Areas for Improvement', f.improvements],
          ].filter(([, value]) => value.trim()).map(([label, value]) => h('p', { class: 'small results-comment' }, h('strong', null, `${label}: `), value))))));
    }),
    ownPenalties.length === 0 ? null : h('section', { class: 'stack' },
      h('h4', null, 'Penalties'),
      h('ul', { class: 'list' }, ownPenalties.map((p) => h('li', null, h('strong', null, `−${num(p.points)}`), h('span', { class: 'small results-comment' }, p.reason))))));
}

export async function resultsScreen(ctx: Ctx, eventId: string): Promise<HTMLElement> {
  const signedIn = (await ctx.api.getSession()) !== null;
  const [event, roles] = await Promise.all([ctx.api.getEvent(eventId), ctx.api.myRoles(eventId)]);
  if (!event) return notFound('These results have not been released, or the event was not found.', '#/', 'All events');
  const isStaff = roles.some((r) => r.role === 'organiser' || r.role === 'chair');
  const readStaff=isStaff||roles.some(r=>r.role==='spectator');
  const managed = teamIds(roles);
  // A student has no results page of their own until the results are out.
  if (memberOnly(roles) && !event.resultsReleased) return notFound('These results have not been released, or the event was not found.', routeHref({ name: 'event', eventId }), event.name);
  // Staff and read-only spectators; the Api decides again what each of them may read.
  const downloads = readStaff ? jsonDownloads(ctx, event) : null;
  const [delivery, latest] = await Promise.all([isStaff?resultDelivery(ctx,event):null, readStaff ? ctx.api.latestSnapshot(eventId) : ctx.api.publicStandings(eventId)]);
  const eventHref = signedIn ? routeHref({ name: 'event', eventId }) : '#/';

  // The Api already withholds unreleased snapshots from everyone but staff; checked again so a lax backend leaks nothing.
  const snapshot = latest && (readStaff || event.resultsReleased) ? latest : null;
  const releasedLive = event.resultsReleased && snapshot !== null;

  const manager=managerOnly(roles);
  const head = h('div', { class: 'stack' },
    h('a', { class: 'back', href: eventHref }, signedIn ? event.name : 'Sign in'),
    event.startsOn ? h('p', { class: 'eyebrow' }, h('time', { datetime: event.startsOn }, eventDates(event.startsOn, event.endsOn))) : null,
    manager?garageHeader('Your team / The finish line','Results',event.name):h('h1', null, `${event.name}: results`),
    readStaff && snapshot && !releasedLive ? h('p', { class: 'notice', role: 'status' }, 'Not released. Visible only to authorised staff and spectators.') : null);

  if (!event.resultsReleased && !readStaff) {
    return h('div', { class: manager?'garage garage-results stack stack--lg':'stack stack--lg' }, head,h('section',{class:manager?'garage-results-wait stack':'stack'},manager?h('span',{class:'garage-finish','aria-hidden':'true'},'FINISH LINE'):null,h('h2',null,'Results have not been released yet.'),h('p',{class:'muted'},'Your scores and judging feedback will appear here once the organisers release the results.'),manager?h('a',{class:'btn btn--primary',href:routeHref({name:'event',eventId})},'Back to your team garage'):null));
  }
  if (!snapshot) {
    return h('div', { class: 'stack stack--lg' }, head,
      h('p', { class: 'lead' }, event.resultsReleased
        ? 'The ranking has not been published yet. Check back soon.'
        : 'Results have not been released yet.'),downloads,delivery);
  }

  const rows = snapshot.rows;
  const anyTied = rows.some((r) => r.tied);

  const table = rows.length === 0 ? h('p', { class: 'muted' }, 'No teams are in this ranking.') : h('div', { class: 'table-wrap' },
    h('table', { class: 'table results-table' },
      h('caption', { class: 'small muted' }, 'Final standings, highest total first'),
      h('thead', null, h('tr', null, [
        h('th', { scope: 'col' }, 'Rank'), h('th', { scope: 'col' }, 'Team'),
        h('th', { scope: 'col', class: 'num pin-end' }, 'Total'),
      ])),
      h('tbody', null, rows.map((r) => h('tr', null,
        h('td', { class: 'rank', 'data-rank': String(r.rank) }, String(r.rank)),
        h('th', { scope: 'row', class: 'results-team' }, `Team ${r.number} · ${r.name}`,
          r.tied ? h('span', null, ' ', tag('Tied', 'risk')) : null),
        h('td', { class: 'num pin-end' }, num(r.total)))))));

  let mine: HTMLElement | null = null;
  if (managed.length > 0 && event.resultsReleased) {
    try {
      const [cards, penalties, teams, feedback, privateResults] = await Promise.all([ctx.api.listCards(eventId), ctx.api.listPenalties(eventId), ctx.api.listTeams(eventId), ctx.api.listFeedback(eventId), ctx.api.releasedResults(eventId)]);
      const own = teams.filter((t) => managed.includes(t.id)).sort((a, b) => a.number.localeCompare(b.number, 'en', { numeric: true }));
      mine = h('section', { class: 'section stack' },
        h('h2', null, own.length > 1 ? 'Your teams' : 'Your team'),
        ...own.map((t) => teamSection(event.ruleset, t, privateResults?.rows.find((r) => r.teamId === t.id), cards, penalties, feedback)));
    } catch (e) {
      if (e instanceof ApiError && e.code === 'unauthenticated') throw e;
      console.error(e);
      mine = h('section', { class: 'section stack' }, h('h2', null, 'Your team'),
        h('p', { class: 'alert', role: 'alert' }, errorText(e)),
        h('button', { class: 'btn', type: 'button', onclick: () => ctx.rerender() }, 'Try again'));
    }
  }

  return h('div', { class: manager?'garage garage-results stack stack--lg results':'stack stack--lg results' }, head,
    h('p', { class: 'notice' }, 'Final standings show total points only. Team managers can sign in to view their own teams’ detailed scores and feedback.'),
    anyTied ? h('p', { class: 'notice' }, 'Tied teams share a rank: they have equal total points and an equal tie-break score.') : null,
    h('p', { class: 'muted small' }, `Snapshot taken ${when(snapshot.createdAt)}.`),
    table, mine, downloads, delivery);
}
