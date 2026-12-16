// Cutting a corner back along its two sides: the shared part of roundCorner
// and chamfer. Not a treatment itself (it has no plan or apply).
//
//   incoming side          A ●╮                 A: where the incoming side is cut,
//   ──────────────●C   =>  ───●  ╲              d back from C along the side; C moves
//                 │              ● B            here and keeps its id.
//                 │ outgoing     │              B: a new node, d along the outgoing side.
//
// Distances are arc lengths along each side, so curved sides are cut where a
// pen travelling along them would be d from the corner. What joins A to B is
// the caller's: an arc (roundCorner) or a line (chamfer).

import { findPoint, segmentsAtNode, segmentCubic } from '../core/model.js';
import {
  sub, add, scale, norm, dot, cross, dist, cubicTAtArc, cubicLength, cubicAt, cubicDerivative, signedTurn, unitTangentIn, unitTangentOut, round1 as round,
} from '../core/geometry.js';
import { splitSegmentAt } from '../core/pathEdit.js';
import { measureLayer } from '../measure/index.js';
import { resolveLength, rayCast, dropHandlesBetween } from './inkTrap.js';

/** @import { Vec, Cubic, Point, Path, Segment, Layer } from '../core/types.js' */

/**
 * A corner's two sides, as sidesAt reads them.
 * @typedef {{ hit: { path: Path, index: number, point: Point }, C: Vec, incoming: Segment, outgoing: Segment, cin: Cubic, cout: Cubic, din: Vec, dout: Vec, lenIn: number, lenOut: number, turn: number }} Sides
 */
/** @typedef {{ ok: true, g: Sides, side: string, turn: number, stem: number | null } | { ok: false, reason: string }} CornerCheck */
/** @typedef {{ ok: true, C: Point, B: Point, path: Path, tA: Vec, tB: Vec, inIsLine: boolean, outIsLine: boolean } | { ok: false, reason: string }} Cut */

/** The least a cut may leave of a side, and the least it may cut: under it, rounding on commit puts two nodes on one point. */
const MIN_SIDE = 0.5;
const MIN_CUT = 1;
/** A corner that turns this much or more is a spike: the cut back to round it runs off to infinity. */
const MAX_TURN = 179;

/** @param {Segment} seg @param {Cubic} c */
const segLength = (seg, c) => (seg.type === 'line' ? dist(c[0], c[3]) : cubicLength(c));

/**
 * The two sides of a corner node, read from the outline as it is now (no measure cache, so it
 * is safe on a draft that apply has already changed). Returns the sides, or the reason as a string.
 * @param {{ paths: Path[] }} layer
 * @param {string} nodeId
 * @returns {Sides | string}
 */
function sidesAt(layer, nodeId) {
  const hit = findPoint(layer, nodeId);
  if (!hit || hit.point.kind !== 'node') return `${nodeId} is not a node on this outline`;
  const { incoming, outgoing } = segmentsAtNode(hit.path, hit.index);
  if (!incoming || !outgoing) return `${nodeId} is the end of an open path, not a corner`;
  if (incoming.type === 'quadratic' || outgoing.type === 'quadratic') return `${nodeId} has a quadratic side, which is read and kept but not edited; convert the path to cubic first`;
  const cin = segmentCubic(hit.path, incoming), cout = segmentCubic(hit.path, outgoing);
  const din = unitTangentIn(cin), dout = unitTangentOut(cout);
  const lenIn = segLength(incoming, cin), lenOut = segLength(outgoing, cout);
  if (!din || !dout || !(lenIn > 0) || !(lenOut > 0)) return `${nodeId} sits on a zero-length segment`;
  return { hit, C: { x: hit.point.x, y: hit.point.y }, incoming, outgoing, cin, cout, din, dout, lenIn, lenOut, turn: signedTurn(din, dout) };
}

/**
 * Check that a node is a corner a cut can go on, and measure it. Changes nothing.
 * Returns { ok: true, g, side, turn, stem } or { ok: false, reason }.
 * @param {Layer} layer
 * @param {string} nodeId
 * @param {{ minTurn?: number }} params
 * @returns {CornerCheck}
 */
