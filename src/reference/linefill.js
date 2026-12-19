// Line-fill: a letterform drawn as lines that fill its shape (hatching, engraved display type),
// measured as an envelope plus a fill (docs/design/specimen-ingestion.md, issue #299). Measured
// as it stands, each hairline reads as a stroke and the glyph as a monoline sans; closing the
// gaps between the lines gives back the letterform they fill. Parallel lines are also measured
// across them (acrossLines: angle, pitch, weight), so a rebuild can draw them as a live hatch (#499).
// Lines that follow the form are counted across its strokes (alongLines), so a rebuild can draw them as
// live flow lines, and the joints such lines leave open are filled (withJoints) (#549).

import { distanceTo, partsOf } from './bitmap.js';
import { strokeWidths, quantile } from './brief.js';

/** @import { Vec } from '../core/types.js' */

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
 * An envelope with a straight edge where its lines end (issue #550). Closing leaves a notch between
 * two line ends, and the stroke reader's thinning bends its axis to them. A larger disc fills most of
 * each notch; short gaps along the rows and columns fill the rest, which no disc does. Lines at a
 * slant leave longer notches, so there the gap may be as long as the lines stand apart along that
 * row or column. Both also fill the bend of an inner corner, so only specks no larger than a notch
 * are kept: corners and counters stay as they were.
 * @param {Uint8Array} envelope @param {number} width @param {number} height @param {number} r the radius it was closed by
 * @param {number | null} angle the lines' angle in image degrees, null when they are not parallel
 * @returns {Uint8Array}
 */
function withoutNotches(envelope, width, height, r, angle) {
  const t = angle == null ? null : (angle * Math.PI) / 180;
  // Lines nearly along the row or column (within about 14°) leave no notch there that a gap could tell from a counter.
  const apart = (/** @type {number} */ slant) => (slant < 0.25 ? 2 * r : (2 * r) / slant);
  const alongRow = t == null ? 2 * r : apart(Math.abs(Math.sin(t))), alongCol = t == null ? 2 * r : apart(Math.abs(Math.cos(t)));
  const added = closeMask(envelope, width, height, 3 * r).map((v, p) => (v && !envelope[p] ? 1 : 0));
  for (const [n, m, dn, dm, most] of [[height, width, width, 1, alongRow], [width, height, 1, width, alongCol]]) {
    for (let i = 0; i < n; i++) for (let j = 0, last = -1; j < m; j++) {
      const p = i * dn + j * dm;
      if (!envelope[p]) continue;
      if (last >= 0 && j - last - 1 <= most) for (let k = last + 1; k < j; k++) added[i * dn + k * dm] = 1;
      last = j;
    }
  }
  const { labels, parts } = partsOf(added, width, height);
  const notch = (r * Math.max(alongRow, alongCol)) / 2;
  const small = new Set(parts.filter((p) => p.pixels <= notch).map((p) => p.label));
  return envelope.map((v, p) => (v || small.has(labels[p]) ? 1 : 0));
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
 *   envWidth?: number, inkShare?: number, regularity?: number | null, across?: ReturnType<typeof acrossLines>,
 *   along?: ReturnType<typeof alongLines> }} LineFill
 */

