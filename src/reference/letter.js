// One letter of a reference, measured as a type designer reads it (docs/design/reference-images.md,
// item 10, "Letter"): its height and width, the stems it stands on, the bars that cross it and how
// far each bar runs past its stems (the spur), and whether it is round. Lengths are in pens (the
// median of the letter's stems, or a pen pooled over the piece), and in font units too when the image is
// calibrated; positions are shares of the height. Multiply by the spec's stem to get a spec value.
// Pure functions over the reference's ink mask in a pixel box.

import { maskBounds } from './bitmap.js';
import { strokeWidths, quantile } from './brief.js';
import { strokesOf } from './diagonals.js';
/** @import { PixelBox } from './bitmap.js' */

/** Runs of ink along a row (dx = 1) or a column, as [start, end) pixel pairs. */
function runs(/** @type {Uint8Array} */ mask, /** @type {number} */ width, /** @type {number} */ fixed, /** @type {number} */ a0, /** @type {number} */ a1, /** @type {boolean} */ row) {
  /** @type {[number, number][]} */
  const out = [];
  let s = -1;
  for (let a = a0; a <= a1; a++) {
    const on = a < a1 && (row ? mask[fixed * width + a] : mask[a * width + fixed]);
    if (on && s < 0) s = a;
    if (!on && s >= 0) { out.push([s, a]); s = -1; }
  }
  return out;
}

