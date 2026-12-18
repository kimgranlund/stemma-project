// L1 measures: derived properties as pure functions of a layer.
// Every measure is a property concept in src/vocab/schemes/property.json,
// with a fixed unit, and every measure can be a selector predicate.
//
//   cornerAngle(layer, 'n7') -> 100
//   measureLayer(layer)      -> every derived value at once, cached per layer object
//
// Layers are immutable (operations return new ones), so caching by object identity
// is caching per layer revision.

import {
  segmentsOf, segmentsAtNode, segmentCubic, pathRoles, pathDirection, pathArea, segIdFor,
} from '../core/model.js';
import { sub, len, signedTurn, cubicLength, cubicCurvature, dist, tangentIn, tangentOut, tunni, CORNER_TOLERANCE } from '../core/geometry.js';
import { faces as facesOf } from './whitespace.js';
import { vocab } from '../vocab/index.js';

export { CORNER_TOLERANCE }; // degrees of turn below which a node is not a corner; its home is src/core/geometry.js


const cache = new WeakMap();

/** All derived values for a layer. */
export function measureLayer(layer) {
  const hit = cache.get(layer);
  if (hit) return hit;
  const roles = pathRoles(layer);
  const nodes = new Map(), handles = new Map(), segments = new Map(), paths = new Map();

  layer.paths.forEach((path, pi) => {
    const role = roles[pi];
    const direction = path.closed ? pathDirection(path) : null;
    const expected = role === 'outer' ? 'counterclockwise' : role === 'counter' ? 'clockwise' : null;
    // Positive turn means "bends toward the ink" on a correctly directed contour.
    // When a path runs the wrong way, flip the sign so side stays right.
    const flip = expected && direction !== expected ? -1 : 1;
    const segs = segmentsOf(path);
    paths.set(path.id, {
      id: path.id, role, direction, area: path.closed ? pathArea(path) : 0,
      nodeCount: path.points.filter((p) => p.kind === 'node').length, closed: path.closed,
    });

    for (const seg of segs) {
      const c = segmentCubic(path, seg);
      const tn = seg.type === 'cubic' ? tunni(c) : null;
      const id = segIdFor(path.points[seg.end].id);
      const length = seg.type === 'line' ? dist(c[0], c[3]) : cubicLength(c);
      segments.set(id, { id, path: path.id, type: seg.type, length, tension: tn ? [tn.t1, tn.t2] : null, role, start: path.points[seg.start].id, end: path.points[seg.end].id });
      if (seg.type === 'cubic') {
        const [h0, h1] = seg.handles.map((k) => path.points[k]);
        handles.set(h0.id, { id: h0.id, path: path.id, x: h0.x, y: h0.y, tension: tn ? tn.t1 : null, length: dist(c[0], c[1]), role, segment: id, node: path.points[seg.start].id });
        handles.set(h1.id, { id: h1.id, path: path.id, x: h1.x, y: h1.y, tension: tn ? tn.t2 : null, length: dist(c[3], c[2]), role, segment: id, node: path.points[seg.end].id });
      }
    }

    path.points.forEach((p, i) => {
      if (p.kind !== 'node') return;
      const { incoming, outgoing } = segmentsAtNode(path, i);
      const rec = { id: p.id, path: path.id, x: p.x, y: p.y, type: p.nodeType, role, turnAngle: 0, signedTurn: 0, cornerAngle: 180, side: null, continuity: 'G0', isExtremum: false, isCorner: false };
      if (incoming && outgoing) {
        const ci = segmentCubic(path, incoming), co = segmentCubic(path, outgoing);
        const a = tangentIn(ci), b = tangentOut(co);
        if (a && b) {
          const turn = signedTurn(a, b) * flip;
          rec.turnAngle = Math.abs(turn); // the size of the turn, 0 to 180
          rec.signedTurn = turn; // the same turn with its side: positive is convex
          rec.cornerAngle = 180 - Math.abs(turn);
          rec.isCorner = Math.abs(turn) > CORNER_TOLERANCE;
          rec.side = rec.isCorner ? (turn > 0 ? 'convex' : 'concave') : null;
          if (!rec.isCorner) {
            const k1 = incoming.type === 'line' ? 0 : cubicCurvature(ci, 1);
            const k2 = outgoing.type === 'line' ? 0 : cubicCurvature(co, 0);
            const scale = Math.max(Math.abs(k1), Math.abs(k2), 1e-9);
            rec.continuity = Math.abs(k1 - k2) / scale < 0.01 ? 'G2' : 'G1';
          }
        }
        // Extremum: both neighbouring control points on one side (or level) in x or y, and not mid-line.
        const prev = ci[2], next = co[1];
        const extremeIn = (k) => (prev[k] - p[k]) * (next[k] - p[k]) >= -1e-9 && !(Math.abs(prev[k] - p[k]) < 1e-9 && Math.abs(next[k] - p[k]) < 1e-9 && incoming.type === 'line' && outgoing.type === 'line');
        rec.isExtremum = !rec.isCorner && (extremeIn('x') || extremeIn('y'));
      }
      nodes.set(p.id, rec);
    });
  });

  const out = { nodes, handles, segments, paths };
  cache.set(layer, out);
  return out;
}

