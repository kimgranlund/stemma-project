// IUP (interpolation of untouched points) for gvar deltas: the deltas a
// renderer infers from the points around them, and the optimiser that leaves
// out every delta it can infer within a tolerance.
//
// A port of fontTools/varLib/iup.py as it ships in fontTools 4.69.1 (MIT
// License), read 16 December 2026 from the PyPI wheel: iup_segment,
// iup_contour, iup_delta, can_iup_in_between, _iup_contour_bound_forced_set,
// _iup_contour_optimize_dp (MAX_LOOKBACK 8), iup_contour_optimize and
// iup_delta_optimize. The structure, the order of the loops and the tie-breaks
// are kept, so the kept points are the ones fontTools keeps (pinned by
// test/fixtures/export/expected-iup.json).
//
// A delta is { x, y }, or null where it is left out. coords are { x, y } per
// point; ends are the last point index of each contour, without the four
// phantom points, which count as four one-point contours (a composite's ends
// are one per component).

import { packDeltas, packPoints } from './vartables.js';

/** @typedef {{ x: number, y: number }} XY */
/** @typedef {import('./vartables.js').GlyphTuple} GlyphTuple */

const MAX_LOOKBACK = 8;

/** Python's abs(complex(x, y)): hypot. */
const dist = (x, y) => Math.hypot(x, y);
const AX = ['x', 'y'];

/** Interpolated deltas for coords between reference points 1 and 2 (iup_segment). */
function iupSegment(coords, rc1, rd1, rc2, rd2) {
  const outs = [[], []];
  for (let j = 0; j < 2; j++) {
    const a = AX[j], out = outs[j];
    let x1 = rc1[a], x2 = rc2[a], d1 = rd1[a], d2 = rd2[a];
    if (x1 === x2) {
      for (let k = 0; k < coords.length; k++) out.push(d1 === d2 ? d1 : 0);
      continue;
    }
    if (x1 > x2) { [x1, x2] = [x2, x1]; [d1, d2] = [d2, d1]; }
    const scale = (d2 - d1) / (x2 - x1);
    for (const c of coords) {
      const x = c[a];
      if (x <= x1) out.push(d1);
      else if (x >= x2) out.push(d2);
      else out.push(d1 + (x - x1) * scale);
    }
  }
  return outs[0].map((x, k) => ({ x, y: outs[1][k] }));
}

/** One contour's deltas with the missing ones interpolated (iup_contour). */
function iupContour(deltas, coords) {
  if (deltas.length !== coords.length) throw new RangeError('iup: deltas and coords differ in length');
  if (!deltas.includes(null)) return deltas;
  const n = deltas.length;
  const indices = [];
  deltas.forEach((d, i) => { if (d !== null) indices.push(i); });
  if (!indices.length) return Array.from({ length: n }, () => ({ x: 0, y: 0 }));
  const out = [];
  let start = indices[0];
  if (start !== 0) out.push(...iupSegment(coords.slice(0, start), coords[start], deltas[start], coords[indices.at(-1)], deltas[indices.at(-1)]));
  out.push(deltas[start]);
  for (const end of indices.slice(1)) {
    if (end - start > 1) out.push(...iupSegment(coords.slice(start + 1, end), coords[start], deltas[start], coords[end], deltas[end]));
    out.push(deltas[end]);
    start = end;
  }
  if (start !== n - 1) out.push(...iupSegment(coords.slice(start + 1), coords[start], deltas[start], coords[indices[0]], deltas[indices[0]]));
  return out;
}

/** Contour ranges [start, end) for a glyph: its contours, then the four phantom points. */
function contourRanges(n, ends) {
  for (let i = 0; i < ends.length; i++) if (i && ends[i] < ends[i - 1]) throw new RangeError("iup: path ends must not decrease (one last point index per path, in order; an empty path repeats the one before)");
  if (n !== (ends.length ? ends.at(-1) + 1 : 0) + 4) throw new RangeError('iup: coords must be every point of the glyph plus its four phantom points');
  const all = [...ends, n - 4, n - 3, n - 2, n - 1];
  let start = 0;
  return all.map((e) => { const r = [start, e + 1]; start = e + 1; return r; });
}

