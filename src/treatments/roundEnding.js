// The rounded ending: a square stroke ending replaced by a half-ellipse cap that overshoots it, as Glyphs'
// Rounded Font filter does to every stem ending (Glyphs 4 Handbook, Filters > Built-in Filters > Rounded Font,
// and "Rounded corners" on glyphsapp.com/learn, both read 10 December 2026: elliptical rounding of stem endings
// with overshoots, from the master's vertical stem). Glyphs does not publish its construction; this one is
// Stemma's own (docs/design/agent-tool-api.md, L2 treatments).
//
//   before                         after (overshoot o)
//
//        │      │                    │      │
//        │      │                    │      │
//        │      │                  Q ●      ● Q2     the sides are cut back L/2 - o
//        ●──────●                     ╲    ╱
//        A      B                      ─●─           A moves to the tip, o beyond the old ending; B is removed
//                                       A
//
// The ending is the straight segment A to B that serif.js's endingGeometry() finds (the outline turns back on
// itself). Each corner must be square within 15°, the ink must lie behind the ending (a stem-wide counter faces
// the other way), and each side must run further than the ending is wide (a square dot's sides do not). The cap
// is two quarter-ellipse cubics (exact affine images of a quarter circle, so a slanted stem gets a
// sheared ellipse) whose handles leave Q and Q2 along their own sides, so both joins are smooth even
// on a slanted or curved stem; its tip is o beyond the middle of the old ending. Lengths are those of the ink
// trap: font units, '0.1stem', '1%em' or per master.

import { findPoint, segmentsAtNode, segmentCubic, newId, unitsPerEmOf } from '../core/model.js';
import { sub, add, scale, dot, dist, norm, cubicDerivative, unitTangentIn, unitTangentOut } from '../core/geometry.js';
import { splitSegmentAt } from '../core/pathEdit.js';
import { glyphWinding } from '../measure/anatomy.js';
import { resolveLength, dropHandlesBetween } from './inkTrap.js';
import { endingGeometry, solveIn, solveOut } from './serif.js';
/** @import { Vec, Point, Layer } from '../core/types.js' */

/** Handle length of a quarter-ellipse cubic, as a share of its semi-axis. */
export const ELLIPSE_K = (4 * (Math.SQRT2 - 1)) / 3;
const SQUARE = Math.sin((15 * Math.PI) / 180); // a corner within 90° ± 15°

export const roundEnding = {
  id: 'roundEnding',
  label: 'Rounded endings',
  summary: 'Round a square stroke ending into a half-ellipse cap that overshoots it.',
  appliesTo: 'stroke endings',
  targetKind: 'ending',
  params: {
    type: 'object',
    properties: {
      overshoot: { description: "How far the cap's tip reaches beyond the old ending: 4, '0.1stem' (default), '0.5%em', or per master" },
    },
    additionalProperties: false,
  },
  plan,
  apply,
};

/** @param {number} x */
const round = (x) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : x);

/**
 * Check one ending and resolve its numbers. Changes nothing.
 * Returns { ok: true, overshoot, cut, stem } or { ok: false, reason }.
 * @param {Layer} layer
 * @param {string} segId
 * @param {any} [params]
 * @param {any} [env]
 */
