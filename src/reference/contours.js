// Contours of a reference image: marching squares over ink darkness, with the crossing placed
// between pixel centres by linear interpolation, so an anti-aliased edge is read to a fraction
// of a pixel. Then corners, extremes, simplification to a polygon or a fit to cubics.
// Loops come out in pixel coordinates (x right, y down, pixel centres at half pixels);
// calibrate.js maps them to font units.

import { polygonArea, pointInPolygon, signedTurn, sub, dist, lineIntersection, fitCubic, cubicNearest, norm } from '../core/geometry.js';
/** @import { Ink, PixelBox } from './bitmap.js' */
/** @import { Vec } from '../core/types.js' */

/**
 * Closed loops where the ink crosses its threshold, inside a box of the image.
 * @param {Ink} img
 * @param {PixelBox} [box] default: the whole image
 * @param {{ minArea?: number }} [opts] minArea: loops smaller than this, in square pixels, are dropped as specks
 * @returns {Vec[][]}
 */
export function traceLoops({ width, height, ink, threshold }, box = { x0: 0, y0: 0, x1: width, y1: height }, { minArea = 4 } = {}) {
  const { x0, y0 } = box;
  const W = box.x1 - box.x0, H = box.y1 - box.y0;
  const GW = W + 2; // grid points from -1 to W, with paper all round so every loop closes
  /** @param {number} I @param {number} J */
  const val = (I, J) => (I < 0 || J < 0 || I >= W || J >= H ? 0 : ink[(J + y0) * width + I + x0]);
  /** @param {number} I @param {number} J */
  const gid = (I, J) => (J + 1) * GW + (I + 1);
  /** @type {Map<number, number[]>} */
  const links = new Map();
  /** @type {Map<number, Vec>} */
  const at = new Map();
  /** where the threshold crosses the edge from grid point a to b */
  const cross = (/** @type {number} */ e, /** @type {number} */ ax, /** @type {number} */ ay, /** @type {number} */ bx, /** @type {number} */ by) => {
    if (at.has(e)) return;
    const va = val(ax, ay), vb = val(bx, by);
    const t = Math.min(1, Math.max(0, (threshold - va) / (vb - va)));
    at.set(e, { x: x0 + ax + 0.5 + (bx - ax) * t, y: y0 + ay + 0.5 + (by - ay) * t });
  };
  const link = (/** @type {number} */ a, /** @type {number} */ b) => {
    const la = links.get(a); if (la) la.push(b); else links.set(a, [b]);
    const lb = links.get(b); if (lb) lb.push(a); else links.set(b, [a]);
  };
  for (let J = -1; J < H; J++) {
    for (let I = -1; I < W; I++) {
      const tl = val(I, J) > threshold, tr = val(I + 1, J) > threshold, br = val(I + 1, J + 1) > threshold, bl = val(I, J + 1) > threshold;
      if (tl === tr && tr === br && br === bl) continue;
      const top = 2 * gid(I, J), bottom = 2 * gid(I, J + 1), left = 2 * gid(I, J) + 1, right = 2 * gid(I + 1, J) + 1;
      /** @type {number[]} */
      const crossed = [];
      if (tl !== tr) { cross(top, I, J, I + 1, J); crossed.push(top); }
      if (tr !== br) { cross(right, I + 1, J, I + 1, J + 1); crossed.push(right); }
      if (bl !== br) { cross(bottom, I, J + 1, I + 1, J + 1); crossed.push(bottom); }
      if (tl !== bl) { cross(left, I, J, I, J + 1); crossed.push(left); }
      if (crossed.length === 2) link(crossed[0], crossed[1]);
      else {
        // A saddle: the cell's centre decides which corners join.
        const centre = (val(I, J) + val(I + 1, J) + val(I + 1, J + 1) + val(I, J + 1)) / 4 > threshold;
        if (centre === tl) { link(top, right); link(left, bottom); } else { link(top, left); link(right, bottom); }
      }
    }
  }
  /** @type {Vec[][]} */
  const loops = [];
  const seen = new Set();
  for (const start of links.keys()) {
    if (seen.has(start)) continue;
    const loop = [];
    let prev = -1, cur = start;
    while (!seen.has(cur)) {
      seen.add(cur);
      loop.push(/** @type {Vec} */ (at.get(cur)));
      const [a, b] = /** @type {number[]} */ (links.get(cur));
      const next = a !== prev ? a : b;
      prev = cur; cur = next;
    }
    if (loop.length >= 3 && Math.abs(polygonArea(loop)) >= minArea) loops.push(dedupe(loop));
  }
  return loops;
}

