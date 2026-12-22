// Pure Bezier and vector math. No model knowledge: points are {x, y}.
// Font units, y up. Angles in degrees, counterclockwise from +x.

/** @import { Vec, Cubic, BBox } from './types.js' */

export const EPS = 1e-9;

/** @param {Vec} a @param {Vec} b @returns {Vec} */
export const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
/** @param {Vec} a @param {Vec} b @returns {Vec} */
export const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
/** @param {Vec} a @param {number} s @returns {Vec} */
export const scale = (a, s) => ({ x: a.x * s, y: a.y * s });
/** @param {Vec} a @param {Vec} b */
export const dot = (a, b) => a.x * b.x + a.y * b.y;
/** @param {Vec} a @param {Vec} b */
export const cross = (a, b) => a.x * b.y - a.y * b.x;
/** @param {Vec} a */
export const len = (a) => Math.hypot(a.x, a.y);
/** @param {Vec} a @param {Vec} b */
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
/** @param {Vec} a @param {Vec} b @param {number} t @returns {Vec} */
export const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
/** @param {Vec} a @returns {Vec} */
export const norm = (a) => {
  const l = len(a);
  return l < EPS ? { x: 0, y: 0 } : { x: a.x / l, y: a.y / l };
};
/** @param {number} rad */
export const deg = (rad) => (rad * 180) / Math.PI;
/** @param {number} d */
export const rad = (d) => (d * Math.PI) / 180;
/** @param {Vec} v */
export const angleOf = (v) => deg(Math.atan2(v.y, v.x));

/**
 * Signed angle from direction a to direction b, -180..180, positive = counterclockwise (left) turn.
 * @param {Vec} a @param {Vec} b
 */
export function signedTurn(a, b) {
  return deg(Math.atan2(cross(a, b), dot(a, b)));
}

// ---- cubic segments: [p0, p1, p2, p3] ----

/** @param {Cubic} c @param {number} t @returns {Vec} */
export function cubicAt([p0, p1, p2, p3], t) {
  const mt = 1 - t;
  const a = mt * mt * mt, b = 3 * mt * mt * t, c = 3 * mt * t * t, d = t * t * t;
  return { x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y };
}

/** @param {Cubic} c @param {number} t @returns {Vec} */
export function cubicDerivative([p0, p1, p2, p3], t) {
  const mt = 1 - t;
  const a = 3 * mt * mt, b = 6 * mt * t, c = 3 * t * t;
  return {
    x: a * (p1.x - p0.x) + b * (p2.x - p1.x) + c * (p3.x - p2.x),
    y: a * (p1.y - p0.y) + b * (p2.y - p1.y) + c * (p3.y - p2.y),
  };
}

/** @param {Cubic} c @param {number} t @returns {Vec} */
export function cubicSecondDerivative([p0, p1, p2, p3], t) {
  const mt = 1 - t;
  return {
    x: 6 * mt * (p2.x - 2 * p1.x + p0.x) + 6 * t * (p3.x - 2 * p2.x + p1.x),
    y: 6 * mt * (p2.y - 2 * p1.y + p0.y) + 6 * t * (p3.y - 2 * p2.y + p1.y),
  };
}

/** Curvature (signed) of a cubic at t. @param {Cubic} c @param {number} t */
export function cubicCurvature(c, t) {
  const d1 = cubicDerivative(c, t);
  const d2 = cubicSecondDerivative(c, t);
  const l = len(d1);
  return l < EPS ? 0 : cross(d1, d2) / (l * l * l);
}

/**
 * de Casteljau split of a cubic at t: returns [left, right], each 4 points.
 * @param {Cubic} cubic @param {number} t @returns {[Cubic, Cubic]}
 */
export function splitCubic(cubic, t) {
  const [p0, p1, p2, p3] = cubic;
  const a = lerp(p0, p1, t), b = lerp(p1, p2, t), c = lerp(p2, p3, t);
  const d = lerp(a, b, t), e = lerp(b, c, t);
  const f = lerp(d, e, t);
  return [[p0, a, d, f], [f, e, c, p3]];
}

/** Arc length by Gauss-Legendre over n subintervals. */
const GL_X = [-0.906179845938664, -0.538469310105683, 0, 0.538469310105683, 0.906179845938664];
const GL_W = [0.236926885056189, 0.478628670499366, 0.568888888888889, 0.478628670499366, 0.236926885056189];
/** @param {Cubic} c @param {number} [t0] @param {number} [t1] @param {number} [n] */
export function cubicLength(c, t0 = 0, t1 = 1, n = 4) {
  let total = 0;
  const h = (t1 - t0) / n;
  for (let i = 0; i < n; i++) {
    const a = t0 + i * h;
    for (let k = 0; k < 5; k++) {
      const t = a + (h / 2) * (GL_X[k] + 1);
      total += GL_W[k] * len(cubicDerivative(c, t)) * (h / 2);
    }
  }
  return total;
}