/** Every delta of a glyph, the missing ones interpolated (iup_delta). */
export function iupDelta(deltas, coords, ends) {
  return contourRanges(coords.length, ends).flatMap(([s, e]) => iupContour(deltas.slice(s, e), coords.slice(s, e)));
}

const isWhole = (v) => v === Math.floor(v);
const roundHalfUp = (v) => Math.floor(v + 0.5);
/** _iup_round_points: the same array when every value is whole, else a rounded copy. */
function roundPoints(points) {
  if (points.every((p) => isWhole(p.x) && isWhole(p.y))) return points;
  return points.map((p) => ({ x: roundHalfUp(p.x), y: roundHalfUp(p.y) }));
}

function canIupInBetween(deltas, coords, i, j, tol, rDeltas, rCoords) {
  // i is -1 when the run starts at the contour's first point: Python's index -1, the last point.
  const within = (ds, cs) => {
    const interp = iupSegment(cs.slice(i + 1, j), cs.at(i), ds.at(i), cs[j], ds[j]);
    for (let k = 0; k < interp.length; k++) {
      const d = ds[i + 1 + k];
      if (!(dist(d.x - interp[k].x, d.y - interp[k].y) <= tol)) return false;
    }
    return true;
  };
  if (!within(deltas, coords)) return false;
  return rDeltas === null ? true : within(rDeltas, rCoords);
}

/** The points no interpolation can reach within tol (_iup_contour_bound_forced_set). */
function forcedSet(deltas, coords, tol) {
  const n = deltas.length;
  const at = (i) => ((i % n) + n) % n;
  const forced = new Set();
  for (let i = n - 1; i >= 0; i--) {
    const ld = deltas[at(i - 1)], lc = coords[at(i - 1)];
    const d = deltas[i], c = coords[i];
    const nd = deltas[at(i - n + 1)], nc = coords[at(i - n + 1)];
    for (const a of AX) {
      const cj = c[a], dj = d[a], lcj = lc[a], ldj = ld[a], ncj = nc[a], ndj = nd[a];
      let c1, c2, d1, d2;
      if (lcj <= ncj) { c1 = lcj; c2 = ncj; d1 = ldj; d2 = ndj; } else { c1 = ncj; c2 = lcj; d1 = ndj; d2 = ldj; }
      let force = false;
      if (c1 === c2) {
        if (Math.abs(d1 - d2) > tol && Math.abs(dj) > tol) force = true;
      } else if (c1 <= cj && cj <= c2) {
        if (!(Math.min(d1, d2) - tol <= dj && dj <= Math.max(d1, d2) + tol)) force = true;
      } else if (d1 !== d2) {
        if (cj < c1) {
          if (Math.abs(dj) > tol && Math.abs(dj - d1) > tol && ((dj - tol < d1) !== (d1 < d2))) force = true;
        } else if (Math.abs(dj) > tol && Math.abs(dj - d2) > tol && ((d2 < dj + tol) !== (d1 < d2))) force = true;
      }
      if (force) { forced.add(i); break; }
    }
  }
  return forced;
}

/** Least-cost encodings with the last point kept (_iup_contour_optimize_dp). chain and costs are indexed from -1. */
function optimizeDP(deltas, coords, forced, tol, lookback, rDeltas, rCoords) {
  const n = deltas.length;
  lookback = Math.min(lookback ?? n, MAX_LOOKBACK);
  const costs = new Map([[-1, 0]]), chain = new Map([[-1, null]]);
  for (let i = 0; i < n; i++) {
    let best = costs.get(i - 1) + 1;
    costs.set(i, best);
    chain.set(i, i - 1);
    if (forced.has(i - 1)) continue;
    for (let j = i - 2; j > Math.max(i - lookback, -2); j--) {
      const cost = costs.get(j) + 1;
      if (cost < best && canIupInBetween(deltas, coords, j, i, tol, rDeltas, rCoords)) {
        best = cost;
        costs.set(i, cost);
        chain.set(i, j);
      }
      if (forced.has(j)) break;
    }
  }
  return { chain, costs };
}

const rot = (l, k) => { const n = l.length; k = ((k % n) + n) % n; return k ? [...l.slice(n - k), ...l.slice(0, n - k)] : l; };

const samePoint = (p, q) => p.x === q.x && p.y === q.y;