/** @param {Vec[]} pts */
function dedupe(pts) {
  const out = [];
  for (const p of pts) if (!out.length || dist(out[out.length - 1], p) > 1e-6) out.push(p);
  if (out.length > 1 && dist(out[0], out[out.length - 1]) <= 1e-6) out.pop();
  return out;
}

/**
 * How deep each loop sits inside the others: 0 for an outer contour, 1 for a counter, 2 for an island in a counter.
 * @param {Vec[][]} loops
 */
export function depths(loops) {
  return loops.map((l, i) => loops.reduce((d, other, k) => (k !== i && Math.abs(polygonArea(other)) > Math.abs(polygonArea(l)) && pointInPolygon(l[0], other) ? d + 1 : d), 0));
}

/**
 * Turn the loops so outer contours run counterclockwise and counters clockwise, with y up
 * (the font's convention; correctDirection). Loops must already be in font units.
 * @param {Vec[][]} loops
 */
export function orient(loops) {
  const d = depths(loops);
  return loops.map((l, i) => {
    const ccw = polygonArea(l) > 0;
    return ccw === (d[i] % 2 === 0) ? l : [...l].reverse();
  });
}

/**
 * The point reach along a closed loop from index i, walking dir (+1 or -1), at least r away by arc length.
 * @param {Vec[]} l @param {number} i @param {number} dir @param {number} r
 */
function along(l, i, dir, r) {
  const n = l.length;
  let s = 0, k = i;
  for (let steps = 0; steps < n - 1; steps++) {
    const next = (k + dir + n) % n;
    s += dist(l[k], l[next]);
    k = next;
    if (s >= r) break;
  }
  return l[k];
}

/**
 * Corners of a closed loop: where it turns more than minTurn degrees within reach r on either
 * side, keeping only the sharpest point of each turn. Indices into the loop, with the turn.
 * @param {Vec[]} l @param {{ reach?: number, minTurn?: number }} [opts] reach in the loop's own units
 * @returns {{ index: number, turn: number }[]}
 */
export function cornersOf(l, { reach = 3, minTurn = 40 } = {}) {
  const n = l.length;
  if (n < 5) return l.map((_, index) => ({ index, turn: 90 }));
  const turn = l.map((p, i) => signedTurn(sub(p, along(l, i, -1, reach)), sub(along(l, i, 1, reach), p)));
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = Math.abs(turn[i]);
    if (a < minTurn) continue;
    // A local maximum within reach on both sides (ties go to the first).
    let best = true;
    for (const dir of [-1, 1]) {
      let s = 0, k = i;
      while (best && s < reach) {
        const next = (k + dir + n) % n;
        s += dist(l[k], l[next]);
        k = next;
        if (k === i) break;
        const b = Math.abs(turn[k]);
        if (b > a || (b === a && dir === -1)) best = false;
      }
    }
    if (best) out.push({ index: i, turn: Math.round(turn[i]) });
  }
  return out;
}

/**
 * The topmost, bottommost, leftmost and rightmost points of a loop (with y up).
 * @param {Vec[]} l
 */
