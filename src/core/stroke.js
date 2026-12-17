// Stroke expansion: a skeleton (an open or closed path of lines and cubics)
// expanded to an outline of a given width, with caps and joins.
//
//   expandStroke({ points, closed }, { widths, cap: [start, end], join, plan }) -> { paths, plan, clamps }
//
// Each segment is offset on both sides. The ends of an offset curve are exact,
// and so are its end tangents: the skeleton's, tilted where the width changes
// along the segment (offsetEnds). Its handles keep those tangents and their
// lengths are solved so the curve's midpoint lands on the exact offset of the
// skeleton's midpoint. When that has no good solution, the control polygon is
// offset leg by leg instead (Tiller and Hanson, 1984). Every handle is then kept
// inside its triangle, as `check` asks. A width per node gives contrast; the
// width varies linearly along each segment.
//
// A round cap has nodes at its level and plumb points; where one is so near a
// side's end that the arc between them would have handles that round onto their
// nodes, the side stops short and one cubic carries the turn (easeAt, #339).
// Where a width that changes tilts a side so its own level or plumb point sits a
// few units off a level or plumb node, or off where it meets a round cap, the node
// or junction moves onto that point (moveOntoExtremes, capExtremeStop).
//
// The plan records every structural choice (how each join is built on each
// side, which caps fell back to butt, which level or plumb ends are freed). Run once in the master being edited, the
// plan is passed to the other masters, so every master gets the same points
// in the same order and they stay compatible.

import { add, sub, scale, len, norm, dot, cross, dist, lerp, signedTurn, lineIntersection, cubicAt, cubicDerivative, cubicExtrema, handlesInTriangle, fitCubic } from './geometry.js';

/** @import { Vec } from './types.js' */
/** A skeleton point: x, y and its type ('o' for a handle; corner when left out). @typedef {[number, number, string?]} SkeletonPoint */
/** An outline point as addPath takes it. @typedef {[number, number, string]} OutlinePoint */
/** A skeleton segment as a cubic, between nodes a and b. @typedef {{ type: 'line' | 'cubic', c: Vec[], a: number, b: number }} SkeletonSegment */
/** One side's offset of a segment. @typedef {{ type: 'line' | 'cubic', p0: Vec, p3: Vec, t0: Vec, t1: Vec, c1?: Vec | null, c2?: Vec | null }} Piece */
/** @typedef {'merge' | 'kink' | 'intersect' | 'pivot' | 'round' | 'bevel' | 'miter'} JoinKind */
/** The structural choices, passed from one master to the others. capTurns: for a round cap, the turns in degrees from its first side at which it has a node, so its extremes are nodes. @typedef {{ joins: { left: JoinKind, right: JoinKind }[], caps: string[] | null, capTurns?: (number[] | null)[] | null, free?: { left: string[], right: string[] } }} StrokePlan */
/** @typedef {{ points: SkeletonPoint[], closed?: boolean }} Skeleton */
/** Where a side stops short of a round cap: t on its skeleton segment, the cap node e inside the circle, and for a junction moved onto the side's own extreme (capExtremeStop) the side's direction there toward the cap and the handle lengths of the cubic on to the node. @typedef {{ t: number, e: number, fits: boolean, dir?: Vec, a?: number, b?: number }} CapStop */

const MITER_LIMIT = 4; // a miter longer than 4 stroke widths becomes a bevel
const SMOOTH_TURN = 1; // degrees: a turn this small joins without a corner
const CAP_NODE_GAP = 0.01; // degrees: a round cap's level or plumb point this close to a side is left to the side's node (inside the 2% of the arc check ignores)
// A node exists only where its handles survive rounding to the unit grid (#339, 16 December 2026). A round cap's arc
// from a side to its first level or plumb node has handles of (4/3)·tan(δ/4)·h; under EASE_HANDLE units they can round
// onto their node. There the side stops short and one cubic carries the turn into the extreme (easeAt, capPoints).
const EASE_HANDLE = 1.5;
const EASE_REACH = 2.5; // units from A to where the eased cubic's handle lines cross: room for a handle of 1.5 cut a unit short of the crossing
const EASE_REACH_AXIS = 2; // the same from the extreme, whose level or plumb handle may be a unit (handlesInTriangle)
const EASE_SLACK = 0.5; // units: how far inside the circle an eased extreme may sit so its level or plumb handle survives rounding
const EASE_EXTREME_ROOM = 4; // units before A in which the side may have no extreme toward the cap's node (easeAt)
// A level or plumb node, or a round cap's junction, moves onto the side's own level or plumb point within EXTREME_REACH
// units of arc, and the cubic refitted across the move strays EXTREME_FIT at most from the exact offset (#339, 17 December
// 2026): the half unit of the rule "a node only where its handles survive the grid". At a whole unit a refit was kept that
// left a handle past its triangle once rounded (a test holds it).
const EXTREME_REACH = 6;
const EXTREME_FIT = 0.5;

/** @param {number} x @param {number} y @returns {Vec} */
const P = (x, y) => ({ x, y });
/** @param {Vec} d @returns {Vec} */
const left = (d) => ({ x: -d.y, y: d.x });
/** A point rounded to the unit grid. @param {Vec} p @returns {Vec} */
const snap = (p) => P(Math.round(p.x), Math.round(p.y));

/** Skeleton segments: [{ type: 'line'|'cubic', c: [p0, p1, p2, p3], a, b }] with a, b node indices.
 * @param {SkeletonPoint[]} points
 * @param {boolean} [closed]
 */
function skeletonSegments(points, closed) {
  /** @type {{ p: Vec, type: string }[]} */
  const nodes = [];
  /** @type {SkeletonSegment[]} */
  const segs = [];
  /** @type {Vec[]} */
  let pending = [];
  for (const [x, y, t] of points) {
    if (t === 'o') { pending.push(P(x, y)); continue; }
    const node = { p: P(x, y), type: t ?? 'corner' };
    if (nodes.length) addSeg(nodes.length - 1, nodes.length, nodes[nodes.length - 1].p, pending, node.p);
    else if (pending.length) throw new Error('a skeleton starts with a node, not a handle');
    nodes.push(node);
    pending = [];
  }
  if (nodes.length < 2) throw new Error('a skeleton needs at least two nodes');
  if (closed) addSeg(nodes.length - 1, 0, nodes[nodes.length - 1].p, pending, nodes[0].p);
  else if (pending.length) throw new Error('an open skeleton cannot end with a handle');
  return { nodes, segs };

  /** @param {number} a @param {number} b @param {Vec} p0 @param {Vec[]} hs @param {Vec} p3 */
  function addSeg(a, b, p0, hs, p3) {
    if (hs.length === 0) segs.push({ type: 'line', c: [p0, lerp(p0, p3, 1 / 3), lerp(p0, p3, 2 / 3), p3], a, b });
    else if (hs.length === 1) segs.push({ type: 'cubic', c: [p0, lerp(p0, hs[0], 2 / 3), lerp(p3, hs[0], 2 / 3), p3], a, b });
    else if (hs.length === 2) segs.push({ type: 'cubic', c: [p0, hs[0], hs[1], p3], a, b });
    else throw new Error('a segment has at most two handles');
    if (dist(p0, p3) < 1e-9 && hs.length === 0) throw new Error('two skeleton nodes in a row are at the same place');
  }
}

/** Unit tangent of a cubic at t = 0 or 1, robust to handles that sit on their node.
 * @param {Vec[]} c
 * @param {0 | 1} t
 * @returns {Vec}
 */
function tangent(c, t) {
  const d = cubicDerivative(c, t);
  if (len(d) > 1e-9) return norm(d);
  const [p0, p1, p2, p3] = c;
  return norm(t === 0 ? sub(len(sub(p2, p0)) > 1e-9 ? p2 : p3, p0) : sub(p3, len(sub(p3, p1)) > 1e-9 ? p1 : p0));
}

/** A skeleton tangent this close to level or plumb is kept, so the node stays the side's extremum, as `check` asks. */
const LEVEL = 1e-6;
const NOT_FREE = /** @type {[boolean, boolean]} */ ([false, false]);
/** A side folds, or nearly, where 1 - sign·h·κ is under this: a level or plumb end there beside a line is freed (freeEnds). */
const FOLD_FREE = 0.25;
/** Two curves' offset tangents at a smooth node within this angle (radians, 3 degrees) are made one. */
const SHARE = (3 * Math.PI) / 180;
/** A line and a curve whose offset tangents at a smooth node are within this angle stay a smooth node: a quarter of a degree, half the tolerance of the quality row `smoothness`, leaving room for rounding. */
const SMOOTH = (0.25 * Math.PI) / 180;
// Two offset legs of the control polygon closer than 2 degrees to parallel meet far off, or nowhere
// the curve goes: the leg's own end is the handle then (a reader's snapped plumb tangents, #339). The
// legs behind the runaway handles on the lettering pieces were under a degree apart; 2 leaves a
// margin and changed no arc in a sweep of 4,500 (Fable's review of #432).
const PARALLEL = Math.sin((2 * Math.PI) / 180);

/** Second derivative of a cubic. @param {Vec[]} c @param {number} t @returns {Vec} */
const cubicSecond = (c, t) => {
  const [p0, p1, p2, p3] = c, mt = 1 - t;
  return { x: 6 * mt * (p2.x - 2 * p1.x + p0.x) + 6 * t * (p3.x - 2 * p2.x + p1.x), y: 6 * mt * (p2.y - 2 * p1.y + p0.y) + 6 * t * (p3.y - 2 * p2.y + p1.y) };
};

/** 1 - sign·h·κ at t on a skeleton cubic: below 0 the side at half-width h folds there. @param {Vec[]} c @param {number} sign @param {number} h @param {number} t */
const foldAt = (c, sign, h, t) => {
  const d = cubicDerivative(c, t), speed = len(d);
  return 1 - sign * h * (speed > 1e-6 * Math.max(dist(c[0], c[3]), 1) ? cross(d, cubicSecond(c, t)) / speed ** 3 : 0);
};

/**
 * The ends of one segment's offset on one side (sign +1 left, -1 right), half-widths h0 and h1 at its
 * ends, with the offset's own end tangents. The offset is O(t) = B(t) + sign*h(t)*n(t), h linear in t
 * and n the left normal, so O' = T*|B'|*(1 - sign*h*kappa) + sign*h'*n (n' = -kappa*|B'|*T). With
 * a constant width that is the skeleton's tangent; a width that changes along the segment tilts it,
 * and handles laid along the skeleton's tangent then bow the side past its nodes. Where the inner
 * side folds (sign*h*kappa past 1, a curve tighter than half the width) the true tangent turns back,
 * and the offset follows it, as the exact offset does; where a handle sits on its node (|B'| about 0)
 * the chord stands in for the speed. A level or plumb
 * skeleton tangent is kept too: the node is an extremum, and its offset must stay one.
 * @param {SkeletonSegment} seg
 * @param {number} sign
 * @param {number} h0
 * @param {number} h1
 * @param {[boolean, boolean]} [free] whether the start and the end give up a level or plumb tangent (freeEnds): the exact
 *   tangent then, or on a fold the secant to where the side stops folding
 * @returns {{ q0: Vec, q3: Vec, t0: Vec, t1: Vec }}
 */
