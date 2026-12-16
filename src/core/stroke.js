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
// The plan records every structural choice (how each join is built on each
// side, which caps fell back to butt). Run once in the master being edited, the
// plan is passed to the other masters, so every master gets the same points
// in the same order and they stay compatible.

import { add, sub, scale, len, norm, dot, cross, dist, lerp, signedTurn, lineIntersection, cubicAt, cubicDerivative, handlesInTriangle } from './geometry.js';

/** @import { Vec } from './types.js' */
/** A skeleton point: x, y and its type ('o' for a handle; corner when left out). @typedef {[number, number, string?]} SkeletonPoint */
/** An outline point as addPath takes it. @typedef {[number, number, string]} OutlinePoint */
/** A skeleton segment as a cubic, between nodes a and b. @typedef {{ type: 'line' | 'cubic', c: Vec[], a: number, b: number }} SkeletonSegment */
/** One side's offset of a segment. @typedef {{ type: 'line' | 'cubic', p0: Vec, p3: Vec, t0: Vec, t1: Vec, c1?: Vec | null, c2?: Vec | null }} Piece */
/** @typedef {'merge' | 'kink' | 'intersect' | 'pivot' | 'round' | 'bevel' | 'miter'} JoinKind */
/** The structural choices, passed from one master to the others. capTurns: for a round cap, the turns in degrees from its first side at which it has a node, so its extremes are nodes. @typedef {{ joins: { left: JoinKind, right: JoinKind }[], caps: string[] | null, capTurns?: (number[] | null)[] | null }} StrokePlan */
/** @typedef {{ points: SkeletonPoint[], closed?: boolean }} Skeleton */

const MITER_LIMIT = 4; // a miter longer than 4 stroke widths becomes a bevel
const SMOOTH_TURN = 1; // degrees: a turn this small joins without a corner
const CAP_NODE_GAP = 3; // degrees: a round cap's level or plumb point this close to a side is left to the side's node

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
 * @returns {{ q0: Vec, q3: Vec, t0: Vec, t1: Vec }}
 */
function offsetEnds(seg, sign, h0, h1) {
  const c = seg.c;
  const T0 = tangent(c, 0), T1 = tangent(c, 1);
  const q0 = add(c[0], scale(left(T0), sign * h0));
  const q3 = add(c[3], scale(left(T1), sign * h1));
  if (seg.type === 'line') { const d = len(sub(q3, q0)) > 1e-9 ? norm(sub(q3, q0)) : T0; return { q0, q3, t0: d, t1: d }; }
  const chord = dist(c[0], c[3]);
  /** @param {0 | 1} t @param {Vec} T @param {number} h */
  const along = (t, T, h) => {
    if (Math.abs(T.x) < LEVEL || Math.abs(T.y) < LEVEL) return T;
    const d = cubicDerivative(c, t), speed = len(d);
    const kappa = speed > 1e-6 * Math.max(chord, 1) ? cross(d, cubicSecond(c, t)) / speed ** 3 : 0;
    const f = 1 - sign * h * kappa;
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
  const shapes = masters ?? (widths ? [{ skeleton, widths }] : []);
  for (const shape of shapes) {
    /** @type {SkeletonSegment[]} */
    let own;
    try { own = skeletonSegments(shape.skeleton.points, shape.skeleton.closed).segs; } catch { continue; } // refused, with its master named, when it is expanded
    for (const [sign, side] of /** @type {[number, 'left' | 'right'][]} */ ([[1, 'left'], [-1, 'right']])) {
      const ends = own.map((seg) => offsetEnds(seg, sign, shape.widths[seg.a] / 2, shape.widths[seg.b] / 2));
      joins.forEach((jn, j) => { if (jn[side] === 'merge' && turnsAt(own, ends, j)) jn[side] = 'kink'; });
    }
  }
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
    return turns.length ? turns : [90];
  });
  return { joins, caps, capTurns };
}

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
  /** @param {number} sign @param {'left' | 'right'} side */
  const sideOf = (sign, side) => {
    const ends = segs.map((seg) => offsetEnds(seg, sign, half[seg.a], half[seg.b]));
    // At a smooth skeleton node the exact offset turns by a corner wherever the width's rate of change
    // differs across the node. The plan says which: a merge is a smooth node, where two curves take the
    // mean of their own tangents (within SHARE of each other in every master the plan was made from) and a
    // line beside a curve keeps its direction while the curve keeps its own (within SMOOTH); a kink is
    // a corner node, where each piece keeps its own, since a mean would pull both curves off the offset
    // by up to half the corner. A merge that turns here all the same (a plan made before kinks were
    // planned, or without this master's widths) keeps each piece's own as well, as a smooth node. A level
    // or plumb node needs nothing here, since both curves keep the skeleton's tangent there (offsetEnds).
    thePlan.joins.forEach((jn, j) => {
      if (jn[side] !== 'merge') return;
      const k = (j + 1) % segs.length, a = ends[j], b = ends[k];
      if (segs[j].type === 'line' || segs[k].type === 'line' || turnsAt(segs, ends, j)) return;
      a.t1 = b.t0 = norm(add(a.t1, b.t0));
    });
    return segs.map((seg, k) => ({ ...offsetSegment(seg, sign, half[seg.a], half[seg.b], ends[k], clamps), seg, side }));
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
  const [capStart, capEnd] = thePlan.caps ?? ['butt', 'butt'];
  const endNode = nodes[nodes.length - 1].p, startNode = nodes[0].p;
  const tEnd = tangent(segs[segs.length - 1].c, 1), tStart = tangent(segs[0].c, 0);
  applyCut(right, 'end', capEnd, endNode, tEnd);
  applyCut(leftSide, 'end', capEnd, endNode, tEnd);
  applyCut(right, 'start', capStart, startNode, tStart);
  applyCut(leftSide, 'start', capStart, startNode, tStart);
  const points = [...right];
  const [turnsStart, turnsEnd] = thePlan.capTurns ?? [null, null];
  points.push(...capPoints(capEnd, endNode, tEnd, half[nodes.length - 1], right[right.length - 1], leftSide[leftSide.length - 1], turnsEnd));
  points.push(...reverseSide(leftSide));
  points.push(...capPoints(capStart, startNode, scale(tStart, -1), half[0], leftSide[0], right[0], turnsStart));
  return { paths: orient([{ closed: true, points }]), plan: thePlan, clamps };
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
 * @returns {OutlinePoint[]}
 */
function capPoints(cap, at, t, h, fromPt, toPt, turns = null) {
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
    const r = sub(from, at), len = Math.hypot(r.x, r.y) || h;
    const a0 = Math.atan2(r.y, r.x);
    const stops = [...turns.map((d) => { const a = a0 + d * Math.PI / 180; return add(at, P(len * Math.cos(a), len * Math.sin(a))); }), to];
    /** @type {OutlinePoint[]} */
    const out = [];
    let prev = from;
    stops.forEach((q, i) => {
      const [c1, c2] = arc(at, prev, q);
      out.push([c1.x, c1.y, 'o'], [c2.x, c2.y, 'o']);
      if (i < stops.length - 1) out.push([q.x, q.y, 'smooth']);
      prev = q;
    });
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

/** Outer contours counterclockwise, inner clockwise: the largest by area is outer.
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
