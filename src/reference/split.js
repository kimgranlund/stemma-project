// Letter splitting (docs/design/specimen-ingestion.md, "Splitting a shape into letters"): a fused
// shape that holds a word is cut into its letters where its ink is thin. Code measures the places
// it could be cut (necks) when the page is read; the model's label says how many letters there
// are, and only then are cuts chosen. Nothing here names a character. Pixels throughout, in the
// glyph's own crop.

import { quantile } from './brief.js';
/** @import { Crop } from './traits.js' */

/**
 * Where a shape could be cut: its writing direction, the slant its cuts follow, and its necks.
 * `at` runs along the writing direction from the shape's start; `width` is the ink a cut there
 * crosses; `spans` holds the box of the ink between each pair of neighbouring necks (one more
 * than the necks), in the crop's pixels, so a letter's box needs no image.
 * @typedef {{ axis: number[], centre: number[], slant: number, origin: number, length: number, cross: number,
 *   necks: { at: number, width: number }[], spans: number[][] }} Necks
 */

/** A neck crosses at most this share of the shape's median cut. */
const NECK = 0.4;

/**
 * The necks of a shape, or null when it has too little ink to read. Whether it holds several
 * letters is the label's to say.
 * @param {Crop} crop the shape's own ink
 * @returns {Necks | null}
 */
export function necksOf({ mask, width, height }) {
  /** @type {number[]} */
  const xs = [], ys = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (mask[y * width + x]) { xs.push(x + 0.5); ys.push(y + 0.5); }
  const n = xs.length;
  if (n < 50) return null;
  // The writing direction: the principal axis of the ink, pointing right.
  let mx = 0, my = 0;
  for (let i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; }
  mx /= n; my /= n;
  let sxx = 0, syy = 0, sxy = 0;
  for (let i = 0; i < n; i++) { const dx = xs[i] - mx, dy = ys[i] - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
  // A short word's principal axis wanders with its ascenders and swashes, so the axis is the
  // page's horizontal unless the ink is clearly a long line (three times as long as it is wide).
  const tr = sxx + syy, det = Math.sqrt(((sxx - syy) / 2) ** 2 + sxy * sxy);
  const long = Math.sqrt((tr / 2 + det) / Math.max(1e-9, tr / 2 - det)) >= 3;
  let a = long ? 0.5 * Math.atan2(2 * sxy, sxx - syy) : 0;
  if (Math.cos(a) < 0) a += Math.PI;
  const ux = Math.cos(a), uy = Math.sin(a);
  // Down the page, across the writing direction.
  const vx = -uy, vy = ux;
  const t = new Float64Array(n), v = new Float64Array(n);
  for (let i = 0; i < n; i++) { t[i] = (xs[i] - mx) * ux + (ys[i] - my) * uy; v[i] = (xs[i] - mx) * vx + (ys[i] - my) * vy; }
  const [v0, v1] = extent(v);
  const cross = v1 - v0;
  // The slant cuts follow: the shear that makes the profile sharpest, as upright stems give it.
  let best = { slant: 0, score: -1, h: /** @type {Float64Array} */ (new Float64Array(0)), p0: 0 };
  for (let k = -10; k <= 10; k++) {
    const slant = k * 0.05;
    const { h, p0 } = profile(t, v, slant);
    let score = 0;
    for (const c of h) score += c * c;
    if (score > best.score) best = { slant, score, h, p0 };
  }
  const { h, p0, slant } = best;
  const filled = [...h].filter((c) => c > 0);
  const median = quantile(filled, 0.5);
  const limit = NECK * median;
  // A neck is the lowest point of a run of thin cuts that has thick ink on both sides.
  /** @type {{ at: number, width: number }[]} */
  const necks = [];
  let i = 0;
  while (i < h.length) {
    if (h[i] > limit) { i++; continue; }
    let j = i, low = i;
    while (j < h.length && h[j] <= limit) { if (h[j] < h[low]) low = j; j++; }
    if (i > 0 && j < h.length) necks.push({ at: low + 0.5, width: Math.round(h[low] * 10) / 10 });
    i = j;
  }
  // The box of the ink between neighbouring necks.
  const bounds = [-Infinity, ...necks.map((q) => q.at), Infinity];
  const spans = bounds.slice(1).map(() => [Infinity, Infinity, -Infinity, -Infinity]);
  for (let q = 0; q < n; q++) {
    const p = t[q] + slant * v[q] - p0;
    let s = 0;
    while (p >= bounds[s + 1]) s++;
    const b = spans[s], x = xs[q] - 0.5, y = ys[q] - 0.5;
    b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x + 1); b[3] = Math.max(b[3], y + 1);
  }
  return { axis: [ux, uy], centre: [mx, my], slant, origin: p0, length: h.length, cross: Math.round(cross), necks, spans: spans.map((b) => (b[0] === Infinity ? [0, 0, 0, 0] : b)) };
}

