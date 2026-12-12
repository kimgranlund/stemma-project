// The serif: a slab (or bracketed slab) added at a square stroke ending.
//
//   before                         after (sides: both, bracket 0)
//
//        │      │                       │      │
//        │      │                       │      │  Q2 (on the stem side)
//        │      │                Q ●────●      ●────● P5
//        │      │             P2 ●              │   │  thickness
//        ●──────●              A ●──────────────●───● B
//        A      B                  extend            extend
//
// The ending is a short straight segment A to B where the outline turns back on itself
// (src/measure/anatomy.js endings()). A and B keep their ids and move out to the serif's
// outer corners; the serif is thickness deep along the stroke and reaches extend beyond
// each side of the stroke, measured along the ending. A bracket blends the serif into the
// stem with a curve that starts bracket units up the stem and as far along the serif.
// Lengths are those of the ink trap: font units, '0.3stem', '2%em' or per master.
//
// plan() measures and checks one ending without changing anything; apply() edits a draft
// layer in place. Both are pure geometry, so the live outline, baking and a worker run the
// same code.

import { segmentById, segmentsOf, segmentCubic, findPoint, segmentsAtNode, newId } from '../core/model.js';
import { sub, add, scale, norm, len, dot, cross, dist, cubicAt, cubicDerivative } from '../core/geometry.js';
import { splitSegmentAt } from '../ops/util.js';
import { resolveLength, rayCast, dropHandlesBetween } from './inkTrap.js';

export const SIDES = ['both', 'left', 'right', 'above', 'below'];
const K = 0.55; // handle length of the bracket curve, as a share of the distance to the corner it rounds

export const serif = {
  id: 'serif',
  label: 'Serifs',
  summary: 'Add a slab or bracketed serif at a square stroke ending.',
  appliesTo: 'stroke endings',
  targetKind: 'ending',
  params: {
    type: 'object',
    properties: {
      extend: { description: "How far the serif reaches beyond each side of the stroke: 30, '0.75stem', '3%em', or { Light: 30, Bold: 80 }" },
      thickness: { description: "How deep the serif is, along the stroke: 12, '0.3stem', '1.5%em', or per master" },
      bracket: { description: "0 for a slab (square join); a length such as '0.5stem' curves the join into the stem over that distance" },
      sides: { type: 'string', enum: SIDES, description: 'both (default), or one side: left or right on a horizontal ending, above or below on a vertical one' },
    },
    additionalProperties: false,
  },
  plan,
  apply,
};

const isSmooth = (p) => p.nodeType && p.nodeType !== 'corner';
function dirIn(c) { for (const k of [2, 1, 0]) { const v = sub(c[3], c[k]); if (len(v) > 1e-6) return norm(v); } return null; }
function dirOut(c) { for (const k of [1, 2, 3]) { const v = sub(c[k], c[0]); if (len(v) > 1e-6) return norm(v); } return null; }

/** The ending's geometry: its two corners, the sides of the stroke and the outward direction. */
export function endingGeometry(layer, segId) {
  const hit = segmentById(layer, segId);
  if (!hit) return { reason: `${segId} is not a segment on this outline` };
  const { path, seg } = hit;
  if (!path.closed) return { reason: `${segId} is on an open path` };
  if (seg.type !== 'line') return { reason: `${segId} is a curve; serifs go on flat (straight) endings` };
  const P = path.points;
  const A = P[seg.start], B = P[seg.end];
  if (isSmooth(A) || isSmooth(B)) return { reason: `${segId} ends at a smooth node; a stroke ending has a corner at each end` };
  const segs = segmentsOf(path);
  if (segs.length < 3) return { reason: `${segId} is on a path with too few segments to be a stroke` };
  const k = segs.findIndex((s) => s.end === seg.end);
  const inc = segs[(k - 1 + segs.length) % segs.length], out = segs[(k + 1) % segs.length];
  const cin = segmentCubic(path, inc), cout = segmentCubic(path, out);
  const tin = dirIn(cin), tout = dirOut(cout);
  const L = dist(A, B);
  if (!tin || !tout || L < 1e-6) return { reason: `${segId} sits next to a zero-length segment` };
  if (dot(tin, tout) > -0.9) return { reason: `${segId} is not a stroke ending: the outline does not turn back on itself there` };
  const d = norm(sub(B, A));
  let n = { x: -d.y, y: d.x };
  if (dot(n, tin) < 0) n = scale(n, -1);
  // How far each side of the stroke runs, measured along the stroke (away from the ending).
  const reachIn = dot(sub(A, cin[0]), n), reachOut = dot(sub(B, cout[3]), n);
  return { path, seg, inc, out, cin, cout, A, B, d, n, L, stem: L * Math.abs(cross(d, tin)), reachIn, reachOut };
}