/**
 * Is this ink a line-fill, and if so its envelope and its fill. Line-fill when, once the gaps
 * between the lines are closed, four or more lines lie across a stroke (three when the lines cover under 55% of the envelope), and the
 * lines leave much of the envelope to paper, and the gaps between the lines are at most 2.2 times their weight. Widths are in pixels; the caller scales them.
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
  // And a fill's lines lie close: the paper between two lines is about as wide as a line, up to
  // twice. Calligraphic lettering whose flourishes run parallel (a swash lockup) also crosses the
  // envelope several times, but its strokes stand three or more of their widths apart (issue
  // #314). The lines' weights may vary: op-art figures swell and thin their lines (Fab Figures).
  const dense = gap <= 2.2 * weight;
  const lineFill = share > 0.1 && dense && (strands >= 4 ? share <= 0.62 : strands >= 3 && share <= 0.55);
  if (!lineFill) return { ...no, gap, strands: Math.round(strands * 10) / 10, inkShare: Math.round(share * 100) / 100, envWidth };
  // The spread of the pitch says how regular the lines are.
  const spreadGap = gaps.length ? (quantile(gaps, 0.75) - quantile(gaps, 0.25)) / (gap || 1) : null;
  const direction = directionOf(mask, width, height);
  const filled = withoutNotches(envelope, width, height, r, direction.mode === 'parallel' ? direction.angle : null);
  const along = direction.mode === 'follows-form' ? alongLines(mask, filled, width, height) : null;
  return {
    lineFill, envelope: along ? withJoints(mask, widened(mask, filled, width, height, (along.pitch - along.weight) / 2, along.pitch), width, height, along) : filled, weight, gap, pitch, envWidth,
    strands: Math.round(strands * 10) / 10,
    inkShare: Math.round(share * 100) / 100,
    regularity: spreadGap == null ? null : Math.round(spreadGap * 100) / 100,
    closing: r,
    direction,
    across: direction.mode === 'parallel' && direction.angle != null ? acrossLines(mask, envelope, width, height, direction.angle) : null,
    along,
  };
}

/** Directions tried for the shortest way across a stroke, and the most places a stroke is crossed at. */
const CHORDS = 24, MAX_CROSSED = 600;
/** The share of the crossings that must meet the same number of lines for it to be the fill's count. */
const SAME_COUNT = 0.6;

/**
 * Lines that follow the form, counted across its strokes (issue #549): from places along the middle of
 * the envelope's strokes, the shortest chord from edge to edge, the runs of ink it meets and how thick
 * they are. The envelope ends at the outer lines' outer edges, so n lines span n - 1 pitches and a
 * weight. The mask needs paper round the ink (readSilhouette gives it). Null when the strokes do not mostly meet one number of lines, two or more.
 * @param {Uint8Array} mask @param {Uint8Array} envelope @param {number} width @param {number} height
 * @returns {{ count: number, weight: number, pitch: number } | null} weight and pitch in pixels
 */
function alongLines(mask, envelope, width, height) {
  const toPaper = distanceTo(envelope.map((v) => (v ? 0 : 1)), width, height);
  /** @type {number[]} */
  const middles = [];
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const p = y * width + x, d = toPaper[p];
    if (d >= 4 && d >= toPaper[p - 1] && d >= toPaper[p + 1] && d >= toPaper[p - width] && d >= toPaper[p + width]) middles.push(p);
  }
  const at = (/** @type {Uint8Array} */ m, /** @type {number} */ x, /** @type {number} */ y) => (x >= 0 && y >= 0 && x < width && y < height ? m[Math.floor(y) * width + Math.floor(x)] : 0);
  const crossings = [];
  const every = Math.max(1, middles.length / MAX_CROSSED);
  for (let i = 0; i < middles.length; i += every) {
    const p = middles[Math.floor(i)], cx = (p % width) + 0.5, cy = Math.floor(p / width) + 0.5;
    let best = { length: Infinity, from: 0, to: 0, dx: 1, dy: 0 };
    for (let k = 0; k < CHORDS; k++) {
      const dx = Math.cos((k * Math.PI) / CHORDS), dy = Math.sin((k * Math.PI) / CHORDS);
      let to = 0, from = 0;
      while (to - from < best.length && at(envelope, cx + (to + 0.5) * dx, cy + (to + 0.5) * dy)) to += 0.5;
      while (to - from < best.length && at(envelope, cx + (from - 0.5) * dx, cy + (from - 0.5) * dy)) from -= 0.5;
      if (to - from < best.length) best = { length: to - from, from, to, dx, dy };
    }
    let lines = 0, ink = 0, was = 0;
    for (let q = best.from; q <= best.to; q += 0.5) {
      const v = at(mask, cx + q * best.dx, cy + q * best.dy);
      if (v) { ink += 0.5; if (!was) lines++; }
      was = v;
    }
    if (lines) crossings.push({ lines, weight: ink / lines, length: best.length });
  }
  if (!crossings.length) return null;
  const count = quantile(crossings.map((c) => c.lines), 0.5);
  const same = crossings.filter((c) => c.lines === count);
  if (count < 2 || same.length < SAME_COUNT * crossings.length) return null;
  const weight = quantile(same.map((c) => c.weight), 0.5);
  const pitch = (quantile(same.map((c) => c.length), 0.5) - weight) / (count - 1);
  return pitch > weight ? { count, weight: round2(weight), pitch: round2(pitch) } : null;
}

