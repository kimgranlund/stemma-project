// L1: the font's own measurements, per master, for drawing new letters.
//
// Each value is read from ink rays across glyphs the font already has:
//   stem       a horizontal ray through the first stem of n, m, h, u, l or i (H, I, L, E for capitals)
//   roundStem  a horizontal ray through the middle of o (O)
//   thin       a vertical ray through the middle of o (O): the bottom stroke
//   os         how far o (O) reaches below the baseline
//   diag       two rays through the left stroke of v (V), above where its strokes meet, turned into a width square to the stroke
//   sb         sidebearings of straight (n, H), round (o, O) and diagonal (v, V) sides
//   factor     how wide the font runs: n's (H's) body width over its height (n, h or u; H or N), against a reference
// Anything the font cannot show falls back to a ratio of the em, or to the other
// case, and is listed in `assumed` with the reason.

import { layerBounds, masterById, unitsPerEmOf } from '../core/model.js';
import { inkRuns } from '../measure/ink.js';

const SOURCES = {
  lower: { stem: ['n', 'm', 'h', 'u', 'l', 'i'], round: ['o'], diag: ['v', 'w', 'y'], straightSb: ['n', 'h', 'm'], width: ['n', 'h', 'u'] },
  upper: { stem: ['H', 'I', 'L', 'E', 'N'], round: ['O'], diag: ['V', 'W'], straightSb: ['H', 'I', 'N'], width: ['H', 'N'] },
};
// A regular n's body is about 0.8 of the x-height wide; an H's about 0.72 of the cap height.
const REFERENCE_BODY = { lower: 0.8, upper: 0.72 };

function first(font, names) {
  for (const n of names) if (font.glyphs[n]) return n;
  return null;
}

/** Measurements of one case ('lower' or 'upper') in one master. */
function measureCase(font, masterId, kase, out) {
  const m = masterById(font, masterId).metrics;
  const H = kase === 'upper' ? m.capHeight : m.xHeight;
  const src = SOURCES[kase];
  const layerOf = (name) => font.glyphs[name]?.layers[masterId];
  const r = { H };

  const stemGlyph = first(font, src.stem);
  if (stemGlyph) {
    const runs = inkRuns(layerOf(stemGlyph), { y: H * 0.25 }, font);
    if (runs.length) { r.stem = runs[0][1] - runs[0][0]; out.from[`${kase} stem`] = stemGlyph; }
    const b = layerBounds(layerOf(stemGlyph), font);
    if (b && src.straightSb.includes(stemGlyph)) r.sbStraight = b.xMin;
  }
  // The width comes only from letters with a regular body (n, H), never from a
  // narrow stem letter such as l or I, which would make every letter as narrow.
  const widthGlyph = first(font, src.width);
  const wb = widthGlyph && layerBounds(layerOf(widthGlyph), font);
  if (wb) r.factor = (wb.xMax - wb.xMin) / H / REFERENCE_BODY[kase];
  const roundGlyph = first(font, src.round);
  if (roundGlyph) {
    const layer = layerOf(roundGlyph);
    const b = layerBounds(layer, font);
    if (b) {
      const h = inkRuns(layer, { y: (b.yMin + b.yMax) / 2 }, font);
      const v = inkRuns(layer, { x: (b.xMin + b.xMax) / 2 }, font);
      if (h.length) r.roundStem = h[0][1] - h[0][0];
      if (v.length) r.thin = v[0][1] - v[0][0];
      r.os = Math.max(0, -b.yMin);
      r.sbRound = b.xMin;
      out.from[`${kase} round`] = roundGlyph;
    }
  }
  const diagGlyph = first(font, src.diag);
  if (diagGlyph) {
    const layer = layerOf(diagGlyph);
    const at = (/** @type {number} */ k) => inkRuns(layer, { y: H * k }, font);
    // Where the strokes have met, one run is both of them, and far too wide: a heavy v with a sharp point is solid to a
    // third of its height and more. So the lower ray goes up until the strokes stand apart, and the upper one with it.
    // It stays 0.3 above, but not over 0.9.
    const above = (/** @type {number} */ x) => Math.min(x + 0.3, 0.9);
    const k = [0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75].find((x) => at(x).length > 1 && at(above(x)).length > 1);
    if (k !== undefined) {
      const y1 = H * k, y2 = H * above(k), a = at(k)[0], c = at(above(k))[0];
      const w = ((a[1] - a[0]) + (c[1] - c[0])) / 2;
      const slope = ((c[0] + c[1]) / 2 - (a[0] + a[1]) / 2) / (y2 - y1); // dx per dy along the stroke
      r.diag = w / Math.sqrt(1 + slope * slope);
      out.from[`${kase} diagonal`] = diagGlyph;
    }
    const b = layerBounds(layer, font);
    if (b) r.sbDiagonal = b.xMin;
  }
  return r;
}