function offsetEnds(seg, sign, h0, h1, free = NOT_FREE) {
  const c = seg.c;
  const T0 = tangent(c, 0), T1 = tangent(c, 1);
  const q0 = add(c[0], scale(left(T0), sign * h0));
  const q3 = add(c[3], scale(left(T1), sign * h1));
  if (seg.type === 'line') { const d = len(sub(q3, q0)) > 1e-9 ? norm(sub(q3, q0)) : T0; return { q0, q3, t0: d, t1: d }; }
  const chord = dist(c[0], c[3]);
  /** 1 - sign·h·κ at t: below 0 the side folds there. @param {number} t */
  const fAt = (t) => foldAt(c, sign, h0 + (h1 - h0) * t, t);
  /** @param {0 | 1} t @param {Vec} T @param {number} h */
  const along = (t, T, h) => {
    const axis = Math.abs(T.x) < LEVEL || Math.abs(T.y) < LEVEL;
    if (axis && !free[t]) return T;
    const d = cubicDerivative(c, t), speed = len(d);
    const f = fAt(t);
    if (axis && f < FOLD_FREE) {
      // A free end on a fold: the secant to the exact offset where the side stops folding, so the counter has a corner
      // there rather than a side that runs a few units the wrong way and back (#339).
      for (let k = 1; k <= 64; k++) {
        const u = t === 0 ? k / 64 : 1 - k / 64;
        if (fAt(u) <= FOLD_FREE) continue;
        const du = cubicDerivative(c, u), o = add(cubicAt(c, u), scale(left(len(du) > 1e-9 ? norm(du) : T), sign * (h0 + (h1 - h0) * u)));
        const end = t === 0 ? add(c[0], scale(left(T), sign * h0)) : add(c[3], scale(left(T), sign * h1));
        const v = t === 0 ? sub(o, end) : sub(end, o);
        if (len(v) > 1e-9) return norm(v);
        break;
      }
      // No secant: the whole segment folds (a half-width past the radius all along it). The end then takes the exact
      // tangent below, which the fold turns backward; that is the direction the whole folded side runs, so its piece
      // has a triangle. Keeping the level or plumb tangent there instead left zero handles at half-widths of 1.1 and
      // 1.2 times the radius (the fold sweep in test/stroke.test.js; Fable's review of PR #462, note 4).
    }
    const v = add(scale(T, (speed > 1e-6 * Math.max(chord, 1) ? speed : chord) * f), scale(left(T), sign * (h1 - h0)));
    return len(v) > 1e-9 ? norm(v) : T;
  };
  return { q0, q3, t0: along(0, T0, h0), t1: along(1, T1, h1) };
}

/**
 * Offset of one segment on one side, from its ends (offsetEnds, after a smooth join has matched the
 * tangents on either side of it). The handles keep the end tangents and their lengths are solved so
 * the curve's midpoint lands on the exact offset of the skeleton's midpoint; when that has no good
 * solution, the control polygon is offset leg by leg (Tiller and Hanson, 1984) and its handles are
 * projected onto the end tangents. Either way a handle is then kept inside its triangle.
 * @param {SkeletonSegment} seg
 * @param {number} sign
 * @param {number} h0
 * @param {number} h1
 * @param {{ q0: Vec, q3: Vec, t0: Vec, t1: Vec }} ends
 * @param {{ clamped: number, short: number }} tally handles cut back into their triangle, and those the floor kept past it
 * @returns {Piece}
 */
function offsetSegment(seg, sign, h0, h1, { q0, q3, t0, t1 }, tally) {
  const c = seg.c;
  if (seg.type === 'line') return { type: 'line', p0: q0, p3: q3, t0, t1 };
  /** @param {number} a @param {number} b @returns {Piece} */
  const piece = (a, b) => {
    const k = handlesInTriangle(q0, t0, a, q3, scale(t1, -1), b);
    tally.clamped += k.clamped; tally.short += k.short;
    return { type: 'cubic', p0: q0, c1: add(q0, scale(t0, k.a)), c2: sub(q3, scale(t1, k.b)), p3: q3, t0, t1 };
  };
  // Exact offset of the midpoint.
  const mid = cubicAt(c, 0.5);
  const md = cubicDerivative(c, 0.5);
  const m = len(md) > 1e-9 ? add(mid, scale(left(norm(md)), sign * (h0 + h1) / 2)) : mid;
  // B(0.5) = (q0 + q3) / 2 + 3/8 (a t0 - b t1)  =>  a t0 - b t1 = 8/3 (m - (q0 + q3) / 2)
  const rhs = scale(sub(m, lerp(q0, q3, 0.5)), 8 / 3);
  const det = cross(t0, scale(t1, -1));
  const l0 = dist(c[0], c[1]), l1 = dist(c[3], c[2]);
  const span = dist(q0, q3);
  if (Math.abs(det) > 1e-6) {
    const a = cross(rhs, scale(t1, -1)) / det;
    const b = cross(t0, rhs) / det;
    if (a > 0 && b > 0 && a < 2 * span && b < 2 * span) return piece(a, b);
  }
  // Tiller-Hanson: offset each leg of the control polygon and intersect neighbours.
  /** @param {number} k */
  const hAt = (k) => h0 + (h1 - h0) * (k / 3);
  const legs = /** @type {[Vec, Vec, number, number][]} */ ([[c[0], c[1], 0, 1], [c[1], c[2], 1, 2], [c[2], c[3], 2, 3]]).map(([a, b, i, j]) => {
    const d = len(sub(b, a)) > 1e-9 ? norm(sub(b, a)) : (i === 0 ? tangent(c, 0) : j === 3 ? tangent(c, 1) : norm(sub(c[3], c[0])));
    return { a: add(a, scale(left(d), sign * hAt(i))), b: add(b, scale(left(d), sign * hAt(j))), d };
  });
  /** @param {{ a: Vec, d: Vec }} L @param {{ a: Vec, d: Vec }} M @param {Vec} fallback @returns {Vec} */
  const meet = (L, M, fallback) => {
    const hit = lineIntersection(L.a, L.d, M.a, M.d);
    return hit && Math.abs(cross(L.d, M.d)) > PARALLEL ? hit.point : fallback;
  };
  const c1 = l0 < 1e-9 ? q0 : meet(legs[0], legs[1], legs[0].b);
  const c2 = l1 < 1e-9 ? q3 : meet(legs[1], legs[2], legs[2].a);
  // The handles go along the end tangents, as long as the polygon's reach along them (a third of the
  // span when that is not ahead), so a smooth join stays smooth.
  const a = dot(sub(c1, q0), t0), b = dot(sub(q3, c2), t1);
  return piece(a > 1e-6 ? a : span / 3, b > 1e-6 ? b : span / 3);
}

/** One cubic arc from a to b around center, turning by `turn` degrees (sign gives the direction).
 * @param {Vec} center
 * @param {Vec} a
 * @param {Vec} b
 * @returns {[Vec, Vec]}
 */
function arc(center, a, b) {
  const ra = sub(a, center), rb = sub(b, center);
  const theta = Math.atan2(cross(ra, rb), dot(ra, rb));
  const k = (4 / 3) * Math.tan(theta / 4);
  return [add(a, scale(left(ra), k)), sub(b, scale(left(rb), k))];
}

/** The part of a skeleton segment between t = ta and t = tb, as a segment of the same type.
 * @param {SkeletonSegment} seg @param {number} ta @param {number} tb @returns {SkeletonSegment}
 */
function subSegment(seg, ta, tb) {
  const at = (/** @type {number} */ t) => cubicAt(seg.c, t);
  if (seg.type === 'line') { const p = lerp(seg.c[0], seg.c[3], ta), q = lerp(seg.c[0], seg.c[3], tb); return { ...seg, c: [p, lerp(p, q, 1 / 3), lerp(p, q, 2 / 3), q] }; }
  // A cubic's part: its ends, with end derivatives scaled by the part's share of t.
  const k = (tb - ta) / 3, p0 = at(ta), p3 = at(tb);
  return { ...seg, c: [p0, add(p0, scale(cubicDerivative(seg.c, ta), k)), sub(p3, scale(cubicDerivative(seg.c, tb), k)), p3] };
}

/**
 * Whether a side stops short of a round cap, and where: the rule that a node exists only where its handles survive
 * rounding (#339). The arc from the side's end to the cap's first level or plumb node turns by delta degrees, with
 * handles of (4/3)·tan(delta/4)·h; under EASE_HANDLE units the side stops at A, about h·delta (at least 3 units, at
 * most a third of the side) short of its end, and one cubic carries the turn on to the extreme (capPoints). Decided per
 * master: it moves A and adds no node, so every master keeps the same points.
 * @param {SkeletonSegment} seg the first or last skeleton segment
 * @param {number} sign +1 left side, -1 right
 * @param {number} ha half-width at the segment's start
 * @param {number} hb half-width at its end
 * @param {'start' | 'end'} which
 * @param {number} delta degrees from the side's end to the cap's nearest node
 * @param {'from' | 'to'} role whether the cap turns out of this side (its first node follows) or into it (its last node comes before)
 * @returns {{ t: number, e: number, fits: boolean } | null} t: A's skeleton parameter; e: how far the extreme sits inside
 *   the circle; fits: whether the eased cubic has room for handles that survive the grid (strokePlan leaves out a
 *   node where it does not)
 */
