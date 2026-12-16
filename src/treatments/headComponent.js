// The head component: a designer-drawn shape, such as an arrowhead, docked live on an open path's end.
//
// Sources, read 15 December 2026. The Glyphs 4.0 changelog (updates.glyphsapp.com/Glyphs4.0-4000.html): "Similar
// to corners but places on top of the path without fitting in. Useful for Arrow heads on paths with strokes". The
// Glyphs tutorial "Creating icons" (glyphsapp.com/learn/creating-icons): a glyph named _head.arrow, an "upward facing
// arrowhead" with two anchors; "keep the direction anchor below the origin anchor, it controls the orientation of
// the arrowhead", and "The origin anchor is where the arrowhead will dock onto the open path end". So an upward
// head with direction below origin points away from the path: origin-to-direction runs back along it (Stemma's
// reading of the two quotes). Neither source says a head scales with anything, so it is placed at its own size.
//
//        head glyph                        host: an open path ending at E
//
//            ▲                                              ▲
//           ╱●╲  origin                    ───────────────●E╲
//          ╱ ┊ ╲                                          ╱
//            ●  direction
//
// Placing: move origin onto the end node E, and turn the head so the line from origin to direction points back
// along the path from E. The head's closed paths are added to the layer; the open path stays as it is. Editing
// the head glyph redraws every end that uses it (deps, as for corner components).
//
// Each master docks its own master's head. Only the head's closed paths are drawn: its open paths, components and
// any treatments of its own are ignored (a head with head components of its own is refused). Between masters the
// placed heads interpolate point by point like any outline, so where the end turns between masters the head in
// between is turned part way and drawn smaller, by cos(half the turn) halfway: 3.4% at 30 degrees. Nothing corrects that.
//
// Refused, with the reason: a missing head glyph or layer, an origin or direction anchor missing or both at one
// point, a head with no closed path, with head components of its own, or whose closed paths differ between masters
// (checked here, so an edit made after placing is caught, as well as by apply), and a node that is not an open
// path's end.

import { findPoint, segmentsAtNode, segmentCubic, newId } from '../core/model.js';
import { sub, len, unitTangentIn, unitTangentOut } from '../core/geometry.js';

export const headComponent = {
  id: 'headComponent',
  label: 'Head components',
  targetKind: 'end',
  summary: 'Dock a shared, designer-drawn shape (an arrowhead) on an open path\'s end by its origin and direction anchors; editing the head redraws every end that uses it.',
  appliesTo: 'the first or last node of an open path',
  params: {
    type: 'object',
    properties: {
      source: { type: 'string', description: 'The head glyph (by name in a request; stored by glyph id), such as _head.arrow: closed paths and the anchors origin and direction' },
    },
    required: ['source'],
    additionalProperties: false,
  },
  plan,
  apply,
  deps,
};

const idMaps = new WeakMap();

/** The head glyph's layer in a master: by glyph id, then by name. @param {any} env @param {string} source @param {string} [masterId] */
function sourceLayer(env, source, masterId = env?.master?.id) {
  const glyphs = env?.glyphs;
  if (!glyphs || !source) return null;
  let byId = idMaps.get(glyphs);
  if (!byId) { byId = new Map(Object.values(glyphs).filter((/** @type {any} */ g) => g.id).map((/** @type {any} */ g) => [g.id, g])); idMaps.set(glyphs, byId); }
  const g = byId.get(source) ?? glyphs[source];
  return g ? { glyph: g, layer: /** @type {any} */ (g.layers[masterId] ?? null) } : null;
}

/** What a placement depends on besides its host: the head's layers in every master, since their compatibility is checked. @param {any} params @param {any} env */
function deps(params, env) {
  const s = sourceLayer(env, params.source);
  return s ? Object.values(s.glyph.layers) : [null];
}

/** The kinds of a layer's closed paths' points, as one string: equal strings interpolate. @param {any} layer */
const shapeOf = (layer) => layer.paths.filter((/** @type {any} */ p) => p.closed).map((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => q.kind).join()).join('|');

