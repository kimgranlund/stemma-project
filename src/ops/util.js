// Shared helpers for L0 operations. They work on a draft layer in place.

import {
  findPoint, segmentsOf, segmentsAtNode, segmentCubic, segmentById, newId, normalizeStart,
} from '../core/model.js';
import {
  sub, add, scale, len, norm, dot, dist, lerp, cubicAt, cubicCurvature, cubicTAtArc, cubicExtrema,
  cubicNearest, lineIntersection, angleOf, rad,
} from '../core/geometry.js';

/** The glyph called name, or a failure that lists the glyphs there are. */
export function mustGlyph(font, name, ctx) {
  const g = font.glyphs[name];
  if (!g) ctx.fail(`no glyph ${name}. Glyphs: ${Object.keys(font.glyphs).slice(0, 30).join(', ')}`);
  return g;
}

export function mustPoint(layer, id, ctx) {
  const hit = findPoint(layer, id);
  if (!hit) ctx.fail(`no point ${id} on this layer`);
  return hit;
}

/**
 * Fail when ids names a point this layer does not have. An edit that names a
 * missing point is refused whole, so it never reports success for doing nothing.
 */
export function mustPoints(layer, ids, ctx) {
  const have = new Set();
  for (const path of layer.paths) for (const p of path.points) have.add(p.id);
  const missing = [...new Set(ids)].filter((id) => !have.has(id));
  if (missing.length) ctx.fail(`no point ${missing.join(', ')} on this layer; find lists the points it has`);
}

/** Fail when paths names a path this layer does not have. */
export function mustPaths(layer, paths, ctx) {
  const missing = [...new Set(paths)].filter((id) => !layer.paths.some((p) => p.id === id));
  if (missing.length) ctx.fail(`no path ${missing.join(', ')} on this layer; find lists the paths it has`);
}

export function mustSegment(layer, segId, ctx) {
  const hit = segmentById(layer, segId);
  if (!hit) ctx.fail(`no segment ${segId} on this layer (a segment id is s plus the number of the node that ends it, such as s7 for the segment ending at n7)`);
  return hit;
}

/** The node a handle belongs to, and which side of that node it is on. */
export function handleOwner(path, handleIndex) {
  for (const seg of segmentsOf(path)) {
    const k = seg.handles.indexOf(handleIndex);
    if (k < 0) continue;
    if (seg.type !== 'cubic') return { seg, nodeIndex: k === 0 ? seg.start : seg.end, side: k === 0 ? 'out' : 'in' };
    return k === 0 ? { seg, nodeIndex: seg.start, side: 'out' } : { seg, nodeIndex: seg.end, side: 'in' };
  }
  return null;
}

/**
 * Both sides of a node: for each side, either { handle: index } when the
 * adjacent segment is a cubic, or { line: index of the far node } when it is a line.
 */
export function nodeSides(path, i) {
  const { incoming, outgoing } = segmentsAtNode(path, i);
  const side = (seg, which) => {
    if (!seg) return null;
    if (seg.type === 'cubic') return { seg, handle: which === 'in' ? seg.handles[1] : seg.handles[0] };
    if (seg.type === 'line') return { seg, line: which === 'in' ? seg.start : seg.end };
    return { seg };
  };
  return { in: side(incoming, 'in'), out: side(outgoing, 'out') };
}

/**
 * nodeSides for every node of a path at once, from one pass over its segments.
 * Returns an array indexed by point index; handles have no entry. Use it when
 * an operation visits many nodes: nodeSides derives the segments again on each
 * call, which makes a loop over all nodes quadratic in the path length.
 */
export function nodeSidesTable(path) {
  const table = new Array(path.points.length);
  const at = (i) => (table[i] ??= { in: null, out: null });
  for (const seg of segmentsOf(path)) {
    const tail = at(seg.start), head = at(seg.end);
    if (seg.type === 'cubic') { tail.out = { seg, handle: seg.handles[0] }; head.in = { seg, handle: seg.handles[1] }; }
    else if (seg.type === 'line') { tail.out = { seg, line: seg.end }; head.in = { seg, line: seg.start }; }
    else { tail.out = { seg }; head.in = { seg }; }
  }
  path.points.forEach((p, i) => { if (p.kind === 'node') at(i); });
  return table;
}

/**
 * Enforce a node's continuity constraint. `keep` names the side that must not
 * move ('in' or 'out'); the other side's handle rotates to stay collinear and
 * keeps its own length. A line side is always kept.
 */
export function enforceNode(path, i, keep = 'in', sides = null) {
  const P = path.points;
  const node = P[i];
  if (node.kind !== 'node' || node.nodeType === 'corner' || !node.nodeType) return;
  const s = sides ?? nodeSides(path, i);
  if (!s.in || !s.out) return;
  // Tangent: one side is a line, the handle on the other side follows the line's extension.
  if (s.in.line !== undefined && s.out.handle !== undefined) {
    const dir = norm(sub(node, P[s.in.line]));
    const h = P[s.out.handle];
    const l = Math.max(dot(sub(h, node), dir), 0);
    Object.assign(h, add(node, scale(dir, l)));
    return;
  }
  if (s.out.line !== undefined && s.in.handle !== undefined) {
    const dir = norm(sub(node, P[s.out.line]));
    const h = P[s.in.handle];
    const l = Math.max(dot(sub(h, node), dir), 0);
    Object.assign(h, add(node, scale(dir, l)));
    return;
  }
  if (s.in.handle === undefined || s.out.handle === undefined) return;
  const hin = P[s.in.handle], hout = P[s.out.handle];
  if (keep === 'in') {
    const dir = norm(sub(node, hin));
    if (len(dir) === 0) return;
    Object.assign(hout, add(node, scale(dir, dist(hout, node))));
  } else {
    const dir = norm(sub(node, hout));
    if (len(dir) === 0) return;
    Object.assign(hin, add(node, scale(dir, dist(hin, node))));
  }
}