function easeAt(seg, sign, ha, hb, which, delta, role) {
  const h = which === 'end' ? hb : ha;
  if (!(delta > 0) || (4 / 3) * Math.tan((delta * Math.PI) / 720) * h >= EASE_HANDLE) return null;
  // The side's exact end S and its direction toward the cap there (a width that changes tilts it off the circle's tangent).
  const ends = offsetEnds(seg, sign, ha, hb);
  const S = which === 'end' ? ends.q3 : ends.q0;
  const center = seg.c[which === 'end' ? 3 : 0], r0 = norm(sub(S, center));
  // The cap's node: delta degrees on around the circle from S (before S, for the side the cap turns into).
  const a = Math.atan2(r0.y, r0.x) + ((role === 'from' ? 1 : -1) * delta * Math.PI) / 180, rX = { x: Math.cos(a), y: Math.sin(a) };
  const v = scale(left(rX), role === 'from' ? -1 : 1); // the extreme's handle direction, back toward the side
  const toward = which === 'end' ? ends.t1 : scale(ends.t0, -1);
  // Move the extreme inward by as little as lets its handle line cross the side's EASE_REACH from it; A then stops far
  // enough back that its own handle has as much room.
  // At EASE_SLACK without that room, the extreme stays there with what room it has; with no crossing at all, no easing.
  // Where the two lines are nearly parallel (delta a hundredth of a degree), a fiftieth of EASE_SLACK moves the crossing
  // tens of units back, which set A that far back on one side and not the other and turned a thin stroke's outline
  // clockwise (#339, Fable's review of PR #462). So the step that first reaches is halved down to the least e that does:
  // the crossing is then EASE_REACH_AXIS from the extreme, and A's set-back stays within a few units of S.
  const hitAt = (/** @type {number} */ x) => lineIntersection(add(center, scale(rX, h - x)), v, S, toward);
  let e = 0, z = 0, crossed = false;
  for (let k = 0; k <= 50; k++) {
    e = (EASE_SLACK * k) / 50;
    const hit = hitAt(e);
    if (!hit || hit.s <= 0) continue;
    z = hit.u; crossed = true;
    if (hit.s >= EASE_REACH_AXIS) {
      let lo = k > 0 ? (EASE_SLACK * (k - 1)) / 50 : e, hi = e;
      for (let i = 0; i < 40 && hi - lo > 1e-9; i++) { const m = (lo + hi) / 2, hm = hitAt(m); if (hm && hm.s >= EASE_REACH_AXIS) hi = m; else lo = m; }
      e = hi; z = /** @type {{ u: number }} */ (hitAt(hi)).u;
      break;
    }
  }
  if (!crossed) return null;
  /** The exact offset at t. @param {number} t */
  const O = (t) => { const d = cubicDerivative(seg.c, t); const n = len(d) > 1e-9 ? left(norm(d)) : left(tangent(seg.c, t < 0.5 ? 0 : 1)); return add(cubicAt(seg.c, t), scale(n, sign * (ha + (hb - ha) * t))); };
  const tEnd = which === 'end' ? 1 : 0;
  let length = 0;
  for (let k = 1, prev = O(0); k <= 64; k++) { const q = O(k / 64); length += dist(prev, q); prev = q; }
  const want = Math.min(Math.max((h * delta * Math.PI) / 180, 3, EASE_REACH - z), length / 3);
  // Walk in from the end until the offset is `want` away, then halve the step.
  let lo = tEnd, hi = tEnd;
  for (let k = 1; k <= 64; k++) { hi = which === 'end' ? 1 - k / 64 : k / 64; if (dist(O(hi), S) >= want) break; lo = hi; }
  for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if (dist(O(m), S) < want) lo = m; else hi = m; }
  const t = (lo + hi) / 2;
  if (!(t > 0 && t < 1)) return null;
  // The side must not have its own extreme toward the cap's node near A, from a few units before A to S: addExtremes
  // would split the side there, a unit or two from A, into a piece whose handles round onto their nodes (a two-master
  // fuzz, 16 December 2026). Such an end does not fit.
  let from = t;
  for (let k = 1; k <= 64; k++) { from = tEnd === 1 ? t * (1 - k / 64) : t + (1 - t) * (k / 64); if (dist(O(from), O(t)) >= EASE_EXTREME_ROOM) break; }
  let turnsBack = false;
  for (let k = 0, prev = NaN, sgn = 0; k <= 48; k++) {
    const y = dot(O(from + ((tEnd - from) * k) / 48), rX);
    if (k > 0) { const d = Math.sign(Math.round((y - prev) * 1e6)); if (d && sgn && d !== sgn) turnsBack = true; if (d) sgn = d; }
    prev = y;
  }
  if (turnsBack) return { t, e, fits: false };
  // Whether the eased cubic has room: its handles, as capPoints draws them (easeHandles), neither round onto their nodes
  // nor leave their triangle once rounded. A side that folds at its end, or meets the cap at a corner (a width that
  // changes fast tilts it), can run past the extreme's line first, or cross it too soon.
  const part = which === 'end' ? subSegment(seg, 0, t) : subSegment(seg, t, 1), hA = ha + (hb - ha) * t;
  const pe = which === 'end' ? offsetEnds(part, sign, ha, hA) : offsetEnds(part, sign, hA, hb);
  const A = which === 'end' ? pe.q3 : pe.q0, dirA = which === 'end' ? pe.t1 : scale(pe.t0, -1);
  const X = add(center, scale(rX, h - e)), tri = lineIntersection(A, dirA, X, v);
  if (!tri || tri.s <= 0 || tri.u <= 0) return { t, e, fits: false };
  const k = handlesInTriangle(A, dirA, (2 / 3) * tri.s, X, v, (2 / 3) * tri.u);
  const a0 = snap(A), a1 = sub(snap(add(A, scale(dirA, k.a))), a0), x0 = snap(X), x1 = sub(snap(add(X, scale(v, k.b))), x0);
  if (len(a1) === 0 || len(x1) === 0) return { t, e, fits: false };
  const hit = lineIntersection(a0, a1, x0, x1);
  if (hit && hit.s > 0 && hit.u > 0 && (hit.s < 1 - 1e-6 || hit.u < 1 - 1e-6)) return { t, e, fits: false };
  // Nor an extremum inside it (A's side may dip before it turns), where addExtremes would split off a piece a fraction
  // of a unit long; with the node left out, addExtremes puts the extreme on the arc instead.
  const q = [A, add(A, scale(dirA, k.a)), add(X, scale(v, k.b)), X];
  return { t, e, fits: ![...cubicExtrema(q, 'x'), ...cubicExtrema(q, 'y')].some((u) => u > 0.02 && u < 0.98) };
}

/**
 * One side's exact offset of a skeleton segment, O(t) = B(t) + sign·h(t)·n(t), with its derivative (offsetEnds) and
 * 1 - sign·h·κ, below 0 where the side folds.
 * @param {SkeletonSegment} seg @param {number} sign @param {number} ha @param {number} hb
 */
function exactSide(seg, sign, ha, hb) {
  const c = seg.c, chord = dist(c[0], c[3]);
  const T = (/** @type {number} */ t) => { const d = cubicDerivative(c, t); return len(d) > 1e-9 ? norm(d) : tangent(c, t < 0.5 ? 0 : 1); };
  const h = (/** @type {number} */ t) => ha + (hb - ha) * t;
  return {
    at: (/** @type {number} */ t) => add(cubicAt(c, t), scale(left(T(t)), sign * h(t))),
    d: (/** @type {number} */ t) => {
      const speed = len(cubicDerivative(c, t)), tt = T(t);
      return add(scale(tt, (speed > 1e-6 * Math.max(chord, 1) ? speed : chord) * foldAt(c, sign, h(t), t)), scale(left(tt), sign * (hb - ha)));
    },
    fold: (/** @type {number} */ t) => foldAt(c, sign, h(t), t),
  };
}

/**
 * Where a side's exact offset has its own level or plumb point near a node: walking from t0 toward t1, the first t at which
 * the side stops moving along `axis` (the unit normal of that level or plumb line), within `reach` units of arc. Null where
 * there is none, or where the side folds on the way (1 - sign·h·κ at 0 or under: a fold, not a tilt). That fold test is a
 * safeguard: the fold gates of capExtremeStop and moveOntoExtremes decide every case found (Fable's review of #482, note 3).
 * @param {ReturnType<typeof exactSide>} side @param {number} t0 @param {number} t1 @param {Vec} axis @param {number} reach
 * @returns {{ t: number, arc: number } | null}
 */
function axisPointNear(side, t0, t1, axis, reach) {
  const steps = 256, g = (/** @type {number} */ t) => dot(side.d(t), axis);
  let prev = t0, p = side.at(t0), arc = 0, sgn = 0;
  for (let k = 1; k <= steps; k++) {
    const t = t0 + ((t1 - t0) * k) / steps;
    if (side.fold(t) <= 0) return null;
    const q = side.at(t);
    arc += dist(p, q); p = q;
    if (arc > reach) return null;
    const v = Math.sign(g(t));
    if (!sgn) { sgn = v; prev = t; continue; }
    if (v && v !== sgn) {
      let lo = prev, hi = t;
      for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (Math.sign(g(m)) === sgn) lo = m; else hi = m; }
      const tE = (lo + hi) / 2;
      return { t: tE, arc: arc - dist(side.at(tE), q) };
    }
    prev = t;
  }
  return null;
}

/** Samples of a side's exact offset from t0 to t1, n + 1 of them. @param {ReturnType<typeof exactSide>} side @param {number} t0 @param {number} t1 @param {number} [n] @returns {Vec[]} */
const sideSamples = (side, t0, t1, n = 24) => Array.from({ length: n + 1 }, (_, k) => side.at(t0 + ((t1 - t0) * k) / n));

/**
 * The cubic from p, leaving along d0, to q, arriving along d1, fitted to samples of the outline it stands for (fitCubic),
 * then kept in its triangle once rounded (handlesInTriangle). Null where it strays more than EXTREME_FIT from the samples
 * (before rounding, both ways). Its callers test the extrema: capExtremeStop on the cubic, moveOntoExtremes once rounded
 * (gridSound).
 * @param {Vec[]} samples from p to q @param {Vec} d0 @param {Vec} d1
 * @param {{ clamped: number, short: number }} tally
 * @returns {{ a: number, b: number, c: Vec[] } | null} a, b: handle lengths along d0 from p and back along d1 from q
 */
function fitAlong(samples, d0, d1, tally) {
  const p = samples[0], q = samples[samples.length - 1];
  const f = fitCubic(samples, d0, scale(d1, -1));
  const a0 = dot(sub(f[1], p), d0), b0 = dot(sub(q, f[2]), d1);
  if (!(a0 > 0 && b0 > 0)) return null;
  const k = handlesInTriangle(p, d0, a0, q, scale(d1, -1), b0);
  const c = [p, add(p, scale(d0, k.a)), sub(q, scale(d1, k.b)), q];
  const curve = Array.from({ length: 65 }, (_, i) => cubicAt(c, i / 64));
  if (Math.max(farthest(curve, samples), farthest(samples, curve)) > EXTREME_FIT) return null;
  tally.clamped += k.clamped; tally.short += k.short;
  return { a: k.a, b: k.b, c };
}

/** The largest distance from a point of `from` to the polyline `to`. @param {Vec[]} from @param {Vec[]} to */
function farthest(from, to) {
  let worst = 0;
  for (const p of from) {
    let best = Infinity;
    for (let i = 0; i + 1 < to.length; i++) {
      const a = to[i], v = sub(to[i + 1], a), L = dot(v, v), u = L > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), v) / L)) : 0;
      best = Math.min(best, dist(p, add(a, scale(v, u))));
    }
    worst = Math.max(worst, best);
  }
  return worst;
}

