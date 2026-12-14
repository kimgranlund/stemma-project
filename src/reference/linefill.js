// Line-fill: a letterform drawn as lines that fill its shape (hatching, engraved display type),
// measured as an envelope plus a fill (docs/design/specimen-ingestion.md, issue #299). Measured
// as it stands, each hairline reads as a stroke and the glyph as a monoline sans; closing the
// gaps between the lines gives back the letterform they fill.

import { distanceTo } from './bitmap.js';
import { strokeWidths, quantile } from './brief.js';

/**
 * Close a mask by r pixels: grow the ink by r, then shrink it by r, so gaps narrower than 2r
 * fill in and the outer shape stays where it was. Counters wider than 2r stay open.
 * @param {Uint8Array} mask @param {number} width @param {number} height @param {number} r
 * @returns {Uint8Array}
 */
export function closeMask(mask, width, height, r) {
  // Pad by r so ink near the edge grows outward and shrinks back.
  const PW = width + 2 * r + 2, PH = height + 2 * r + 2, o = r + 1;
  const ink = new Uint8Array(PW * PH);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) ink[(y + o) * PW + x + o] = mask[y * width + x];
  const toInk = distanceTo(ink, PW, PH);
  const grown = new Uint8Array(PW * PH);
  for (let p = 0; p < grown.length; p++) grown[p] = toInk[p] <= r ? 0 : 1; // grown paper
  const toPaper = distanceTo(grown, PW, PH);
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) out[y * width + x] = toPaper[(y + o) * PW + x + o] > r ? 1 : 0;
  return out;
}

/**
 * Runs of paper with ink on both sides along every row and column, up to max pixels long: the
 * gaps between the lines of a fill (and, in solid glyphs, a few counters and joins).
 * @param {Uint8Array} mask @param {number} width @param {number} height @param {number} max
 */
function gapsOf(mask, width, height, max) {
  const gaps = [];
  for (const [n, m, at] of /** @type {[number, number, (i: number, j: number) => number][]} */ ([[height, width, (i, j) => i * width + j], [width, height, (i, j) => j * width + i]])) {
    for (let i = 0; i < n; i++) {
      let seenInk = false, run = 0;
      for (let j = 0; j < m; j++) {
        if (mask[at(i, j)]) { if (seenInk && run > 0 && run <= max) gaps.push(run); seenInk = true; run = 0; } else if (seenInk) run++;
      }
    }
  }
  return gaps;
}

/**
 * The direction of the lines: in tiles of 12 pixels, the orientation of the ink's edges by the
 * structure tensor (the lines run across the strongest gradient). One angle everywhere is
 * parallel hatching; a wide spread means the lines follow the form.
 * @param {Uint8Array} mask @param {number} width @param {number} height
 * @returns {{ mode: 'parallel' | 'follows-form' | null, angle: number | null, spread: number | null }}
 */
function directionOf(mask, width, height) {
  const T = 12;
  let sx = 0, sy = 0, n = 0;
  /** @type {number[]} */
  const angles = [];
  for (let ty = 0; ty + T <= height; ty += T) {
    for (let tx = 0; tx + T <= width; tx += T) {
      let jxx = 0, jyy = 0, jxy = 0;
      for (let y = ty + 1; y < ty + T - 1; y++) {
        for (let x = tx + 1; x < tx + T - 1; x++) {
          const gx = mask[y * width + x + 1] - mask[y * width + x - 1];
          const gy = mask[(y + 1) * width + x] - mask[(y - 1) * width + x];
          jxx += gx * gx; jyy += gy * gy; jxy += gx * gy;
        }
      }
      const tr = jxx + jyy;
      if (tr < 6) continue;
      const coherence = Math.sqrt((jxx - jyy) ** 2 + 4 * jxy * jxy) / tr;
      if (coherence < 0.5) continue;
      // The gradient's doubled angle; the lines run at right angles to it.
      const g2 = Math.atan2(2 * jxy, jxx - jyy);
      sx += Math.cos(g2); sy += Math.sin(g2); n++;
      angles.push(g2);
    }
  }
  if (n < 4) return { mode: null, angle: null, spread: null };
  // Circular spread of the doubled angles: 0 when every tile agrees, 1 when they point every way.
  const spread = 1 - Math.hypot(sx, sy) / n;
  const line = ((((Math.atan2(sy, sx) / 2) * 180) / Math.PI + 90) % 180 + 180) % 180;
  return { mode: spread < 0.3 ? 'parallel' : 'follows-form', angle: Math.round(line), spread: Math.round(spread * 100) / 100 };
}

/**
 * Lines across a stroke: along every row and column, how many runs of ink lie inside each run
 * of the envelope, averaged over the envelope's runs weighted by their length. A solid glyph
 * gives 1; a line-fill as many as there are lines across its strokes.
 * @param {Uint8Array} mask @param {Uint8Array} envelope @param {number} width @param {number} height
 */