export function extremesOf(l) {
  let top = 0, bottom = 0, left = 0, right = 0;
  l.forEach((p, i) => {
    if (p.y > l[top].y) top = i;
    if (p.y < l[bottom].y) bottom = i;
    if (p.x < l[left].x) left = i;
    if (p.x > l[right].x) right = i;
  });
  return { top, bottom, left, right };
}

/** Douglas–Peucker on an open run: the points to keep, within tol of the run. @param {Vec[]} run @param {number} tol */
function dp(run, tol) {
  const keep = new Uint8Array(run.length);
  keep[0] = keep[run.length - 1] = 1;
  const stack = [[0, run.length - 1]];
  while (stack.length) {
    const [a, b] = /** @type {number[]} */ (stack.pop());
    let worst = -1, far = tol;
    const A = run[a], B = run[b];
    const L = dist(A, B) || 1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((B.x - A.x) * (A.y - run[i].y) - (A.x - run[i].x) * (B.y - A.y)) / L;
      if (d > far) { far = d; worst = i; }
    }
    if (worst > 0) { keep[worst] = 1; stack.push([a, worst], [worst, b]); }
  }
  return run.filter((_, i) => keep[i]);
}

/**
 * Split a closed loop into runs that start and end at the cut indices, in order.
 * @param {Vec[]} l @param {number[]} cuts sorted, at least one
 */
function runsBetween(l, cuts) {
  const n = l.length;
  return cuts.map((c, k) => {
    const end = cuts[(k + 1) % cuts.length];
    const run = [];
    for (let i = c; ; i = (i + 1) % n) { run.push(l[i]); if (i === end && run.length > 1) break; if (run.length > n) break; }
    return run;
  });
}

/**
 * A corner put back where the straight-ish edges on either side meet: tracing pixels rounds a
 * sharp corner off by up to a pixel, and the meeting point of the two edges is where it was.
 * Kept as traced when the edges are parallel or meet farther than reach away.
 * @param {Vec[]} l @param {number} i @param {number} reach
 */
function refineCorner(l, i, reach) {
  const n = l.length;
  /** @param {number} dir */
  const edge = (dir) => {
    let s = 0, k = i;
    /** @type {Vec | null} */ let near = null, far = null;
    for (let steps = 0; steps < n - 1; steps++) {
      const next = (k + dir + n) % n;
      s += dist(l[k], l[next]);
      k = next;
      if (!near && s >= reach * 0.5) near = l[k];
      if (s >= reach * 2) { far = l[k]; break; }
    }
    return near && far ? { at: far, dir: sub(near, far) } : null;
  };
  const a = edge(-1), b = edge(1);
  if (!a || !b) return l[i];
  const hit = lineIntersection(a.at, a.dir, b.at, b.dir);
  return hit && dist(hit.point, l[i]) <= reach ? hit.point : l[i];
}

/** Where a loop is cut before it is simplified or fitted: its corners, or its four extremes when it has none. @param {Vec[]} l @param {{ reach: number, minTurn: number }} o */
function cutsOf(l, o) {
  const corners = cornersOf(l, o).map((c) => c.index);
  if (corners.length) {
    const moved = corners.map((i) => refineCorner(l, i, o.reach));
    corners.forEach((i, k) => { l[i] = moved[k]; });
    return { cuts: corners, smoothAt: new Set() };
  }
  const e = extremesOf(l);
  const cuts = [...new Set([e.top, e.right, e.bottom, e.left])].sort((a, b) => a - b);
  return { cuts, smoothAt: new Set(cuts) };
}

/**
 * A loop (font units, y up) as a polygon: corners kept, the rest simplified to within tolerance,
 * then down to at most maxPoints nodes by dropping the point whose triangle is smallest
 * (Visvalingam and Whyatt 1993). Returns addPath points, [x, y] each, rounded.
 * @param {Vec[]} l0
 * @param {{ tolerance?: number, maxPoints?: number, reach?: number, minTurn?: number }} [opts]
 */