/** t at which the arc length from 0 equals `fraction` of the whole. Bisection to ~1e-6 in t. @param {Cubic} c @param {number} fraction */
export function cubicTAtArc(c, fraction) {
  const target = cubicLength(c) * fraction;
  let lo = 0, hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (cubicLength(c, 0, mid) < target) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Roots of a t^2 + b t + c in (0, 1). @param {number} a @param {number} b @param {number} c */
function quadRoots(a, b, c) {
  /** @type {number[]} */
  const out = [];
  if (Math.abs(a) < EPS) {
    if (Math.abs(b) > EPS) out.push(-c / b);
  } else {
    const disc = b * b - 4 * a * c;
    // A double root (disc 0) touches zero without crossing it: not an extremum or an
    // inflection. Matches geom.cubic_extrema in the prototype (test/geometry-parity.test.js).
    if (disc > 1e-12) {
      const s = Math.sqrt(disc);
      out.push((-b + s) / (2 * a), (-b - s) / (2 * a));
    }
  }
  return out.filter((t) => t > 1e-6 && t < 1 - 1e-6);
}

/** t values in (0, 1) where the cubic has a horizontal ('y') or vertical ('x') extremum. @param {Cubic} cubic @param {'x' | 'y'} axis */
export function cubicExtrema(cubic, axis) {
  const [p0, p1, p2, p3] = cubic;
  const k = axis;
  const a = 3 * (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]);
  const b = 6 * (p0[k] - 2 * p1[k] + p2[k]);
  const c = 3 * (p1[k] - p0[k]);
  return quadRoots(a, b, c).sort((x, y) => x - y);
}

/** How near a curve segment's end an extremum may lie and still count as inside it (addExtremes, check, the stroke outliner). */
export const EXTREMUM_MARGIN = 0.02;

/** Degrees of turn below which a node is not a corner, and a smooth node not a kink (measures and addExtremes, #483). */
export const CORNER_TOLERANCE = 0.5;

/** Degrees of turn below which two strokes run on through a junction as one (the stroke reader, the joined skeleton; #514). */
export const JOIN_TURN = 50;

/**
 * The turn, in degrees, that rounding to whole units alone can give a handle this long: its tip can move up to half a unit
 * each way, about atan(0.71 / length), more for short handles. @param {number} length
 */
export const roundingTurn = (length) => (length > 0 ? (Math.atan(0.71 / length) * 180) / Math.PI : 0);

/** Whether a t lies inside a segment by more than EXTREMUM_MARGIN. @param {number} t */
export const insideMargin = (t) => t > EXTREMUM_MARGIN && t < 1 - EXTREMUM_MARGIN;

/**
 * A cubic's horizontal and vertical extrema inside it (by EXTREMUM_MARGIN), each keyed by axis and side: x-min, x-max,
 * y-min or y-max. A cubic's derivative on one axis is quadratic and a double root is dropped, so it has at most one
 * extremum per key (#483). Sorted by t.
 * @param {Cubic} cubic
 * @returns {{ axis: 'x' | 'y', side: 'min' | 'max', t: number }[]}
 */
export function interiorExtrema(cubic) {
  /** @type {{ axis: 'x' | 'y', side: 'min' | 'max', t: number }[]} */
  const out = [];
  for (const axis of /** @type {('x' | 'y')[]} */ (['x', 'y'])) {
    for (const t of cubicExtrema(cubic, axis).filter(insideMargin)) out.push({ axis, side: extremumSide(cubic, axis, t), t });
  }
  return out.sort((a, b) => a.t - b.t);
}

/**
 * Whether a cubic's extremum on an axis at t is a min or a max, from the sign of the second derivative there.
 * @param {Cubic} cubic @param {'x' | 'y'} axis @param {number} t @returns {'min' | 'max'}
 */
export function extremumSide(cubic, axis, t) {
  const [p0, p1, p2, p3] = cubic;
  const second = 6 * (1 - t) * (p2[axis] - 2 * p1[axis] + p0[axis]) + 6 * t * (p3[axis] - 2 * p2[axis] + p1[axis]);
  return second < 0 ? 'max' : 'min';
}

/** A point rounded to the grid, as commit rounds it. @param {Vec} p @param {number} [grid] @returns {Vec} */
export function snap(p, grid = 1) {
  return { x: Math.round(p.x / grid) * grid, y: Math.round(p.y / grid) * grid };
}

/**
 * Whether a cubic, once rounded to the unit grid, keeps its handles off their nodes and inside their triangle.
 * @param {Cubic} c
 */
export function roundsClean(c) {
  const r = c.map((p) => snap(p));
  if (dist(r[0], r[1]) === 0 || dist(r[2], r[3]) === 0) return false;
  const hit = lineIntersection(r[0], sub(r[1], r[0]), r[3], sub(r[2], r[3]));
  return !(hit && hit.s > 0 && hit.u > 0 && (hit.s < 1 - 1e-6 || hit.u < 1 - 1e-6));
}

/**
 * A piece addExtremes splits off: once rounded, its handles off their nodes and in their triangle (roundsClean), and no
 * extremum inside it (check would find one missing).
 * @param {Cubic} c
 */
export function splitSound(c) {
  const r = c.map((p) => snap(p));
  return roundsClean(c) && ![...cubicExtrema(r, 'x'), ...cubicExtrema(r, 'y')].some(insideMargin);
}

/** t values in (0, 1) where curvature changes sign. @param {Cubic} cubic */
export function cubicInflections(cubic) {
  const [p0, p1, p2, p3] = cubic;
  // cross(B', B'') = 0 is a quadratic in t.
  const a = sub(p1, p0), b = sub(sub(p2, p1), a), c = sub(sub(sub(p3, p2), sub(p2, p1)), b);
  // B' = 3(a + 2bt + ct^2), B'' = 6(b + ct)
  const qa = cross(b, c), qb = cross(a, c), qc = cross(a, b);
  return quadRoots(qa, qb, qc).sort((x, y) => x - y);
}

const GAUSS3 = [[-Math.sqrt(3 / 5), 5 / 9], [0, 8 / 9], [Math.sqrt(3 / 5), 5 / 9]];

