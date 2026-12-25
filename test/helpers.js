import { makeLayer } from '../src/core/model.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { registry } from '../src/kernel/index.js';
import { runStepsOnFont } from '../src/core/compose.js';

/** A circle-like closed contour with four smooth nodes (ids n2, n5, n8, n11; handles in between). */
export function ovalLayer() {
  return makeLayer('o', 'm1', 600, [{ closed: true, points: [
    [300, 0, 'smooth'], [400, 0, 'o'], [500, 100, 'o'], [500, 250, 'smooth'], [500, 400, 'o'], [400, 500, 'o'], [300, 500, 'smooth'],
    [200, 500, 'o'], [100, 400, 'o'], [100, 250, 'smooth'], [100, 100, 'o'], [200, 0, 'o'],
  ] }]);
}

/** A square, counterclockwise: n2 (0,0), n3 (100,0), n4 (100,100), n5 (0,100). */
export function squareLayer() {
  return makeLayer('sq', 'm1', 200, [{ closed: true, points: [[0, 0], [100, 0], [100, 100], [0, 100]] }]);
}

export const pt = (layer, id) => layer.paths.flatMap((p) => p.points).find((p) => p.id === id);
export const near = (a, b, eps = 0.01) => Math.abs(a - b) <= eps;

const rectSpec = (x, y, w, h) => ({ closed: true, points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] });
const reversedSpec = (spec) => ({ closed: true, points: [spec.points[0], ...spec.points.slice(1).reverse()] });
/** A shoulder drawn as its own stroke that overlaps the stem, counterclockwise. */
const shoulderSpec = (stem, x0 = 60) => reversedSpec({ closed: true, points: [
  [x0 + stem * 0.3, 380], [x0 + stem * 0.6, 470, 'o'], [x0 + 140, 510, 'o'], [x0 + 230, 510, 'smooth'], [x0 + 340, 510, 'o'], [x0 + 380, 450, 'o'], [x0 + 380, 360],
  [x0 + 380, 0], [x0 + 380 - stem, 0], [x0 + 380 - stem, 360], [x0 + 380 - stem, 430, 'o'], [x0 + 300, 510 - stem, 'o'], [x0 + 230, 510 - stem, 'smooth'], [x0 + 160, 510 - stem, 'o'], [x0 + stem * 0.9, 470 - stem, 'o'], [x0 + stem * 0.5, 330],
] });

/**
 * A two-master font drawn in overlapping strokes: 'h' is a stem plus a shoulder
 * that overlaps it, so its crotch only exists on the ink outline (junction nx4x7).
 */
export function overlapFont() {
  const metrics = { ascender: 750, capHeight: 700, xHeight: 500, baseline: 0, descender: -250 };
  const masters = [{ id: 'm-light', name: 'Light', location: { wght: 300 }, metrics }, { id: 'm-bold', name: 'Bold', location: { wght: 700 }, metrics }];
  const h = { name: 'h', unicodes: [0x68], category: 'Letter', case: 'lower', layers: {
    'm-light': makeLayer('h', 'm-light', 520, [rectSpec(60, 0, 40, 720), shoulderSpec(40)]),
    'm-bold': makeLayer('h', 'm-bold', 560, [rectSpec(60, 0, 110, 720), shoulderSpec(110)]),
  } };
  return { familyName: 'Stemma Overlap', unitsPerEm: 1000, masters, glyphs: { h }, rev: 0 };
}

/**
 * A font's glyphs as JSON without their stable ids. Each session gives its glyphs
 * fresh random ids (src/core/ids.js), so two sessions that replay the same steps
 * agree on everything but the ids; compare outlines with this.
 */
export const glyphsJSON = (font) => JSON.stringify(font.glyphs, (k, v) => (k === 'id' && typeof v === 'string' && /^[0-9A-Z]{26}$/.test(v) ? undefined : v));

/**
 * A T drawn as two overlapping rectangles (stem, then bar) in Light and Bold. Its two
 * inside corners exist only on the ink outline: junctions nx2x8 (left) and nx4x8 (right).
 */