/**
 * An envelope moved out by `by` pixels where its edge runs along the lines, and left where the lines end
 * at it (issue #549). Fill with lines sets its lines in the middle of even shares of a stroke, so the
 * outer ones stand half a gap inside the outline; closing the gaps ends at their outer edges, and an
 * outline drawn there would be too thin for its own lines. Each pixel looks for the envelope straight
 * across the lines, so a cut end is carried on in line. Which way that is comes from the ink's gradient
 * round the pixel, summed over a little more than a pitch each way.
 * @param {Uint8Array} mask @param {Uint8Array} envelope @param {number} width @param {number} height @param {number} by @param {number} pitch
 * @returns {Uint8Array}
 */
function widened(mask, envelope, width, height, by, pitch) {
  const acrossHere = acrossAt(mask, width, height, Math.ceil(1.25 * pitch));
  const toEnvelope = distanceTo(envelope, width, height), out = envelope.slice();
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = y * width + x;
    if (envelope[p] || toEnvelope[p] > by + 1) continue;
    const across = acrossHere(x, y);
    const dx = Math.cos(across), dy = Math.sin(across);
    for (let t = by; t > 0 && !out[p]; t -= 0.5) for (const way of [t, -t]) {
      const i = Math.floor(x + 0.5 + way * dx), j = Math.floor(y + 0.5 + way * dy);
      if (i >= 0 && j >= 0 && i < width && j < height && envelope[j * width + i]) out[p] = 1;
    }
  }
  return out;
}

/**
 * The way across the lines round a pixel, as an angle: the ink's gradient summed over reach pixels each way.
 * @param {Uint8Array} mask @param {number} width @param {number} height @param {number} reach
 * @returns {(x: number, y: number) => number}
 */
function acrossAt(mask, width, height, reach) {
  const row = width + 1;
  // Running sums of the gradient's products, so a window's sum is four reads.
  const xx = new Float64Array(row * (height + 1)), yy = new Float64Array(xx.length), xy = new Float64Array(xx.length);
  const ink = (/** @type {number} */ x, /** @type {number} */ y) => (x < 0 || y < 0 || x >= width || y >= height ? 0 : mask[y * width + x]);
  for (let y = 0; y < height; y++) {
    let a = 0, b = 0, c = 0;
    for (let x = 0; x < width; x++) {
      const gx = ink(x + 1, y) - ink(x - 1, y), gy = ink(x, y + 1) - ink(x, y - 1), i = (y + 1) * row + x + 1;
      a += gx * gx; b += gy * gy; c += gx * gy;
      xx[i] = xx[i - row] + a; yy[i] = yy[i - row] + b; xy[i] = xy[i - row] + c;
    }
  }
  const round = (/** @type {Float64Array} */ t, /** @type {number} */ x, /** @type {number} */ y) => {
    const x0 = Math.max(0, x - reach), x1 = Math.min(width, x + reach + 1), y0 = Math.max(0, y - reach) * row, y1 = Math.min(height, y + reach + 1) * row;
    return t[y1 + x1] - t[y0 + x1] - t[y1 + x0] + t[y0 + x0];
  };
  return (x, y) => Math.atan2(2 * round(xy, x, y), round(xx, x, y) - round(yy, x, y)) / 2;
}

/**
 * Where lines end at an envelope's edge: a run of edge pixels that faces along the lines, its middle and the way out of it.
 * @typedef {{ x: number, y: number, ux: number, uy: number, points: Vec[] }} LineEnd
 */