export function cornerToCut(layer, nodeId, params) {
  const rec = measureLayer(layer).nodes.get(nodeId);
  if (!rec) return { ok: false, reason: `${nodeId} is not a node on this outline` };
  const g = sidesAt(layer, nodeId);
  if (typeof g === 'string') return { ok: false, reason: g };
  if (!rec.isCorner) return { ok: false, reason: `${nodeId} is a smooth point, not a corner` };
  const turn = Math.abs(rec.turnAngle);
  if (params.minTurn != null && turn < params.minTurn) return { ok: false, reason: `${nodeId} turns ${round(turn)}°, less than ${params.minTurn}°` };
  if (turn >= MAX_TURN) return { ok: false, reason: `${nodeId} turns ${round(turn)}°, a spike: the sides run back on themselves, so there is no corner to cut` };
  return { ok: true, g, side: rec.side, turn, stem: stemBeside(layer, g, rec.side) };
}

/**
 * The ink across the stroke beside a corner, the thinner of its two sides, or null when no ink is found.
 * The ink lies along the corner's bisector, inward for an inside corner and outward-reversed for an
 * outside one, which holds whichever way the path runs (measureLayer reads side with the path's direction).
 */
/** @param {Layer} layer @param {Sides} g @param {string} side @returns {number | null} */
function stemBeside(layer, g, side) {
  const u = norm(sub(g.din, g.dout));
  const ink = side === 'concave' ? u : scale(u, -1);
  const across = [];
  for (const which of /** @type {const} */ (['in', 'out'])) {
    const l = which === 'in' ? g.lenIn : g.lenOut;
    const s = Math.min(l * 0.5, 50);
    const { p, tan } = cutPoint(g, which, s);
    let n = { x: -tan.y, y: tan.x };
    if (dot(n, ink) < 0) n = scale(n, -1);
    const w = rayCast(layer, p, n);
    if (Number.isFinite(w)) across.push(w);
  }
  return across.length ? Math.min(...across) : null;
}

/**
 * The point d back from the corner along one side, with the direction of travel there. Changes nothing.
 * @param {Sides} g
 * @param {'in' | 'out'} which
 * @param {number} d
 * @returns {{ p: Vec, tan: Vec, t: number }}
 */
export function cutPoint(g, which, d) {
  const seg = which === 'in' ? g.incoming : g.outgoing;
  const c = which === 'in' ? g.cin : g.cout;
  const len = which === 'in' ? g.lenIn : g.lenOut;
  if (seg.type === 'line') {
    const dir = which === 'in' ? g.din : g.dout;
    const p = which === 'in' ? sub(g.C, scale(dir, d)) : add(g.C, scale(dir, d));
    return { p, tan: dir, t: which === 'in' ? 1 - d / len : d / len };
  }
  const t = cubicTAtArc(c, which === 'in' ? 1 - d / len : d / len);
  const dv = cubicDerivative(c, t);
  const tan = Math.hypot(dv.x, dv.y) > 1e-9 ? norm(dv) : (which === 'in' ? g.din : g.dout);
  return { p: cubicAt(c, t), tan, t };
}

/**
 * Resolve a length param against a corner: font units, stems ('0.25stem'), em ('1%em') or per master.
 * Returns { value } or { reason }.
 */
/**
 * @param {string} name @param {any} value @param {number | null} stem
 * @param {{ unitsPerEm?: number, master?: any } | undefined} env @param {string} nodeId
 * @returns {{ value: number, reason?: undefined } | { reason: string, value?: undefined }}
 */
export function resolveCut(name, value, stem, env, nodeId) {
  let v;
  try {
    v = resolveLength(value, { stem: stem ?? undefined, unitsPerEm: env?.unitsPerEm ?? 1000, master: env?.master });
  } catch (err) {
    return { reason: /** @type {Error} */ (err).message };
  }
  if (v == null || Number.isNaN(v)) return { reason: stem == null && /stem/.test(String(value)) ? `no ink found beside ${nodeId} to measure the stem; give ${name} in font units` : `${name} is missing` };
  if (!(v > 0)) return { reason: `${name} must be more than 0 (got ${round(v)}u)` };
  return { value: v };
}

/**
 * Whether a cut of d back along each side fits the corner's sides, as plan sees them. Returns a reason or null.
 * @param {Sides} g
 * @param {number} d
 * @param {string} what  the param as the reason names it, such as 'radius 30u'
 */
export function fitsSides(g, d, what) {
  if (d < MIN_CUT) return `${what} cuts ${round(d)}u back from the corner, under ${MIN_CUT}u, so rounding on commit would put both ends of the cut on one point`;
  if (d > g.lenIn - MIN_SIDE || d > g.lenOut - MIN_SIDE) return `${what} needs ${round(d)}u of each side, and the sides are ${round(g.lenIn)}u and ${round(g.lenOut)}u`;
  return null;
}

