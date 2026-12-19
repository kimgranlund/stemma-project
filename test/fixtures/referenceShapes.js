// Shapes for the reference-image tests and evals, in font units (cap height 700), and a
// renderer that draws them into a PNG the way a scan or a logo export looks: anti-aliased by
// 4 × 4 supersampling, dark on light or reversed.
import { pointInPolygon } from '../../src/core/geometry.js';
import { encodePalettePNG } from '../../src/reference/png.js';

/** The lightning-bolt M of issue #270: two stems and a zigzag bolt between them, one contour. */
export const BOLT_M = [[0, 0], [100, 0], [100, 440], [210, 200], [250, 330], [330, 90], [400, 440], [400, 0], [500, 0], [500, 700],
  [400, 700], [320, 380], [270, 520], [220, 380], [100, 700], [0, 700]];

/** A ring: an O of two circles, centre (250, 350), radii 330 and 230 (overshoot not modelled). */
export function ring(cx = 250, cy = 350, outer = 330, inner = 230, n = 180) {
  const circle = (/** @type {number} */ r, /** @type {number} */ dir) => Array.from({ length: n }, (_, i) => [cx + r * Math.cos((dir * 2 * Math.PI * i) / n), cy + r * Math.sin((dir * 2 * Math.PI * i) / n)]);
  return [circle(outer, 1), circle(inner, -1)];
}

/** A rectangle as a contour. */
export const rect = (/** @type {number} */ x0, /** @type {number} */ y0, /** @type {number} */ x1, /** @type {number} */ y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

/** A monoline H: stems 80 wide at x 0 and 320, a bar between them; the ink spans 0–400 × 0–700. */
export const MONO_H = [rect(0, 0, 80, 700), rect(320, 0, 400, 700), rect(80, 310, 320, 390)];

/** Monoline lettering for the strokes eval (evals/images/monoline-ho.png): the H, then an O 80 wide centred at (850, 350). */
export const MONO_HO = [...MONO_H, ...ring(850, 350, 350, 270)];

/**
 * Render contours (font units) into a PNG of width × height pixels, units mapped by
 * px = x * k + ox, py = oy - y * k.
 * @param {number[][][]} contours @param {{ width: number, height: number, k: number, ox: number, oy: number, reversed?: boolean }} o
 */
export async function renderPNG(contours, { width, height, k, ox, oy, reversed = false }) {
  const polys = contours.map((c) => c.map(([x, y]) => ({ x: x * k + ox, y: oy - y * k })));
  const inside = (/** @type {{ x: number, y: number }} */ p) => {
    // Nonzero over every contour: sum the windings by testing each polygon's own orientation.
    let w = 0;
    for (const poly of polys) {
      if (!pointInPolygon(p, poly)) continue;
      let a = 0;
      for (let i = 0; i < poly.length; i++) { const q = poly[i], r = poly[(i + 1) % poly.length]; a += q.x * r.y - r.x * q.y; }
      w += a < 0 ? 1 : -1; // y down flips the sign: a contour counterclockwise in font units has negative area here
    }
    return w !== 0;
  };
  const idx = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let c = 0;
      for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) if (inside({ x: x + (sx + 0.5) / 4, y: y + (sy + 0.5) / 4 })) c++;
      const ink = Math.round((c * 255) / 16);
      idx[y * width + x] = reversed ? ink : 255 - ink;
    }
  }
  return encodePalettePNG(width, height, idx, Array.from({ length: 256 }, (_, i) => [i, i, i]));
}

/**
 * Fill contours (font units) into a 0/1 ink mask, as their union whatever their direction: a pixel
 * is ink when its centre lies inside any contour. Units map as in renderPNG.
 * @param {number[][][]} contours @param {{ width: number, height: number, k: number, ox: number, oy: number }} o
 */
export function inkMask(contours, { width, height, k, ox, oy }) {
  const polys = contours.map((c) => c.map(([x, y]) => ({ x: x * k + ox, y: oy - y * k })));
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (polys.some((poly) => pointInPolygon({ x: x + 0.5, y: y + 0.5 }, poly))) mask[y * width + x] = 1;
  }
  return mask;
}

/** A contour turned counterclockwise in font units, so overlapping contours add up under nonzero filling. */
export function counterclockwise(/** @type {number[][]} */ c) {
  let a = 0;
  for (let i = 0; i < c.length; i++) { const p = c[i], q = c[(i + 1) % c.length]; a += p[0] * q[1] - q[0] * p[1]; }
  return a < 0 ? [...c].reverse() : c;
}

/** A band of a circle between two radii, from angle a0 to a1 (radians), as one contour: the bowls of C, G and S. */
export function arcBand(/** @type {number} */ cx, /** @type {number} */ cy, /** @type {number} */ outer, /** @type {number} */ inner, /** @type {number} */ a0, /** @type {number} */ a1, n = 90) {
  const at = (/** @type {number} */ r, /** @type {number} */ i) => { const a = a0 + ((a1 - a0) * i) / n; return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; };
  return [...Array.from({ length: n + 1 }, (_, i) => at(outer, i)), ...Array.from({ length: n + 1 }, (_, i) => at(inner, n - i))];
}

/**
 * A straight stroke from (x0, y0) to (x1, y1), `width` wide measured square to it, with horizontal
 * ends: the diagonal of an N, V, W or Z as a skeleton with horizontal caps draws it.
 */
