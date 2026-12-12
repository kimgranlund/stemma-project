// The ink trap: a notch cut into an inside (concave) corner so ink spread or
// light bleed does not fill it.
//
//            incoming                     A        B
//   ─────────────────●  corner C   =>  ────●      ●────
//                    │                      \    /
//                    │                       \  /     notch: A, tip T, B
//                    │ outgoing               ●  T    (T keeps C's id)
//
// The tip goes straight into the ink along the corner's bisector. Depth and
// aperture are lengths: font units, a share of the local stem ('0.6stem') or
// of the em ('4%em'), or an object keyed by master name or id.
//
// plan() measures and checks one corner without changing anything; apply()
// edits a draft layer in place. Both are pure geometry, so the live outline,
// the bake operation and a worker all run the same code.

import { findPoint, segmentsAtNode, segmentCubic, flattenPath, newId } from '../core/model.js';
import {
  sub, add, scale, norm, len, dot, cross, dist, cubicTAtArc, cubicLength, signedTurn,
} from '../core/geometry.js';
import { splitSegmentAt } from '../ops/util.js';
import { measureLayer } from '../measure/index.js';

export const SHAPES = ['notch', 'round', 'slot'];

export const inkTrap = {
  id: 'inkTrap',
  label: 'Ink traps',
  targetKind: 'corner',
  summary: 'Cut a notch into an inside corner so ink spread does not fill it.',
  appliesTo: 'concave corners',
  params: {
    type: 'object',
    properties: {
      depth: { description: "How far the notch goes into the ink: 40, '0.6stem', '4%em', or { Light: 20, Bold: 50 }" },
      aperture: { description: "Width of the opening along the outline: 30, '0.35stem', '3%em', or per master" },
      shape: { type: 'string', enum: SHAPES, description: 'notch (V), round (U) or slot (flat bottom)' },
      bias: { type: 'number', minimum: -1, maximum: 1, description: 'Leans the opening toward the outgoing (+) or incoming (-) side' },
      minTurn: { type: 'number', minimum: 0, maximum: 180, description: 'Skip corners that turn less than this many degrees' },
    },
    additionalProperties: false,
  },
  plan,
  apply,
};

// ------------------------------------------------------------ lengths

/** Resolve a Length to font units. */
export function resolveLength(value, { stem, unitsPerEm = 1000, master } = {}) {
  if (value == null) return null;
  if (typeof value === 'number') return value;
  if (typeof value === 'object') {
    const v = value[master?.name] ?? value[master?.id];
    if (v == null) throw new Error(`no value for master ${master?.name ?? master?.id} in ${JSON.stringify(value)}`);
    return resolveLength(v, { stem, unitsPerEm, master });
  }
  const s = String(value).trim();
  let m;
  if ((m = s.match(/^(-?\d*\.?\d+)\s*(u|units)?$/))) return Number(m[1]);
  if ((m = s.match(/^(-?\d*\.?\d+)\s*stems?$/))) return Number(m[1]) * stem;
  if ((m = s.match(/^(-?\d*\.?\d+)\s*%\s*em$/))) return (Number(m[1]) / 100) * unitsPerEm;
  throw new Error(`"${value}" is not a length. Use font units (40), a share of the stem ('0.6stem') or of the em ('4%em')`);
}

// ------------------------------------------------------------ measuring

function dirIn(c) { for (const k of [2, 1, 0]) { const v = sub(c[3], c[k]); if (len(v) > 1e-6) return norm(v); } return null; }
function dirOut(c) { for (const k of [1, 2, 3]) { const v = sub(c[k], c[0]); if (len(v) > 1e-6) return norm(v); } return null; }
const segLength = (seg, c) => (seg.type === 'line' ? dist(c[0], c[3]) : cubicLength(c));

/** Distance along a ray to the first crossing with any closed path, beyond `skip`. */
export function rayCast(layer, from, dir, skip = 0.5) {
  let best = Infinity;
  for (const path of layer.paths) {
    if (!path.closed) continue;
    const poly = flattenPath(path, 16);
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const e = sub(b, a);
      const den = cross(dir, e);
      if (Math.abs(den) < 1e-12) continue;
      const q = sub(a, from);
      const s = cross(q, e) / den, u = cross(q, dir) / den;
      if (u >= 0 && u <= 1 && s > skip && s < best) best = s;
    }
  }
  return best;
}