const nodeMeasure = (key) => (layer, id) => measureLayer(layer).nodes.get(id)?.[key] ?? null;

/**
 * The measure registry: property id -> { of, unit, values?, valuesOf?, aliases?, fn(layer, id) }.
 * `of` lists the element kinds the measure applies to; `values` lists an enum measure's values, so a
 * selector naming any other value is refused rather than matching nothing (`valuesOf` narrows them by element kind, read
 * from the vocabulary); `aliases` maps a word people
 * use for a value to it (a segment that faces "outer" faces the outside).
 */
export const measures = {
  x: { of: ['point'], unit: 'fontUnit', fn: (layer, id) => lookupPoint(layer, id)?.x ?? null },
  y: { of: ['point'], unit: 'fontUnit', fn: (layer, id) => lookupPoint(layer, id)?.y ?? null },
  type: { of: ['node', 'segment'], unit: 'enum', values: [...vocab.enumOf('nodeType'), ...vocab.enumOf('segmentType')], valuesOf: { node: vocab.enumOf('nodeType'), segment: vocab.enumOf('segmentType') }, fn: (layer, id) => (id[0] === 's' ? measureLayer(layer).segments.get(id)?.type : measureLayer(layer).nodes.get(id)?.type) ?? null },
  turnAngle: { of: ['corner'], unit: 'degree', fn: nodeMeasure('turnAngle') },
  signedTurn: { of: ['corner'], unit: 'degree', fn: nodeMeasure('signedTurn') },
  cornerAngle: { of: ['corner'], unit: 'degree', fn: nodeMeasure('cornerAngle') },
  side: { of: ['corner'], unit: 'enum', values: ['concave', 'convex'], fn: nodeMeasure('side') },
  continuity: { of: ['node'], unit: 'enum', values: ['G0', 'G1', 'G2'], fn: nodeMeasure('continuity') },
  isExtremum: { of: ['node'], unit: 'boolean', fn: nodeMeasure('isExtremum') },
  tension: {
    of: ['handle', 'segment'], unit: 'ratio',
    fn: (layer, id) => { const m = measureLayer(layer); return id[0] === 's' ? m.segments.get(id)?.tension ?? null : m.handles.get(id)?.tension ?? null; },
  },
  length: {
    of: ['segment', 'handle'], unit: 'fontUnit',
    fn: (layer, id) => { const m = measureLayer(layer); return (id[0] === 's' ? m.segments.get(id)?.length : m.handles.get(id)?.length) ?? null; },
  },
  direction: { of: ['path'], unit: 'enum', values: ['clockwise', 'counterclockwise'], aliases: { cw: 'clockwise', ccw: 'counterclockwise' }, fn: (layer, id) => measureLayer(layer).paths.get(id)?.direction ?? null },
  role: { of: ['path', 'point', 'corner'], unit: 'enum', values: ['outer', 'counter', 'open'], fn: (layer, id) => { const m = measureLayer(layer); return (m.paths.get(id) ?? m.nodes.get(id) ?? m.handles.get(id))?.role ?? null; } },
  area: { of: ['path'], unit: 'squareFontUnit', fn: (layer, id) => measureLayer(layer).paths.get(id)?.area ?? null },
  // Lazy: computed on first use and cached per layer, never on every edit.
  faces: { of: ['segment'], unit: 'enum', values: ['counter', 'outside'], aliases: { outer: 'outside' }, fn: (layer, id) => facesOf(layer, id) },
  nodeCount: { of: ['path'], unit: 'count', fn: (layer, id) => measureLayer(layer).paths.get(id)?.nodeCount ?? null },
};

function lookupPoint(layer, id) {
  for (const path of layer.paths) for (const p of path.points) if (p.id === id) return p;
  return null;
}

// Named exports so a measure reads like the vocabulary: cornerAngle(layer, 'n7').
export const turnAngle = measures.turnAngle.fn;
export const cornerAngle = measures.cornerAngle.fn;
export const side = measures.side.fn;
export const continuity = measures.continuity.fn;
export const isExtremum = measures.isExtremum.fn;
export const tension = measures.tension.fn;
export const arcLength = measures.length.fn;
