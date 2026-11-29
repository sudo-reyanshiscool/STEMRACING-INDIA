import { TRACK_PATH } from './mask';

/**
 * Flat flag colours for the stream band, in stream order (A, B, C…). They are chosen to be told apart across a room.
 * The stream's name is always written on the band as well, so nobody has to rely on colour alone.
 */
const PALETTE: ReadonlyArray<{ fill: string; ink: string }> = [
  { fill: '#2F6FDE', ink: '#FFFFFF' },   // blue
  { fill: '#F2C230', ink: '#0B0B0D' },   // yellow
  { fill: '#D8432F', ink: '#FFFFFF' },   // red
  { fill: '#2E9E5B', ink: '#FFFFFF' },   // green
  { fill: '#F2F2F4', ink: '#0B0B0D' },   // white
  { fill: '#F08A24', ink: '#0B0B0D' },   // orange
  { fill: '#1FA6A0', ink: '#0B0B0D' },   // teal
  { fill: '#8A8D96', ink: '#0B0B0D' },   // grey
];
const UNKNOWN = { fill: '#4A4C55', ink: '#FFFFFF' };

export function streamColour(index: number | null | undefined): { fill: string; ink: string } {
  if (index === null || index === undefined || !Number.isInteger(index) || index < 0) return UNKNOWN;
  return PALETTE[index % PALETTE.length];
}

/**
 * The sync pulse: the STEM Racing track shape, six ways round, in six colours. Which pair shows is decided by the
 * event's key and the clock.
 */
export const PULSE_COLOURS: readonly string[] = ['#FFFFFF', '#F2C230', '#4C8DF0', '#E5533D', '#3DBE7B', '#F08A24'];
export const PULSE_COLOUR_NAMES: readonly string[] = ['white', 'yellow', 'blue', 'red', 'green', 'orange'];
export const PULSE_GLYPH_NAMES: readonly string[] = ['SR upright', 'SR upside down', 'SR turned left', 'SR turned right', 'SR leaning left', 'SR tipped over'];
/**
 * The brand pack's five "STEM Racing Shapes" are the one outline turned: upright, upside down, a quarter turn each way
 * and an eighth turn to the left. The sixth here is that last one upside down. Each entry is the turn in degrees, then
 * how far the turned shape's middle lands from the outline's own middle (in the outline's units), so it can be centred.
 */
const TURNS: ReadonlyArray<readonly [number, number, number]> = [[0, 0, 0], [180, 0, 0], [-90, 0, 0], [90, 0, 0], [-45, 66.82, -61.92], [135, -66.82, 61.92]];
/** The outline is 801.43 by 878.01. At this scale its widest turn is 30.1 across, inside the mark's 32 by 32 box. */
const TRACK_MID = [400.715, 439.005] as const, FIT = 0.031;
const GLYPHS: readonly string[] = TURNS.map(([turn, dx, dy]) =>
  `<path transform="translate(${(16 - dx * FIT).toFixed(2)} ${(16 - dy * FIT).toFixed(2)}) rotate(${turn}) scale(${FIT}) translate(${-TRACK_MID[0]} ${-TRACK_MID[1]})" d="${TRACK_PATH}"/>`);

/** The pulse mark as an inline SVG. The shape is the fixed brand outline, never anything a person typed. */
export function pulseMark(glyph: number, colour: number): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 32 32');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `Sync pulse: ${PULSE_COLOUR_NAMES[colour % 6]} ${PULSE_GLYPH_NAMES[glyph % 6]}`);
  svg.style.color = PULSE_COLOURS[colour % 6];
  svg.innerHTML = GLYPHS[glyph % 6];
  return svg;
}