/** Parameter on the incoming cubic (ending at A) where the side is h units back from the ending. */
function solveIn(c, A, n, h) {
  let lo = 0, hi = 1;
  for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (dot(sub(A, cubicAt(c, m)), n) > h) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
/** Parameter on the outgoing cubic (starting at B) where the side is h units back from the ending. */
function solveOut(c, B, n, h) {
  let lo = 0, hi = 1;
  for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (dot(sub(B, cubicAt(c, m)), n) < h) lo = m; else hi = m; }
  return (lo + hi) / 2;
}

/** Which sides get a serif: a is the side beyond A (direction -d), b the side beyond B (+d). */
function whichSides(g, sides, segId) {
  if (sides === 'both') return { a: true, b: true };
  const horizontal = Math.abs(g.d.x) >= Math.abs(g.d.y);
  if ((sides === 'left' || sides === 'right') && !horizontal) return { reason: `${segId} is a vertical ending; use sides above or below` };
  if ((sides === 'above' || sides === 'below') && horizontal) return { reason: `${segId} is a horizontal ending; use sides left or right` };
  const axis = horizontal ? 'x' : 'y';
  const wantNeg = sides === 'left' || sides === 'below';
  const aNeg = -g.d[axis] < 0;
  return { a: aNeg === wantNeg, b: aNeg !== wantNeg };
}

const round = (x) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : x);

/**
 * Check one ending and resolve its numbers. Changes nothing.
 * Returns { ok: true, extend, thickness, bracket, sides, a, b, stem } or { ok: false, reason }.
 */
export function plan(layer, segId, params = {}, env = {}) {
  const g = endingGeometry(layer, segId);
  if (g.reason) return { ok: false, reason: g.reason };
  const ctx = { stem: g.stem, unitsPerEm: env.unitsPerEm ?? 1000, master: env.master };
  let extend, thickness, bracket;
  try {
    extend = resolveLength(params.extend, ctx);
    thickness = resolveLength(params.thickness, ctx);
    bracket = resolveLength(params.bracket ?? 0, ctx);
  } catch (err) {
    return { ok: false, reason: err.message };
  }
  const sides = params.sides ?? 'both';
  if (!SIDES.includes(sides)) return { ok: false, reason: `sides ${sides} is not one of ${SIDES.join(', ')}` };
  if (!(extend > 0)) return { ok: false, reason: `extend must be more than 0 (got ${round(extend)}u)` };
  if (!(thickness > 0)) return { ok: false, reason: `thickness must be more than 0 (got ${round(thickness)}u)` };
  if (!(bracket >= 0)) return { ok: false, reason: `bracket must be 0 or more (got ${round(bracket)}u)` };
  const w = whichSides(g, sides, segId);
  if (w.reason) return { ok: false, reason: w.reason };
  const reach = thickness + bracket;
  for (const [on, have, node] of [[w.a, g.reachIn, g.A], [w.b, g.reachOut, g.B]]) {
    if (on && reach > have * 0.9) return { ok: false, reason: `the stroke side at ${node.id} runs ${round(have)}u, too short for a serif ${round(thickness)}u thick with a ${round(bracket)}u bracket` };
  }
  if (bracket > extend * 0.8) return { ok: false, reason: `bracket ${round(bracket)}u is longer than the serif reaches (${round(extend)}u)` };
  // The serif must not run into other ink: cast along it, halfway through its thickness.
  for (const [on, c, solve, from, dir, node] of [[w.a, g.cin, solveIn, g.A, scale(g.d, -1), g.A], [w.b, g.cout, solveOut, g.B, g.d, g.B]]) {
    if (!on) continue;
    const start = cubicAt(c, solve(c, from, g.n, thickness / 2));
    const hit = rayCast(layer, start, dir, 2);
    if (hit < extend + 1) return { ok: false, reason: `the serif at ${node.id} would run into other ink ${round(hit)}u away (extend ${round(extend)}u)` };
  }
  return { ok: true, extend, thickness, bracket, sides, a: w.a, b: w.b, stem: g.stem };
}