/** How far apart two ends of one joint may stand, in strokes, and how squarely each must face the other (a cosine). */
const JOINT_SPAN = 1.7, JOINT_FACING = 0.15;
/** Edge pixels turn a corner, and two ends face different ways, where their directions' cosine is under this (40°). */
const SAME_WAY = 0.766;

/**
 * An envelope with its open joints filled (issue #549). Fill with lines stops its lines short of a place
 * where strokes meet, so the letter closes into separate strokes. The ends round such a place all face one
 * another across it and look three ways or more; it is filled out to them. Ends that look two ways are the
 * opening of a C, however uneven its ends, and stay open.
 * @param {Uint8Array} mask @param {Uint8Array} envelope @param {number} width @param {number} height @param {{ count: number, pitch: number }} along
 * @returns {Uint8Array}
 */
function withJoints(mask, envelope, width, height, { count, pitch }) {
  const stroke = count * pitch;
  const faces = (/** @type {LineEnd} */ a, /** @type {LineEnd} */ b) => {
    const dx = b.x - a.x, dy = b.y - a.y, apart = Math.hypot(dx, dy);
    return apart <= JOINT_SPAN * stroke && a.ux * dx + a.uy * dy > JOINT_FACING * apart;
  };
  // A step in a stroke's end leaves it in pieces that look one way, less than a stroke apart; they count once.
  const pieces = (/** @type {LineEnd} */ a, /** @type {LineEnd} */ b) => a.ux * b.ux + a.uy * b.uy > SAME_WAY && Math.hypot(b.x - a.x, b.y - a.y) < stroke;
  // A run under a quarter of a stroke is a step in the edge or the turn of a corner.
  const left = new Set(lineEndsOf(mask, envelope, width, height, Math.ceil(1.25 * pitch)).filter((e) => e.points.length >= stroke / 4));
  const out = envelope.slice();
  for (const first of left) {
    left.delete(first);
    const joint = [first], ways = [first];
    for (const b of left) {
      if (!joint.every((a) => (faces(a, b) && faces(b, a)) || pieces(a, b))) continue;
      left.delete(b);
      joint.push(b);
      if (!ways.some((a) => pieces(a, b))) ways.push(b);
    }
    if (ways.length >= 3) fillHull(out, width, hullOf(joint.flatMap((e) => e.points)));
  }
  return out;
}

/**
 * The ends of an envelope's lines. @param {Uint8Array} mask @param {Uint8Array} envelope @param {number} width @param {number} height @param {number} reach
 * @returns {LineEnd[]}
 */
function lineEndsOf(mask, envelope, width, height, reach) {
  const across = acrossAt(mask, width, height, reach);
  const toEnvelope = distanceTo(envelope, width, height), toPaper = distanceTo(envelope.map((v) => (v ? 0 : 1)), width, height);
  // The distance out of the envelope, negative inside it: it rises straight out of the edge.
  const outOf = (/** @type {number} */ x, /** @type {number} */ y) => {
    const p = Math.max(0, Math.min(height - 1, y)) * width + Math.max(0, Math.min(width - 1, x));
    return toEnvelope[p] - toPaper[p];
  };
  /** @type {Map<number, Vec>} */
  const way = new Map();
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = y * width + x;
    if (!envelope[p] || toPaper[p] > 1) continue;
    const ux = outOf(x + 3, y) - outOf(x - 3, y), uy = outOf(x, y + 3) - outOf(x, y - 3), rise = Math.hypot(ux, uy);
    const t = across(x, y);
    if (rise && Math.abs(ux * Math.cos(t) + uy * Math.sin(t)) < 0.6 * rise) way.set(p, { x: ux / rise, y: uy / rise });
  }
  // Runs of touching pixels that face one way: ends that touch at a corner are two.
  /** @type {LineEnd[]} */
  const ends = [];
  for (const [from, u] of way) {
    way.delete(from);
    const run = [{ p: from, u }], sum = { x: 0, y: 0, ux: 0, uy: 0 };
    /** @type {Vec[]} */
    const points = [];
    for (const { p, u: v } of run) {
      const x = p % width, y = (p - x) / width;
      points.push({ x, y });
      sum.x += x; sum.y += y; sum.ux += v.x; sum.uy += v.y;
      const l = Math.hypot(sum.ux, sum.uy);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const q = p + dy * width + dx, w = x + dx >= 0 && x + dx < width ? way.get(q) : undefined;
        if (w && w.x * sum.ux + w.y * sum.uy > SAME_WAY * l) { way.delete(q); run.push({ p: q, u: w }); }
      }
    }
    const n = points.length, l = Math.hypot(sum.ux, sum.uy);
    ends.push({ x: sum.x / n, y: sum.y / n, ux: sum.ux / l, uy: sum.uy / l, points });
  }
  return ends;
}