export function polygonOf(l0, { tolerance = 4, maxPoints = Infinity, reach = 12, minTurn = 40 } = {}) {
  const l = [...l0];
  const { cuts } = cutsOf(l, { reach, minTurn });
  let pts = runsBetween(l, cuts).flatMap((run) => dp(run, tolerance).slice(0, -1));
  while (pts.length > Math.max(3, maxPoints)) {
    let at = 0, least = Infinity;
    pts.forEach((p, i) => {
      const a = pts[(i - 1 + pts.length) % pts.length], b = pts[(i + 1) % pts.length];
      const area = Math.abs((a.x - p.x) * (b.y - p.y) - (b.x - p.x) * (a.y - p.y)) / 2;
      if (area < least) { least = area; at = i; }
    });
    pts.splice(at, 1);
  }
  return pts.map((p) => [Math.round(p.x), Math.round(p.y)]);
}

/** The point of an open run at arc length r from index i, walking dir. @param {Vec[]} run @param {number} i @param {number} dir @param {number} r */
function runAt(run, i, dir, r) {
  let s = 0, k = i;
  while (k + dir >= 0 && k + dir < run.length) {
    s += dist(run[k], run[k + dir]);
    k += dir;
    if (s >= r) break;
  }
  return run[k];
}

/**
 * Cubics through an open run within tol (Schneider's method, as src/pathops/js/fit.js, but with
 * the end tangents given and the split tangents read over reach, not from the next pixel, which
 * on a traced edge points anywhere within a pixel's noise).
 * @param {Vec[]} run @param {Vec} t0 @param {Vec} t1 points back from the end @param {number} tol @param {number} reach @param {Vec[][]} out
 */
function fitRun(run, t0, t1, tol, reach, out, depth = 0) {
  if (run.length < 3) {
    const d = dist(run[0], run[run.length - 1]) / 3;
    out.push([run[0], { x: run[0].x + t0.x * d, y: run[0].y + t0.y * d }, { x: run[run.length - 1].x + t1.x * d, y: run[run.length - 1].y + t1.y * d }, run[run.length - 1]]);
    return;
  }
  const c = fitCubic(run, t0, t1);
  let worst = 0, at = -1;
  for (let i = 1; i < run.length - 1; i++) {
    const e = cubicNearest(c, run[i]).distance;
    if (e > worst) { worst = e; at = i; }
  }
  if (worst <= tol || depth > 10 || run.length < 8) { out.push(c); return; }
  const mid = norm(sub(runAt(run, at, 1, reach / 2), runAt(run, at, -1, reach / 2)));
  fitRun(run.slice(0, at + 1), t0, { x: -mid.x, y: -mid.y }, tol, reach, out, depth + 1);
  fitRun(run.slice(at), mid, t1, tol, reach, out, depth + 1);
}

/** Whether a cubic's handles lie on its chord, within tol, so it is a line. @param {Vec[]} c @param {number} tol */
function straight([a, h1, h2, b], tol) {
  const L = dist(a, b);
  if (L < 1e-9) return true;
  return [h1, h2].every((h) => {
    const t = ((h.x - a.x) * (b.x - a.x) + (h.y - a.y) * (b.y - a.y)) / (L * L);
    const off = Math.abs((b.x - a.x) * (a.y - h.y) - (a.x - h.x) * (b.y - a.y)) / L;
    return off <= tol && t >= -1e-9 && t <= 1 + 1e-9;
  });
}

/**
 * The extremes inside a run between two cuts: a point past both ends of the run by more than tol
 * in y (a horizontal tangent, 'h') or in x ('v'), as a bowl between two corners has. Loop indices.
 * @param {Vec[]} l @param {number} from @param {number} to @param {number} tol
 * @returns {{ index: number, axis: 'h' | 'v' }[]}
 */