/**
 * Exact signed area under a cubic by Green's theorem: 0.5 * integral of (x dy - y dx).
 * The integrand is a degree-5 polynomial, so 3-point Gauss-Legendre is exact. Summed over
 * a closed contour's segments it is the contour's signed area: positive is counterclockwise
 * with y up. Ported from geom.signed_area in the prototype.
 * @param {Cubic} c
 */
export function cubicSignedArea(c) {
  let total = 0;
  for (const [xi, w] of GAUSS3) {
    const t = 0.5 * (xi + 1);
    const p = cubicAt(c, t), d = cubicDerivative(c, t);
    total += 0.5 * w * (p.x * d.y - p.y * d.x);
  }
  return 0.5 * total;
}

/**
 * Winding number of a closed contour, given as cubics, around point q: a ray cast toward +x.
 * Each cubic is cut at its y-extrema into y-monotonic pieces and each crossing is found by
 * bisection, so curves count exactly, not as their control polygon. Counterclockwise (y up)
 * gives +1. A point exactly on the outline is undefined. Ported from geom.winding_number.
 * @param {Cubic[]} cubics @param {Vec} q
 */
export function windingNumber(cubics, q) {
  let w = 0;
  for (const c of cubics) {
    const ts = [0, ...cubicExtrema(c, 'y'), 1];
    for (let i = 0; i + 1 < ts.length; i++) {
      const t0 = ts[i], t1 = ts[i + 1];
      const y0 = cubicAt(c, t0).y, y1 = cubicAt(c, t1).y;
      if (y0 === y1) continue;
      const up = y1 > y0;
      const lo = up ? y0 : y1, hi = up ? y1 : y0;
      if (!(lo <= q.y && q.y < hi)) continue; // half-open: a crossing at a shared end counts once
      let a = t0, b = t1;
      for (let k = 0; k < 60; k++) {
        const m = 0.5 * (a + b);
        if ((cubicAt(c, m).y < q.y) === up) a = m; else b = m;
      }
      if (cubicAt(c, 0.5 * (a + b)).x > q.x) w += up ? 1 : -1;
    }
  }
  return w;
}

/** @param {Cubic} c @returns {BBox} */
export function cubicBBox(c) {
  const pts = [c[0], c[3]];
  for (const axis of /** @type {const} */ (['x', 'y'])) for (const t of cubicExtrema(c, axis)) pts.push(cubicAt(c, t));
  return bboxOf(pts);
}

/** @param {Iterable<Vec>} pts @returns {BBox} */
export function bboxOf(pts) {
  let xMin = Infinity, yMin = Infinity, xMax = -Infinity, yMax = -Infinity;
  for (const p of pts) {
    if (p.x < xMin) xMin = p.x;
    if (p.y < yMin) yMin = p.y;
    if (p.x > xMax) xMax = p.x;
    if (p.y > yMax) yMax = p.y;
  }
  return { xMin, yMin, xMax, yMax };
}

/** Nearest point on a cubic to p: coarse samples then Newton refinement. @param {Cubic} c @param {Vec} p @param {number} [samples] */
export function cubicNearest(c, p, samples = 8) {
  let bestT = 0, bestD = Infinity;
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const d = dist(cubicAt(c, t), p);
    if (d < bestD) { bestD = d; bestT = t; }
  }
  let t = bestT;
  for (let i = 0; i < 6; i++) {
    const q = sub(cubicAt(c, t), p);
    const d1 = cubicDerivative(c, t);
    const d2 = cubicSecondDerivative(c, t);
    const num = dot(q, d1);
    const den = dot(d1, d1) + dot(q, d2);
    if (Math.abs(den) < EPS) break;
    t = Math.min(1, Math.max(0, t - num / den));
  }
  const pt = cubicAt(c, t);
  const d = dist(pt, p);
  return d < bestD ? { t, point: pt, distance: d } : { t: bestT, point: cubicAt(c, bestT), distance: bestD };
}

/** @param {Vec} a @param {Vec} b @param {Vec} p */
export function lineNearest(a, b, p) {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  const t = l2 < EPS ? 0 : Math.min(1, Math.max(0, dot(sub(p, a), ab) / l2));
  const point = lerp(a, b, t);
  return { t, point, distance: dist(point, p) };
}

/** Intersection of lines (a + s*da) and (b + u*db). Null when parallel. @param {Vec} a @param {Vec} da @param {Vec} b @param {Vec} db */
export function lineIntersection(a, da, b, db) {
  const den = cross(da, db);
  if (Math.abs(den) < EPS) return null;
  const s = cross(sub(b, a), db) / den;
  const u = cross(sub(b, a), da) / den;
  return { point: add(a, scale(da, s)), s, u };
}

/**
 * Handle lengths kept inside their triangle: the triangle of a cubic's two nodes and the point where
 * the lines of its handles cross (the rule `check` holds as handleTriangle). p0 + a*d0 is the first
 * handle and p3 + b*d1 the second, d0 and d1 unit directions out of their nodes. When the lines cross
 * in front of both nodes, a handle that reaches past the crossing is cut to stop short of it by
 * `margin` (a share of its reach, and at least `gap` units), but never below `floor` units, where
 * rounding would put it on its node. With `grid` (1 by default, the unit that rounding on commit
 * snaps to; 0 for none), the cut handles are also tried with every point rounded to the grid, and cut
 * further while rounding would carry one past: in a long, flat triangle, rounding a short handle's
 * tip turns its line enough to move the crossing by several units.
 * An S-curve or parallel handles have no triangle; where both still point along the chord and the
 * curve would run back along it, their tips are put in order (the longer cut first, the same margin
 * and floor), and a handle that points back along it (a folded side) comes back as it was. clamped
 * counts the handles cut (0, 1 or 2); short counts the times the floor kept one past the crossing or the other tip.
 * @param {Vec} p0 @param {Vec} d0 @param {number} a @param {Vec} p3 @param {Vec} d1 @param {number} b
 * @param {{ margin?: number, gap?: number, floor?: number, grid?: number }} [opts]
 * @returns {{ a: number, b: number, clamped: number, short: number }}
 */