export function teeFont() {
  const metrics = { ascender: 750, capHeight: 700, xHeight: 500, baseline: 0, descender: -250 };
  const masters = [{ id: 'm-light', name: 'Light', location: { wght: 300 }, metrics }, { id: 'm-bold', name: 'Bold', location: { wght: 700 }, metrics }];
  const T = { name: 'T', unicodes: [0x54], category: 'Letter', case: 'upper', layers: {
    'm-light': makeLayer('T', 'm-light', 520, [rectSpec(230, 0, 60, 700), rectSpec(20, 640, 480, 60)]),
    'm-bold': makeLayer('T', 'm-bold', 560, [rectSpec(210, 0, 140, 700), rectSpec(20, 590, 520, 110)]),
  } };
  return { familyName: 'Stemma Tee', unitsPerEm: 1000, masters, glyphs: { T }, rev: 0 };
}

/**
 * F and L drawn as single outlines (counterclockwise, bottom-left corner n2 at 60,0) in Light
 * and Bold, and two corner profiles: _corner.round, a rounded corner as one open path from
 * (0, 40) to (40, 0) with the corner at the origin, and _corner.copy, an independent copy
 * drawn the other way round.
 */
export function profileFont() {
  const metrics = { ascender: 750, capHeight: 700, xHeight: 500, baseline: 0, descender: -250 };
  const masters = [{ id: 'm-light', name: 'Light', location: { wght: 300 }, metrics }, { id: 'm-bold', name: 'Bold', location: { wght: 700 }, metrics }];
  const L = (st) => ({ closed: true, points: [[60, 0], [460, 0], [460, st], [60 + st, st], [60 + st, 700], [60, 700]] });
  const F = (st) => ({ closed: true, points: [[60, 0], [60 + st, 0], [60 + st, 300], [360, 300], [360, 300 + st], [60 + st, 300 + st], [60 + st, 700 - st], [420, 700 - st], [420, 700], [60, 700]] });
  const round = { closed: false, points: [[0, 40], [0, 18, 'o'], [18, 0, 'o'], [40, 0]] };
  const copy = { closed: false, points: [[40, 0], [18, 0, 'o'], [0, 18, 'o'], [0, 40]] };
  const glyph = (name, width, specs, extra = {}) => ({ name, ...extra, layers: Object.fromEntries(masters.map((m, i) => [m.id, makeLayer(name, m.id, width, specs[i])])) });
  return { familyName: 'Stemma Profiles', unitsPerEm: 1000, masters, rev: 0, glyphs: {
    F: glyph('F', 480, [[F(120)], [F(160)]], { unicodes: [0x46] }),
    L: glyph('L', 500, [[L(120)], [L(160)]], { unicodes: [0x4c] }),
    '_corner.round': glyph('_corner.round', 0, [[round], [round]]),
    '_corner.copy': glyph('_corner.copy', 0, [[copy], [copy]]),
  } };
}

/**
 * Masters beyond two: the sample font with a third master, Regular (id m-regular) at wght 400, drawn as
 * Light and Bold blend there, and made the default. Its masters are Light, Bold, Regular in that order,
 * so the default is neither the first master nor an end of the axis.
 */
export function threeMasterFont() {
  const r = runStepsOnFont(registry, createSampleFont(), 'm-light', [
    { op: 'addMaster', args: { name: 'Regular', id: 'm-regular', location: { wght: 400 }, copy: 'interpolate' } },
    { op: 'setDefaultMaster', args: { master: 'm-regular' } },
  ]);
  return r.font;
}

/** The winding number of a closed outline's contours, flattened, at (x, y): points as [x, y], or [x, y, 'o'] for a handle. */
export function windingAt(paths, x, y) {
  const bez = (c, t) => { const u = 1 - t; return [0, 1].map((k) => u * u * u * c[0][k] + 3 * u * u * t * c[1][k] + 3 * u * t * t * c[2][k] + t * t * t * c[3][k]); };
  let w = 0;
  for (const { points: P } of paths) {
    const poly = [], n = P.length;
    let j = P.findIndex((q) => q[2] !== 'o');
    for (let c = 0; c < n;) {
      if (P[(j + 1) % n][2] === 'o') { const cb = [0, 1, 2, 3].map((k) => P[(j + k) % n]); for (let s = 0; s < 24; s++) poly.push(bez(cb, s / 24)); j += 3; c += 3; } else { poly.push(P[j % n]); j++; c++; }
    }
    poly.forEach((a, i) => { const b = poly[(i + 1) % poly.length]; if ((a[1] <= y) !== (b[1] <= y) && a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) > x) w += b[1] > a[1] ? 1 : -1; });
  }
  return w;
}