/** Resolve an `at` argument to a t value on a cubic. */
export function resolveT(cubic, at, isLine) {
  if (at == null) return isLine ? 0.5 : cubicTAtArc(cubic, 0.5);
  if (at.t !== undefined) return at.t;
  if (at.arc !== undefined) return isLine ? at.arc : cubicTAtArc(cubic, at.arc);
  if (at.extremum) {
    const ts = cubicExtrema(cubic, at.extremum === 'x' ? 'x' : 'y');
    return ts.length ? ts[0] : null;
  }
  if (at.nearest) return cubicNearest(cubic, { x: at.nearest[0], y: at.nearest[1] }, 16).t;
  return 0.5;
}

/**
 * Replace the points strictly between point indices `a` and `b` (walking forward, cyclic)
 * with `inner`. Returns the new index of node b.
 */
export function replaceBetween(path, a, b, inner) {
  const P = path.points;
  const n = P.length;
  const keep = [];
  // Walk from b forward to a (inclusive) to collect the untouched run, starting at b.
  let j = b;
  for (let k = 0; k < n; k++) {
    keep.push(P[j]);
    if (j === a) break;
    j = (j + 1) % n;
  }
  // keep = [b, ..., a]; new cycle = [b, ..., a, ...inner]
  const startId = P[0].id;
  path.points = keep.concat(inner);
  // Restore the original start node when it still exists.
  const s = path.points.findIndex((p) => p.id === startId);
  if (s > 0) path.points = path.points.slice(s).concat(path.points.slice(0, s));
  normalizeStart(path);
  return path.points.findIndex((p) => p.id === keep[0].id);
}

/** Split segment `seg` of `path` at t, inserting a new node. Returns the new node. */
export function splitSegmentAt(layer, path, seg, t) {
  const P = path.points;
  const nodeType = seg.type === 'line' ? 'corner' : 'smooth';
  const node = { id: newId(layer, 'n'), x: 0, y: 0, kind: 'node', nodeType };
  if (seg.type === 'line') {
    Object.assign(node, lerp(P[seg.start], P[seg.end], t));
    if (path.closed || seg.end > seg.start) {
      const idx = seg.end === 0 ? P.length : seg.end;
      P.splice(idx, 0, node);
    }
    return node;
  }
  const c = segmentCubic(path, seg);
  const mt = 1 - t;
  const a = lerp(c[0], c[1], t), b = lerp(c[1], c[2], t), cc = lerp(c[2], c[3], t);
  const d = lerp(a, b, t), e = lerp(b, cc, t), f = lerp(d, e, t);
  void mt;
  const h0 = P[seg.handles[0]], h1 = P[seg.handles[1]];
  const hd = { id: newId(layer, 'h'), ...d, kind: 'handle' };
  const he = { id: newId(layer, 'h'), ...e, kind: 'handle' };
  Object.assign(node, f);
  Object.assign(h0, a);
  Object.assign(h1, cc);
  const inner = [h0, hd, node, he, h1];
  replaceBetween(path, seg.start, seg.end, inner);
  return node;
}

/** Tunni point and tensions of a cubic. */

/** Place handle h along its current direction from node at a new length. */
export function setHandleLength(node, h, length) {
  const dir = norm(sub(h, node));
  if (len(dir) === 0) return;
  Object.assign(h, add(node, scale(dir, length)));
}

/** Snap a vector to the nearest 0, 45 or 90 degree direction, keeping its length. */
export function snap45(v) {
  const l = len(v);
  const a = Math.round(angleOf(v) / 45) * 45;
  return { x: Math.cos(rad(a)) * l, y: Math.sin(rad(a)) * l };
}

/**
 * Slide a smooth node along the line between its two handles until the
 * curvature of both segments matches (G2). Bisection to 0.01 units.
 * Returns true when it found a position.
 */
export function solveG2(path, i) {
  const s = nodeSides(path, i);
  if (s.in?.handle === undefined || s.out?.handle === undefined) return false;
  const P = path.points;
  const node = P[i];
  const hin = P[s.in.handle], hout = P[s.out.handle];
  const total = dist(hin, hout);
  if (total < 0.02) return false;
  const f = (u) => {
    const pos = lerp(hin, hout, u);
    const cin = segmentCubic(path, s.in.seg).map((p, k) => (k === 3 ? pos : p));
    const cout = segmentCubic(path, s.out.seg).map((p, k) => (k === 0 ? pos : p));
    return Math.abs(cubicCurvature(cin, 1)) - Math.abs(cubicCurvature(cout, 0));
  };
  let lo = 0.02, hi = 0.98;
  let flo = f(lo), fhi = f(hi);
  if (Math.sign(flo) === Math.sign(fhi)) return false;
  while ((hi - lo) * total > 0.01) {
    const mid = (lo + hi) / 2;
    const fm = f(mid);
    if (Math.sign(fm) === Math.sign(flo)) { lo = mid; flo = fm; } else { hi = mid; fhi = fm; }
  }
  Object.assign(node, lerp(hin, hout, (lo + hi) / 2));
  return true;
}

export { cubicAt };