/**
 * A round cap's junction moved onto the side's own extreme (#339, Idea's stroke 2): where the side, on its way into the
 * cap, has its own level or plumb point on the axis of the cap's nearest node within EXTREME_REACH units of where it meets
 * the cap (its end, or the eased A), it stops there, and one cubic carries it on to that node. Kept, addExtremes split the
 * side there a unit or two from the junction, into a piece whose handles rounded onto their nodes. The cubic is fitted to
 * the exact side from that point to its end and the arc on from there, so it moves the outline half a unit at most. It
 * moves where a side stops and adds no node, so it is decided in each master.
 * @param {SkeletonSegment} seg the first or last skeleton segment
 * @param {number} sign +1 left side, -1 right
 * @param {number} ha half-width at the segment's start
 * @param {number} hb half-width at its end
 * @param {'start' | 'end'} which
 * @param {number} delta degrees from the side's end to the cap's nearest node
 * @param {'from' | 'to'} role as easeAt
 * @param {{ t: number, e: number } | null} eased where easeAt stops the side, if it does
 * @param {number} limit how far into the segment the search may go: the t where the side's piece starts (for the end cap) or ends
 * @param {{ moved: number, missed: number }} [count] counts a side with such a point whose cubic did not fit
 * @returns {{ t: number, e: number, fits: boolean, a: number, b: number, dir: Vec } | null} t: where the side stops; a, b:
 *   the cubic's handle lengths at that point and at the cap's node; dir: the side's direction there, toward the cap
 */
function capExtremeStop(seg, sign, ha, hb, which, delta, role, eased, limit, count) {
  const h = which === 'end' ? hb : ha, center = seg.c[which === 'end' ? 3 : 0], tEnd = which === 'end' ? 1 : 0;
  const side = exactSide(seg, sign, ha, hb), S = side.at(tEnd), r0 = norm(sub(S, center));
  const ang = Math.atan2(r0.y, r0.x) + ((role === 'from' ? 1 : -1) * delta * Math.PI) / 180, rX = { x: Math.cos(ang), y: Math.sin(ang) };
  if (!(Math.abs(rX.x) < 1e-4 || Math.abs(rX.y) < 1e-4)) return null; // the tip of a plan with no turns
  const axis = Math.abs(rX.x) < 1e-4 ? 'y' : 'x', rN = axis === 'y' ? P(0, Math.sign(rX.y)) : P(Math.sign(rX.x), 0);
  // The side must be moving toward the node's line where it meets the cap, or the junction is the extreme itself.
  const toCap = (/** @type {number} */ t) => (which === 'end' ? side.d(t) : scale(side.d(t), -1));
  if (!(dot(toCap(tEnd), rN) > 0)) return null;
  const tA = eased ? eased.t : tEnd;
  let toA = 0;
  for (let k = 1, prev = S; k <= 32; k++) { const q = side.at(tEnd + ((tA - tEnd) * k) / 32); toA += dist(prev, q); prev = q; }
  const hit = axisPointNear(side, tEnd, limit, rN, toA + EXTREME_REACH);
  if (!hit || Math.abs(hit.arc - toA) > EXTREME_REACH) return null;
  const tE = hit.t, E = side.at(tE), dir = norm(sub(toCap(tE), scale(rN, dot(toCap(tE), rN))));
  // What is left of the side, from the stop back to limit, does not fold, and drawn as expandStroke draws it keeps its
  // handles off their nodes once rounded: a stub of 1.7 units and one of 3.2 kept a handle on its node, and a side that folds
  // there kept one after addExtremes (Fable's review of #482; tests hold each). A floor of 3 units of arc, tried beside
  // these, decided no stroke they do not and left more findings after addExtremes in a two-curve fuzz, so it was dropped.
  const folds = Array.from({ length: 33 }, (_, i) => side.fold(tE + ((limit - tE) * i) / 32)).some((f) => f <= 0);
  const [ta, tb] = which === 'end' ? [limit, tE] : [tE, limit], hAt = (/** @type {number} */ t) => ha + (hb - ha) * t;
  const part = subSegment(seg, ta, tb), ends = offsetEnds(part, sign, hAt(ta), hAt(tb));
  if (which === 'end') ends.t1 = dir; else ends.t0 = scale(dir, -1);
  const kept = cubicOf(offsetSegment(part, sign, hAt(ta), hAt(tb), ends, { clamped: 0, short: 0 })).map(snap);
  if (folds || dist(kept[0], kept[1]) === 0 || dist(kept[2], kept[3]) === 0) {
    if (count) count.missed++;
    return null;
  }
  // X: the cap's node, where easeAt put it; v: its handle's direction, back toward the side.
  const e = eased ? eased.e : 0, X = add(center, scale(rX, h - e)), v = scale(left(rX), role === 'from' ? -1 : 1);
  // Samples: the side from E to its end, then the circle from there to the node.
  const sweep = Math.atan2(cross(r0, rX), dot(r0, rX));
  const samples = [...sideSamples(side, tE, tEnd), ...Array.from({ length: 24 }, (_, k) => { const a = Math.atan2(r0.y, r0.x) + (sweep * (k + 1)) / 24; return add(center, P(h * Math.cos(a), h * Math.sin(a))); })];
  samples[samples.length - 1] = X;
  const fit = fitAlong(samples, dir, scale(v, -1), { clamped: 0, short: 0 });
  // As easeAt asks of its cubic: handles that neither round onto their nodes (this decides a test) nor leave their triangle
  // once rounded (a safeguard: no stroke found decides on it).
  const e0 = snap(E), e1 = fit && sub(snap(fit.c[1]), e0), x0 = snap(X), x1 = fit && sub(snap(fit.c[2]), x0);
  const crossed = fit && e1 && x1 && lineIntersection(e0, e1, x0, x1);
  // Nor an extremum inside it on the other axis either, as easeAt's cubic (a safeguard: no stroke found decides on it).
  const other = fit && cubicExtrema(fit.c, axis === 'y' ? 'x' : 'y').some((t) => t > 0.02 && t < 0.98);
  if (!fit || !e1 || !x1 || other || len(e1) === 0 || len(x1) === 0 || (crossed && crossed.s > 0 && crossed.u > 0 && (crossed.s < 1 - 1e-6 || crossed.u < 1 - 1e-6))) {
    if (count) count.missed++;
    return null;
  }
  return { t: tE, e, fits: true, a: fit.a, b: fit.b, dir };
}

/** The outline's direction going counterclockwise around a cap's centre at q. @param {Vec} at @param {Vec} q */
const tangentAround = (at, q) => left(norm(sub(q, at)));

/**
 * Handles for the cubic from p (travelling dp) to q (arriving travelling dq): two thirds of the way to where their lines
 * cross, as a circular arc's are near enough, then kept in their triangle once rounded (handlesInTriangle).
 * @param {Vec} p @param {Vec} dp @param {Vec} q @param {Vec} dq @param {{ clamped: number, short: number }} tally
 * @returns {[Vec, Vec]}
 */
function easeHandles(p, dp, q, dq, tally) {
  const back = scale(dq, -1), hit = lineIntersection(p, dp, q, back);
  let a = dist(p, q) / 3, b = a;
  if (hit && hit.s > 0 && hit.u > 0) { a = (2 / 3) * hit.s; b = (2 / 3) * hit.u; }
  const k = handlesInTriangle(p, dp, a, q, back, b);
  tally.clamped += k.clamped; tally.short += k.short;
  return [add(p, scale(dp, k.a)), add(q, scale(back, k.b))];
}

/**
 * The structural choice for a join on one side.
 * @param {SkeletonSegment} segIn
 * @param {SkeletonSegment} segOut
 * @param {'left' | 'right'} side
 * @param {string} join
 * @returns {JoinKind}
 */
function joinKind(segIn, segOut, side, join) {
  const tIn = tangent(segIn.c, 1), tOut = tangent(segOut.c, 0);
  const turn = signedTurn(tIn, tOut); // positive: the skeleton turns left
  if (Math.abs(turn) < SMOOTH_TURN) return 'merge';
  const outer = (turn > 0 && side === 'right') || (turn < 0 && side === 'left');
  const lines = segIn.type === 'line' && segOut.type === 'line';
  if (!outer) return lines ? 'intersect' : 'pivot';
  if (join === 'round') return 'round';
  if (join === 'bevel') return 'bevel';
  const ratio = 1 / Math.cos((Math.abs(turn) * Math.PI) / 360);
  if (ratio > MITER_LIMIT) return 'bevel';
  return lines ? 'intersect' : 'miter';
}

/**
 * Whether the offset turns at join j on one side, given each segment's offset ends there: two curves whose
 * tangents differ by more than SHARE, or a line and a curve by more than SMOOTH.
 * @param {SkeletonSegment[]} segs
 * @param {{ t0: Vec, t1: Vec }[]} ends
 * @param {number} j
 */
function turnsAt(segs, ends, j) {
  const k = (j + 1) % segs.length, both = segs[j].type !== 'line' && segs[k].type !== 'line';
  return dot(ends[j].t1, ends[k].t0) < Math.cos(both ? SHARE : SMOOTH);
}

/**
 * The level or plumb segment ends on one side that give up their axis (offsetEnds): where the side folds there (1 -
 * sign·h·κ under FOLD_FREE) beside a line of the same direction. The line carries the extreme, so the curve may take the
 * secant past its fold and meet it at a corner; kept level, the curve's side ran a few units the wrong way and back,
 * which addExtremes split into pieces whose handles round to nothing (#339). Between two curves the node itself is the
 * extreme, so it keeps its axis. Keys are `segment:end`.
 * @param {SkeletonSegment[]} segs
 * @param {number} sign
 * @param {number[]} widths
 * @returns {string[]}
 */
function freeEnds(segs, sign, widths) {
  /** @type {string[]} */
  const out = [];
  segs.forEach((seg, k) => {
    if (seg.type === 'line') return;
    for (const end of /** @type {(0 | 1)[]} */ ([0, 1])) {
      const T = tangent(seg.c, end);
      if (!(Math.abs(T.x) < LEVEL || Math.abs(T.y) < LEVEL)) continue;
      const next = segs[end ? (k + 1) % segs.length : (k - 1 + segs.length) % segs.length];
      const beside = next !== seg && next.type === 'line' && (end ? next.a === seg.b : next.b === seg.a) && Math.abs(cross(T, tangent(next.c, 0))) < LEVEL;
      if (!beside) continue;
      if (foldAt(seg.c, sign, (end ? widths[seg.b] : widths[seg.a]) / 2, end) < FOLD_FREE) out.push(`${k}:${end}`);
    }
  });
  return out;
}