/**
 * Measurements for drawing in one master: { lower: {...}, upper: {...}, xh, cap, asc, desc, upm }
 * plus `from` (which glyph each came from) and `assumed` (what fell back, and why).
 */
export function measureFont(font, masterId) {
  const upm = unitsPerEmOf(font);
  const m = masterById(font, masterId).metrics;
  const out = { from: {}, assumed: [] };
  const lower = measureCase(font, masterId, 'lower', out);
  const upper = measureCase(font, masterId, 'upper', out);
  // The system spec (setSystem) wins over what the font shows: it is what the designer set.
  const spec = font.settings?.font?.system?.masters?.[masterId] ?? {};
  /** @type {any} */
  const sides = { lower, upper }, from = /** @type {any} */ (out.from);
  for (const kase of ['lower', 'upper']) {
    for (const [k, v] of Object.entries(spec[kase] ?? {})) { sides[kase][k] = v; from[`${kase} ${k}`] = 'system spec'; }
  }
  const fill = (k, fallback, why) => {
    for (const [name, c, other] of [['lower', lower, upper], ['upper', upper, lower]]) {
      if (c[k] !== undefined) continue;
      if (other[k] !== undefined) { c[k] = other[k]; out.assumed.push(`${name} ${k} from the ${name === 'lower' ? 'capitals' : 'lowercase'}`); }
      else { c[k] = fallback(c); out.assumed.push(`${name} ${k}: ${why}`); }
    }
  };
  fill('stem', () => Math.round(upm * 0.08), '8% of the em (no stem to measure)');
  fill('roundStem', (c) => Math.round(c.stem * 1.05), '1.05 stems (no o to measure)');
  fill('thin', (c) => Math.round(c.stem * 0.8), '0.8 stem (no o to measure)');
  fill('os', () => Math.round(upm * 0.012), '1.2% of the em (no o to measure)');
  fill('diag', (c) => Math.round(c.stem * 0.92), '0.92 stem (no v to measure, or its strokes do not stand apart where they are read)');
  fill('factor', () => 1, 'regular width (no n or H to measure)');
  fill('sbStraight', (c) => Math.round(c.stem * 1.6), '1.6 stems (no n or H to measure)');
  fill('sbRound', (c) => Math.round(c.sbStraight * 0.7), '0.7 of the straight sidebearing (no o)');
  fill('sbDiagonal', (c) => Math.round(c.sbStraight * 0.15), '0.15 of the straight sidebearing (no v)');
  // Say "all from the lowercase" once rather than nine times.
  const borrowed = out.assumed.filter((a) => / from the (capitals|lowercase)$/.test(a));
  for (const kase of ['upper', 'lower']) {
    const mine = borrowed.filter((a) => a.startsWith(kase));
    if (mine.length >= 5) out.assumed = [...out.assumed.filter((a) => !mine.includes(a)), `${kase === 'upper' ? 'capitals' : 'lowercase'}: measured on the ${kase === 'upper' ? 'lowercase' : 'capitals'} (the font has no ${kase === 'upper' ? 'H, O or V' : 'n, o or v'})`];
  }
  const sys = font.settings?.font?.system ?? {};
  return { lower, upper, curve: sys.curve, terminal: sys.terminal, xh: m.xHeight, cap: m.capHeight, asc: m.ascender, desc: m.descender, upm, from: out.from, assumed: [...new Set(out.assumed)] };
}
