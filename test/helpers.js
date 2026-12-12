import { makeLayer } from '../src/core/model.js';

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