/**
 * Decide joins and caps from geometry, and with the widths, which smooth nodes kink on a side.
 * @param {Skeleton} skeleton
 * @param {{ cap?: string[], join?: string, widths?: number[], masters?: { skeleton: Skeleton, widths: number[] }[] }} [options]
 *   masters: the skeleton and widths in every master, for the kinks (else the widths given, with this skeleton)
 * @returns {StrokePlan}
 */
export function strokePlan(skeleton, { cap = ['butt', 'butt'], join = 'miter', widths, masters } = {}) {
  const { segs } = skeletonSegments(skeleton.points, skeleton.closed);
  const n = segs.length;
  /** @type {StrokePlan['joins']} */
  const joins = [];
  const count = skeleton.closed ? n : n - 1;
  for (let j = 0; j < count; j++) {
    const a = segs[j], b = segs[(j + 1) % n];
    joins.push({ left: joinKind(a, b, 'left', join), right: joinKind(a, b, 'right', join) });
  }
  // A smooth skeleton node whose offset turns by a corner on one side (the width's rate of change differs
  // across it) is a kink there: one node, typed corner, each piece keeping its own tangent. It is a kink
  // when it turns in any master, so the node has one type in every master and none is pulled off its offset.
  // A level or plumb end that gives up its axis in any master gives it up in all (freeEnds), so the kinks below see it.
  const shapes = masters ?? (widths ? [{ skeleton, widths }] : []);
  /** @type {SkeletonSegment[][]} */
  const owns = [];
  for (const shape of shapes) {
    try { owns.push(skeletonSegments(shape.skeleton.points, shape.skeleton.closed).segs); } catch { owns.push([]); } // refused, with its master named, when it is expanded
  }
  /** @type {{ left: string[], right: string[] }} */
  const free = { left: [], right: [] };
  shapes.forEach((shape, m) => {
    if (owns[m].length !== n) return;
    for (const [sign, side] of /** @type {[number, 'left' | 'right'][]} */ ([[1, 'left'], [-1, 'right']])) {
      for (const key of freeEnds(owns[m], sign, shape.widths)) if (!free[side].includes(key)) free[side].push(key);
    }
  });
  shapes.forEach((shape, m) => {
    const own = owns[m];
    if (!own.length) return;
    for (const [sign, side] of /** @type {[number, 'left' | 'right'][]} */ ([[1, 'left'], [-1, 'right']])) {
      const ends = own.map((seg, k) => offsetEnds(seg, sign, shape.widths[seg.a] / 2, shape.widths[seg.b] / 2, freeOf(free[side], k)));
      joins.forEach((jn, j) => { if (jn[side] === 'merge' && turnsAt(own, ends, j)) jn[side] = 'kink'; });
    }
  });
  const caps = skeleton.closed ? null : [0, 1].map((k) => {
    const want = cap[k];
    if (want !== 'horizontal' && want !== 'vertical') return want;
    const seg = k === 0 ? segs[0] : segs[n - 1];
    const t = tangent(seg.c, k === 0 ? 0 : 1);
    // A cut along y needs the stroke to cross it; nearly parallel ends fall back to butt.
    const across = want === 'horizontal' ? Math.abs(t.y) : Math.abs(t.x);
    return across > 0.2 ? want : 'butt';
  });
  // A round cap turns half a circle from the right side of its outward direction to the left. Its nodes go
  // where that arc is level or plumb, so the cap's extremes are nodes on a slanted end as on a square one.
  /** Each cap's turns as decided so far: the end cap of a one-segment stroke reads the start cap's. @type {(number[] | null)[]} */
  const decided = [];
  const capTurns = caps && caps.map((c, k) => {
    if (c !== 'round') return null;
    const t = tangent(k === 0 ? segs[0].c : segs[n - 1].c, k === 0 ? 0 : 1);
    const u = k === 0 ? scale(t, -1) : t;
    const a0 = Math.atan2(-u.x, u.y) * 180 / Math.PI;
    const turns = [];
    for (let m = Math.ceil((a0 + CAP_NODE_GAP) / 90) * 90; m < a0 + 180 - CAP_NODE_GAP; m += 90) turns.push(Math.round((m - a0) * 1000) / 1000);
    // A node so near a side that the arc between them must be eased (easeAt), in a master where no eased cubic keeps
    // its handles off their nodes and in their triangle once rounded, is left to the side's own end, as the 3-degree
    // gap did before #339: there the arc of a fraction of a degree had handles that rounded onto their nodes (a
    // two-master fuzz, 16 December 2026). That is a side that folds at its end, so it has no point to stop short at,
    // or one a changing width tilts past or too near the extreme's line.
    // Decided from every master, so the node is in all of them or in none. The cap turns out of the left side at the
    // start and out of the right side at the end.
    const [fromSign, toSign] = k === 0 ? [1, -1] : [-1, 1], which = k === 0 ? 'start' : 'end';
    const crowded = (/** @type {number} */ sign, /** @type {number} */ delta, /** @type {'from' | 'to'} */ role) => shapes.some((shape, m) => {
      const own = owns[m], seg = own.length === n ? own[k === 0 ? 0 : n - 1] : null;
      if (!seg) return false;
      const ha = shape.widths[seg.a] / 2, hb = shape.widths[seg.b] / 2;
      if ((4 / 3) * Math.tan((delta * Math.PI) / 720) * (k === 0 ? ha : hb) >= EASE_HANDLE) return false;
      // A side with its own extreme near A stops there instead (capExtremeStop), which may give the cubic room.
      /** @param {'start' | 'end'} w @param {number} d @param {'from' | 'to'} r @param {number} limit */
      const stopAt = (w, d, r, limit) => { const e = easeAt(seg, sign, ha, hb, w, d, r); return capExtremeStop(seg, sign, ha, hb, w, d, r, e, limit) ?? e; };
      // As expandStroke searches: the end cap of a one-segment stroke only as far back as where the same side stops at the
      // start cap, if it does (Fable's review of #482, note 4).
      const start = decided[0], other = k === 1 && n === 1 && start ? (sign === 1 ? stopAt('start', start[0], 'from', 1) : stopAt('start', 180 - start[start.length - 1], 'to', 1)) : null;
      return !stopAt(which, delta, role, other ? other.t : which === 'end' ? 0 : 1)?.fits;
    });
    if (turns.length > 1 && crowded(fromSign, turns[0], 'from')) turns.shift();
    if (turns.length > 1 && crowded(toSign, 180 - turns[turns.length - 1], 'to')) turns.pop();
    decided[k] = turns.length ? turns : [90];
    return decided[k];
  });
  // The inner side of two lines meets at their crossing only where that crossing lies inside both inner pieces, in every
  // master; elsewhere it goes through the skeleton node (pivot), as a curve's inner side does (#464).
  // Every master is read against the same joins and the pivots applied after, so the plan does not depend on master order.
  /** @type {[number, 'left' | 'right'][]} */
  const pivots = [];
  shapes.forEach((shape, m) => {
    const own = owns[m];
    if (own.length !== n) return;
    for (const [sign, side] of /** @type {[number, 'left' | 'right'][]} */ ([[1, 'left'], [-1, 'right']])) {
      for (const j of overshootingJoins(own, sign, side, shape.widths, joins, skeleton.closed ?? false, caps)) pivots.push([j, side]);
    }
  });
  for (const [j, side] of pivots) joins[j][side] = 'pivot';
  return { joins, caps, capTurns, ...(free.left.length || free.right.length ? { free } : {}) };
}

/**
 * The inner joins of two lines on one side whose crossing does not lie inside both inner pieces, in one master. Each piece
 * gives up a share of its length at each end: at an `intersect` join, the distance from its end back to the crossing (0
 * at an outer join, whose crossing lies ahead; an inner crossing that lies ahead of one piece by more than the half-width
 * at the join, or none at all, overshoots: that join pivots and its pieces give up nothing to it), and at an end a
 * `horizontal` or `vertical` cap cuts, the distance the cut slides its end back along the side. An inner `intersect` join
 * is kept only where, on both its pieces, its share and the share at the piece's other end together are no more than the
 * piece's length. Past that the crossing lies beyond a piece's far end (a hairpin's inner miter ran 1,821 units below its
 * legs, #464) or the two shares overlap (a short zigzag leg). Stemma's own inference; the pivot it falls back to is Skia's
 * inner join (`HandleInnerJoin` in Skia's SkStrokerPriv.cpp, main, read 16 December 2026).
 * @param {SkeletonSegment[]} segs
 * @param {number} sign
 * @param {'left' | 'right'} side
 * @param {number[]} widths
 * @param {StrokePlan['joins']} joins
 * @param {boolean} closed
 * @param {string[] | null} caps
 * @returns {number[]}
 */
function overshootingJoins(segs, sign, side, widths, joins, closed, caps) {
  const n = segs.length;
  const ends = segs.map((seg) => offsetEnds(seg, sign, widths[seg.a] / 2, widths[seg.b] / 2));
  const length = ends.map((e) => dist(e.q0, e.q3));
  const atStart = new Array(n).fill(0), atEnd = new Array(n).fill(0);
  /** @type {Map<number, boolean>} */
  const inner = new Map(), over = new Set();
  joins.forEach((jn, j) => {
    const k = (j + 1) % n;
    if (jn[side] !== 'intersect') return;
    const hit = lineIntersection(ends[j].q3, ends[j].t1, ends[k].q0, ends[k].t0);
    const turn = signedTurn(tangent(segs[j].c, 1), tangent(segs[k].c, 0));
    const isInner = (turn > 0 && side === 'left') || (turn < 0 && side === 'right');
    inner.set(j, isInner);
    // An inner crossing that lies ahead of one piece by more than the half-width there (a tapered hairpin's turn), or
    // nowhere at all, overshoots: the join itself pivots and gives its neighbours no share, so each is judged on its own.
    // Ahead of one piece by less is a gentle turn between tapered pieces, whose corner is sound. Ahead of both pieces is a
    // safeguard only: in 200,000 random strokes every such join was already ahead of one piece by 1.08 half-widths or more
    // (Fable's review of #479), so no test holds it.
    if (isInner && (!hit || (hit.s > 1e-9 && hit.u < -1e-9) || hit.s > widths[segs[j].b] / 2 || -hit.u > widths[segs[k].a] / 2)) { over.add(j); return; }
    if (!hit) return;
    atEnd[j] = Math.max(0, -hit.s);
    atStart[k] = Math.max(0, hit.u);
  });
  if (!closed && caps) {
    // A horizontal or vertical cap slides the side's end along the skeleton's end tangent T onto the line through the
    // skeleton's end (applyCut); the share is how far that moves the end along the side's own direction d.
    const cut = (/** @type {string} */ cap, /** @type {Vec} */ at, /** @type {Vec} */ from, /** @type {Vec} */ T, /** @type {Vec} */ d) => {
      if (cap !== 'horizontal' && cap !== 'vertical') return 0;
      const axis = cap === 'horizontal' ? 'y' : 'x';
      return Math.abs(T[axis]) > 1e-9 ? ((at[axis] - from[axis]) / T[axis]) * (T.x * d.x + T.y * d.y) : 0;
    };
    const first = segs[0], lastSeg = segs[n - 1];
    if (first.type === 'line') atStart[0] += Math.max(0, cut(caps[0], first.c[0], ends[0].q0, tangent(first.c, 0), ends[0].t0));
    if (lastSeg.type === 'line') atEnd[n - 1] += Math.max(0, -cut(caps[1], lastSeg.c[3], ends[n - 1].q3, tangent(lastSeg.c, 1), ends[n - 1].t1));
  }
  const fits = (/** @type {number} */ k) => atStart[k] + atEnd[k] <= length[k];
  return [...inner].filter(([j, isInner]) => isInner && (over.has(j) || !(fits(j) && fits((j + 1) % n)))).map(([j]) => j);
}