export function handlesInTriangle(p0, d0, a, p3, d1, b, { margin = 0.02, gap = 1, floor = 1.5, grid = 1 } = {}) {
  const hit = lineIntersection(p0, d0, p3, d1);
  if (!hit || hit.s <= 0 || hit.u <= 0) {
    // No triangle: an S-curve or handles about parallel. Where both handles point along the chord,
    // with reaches ra and rb along it, the curve runs forward along the chord exactly when
    // span - ra - rb >= -sqrt(ra * rb) (the Bernstein form of its speed along the chord); a curve that
    // runs back has an extremum of its own. Such a curve is left as it is with a tenth to spare, so an
    // S whose tips overlap a little keeps its shape. Past that, the tips are put back in order, short
    // of each other by the margin. Rounding is not re-tested here: tips about in order rarely re-cross
    // once rounded, and then typically by a hundredth of the chord.
    const span = dist(p0, p3);
    if (span < 1e-9) return { a, b, clamped: 0, short: 0 };
    const c = scale(sub(p3, p0), 1 / span);
    const ka = dot(d0, c), kb = -dot(d1, c);
    if (ka <= 0 || kb <= 0) return { a, b, clamped: 0, short: 0 };
    let ra = a * ka, rb = b * kb;
    if (span - ra - rb >= -0.9 * Math.sqrt(ra * rb)) return { a, b, clamped: 0, short: 0 };
    // The longer reach is cut first, down to what the shorter leaves, and never below half the room,
    // so a sane handle opposite a runaway one keeps its length; neither goes under the floor.
    const room = Math.max(span - Math.max(span * margin, gap), 0), half = room / 2;
    if (ra >= rb) { if (rb > half) ra = rb = half; else ra = room - rb; }
    else if (ra > half) ra = rb = half;
    else rb = room - ra;
    let na = ra < a * ka ? ra / ka : a, nb = rb < b * kb ? rb / kb : b, short = 0;
    if (na < floor && na < a) { na = Math.min(a, floor); short++; }
    if (nb < floor && nb < b) { nb = Math.min(b, floor); short++; }
    return { a: na, b: nb, clamped: (na < a ? 1 : 0) + (nb < b ? 1 : 0), short };
  }
  let short = 0;
  // A level or plumb handle may go down to a unit: commit keeps it on its axis (roundLayer), so it cannot round onto its node.
  const axis = (/** @type {Vec} */ d, /** @type {number} */ r) => Math.abs(d.x * r) < 1e-3 || Math.abs(d.y * r) < 1e-3;
  const fa = axis(d0, a) ? Math.min(floor, 1) : floor, fb = axis(d1, b) ? Math.min(floor, 1) : floor;
  /** @param {number} h @param {number} reach @param {number} least */
  const cut = (h, reach, least) => {
    const most = reach - Math.max(reach * margin, gap);
    if (h <= most) return h;
    if (most >= least) return most;
    short++;
    return Math.min(h, least);
  };
  let ra = cut(a, hit.s, fa), rb = cut(b, hit.u, fb);
  if (grid > 0) {
    const q0 = snap(p0, grid), q3 = snap(p3, grid);
    // Commit keeps a level or plumb handle so with its node (roundLayer), so the test does too.
    /** @param {Vec} p @param {Vec} q @param {Vec} tip */
    const onAxis = (p, q, tip) => ({ x: Math.abs(tip.x - p.x) < 1e-3 ? q.x : snap(tip, grid).x, y: Math.abs(tip.y - p.y) < 1e-3 ? q.y : snap(tip, grid).y });
    /** Whether the rounded handles leave their triangle: which one, or 0. @param {number} x @param {number} y */
    const past = (x, y) => {
      const h0 = sub(onAxis(p0, q0, add(p0, scale(d0, x))), q0), h1 = sub(onAxis(p3, q3, add(p3, scale(d1, y))), q3);
      const r = lineIntersection(q0, h0, q3, h1);
      if (!r || r.s <= 0 || r.u <= 0) return 0;
      return r.s < 1 - 1e-6 ? 1 : r.u < 1 - 1e-6 ? 2 : 0;
    };
    // Each step takes a tenth off, so the floor is reached in a few dozen steps; one still past then counts as short.
    for (let w = past(ra, rb), k = 0; w; w = past(ra, rb), k++) {
      // The handle past the crossing is cut first; once it is at its floor, cutting the other turns that one's rounded
      // line instead, which moves the crossing.
      if (k < 200 && w === 1 && ra > fa) ra = Math.max(ra * 0.9, fa);
      else if (k < 200 && w === 2 && rb > fb) rb = Math.max(rb * 0.9, fb);
      else if (k < 200 && w === 1 && rb > fb) rb = Math.max(rb * 0.9, fb);
      else if (k < 200 && w === 2 && ra > fa) ra = Math.max(ra * 0.9, fa);
      else { short++; break; }
    }
  }
  return { a: ra, b: rb, clamped: (ra < a ? 1 : 0) + (rb < b ? 1 : 0), short };
}