function strandsOf(mask, envelope, width, height) {
  let sum = 0, weight = 0;
  for (const [n, m, at] of /** @type {[number, number, (i: number, j: number) => number][]} */ ([[height, width, (i, j) => i * width + j], [width, height, (i, j) => j * width + i]])) {
    for (let i = 0; i < n; i++) {
      let len = 0, runs = 0, prev = 0;
      for (let j = 0; j <= m; j++) {
        const e = j < m ? envelope[at(i, j)] : 0;
        if (e) { len++; const k = mask[at(i, j)]; if (k && !prev) runs++; prev = k; continue; }
        if (len >= 4) { sum += runs * len; weight += len; }
        len = 0; runs = 0; prev = 0;
      }
    }
  }
  return weight ? sum / weight : 0;
}

/**
 * A line-fill reading: whether the ink is one, and its envelope and fill; the fill's numbers are
 * null where they could not be read, and kept (with the answer false) where they were.
 * @typedef {{ lineFill: boolean, envelope: Uint8Array | null, weight: number, gap: number | null, pitch: number | null,
 *   strands: number | null, closing: number, direction: ReturnType<typeof directionOf> | null,
 *   envWidth?: number, inkShare?: number, regularity?: number | null }} LineFill
 */

/**
 * Is this ink a line-fill, and if so its envelope and its fill. Line-fill when, once the gaps
 * between the lines are closed, four or more lines lie across a stroke (three when the lines cover under 55% of the envelope), and the
 * lines leave much of the envelope to paper, and the lines share one weight. Widths are in pixels; the caller scales them.
 * @param {Uint8Array} mask @param {number} width @param {number} height
 * @returns {LineFill}
 */
export function lineFillOf(mask, width, height) {
  const whole = { x0: 0, y0: 0, x1: width, y1: height };
  const ink = strokeWidths(mask, width, height, whole, 1);
  const weight = quantile(ink, 0.5);
  /** @type {LineFill} */
  const no = { lineFill: false, envelope: null, weight, gap: null, pitch: null, strands: null, closing: 0, direction: null };
  if (!ink.length || weight <= 0) return no;
  const gaps = gapsOf(mask, width, height, Math.max(8, 6 * weight));
  if (gaps.length < 40) return no;
  const gap = quantile(gaps, 0.5);
  const r = Math.ceil(quantile(gaps, 0.9) / 2) + 1;
  const envelope = closeMask(mask, width, height, r);
  const env = strokeWidths(envelope, width, height, whole, 1);
  // The envelope's ragged edge (each line ends at it) adds many small ridges, so its strokes
  // read from the thick end.
  const envWidth = quantile(env, 0.9);
  const pitch = weight + gap;
  const strands = strandsOf(mask, envelope, width, height);
  let inEnv = 0, inkIn = 0;
  for (let p = 0; p < envelope.length; p++) if (envelope[p]) { inEnv++; if (mask[p]) inkIn++; }
  const share = inEnv ? inkIn / inEnv : 0;
  // The defining property: crossing a stroke of the envelope meets several lines, where a solid
  // glyph meets one. A hairline Didone closes up too, but each of its strokes is still one run.
  // Spirals and curls (a curly ball terminal) also give two or three runs across, but their
  // lines are most of the envelope; a fill's lines leave half of it or more to paper.
  // And a fill's lines are drawn with one pen, so they share one weight: calligraphic lettering
  // whose flourishes run parallel (a swash lockup) has thick and thin strokes, and is no fill
  // (issue #314). Uniform: the interquartile range of the stroke widths is at most half the
  // median, or 2 pixels where the lines are so thin that one pixel is half their weight. Read
  // down to strokes a pixel wide, so hairlines count.
  const all = strokeWidths(mask, width, height, whole, 1, { floor: 1 });
  const uniform = quantile(all, 0.75) - quantile(all, 0.25) <= Math.max(0.5 * quantile(all, 0.5), 2);
  const lineFill = share > 0.1 && uniform && (strands >= 4 ? share <= 0.62 : strands >= 3 && share <= 0.55);
  if (!lineFill) return { ...no, gap, strands: Math.round(strands * 10) / 10, inkShare: Math.round(share * 100) / 100, envWidth };
  // The spread of the pitch says how regular the lines are.
  const spreadGap = gaps.length ? (quantile(gaps, 0.75) - quantile(gaps, 0.25)) / (gap || 1) : null;
  return {
    lineFill, envelope, weight, gap, pitch, envWidth,
    strands: Math.round(strands * 10) / 10,
    inkShare: Math.round(share * 100) / 100,
    regularity: spreadGap == null ? null : Math.round(spreadGap * 100) / 100,
    closing: r,
    direction: directionOf(mask, width, height),
  };
}