/** Corner geometry at a node: directions, the notch direction and segment lengths. */
function cornerGeometry(layer, nodeId) {
  const hit = findPoint(layer, nodeId);
  if (!hit || hit.point.kind !== 'node') return { reason: `${nodeId} is not a node on this outline` };
  const { incoming, outgoing } = segmentsAtNode(hit.path, hit.index);
  if (!incoming || !outgoing) return { reason: `${nodeId} is the end of an open path, not a corner` };
  const cin = segmentCubic(hit.path, incoming), cout = segmentCubic(hit.path, outgoing);
  const din = dirIn(cin), dout = dirOut(cout);
  if (!din || !dout) return { reason: `${nodeId} sits on a zero-length segment` };
  const u = norm(sub(din, dout));
  return { hit, incoming, outgoing, cin, cout, din, dout, u, C: hit.point, lenIn: segLength(incoming, cin), lenOut: segLength(outgoing, cout) };
}

/** Ink thickness across the stroke on one side of the corner. */
function strokeAcross(layer, g, side) {
  const c = side === 'in' ? g.cin : g.cout;
  const l = side === 'in' ? g.lenIn : g.lenOut;
  const s = Math.min(l * 0.5, 50);
  const seg = side === 'in' ? g.incoming : g.outgoing;
  let p, d;
  if (seg.type === 'line') {
    d = side === 'in' ? g.din : g.dout;
    p = side === 'in' ? sub(g.C, scale(d, s)) : add(g.C, scale(d, s));
  } else {
    const t = cubicTAtArc(c, side === 'in' ? 1 - s / l : s / l);
    const pts = [c[0], c[1], c[2], c[3]];
    const mt = 1 - t;
    p = {
      x: mt * mt * mt * pts[0].x + 3 * mt * mt * t * pts[1].x + 3 * mt * t * t * pts[2].x + t * t * t * pts[3].x,
      y: mt * mt * mt * pts[0].y + 3 * mt * mt * t * pts[1].y + 3 * mt * t * t * pts[2].y + t * t * t * pts[3].y,
    };
    d = side === 'in' ? g.din : g.dout;
  }
  let n = { x: -d.y, y: d.x };
  if (dot(n, g.u) < 0) n = scale(n, -1);
  return rayCast(layer, p, n);
}

/**
 * Check one corner and resolve its numbers. Changes nothing.
 * env: { unitsPerEm, master: { id, name } }
 * Returns { ok: true, depth, aperture, shape, bias, stem, crotch, turn } or { ok: false, reason }.
 */
export function plan(layer, nodeId, params = {}, env = {}) {
  const rec = measureLayer(layer).nodes.get(nodeId);
  if (!rec) return { ok: false, reason: `${nodeId} is not a node on this outline` };
  if (!rec.isCorner) return { ok: false, reason: `${nodeId} is a smooth point, not a corner` };
  const turn = Math.abs(rec.turnAngle);
  if (rec.side !== 'concave') return { ok: false, reason: `${nodeId} is an outside corner; ink traps go on inside corners` };
  if (params.minTurn != null && turn < params.minTurn) return { ok: false, reason: `${nodeId} turns ${Math.round(turn)}°, less than ${params.minTurn}°` };
  const g = cornerGeometry(layer, nodeId);
  if (g.reason) return { ok: false, reason: g.reason };
  const crotch = rayCast(layer, g.C, g.u, 0.25);
  const sides = [strokeAcross(layer, g, 'in'), strokeAcross(layer, g, 'out')].filter(Number.isFinite);
  const stem = sides.length ? Math.min(...sides) : crotch;
  if (!Number.isFinite(stem)) return { ok: false, reason: `no ink found behind ${nodeId}; is the path direction right?` };
  const ctx = { stem, unitsPerEm: env.unitsPerEm ?? 1000, master: env.master };
  let depth, aperture;
  try {
    depth = resolveLength(params.depth, ctx);
    aperture = resolveLength(params.aperture, ctx);
  } catch (err) {
    return { ok: false, reason: err.message };
  }
  const shape = params.shape ?? 'notch';
  const bias = params.bias ?? 0;
  if (!SHAPES.includes(shape)) return { ok: false, reason: `shape ${shape} is not one of ${SHAPES.join(', ')}` };
  if (!(depth > 0)) return { ok: false, reason: `depth must be more than 0 (got ${round(depth)}u)` };
  if (!(aperture > 0)) return { ok: false, reason: `aperture must be more than 0 (got ${round(aperture)}u)` };
  const facts = `stem ${round(stem)}u, depth ${round(depth)}u, crotch ${round(crotch)}u`;
  if (Number.isFinite(crotch) && depth > crotch * 0.8) return { ok: false, reason: `trap would cut through the stroke (${facts})` };
  const dA = (aperture / 2) * (1 - bias), dB = (aperture / 2) * (1 + bias);
  if (dA > g.lenIn * 0.9 || dB > g.lenOut * 0.9) {
    return { ok: false, reason: `aperture ${round(aperture)}u is wider than the sides of the corner (${round(g.lenIn)}u and ${round(g.lenOut)}u)` };
  }
  return { ok: true, depth, aperture, shape, bias, stem, crotch, turn };
}

