// Traits of isolated glyphs: what each one measures (size, proportion, strokes, contrast) and
// the details that set a design apart: the shape of its detached parts (the dot of an i round,
// square or diamond), ball terminals, line-fill. Pure functions over a glyph's crop of the
// panel's ink mask, in pixels (docs/design/specimen-ingestion.md). Nothing here names a
// character; the record's labels are the model's.

import { partsOf, distanceTo } from './bitmap.js';
import { strokeWidths, quantile } from './brief.js';
import { lineFillOf } from './linefill.js';
/** @import { PixelBox } from './bitmap.js' */
/** @import { SpecimenGlyph } from './specimen.js' */

/** A glyph's own pixels, cropped from the panel's mask. @typedef {{ mask: Uint8Array, width: number, height: number }} Crop */

/**
 * Crop a box out of a mask.
 * @param {Uint8Array} mask @param {number} width @param {PixelBox} box
 * @returns {Crop}
 */
export function cropMask(mask, width, box) {
  const W = box.x1 - box.x0, H = box.y1 - box.y0;
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) out.set(mask.subarray((y + box.y0) * width + box.x0, (y + box.y0) * width + box.x1), y * W);
  return { mask: out, width: W, height: H };
}

/**
 * The shape of a detached part, from how much of its box it fills and its proportions: a circle
 * fills π/4 (0.79) of its box, a square nearly all of it, a diamond about half. Parts under
 * 6 pixels across are too small to tell and come back null.
 * @param {Crop} c a crop holding the one part
 * @returns {'round' | 'square' | 'diamond' | 'oval' | 'irregular' | null}
 */
export function partShape({ mask, width, height }) {
  if (Math.min(width, height) < 6) return null;
  let n = 0;
  for (const v of mask) n += v;
  const fill = n / (width * height);
  const aspect = Math.max(width, height) / Math.min(width, height);
  if (aspect >= 1.5) return fill >= 0.68 && fill <= 0.86 ? 'oval' : 'irregular';
  if (fill >= 0.88) return 'square';
  if (fill >= 0.68 && fill <= 0.86) return 'round';
  if (fill >= 0.4 && fill <= 0.62) {
    // A diamond's widest row and tallest column cross at its middle.
    const mid = (/** @type {number} */ row) => { let k = 0; for (let x = 0; x < width; x++) k += mask[row * width + x]; return k; };
    if (mid(Math.floor(height / 2)) >= 0.8 * width && mid(0) <= 0.4 * width) return 'diamond';
  }
  return 'irregular';
}

/**
 * Where a detached part sits against the glyph's main part.
 * @param {PixelBox} part @param {PixelBox} main
 * @returns {'above' | 'below' | 'inside' | 'beside'}
 */
function placeOf(part, main) {
  const h = main.y1 - main.y0;
  if (part.y1 <= main.y0 + 0.1 * h) return 'above';
  if (part.y0 >= main.y1 - 0.1 * h) return 'below';
  if (part.x0 >= main.x0 && part.x1 <= main.x1) return 'inside';
  return 'beside';
}

/**
 * Ball terminals: discs of ink wider than the stroke that leads into them. A disc is a peak of
 * the distance to paper, radius R; it is a terminal when a ring at 1.4R meets ink in exactly
 * one arc (it is attached on one side) and that arc is under 18% of the ring, so the neck is
 * narrower than three quarters of the ball. A stem's end meets the ring in an arc as wide as
 * the stem (about a quarter of it), and a stroke passing through meets it twice.
 * @param {Crop} c
 * @returns {{ x: number, y: number, r: number }[]} centres and radii in the crop's pixels
 */
export function ballTerminals({ mask, width, height }) {
  const paper = new Uint8Array(width * height);
  for (let p = 0; p < paper.length; p++) paper[p] = mask[p] ? 0 : 1;
  const d = distanceTo(paper, width, height);
  /** @type {{ x: number, y: number, r: number }[]} */
  const peaks = [];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const v = d[y * width + x];
      if (v < 3) continue;
      let top = true;
      for (let dy = -1; dy <= 1 && top; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && d[(y + dy) * width + x + dx] > v) { top = false; break; }
      if (top) peaks.push({ x, y, r: v });
    }
  }
  peaks.sort((a, b) => b.r - a.r);
  const ink = (/** @type {number} */ x, /** @type {number} */ y) => {
    const xi = Math.round(x), yi = Math.round(y);
    return xi >= 0 && yi >= 0 && xi < width && yi < height && mask[yi * width + xi] === 1;
  };
  const N = 72;
  /** @type {{ x: number, y: number, r: number }[]} */
  const balls = [];
  /** @type {{ x: number, y: number, r: number }[]} */
  const seen = [];
  for (const p of peaks) {
    if (seen.some((s) => Math.hypot(s.x - p.x, s.y - p.y) < s.r)) continue;
    seen.push(p);
    let disc = 0;
    for (let k = 0; k < N; k++) { const a = (2 * Math.PI * k) / N; if (ink(p.x + 0.75 * p.r * Math.cos(a), p.y + 0.75 * p.r * Math.sin(a))) disc++; }
    if (disc < 0.95 * N) continue;
    const ring = Array.from({ length: N }, (_, k) => { const a = (2 * Math.PI * k) / N; return ink(p.x + 1.4 * p.r * Math.cos(a), p.y + 1.4 * p.r * Math.sin(a)); });
    const on = ring.filter(Boolean).length;
    let arcs = 0;
    for (let k = 0; k < N; k++) if (ring[k] && !ring[(k + N - 1) % N]) arcs++;
    if (arcs === 1 && on > 0 && on < 0.18 * N) balls.push({ x: p.x, y: p.y, r: Math.round(p.r * 10) / 10 });
  }
  return balls;
}