/** The convex hull of points (Andrew's monotone chain), its inside on the left of each side. @param {Vec[]} points @returns {Vec[]} */
function hullOf(points) {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (/** @type {Vec[]} */ list) => {
    /** @type {Vec[]} */
    const h = [];
    for (const p of list) {
      while (h.length > 1 && leftOf(h[h.length - 2], h[h.length - 1], p) <= 0) h.pop();
      h.push(p);
    }
    return h.slice(0, -1);
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

/** Twice the area of the triangle a, b, p: above 0 where p is left of the way from a to b. @param {Vec} a @param {Vec} b @param {Vec} p */
const leftOf = (a, b, p) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);

/** Set the pixels of a mask in or on a hull. @param {Uint8Array} mask @param {number} width @param {Vec[]} hull */
function fillHull(mask, width, hull) {
  const xs = hull.map((p) => p.x), ys = hull.map((p) => p.y);
  for (let y = Math.min(...ys); y <= Math.max(...ys); y++) for (let x = Math.min(...xs); x <= Math.max(...xs); x++) {
    if (hull.every((a, i) => leftOf(a, hull[(i + 1) % hull.length], { x, y }) >= 0)) mask[y * width + x] = 1;
  }
}

/** Quarter-pixel bins for the projections across the lines. */
const BINS_PER_PX = 4;
/** The search round directionOf's angle: ±10° in steps of 0.5°. */
const SEARCH = 10, SEARCH_STEP = 0.5;
/** Envelope pixels per bin below which an offset is the envelope's edge, not a line or a gap. */
const EDGE_SHARE = 0.1;
/** At most this many envelope pixels are projected per angle; a larger image is sampled on a stride. */
const MAX_PROJECTED = 120000;

/**
 * The share of the envelope that is ink at each offset across lines running at `angle` (image
 * degrees, y down): each pixel's square spread evenly over the quarter-pixel bins its projection
 * covers, for the ink and the envelope alike, then ink over envelope where the envelope is not
 * its own thin edge (NaN there). A fill's lines make this a square wave of the pitch.
 * @param {ArrayLike<number>} xs @param {ArrayLike<number>} ys @param {Uint8Array} inkAt envelope samples' ink, 0 or 1 @param {number} angle
 */
function profileAt(xs, ys, inkAt, angle) {
  const t = (angle * Math.PI) / 180;
  const nx = -Math.sin(t), ny = Math.cos(t);
  const half = (Math.abs(nx) + Math.abs(ny)) / 2;
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < xs.length; i++) { const o = (xs[i] + 0.5) * nx + (ys[i] + 0.5) * ny; if (o < lo) lo = o; if (o > hi) hi = o; }
  const origin = lo - half - 1;
  const size = Math.ceil((hi + half + 1 - origin) * BINS_PER_PX) + 1;
  const ink = new Float64Array(size), env = new Float64Array(size);
  const span = 2 * half * BINS_PER_PX;
  for (let i = 0; i < xs.length; i++) {
    const a = ((xs[i] + 0.5) * nx + (ys[i] + 0.5) * ny - half - origin) * BINS_PER_PX, b = a + span;
    const k = inkAt[i];
    for (let bin = Math.floor(a); bin < b; bin++) {
      const share = (Math.min(b, bin + 1) - Math.max(a, bin)) / span;
      env[bin] += share;
      if (k) ink[bin] += share;
    }
  }
  let most = 0;
  for (let i = 0; i < size; i++) if (env[i] > most) most = env[i];
  const ratio = new Float64Array(size);
  for (let i = 0; i < size; i++) ratio[i] = env[i] >= EDGE_SHARE * most ? ink[i] / env[i] : NaN;
  return ratio;
}