/** The head as closed paths around its origin, and its direction. { head } or { reason }. */
function headOf(/** @type {any} */ env, /** @type {any} */ params, /** @type {string} */ hostGlyph, /** @type {string} */ masterId) {
  const s = sourceLayer(env, params.source, masterId ?? env?.master?.id);
  if (!s) return { reason: `no head glyph ${params.source}` };
  const name = s.glyph.name;
  const where = env?.master?.name ?? 'this master';
  if (hostGlyph && name === hostGlyph) return { reason: `${name} cannot be its own head` };
  if (!s.layer) return { reason: `head ${name} has no layer in ${where}` };
  if (s.layer.treatments?.some((/** @type {any} */ t) => t.type === 'headComponent')) return { reason: `head ${name} carries head components itself; a head must be drawn plainly` };
  const anchor = (/** @type {string} */ n) => (s.layer.anchors ?? []).find((/** @type {any} */ a) => a.name === n);
  const origin = anchor('origin'), direction = anchor('direction');
  if (!origin || !direction) return { reason: `head ${name} needs the anchors origin and direction in ${where}; it has ${(s.layer.anchors ?? []).map((/** @type {any} */ a) => a.name).join(', ') || 'none'}` };
  const d = sub(direction, origin);
  if (len(d) < 1e-6) return { reason: `head ${name}'s origin and direction anchors are at the same point` };
  const closed = s.layer.paths.filter((/** @type {any} */ p) => p.closed);
  if (!closed.length) return { reason: `head ${name} has no closed path to draw in ${where}` };
  // Checked here as well as by apply, so an edit to one master's head after placing is caught.
  const own = shapeOf(s.layer);
  if (Object.values(s.glyph.layers).some((/** @type {any} */ l) => l && shapeOf(l) !== own)) return { reason: `head ${name}'s closed paths differ between masters, so the heads would not interpolate; give every master the same paths and points` };
  return { head: { name, origin: { x: origin.x, y: origin.y }, angle: Math.atan2(d.y, d.x), paths: closed.map((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => ({ x: q.x, y: q.y, kind: q.kind, nodeType: q.nodeType }))) } };
}

/** An open path's end: the node and the unit direction from it back along the path. { E, back } or { reason }. */
function endAt(/** @type {any} */ layer, /** @type {string} */ nodeId) {
  const hit = findPoint(layer, nodeId);
  if (!hit || hit.point.kind !== 'node') return { reason: `${nodeId} is not a node on this outline` };
  if (hit.path.closed) return { reason: `${nodeId} is on a closed path; a head goes on an open path's end` };
  const { incoming, outgoing } = segmentsAtNode(hit.path, hit.index);
  if (incoming && outgoing) return { reason: `${nodeId} is inside its open path, not at an end` };
  if (!incoming && !outgoing) return { reason: `${nodeId}'s path has no segment` };
  // At the last node the path arrives (tangent in, reversed); at the first it leaves (tangent out).
  const back = incoming ? unitTangentIn(segmentCubic(hit.path, incoming)) : unitTangentOut(segmentCubic(hit.path, /** @type {any} */ (outgoing)));
  if (!back) return { reason: `${nodeId} ends a zero-length segment` };
  return { E: { x: hit.point.x, y: hit.point.y }, back: incoming ? { x: -back.x, y: -back.y } : back };
}

/** The head's paths placed at an end: origin on E, origin-to-direction along back. */
function place(/** @type {any} */ head, /** @type {any} */ end) {
  const th = Math.atan2(end.back.y, end.back.x) - head.angle;
  const c = Math.cos(th), s = Math.sin(th);
  return head.paths.map((/** @type {any[]} */ pts) => pts.map((q) => {
    const x = q.x - head.origin.x, y = q.y - head.origin.y;
    return { ...q, x: end.E.x + x * c - y * s, y: end.E.y + x * s + y * c };
  }));
}

/**
 * Check one end and find the head. Changes nothing. env: { master: { id, name }, glyphs }.
 * @param {any} layer @param {string} nodeId @param {any} params @param {any} env
 */
function plan(layer, nodeId, params = {}, env = {}) {
  const h = headOf(env, params, layer.glyph, layer.masterId);
  if (h.reason) return { ok: false, reason: h.reason };
  const end = endAt(layer, nodeId);
  if (end.reason) return { ok: false, reason: end.reason };
  return { ok: true, head: h.head, source: h.head?.name, angle: Math.round(((Math.atan2(/** @type {any} */ (end.back).y, /** @type {any} */ (end.back).x) - /** @type {any} */ (h.head).angle) * 180) / Math.PI * 10) / 10 };
}

/** Add the placed head's paths to a draft layer. @param {any} draft @param {string} nodeId @param {any} r */
function apply(draft, nodeId, r) {
  const end = endAt(draft, nodeId);
  if (end.reason) return { ok: false, reason: end.reason };
  /** @type {string[]} */
  const added = [];
  for (const pts of place(r.head, end)) {
    const path = { id: newId(draft, 'p'), closed: true, points: /** @type {any[]} */ ([]) };
    draft.paths.push(path);
    // newId reads the layer, so put each point in before asking for the next id.
    for (const q of pts) {
      const id = newId(draft, q.kind === 'handle' ? 'h' : 'n');
      path.points.push(q.kind === 'handle' ? { id, x: q.x, y: q.y, kind: 'handle' } : { id, x: q.x, y: q.y, kind: 'node', nodeType: q.nodeType ?? 'corner' });
      if (q.kind !== 'handle') added.push(id);
    }
  }
  return { ok: true, added };
}