/** One contour's deltas with as many left out (null) as interpolation can restore within tol (iup_contour_optimize). */
function iupContourOptimize(deltas, coords, tol = 0) {
  const n = deltas.length;
  const negligible = (p) => (p.x === 0 && p.y === 0 && tol >= 0)
    || (dist(p.x, p.y) <= tol && (tol < 0.5 || dist(roundHalfUp(p.x), roundHalfUp(p.y)) <= tol));
  if (deltas.every(negligible)) return deltas.map(() => null);
  if (n === 1) return deltas;
  if (deltas.every((d) => samePoint(d, deltas[0]))) return [deltas[0], ...deltas.slice(1).map(() => null)];

  let rCoords = roundPoints(coords), rDeltas = roundPoints(deltas);
  if (rCoords === coords && rDeltas === deltas) rCoords = rDeltas = null;

  let forced = forcedSet(deltas, coords, tol);
  if (rDeltas !== null) for (const i of forcedSet(rDeltas, rCoords, tol)) forced.add(i);

  if (forced.size) {
    const k = n - 1 - Math.max(...forced);
    const d2 = rot(deltas, k), c2 = rot(coords, k);
    const f2 = new Set([...forced].map((v) => (v + k) % n));
    const rd2 = rDeltas && rot(rDeltas, k), rc2 = rCoords && rot(rCoords, k);
    const { chain } = optimizeDP(d2, c2, f2, tol, undefined, rd2, rc2);
    const solution = new Set();
    for (let i = n - 1; i !== null; i = chain.get(i)) solution.add(i);
    solution.delete(-1);
    for (const f of f2) if (!solution.has(f)) throw new Error('iup: a forced point was left out');
    return rot(d2.map((d, i) => (solution.has(i) ? d : null)), -k);
  }
  const { chain, costs } = optimizeDP([...deltas, ...deltas], [...coords, ...coords], forced, tol, n,
    rDeltas && [...rDeltas, ...rDeltas], rCoords && [...rCoords, ...rCoords]);
  let bestSol = null, bestCost = n + 1;
  for (let start = n - 1; start < costs.size - 1; start++) {
    const solution = new Set();
    let i = start;
    while (i > start - n) { solution.add(((i % n) + n) % n); i = chain.get(i); }
    if (i === start - n) {
      const cost = costs.get(start) - costs.get(start - n);
      if (cost <= bestCost) { bestSol = solution; bestCost = cost; }
    }
  }
  return deltas.map((d, i) => (bestSol.has(i) ? d : null));
}

/** A glyph's deltas with as many left out (null) as IUP restores within tol (iup_delta_optimize). */
export function iupDeltaOptimize(deltas, coords, ends, tol = 0) {
  if (deltas.length !== coords.length) throw new RangeError('iup: deltas and coords differ in length');
  return contourRanges(coords.length, ends).flatMap(([s, e]) => iupContourOptimize(deltas.slice(s, e), coords.slice(s, e), tol));
}

/**
 * A gvar tuple with the deltas IUP restores left out, as fontTools 4.69.1 decides
 * (TupleVariation.optimize, read 16 December 2026): only when its point numbers and packed deltas
 * come out strictly smaller than every delta with the all-points byte. Returns the tuple with
 * points set (sorted kept indices), the tuple unchanged (points null), or null when IUP restores
 * every point from nothing (nothing to write).
 * @param {GlyphTuple} tuple
 * @param {XY[]} coords the default master's points, phantom points last
 * @param {number[]} ends the last point index of each contour (one per component for a composite)
 * @param {number} [tolerance] in font units; fontmake uses 0.5
 * @returns {GlyphTuple | null}
 */
export function optimizeTuple(tuple, coords, ends, tolerance = 0.5) {
  const deltas = tuple.dx.map((x, i) => ({ x, y: tuple.dy[i] }));
  const opt = iupDeltaOptimize(deltas, coords, ends, tolerance);
  const all = { ...tuple, points: null };
  if (!opt.includes(null)) return all;
  const points = [];
  opt.forEach((d, i) => { if (d !== null) points.push(i); });
  if (!points.length) return null;
  const size = (ps) => packPoints(ps).length + packDeltas(ps ? ps.map((i) => tuple.dx[i]) : tuple.dx).length + packDeltas(ps ? ps.map((i) => tuple.dy[i]) : tuple.dy).length;
  return size(points) < size(null) ? { ...tuple, points } : all;
}