/** Variance of a profile's readable bins. @param {Float64Array} p */
function varianceOf(p) {
  let n = 0, sum = 0, sq = 0;
  for (const v of p) if (v === v) { n++; sum += v; sq += v * v; }
  return n ? sq / n - (sum / n) ** 2 : 0;
}

/**
 * The lines measured across them (issue #499): the angle refined round directionOf's estimate,
 * keeping the projection whose profile varies most (the lines line up with the bins, so the
 * profile is sharpest), then the pitch by autocorrelation of that profile and the weight from
 * its runs of ink. The profile is ink over envelope at each offset, so the envelope's own shape
 * (an O wider at its middle) does not add to the variance.
 * @param {Uint8Array} mask @param {Uint8Array} envelope @param {number} width @param {number} height @param {number} estimate image degrees
 * @returns {{ angle: number, fontAngle: number, pitch: number, weight: number } | null}
 */
function acrossLines(mask, envelope, width, height, estimate) {
  let count = 0;
  for (let p = 0; p < envelope.length; p++) if (envelope[p]) count++;
  if (count < 64) return null;
  // A large envelope is sampled one pixel per stride × stride block, at a place in the block that
  // moves from block to block (a fixed hash), so the samples do not line up with lines that run
  // along the rows or columns: one fixed pixel per block aliased with them, and their weight snapped
  // to a multiple of the stride (review of #499 PR C). Each sample is projected as its own pixel,
  // not spread over the block, which blurred the profile by the stride and read lines heavy.
  const stride = Math.max(1, Math.ceil(Math.sqrt(count / MAX_PROJECTED)));
  const xs = [], ys = [], ink = [];
  for (let y = 0; y < height; y += stride) for (let x = 0; x < width; x += stride) {
    const h = stride === 1 ? 0 : Math.imul((x / stride) ^ Math.imul(y / stride, 0x9e3779b1), 0x85ebca6b) >>> 0;
    const px = Math.min(width - 1, x + (h % stride)), py = Math.min(height - 1, y + ((h >>> 16) % stride));
    const p = py * width + px;
    if (envelope[p]) { xs.push(px); ys.push(py); ink.push(mask[p]); }
  }
  const sx = Float64Array.from(xs), sy = Float64Array.from(ys), K = Uint8Array.from(ink);
  const variances = [];
  for (let k = -SEARCH / SEARCH_STEP; k <= SEARCH / SEARCH_STEP; k++) variances.push(varianceOf(profileAt(sx, sy, K, estimate + k * SEARCH_STEP)));
  let best = 0;
  for (let i = 1; i < variances.length; i++) if (variances[i] > variances[best]) best = i;
  // Between the steps: the peak of the parabola through the best and its neighbours.
  let shift = 0;
  if (best > 0 && best < variances.length - 1) {
    const a = variances[best - 1], b = variances[best], c = variances[best + 1], den = a - 2 * b + c;
    if (den < 0) shift = Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den));
  }
  const angle = estimate + (best - SEARCH / SEARCH_STEP + shift) * SEARCH_STEP;
  const profile = profileAt(sx, sy, K, angle);
  const pitch = periodOf(profile);
  if (pitch == null) return null;
  const weight = inkRunOf(profile, pitch);
  if (weight == null) return null;
  const image = ((angle % 180) + 180) % 180;
  // Rounded, then taken mod 180 again, so 179.96 reads 0, not 180.
  return { angle: round1(image) % 180, fontAngle: round1((180 - image) % 180) % 180, pitch: round2(pitch), weight: round2(weight) };
}