/**
 * Level or plumb nodes moved onto the side's own extreme (#339, Happy's and Idea's lettering, 17 December 2026). A merge
 * at a level or plumb skeleton node keeps its axis on both pieces (offsetEnds), but a width that changes across the node
 * tilts the exact offset there, so the side's own level or plumb point sits a few units off the node, inside a piece;
 * addExtremes split it there into a piece whose handles rounded onto their nodes. Where that point is within
 * EXTREME_REACH units of arc, the node moves along the side onto it and keeps its axis handle: the piece that now spans
 * the skeleton node is fitted to samples of the exact offset (fitAlong), its end tangents fixed, and the other piece is the
 * offset of the rest of its segment. Only a merge between two curves moves, never a kink, a corner or a freed end, and
 * no node is added, so it is decided in each master. Where the refit strays, or either piece would not survive rounding, the
 * node stays.
 * @param {SkeletonSegment[]} segs
 * @param {number} sign
 * @param {number[]} half half-widths per node
 * @param {{ q0: Vec, q3: Vec, t0: Vec, t1: Vec }[]} ends each piece's ends, changed where a node moves
 * @param {{ ta: number, tb: number }[]} ranges each piece's part of its segment, changed where a node moves
 * @param {JoinKind[]} joins this side's joins
 * @param {string[] | undefined} free this side's freed ends (freeEnds)
 * @param {{ clamped: number, short: number }} tally
 * @param {{ moved: number, missed: number }} count
 * @returns {Map<number, Piece>} the pieces fitted across a skeleton node, by segment
 */
function moveOntoExtremes(segs, sign, half, ends, ranges, joins, free, tally, count) {
  const n = segs.length;
  /** @type {Map<number, Piece>} */
  const spans = new Map();
  joins.forEach((kind, j) => {
    const k = (j + 1) % n, A = segs[j], B = segs[k];
    if (kind !== 'merge' || A.type === 'line' || B.type === 'line' || spans.has(j) || spans.has(k)) return;
    const T = tangent(A.c, 1), level = Math.abs(T.y) < LEVEL;
    if (!level && !(Math.abs(T.x) < LEVEL)) return;
    // A freed end keeps no axis to move along (a safeguard: no stroke found decides on it).
    if (freeOf(free, j)[1] || freeOf(free, k)[0]) return;
    const axis = level ? 'y' : 'x', rN = level ? P(0, 1) : P(1, 0), u = level ? P(Math.sign(T.x), 0) : P(0, Math.sign(T.y));
    const sideA = exactSide(A, sign, half[A.a], half[A.b]), sideB = exactSide(B, sign, half[B.a], half[B.b]);
    const ahead = ranges[k].ta === 0 ? axisPointNear(sideB, 0, ranges[k].tb, rN, EXTREME_REACH) : null;
    const behind = ranges[j].tb === 1 ? axisPointNear(sideA, 1, ranges[j].ta, rN, EXTREME_REACH) : null;
    // How far a piece strays from the exact offset of its part of the segment, both ways.
    const strayOf = (/** @type {Piece} */ pc, /** @type {Vec[]} */ exact) => {
      const c = cubicOf(pc), curve = Array.from({ length: 65 }, (_, i) => cubicAt(c, i / 64));
      return Math.max(farthest(curve, exact), farthest(exact, curve));
    };
    /** The piece on segment m, part ta to tb, with the given ends, as offsetSegment draws it. @param {number} m @param {number} ta @param {number} tb @param {{ q0: Vec, q3: Vec, t0: Vec, t1: Vec }} e */
    const drawn = (m, ta, tb, e) => {
      const seg = segs[m], ha = half[seg.a], hb = half[seg.b];
      return offsetSegment(ta === 0 && tb === 1 ? seg : subSegment(seg, ta, tb), sign, ha + (hb - ha) * ta, ha + (hb - ha) * tb, e, { clamped: 0, short: 0 });
    };
    // The rest of the other segment is drawn as before, and a long or tight curve's one-cubic offset may already be more
    // than half a unit off: it need only be no worse than the piece it replaces. The refit itself keeps to half a unit.
    const allow = (/** @type {number} */ m) => Math.max(EXTREME_FIT, strayOf(drawn(m, ranges[m].ta, ranges[m].tb, ends[m]), sideSamples(m === j ? sideA : sideB, ranges[m].ta, ranges[m].tb, 64)));
    const tries = /** @type {[boolean, { t: number, arc: number }][]} */ ([[true, ahead], [false, behind]].filter(([, h]) => h)).sort((p, q) => p[1].arc - q[1].arc);
    for (const [forward, hit] of tries) {
      // forward: the point is on segment k; piece j spans the node and piece k starts there. Else the other way round.
      const E = (forward ? sideB : sideA).at(hit.t);
      const samples = forward
        ? [...sideSamples(sideA, ranges[j].ta, 1), ...sideSamples(sideB, 0, hit.t).slice(1)]
        : [...sideSamples(sideA, hit.t, 1), ...sideSamples(sideB, 0, ranges[k].tb).slice(1)];
      if (forward) samples[0] = ends[j].q0; else samples[samples.length - 1] = ends[k].q3;
      const d0 = forward ? ends[j].t0 : u, d1 = forward ? u : ends[k].t1;
      // The rest of the other segment, from the moved node: no extreme of its own on the axis, and no further off its offset
      // than allowed. The fuzzes count only check's findings and cannot see what these guard: a rest drawn further off its
      // true offset than before (#391's kind: a part's side no longer matching its round to the unit) and a second extreme on
      // the axis just beside the moved node. On the free-form fuzz every stroke they refuse has its finding on main as well
      // (Fable's third review of #482).
      const rest = forward ? k : j, [ra, rb] = forward ? [hit.t, ranges[k].tb] : [ranges[j].ta, hit.t];
      const restExact = sideSamples(forward ? sideB : sideA, ra, rb, 64);
      const restEnds = forward ? { ...ends[k], q0: E, t0: u } : { ...ends[j], q3: E, t1: u };
      const restPiece = drawn(rest, ra, rb, restEnds);
      const restCubic = cubicOf(restPiece);
      if (cubicExtrema(restCubic, axis).some((t) => t > 0.02 && t < 0.98) || strayOf(restPiece, restExact) > allow(rest)) continue;
      // Once rounded, the rest keeps its handles off their nodes and inside their triangle (Fable's second review of #482, a
      // free-form fuzz: each decides a test). A floor of 3 units of arc on the rest, kept before this, decided no stroke this
      // does not and left one more zero handle in the two-curve fuzz, so it was dropped.
      if (!roundsClean(restCubic)) continue;
      // A side that folds anywhere along the piece that would span the node is a fold, not a tilt: left as it is (this decides
      // a test).
      const folds = (/** @type {ReturnType<typeof exactSide>} */ sd, /** @type {number} */ t0, /** @type {number} */ t1) => Array.from({ length: 33 }, (_, i) => sd.fold(t0 + ((t1 - t0) * i) / 32)).some((f) => f <= 0);
      if (forward ? folds(sideA, ranges[j].ta, 1) || folds(sideB, 0, hit.t) : folds(sideA, hit.t, 1) || folds(sideB, 0, ranges[k].tb)) continue;
      const fit = fitAlong(samples, d0, d1, tally);
      if (!fit) continue;
      // The refit, once rounded to the grid, gains no extremum that the piece it replaces lacked, else addExtremes splits it
      // there into a piece whose handles round onto their nodes: on the other axis this decides a test (Fable's review of
      // #482); on its own axis it is Fable's note 6 on the plan, tested once rounded against the piece it replaces, and a
      // safeguard, as is the handle on its node: no stroke found decides on either. Tested unrounded and on its own, the
      // own-axis gate refused three strokes of the two-curve fuzz and left a zero handle on each (Fable's second review).
      const span = forward ? j : k, was = cubicOf(drawn(span, ranges[span].ta, ranges[span].tb, ends[span]));
      if (!gridSound(fit.c, was)) continue;
      // Nor, once rounded, a handle past its triangle where the piece it replaces had none (Fable's third review of #482, a
      // free-form fuzz: this decides a test).
      if (!roundsClean(fit.c) && roundsClean(was)) continue;
      spans.set(forward ? j : k, { type: 'cubic', p0: fit.c[0], c1: fit.c[1], c2: fit.c[2], p3: fit.c[3], t0: d0, t1: d1 });
      if (forward) { ranges[k].ta = hit.t; ends[k].q0 = E; ends[k].t0 = u; ends[j].q3 = E; ends[j].t1 = u; }
      else { ranges[j].tb = hit.t; ends[j].q3 = E; ends[j].t1 = u; ends[k].q0 = E; ends[k].t0 = u; }
      count.moved++;
      return;
    }
    if (tries.length) count.missed++;
  });
  return spans;
}

/** A piece as a cubic's four points. @param {Piece} pc @returns {Vec[]} */
const cubicOf = (pc) => [pc.p0, pc.c1 ?? pc.p0, pc.c2 ?? pc.p3, pc.p3];

/**
 * Whether a cubic survives rounding to the unit grid as well as the piece it replaces: once rounded, neither handle sits on
 * its node, and it has no extremum inside it, on either axis, that the rounded piece it replaces lacked.
 * @param {Vec[]} c @param {Vec[]} was
 */
function gridSound(c, was) {
  const r = c.map(snap), w = was.map(snap), inside = (/** @type {Vec[]} */ q, /** @type {'x' | 'y'} */ ax) => cubicExtrema(q, ax).some((t) => t > 0.02 && t < 0.98);
  return dist(r[0], r[1]) > 0 && dist(r[2], r[3]) > 0 && (/** @type {('x' | 'y')[]} */ (['x', 'y'])).every((ax) => !(inside(r, ax) && !inside(w, ax)));
}