/**
 * Cut a corner back by d along both sides in a draft layer (mutates it): C moves to A and keeps
 * its id, B is new, and nothing is left between them. Refuses a corner that another treatment
 * already cut (its turn is not the planned one any more) and a side a neighbour's cut left too short.
 * Returns { ok: true, C, B, path, tA, tB } (tA, tB: the direction of travel at A and at B) or { ok: false, reason }.
 * @param {Layer} draft
 * @param {string} nodeId
 * @param {number} d
 * @param {number} turn  the plan's turn, in degrees
 * @returns {Cut}
 */
export function cutBack(draft, nodeId, d, turn) {
  const g0 = sidesAt(draft, nodeId);
  if (typeof g0 === 'string') return { ok: false, reason: g0 };
  if (Math.abs(Math.abs(g0.turn) - turn) > 0.5) return { ok: false, reason: `${nodeId} was already cut by another treatment on this corner; detach one of them` };
  if (d > g0.lenIn - MIN_SIDE || d > g0.lenOut - MIN_SIDE) {
    return { ok: false, reason: `${nodeId} meets the cut at the next corner: it needs ${round(d)}u of a side that the other cut left ${round(Math.min(g0.lenIn, g0.lenOut))}u long, and at least ${MIN_SIDE}u must stay between them; use a smaller size or round one corner of the pair` };
  }
  // Split the outgoing side first, then the incoming side; find the node again after each.
  const B = splitSegmentAt(draft, g0.hit.path, g0.outgoing, cutPoint(g0, 'out', d).t);
  const g1 = sidesAt(draft, nodeId);
  if (typeof g1 === 'string') return { ok: false, reason: g1 };
  const A = splitSegmentAt(draft, g1.hit.path, g1.incoming, cutPoint(g1, 'in', d).t);
  const path = g1.hit.path;
  dropHandlesBetween(path, A.id, nodeId);
  dropHandlesBetween(path, nodeId, B.id);
  path.points = path.points.filter((p) => p.id !== A.id);
  const at = findPoint(draft, nodeId), bAt = findPoint(draft, B.id);
  if (!at || !bAt) return { ok: false, reason: `${nodeId} was lost while it was cut` };
  const C = at.point;
  Object.assign(C, { x: A.x, y: A.y });
  const { incoming } = segmentsAtNode(at.path, at.index);
  const { outgoing } = segmentsAtNode(bAt.path, bAt.index);
  if (!incoming || !outgoing) return { ok: false, reason: `${nodeId} was lost while it was cut` };
  const tA = unitTangentIn(segmentCubic(at.path, incoming)) ?? g0.din;
  const tB = unitTangentOut(segmentCubic(bAt.path, outgoing)) ?? g0.dout;
  return { ok: true, C, B, path, tA, tB, inIsLine: incoming.type === 'line', outIsLine: outgoing.type === 'line' };
}

/**
 * The one-cubic arc from A (travelling along tA) to B (arriving along tB): its handle length and
 * the radius of the circle it follows, or a reason when the two tangents do not meet ahead of A
 * and behind B (on curved sides cut far back, they can run apart).
 * For a turn ψ between the tangents and a chord c, the circle's radius is c / (2 sin(ψ/2)) and
 * the handle (4/3)·tan(ψ/4)·radius: the usual cubic circle arc, exact to 0.03% of the radius at 90°.
 * @param {Vec} A @param {Vec} tA @param {Vec} B @param {Vec} tB @param {number} sign  the corner's turn sign
 * @returns {{ radius: number, handle: number, reason?: undefined } | { reason: string, radius?: undefined, handle?: undefined }}
 */
export function arcBetween(A, tA, B, tB, sign) {
  const psi = signedTurn(tA, tB);
  if (Math.sign(psi) !== Math.sign(sign) || Math.abs(psi) < 1 || Math.abs(psi) >= MAX_TURN) return { reason: 'the sides turn the other way where they are cut, so no arc joins them; use a smaller radius' };
  const den = cross(tA, tB);
  const ab = sub(B, A);
  const p = cross(ab, tB) / den, q = -cross(ab, tA) / den;
  if (!(p > 0 && q > 0)) return { reason: 'the sides run apart where they are cut, so no arc joins them; use a smaller radius' };
  const half = (Math.abs(psi) * Math.PI) / 360;
  const radius = dist(A, B) / (2 * Math.sin(half));
  return { radius, handle: (4 / 3) * Math.tan(half / 2) * radius };
}
