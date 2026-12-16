// Straight strokes of one letter, upright and slanted (docs/design/reference-images.md, item 10,
// "Letter"): the diagonals of N, V, W and Z, and the upright stems beside them, read from the edges
// of a letter's ink mask so `reference letter` can score them. Only an upright letter is read: a
// slanted piece's stems lean too, so deslant it first.
//
// Every edge between paper and ink in the middle half of the letter's height votes for the straight
// lines it could lie on (a Hough transform over leans from -60° to 60°). A line is kept when enough
// rows put an edge on it, when it never runs out into paper while it lasts (a curve's tangent
// does), and when the edge it follows does not bend. A left edge and a right edge that run parallel,
// with ink between, make one stroke: upright when it leans under 2°, a diagonal at 8° or more.
// Because each edge is read on its own, a diagonal that merges with its stems near the ends, or a
// narrow N whose middle rows never show the diagonal apart, still gives its lean and width.
/** @import { PixelBox } from './bitmap.js' */

/** The least lean, in degrees from upright, that counts as a diagonal; an upright stem leans under UPRIGHT. */
const MIN_LEAN = 8, UPRIGHT = 2;

/**
 * @typedef {{ x0: number, x1: number }} Span  an upright stem's columns at mid-height, [x0, x1)
 * @typedef {{ lean: number, width: number, travel: number, x: number, left: Line, right: Line }} DiagonalPx
 *   lean: degrees from upright, positive when the top is to the right; width: square to the stroke,
 *   in pixels; travel: how far it moves across over the letter's height, in pixels; x: its centre at
 *   mid-height; left and right: its edges, as lines x = a + b*y in image pixels
 * @typedef {{ a: number, b: number, lean: number, side: 'left' | 'right' }} Line
 */

/** A least-squares line x = a + b*y through points [y, x]. */
function fitLine(/** @type {[number, number][]} */ pts) {
  const n = pts.length;
  const my = pts.reduce((s, p) => s + p[0], 0) / n, mx = pts.reduce((s, p) => s + p[1], 0) / n;
  let syy = 0, sxy = 0;
  for (const [y, x] of pts) { syy += (y - my) ** 2; sxy += (y - my) * (x - mx); }
  const b = syy ? sxy / syy : 0;
  return { a: mx - b * my, b };
}

