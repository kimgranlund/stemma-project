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
//
// The plan records every structural choice (how each join is built on each
// side, which caps fell back to butt, which level or plumb ends are freed). Run once in the master being edited, the
// plan is passed to the other masters, so every master gets the same points
// in the same order and they stay compatible.

import { add, sub, scale, len, norm, dot, cross, dist, lerp, signedTurn, lineIntersection, cubicAt, cubicDerivative, cubicExtrema, handlesInTriangle } from './geometry.js';

/** @import { Vec } from './types.js' */
/** A skeleton point: x, y and its type ('o' for a handle; corner when left out). @typedef {[number, number, string?]} SkeletonPoint */
/** An outline point as addPath takes it. @typedef {[number, number, string]} OutlinePoint */
/** A skeleton segment as a cubic, between nodes a and b. @typedef {{ type: 'line' | 'cubic', c: Vec[], a: number, b: number }} SkeletonSegment */
/** One side's offset of a segment. @typedef {{ type: 'line' | 'cubic', p0: Vec, p3: Vec, t0: Vec, t1: Vec, c1?: Vec | null, c2?: Vec | null }} Piece */
/** @typedef {'merge' | 'kink' | 'intersect' | 'pivot' | 'round' | 'bevel' | 'miter'} JoinKind */
/** The structural choices, passed from one master to the others. capTurns: for a round cap, the turns in degrees from its first side at which it has a node, so its extremes are nodes. @typedef {{ joins: { left: JoinKind, right: JoinKind }[], caps: string[] | null, capTurns?: (number[] | null)[] | null, free?: { left: string[], right: string[] } }} StrokePlan */
/** @typedef {{ points: SkeletonPoint[], closed?: boolean }} Skeleton */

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

/** @param {number} x @param {number} y @returns {Vec} */
const P = (x, y) => ({ x, y });
/** @param {Vec} d @returns {Vec} */
const left = (d) => ({ x: -d.y, y: d.x });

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
  const snap = (/** @type {Vec} */ p) => P(Math.round(p.x), Math.round(p.y));
  const a0 = snap(A), a1 = sub(snap(add(A, scale(dirA, k.a))), a0), x0 = snap(X), x1 = sub(snap(add(X, scale(v, k.b))), x0);
  if (len(a1) === 0 || len(x1) === 0) return { t, e, fits: false };
  const hit = lineIntersection(a0, a1, x0, x1);
  if (hit && hit.s > 0 && hit.u > 0 && (hit.s < 1 - 1e-6 || hit.u < 1 - 1e-6)) return { t, e, fits: false };
  // Nor an extremum inside it (A's side may dip before it turns), where addExtremes would split off a piece a fraction
  // of a unit long; with the node left out, addExtremes puts the extreme on the arc instead.
  const q = [A, add(A, scale(dirA, k.a)), add(X, scale(v, k.b)), X];
  return { t, e, fits: ![...cubicExtrema(q, 'x'), ...cubicExtrema(q, 'y')].some((u) => u > 0.02 && u < 0.98) };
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
      return !easeAt(seg, sign, ha, hb, which, delta, role)?.fits;
    });
    if (turns.length > 1 && crowded(fromSign, turns[0], 'from')) turns.shift();
    if (turns.length > 1 && crowded(toSign, 180 - turns[turns.length - 1], 'to')) turns.pop();
    return turns.length ? turns : [90];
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
 * at an outer join, whose crossing lies ahead; an inner crossing that lies ahead of both pieces, ahead of one by more than
 * the half-width at the join, or none at all, overshoots: that join pivots and its pieces give up nothing to it), and at an end a `horizontal` or `vertical` cap cuts, the distance the cut slides its end back along the
 * side. An inner `intersect` join is kept only where, on both its pieces, its share and the share at the piece's other
 * end together are no more than the piece's length. Past that the crossing lies beyond a piece's far end
 * (a hairpin's inner miter ran 1,821 units below its legs, #464) or the two shares overlap (a short zigzag leg). Stemma's
 * own inference; the pivot it falls back to is Skia's inner join (`HandleInnerJoin` in Skia's SkStrokerPriv.cpp, main, read
 * 16 December 2026).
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
    // An inner crossing that lies ahead of both pieces, ahead of one by more than the half-width there (a tapered hairpin's
    // turn), or nowhere at all, overshoots: the join itself pivots and gives its neighbours no share, so each is judged on
    // its own. Ahead of one piece by less is a gentle turn between tapered pieces, whose corner is sound.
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

/** A segment's free ends from a plan's list. @param {string[] | undefined} list @param {number} k @returns {[boolean, boolean]} */
const freeOf = (list, k) => (list?.length ? [list.includes(`${k}:0`), list.includes(`${k}:1`)] : NOT_FREE);