/**
 * The period of a profile in pixels: the first peak of its autocorrelation after it first falls
 * below zero, placed between bins by a parabola, then read again from the furthest peak at a
 * whole number of periods that still stands out, which divides the error of one bin by that number.
 * @param {Float64Array} profile @returns {number | null}
 */
function periodOf(profile) {
  let n = 0, sum = 0;
  for (const v of profile) if (v === v) { n++; sum += v; }
  if (n < 8 * BINS_PER_PX) return null;
  const mean = sum / n;
  const r = Float64Array.from(profile, (v) => (v === v ? v - mean : 0));
  const most = Math.floor(r.length / 2);
  const ac = new Float64Array(most + 1);
  for (let lag = 0; lag <= most; lag++) { let s = 0; for (let i = 0; i + lag < r.length; i++) s += r[i] * r[i + lag]; ac[lag] = s; }
  if (!(ac[0] > 0)) return null;
  let lag = 1;
  while (lag < most && ac[lag] > 0) lag++;
  /** The highest bin of the autocorrelation in [from, to), placed between bins. */
  const peak = (/** @type {number} */ from, /** @type {number} */ to) => {
    let at = -1;
    for (let i = Math.max(1, from); i < Math.min(most, to); i++) if (at < 0 || ac[i] > ac[at]) at = i;
    if (at < 1) return null;
    const a = ac[at - 1], b = ac[at], c = ac[at + 1] ?? b, den = a - 2 * b + c;
    return { at: at + (den < 0 ? (0.5 * (a - c)) / den : 0), height: b };
  };
  // The first peak: the highest bin before the correlation falls below zero again.
  let end = lag;
  while (end < most && ac[end] <= 0) end++;
  let stop = end;
  while (stop < most && ac[stop] > 0) stop++;
  const first = peak(end, stop);
  if (!first || first.height < 0.2 * ac[0]) return null;
  let period = first.at;
  for (let k = 2; k * first.at < most; k++) {
    const next = peak(Math.floor(k * period - period / 4), Math.ceil(k * period + period / 4));
    if (!next || next.height < 0.5 * first.height) break;
    period = next.at / k;
  }
  return period / BINS_PER_PX;
}

/**
 * The lines' weight in pixels: the median length of the profile's runs at or above half its
 * swing, counting only runs with readable bins on both sides and no longer than a pitch.
 * @param {Float64Array} profile @param {number} pitch pixels @returns {number | null}
 */
function inkRunOf(profile, pitch) {
  const values = [...profile].filter((v) => v === v).sort((a, b) => a - b);
  if (!values.length) return null;
  const low = values[Math.floor(0.1 * (values.length - 1))], high = values[Math.floor(0.9 * (values.length - 1))];
  const half = (low + high) / 2;
  /** @type {number[]} */
  const runs = [];
  let start = -1, open = false;
  for (let i = 0; i < profile.length; i++) {
    const v = profile[i];
    if (v !== v) { start = -1; open = false; continue; }
    const on = v >= half;
    // A run counts only when the bin before it is readable, so its start is a real crossing.
    if (on && !open) { open = true; start = i > 0 && profile[i - 1] === profile[i - 1] ? i : -1; }
    if (!on && open) {
      open = false;
      if (start >= 0) {
        // The run's ends placed where the profile crosses half, between bins.
        const a = start - (profile[start] - half) / (profile[start] - profile[start - 1]);
        const b = i - 1 + (profile[i - 1] - half) / (profile[i - 1] - profile[i]);
        const len = (b - a) / BINS_PER_PX;
        if (len < pitch) runs.push(len);
      }
    }
  }
  if (!runs.length) return null;
  runs.sort((a, b) => a - b);
  return runs[runs.length >> 1];
}

const round1 = (/** @type {number} */ v) => Math.round(v * 10) / 10;
const round2 = (/** @type {number} */ v) => Math.round(v * 100) / 100;