/**
 * Whether a cubic, once rounded to the unit grid, keeps both handles off their nodes and inside their triangle (the rules
 * `check` holds as zeroHandle and handleTriangle).
 * @param {Vec[]} c
 */
function roundsClean(c) {
  const r = c.map(snap);
  if (dist(r[0], r[1]) === 0 || dist(r[2], r[3]) === 0) return false;
  const hit = lineIntersection(r[0], sub(r[1], r[0]), r[3], sub(r[2], r[3]));
  return !(hit && hit.s > 0 && hit.u > 0 && (hit.s < 1 - 1e-6 || hit.u < 1 - 1e-6));
}

/** A segment's free ends from a plan's list. @param {string[] | undefined} list @param {number} k @returns {[boolean, boolean]} */
const freeOf = (list, k) => (list?.length ? [list.includes(`${k}:0`), list.includes(`${k}:1`)] : NOT_FREE);

/**
 * Expand a skeleton. widths: one width per skeleton node. Returns { paths, plan }
 * where each path is an addPath spec { closed: true, points: [[x, y, type], ...] },
 * outer contours counterclockwise and inner ones clockwise.
 * @param {Skeleton} skeleton
 * @param {{ widths: number[], cap?: string[], join?: string, plan?: StrokePlan }} options
 * @returns {{ paths: { closed: boolean, points: OutlinePoint[] }[], plan: StrokePlan, clamps: { clamped: number, short: number }, extremes: { moved: number, missed: number } }}
 *   clamps: handles cut back inside their triangle, and those left past it because the floor kept them off their node;
 *   extremes: level or plumb nodes and cap junctions moved onto the side's own extreme, and those left where the refit missed
 */
export function expandStroke(skeleton, { widths, cap = ['butt', 'butt'], join = 'miter', plan }) {
  const { nodes, segs } = skeletonSegments(skeleton.points, skeleton.closed);
  if (widths.length !== nodes.length) throw new Error(`widths has ${widths.length} values for ${nodes.length} skeleton nodes`);
  if (widths.some((w) => !(w > 0))) throw new Error('every stroke width must be above 0');
  const thePlan = plan ?? strokePlan(skeleton, { cap, join, widths });
  if (thePlan.joins.length !== (skeleton.closed ? segs.length : segs.length - 1)) throw new Error('the stroke plan does not fit this skeleton; the masters differ in structure');
  const half = widths.map((w) => w / 2);
  const clamps = { clamped: 0, short: 0 };
  const [capStart, capEnd] = thePlan.caps ?? ['butt', 'butt'];
  const [turnsStart, turnsEnd] = thePlan.capTurns ?? [null, null];
  const last = nodes.length - 1;
  /** Where each side stops short of a round cap (easeAt, capExtremeStop), on its first and last segment. @type {Record<'left' | 'right', { start?: CapStop, end?: CapStop }>} */
  const eased = { left: {}, right: {} };
  /** A level or plumb node or a cap junction moved onto the side's own extreme, and one the refit could not serve. */
  const extremes = { moved: 0, missed: 0 };
  if (!skeleton.closed) {
    // The end cap turns from the right side's end to the left side's; the start cap from the left side's start to the right side's.
    /** @param {SkeletonSegment} seg @param {number} sign @param {'start' | 'end'} which @param {number} delta @param {'from' | 'to'} role @param {CapStop | undefined} other where the same side stops at the other end of a one-segment stroke */
    const stop = (seg, sign, which, delta, role, other) => {
      const ease = easeAt(seg, sign, half[seg.a], half[seg.b], which, delta, role);
      const moved = capExtremeStop(seg, sign, half[seg.a], half[seg.b], which, delta, role, ease, other ? other.t : which === 'end' ? 0 : 1, extremes);
      if (moved) extremes.moved++;
      return moved ?? ease ?? undefined;
    };
    const one = segs.length === 1;
    if (capStart === 'round' && turnsStart) {
      eased.left.start = stop(segs[0], 1, 'start', turnsStart[0], 'from', undefined);
      eased.right.start = stop(segs[0], -1, 'start', 180 - turnsStart[turnsStart.length - 1], 'to', undefined);
    }
    if (capEnd === 'round' && turnsEnd) {
      const seg = segs[segs.length - 1];
      eased.right.end = stop(seg, -1, 'end', turnsEnd[0], 'from', one ? eased.right.start : undefined);
      eased.left.end = stop(seg, 1, 'end', 180 - turnsEnd[turnsEnd.length - 1], 'to', one ? eased.left.start : undefined);
    }
  }
  /** @param {number} sign @param {'left' | 'right'} side */
  const sideOf = (sign, side) => {
    const ends = segs.map((seg, k) => offsetEnds(seg, sign, half[seg.a], half[seg.b], freeOf(thePlan.free?.[side], k)));
    // Each piece's part of its skeleton segment, from ta to tb. An eased cap junction (easeAt): the side stops at A, short
    // of the cap, and a cubic carries the turn on to the extreme. The piece is the offset of the part of its skeleton
    // segment up to A, so it stays on the exact offset.
    const ranges = segs.map(() => ({ ta: 0, tb: 1 }));
    const cut = eased[side];
    if (cut.start || cut.end) {
      const k0 = 0, k1 = segs.length - 1;
      for (const k of new Set([k0, k1])) {
        const ta = k === k0 && cut.start ? cut.start.t : 0, tb = k === k1 && cut.end ? cut.end.t : 1;
        if (ta === 0 && tb === 1) continue;
        ranges[k] = { ta, tb };
        const ha = half[segs[k].a], hb = half[segs[k].b];
        const e = offsetEnds(subSegment(segs[k], ta, tb), sign, ha + (hb - ha) * ta, ha + (hb - ha) * tb, freeOf(thePlan.free?.[side], k));
        if (ta > 0) { ends[k].q0 = e.q0; ends[k].t0 = k === k0 && cut.start?.dir ? scale(cut.start.dir, -1) : e.t0; }
        if (tb < 1) { ends[k].q3 = e.q3; ends[k].t1 = k === k1 && cut.end?.dir ? cut.end.dir : e.t1; }
      }
    }
    // At a smooth skeleton node the exact offset turns by a corner wherever the width's rate of change
    // differs across the node. The plan says which: a merge is a smooth node, where two curves take the
    // mean of their own tangents (within SHARE of each other in every master the plan was made from) and a
    // line beside a curve keeps its direction while the curve keeps its own (within SMOOTH); a kink is
    // a corner node, where each piece keeps its own, since a mean would pull both curves off the offset
    // by up to half the corner. A merge that turns here all the same (a plan made before kinks were
    // planned, or without this master's widths) keeps each piece's own as well, as a smooth node. A level
    // or plumb node needs nothing here, since both curves keep the skeleton's tangent there (offsetEnds).
    // A merge or a kink is one node, halfway between the two pieces' ends (they differ by rounding error only, or by a
    // width that differs across the node); it is placed before the handles are solved, so their test against the grid
    // sees the node where it will be (#339: a hundredth of a unit moved later rounded Create's node the other way).
    thePlan.joins.forEach((jn, j) => {
      if (jn[side] !== 'merge' && jn[side] !== 'kink') return;
      const k = (j + 1) % segs.length, m = lerp(ends[j].q3, ends[k].q0, 0.5);
      ends[j].q3 = ends[k].q0 = m;
    });
    thePlan.joins.forEach((jn, j) => {
      if (jn[side] !== 'merge') return;
      const k = (j + 1) % segs.length, a = ends[j], b = ends[k];
      if (segs[j].type === 'line' || segs[k].type === 'line' || turnsAt(segs, ends, j)) return;
      a.t1 = b.t0 = norm(add(a.t1, b.t0));
    });
    const spans = moveOntoExtremes(segs, sign, half, ends, ranges, thePlan.joins.map((jn) => jn[side]), thePlan.free?.[side], clamps, extremes);
    return segs.map((seg, k) => {
      const span = spans.get(k);
      if (span) return { ...span, seg, side };
      const { ta, tb } = ranges[k];
      if (ta === 0 && tb === 1) return { ...offsetSegment(seg, sign, half[seg.a], half[seg.b], ends[k], clamps), seg, side };
      const ha = half[seg.a], hb = half[seg.b];
      return { ...offsetSegment(subSegment(seg, ta, tb), sign, ha + (hb - ha) * ta, ha + (hb - ha) * tb, ends[k], clamps), seg, side };
    });
  };
  const L = sideOf(1, 'left'), R = sideOf(-1, 'right');

  /**
   * Points of one side: [[x, y, type]], joins applied; closed sides wrap.
   * @param {(Piece & { seg: SkeletonSegment })[]} pieces
   * @param {'left' | 'right'} side
   * @returns {OutlinePoint[]}
   */
  function walk(pieces, side) {
    /** @type {OutlinePoint[]} */
    const out = [];
    /** @param {Vec} p @param {string} [t] */
    const node = (p, t = 'corner') => out.push([p.x, p.y, t]);
    /** @param {Piece} pc */
    const handles = (pc) => { if (pc.type === 'cubic' && pc.c1 && pc.c2) { out.push([pc.c1.x, pc.c1.y, 'o'], [pc.c2.x, pc.c2.y, 'o']); } };
    const n = pieces.length;
    // Where each piece starts and ends, after joins move them.
    const start = pieces.map((pc) => pc.p0), end = pieces.map((pc) => pc.p3);
    /** @param {number} j */
    const joinAt = (j) => thePlan.joins[j][side];
    /** @type {{ skipStart?: boolean, type?: string, extra?: OutlinePoint[], arc?: OutlinePoint[] }[]} */
    const between = []; // extra points after piece j's end, before piece j+1's start
    for (let j = 0; j < thePlan.joins.length; j++) {
      const a = pieces[j], b = pieces[(j + 1) % n];
      const kind = joinAt(j);
      const centerNode = nodes[a.seg.b];
      const smoothType = centerNode.type === 'corner' ? 'corner' : 'smooth';
      if (kind === 'merge' || kind === 'kink') {
        const m = lerp(a.p3, b.p0, 0.5);
        end[j] = m; start[(j + 1) % n] = m; between[j] = { skipStart: true, type: kind === 'kink' ? 'corner' : smoothType };
      } else if (kind === 'intersect') {
        const hit = lineIntersection(a.p3, a.t1, b.p0, b.t0);
        const m = hit ? hit.point : lerp(a.p3, b.p0, 0.5);
        end[j] = m; start[(j + 1) % n] = m; between[j] = { skipStart: true, type: 'corner' };
      } else if (kind === 'miter') {
        const hit = lineIntersection(a.p3, a.t1, b.p0, b.t0);
        const at = hit ? hit.point : a.p3;
        between[j] = { extra: [[at.x, at.y, 'corner']] };
      } else if (kind === 'pivot') {
        between[j] = { extra: [[centerNode.p.x, centerNode.p.y, 'corner']] };
      } else if (kind === 'round') {
        const [h1, h2] = arc(centerNode.p, a.p3, b.p0);
        between[j] = { arc: [[h1.x, h1.y, 'o'], [h2.x, h2.y, 'o']] };
      } else between[j] = {}; // bevel: a line from one end to the next start
    }
    for (let j = 0; j < n; j++) {
      const pc = pieces[j];
      const skip = j > 0 && between[j - 1]?.skipStart;
      if (j === 0 && skeleton.closed && between[n - 1]?.skipStart) {
        // The closing join merged into this start: it becomes the first node.
        node(start[0], between[n - 1].type);
      } else if (!skip) node(start[j]);
      handles({ ...pc, c1: pc.c1 ? shiftHandle(pc.c1, pc.p0, start[j]) : null, c2: pc.c2 ? shiftHandle(pc.c2, pc.p3, end[j]) : null });
      const last = j === n - 1;
      const b = last ? (skeleton.closed ? between[n - 1] : null) : between[j];
      if (b?.skipStart) { if (!last) node(end[j], b.type); }
      else {
        node(end[j]);
        if (b?.extra) out.push(...b.extra);
        if (b?.arc) out.push(...b.arc);
      }
    }
    return out;
  }

  if (skeleton.closed) {
    const a = walk(L, 'left'), b = walk(R, 'right');
    return { paths: orient([{ closed: true, points: a }, { closed: true, points: b }]), plan: thePlan, clamps, extremes };
  }
  // Open: right side forward, end cap, left side backward, start cap.
  const right = walk(R, 'right'), leftSide = walk(L, 'left');
  const endNode = nodes[last].p, startNode = nodes[0].p;
  const tEnd = tangent(segs[segs.length - 1].c, 1), tStart = tangent(segs[0].c, 0);
  applyCut(right, 'end', capEnd, endNode, tEnd);
  applyCut(leftSide, 'end', capEnd, endNode, tEnd);
  applyCut(right, 'start', capStart, startNode, tStart);
  applyCut(leftSide, 'start', capStart, startNode, tStart);
  const points = [...right];
  // The direction the outline travels at an eased side's A: along the right side forward, along the left side backward.
  const rEnd = R[R.length - 1], lEnd = L[L.length - 1];
  const ease = (/** @type {CapStop | undefined} */ e, /** @type {Vec} */ dir) => (e ? { dir, e: e.e, a: e.a, b: e.b } : null);
  points.push(...capPoints(capEnd, endNode, tEnd, half[last], right[right.length - 1], leftSide[leftSide.length - 1], turnsEnd, ease(eased.right.end, rEnd.t1), ease(eased.left.end, scale(lEnd.t1, -1)), clamps));
  points.push(...reverseSide(leftSide));
  points.push(...capPoints(capStart, startNode, scale(tStart, -1), half[0], leftSide[0], right[0], turnsStart, ease(eased.left.start, scale(L[0].t0, -1)), ease(eased.right.start, R[0].t0), clamps));
  // Right side forward, round the end, left side back: counterclockwise by construction as a point order, in every master,
  // so it is not turned by an area. The signed area can still come out clockwise where the outline runs back over itself:
  // a wide or tightly bent stroke whose horizontal or vertical cap slides a slanted end along its side; check then reports
  // wrongDirection though the order is right (a hairpin's overshooting inner join was the other case, until #464 made it
  // pivot: overshootingJoins). Its node polygon's area had the wrong sign on a thin curved stroke whose sides stopped short of a
  // cap by different amounts, and the curves' own area does on a side that folds past the skeleton in one master only;
  // either way a reversed master no longer matched the others point for point (#339, Fable's review of PR #462).
  return { paths: [{ closed: true, points }], plan: thePlan, clamps, extremes };
}