/** The most common value of a list of numbers (ties go to the first seen). */
function mode(/** @type {number[]} */ v) {
  const n = new Map();
  for (const x of v) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/**
 * Measure one letter in a pixel box. Lengths come back in the pen (the median width of its stems, or of stems and bars; see below), the
 * unit a lettering system is built in, and in font units when scale is given.
 * @param {Uint8Array} mask the ink, whole image
 * @param {number} width @param {number} height the image's size in pixels
 * @param {PixelBox} box the letter's region; ink outside it is not counted
 * @param {number | null} [scale] font units per pixel, when the image is calibrated
 * @param {number | null} [penPx] the pen in pixels, pooled over the whole piece; by default the median of the letter's own stems, or of its stems and bars when it has one stem or none,
 *   which at a 6 px pen can be a pixel off for one letter
 */
export function measureLetter(mask, width, height, box, scale = null, penPx = null) {
  const ink = maskBounds(mask, width, box);
  if (!ink) throw new Error('no ink in the region; check the region, or pass invert when the marks are light on dark');
  const W = ink.x1 - ink.x0, H = ink.y1 - ink.y0;
  /** @type {number | null} */
  let pen = penPx;
  const r2 = (/** @type {number} */ v) => Math.round(v * 100) / 100;
  /** A length in pixels as { pen, units? }: pens to two places, units rounded. */
  const len = (/** @type {number} */ px) => ({ pens: pen ? r2(px / pen) : null, ...(scale ? { units: Math.round(px * scale) } : {}) });
  const share = (/** @type {number} */ px) => Math.round((px / H) * 1000) / 1000;

  // Stems: the vertical strokes a row through the letter crosses. Rows from a quarter to three
  // quarters of the height, skipping rows a bar fills.
  const rows = [];
  for (let y = ink.y0 + Math.floor(H * 0.25); y < ink.y0 + Math.ceil(H * 0.75); y++) rows.push({ y, r: runs(mask, width, y, ink.x0, ink.x1, true).filter(([a, b]) => b - a >= 2) });
  // The most runs that a quarter of the rows show: a diagonal touches its stems near the ends (N's
  // middle rows show three runs, its outer ones two), so the most common count can undercount.
  const counts = rows.map((x) => x.r.length).filter((n) => n > 0);
  const straight = strokesOf(mask, width, ink);
  let count = Math.max(0, ...[...new Set(counts)].filter((n) => counts.filter((c) => c === n).length >= rows.length / 4)) || (mode(counts) ?? 0);
  const stemRows = rows.filter((x) => x.r.length === count);
  let stemPx = Array.from({ length: count }, (_, i) => ({ x0: quantile(stemRows.map((x) => x.r[i][0]), 0.5), x1: quantile(stemRows.map((x) => x.r[i][1]), 0.5) }));
  // Diagonals that are stems leaning: when every diagonal's centre line stays inside one of the
  // row-run stems over the middle half of the height, and the diagonals are a strict minority of the
  // row-run stems, the letter stands on its row-run stems and one of them leans a little. A strict
  // minority, not just "some row-run stem holds no diagonal": that also holds when the edge reader
  // misses a leg, and a diagonal under about 16 degrees stays inside its own run, so a condensed V,
  // A or W read as stems (#455, Fable's PR review). And the row-run stems stand apart in most of the
  // rows: an m's do, while an N's diagonal shows as a third run in under half of them, so an N 3.35
  // to 3.8 pens wide near upright, whose diagonal stays inside that run, read three stems (#455,
  // Fable's second review). A brush stem sheared upright
  // can lean past 8 degrees within its own width (the m of Happy's "me" at a slant of 18.1 read one
  // -8.1 degree diagonal and lost its three stems, #455). A V's or a W's diagonals each fill a row
  // run of their own, and an N's crosses from one stem to the other, so those still read as diagonals.
  const yTop = rows[0]?.y ?? ink.y0, yBottom = rows[rows.length - 1]?.y ?? ink.y1 - 1;
  const centre = (/** @type {typeof straight.diagonals[number]} */ d, /** @type {number} */ y) => (d.left.a + d.right.a) / 2 + ((d.left.b + d.right.b) / 2) * (y + 0.5);
  const holder = (/** @type {typeof straight.diagonals[number]} */ d) => stemPx.findIndex((st) => [yTop, yBottom].every((y) => centre(d, y) >= st.x0 && centre(d, y) <= st.x1));
  const held = straight.diagonals.map(holder);
  const leaningStems = held.length > 0 && held.every((i) => i >= 0) && held.length * 2 < stemPx.length && stemRows.length * 2 > rows.length;
  const slanted = leaningStems ? [] : straight.diagonals;
  // A letter with diagonals (N, V, W, Z) counts only its upright stems: a diagonal shows as one more
  // run in some rows and merges with a stem in others, so counting runs would take it for a stem.
  if (slanted.length) { stemPx = straight.stems; count = stemPx.length; }
  /** Whether a pixel lies on a diagonal, give or take a pixel. */
  const onDiagonal = (/** @type {number} */ x, /** @type {number} */ y) => slanted.some((d) => x >= d.left.a + d.left.b * (y + 0.5) - 1 && x <= d.right.a + d.right.b * (y + 0.5) + 1);

  // Bars: horizontal strokes, read down the middle of each counter, or just past the stem when the
  // letter has one (E's arms, F's, L's foot). A run is a bar when the row through its middle runs
  // on at least twice its thickness. A column run under 2 px is dropped, as rows drop theirs: a
  // dry-brush speck in a counter is not a bar (#454). That is a noise floor, not a size test: a
  // whisker 2 px tall and 4 wide still reads as a bar.
  const cols = count >= 2
    ? stemPx.slice(1).map((st, i) => Math.round((stemPx[i].x1 + st.x0) / 2))
    : [count === 1 ? Math.min(ink.x1 - 1, Math.round(stemPx[0].x1) + 1) : Math.round(ink.x0 + W / 2)];
  /** @type {{ row: number, y: number, thickness: number, x0: number, x1: number }[]} */
  const barsPx = [];
  for (const cx of cols) {
    for (const [a, b] of runs(mask, width, cx, ink.y0, ink.y1, false).filter(([a, b]) => b - a >= 2)) {
      const mid = Math.floor((a + b) / 2);
      const across = runs(mask, width, mid, ink.x0, ink.x1, true).find(([s, e]) => s <= cx && e > cx);
      if (!across || across[1] - across[0] < 2 * (b - a)) continue;
      if (onDiagonal(cx, mid)) continue;
      if (barsPx.some((q) => Math.abs(q.row - mid) <= 1)) continue;
      barsPx.push({ row: mid, y: (a + b) / 2, thickness: b - a, x0: across[0], x1: across[1] });
    }
  }
  barsPx.sort((p, q) => q.y - p.y);
  // The pen, counted in whole pixels along a row or a column. With two or more stems, the median of
  // the stems alone: an N's diagonal reads as a wide bar down its counter and as one wide run among
  // its stems, so a median over stems still lands on a stem. With one stem or none, the median of
  // stems and bars together: a Z's only "stem" is its diagonal's run, and its bars are the pen; an
  // E's stem and arms agree either way. The distance transform's ridge reads an even width a pixel
  // thin, so it is the last fallback.
  if (pen === null) {
    const stemW = stemPx.map((st) => st.x1 - st.x0), barW = barsPx.map((b) => b.thickness);
    const direct = stemW.length >= 2 ? stemW : [...stemW, ...barW, ...slanted.map((d) => d.width)];
    const sw = direct.length ? direct : strokeWidths(mask, width, height, ink, 1, { floor: 1 });
    pen = sw.length ? quantile(sw, 0.5) : null;
  }
  const stems = stemPx.map((st) => ({ at: share(st.x0 - ink.x0), width: len(st.x1 - st.x0) }));
  const counters = stemPx.slice(1).map((st, i) => len(st.x0 - stemPx[i].x1));
  const first = stemPx[0], last = stemPx[stemPx.length - 1];
  const bars = barsPx.map((b) => ({
    at: share(ink.y1 - b.y), thickness: len(b.thickness), length: len(b.x1 - b.x0),
    ...(first && count >= 2 ? { spur: [len(Math.max(0, first.x0 - b.x0)), len(Math.max(0, b.x1 - last.x1))] } : {}),
    ...(first && count === 1 ? { reach: len(b.x1 - first.x1) } : {}),
  }));

  // How much of its box the ink's outer shape fills. A circle's disc fills π/4 of its square.
  let outer = 0;
  for (let y = ink.y0; y < ink.y1; y++) {
    const r = runs(mask, width, y, ink.x0, ink.x1, true);
    if (r.length) outer += r[r.length - 1][1] - r[0][0];
  }
  const fill = outer / (W * H);
  const aspect = W / H;
  // Round: the outer shape fills about π/4 of its box, with two sides and a top and bottom, nothing between.
  const round = !slanted.length && fill < 0.86 && fill > 0.7 && count === 2 && barsPx.length === 2 && share(ink.y1 - barsPx[0].y) < 0.15 && share(ink.y1 - barsPx[1].y) > 0.85 ? (Math.abs(aspect - 1) <= 0.08 ? 'circle' : 'oval') : null;
  return {
    pen: pen === null ? null : { pixels: r2(pen), ...(scale ? { units: Math.round(pen * scale) } : {}) },
    height: len(H), width: len(W), widthToHeight: r2(aspect),
    ...(round ? { sides: stems.map((x) => x.width), counter: counters[0] } : { stems, counters, bars }), round,
    // Diagonals, left to right: lean in degrees from upright (positive leans right going up; it is
    // reported, not scored, as the line's angle follows its height), width square to the stroke,
    // and travel, how far it moves across over the letter's height.
    ...(slanted.length ? { diagonals: slanted.map((d) => ({ lean: d.lean, width: len(d.width), travel: len(d.travel) })) } : {}),
    box: [ink.x0, ink.y0, ink.x1, ink.y1],
    // The lean of every straight stroke read, upright stems as 0: what a piece's slant is read from.
    leans: [...straight.stems.map(() => 0), ...straight.between, ...straight.diagonals.map((d) => d.lean)],
    ...(straight.slant !== null ? { slant: straight.slant, warning: `the strokes lean about ${Math.abs(straight.slant)}° to the ${straight.slant > 0 ? 'right' : 'left'}, so the piece looks slanted; stems and diagonals are read on upright letters only, so deslant it first` } : {}),
  };
}

/** A measured letter's numbers, flattened to name: value in pens (and shares of the height), for scoring one measurement against another. */
export function letterFacets(/** @type {ReturnType<typeof measureLetter>} */ m) {
  /** @typedef {{ pens: number | null }} Pens */
  const r = /** @type {{ sides?: Pens[], counter?: Pens, stems?: { width: Pens }[], counters?: Pens[], bars?: { at: number, length: Pens, thickness: Pens, spur?: Pens[], reach?: Pens }[], diagonals?: { width: Pens, travel: Pens }[] }} */ (m);
  /** @type {Record<string, number>} */
  const f = { height: m.height.pens ?? NaN, width: m.width.pens ?? NaN };
  if (m.round) {
    // A round's width grows with the line's height, so it is scored as a proportion instead.
    delete f.width;
    f['width to height'] = m.widthToHeight;
    (r.sides ?? []).forEach((s, i) => { f[`side ${i + 1}`] = s.pens ?? NaN; });
    if (r.counter) f.counter = r.counter.pens ?? NaN;
    return f;
  }
  (r.stems ?? []).forEach((s, i) => { f[`stem ${i + 1}`] = s.width.pens ?? NaN; });
  (r.counters ?? []).forEach((c, i) => { f[`counter ${i + 1}`] = c.pens ?? NaN; });
  (r.bars ?? []).forEach((b, i) => {
    f[`bar ${i + 1} height`] = b.at;
    f[`bar ${i + 1} length`] = b.length.pens ?? NaN;
    f[`bar ${i + 1} thickness`] = b.thickness.pens ?? NaN;
    if (b.spur) { f[`bar ${i + 1} spur left`] = b.spur[0].pens ?? NaN; f[`bar ${i + 1} spur right`] = b.spur[1].pens ?? NaN; }
    if (b.reach) f[`bar ${i + 1} reach`] = b.reach.pens ?? NaN;
  });
  (r.diagonals ?? []).forEach((d, i) => { f[`diagonal ${i + 1} width`] = d.width.pens ?? NaN; f[`diagonal ${i + 1} travel`] = d.travel.pens ?? NaN; });
  return f;
}

/** How far a facet may be off before it counts against the drawing: shares of the height and lengths in pens. */
const TOLERANCE = { share: 0.03, pens: 0.25 };
/** The tolerance of one facet by its name: a bar's height is a share of the letter's, the rest are pens. */
export function facetTolerance(/** @type {string} */ facet) { return / height$/.test(facet) ? TOLERANCE.share : TOLERANCE.pens; }
/** Facets that depend on the line the letter was set in, not on the system: left out of the score. */
const PER_LINE = new Set(['height']);

/**
 * Score a drawn letter against the reference's: each facet both have, its difference and whether it
 * is within tolerance, and the mean error in tolerances (0 is a perfect match; under 1 is within).
 * @param {Record<string, number>} drawn @param {Record<string, number>} piece facets from letterFacets
 */
export function scoreLetter(drawn, piece) {
  const rows = [];
  for (const [k, want] of Object.entries(piece)) {
    if (PER_LINE.has(k) || !(k in drawn) || !Number.isFinite(want) || !Number.isFinite(drawn[k])) continue;
    const tol = facetTolerance(k);
    const off = Math.round((drawn[k] - want) * 100) / 100;
    rows.push({ facet: k, piece: want, drawn: drawn[k], off, within: Math.abs(off) <= tol, error: Math.abs(off) / tol });
  }
  const missing = Object.keys(piece).filter((k) => !PER_LINE.has(k) && !(k in drawn));
  const extra = Object.keys(drawn).filter((k) => !PER_LINE.has(k) && !(k in piece));
  const error = rows.length ? Math.round((rows.reduce((n, r) => n + Math.min(r.error, 4), 0) / rows.length) * 100) / 100 : null;
  return { error, matched: rows.filter((r) => r.within).length, scored: rows.length, rows, missing, extra };
}