/**
 * Choose n − 1 of a shape's necks to cut it into n letters: thin cuts, and letters near the
 * shape's length over n (weakly, since an i or an l is narrow). Null with a reason when there
 * are too few necks or no choice is good enough, so the shape stays whole.
 * @param {Necks} k @param {number} n the letters the model's label gives
 * @returns {{ cuts: number[] } | { reason: string }}
 */
export function chooseCuts(k, n) {
  if (n < 2) return { reason: 'one letter' };
  const m = k.necks.length;
  if (m < n - 1) return { reason: `${m} thin place${m === 1 ? '' : 's'} to cut at, for ${n} letters` };
  const thick = quantile(k.necks.map((q) => q.width), 0.5) || 1;
  const pitch = k.length / n;
  const fit = (/** @type {number} */ len) => Math.min(((len - pitch) / pitch) ** 2, 1);
  // cost[j][c]: the best cost with c cuts, the last at neck j; letters before it are fitted.
  const at = k.necks.map((q) => q.at), w = k.necks.map((q) => q.width / thick);
  /** @type {number[][]} */
  const cost = at.map(() => Array(n).fill(Infinity));
  /** @type {number[][]} */
  const from = at.map(() => Array(n).fill(-1));
  for (let j = 0; j < m; j++) cost[j][1] = 0.2 * w[j] + fit(at[j]);
  for (let c = 2; c < n; c++) for (let j = 0; j < m; j++) for (let i = 0; i < j; i++) {
    const x = cost[i][c - 1] + 0.2 * w[j] + fit(at[j] - at[i]);
    if (x < cost[j][c]) { cost[j][c] = x; from[j][c] = i; }
  }
  let last = -1, total = Infinity;
  for (let j = 0; j < m; j++) { const x = cost[j][n - 1] + fit(k.length - at[j]); if (x < total) { total = x; last = j; } }
  if (last < 0) return { reason: 'no way to cut it' };
  /** @type {number[]} */
  const cuts = [];
  for (let j = last, c = n - 1; j >= 0 && c >= 1; j = from[j][c], c--) cuts.unshift(at[j]);
  // Each letter at least a fifth of the pitch, and the fit on average no worse than a letter
  // half again as wide or narrow as the pitch.
  const edges = [0, ...cuts, k.length];
  const lens = edges.slice(1).map((e, i) => e - edges[i]);
  if (lens.some((l) => l < 0.2 * pitch)) return { reason: 'a cut would leave a sliver' };
  if (total / n > 0.35) return { reason: 'no cut fits letters of these widths' };
  return { cuts };
}

/**
 * The letter a pixel of the crop goes to, by where it falls along the writing direction.
 * @param {Necks} k @param {number[]} cuts @param {number} x @param {number} y pixel centre, crop pixels
 */
export function letterAt(k, cuts, x, y) {
  const [ux, uy] = k.axis, [mx, my] = k.centre;
  const t = (x - mx) * ux + (y - my) * uy, v = (x - mx) * -uy + (y - my) * ux;
  const p = t + k.slant * v - k.origin;
  let s = 0;
  while (s < cuts.length && p >= cuts[s]) s++;
  return s;
}

/** The smallest and largest value. */
function extent(/** @type {Float64Array} */ a) {
  let lo = Infinity, hi = -Infinity;
  for (const x of a) { if (x < lo) lo = x; if (x > hi) hi = x; }
  return [lo, hi];
}

/** The ink a slanted cut crosses at each pixel step along the writing direction. */
function profile(/** @type {Float64Array} */ t, /** @type {Float64Array} */ v, /** @type {number} */ slant) {
  let p0 = Infinity, p1 = -Infinity;
  for (let i = 0; i < t.length; i++) { const p = t[i] + slant * v[i]; if (p < p0) p0 = p; if (p > p1) p1 = p; }
  const h = new Float64Array(Math.floor(p1 - p0) + 1);
  for (let i = 0; i < t.length; i++) h[Math.floor(t[i] + slant * v[i] - p0)]++;
  // A slanted cut meets the pixel grid unevenly, which leaves every few steps a step with too
  // few pixels: a mean over three steps evens it out.
  const out = h.map((_, i) => (h[Math.max(0, i - 1)] + h[i] + h[Math.min(h.length - 1, i + 1)]) / 3);
  return { h: out, p0 };
}