/**
 * Measure one isolated glyph: its size and proportion, its strokes and contrast, its detached
 * parts with their shapes and places, its ball terminals, and whether it is a line-fill (then
 * the strokes are the envelope's, and the fill is reported beside them). Pixels throughout.
 * @param {Uint8Array} mask the panel's ink @param {number} width the panel's width @param {SpecimenGlyph} g
 */
export function measureGlyph(mask, width, g) {
  const crop = cropMask(mask, width, g.box);
  const fill = lineFillOf(crop.mask, crop.width, crop.height);
  const solid = fill.lineFill && fill.envelope ? { ...crop, mask: fill.envelope } : crop;
  const whole = { x0: 0, y0: 0, x1: solid.width, y1: solid.height };
  // Floor 1: a specimen's hairlines can be a pixel wide, and contrast is read from them.
  const widths = strokeWidths(solid.mask, solid.width, solid.height, whole, 1, { floor: 1 });
  const thin = quantile(widths, 0.1), thick = quantile(widths, 0.9), median = quantile(widths, 0.5);
  // Detached parts, read on the solid shape so a line-fill's strands do not count as parts.
  const { parts } = partsOf(solid.mask, solid.width, solid.height);
  const big = parts.filter((p) => p.pixels >= Math.max(4, 0.002 * (parts[0]?.pixels ?? 0)));
  const main = big[0]?.box ?? whole;
  const detached = big.slice(1).map((p) => {
    const c = cropMask(solid.mask, solid.width, p.box);
    // Keep only this part's pixels: another part may reach into its box.
    const { labels } = partsOf(c.mask, c.width, c.height);
    let biggest = 0; const count = new Map();
    for (const l of labels) if (l) count.set(l, (count.get(l) ?? 0) + 1);
    for (const [l, n] of count) if (n > (count.get(biggest) ?? 0)) biggest = l;
    const only = c.mask.map((_, i) => (labels[i] === biggest ? 1 : 0));
    return {
      box: { x0: p.box.x0 + g.box.x0, y0: p.box.y0 + g.box.y0, x1: p.box.x1 + g.box.x0, y1: p.box.y1 + g.box.y0 },
      place: placeOf(p.box, main),
      shape: partShape({ mask: only, width: c.width, height: c.height }),
      size: Math.round((Math.max(p.box.x1 - p.box.x0, p.box.y1 - p.box.y0) / (median || 1)) * 100) / 100,
    };
  });
  const balls = ballTerminals(solid).map((b) => ({ x: b.x + g.box.x0, y: b.y + g.box.y0, r: b.r, toStroke: median ? Math.round(((2 * b.r) / median) * 100) / 100 : null }));
  const w = g.box.x1 - g.box.x0, h = g.box.y1 - g.box.y0;
  return {
    id: g.id,
    width: w, height: h,
    proportion: Math.round((w / h) * 100) / 100,
    stroke: { median, thin, thick },
    // Thin over thick, as PANOSE's ConRat (Latin Text 2.5): 1 is no contrast, near 0 is hairlines.
    contrast: thick > 0 ? Math.round((thin / thick) * 100) / 100 : null,
    detached,
    balls,
    lineFill: fill.lineFill ? { weight: fill.weight, gap: fill.gap, pitch: fill.pitch, strands: fill.strands, inkShare: fill.inkShare, regularity: fill.regularity, direction: fill.direction } : null,
  };
}

/** @typedef {ReturnType<typeof measureGlyph>} GlyphMeasures */

/**
 * Glyphs far from their set: by median absolute deviation, a proportion or contrast more than
 * three deviations (and 15%) from the set's median. A wide 4 among narrow figures, say.
 * @param {GlyphMeasures[]} ms
 * @returns {{ id: string, measure: 'proportion' | 'contrast', value: number, median: number }[]}
 */
export function outliersOf(ms) {
  /** @type {{ id: string, measure: 'proportion' | 'contrast', value: number, median: number }[]} */
  const out = [];
  for (const measure of /** @type {const} */ (['proportion', 'contrast'])) {
    const vals = ms.map((m) => m[measure]).filter((v) => v != null);
    if (vals.length < 5) continue;
    const med = quantile(/** @type {number[]} */ (vals), 0.5);
    const mad = quantile(vals.map((v) => Math.abs(/** @type {number} */ (v) - med)), 0.5) || 0.01 * med;
    for (const m of ms) {
      const v = m[measure];
      if (v != null && Math.abs(v - med) > 3 * mad && Math.abs(v - med) > 0.15 * med) out.push({ id: m.id, measure, value: v, median: med });
    }
  }
  return out;
}