/** How far a list of points [y, x] bows away from a straight line, in pixels: the sagitta of a quadratic fitted through them. */
function bow(/** @type {[number, number][]} */ pts) {
  const n = pts.length;
  if (n < 5) return 0;
  const my = pts.reduce((s, p) => s + p[0], 0) / n;
  // Least squares on x = a + b*t + c*t^2, t = y - my, by the normal equations.
  let s0 = n, s1 = 0, s2 = 0, s3 = 0, s4 = 0, t0 = 0, t1 = 0, t2 = 0;
  for (const [y, x] of pts) { const t = y - my; s1 += t; s2 += t * t; s3 += t ** 3; s4 += t ** 4; t0 += x; t1 += x * t; t2 += x * t * t; }
  const det = (/** @type {number[][]} */ m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const A = [[s0, s1, s2], [s1, s2, s3], [s2, s3, s4]];
  const D = det(A);
  if (!D) return 0;
  const c = det([[s0, s1, t0], [s1, s2, t1], [s2, s3, t2]]) / D;
  const half = (Math.max(...pts.map((p) => p[0])) - Math.min(...pts.map((p) => p[0]))) / 2;
  return Math.abs(c) * half * half;
}

/**
 * The straight strokes of a letter in pixels: upright stems left to right, and diagonals left to
 * right by their centre at mid-height. A letter with no diagonal gives diagonals: [], and its
 * stems are best read the usual way (letter.js); these stems are for letters that have diagonals.
 * @param {Uint8Array} mask @param {number} width @param {PixelBox} ink
 * @returns {{ stems: Span[], diagonals: DiagonalPx[], slant: number | null, between: number[] }} slant: the lean, in degrees, when the strokes say the piece is slanted; between: the leans of strokes between upright and diagonal
 */
export function strokesOf(mask, width, ink) {
  const H = ink.y1 - ink.y0, y0 = ink.y0 + Math.floor(H * 0.25), y1 = ink.y0 + Math.ceil(H * 0.75);
  const band = y1 - y0, ym = ink.y0 + H / 2;
  const at = (/** @type {number} */ x, /** @type {number} */ y) => x >= ink.x0 && x < ink.x1 && mask[y * width + x] === 1;
  // Edges in each row, as the x of the boundary between a paper pixel and an ink pixel.
  /** @type {{ left: number[], right: number[] }[]} */
  const rows = [];
  for (let y = y0; y < y1; y++) {
    const left = [], right = [];
    for (let x = ink.x0; x <= ink.x1; x++) {
      const was = at(x - 1, y), now = at(x, y);
      if (now && !was) left.push(x);
      if (was && !now) right.push(x);
    }
    rows.push({ left, right });
  }
  /** @type {Line[]} */
  const lines = [];
  for (const side of /** @type {const} */ (['left', 'right'])) lines.push(...edgeLines(rows, side, y0, ym, band, at));
  const leanOf = (/** @type {Line} */ l) => l.lean;
  const xAt = (/** @type {Line} */ l, /** @type {number} */ y) => l.a + l.b * y;
  // Pair each left edge with the nearest right edge to its right that runs parallel to it, with ink between.
  /** @type {{ L: Line, R: Line }[]} */
  const strokes = [];
  const lefts = lines.filter((l) => l.side === 'left').sort((p, q) => xAt(p, ym) - xAt(q, ym));
  const rights = lines.filter((l) => l.side === 'right');
  for (const L of lefts) {
    const R = rights
      .filter((r) => Math.abs(leanOf(r) - leanOf(L)) <= 4 && xAt(r, ym) - xAt(L, ym) >= 2)
      .filter((r) => {
        // Ink all the way across the pair on most of the band's rows: an O's outer left and right
        // edges run parallel too, with its counter between them.
        let full = 0;
        for (let y = y0; y < y1; y++) {
          const a = Math.ceil(xAt(L, y + 0.5) - 0.5), b = Math.floor(xAt(r, y + 0.5) - 0.5);
          let on = 0;
          for (let x = a; x <= b; x++) on += at(x, y) ? 1 : 0;
          if (b < a || on >= 0.9 * (b - a + 1)) full++;
        }
        return full >= 0.8 * band;
      })
      .sort((p, q) => xAt(p, ym) - xAt(q, ym))[0];
    if (R && !strokes.some((s) => s.R === R)) strokes.push({ L, R });
  }
  // A stroke is at least half as wide, across, as the letter's runs usually are: an S's spine, where
  // its two rounds meet at a tangent, is a straight sliver a pen thin only at 6 or 7 px a pen.
  const widths = rows.flatMap((r) => r.left.map((x, i) => (r.right[i] ?? x) - x)).filter((w) => w > 0).sort((p, q) => p - q);
  const usual = widths.length ? widths[Math.floor(widths.length / 2)] : 0;
  /** @type {Span[]} */
  const stems = [];
  /** @type {DiagonalPx[]} */
  const diagonals = [];
  /** Leans of strokes between upright and diagonal: a slanted piece's stems. @type {number[]} */
  const between = [];
  for (const { L, R } of strokes) {
    const b = (L.b + R.b) / 2, lean = -Math.atan(b) * 180 / Math.PI;
    if (Math.abs(lean) < UPRIGHT) stems.push({ x0: xAt(L, ym), x1: xAt(R, ym) });
    else if (Math.abs(lean) < MIN_LEAN) between.push(Math.round(lean * 10) / 10);
    // and no wider than a stroke can be: a filled dot or disc has parallel outer edges too.
    else if (Math.abs(lean) >= MIN_LEAN && xAt(R, ym) - xAt(L, ym) >= 0.5 * usual && xAt(R, ym) - xAt(L, ym) <= 0.45 * H) {
      const horizontal = xAt(R, ym) - xAt(L, ym);
      diagonals.push({ lean: Math.round(lean * 10) / 10, width: horizontal * Math.cos(Math.atan(b)), travel: Math.abs(b) * H, x: (xAt(L, ym) + xAt(R, ym)) / 2, left: L, right: R });
    }
  }
  diagonals.sort((p, q) => p.x - q.x);
  // A slanted piece: strokes that lean but too little for a diagonal, or no upright stem and every
  // diagonal leaning the same way by about the same angle (an H sheared 12° reads as two diagonals).
  const same = !stems.length && diagonals.length >= 2 && diagonals.every((d) => Math.sign(d.lean) === Math.sign(diagonals[0].lean) && Math.abs(d.lean - diagonals[0].lean) <= 3);
  const slant = between.length ? between[0] : same ? diagonals[0].lean : null;
  return { stems: stems.sort((p, q) => p.x0 - q.x0), diagonals, slant, between };
}

/**
 * Straight lines along one kind of edge (paper on the left of ink, or on the right), found by voting
 * and kept only when they hold up row by row.
 * @param {{ left: number[], right: number[] }[]} rows @param {'left' | 'right'} side
 * @param {number} y0 the band's first row @param {number} ym mid-height @param {number} band rows in the band
 * @param {(x: number, y: number) => boolean} at
 * @returns {Line[]}
 */
function edgeLines(rows, side, y0, ym, band, at) {
  const LEANS = [];
  for (let d = -60; d <= 60; d++) LEANS.push(d);
  // votes[lean][bin]: how many edges lie within a pixel of the line through x = bin at mid-height.
  let minX = Infinity, maxX = -Infinity;
  for (const r of rows) for (const x of r[side]) { if (x < minX) minX = x; if (x > maxX) maxX = x; }
  if (minX === Infinity) return [];
  const pad = Math.ceil(Math.tan(60 * Math.PI / 180) * band) + 2, off = Math.floor(minX) - pad, nb = Math.ceil(maxX) + pad - off + 1;
  const votes = LEANS.map(() => new Float32Array(nb));
  LEANS.forEach((d, i) => {
    const t = Math.tan(d * Math.PI / 180);
    rows.forEach((r, j) => {
      const y = y0 + j + 0.5;
      // x(y) = xm - (y - ym) * tan(lean); a row's edge votes for the xm it implies.
      for (const x of r[side]) { const bin = Math.round(x + (y - ym) * t) - off; if (bin >= 0 && bin < nb) votes[i][bin] += 1; }
    });
  });
  /** @type {{ i: number, bin: number, v: number }[]} */
  const peaks = [];
  for (let i = 0; i < LEANS.length; i++) {
    for (let bin = 1; bin < nb - 1; bin++) {
      const v = votes[i][bin - 1] + votes[i][bin] + votes[i][bin + 1];
      if (v >= 0.3 * band) peaks.push({ i, bin, v });
    }
  }
  peaks.sort((p, q) => q.v - p.v);
  /** @type {Line[]} */
  const out = [];
  /** @type {{ i: number, bin: number }[]} */
  const taken = [];
  for (const p of peaks) {
    if (taken.some((q) => Math.abs(q.i - p.i) <= 4 && Math.abs(q.bin - p.bin) <= 3)) continue;
    taken.push(p);
    const t = Math.tan(LEANS[p.i] * Math.PI / 180), xm = p.bin + off;
    let line = { a: xm + ym * t, b: -t }, held = true;
    // Refine twice on the nearest edge in each row within a pixel and a half of the line.
    for (let pass = 0; pass < 2; pass++) {
      /** @type {[number, number][]} */
      const pts = [];
      rows.forEach((r, j) => {
        const y = y0 + j + 0.5, want = line.a + line.b * y;
        const near = r[side].filter((x) => Math.abs(x - want) <= 1.5).sort((u, w) => Math.abs(u - want) - Math.abs(w - want))[0];
        if (near !== undefined) pts.push([y, near]);
      });
      // Only the longest unbroken stretch of rows: a line that joins a diagonal's edge to a stem's
      // edge further down touches both, with a gap between.
      const kept = longestStretch(pts);
      if (kept.length < 0.3 * band) { held = false; break; }
      line = fitLine(kept);
    }
    if (!held) continue;
    const fit = line;
    // Row by row: an edge on the line, the line hidden inside ink (where strokes merge), or the
    // line out in paper. A straight edge never runs out into paper while it lasts.
    /** @type {[number, number][]} */
    const followed = [];
    let run = 0, best = 0, gap = 0, on = 0;
    rows.forEach((r, j) => {
      const y = y0 + j + 0.5, want = fit.a + fit.b * y;
      const edge = r[side].filter((x) => Math.abs(x - want) <= 1).length > 0;
      let paper = true;
      for (let x = Math.floor(want - 1.5); x <= Math.ceil(want + 1.5); x++) if (at(x, y0 + j)) paper = false;
      if (!paper) { run += 1 + gap; gap = 0; } else if (gap === 0 && run > 0) gap = 1; else { run = 0; gap = 0; }
      if (run > best) best = run;
      if (edge) on++;
      const near = r[side].filter((x) => Math.abs(x - want) <= 1.5).sort((u, w) => Math.abs(u - want) - Math.abs(w - want))[0];
      if (near !== undefined && !paper) followed.push([y, near]);
    });
    if (on < 0.3 * band || best < 0.6 * band) continue;
    // The edge it follows must not bend: a curve's tangent touches it only near one point.
    if (bow(followed) > 1) continue;
    // Two votes can settle on one edge.
    if (out.some((l) => Math.abs(l.a + l.b * ym - (fit.a + fit.b * ym)) < 1 && Math.abs(l.b - fit.b) < 0.05)) continue;
    out.push({ a: fit.a, b: fit.b, lean: -Math.atan(fit.b) * 180 / Math.PI, side });
  }
  return out;
}

/** The longest run of points [y, x] whose rows follow on with gaps of at most two rows. */
function longestStretch(/** @type {[number, number][]} */ pts) {
  /** @type {[number, number][]} */
  let best = [], cur = [];
  for (const p of pts) {
    if (cur.length && p[0] - cur[cur.length - 1][0] > 3) cur = [];
    cur.push(p);
    if (cur.length > best.length) best = cur;
  }
  return best;
}