function plan(layer, segId, params = {}, env = {}) {
  const g = /** @type {any} */ (endingGeometry(layer, segId)); // a reason, or every field
  if (g.reason) return { ok: false, reason: g.reason };
  if (g.inc.type === 'quadratic' || g.out.type === 'quadratic') return { ok: false, reason: `a side of ${segId} is quadratic; Stemma edits cubics (convert it first)` };
  const tin = unitTangentIn(g.cin), tout = unitTangentOut(g.cout);
  for (const [t, node] of /** @type {any[][]} */ ([[tin, g.A], [tout, g.B]])) {
    if (Math.abs(dot(t, g.d)) > SQUARE) return { ok: false, reason: `the corner at ${node.id} is not square (within 15°); rounded endings go on square stroke endings` };
  }
  const mid = scale(add(g.A, g.B), 0.5);
  if (glyphWinding(layer, add(mid, scale(g.n, 0.5))) !== 0) return { ok: false, reason: `${segId} faces into ink (it closes a counter, not a stroke)` };
  if (!(g.reachIn > g.L && g.reachOut > g.L)) return { ok: false, reason: `the sides of ${segId} run ${round(Math.min(g.reachIn, g.reachOut))}u, no further than the ending is wide (${round(g.L)}u): a dot or a block, not a stroke` };
  let overshoot;
  try {
    overshoot = resolveLength(params.overshoot ?? '0.1stem', { stem: g.stem, unitsPerEm: unitsPerEmOf(env), master: env.master });
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
  if (overshoot == null || !(overshoot >= 0) || !(overshoot < g.L / 2)) return { ok: false, reason: `overshoot must be 0 or more and less than half the ending (${round(g.L / 2)}u); got ${round(overshoot ?? NaN)}u` };
  return { ok: true, overshoot, cut: g.L / 2 - overshoot, stem: g.stem };
}

/**
 * Round the ending on a draft layer (mutates it). `r` is a successful plan().
 * Returns { ok, added: [new node ids], reason }.
 * @param {Layer} draft
 * @param {string} segId
 * @param {any} r
 */
function apply(draft, segId, r) {
  const g = /** @type {any} */ (endingGeometry(draft, segId));
  if (g.reason) return { ok: false, reason: g.reason };
  const { path, d, n, A, B } = g;
  if (r.cut > g.reachIn * 0.95 || r.cut > g.reachOut * 0.95) return { ok: false, reason: `${segId} is too close to another rounded ending` };
  const A0 = { x: A.x, y: A.y }, B0 = { x: B.x, y: B.y };
  const apex = add(scale(add(A0, B0), 0.5), scale(n, r.overshoot));

  // The outgoing side first, then the incoming one, found again after the split (as serif.js does).
  const cout = g.cout, uOut = solveOut(cout, B0, n, r.cut);
  const away = norm(cubicDerivative(cout, uOut)); // along the side, leaving the ending
  const outLine = g.out.type === 'line';
  const Q2 = splitSegmentAt(draft, path, g.out, uOut);
  dropHandlesBetween(path, B.id, Q2.id);
  const hit = findPoint(draft, A.id);
  const inc = hit && segmentsAtNode(hit.path, hit.index).incoming;
  if (!hit || !inc) return { ok: false, reason: `${segId} lost its incoming side while rounding` };
  const cin = segmentCubic(hit.path, inc), uIn = solveIn(cin, A0, n, r.cut);
  const toward = norm(cubicDerivative(cin, uIn)); // along the side, arriving at the ending
  const inLine = inc.type === 'line';
  const Q = splitSegmentAt(draft, path, inc, uIn);
  dropHandlesBetween(path, Q.id, A.id);

  /** @type {(p: Vec) => Point} */
  const handle = (p) => ({ id: newId(draft, 'h'), x: p.x, y: p.y, kind: 'handle' });
  // Each quarter is the affine image of a quarter circle: its centre C lies on the line through the tip along
  // the side, level with the cut point, so C to the tip runs along the side and C to the cut point along the
  // ending. Handles are ELLIPSE_K of those two semi-diameters; on a slanted side C to the tip leans, and the
  // tip's handle carries that lean (the shear) as well as the half-width.
  const v1 = scale(toward, dot(sub(apex, Q), n) / Math.max(dot(toward, n), 1e-9)); // C to the tip, incoming quarter
  const v2 = scale(away, -dot(sub(apex, Q2), n) / Math.max(-dot(away, n), 1e-9)); // C to the tip, outgoing quarter
  const h1 = handle(add(Q, scale(v1, ELLIPSE_K)));
  const h2 = handle(add(apex, scale(add(sub(Q, apex), v1), ELLIPSE_K)));
  const h3 = handle(add(apex, scale(add(sub(Q2, apex), v2), ELLIPSE_K)));
  const h4 = handle(add(Q2, scale(v2, ELLIPSE_K)));
  Q.nodeType = inLine ? 'tangent' : 'smooth';
  Q2.nodeType = outLine ? 'tangent' : 'smooth';
  Object.assign(A, apex, { nodeType: 'smooth' });
  path.points = path.points.filter((/** @type {Point} */ p) => p.id !== B.id);
  const i = path.points.findIndex((/** @type {Point} */ p) => p.id === A.id);
  path.points.splice(i + 1, 0, h3, h4);
  path.points.splice(i, 0, h1, h2);
  return { ok: true, added: [Q.id, Q2.id], removed: [B.id], tip: { x: apex.x, y: apex.y }, width: dist(A0, B0) };
}
