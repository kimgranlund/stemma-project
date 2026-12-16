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

/**
 * The component under a point, on the drawn outline (session.live: smart placements interpolated, nested parts
 * drawn out), as Glyphs selects one: "Click to select a component" (Glyphs Handbook, Components, read 2026-12-16).
 * A component is hit inside its ink (nonzero winding over its closed paths) or within rs of its outline; the one
 * placed last, which draws on top, wins. Component paths carry ids prefixed with their placement (c3:p1, c3:c1:p1).
 * Returns { kind: 'component', id, distance } or null.
 * @param {{ paths: any[] }} drawn @param {{ x: number, y: number }} pt @param {number} rs
 */
export function hitComponent(drawn, pt, rs) {
  /** @type {Map<string, { winding: number, near: number }>} */
  const by = new Map();
  for (const path of drawn.paths) {
    const i = path.id.indexOf(':');
    if (i < 0) continue;
    const id = path.id.slice(0, i);
    const rec = by.get(id) ?? { winding: 0, near: Infinity };
    by.set(id, rec);
    for (const seg of segmentsOf(path)) {
      const c = segmentCubic(path, seg);
      const hit = seg.type === 'line' ? lineNearest(c[0], c[3], pt) : cubicNearest(c, pt, 8);
      rec.near = Math.min(rec.near, hit.distance);
      if (path.closed) rec.winding += windingOf(seg.type === 'line' ? [c[0], c[3]] : flatten(c), pt);
    }
  }
  let best = null;
  for (const [id, rec] of by) {
    if (rec.winding !== 0 || rec.near <= rs) best = { kind: 'component', id, distance: rec.winding !== 0 ? 0 : rec.near };
  }
  return best;
}

/** A cubic as a polyline of 16 pieces, enough for a click: the error is far under a screen pixel at editing zooms. */
function flatten(c) {
  const out = [];
  for (let k = 0; k <= 16; k++) {
    const t = k / 16, u = 1 - t;
    out.push({ x: u * u * u * c[0].x + 3 * u * u * t * c[1].x + 3 * u * t * t * c[2].x + t * t * t * c[3].x, y: u * u * u * c[0].y + 3 * u * u * t * c[1].y + 3 * u * t * t * c[2].y + t * t * t * c[3].y });
  }
  return out;
}

/** The winding a polyline adds around pt (crossings of the ray to +x, signed by direction). */
function windingOf(pts, pt) {
  let w = 0;
  for (let k = 0; k + 1 < pts.length; k++) {
    const a = pts[k], b = pts[k + 1];
    if (a.y <= pt.y) { if (b.y > pt.y && (b.x - a.x) * (pt.y - a.y) - (pt.x - a.x) * (b.y - a.y) > 0) w++; }
    else if (b.y <= pt.y && (b.x - a.x) * (pt.y - a.y) - (pt.x - a.x) * (b.y - a.y) < 0) w--;
  }
  return w;
}
