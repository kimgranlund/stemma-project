// The style brief: measurements of a reference's ink that describe its style rather than its
// exact shape, for "like this" requests. Every number is measured from pixels and given in font
// units or degrees; nothing is guessed from what the image looks like.

import { partsOf, distanceTo } from './bitmap.js';
import { cornersOf } from './contours.js';
import { dist } from '../core/geometry.js';
/** @import { PixelBox } from './bitmap.js' */
/** @import { Vec } from '../core/types.js' */

/** @param {number[]} v @param {number} q */
export function quantile(v, q) {
  if (!v.length) return 0;
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))];
}

const r1 = (/** @type {number} */ n) => Math.round(n * 10) / 10;

/**
 * Stroke widths: twice the distance from the ink's ridge (the pixels farther from paper than
 * every neighbour) to the paper, in font units.
 * @param {Uint8Array} mask @param {number} width @param {number} height @param {PixelBox} box @param {number} scale
 * @param {{ floor?: number }} [o] floor: the least ridge distance kept; 1.5 (the default) skips strokes a pixel wide,
 *   which in a traced reference are mostly staircase; 1 keeps them, for hairlines in a screenshot
 */
export function strokeWidths(mask, width, height, box, scale, { floor = 1.5 } = {}) {
  const W = box.x1 - box.x0, H = box.y1 - box.y0;
  const paper = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) paper[y * W + x] = mask[(y + box.y0) * width + x + box.x0] ? 0 : 1;
  // Paper all round the box, so ink at the box's edge is measured to it.
  const PW = W + 2, PH = H + 2;
  const padded = new Uint8Array(PW * PH).fill(1);
  for (let y = 0; y < H; y++) padded.set(paper.subarray(y * W, (y + 1) * W), (y + 1) * PW + 1);
  const d = distanceTo(padded, PW, PH);
  const widths = [];
  for (let y = 1; y <= H; y++) {
    for (let x = 1; x <= W; x++) {
      const v = d[y * PW + x];
      if (v < floor) continue;
      let ridge = true;
      for (let dy = -1; dy <= 1 && ridge; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && d[(y + dy) * PW + x + dx] > v) { ridge = false; break; }
      // The ridge pixel's centre is half a pixel inside the stroke's middle: a stroke w pixels wide has v = (w + 1) / 2.
      if (ridge) widths.push((2 * v - 1) * scale);
    }
  }
  return widths;
}

/**
 * The slant of loops in font units: the dominant lean from vertical of their edge pieces within
 * 30 degrees of it, positive leaning right. Dominant, not mean: the length-weighted histogram's
 * peak, in 1-degree bins, refined by the mean of the bins beside it, so the stems of an upright
 * N decide its slant and its diagonal does not.
 * @param {Vec[][]} loops
 */
function slantOf(loops) {
  const bins = new Float64Array(61); // -30 to 30 degrees
  const sums = new Float64Array(61);
  for (const l of loops) {
    for (let i = 0; i < l.length; i++) {
      const a = l[i], b = l[(i + 3) % l.length];
      const len = dist(a, b);
      if (len < 1e-9) continue;
      const dy = b.y - a.y, dx = b.x - a.x;
      const up = dy >= 0 ? { dx, dy } : { dx: -dx, dy: -dy };
      const lean = (Math.atan2(up.dx, up.dy) * 180) / Math.PI;
      if (Math.abs(lean) > 30) continue;
      const k = Math.round(lean) + 30;
      bins[k] += len; sums[k] += lean * len;
    }
  }
  let peak = 0;
  for (let k = 1; k < bins.length; k++) if (bins[k] > bins[peak]) peak = k;
  if (!bins[peak]) return 0;
  let w = 0, sum = 0;
  for (let k = Math.max(0, peak - 2); k <= Math.min(bins.length - 1, peak + 2); k++) { w += bins[k]; sum += sums[k]; }
  // A round letter's edges lean every way about equally, so its peak is noise: with no lean standing out
  // (the peak's five degrees holding under twice their even share), it reads as upright.
  const total = bins.reduce((a, b) => a + b, 0);
  if (w < 2 * total * (5 / bins.length)) return 0;
  return sum / w;
}

/**
 * The style brief of the ink in a box.
 * @param {{ mask: Uint8Array, width: number, height: number, box: PixelBox, scale: number, loops: Vec[][], capHeight?: number }} r
 *   loops in font units; capHeight the master's, to give weight as a share of it
 */
export function styleBrief({ mask, width, height, box, scale, loops, capHeight }) {
  const widths = strokeWidths(mask, width, height, box, scale);
  const thin = quantile(widths, 0.1), thick = quantile(widths, 0.9), stem = quantile(widths, 0.5);
  let corners = 0, sharp = 0, perimeter = 0;
  for (const l of loops) {
    for (let i = 0; i < l.length; i++) perimeter += dist(l[i], l[(i + 1) % l.length]);
    for (const c of cornersOf(l, { reach: Math.max(4, stem * 0.25), minTurn: 40 })) { corners++; if (Math.abs(c.turn) >= 85) sharp++; }
  }
  // Letters: parts of the ink bigger than 3% of the largest, left to right.
  const W = box.x1 - box.x0, H = box.y1 - box.y0;
  const sub = new Uint8Array(W * H);
  let ink = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = mask[(y + box.y0) * width + x + box.x0]; sub[y * W + x] = v; ink += v; }
  const { parts } = partsOf(sub, W, H);
  const big = parts.filter((p) => p.pixels >= 0.03 * (parts[0]?.pixels ?? 0)).sort((a, b) => a.box.x0 - b.box.x0);
  const letters = big.map((p) => ({ width: Math.round((p.box.x1 - p.box.x0) * scale), height: Math.round((p.box.y1 - p.box.y0) * scale) }));
  const gaps = big.slice(1).map((p, i) => Math.round((p.box.x0 - big[i].box.x1) * scale)).filter((g) => g > 0);
  const gap = quantile(gaps, 0.5);
  return {
    stroke: { median: Math.round(stem), thin: Math.round(thin), thick: Math.round(thick), samples: widths.length },
    contrast: thin > 0 ? r1(thick / thin) : null,
    slant: r1(slantOf(loops)),
    corners: { count: corners, sharp, sharpShare: corners ? r1(sharp / corners) : null, perMille: perimeter ? r1((corners / perimeter) * 1000) : 0 },
    weight: { inkShare: W * H ? r1((ink / (W * H)) * 100) / 100 : 0, stemToHeight: capHeight ? r1((stem / capHeight) * 100) / 100 : null },
    letters,
    spacing: gaps.length ? { gap, gapToStem: stem ? r1(gap / stem) : null } : null,
  };
}