/**
 * Keep a handle's offset from its node when the node moved.
 * @param {Vec} h
 * @param {Vec} from
 * @param {Vec} to
 */
function shiftHandle(h, from, to) {
  return add(h, sub(to, from));
}

/** Move an open side's first or last node along its tangent onto the cut line (y or x of the skeleton end).
 * @param {OutlinePoint[]} side
 * @param {'start' | 'end'} which
 * @param {string} cap
 * @param {Vec} at
 * @param {Vec} t
 */
function applyCut(side, which, cap, at, t) {
  if (cap !== 'horizontal' && cap !== 'vertical') return;
  const i = which === 'end' ? side.length - 1 : 0;
  const [x, y] = side[i];
  const axis = cap === 'horizontal' ? 'y' : 'x';
  const target = at[axis];
  const cur = axis === 'y' ? y : x;
  const k = (target - cur) / t[axis];
  const dx = t.x * k, dy = t.y * k;
  side[i] = [x + dx, y + dy, side[i][2]];
  // A handle next to the moved node moves with it.
  const j = which === 'end' ? i - 1 : i + 1;
  if (side[j]?.[2] === 'o') side[j] = [side[j][0] + dx, side[j][1] + dy, 'o'];
}

/** Points between one side's last node and the other side's first, going around an end.
 * @param {string} cap
 * @param {Vec} at
 * @param {Vec} t
 * @param {number} h
 * @param {OutlinePoint} fromPt
 * @param {OutlinePoint} toPt
 * @param {number[] | null} [turns] a round cap's node turns from fromPt, in degrees (strokePlan); a plan without them puts one node at the tip
 * @param {{ dir: Vec, e: number, a?: number, b?: number } | null} [fromEase] the side before the cap stops short at fromPt, travelling dir there, and its extreme sits e inside the circle (easeAt); a and b,
 *   where given, are the cubic's handle lengths at fromPt and at the node (capExtremeStop)
 * @param {{ dir: Vec, e: number, a?: number, b?: number } | null} [toEase] the side after the cap starts short at toPt, travelling dir there; a at toPt, b at the node
 * @param {{ clamped: number, short: number }} [clamps]
 * @returns {OutlinePoint[]}
 */
function capPoints(cap, at, t, h, fromPt, toPt, turns = null, fromEase = null, toEase = null, clamps = { clamped: 0, short: 0 }) {
  if (cap === 'square') {
    const a = add(P(fromPt[0], fromPt[1]), scale(t, h)), b = add(P(toPt[0], toPt[1]), scale(t, h));
    return [[a.x, a.y, 'corner'], [b.x, b.y, 'corner']];
  }
  if (cap === 'round') {
    const from = P(fromPt[0], fromPt[1]), to = P(toPt[0], toPt[1]);
    if (!turns) {
      const tip = add(at, scale(t, h));
      const [a1, a2] = arc(at, from, tip), [b1, b2] = arc(at, tip, to);
      return [[a1.x, a1.y, 'o'], [a2.x, a2.y, 'o'], [tip.x, tip.y, 'smooth'], [b1.x, b1.y, 'o'], [b2.x, b2.y, 'o']];
    }
    // The arc's nodes are at the plan's turns from the side's own end (at -left(t), the side's exact end, whether or not
    // the side was cut short), on a circle of radius h around the end node.
    const a0 = Math.atan2(-t.x, t.y);
    const on = (/** @type {number} */ d, r = h) => { const a = a0 + d * Math.PI / 180; return add(at, P(r * Math.cos(a), r * Math.sin(a))); };
    const ends = [0, ...turns, 180];
    /** @type {OutlinePoint[]} */
    const out = [];
    const stops = turns.map((d) => on(d));
    // An eased junction: the side ends at A, and one cubic runs from A to the first (or from the last) level or plumb
    // node, which sits up to EASE_SLACK inside the circle where that lets its handle reach a unit.
    if (fromEase) stops[0] = on(ends[1], h - fromEase.e);
    if (toEase) stops[stops.length - 1] = on(ends[ends.length - 2], h - toEase.e);
    const all = [from, ...stops, to];
    for (let i = 0; i + 1 < all.length; i++) {
      const p = all[i], q = all[i + 1];
      const first = i === 0 && fromEase, lastPiece = i === all.length - 2 && toEase;
      let c1, c2;
      if (first && fromEase.a !== undefined && fromEase.b !== undefined) [c1, c2] = [add(p, scale(fromEase.dir, fromEase.a)), sub(q, scale(tangentAround(at, q), fromEase.b))];
      else if (first) [c1, c2] = easeHandles(p, fromEase.dir, q, tangentAround(at, q), clamps);
      else if (lastPiece && toEase.a !== undefined && toEase.b !== undefined) [c1, c2] = [add(p, scale(tangentAround(at, p), toEase.b)), sub(q, scale(toEase.dir, toEase.a))];
      else if (lastPiece) [c1, c2] = easeHandles(p, tangentAround(at, p), q, toEase.dir, clamps);
      else {
        // An arc's own handles, kept in their triangle once rounded: a small cap's handles are a unit or two long.
        [c1, c2] = arc(at, p, q);
        const dp = sub(c1, p), dq = sub(q, c2), k = handlesInTriangle(p, norm(dp), len(dp), q, scale(norm(dq), -1), len(dq));
        clamps.clamped += k.clamped; clamps.short += k.short;
        c1 = add(p, scale(norm(dp), k.a)); c2 = sub(q, scale(norm(dq), k.b));
      }
      out.push([c1.x, c1.y, 'o'], [c2.x, c2.y, 'o']);
      if (i + 1 < all.length - 1) out.push([q.x, q.y, 'smooth']);
    }
    return out;
  }
  return []; // butt, horizontal, vertical: a straight line across
}

/** A side's points in reverse order, keeping each handle with its segment.
 * @param {OutlinePoint[]} points
 */
function reverseSide(points) {
  return points.slice().reverse();
}

/** A closed stroke's two contours: the outer counterclockwise, the inner clockwise; the larger by area is outer.
 * @param {{ closed: boolean, points: OutlinePoint[] }[]} paths
 */
function orient(paths) {
  /** @param {OutlinePoint[]} pts */
  const area = (pts) => {
    const nodes = pts.filter((p) => p[2] !== 'o');
    let a = 0;
    for (let i = 0; i < nodes.length; i++) { const [x0, y0] = nodes[i], [x1, y1] = nodes[(i + 1) % nodes.length]; a += x0 * y1 - x1 * y0; }
    return a / 2;
  };
  const areas = paths.map((p) => area(p.points));
  const outer = areas.reduce((best, a, i) => (Math.abs(a) > Math.abs(areas[best]) ? i : best), 0);
  return paths.map((p, i) => {
    const wantCCW = i === outer;
    if ((areas[i] > 0) === wantCCW) return p;
    const pts = p.points.slice(1).reverse();
    return { ...p, points: [p.points[0], ...pts] };
  });
}