/**
 * Expand a skeleton. widths: one width per skeleton node. Returns { paths, plan }
 * where each path is an addPath spec { closed: true, points: [[x, y, type], ...] },
 * outer contours counterclockwise and inner ones clockwise.
 * @param {Skeleton} skeleton
 * @param {{ widths: number[], cap?: string[], join?: string, plan?: StrokePlan }} options
 * @returns {{ paths: { closed: boolean, points: OutlinePoint[] }[], plan: StrokePlan, clamps: { clamped: number, short: number } }}
 *   clamps: handles cut back inside their triangle, and those left past it because the floor kept them off their node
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
  /** Where each side stops short of a round cap (easeAt), on its first and last segment. @type {Record<'left' | 'right', { start?: { t: number, e: number }, end?: { t: number, e: number } }>} */
  const eased = { left: {}, right: {} };
  /** @type {Record<'left' | 'right', Record<number, { seg: SkeletonSegment, h0: number, h1: number }>>} */
  const trimmed = { left: {}, right: {} };
  if (!skeleton.closed) {
    // The end cap turns from the right side's end to the left side's; the start cap from the left side's start to the right side's.
    if (capEnd === 'round' && turnsEnd) {
      const seg = segs[segs.length - 1];
      const r = easeAt(seg, -1, half[seg.a], half[seg.b], 'end', turnsEnd[0], 'from'), l = easeAt(seg, 1, half[seg.a], half[seg.b], 'end', 180 - turnsEnd[turnsEnd.length - 1], 'to');
      if (r) eased.right.end = r;
      if (l) eased.left.end = l;
    }
    if (capStart === 'round' && turnsStart) {
      const seg = segs[0];
      const l = easeAt(seg, 1, half[seg.a], half[seg.b], 'start', turnsStart[0], 'from'), r = easeAt(seg, -1, half[seg.a], half[seg.b], 'start', 180 - turnsStart[turnsStart.length - 1], 'to');
      if (l) eased.left.start = l;
      if (r) eased.right.start = r;
    }
  }
  /** @param {number} sign @param {'left' | 'right'} side */
  const sideOf = (sign, side) => {
    const ends = segs.map((seg, k) => offsetEnds(seg, sign, half[seg.a], half[seg.b], freeOf(thePlan.free?.[side], k)));
    // An eased cap junction (easeAt): the side stops at A, short of the cap, and a cubic carries the turn on to the
    // extreme. The piece is the offset of the part of its skeleton segment up to A, so it stays on the exact offset.
    const cut = eased[side];
    if (cut.start || cut.end) {
      const k0 = 0, k1 = segs.length - 1;
      for (const k of new Set([k0, k1])) {
        const ta = k === k0 && cut.start ? cut.start.t : 0, tb = k === k1 && cut.end ? cut.end.t : 1;
        if (ta === 0 && tb === 1) continue;
        const sub = subSegment(segs[k], ta, tb), ha = half[segs[k].a], hb = half[segs[k].b];
        const h0 = ha + (hb - ha) * ta, h1 = ha + (hb - ha) * tb;
        trimmed[side][k] = { seg: sub, h0, h1 };
        const e = offsetEnds(sub, sign, h0, h1, freeOf(thePlan.free?.[side], k));
        if (ta > 0) { ends[k].q0 = e.q0; ends[k].t0 = e.t0; }
        if (tb < 1) { ends[k].q3 = e.q3; ends[k].t1 = e.t1; }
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
    return segs.map((seg, k) => {
      const tr = trimmed[side][k];
      return { ...(tr ? offsetSegment(tr.seg, sign, tr.h0, tr.h1, ends[k], clamps) : offsetSegment(seg, sign, half[seg.a], half[seg.b], ends[k], clamps)), seg, side };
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
    return { paths: orient([{ closed: true, points: a }, { closed: true, points: b }]), plan: thePlan, clamps };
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
  const ease = (/** @type {{ e: number } | undefined} */ e, /** @type {Vec} */ dir) => (e ? { dir, e: e.e } : null);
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
  return { paths: [{ closed: true, points }], plan: thePlan, clamps };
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
 * @param {{ dir: Vec, e: number } | null} [fromEase] the side before the cap stops short at fromPt, travelling dir there, and its extreme sits e inside the circle (easeAt)
 * @param {{ dir: Vec, e: number } | null} [toEase] the side after the cap starts short at toPt, travelling dir there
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
      if (first) [c1, c2] = easeHandles(p, fromEase.dir, q, tangentAround(at, q), clamps);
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