function innerExtremes(l, from, to, tol) {
  const n = l.length;
  const idx = [];
  for (let i = (from + 1) % n; i !== to; i = (i + 1) % n) idx.push(i);
  if (idx.length < 4) return [];
  const out = [];
  for (const [axis, key] of /** @type {const} */ ([['h', 'y'], ['v', 'x']])) {
    const ends = [l[from][key], l[to][key]];
    let hi = idx[0], lo = idx[0];
    for (const i of idx) { if (l[i][key] > l[hi][key]) hi = i; if (l[i][key] < l[lo][key]) lo = i; }
    if (l[hi][key] > Math.max(...ends) + tol) out.push({ index: hi, axis });
    if (l[lo][key] < Math.min(...ends) - tol) out.push({ index: lo, axis });
  }
  return out;
}

/** An addPath point: [x, y, node type] or [x, y, 'o'] for a handle. @typedef {[number, number, string]} PathPoint */

/**
 * A loop (font units, y up) fitted with cubics: nodes at its corners and at its extremes (all
 * four for a loop with no corners; between corners, where a bowl bulges past both), straight runs
 * as lines, curves within tolerance. Returns addPath points, rounded.
 * @param {Vec[]} l0
 * @param {{ tolerance?: number, reach?: number, minTurn?: number }} [opts]
 * @returns {PathPoint[]}
 */
export function curvesOf(l0, { tolerance = 3, reach = 12, minTurn = 40 } = {}) {
  const l = [...l0];
  const { cuts: first, smoothAt } = cutsOf(l, { reach, minTurn });
  const e = extremesOf(l);
  /** @type {Map<number, 'h' | 'v'>} the axis a smooth cut's tangent lies on */
  const axisAt = new Map();
  if (smoothAt.size) for (const i of first) axisAt.set(i, i === e.top || i === e.bottom ? 'h' : 'v');
  else {
    first.forEach((c, k) => {
      for (const x of innerExtremes(l, c, first[(k + 1) % first.length], Math.max(tolerance, reach / 2))) axisAt.set(x.index, x.axis);
    });
  }
  const cuts = [...new Set([...first, ...axisAt.keys()])].sort((a, b) => a - b);
  // At an extreme the tangent is the axis, so the node sits on the extreme and the join is smooth.
  /** @param {number} i @param {Vec} fallback */
  const axis = (i, fallback) => {
    const ax = axisAt.get(i);
    if (!ax) return fallback;
    return ax === 'h' ? { x: Math.sign(fallback.x) || 1, y: 0 } : { x: 0, y: Math.sign(fallback.y) || 1 };
  };
  /** @type {PathPoint[]} */
  const out = [];
  const runs = runsBetween(l, cuts);
  runs.forEach((run, k) => {
    out.push([run[0].x, run[0].y, axisAt.has(cuts[k]) ? 'smooth' : 'corner']);
    if (dp(run, tolerance).length === 2) return; // a line
    const t0 = axis(cuts[k], norm(sub(runAt(run, 0, 1, reach), run[0])));
    const t1 = axis(cuts[(k + 1) % cuts.length], norm(sub(runAt(run, run.length - 1, -1, reach), run[run.length - 1])));
    /** @type {Vec[][]} */
    const cubics = [];
    fitRun(run, t0, t1, tolerance, reach, cubics);
    cubics.forEach((c, i) => {
      if (!straight(c, tolerance / 2)) out.push([c[1].x, c[1].y, 'o'], [c[2].x, c[2].y, 'o']);
      if (i < cubics.length - 1) out.push([c[3].x, c[3].y, 'smooth']);
    });
  });
  // A node between two lines is a corner, whatever the fit called it.
  out.forEach((p, i) => {
    if (p[2] === 'smooth' && out[(i - 1 + out.length) % out.length][2] !== 'o' && out[(i + 1) % out.length][2] !== 'o') p[2] = 'corner';
  });
  return out.map(([x, y, t]) => [Math.round(x), Math.round(y), t]);
}