/** Signed area of a polygon (shoelace). Positive = counterclockwise with y up. @param {Vec[]} pts */
export function polygonArea(pts) {
  let a = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

/** @param {Vec} p @param {Vec[]} pts */
export function pointInPolygon(p, pts) {
  // Nonzero winding. In plain numbers, since a drag frame asks it hundreds of times (#737).
  let w = 0;
  const { x, y } = p;
  for (let i = 0, n = pts.length; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    if (a.y <= y) {
      if (b.y > y && sideOf(a.x, a.y, b.x, b.y, x, y) > 0) w++;
    } else if (b.y <= y && sideOf(a.x, a.y, b.x, b.y, x, y) < 0) w--;
  }
  return w !== 0;
}

/**
 * Least-squares fit of one cubic with fixed end points and fixed end tangent
 * directions to sample points (Schneider-style, chord-length parameters).
 * Returns [p0, p1, p2, p3].
 * @param {Vec[]} samples @param {Vec} t0dir @param {Vec} t1dir @param {number} [iterations] @returns {Cubic}
 */
export function fitCubic(samples, t0dir, t1dir, iterations = 4) {
  const u = [0];
  for (let i = 1; i < samples.length; i++) u.push(u[i - 1] + dist(samples[i], samples[i - 1]));
  const total = u[u.length - 1] || 1;
  for (let i = 0; i < u.length; i++) u[i] /= total;
  let c = fitWithParams(samples, u, t0dir, t1dir);
  // Reparameterise: move each sample's t to the nearest point on the fit, then refit.
  for (let k = 0; k < iterations; k++) {
    for (let i = 1; i < u.length - 1; i++) {
      const t = u[i];
      const q = sub(cubicAt(c, t), samples[i]);
      const d1 = cubicDerivative(c, t), d2 = cubicSecondDerivative(c, t);
      const den = dot(d1, d1) + dot(q, d2);
      if (Math.abs(den) > EPS) u[i] = Math.min(1, Math.max(0, t - dot(q, d1) / den));
    }
    c = fitWithParams(samples, u, t0dir, t1dir);
  }
  return c;
}

/** @param {Vec[]} samples @param {number[]} u @param {Vec} t0dir @param {Vec} t1dir @returns {Cubic} */
function fitWithParams(samples, u, t0dir, t1dir) {
  const p0 = samples[0], p3 = samples[samples.length - 1];
  const t1 = norm(t0dir), t2 = norm(t1dir); // t2 points backwards from p3
  let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
  for (let i = 0; i < samples.length; i++) {
    const t = u[i], mt = 1 - t;
    const b0 = mt * mt * mt, b1 = 3 * mt * mt * t, b2 = 3 * mt * t * t, b3 = t * t * t;
    const a1 = scale(t1, b1), a2 = scale(t2, b2);
    c00 += dot(a1, a1); c01 += dot(a1, a2); c11 += dot(a2, a2);
    const tmp = sub(samples[i], add(scale(p0, b0 + b1), scale(p3, b2 + b3)));
    x0 += dot(a1, tmp); x1 += dot(a2, tmp);
  }
  const det = c00 * c11 - c01 * c01;
  let alpha1, alpha2;
  const chord = dist(p0, p3);
  if (Math.abs(det) < EPS) {
    alpha1 = alpha2 = chord / 3;
  } else {
    alpha1 = (x0 * c11 - x1 * c01) / det;
    alpha2 = (c00 * x1 - c01 * x0) / det;
  }
  if (!(alpha1 > chord * 1e-3) || !(alpha2 > chord * 1e-3)) alpha1 = alpha2 = chord / 3;
  return [p0, add(p0, scale(t1, alpha1)), add(p3, scale(t2, alpha2)), p3];
}

/**
 * To one decimal; a value that is not a finite number passes through.
 * @template T
 * @param {T} n
 * @returns {T}
 */
export function round1(n) {
  return /** @type {T} */ (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 10) / 10 : n);
}

/** @param {number} n */
export function round2(n) {
  return Math.round(n * 100) / 100;
}

/**
 * Fit one cubic to two consecutive cubics a and b (as when the node between
 * them is deleted). Samples keep their own parameter on each piece, mapped to
 * [0, tau] and [tau, 1]; tau is found by golden-section search on the squared
 * error. Recovers the original curve exactly when a and b came from a split.
 * @param {Cubic} a @param {Cubic} b @param {number} [samplesEach] @returns {Cubic}
 */
export function fitTwoCubics(a, b, samplesEach = 16) {
  /** @type {Vec[]} */
  const samples = [];
  /** @type {[number, number][]} */
  const local = [];
  for (let k = 0; k <= samplesEach; k++) { samples.push(cubicAt(a, k / samplesEach)); local.push([0, k / samplesEach]); }
  for (let k = 1; k <= samplesEach; k++) { samples.push(cubicAt(b, k / samplesEach)); local.push([1, k / samplesEach]); }
  /** @param {Cubic} c @param {number} from @param {number[]} order */
  const dirOf = (c, from, order) => { for (const k of order) { const v = sub(c[k], c[from]); if (len(v) > 1e-6) return v; } return { x: 1, y: 0 }; };
  const t0 = dirOf(a, 0, [1, 2, 3]), t1 = dirOf(b, 3, [2, 1, 0]);
  /** @param {number} tau */
  const params = (tau) => local.map(([piece, t]) => (piece === 0 ? tau * t : tau + (1 - tau) * t));
  /** @param {number} tau */
  const err = (tau) => {
    const u = params(tau);
    const c = fitWithParams(samples, u, t0, t1);
    let e = 0;
    for (let i = 0; i < samples.length; i++) { const d = sub(cubicAt(c, u[i]), samples[i]); e += dot(d, d); }
    return e;
  };
  const g = (Math.sqrt(5) - 1) / 2;
  let lo = 0.02, hi = 0.98;
  let x1 = hi - g * (hi - lo), x2 = lo + g * (hi - lo), f1 = err(x1), f2 = err(x2);
  for (let i = 0; i < 40; i++) {
    if (f1 < f2) { hi = x2; x2 = x1; f2 = f1; x1 = hi - g * (hi - lo); f1 = err(x1); }
    else { lo = x1; x1 = x2; f1 = f2; x2 = lo + g * (hi - lo); f2 = err(x2); }
  }
  return fitWithParams(samples, params((lo + hi) / 2), t0, t1);
}

