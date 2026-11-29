import type { TeamRow } from '../api';
import { h } from './dom';

const keyOf = (eventId: string) => `stem-racing-india-team:${eventId}`;
const remembered = (eventId: string): string | null => { try { return localStorage.getItem(keyOf(eventId)); } catch { return null; } };
const remember = (eventId: string, teamId: string): void => { try { localStorage.setItem(keyOf(eventId), teamId); } catch { /* storage is off: the choice lasts for this page only */ } };

/**
 * The one "which team" control for every team page, for someone with more than one team (a coordinator, or staff).
 * With one team there is nothing to choose, so `element` is null and `current` is that team. The choice carries from
 * page to page within an event; a remembered team the person no longer has is ignored.
 */
export function teamPicker(eventId: string, teams: TeamRow[], onChange: (teamId: string) => void): { element: HTMLElement | null; current: string } {
  const stored = remembered(eventId);
  const current = teams.find((t) => t.id === stored)?.id ?? teams[0]?.id ?? '';
  if (teams.length < 2) return { element: null, current };
  const select = h('select', { 'aria-label': 'Team', 'data-team-picker': eventId }, teams.map((t) => h('option', { value: t.id }, `${t.number} · ${t.name}`)));
  select.value = current;
  select.addEventListener('change', () => {
    remember(eventId, select.value);
    // A page may have several pickers (each section of Submissions has one); they follow each other.
    for (const other of document.querySelectorAll<HTMLSelectElement>('select[data-team-picker]'))
      if (other !== select && other.getAttribute('data-team-picker') === eventId && other.value !== select.value && [...other.options].some((o) => o.value === select.value)) {
        other.value = select.value; other.dispatchEvent(new Event('change'));
      }
    onChange(select.value);
  });
  return { element: h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Team'), select), current };
}
