// Hit testing in model space. The SVG controls ignore the pointer; one
// transparent rect takes all input and asks this module what is under it.
// Priority: selected point, node, handle, segment. Ties go to the nearest.

import { segmentsOf, segmentCubic, segIdFor } from '../core/model.js';
import { dist, cubicNearest, lineNearest } from '../core/geometry.js';
import { handleOwner } from '../ops/util.js';
import { treatmentTargets, pickTarget } from '../treatments/targets.js';

/**
 * Which handles can be grabbed: with no selection, all of them; otherwise
 * handles of selected nodes and every handle on a path that holds a selected point.
 */
export function activeHandles(layer, selection) {
  const out = new Set();
  for (const path of layer.paths) {
    const focused = selection.size === 0 || path.points.some((p) => selection.has(p.id));
    path.points.forEach((p, i) => {
      if (p.kind !== 'handle') return;
      if (focused) { out.add(p.id); return; }
      const own = handleOwner(path, i);
      if (own && selection.has(path.points[own.nodeIndex].id)) out.add(p.id);
    });
  }
  return out;
}

/**
 * pt: model point. r: point radius in font units, rs: segment radius in font units. reach: the radius of a point's
 * pointer target (half of --target, 24 px; docs/design/ui-geometry.md), tried last: when no point is within r and no
 * segment within rs, the nearest point within reach wins, whatever its kind. So a node or handle is a 24 px target in
 * open space, and never steals a click from a nearer point or from the curve under the pointer.
 * Returns { kind: 'node'|'handle'|'segment', id, segment, path, t, distance } or null.
 * @param {any} layer @param {{ x: number, y: number }} pt
 * @param {{ r: number, rs: number, reach?: number, selection?: Set<string> }} opts
 */
export function hitTest(layer, pt, { r, rs, reach = r, selection = new Set() }) {
  const handles = activeHandles(layer, selection);
  const rank = (p) => (selection.has(p.id) ? 0 : p.kind === 'node' ? 1 : 2);
  /** The best point within a radius: ranked, the selection first, then nodes, then handles, the nearest within a rank;
   * else the nearest. @param {number} radius @param {boolean} ranked */
  const pointWithin = (radius, ranked) => {
    let best = null;
    for (const path of layer.paths) {
      for (const p of path.points) {
        if (p.kind === 'handle' && !handles.has(p.id)) continue;
        const d = dist(p, pt);
        if (d > radius) continue;
        const cand = { kind: p.kind, id: p.id, path: path.id, distance: d, rank: ranked ? rank(p) : 0 };
        if (!best || cand.rank < best.rank || (cand.rank === best.rank && d < best.distance)) best = cand;
      }
    }
    return best;
  };
  /** @type {any} */
  let best = pointWithin(r, true);
  if (best) return best;
  for (const path of layer.paths) {
    for (const seg of segmentsOf(path)) {
      const c = segmentCubic(path, seg);
      const hit = seg.type === 'line' ? lineNearest(c[0], c[3], pt) : cubicNearest(c, pt, 8);
      if (hit.distance > rs) continue;
      if (!best || hit.distance < best.distance) {
        best = { kind: 'segment', id: segIdFor(path.points[seg.end].id), path: path.id, t: hit.t, distance: hit.distance, segType: seg.type,
          nodes: [path.points[seg.start].id, path.points[seg.end].id] };
      }
    }
  }
  return best ?? (reach > r ? pointWithin(reach, false) : null);
}

/** Points inside a model-space rectangle; onlyNodes for Option-marquee. */
export function pointsInRect(layer, a, b, { onlyNodes = false, selection = new Set() } = {}) {
  const xMin = Math.min(a.x, b.x), xMax = Math.max(a.x, b.x), yMin = Math.min(a.y, b.y), yMax = Math.max(a.y, b.y);
  const handles = activeHandles(layer, selection);
  const out = [];
  for (const path of layer.paths) for (const p of path.points) {
    if (p.kind === 'handle' && (onlyNodes || !handles.has(p.id))) continue;
    if (p.x >= xMin && p.x <= xMax && p.y >= yMin && p.y <= yMax) out.push(p.id);
  }
  return out;
}

/**
 * The Lasso (Shift-V): the points inside a free-form outline in font units, by the even-odd rule, with the same
 * handle rules as pointsInRect (Option: nodes only; handles only where they are shown).
 * @param {any} layer @param {{ x: number, y: number }[]} poly
 * @param {{ onlyNodes?: boolean, selection?: Set<string> }} [o]
 * @returns {string[]}
 */
export function pointsInPolygon(layer, poly, { onlyNodes = false, selection = new Set() } = {}) {
  if (poly.length < 3) return [];
  const handles = activeHandles(layer, selection);
  const inside = (/** @type {{ x: number, y: number }} */ q) => {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i], b = poly[j];
      if ((a.y > q.y) !== (b.y > q.y) && q.x < ((b.x - a.x) * (q.y - a.y)) / (b.y - a.y) + a.x) c = !c;
    }
    return c;
  };
  const out = [];
  for (const path of layer.paths) for (const q of path.points) {
    if (q.kind === 'handle' && (onlyNodes || !handles.has(q.id))) continue;
    if (inside(q)) out.push(q.id);
  }
  return out;
}

/**
 * Treatment editing mode: the treatment target under a model point (r in font units), from
 * the same list the agent's cuts tool reads. { hit } | { ambiguous: [candidates] } | null.
 */
export function hitTreatment(layer, pt, { r }) {
  return pickTarget(treatmentTargets(layer), pt, r);
}

/**
 * The anchor under pt (font units), nearest first, or null. r: radius in font units.
 * @param {any} layer
 * @param {{ x: number, y: number }} pt
 * @param {number} r
 * @returns {{ kind: 'anchor', id: string, name: string, x: number, y: number } | null}
 */
export function hitAnchor(layer, pt, r) {
  let best = null, bd = r;
  for (const a of layer.anchors ?? []) {
    const d = dist(a, pt);
    if (d <= bd) { bd = d; best = { kind: 'anchor', id: a.id, name: a.name, x: a.x, y: a.y }; }
  }
  return best;
}