/** The direction a cubic [p0, p1, p2, p3] arrives at p3: from the last control point that differs from p3, or null for a point. @param {Cubic} c */
export function tangentIn(c) {
  for (const k of [2, 1, 0]) { const v = sub(c[3], c[k]); if (len(v) > 1e-6) return v; }
  return null;
}

/** The direction a cubic leaves p0: toward the first control point that differs from p0, or null for a point. @param {Cubic} c */
export function tangentOut(c) {
  for (const k of [1, 2, 3]) { const v = sub(c[k], c[0]); if (len(v) > 1e-6) return v; }
  return null;
}

/** tangentIn as a unit vector, or null. @param {Cubic} c */
export function unitTangentIn(c) { const v = tangentIn(c); return v && norm(v); }

/** tangentOut as a unit vector, or null. @param {Cubic} c */
export function unitTangentOut(c) { const v = tangentOut(c); return v && norm(v); }

/**
 * A path's points in the other direction, keeping the first point first (a closed path's start node stays the start).
 * @template T @param {T[]} points @param {boolean} closed @returns {T[]}
 */
export function reversedPoints(points, closed) {
  return closed ? [points[0], ...points.slice(1).reverse()] : [...points].reverse();
}

/** @param {Cubic} c */
export function tunni(c) {
  const [p0, p1, p2, p3] = c;
  const hit = lineIntersection(p0, sub(p1, p0), p3, sub(p2, p3));
  if (!hit || hit.s <= 0 || hit.u <= 0) return null;
  const T = hit.point;
  return { point: T, t1: dist(p0, p1) / dist(p0, T), t2: dist(p3, p2) / dist(p3, T) };
}

/**
 * Which side of the line from p to q the point r lies: twice the signed area of the triangle p, q, r, positive to the
 * left. Plain numbers, for a caller that keeps its points in flat arrays (#737).
 * @param {number} px @param {number} py @param {number} qx @param {number} qy @param {number} rx @param {number} ry
 */
export const sideOf = (px, py, qx, qy, rx, ry) => (qx - px) * (ry - py) - (qy - py) * (rx - px);

/** Whether segments a-b and c-d cross at a point inside both. @param {Vec} a @param {Vec} b @param {Vec} c @param {Vec} d */
export function segmentsCross(a, b, c, d) {
  return sideOf(a.x, a.y, b.x, b.y, c.x, c.y) * sideOf(a.x, a.y, b.x, b.y, d.x, d.y) < 0 && sideOf(c.x, c.y, d.x, d.y, a.x, a.y) * sideOf(c.x, c.y, d.x, d.y, b.x, b.y) < 0;
}

const CROSS_CELLS = 64; // most cells a side of the grid polygonsCross buckets edges on
const PAIRWISE_UNDER = 4096; // edge pairs at or under which the plain loop is cheaper than a grid
const BUCKET_LIMIT = 8; // bucket entries per edge of a past which the plain loop is cheaper

/** Whether any edge of b crosses any edge of a, every pair tested. @param {Vec[]} a @param {Vec[]} b */
function crossPairs(a, b) {
  for (let j = 0, m = b.length; j < m; j++) {
    const c = b[j], d = b[(j + 1) % m];
    for (let i = 0, n = a.length; i < n; i++) if (segmentsCross(a[i], a[(i + 1) % n], c, d)) return true;
  }
  return false;
}

/**
 * Whether any edge of one closed polygon crosses an edge of another. Only the box both polygons
 * share can hold a crossing, so a's edges in it are bucketed on a grid over that box (about one
 * edge a cell) and each of b's edges there is tested against the edges in the cells its own box
 * covers, each pair once. A crossing lies in both edges' boxes, so it lies in a cell both edges
 * cover: the answer is the pairwise test's, in near-linear time for outlines of short edges (#499:
 * 0.2 ms, not 3 ms, on a traced zero of 1,578 edges). Small pairs, and edges long enough that the
 * buckets would hold many times more entries than there are edges (long diagonals, a baked hatch),
 * take the pairwise loop, whose cost is then the smaller (Fable's review of PR 539).
 * @param {Vec[]} a @param {Vec[]} b
 */
