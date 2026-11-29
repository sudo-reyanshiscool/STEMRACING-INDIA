import { ApiError, passLinkUrl, type MyPass, type MyPassCard } from '../api';
import { createPassCard, type PassCard } from '../pass/card/card';
import { errorText, notFound } from './common';
import type { Ctx } from './ctx';
import { h } from './dom';
import { routeHref } from './router';
import { teamIds } from './staff';

export interface MyPassDeps {
  /** Where the link points. The site's own address unless a test says otherwise. */
  origin?: string;
  /** Opens the link on this phone. */
  go?: (url: string) => void;
  /** Asked before a card is taken off the phone that holds it. The browser's own question unless a test says otherwise. */
  confirm?: (question: string) => boolean;
  shader?: boolean;
}

/**
 * My ID card: the signed-in person's own Paddock Pass, for anyone on a team. The card is drawn by the same module the
 * manager's page and the phone page use. Adding it to this phone makes a single-use link and opens it here.
 */
export async function myPassScreen(ctx: Ctx, eventId: string, deps: MyPassDeps = {}): Promise<HTMLElement> {
  const [event, roles] = await Promise.all([ctx.api.getEvent(eventId), ctx.api.myRoles(eventId)]);
  if (!event || !teamIds(roles).length) return notFound('My ID card is for people on a team.', routeHref({ name: 'event', eventId }), 'Back to event');

  const origin = deps.origin ?? location.origin;
  const go = deps.go ?? ((url: string) => { location.href = url; });
  const ask = deps.confirm ?? ((q: string) => window.confirm(q));
  let alive = true, busy = false;
  const cards: PassCard[] = [];
  const dropCards = () => { cards.forEach((c) => c.destroy()); cards.length = 0; };
  ctx.onLeave(() => { alive = false; dropCards(); });

  const status = h('p', { class: 'passes-status', role: 'status', 'aria-live': 'polite' });
  const body = h('div', { class: 'stack stack--lg' });
  const root = h('div', { class: 'stack stack--lg my-pass-page' },
    h('header', { class: 'stack' }, h('p', { class: 'eyebrow' }, 'RACE DAY / MY ID CARD'), h('h1', null, 'My ID card')), status, body);

  const act = async (label: string, work: () => Promise<void>) => {
    if (busy) return;
    busy = true; status.textContent = label;
    try { await work(); if (alive && status.textContent === label) status.textContent = ''; }
    catch (e) { if (alive) status.textContent = e instanceof ApiError && e.code === 'invalid' && e.message ? e.message : errorText(e); }
    finally { busy = false; }
  };
  const since = (card: MyPassCard) => {
    if (!card.claimedAt) return '';
    try { return new Intl.DateTimeFormat('en-GB', { timeZone: card.timezone, hour: '2-digit', minute: '2-digit', hour12: false, day: 'numeric', month: 'short' }).format(new Date(card.claimedAt)); }
    catch { return ''; }
  };

  function paintOne(card: MyPassCard): HTMLElement {
    const offset = Math.round(Number(card.now) - Date.now());
    const sections: Array<Node | null> = [];
    // A manager's or coordinator's pass with no name on it would read as genuine at the door and belong to nobody in particular.
    if ((card.kind === 'manager' || card.kind === 'coordinator') && card.name === '') {
      const name = h('input', { type: 'text', maxlength: '100', autocomplete: 'name' });
      sections.push(h('form', { class: 'passes-name', onsubmit: (e: Event) => { e.preventDefault(); void act('Saving the name…', async () => { await ctx.api.setManagerPassName(card.passId, name.value); await load(); }); } },
        h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Your name, as it should appear on the pass'), name),
        h('p', { class: 'passes-hint' }, 'Add your name first. Your ID card appears once it has your name on it.'),
        h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, 'Save name'))));
      return h('section', { class: 'card stack my-pass', 'data-pass': card.passId }, ...sections);
    }
    const made = createPassCard(card, { tapToFlip: false, shader: deps.shader, now: () => Date.now() + offset });
    cards.push(made);
    // A link already out, or a card already on a phone: a new link takes the card off it.
    const onPhone = card.status !== 'new';
    const add = h('button', { type: 'button', class: 'btn btn--primary', onclick: () => void act('Making a link…', async () => {
      if (onPhone && !ask('This card is already on a phone. Adding it here takes it off that phone. Add it to this phone?')) return;
      const token = await ctx.api.myPassLink(card.passId);
      go(passLinkUrl(origin, card.passId, token));
    }) }, 'Add to this phone');
    return h('section', { class: 'card stack my-pass', 'data-pass': card.passId },
      h('div', { class: 'my-pass__card' }, made.el),
      card.status === 'claimed' ? h('p', { class: 'passes-hint' }, `On a phone since ${since(card)}. Adding it here takes it off that phone.`)
        : card.status === 'sent' ? h('p', { class: 'passes-hint' }, 'This card has been sent to a phone. Adding it here takes it off that phone.') : null,
      h('div', { class: 'actions' }, add));
  }

  function paint(got: MyPass): void {
    dropCards();
    if (got.state === 'unmatched') body.replaceChildren(h('p', { class: 'card' }, 'Your ID card is not ready. Ask your team manager to match your account to your name on the team list.'));
    else if (got.state === 'no-list') body.replaceChildren(h('p', { class: 'card' }, 'Your team has not submitted its member list yet.'));
    else if (got.state === 'ready' && got.passes.length) body.replaceChildren(...got.passes.map(paintOne));
    else body.replaceChildren(h('p', { class: 'card' }, 'You have no ID card at this event.'));
  }

  async function load(): Promise<void> {
    try {
      const got = await ctx.api.myPass(eventId);
      if (alive) paint(got);
    } catch (e) { if (alive) status.textContent = errorText(e); }
  }
  await load();
  return root;
}
