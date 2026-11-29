// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PULSE_COLOUR_NAMES, PULSE_GLYPH_NAMES, pulseMark } from '../../src/pass/card/streams';

/** The official outline, as the brand pack ships it. */
const BRAND = readFileSync('public/brand/track-shape-pink.svg', 'utf8').match(/<path[^>]* d="([^"]+)"/)![1];

/** Every point an SVG path is drawn through or pulled towards. Curves stay inside the hull of these, so if they fit, the shape fits. */
function pointsOf(d: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let x = 0, y = 0, sx = 0, sy = 0;
  for (const [, cmd, rest] of d.matchAll(/([a-zA-Z])([^a-zA-Z]*)/g)) {
    const n = (rest.match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []).map(Number), rel = cmd === cmd.toLowerCase(), c = cmd.toLowerCase();
    const size = ({ m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, z: 0 } as Record<string, number>)[c];
    if (size === undefined) throw new Error(`path command ${cmd} is not handled`);
    if (c === 'z') { x = sx; y = sy; continue; }
    for (let i = 0; i + size <= n.length; i += size) {
      const p = n.slice(i, i + size);
      if (c === 'h') { x = rel ? x + p[0] : p[0]; out.push([x, y]); continue; }
      if (c === 'v') { y = rel ? y + p[0] : p[0]; out.push([x, y]); continue; }
      for (let j = 0; j < size; j += 2) out.push([rel ? x + p[j] : p[j], rel ? y + p[j + 1] : p[j + 1]]);
      [x, y] = out[out.length - 1];
      if (c === 'm' && i === 0) { sx = x; sy = y; }
    }
  }
  return out;
}

/** Applies an SVG transform list (translate, rotate about the origin, scale) to a point, rightmost first as SVG does. */
function place(transform: string, [x, y]: [number, number]): [number, number] {
  for (const [, name, args] of Array.from(transform.matchAll(/(\w+)\(([^)]*)\)/g)).reverse()) {
    const a = args.split(/[\s,]+/).map(Number);
    if (name === 'translate') { x += a[0]; y += a[1] ?? 0; }
    else if (name === 'scale') { x *= a[0]; y *= a[1] ?? a[0]; }
    else if (name === 'rotate' && a.length === 1) { const r = (a[0] * Math.PI) / 180; [x, y] = [x * Math.cos(r) - y * Math.sin(r), x * Math.sin(r) + y * Math.cos(r)]; }
    else throw new Error(`transform ${name}(${args}) is not handled`);
  }
  return [x, y];
}

describe('the sync pulse mark', () => {
  const marks = [0, 1, 2, 3, 4, 5].map((g) => pulseMark(g, 2));
  const pathOf = (svg: SVGSVGElement) => svg.querySelector('path')!;

  it('is the STEM Racing track shape, drawn from the official outline, every time', () => {
    for (const svg of marks) {
      expect(svg.children).toHaveLength(1);
      expect(pathOf(svg).getAttribute('d')).toBe(BRAND);
    }
  });

  it('shows the shape six different ways round', () => {
    expect(new Set(marks.map((svg) => pathOf(svg).getAttribute('transform'))).size).toBe(6);
    expect(new Set(PULSE_GLYPH_NAMES).size).toBe(6);
    expect(PULSE_GLYPH_NAMES).toHaveLength(6);
  });

  // The brand pack's own five: upright, upside down, a quarter turn each way and an eighth turn to the left. The sixth is that last one upside down.
  it('turns it the ways the brand pack does', () => {
    const turns = marks.map((svg) => Number(pathOf(svg).getAttribute('transform')!.match(/rotate\((-?\d+)\)/)![1]));
    expect(turns).toEqual([0, 180, -90, 90, -45, 135]);
  });

  it('keeps the whole shape inside its box, centred, whichever way it is turned', () => {
    const outline = pointsOf(BRAND);
    for (const svg of marks) {
      expect(svg.getAttribute('viewBox')).toBe('0 0 32 32');
      const placed = outline.map((p) => place(pathOf(svg).getAttribute('transform')!, p));
      const xs = placed.map((p) => p[0]), ys = placed.map((p) => p[1]);
      expect(Math.min(...xs)).toBeGreaterThanOrEqual(0.4);
      expect(Math.min(...ys)).toBeGreaterThanOrEqual(0.4);
      expect(Math.max(...xs)).toBeLessThanOrEqual(31.6);
      expect(Math.max(...ys)).toBeLessThanOrEqual(31.6);
      expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(16, 0);
      expect((Math.min(...ys) + Math.max(...ys)) / 2).toBeCloseTo(16, 0);
      expect(Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))).toBeGreaterThan(24);   // not shrunk to a dot
    }
  });

  it('says the colour and which way round it is, for people who cannot see it', () => {
    PULSE_GLYPH_NAMES.forEach((name, g) => {
      expect(name).toMatch(/^SR /);
      expect(pulseMark(g, 4).getAttribute('aria-label')).toBe(`Sync pulse: ${PULSE_COLOUR_NAMES[4]} ${name}`);
    });
    expect(pulseMark(1, 3).style.color).toBeTruthy();
    expect(pathOf(pulseMark(1, 3)).getAttribute('fill')).toBeNull();   // takes the pulse colour from the mark itself
  });
});