export function polygonsCross(a, b) {
  const ba = bboxOf(a), bb = bboxOf(b);
  const x0 = Math.max(ba.xMin, bb.xMin), x1 = Math.min(ba.xMax, bb.xMax);
  const y0 = Math.max(ba.yMin, bb.yMin), y1 = Math.min(ba.yMax, bb.yMax);
  if (x0 > x1 || y0 > y1) return false;
  if (a.length * b.length <= PAIRWISE_UNDER) return crossPairs(a, b);
  const side = Math.max(1, Math.min(CROSS_CELLS, Math.ceil(Math.sqrt(a.length + b.length))));
  const cw = (x1 - x0) / side || 1, ch = (y1 - y0) / side || 1;
  const cellX = (/** @type {number} */ x) => Math.min(side - 1, Math.max(0, Math.floor((x - x0) / cw)));
  const cellY = (/** @type {number} */ y) => Math.min(side - 1, Math.max(0, Math.floor((y - y0) / ch)));
  /** @type {number[][]} */
  const cells = Array.from({ length: side * side }, () => []);
  let entries = 0;
  for (let i = 0, n = a.length; i < n; i++) {
    const p = a[i], q = a[(i + 1) % n];
    if (Math.max(p.x, q.x) < x0 || Math.min(p.x, q.x) > x1 || Math.max(p.y, q.y) < y0 || Math.min(p.y, q.y) > y1) continue;
    const cx1 = cellX(Math.max(p.x, q.x)), cy1 = cellY(Math.max(p.y, q.y));
    const cx0 = cellX(Math.min(p.x, q.x)), cy0 = cellY(Math.min(p.y, q.y));
    entries += (cx1 - cx0 + 1) * (cy1 - cy0 + 1);
    if (entries > BUCKET_LIMIT * a.length) return crossPairs(a, b);
    for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) cells[cy * side + cx].push(i);
  }
  const seen = new Int32Array(a.length).fill(-1);
  for (let j = 0, m = b.length; j < m; j++) {
    const c = b[j], d = b[(j + 1) % m];
    if (Math.max(c.x, d.x) < x0 || Math.min(c.x, d.x) > x1 || Math.max(c.y, d.y) < y0 || Math.min(c.y, d.y) > y1) continue;
    const cx1 = cellX(Math.max(c.x, d.x)), cy1 = cellY(Math.max(c.y, d.y));
    for (let cy = cellY(Math.min(c.y, d.y)); cy <= cy1; cy++) {
      for (let cx = cellX(Math.min(c.x, d.x)); cx <= cx1; cx++) {
        for (const i of cells[cy * side + cx]) {
          if (seen[i] === j) continue;
          seen[i] = j;
          if (segmentsCross(a[i], a[(i + 1) % a.length], c, d)) return true;
        }
      }
    }
  }
  return false;
}

const WIDTH_SORT_OVER = 200; // edges past which chordWidths sorts its points (measured: on the sample n the arithmetic is faster, on a traced zero the sort)
const WIDTH_GRID = 16; // sample points a side over the shape's bounds
const WIDTH_DIRECTIONS = 8; // chord directions, every 22.5°, so a stroke at any angle reads at most 2% wide
const WIDTH_QUANTILE = 0.75;
const WIDTH_GRID_MAX = 128; // the finest grid, for a hairline
const WIDTH_MIN_POINTS = 24; // fewer points inside than this and the grid is doubled

/**
 * A shape's stroke width, one number for a whole letter: on a 16 × 16 grid of points over its
 * bounds, each point inside the ink (even-odd over every polygon) takes the shortest of its chords
 * through the ink in eight directions, and the width is the 75th percentile of those. The
 * shortest chord through a point of a stroke runs across it, whatever its angle, and the upper
 * quartile reads the main strokes rather than the thin ends and joins. For each direction the
 * points are sorted by their offset across it, so each edge visits only the points its offset
 * range covers; a grid that finds under 24 points inside (a hairline between its rows and columns)
 * is doubled, up to 128 a side. A NaN vertex is skipped, not refused, so the width it gives is
 * wrong; callers pass flattened outlines. Used by fill with lines' hatch, and
 * meant for the reference reader too, so a rebuilt hatch is sized by the same stem (#499). 0 when
 * no point is inside.
 * @param {Vec[][]} polygons closed, in any direction
 */
export function strokeWidthOf(polygons) {
  const all = polygons.flat();
  if (!all.length) return 0;
  const box = bboxOf(all);
  if (!(box.xMax > box.xMin && box.yMax > box.yMin)) return 0;
  // A hairline can fall between the grid's rows and columns, so a grid that finds too few points
  // inside is doubled, up to 128 a side.
  for (let side = WIDTH_GRID; side <= WIDTH_GRID_MAX; side *= 2) {
    const widths = chordWidths(polygons, box, side);
    if (widths.length >= WIDTH_MIN_POINTS || side === WIDTH_GRID_MAX) {
      if (!widths.length) return 0;
      widths.sort((p, q) => p - q);
      return widths[Math.min(widths.length - 1, Math.floor(WIDTH_QUANTILE * widths.length))];
    }
  }
  return 0; // not reached: the last grid always returns
}

/**
 * The shortest chord through the ink at each point inside of a side × side grid over box.
 * @param {Vec[][]} polygons @param {{ xMin: number, yMin: number, xMax: number, yMax: number }} box @param {number} side
 */