/**
 * Cut the trap into a draft layer (mutates it). `r` is a successful plan().
 * Returns { ok, added: [new node ids], reason }.
 */
export function apply(draft, nodeId, r) {
  const g0 = cornerGeometry(draft, nodeId);
  if (g0.reason) return { ok: false, reason: g0.reason };
  const dA = (r.aperture / 2) * (1 - r.bias), dB = (r.aperture / 2) * (1 + r.bias);
  // The segments may be shorter now if a neighbouring trap already cut into them.
  if (dA > g0.lenIn * 0.95 || dB > g0.lenOut * 0.95) return { ok: false, reason: `${nodeId} is too close to another trap` };
  const C0 = { x: g0.C.x, y: g0.C.y }, u = g0.u;
  // Split the outgoing side first, then the incoming side; find the node again after each.
  const tB = g0.outgoing.type === 'line' ? dB / g0.lenOut : cubicTAtArc(g0.cout, dB / g0.lenOut);
  const B = splitSegmentAt(draft, g0.hit.path, g0.outgoing, tB);
  const g1 = cornerGeometry(draft, nodeId);
  const tA = g1.incoming.type === 'line' ? 1 - dA / g1.lenIn : cubicTAtArc(g1.cin, 1 - dA / g1.lenIn);
  const A = splitSegmentAt(draft, g1.hit.path, g1.incoming, tA);
  A.nodeType = 'corner';
  B.nodeType = 'corner';
  // Drop the handles between A and C and between C and B: the trap walls are new geometry.
  const path = findPoint(draft, nodeId).path;
  dropHandlesBetween(path, A.id, nodeId);
  dropHandlesBetween(path, nodeId, B.id);
  const C = findPoint(draft, nodeId).point;
  const T = add(C0, scale(u, r.depth));
  const added = [A.id, B.id];
  C.nodeType = 'corner';
  if (r.shape === 'notch') {
    Object.assign(C, { x: T.x, y: T.y });
  } else if (r.shape === 'slot') {
    const a2 = add(A, scale(u, dot(sub(T, A), u)));
    const b2 = add(B, scale(u, dot(sub(T, B), u)));
    Object.assign(C, { x: a2.x, y: a2.y });
    const B2 = { id: newId(draft, 'n'), x: b2.x, y: b2.y, kind: 'node', nodeType: 'corner' };
    const i = path.points.findIndex((p) => p.id === nodeId);
    path.points.splice(i + 1, 0, B2);
    added.push(B2.id);
  } else {
    // round: a U whose tip is a smooth node with handles across the trap.
    const v = norm(sub(B, A));
    const half = dist(A, B) / 2;
    const k1 = Math.max(1, dot(sub(T, A), u)) * 0.55, k2 = half * 0.55;
    Object.assign(C, { x: T.x, y: T.y, nodeType: 'smooth' });
    const mk = (p) => ({ id: newId(draft, 'h'), x: p.x, y: p.y, kind: 'handle' });
    const h1 = mk(add(A, scale(u, k1))), h2 = mk(sub(T, scale(v, k2)));
    const h3 = mk(add(T, scale(v, k2))), h4 = mk(add(B, scale(u, k1)));
    let i = path.points.findIndex((p) => p.id === nodeId);
    path.points.splice(i, 0, h1, h2);
    i = path.points.findIndex((p) => p.id === nodeId);
    path.points.splice(i + 1, 0, h3, h4);
  }
  return { ok: true, added };
}

export function dropHandlesBetween(path, fromId, toId) {
  const P = path.points;
  const n = P.length;
  const a = P.findIndex((p) => p.id === fromId);
  const drop = new Set();
  for (let k = 1, j = (a + 1) % n; k < n && P[j].id !== toId; k++, j = (j + 1) % n) if (P[j].kind === 'handle') drop.add(P[j].id);
  if (drop.size) path.points = P.filter((p) => !drop.has(p.id));
}

const round = (x) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : x);
void signedTurn;
