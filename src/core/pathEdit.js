// Structural edits on a path, shared by the L0 operations (src/ops/) and the treatments that
// rebuild an outline (src/treatments/): split a segment at t, and replace the points between two
// nodes. They change a draft layer in place and mint ids from the layer, as the ops do.

import { segmentCubic, newId, normalizeStart } from './model.js';
import { lerp } from './geometry.js';

/** @import { Layer, Path, Point, NodeType } from './types.js' */

/**
 * A segment of a path by point index, as segmentsOf returns it.
 * @typedef {{ type: string, start: number, end: number, handles: number[] }} Segment
 */

/**
 * Replace the points strictly between point indices `a` and `b` (walking forward, cyclic)
 * with `inner`. Returns the new index of node b.
 * @param {Path} path
 * @param {number} a
 * @param {number} b
 * @param {Point[]} inner
 * @returns {number}
 */
export function replaceBetween(path, a, b, inner) {
  const P = path.points;
  const n = P.length;
  /** @type {Point[]} */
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

/**
 * Split segment `seg` of `path` at t, inserting a new node. Returns the new node.
 * @param {Layer} layer
 * @param {Path} path
 * @param {Segment} seg
 * @param {number} t
 * @returns {Point}
 */
export function splitSegmentAt(layer, path, seg, t) {
  const P = path.points;
  /** @type {NodeType} */
  const nodeType = seg.type === 'line' ? 'corner' : 'smooth';
  /** @type {Point} */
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
  const a = lerp(c[0], c[1], t), b = lerp(c[1], c[2], t), cc = lerp(c[2], c[3], t);
  const d = lerp(a, b, t), e = lerp(b, cc, t), f = lerp(d, e, t);
  const h0 = P[seg.handles[0]], h1 = P[seg.handles[1]];
  /** @type {Point} */
  const hd = { id: newId(layer, 'h'), ...d, kind: 'handle' };
  /** @type {Point} */
  const he = { id: newId(layer, 'h'), ...e, kind: 'handle' };
  Object.assign(node, f);
  Object.assign(h0, a);
  Object.assign(h1, cc);
  const inner = [h0, hd, node, he, h1];
  replaceBetween(path, seg.start, seg.end, inner);
  return node;
}