function chordWidths(polygons, box, side) {
  const gx = (box.xMax - box.xMin) / side, gy = (box.yMax - box.yMin) / side;
  const n = side * side;
  const px = new Float64Array(n), py = new Float64Array(n);
  for (let r = 0; r < side; r++) for (let c = 0; c < side; c++) { px[r * side + c] = box.xMin + (c + 0.5) * gx; py[r * side + c] = box.yMin + (r + 0.5) * gy; }
  const shortest = new Float64Array(n).fill(Infinity);
  /** @type {boolean[] | null} */
  let inside = null;
  const off = new Float64Array(n);
  // The packed keys of orderBy stay exact below 2^53 only while the offsets span under about
  // 524,000 units; past a 262,144-unit diagonal (2^52, a margin of two), the arithmetic walk,
  // which has no such limit.
  const fits = Math.hypot(box.xMax - box.xMin, box.yMax - box.yMin) * ORDER_SCALE * WIDTH_ORDER_SLOTS < 2 ** 52;
  const sortedWalk = fits && polygons.reduce((sum, poly) => sum + poly.length, 0) > WIDTH_SORT_OVER;
  for (let k = 0; k < WIDTH_DIRECTIONS; k++) {
    const t = (Math.PI * k) / WIDTH_DIRECTIONS;
    const dx = Math.cos(t), dy = Math.sin(t), nx = -dy, ny = dx;
    for (let i = 0; i < n; i++) off[i] = px[i] * nx + py[i] * ny;
    const st = off[1] - off[0], rs = off[side] - off[0], span = st * (side - 1);
    // Two ways to find the points whose chord an edge crosses. On an outline of many short edges a
    // sort of the points by offset, then a binary search per edge, is cheaper; on fewer edges the
    // sort costs more than it saves, and each grid row's run of columns is found by arithmetic.
    const order = sortedWalk ? orderBy(off) : null;
    const sorted = order ? new Float64Array(n) : null;
    if (order && sorted) for (let s = 0; s < n; s++) sorted[s] = off[order[s]];
    const ahead = new Float64Array(n).fill(Infinity), behind = new Float64Array(n).fill(-Infinity);
    const count = new Int32Array(n);
    for (const poly of polygons) {
      for (let e = 0, m = poly.length; e < m; e++) {
        const p = poly[e], q = poly[(e + 1) % m];
        const op = p.x * nx + p.y * ny, oq = q.x * nx + q.y * ny;
        if (op === oq) continue; // along the chord: its ends' neighbours give the crossings
        const lo = Math.min(op, oq), hi = Math.max(op, oq);
        // Where the edge meets point i's chord, along the chord from the point: the edge's
        // projection on d is linear in the offset, so it is a + b * off[i].
        const pa = p.x * dx + p.y * dy, qa = q.x * dx + q.y * dy;
        const b = (qa - pa) / (oq - op), a = pa - b * op;
        if (order && sorted) {
          // orderBy sorts to a millionth of a unit, so search a hair wide and check exactly.
          for (let s = lowerBound(sorted, lo - ORDER_SLACK); s < n && sorted[s] < hi + ORDER_SLACK; s++) {
            const i = order[s];
            if (!(off[i] >= lo && off[i] < hi)) continue;
            const along = a + b * off[i] - (px[i] * dx + py[i] * dy);
            if (along > 0) { count[i]++; if (along < ahead[i]) ahead[i] = along; } else if (along > behind[i]) behind[i] = along;
          }
          continue;
        }
        // The points whose chord the edge crosses: in each grid row the offset is linear in the
        // column, so they are a run of columns, found by arithmetic, widened by one and checked
        // exactly. Half-open in offset, so a chord through a
        // vertex counts it once.
        // Rows too: a row's offsets span [base, base + st * (side - 1)], and base steps by rs a row.
        let r0 = 0, r1 = side - 1;
        if (rs !== 0) {
          const u = (lo - Math.max(0, span) - off[0]) / rs, v = (hi - Math.min(0, span) - off[0]) / rs;
          r0 = Math.max(0, Math.floor(Math.min(u, v)) - 1);
          r1 = Math.min(side - 1, Math.ceil(Math.max(u, v)) + 1);
        }
        for (let r = r0; r <= r1; r++) {
          const row = r * side, base = off[row];
          let c0 = 0, c1 = side - 1;
          if (st !== 0) {
            const u = (lo - base) / st, v = (hi - base) / st;
            c0 = Math.max(0, Math.floor(Math.min(u, v)) - 1);
            c1 = Math.min(side - 1, Math.ceil(Math.max(u, v)) + 1);
          } else if (!(base >= lo && base < hi)) continue;
          for (let c = c0; c <= c1; c++) {
            const i = row + c;
            if (!(off[i] >= lo && off[i] < hi)) continue;
            const along = a + b * off[i] - (px[i] * dx + py[i] * dy);
            if (along > 0) { count[i]++; if (along < ahead[i]) ahead[i] = along; } else if (along > behind[i]) behind[i] = along;
          }
        }
      }
    }
    if (!inside) inside = Array.from(count, (c) => c % 2 === 1);
    for (let i = 0; i < n; i++) if (inside[i] && Number.isFinite(ahead[i]) && Number.isFinite(behind[i])) shortest[i] = Math.min(shortest[i], ahead[i] - behind[i]);
  }
  const widths = [];
  for (let i = 0; i < n; i++) if (inside?.[i] && Number.isFinite(shortest[i])) widths.push(shortest[i]);
  return widths;
}

const ORDER_SCALE = 2 ** 20, ORDER_SLACK = 1e-5;
/**
 * The indexes of values in ascending order, to a millionth of a unit. A typed array sorts natively
 * many times faster than with a comparator, so each value is packed with its index into one whole
 * number below 2^53 (offsets spanning under about 524,000 units, up to 16,384 values; chordWidths
 * switches walks well before that).
 * @param {Float64Array} values
 */
function orderBy(values) {
  const n = values.length;
  let min = Infinity;
  for (let i = 0; i < n; i++) if (values[i] < min) min = values[i];
  const keys = new Float64Array(n);
  for (let i = 0; i < n; i++) keys[i] = Math.round((values[i] - min) * ORDER_SCALE) * WIDTH_ORDER_SLOTS + i;
  keys.sort();
  const order = new Uint32Array(n);
  for (let s = 0; s < n; s++) order[s] = keys[s] % WIDTH_ORDER_SLOTS;
  return order;
}
const WIDTH_ORDER_SLOTS = 16384; // WIDTH_GRID_MAX², the most points chordWidths samples

/** The first index of a sorted array whose value is at least v. @param {ArrayLike<number>} a @param {number} v */
function lowerBound(a, v) {
  let lo = 0, hi = a.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (a[mid] < v) lo = mid + 1; else hi = mid; }
  return lo;
}