/**
 * Add the serif to a draft layer (mutates it). `r` is a successful plan().
 * Returns { ok, added: [new node ids], reason }.
 */
export function apply(draft, segId, r) {
  const g = endingGeometry(draft, segId);
  if (g.reason) return { ok: false, reason: g.reason };
  const { d, n, A, B } = g;
  const reach = r.thickness + r.bracket;
  // A neighbouring serif may already have used part of a shared side.
  if ((r.a && reach > g.reachIn * 0.95) || (r.b && reach > g.reachOut * 0.95)) return { ok: false, reason: `${segId} is too close to another serif` };
  const A0 = { x: A.x, y: A.y }, B0 = { x: B.x, y: B.y };
  const path = g.path;
  const added = [];
  const node = (p, nodeType = 'corner') => ({ id: newId(draft, 'n'), x: p.x, y: p.y, kind: 'node', nodeType });
  const handle = (p) => ({ id: newId(draft, 'h'), x: p.x, y: p.y, kind: 'handle' });
  const insertAfter = (id, pts) => { const i = path.points.findIndex((p) => p.id === id); path.points.splice(i + 1, 0, ...pts); };

  // Beyond B first (the outgoing side), then beyond A; find the segments again after each split.
  if (r.b) {
    const c = g.cout;
    const uCorner = solveOut(c, B0, n, r.thickness), uStart = solveOut(c, B0, n, reach);
    const corner = cubicAt(c, uCorner);
    const tangent = norm(cubicDerivative(c, uStart));
    const P4 = add(B0, scale(d, r.extend)), P5 = sub(P4, scale(n, r.thickness));
    const Q2 = splitSegmentAt(draft, path, g.out, uStart);
    Q2.nodeType = r.bracket > 0 ? (g.out.type === 'line' ? 'tangent' : 'smooth') : 'corner';
    dropHandlesBetween(path, B.id, Q2.id);
    const pts = [node(P5)];
    if (r.bracket > 0) {
      const along = Math.min(r.bracket, 0.8 * dist(P5, corner));
      const R2 = add(corner, scale(d, along));
      pts.push(node(R2, 'tangent'), handle(add(R2, scale(sub(corner, R2), K))), handle(sub(Q2, scale(tangent, dist(corner, Q2) * K))));
    }
    insertAfter(B.id, pts);
    Object.assign(B, P4, { nodeType: 'corner' });
    added.push(...pts.filter((p) => p.kind === 'node').map((p) => p.id), Q2.id);
  }
  if (r.a) {
    const hit = findPoint(draft, A.id);
    const inc = segmentsAtNode(hit.path, hit.index).incoming;
    const c = segmentCubic(hit.path, inc);
    const uCorner = solveIn(c, A0, n, r.thickness), uStart = solveIn(c, A0, n, reach);
    const corner = cubicAt(c, uCorner);
    const tangent = norm(cubicDerivative(c, uStart));
    const P3 = sub(A0, scale(d, r.extend)), P2 = sub(P3, scale(n, r.thickness));
    const Q = splitSegmentAt(draft, path, inc, uStart);
    Q.nodeType = r.bracket > 0 ? (inc.type === 'line' ? 'tangent' : 'smooth') : 'corner';
    dropHandlesBetween(path, Q.id, A.id);
    const pts = [];
    if (r.bracket > 0) {
      const along = Math.min(r.bracket, 0.8 * dist(P2, corner));
      const R = sub(corner, scale(d, along));
      pts.push(handle(add(Q, scale(tangent, dist(corner, Q) * K))), handle(add(R, scale(sub(corner, R), K))), node(R, 'tangent'));
    }
    pts.push(node(P2));
    insertAfter(Q.id, pts);
    Object.assign(A, P3, { nodeType: 'corner' });
    added.push(Q.id, ...pts.filter((p) => p.kind === 'node').map((p) => p.id));
  }
  return { ok: true, added };
}