export function slab(/** @type {number} */ x0, /** @type {number} */ y0, /** @type {number} */ x1, /** @type {number} */ y1, /** @type {number} */ width) {
  const h = (width / 2) * Math.hypot(x1 - x0, y1 - y0) / Math.abs(y1 - y0);
  return counterclockwise([[x0 - h, y0], [x0 + h, y0], [x1 + h, y1], [x1 - h, y1]]);
}

/**
 * A C (or an O, with open 0) drawn as lines that follow its form (issue #549): `lines` even arcs,
 * `weight` thick, each in the middle of its share of the stroke from radius `inner` to `outer`, with
 * the ends cut along the radius `open` degrees either side of due right. solid is the letter they fill.
 * With contrast above 0 the counter is pushed right by that many pixels, so the stroke swells on the left.
 * @param {{ outer?: number, inner?: number, lines?: number, weight?: number, open?: number, contrast?: number }} [o] pixels and degrees
 */
export function linedC({ outer = 150, inner = 102, lines = 6, weight = 3.2, open = 40, contrast = 0 } = {}) {
  const size = Math.ceil(2 * outer) + 40, mask = new Uint8Array(size * size), solid = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = x + 0.5 - size / 2, dy = y + 0.5 - size / 2, r = Math.hypot(dx, dy);
    // The counter's edge along this radius: its own circle stands contrast to the right.
    const within = contrast * (dx / r) + Math.sqrt(inner * inner - (contrast * (dy / r)) ** 2), step = (outer - within) / lines;
    if (r < within || r > outer || Math.abs(Math.atan2(dy, dx)) < (open * Math.PI) / 180) continue;
    solid[y * size + x] = 1;
    if (Math.abs(((r - within) % step) - step / 2) <= weight / 2) mask[y * size + x] = 1;
  }
  return { width: size, height: size, mask, solid };
}

/**
 * A letter of straight strokes 48 px wide, each drawn as six even lines 3.2 px thick that stop short of
 * the joints (issue #549), with 20 px of paper round it; solid is the letter they fill.
 * @param {'T' | 'H' | 'L' | 'plus'} name
 */
export function linedLetter(name) {
  // [x, y, width, height, the gap left at the start and the end of the stroke]; a stroke through a joint is two.
  const [W, H, strokes, solids] = /** @type {Record<string, [number, number, number[][], number[][]]>} */ ({
    T: [240, 336, [[0, 0, 96, 48, 0, 6], [144, 0, 96, 48, 6, 0], [96, 48, 48, 288, 8, 0]], [[0, 0, 240, 48], [96, 0, 48, 336]]],
    H: [240, 336, [[0, 0, 48, 144, 0, 6], [0, 192, 48, 144, 6, 0], [192, 0, 48, 144, 0, 6], [192, 192, 48, 144, 6, 0], [48, 144, 144, 48, 8, 8]], [[0, 0, 48, 336], [192, 0, 48, 336], [0, 144, 240, 48]]],
    L: [200, 336, [[0, 0, 48, 282, 0, 0], [54, 288, 146, 48, 0, 0]], [[0, 0, 48, 336], [0, 288, 200, 48]]],
    plus: [288, 288, [[120, 0, 48, 120, 0, 6], [120, 168, 48, 120, 6, 0], [0, 120, 120, 48, 0, 6], [168, 120, 120, 48, 6, 0]], [[120, 0, 48, 288], [0, 120, 288, 48]]],
  })[name];
  const width = W + 40, height = H + 40, mask = new Uint8Array(width * height), solid = new Uint8Array(width * height);
  for (const [x, y, w, h] of solids) for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) solid[(j + 20) * width + i + 20] = 1;
  for (const [x, y, w, h, start, end] of strokes) for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) {
    const upright = h > w || (w === 48 && h >= 96);
    const across = upright ? i + 0.5 - x : j + 0.5 - y, along = upright ? j - y : i - x;
    if (along >= start && along < (upright ? h : w) - end && Math.abs((across % 8) - 4) <= 1.6) mask[(j + 20) * width + i + 20] = 1;
  }
  return { width, height, mask, solid };
}

/**
 * An A of three strokes 48 px wide, each drawn as six lines that stop short of the two joints (issue #549).
 * The ends round a joint touch at their corners. solid is the letter they fill.
 */
export function linedA() {
  const width = 280, height = 360, mask = new Uint8Array(width * height), solid = new Uint8Array(width * height);
  // Centre lines [x0, y0, x1, y1, the gap left at the start and at the end]: each leg in two, then the bar.
  const strokes = [-1, 1].flatMap((side) => [[140 + side * 24, 20, 140 + side * 81.5, 250, 0, 28], [140 + side * 81.5, 250, 140 + side * 104, 340, 28, 0]]);
  for (const [x0, y0, x1, y1, start, end] of [...strokes, [58.5, 250, 221.5, 250, 32, 32]]) {
    const length = Math.hypot(x1 - x0, y1 - y0), ux = (x1 - x0) / length, uy = (y1 - y0) / length;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const dx = x + 0.5 - x0, dy = y + 0.5 - y0, along = dx * ux + dy * uy, across = dy * ux - dx * uy;
      if (along < 0 || along > length || Math.abs(across) > 24) continue;
      solid[y * width + x] = 1;
      if (along >= start && along <= length - end && Math.abs(((across + 24) % 8) - 4) <= 1.6) mask[y * width + x] = 1;
    }
  }
  return { width, height, mask, solid };
}
