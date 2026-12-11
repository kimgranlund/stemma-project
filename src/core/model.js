// The font model is plain data: JSON-shaped objects with no classes, methods
// or DOM references, so any part of it can be structured-cloned to a worker.
//
//   Font   { familyName, unitsPerEm, masters: [Master], glyphs: { [name]: Glyph }, rev }
//   Master { id, name, location: { [axisTag]: number }, metrics: { ascender, capHeight, xHeight, baseline, descender } }
//   Glyph  { name, unicodes: [number], category, subCategory, case, layers: { [masterId]: Layer } }
//   Layer  { glyph, masterId, width, paths: [Path], seq }
//   Path   { id, closed, points: [Point] }           points are ordered, cyclic when closed
//   Point  { id, x, y, kind: 'node'|'handle', nodeType?: 'corner'|'smooth'|'tangent'|'g2' }
//
// Names are concept ids from the Stemma vocabulary (src/vocab/schemes).
// Segments are derived from the point list and never stored. A segment is
// addressed by the id of the node that ends it: segment 's7' ends at node 'n7'.

import { cubicAt, lerp, cubicBBox, cubicSignedArea, windingNumber, dist } from './geometry.js';

/**
 * Deep copy of model data. The model is plain JSON-shaped data, so a plain
 * recursive copy is enough, and it is about five times faster than
 * structuredClone on a 1,500-point layer (0.13 ms against 0.65 ms in Node 22).
 * Anything that is not a plain object or array (a typed array, a Map) falls
 * back to structuredClone, so the copy is never shallow.
 */
export function clone(x) {
  if (x === null || typeof x !== 'object') return x;
  if (Array.isArray(x)) {
    const n = x.length, out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = clone(x[i]);
    return out;
  }
  const proto = Object.getPrototypeOf(x);
  if (proto !== Object.prototype && proto !== null) return structuredClone(x);
  const out = {};
  for (const k in x) out[k] = clone(x[k]);
  return out;
}

// ---- ids and addresses ----

/** Allocate a new point or path id on a layer. Layers edited in step keep equal seq, so ids match across masters. */
export function newId(layer, prefix) {
  layer.seq = (layer.seq ?? 0) + 1;
  return `${prefix}${layer.seq}`;
}

export const segIdFor = (nodeId) => 's' + nodeId.slice(1);
export const nodeIdForSeg = (segId) => 'n' + segId.slice(1);
export const isSegId = (id) => typeof id === 'string' && id[0] === 's';

/**
 * Parse an address. Full form 'glyph/master/p2/n14' (master may be '*'), or a bare local id 'n14' / 's14' / 'p2'.
 * Returns { glyph, master, path, id } with missing parts null.
 */
export function parseAddress(addr) {
  const parts = String(addr).split('/');
  if (parts.length === 1) return { glyph: null, master: null, path: null, id: parts[0] };
  if (parts.length === 2) return { glyph: null, master: null, path: parts[0], id: parts[1] };
  if (parts.length === 3) return { glyph: parts[0], master: parts[1], path: parts[2], id: null };
  return { glyph: parts[0], master: parts[1], path: parts[2], id: parts.slice(3).join('/') };
}

export function formatAddress(glyph, masterName, pathId, id) {
  return [glyph, masterName, pathId, id].filter((x) => x != null).join('/');
}

/** Local id of an address or id. */
export const localId = (addr) => parseAddress(addr).id ?? parseAddress(addr).path;

// ---- lookup ----

/** Map from point id to [pathIndex, pointIndex]. */
export function pointIndex(layer) {
  const m = new Map();
  layer.paths.forEach((path, pi) => path.points.forEach((p, i) => m.set(p.id, [pi, i])));
  return m;
}

export function findPoint(layer, id) {
  for (let pi = 0; pi < layer.paths.length; pi++) {
    const path = layer.paths[pi];
    const i = path.points.findIndex((p) => p.id === id);
    if (i >= 0) return { path, pathIndex: pi, index: i, point: path.points[i] };
  }
  return null;
}

export function findPath(layer, pathId) {
  const pathIndex = layer.paths.findIndex((p) => p.id === pathId);
  return pathIndex < 0 ? null : { path: layer.paths[pathIndex], pathIndex };
}

/** Point at index i + step along a path, wrapping when closed; null past the ends of an open path. */
export function stepIndex(path, i, step) {
  const n = path.points.length;
  const j = i + step;
  if (path.closed) return ((j % n) + n) % n;
  return j < 0 || j >= n ? null : j;
}

export function nodeIndices(path) {
  const out = [];
  path.points.forEach((p, i) => p.kind === 'node' && out.push(i));
  return out;
}

// ---- segments ----

/**
 * Derive the segments of a path. Each segment:
 *   { id, type: 'line'|'cubic'|'quadratic', start, end, handles: [indices] }
 * where start and end are point indices of its two nodes.
 */
export function segmentsOf(path) {
  const pts = path.points;
  const n = pts.length;
  const nodes = nodeIndices(path);
  const out = [];
  if (nodes.length === 0) return out;
  for (let k = 0; k < nodes.length; k++) {
    const end = nodes[k];
    let start;
    if (k > 0) start = nodes[k - 1];
    else if (path.closed) start = nodes[nodes.length - 1];
    else continue; // first node of an open path starts no segment
    const handles = [];
    let j = (start + 1) % n;
    while (j !== end) { handles.push(j); j = (j + 1) % n; }
    if (start === end && !path.closed) continue;
    const type = handles.length === 0 ? 'line' : handles.length === 2 ? 'cubic' : 'quadratic';
    out.push({ id: segIdFor(pts[end].id), type, start, end, handles });
  }
  // Order segments from the start node: the closing segment (ending at the start node) goes last.
  if (path.closed && out.length > 1 && out[0].end === nodes[0]) out.push(out.shift());
  return out;
}

export function segmentById(layer, segId) {
  const nodeId = nodeIdForSeg(segId);
  for (let pi = 0; pi < layer.paths.length; pi++) {
    const path = layer.paths[pi];
    const seg = segmentsOf(path).find((s) => path.points[s.end].id === nodeId);
    if (seg) return { path, pathIndex: pi, seg };
  }
  return null;
}

/** Control polygon of a segment as a cubic [p0, p1, p2, p3]. Lines become degenerate cubics at 1/3 and 2/3. */
export function segmentCubic(path, seg) {
  const P = path.points;
  const p0 = P[seg.start], p3 = P[seg.end];
  if (seg.type === 'cubic') return [p0, P[seg.handles[0]], P[seg.handles[1]], p3];
  if (seg.type === 'quadratic' && seg.handles.length === 1) {
    const q = P[seg.handles[0]];
    return [p0, lerp(p0, q, 2 / 3), lerp(p3, q, 2 / 3), p3];
  }
  return [p0, lerp(p0, p3, 1 / 3), lerp(p0, p3, 2 / 3), p3];
}

/** The segment ending at node index i, and the one starting there. */
export function segmentsAtNode(path, i) {
  const segs = segmentsOf(path);
  return {
    incoming: segs.find((s) => s.end === i) ?? null,
    outgoing: segs.find((s) => s.start === i) ?? null,
  };
}

/** Polyline approximation of a path, for area, direction and containment. */
export function flattenPath(path, steps = 8) {
  const out = [];
  for (const seg of segmentsOf(path)) {
    const c = segmentCubic(path, seg);
    if (seg.type === 'line') out.push({ x: c[0].x, y: c[0].y });
    else for (let i = 0; i < steps; i++) out.push(cubicAt(c, i / steps));
  }
  if (!path.closed && path.points.length) {
    const last = path.points[path.points.length - 1];
    out.push({ x: last.x, y: last.y });
  }
  return out;
}

/**
 * Exact bounding box of a layer's outline (curve extrema included), or null when
 * the layer draws nothing. Lone nodes of an open path count.
 */
export function layerBounds(layer) {
  let box = null;
  const grow = (b) => {
    if (!box) { box = { ...b }; return; }
    box.xMin = Math.min(box.xMin, b.xMin); box.yMin = Math.min(box.yMin, b.yMin);
    box.xMax = Math.max(box.xMax, b.xMax); box.yMax = Math.max(box.yMax, b.yMax);
  };
  for (const path of layer.paths) {
    for (const p of path.points) if (p.kind === 'node') grow({ xMin: p.x, yMin: p.y, xMax: p.x, yMax: p.y });
    for (const seg of segmentsOf(path)) if (seg.type !== 'line') grow(cubicBBox(segmentCubic(path, seg)));
  }
  return box;
}

/** Width and sidebearings of a layer: { width, left, right, bounds } (left and right null when empty). */
export function layerMetrics(layer, bounds = layerBounds(layer)) {
  if (!bounds) return { width: layer.width, left: null, right: null, bounds: null };
  return { width: layer.width, left: bounds.xMin, right: layer.width - bounds.xMax, bounds };
}

/** The segments of a path as cubics (lines and quadratics as exactly equivalent cubics). */
export function pathCubics(path) {
  return segmentsOf(path).map((seg) => segmentCubic(path, seg));
}

/**
 * Exact signed area of a closed path (Green's theorem on its cubics), positive when it runs
 * counterclockwise with y up. Open paths have no area here: callers check path.closed.
 */
export function pathArea(path) {
  return pathCubics(path).reduce((sum, c) => sum + cubicSignedArea(c), 0);
}

/** Below this area (square font units) a closed path has no direction. */
export const ZERO_AREA = 1e-9;

/**
 * 'counterclockwise', 'clockwise' (y up) or 'undefined' when the path encloses no area,
 * as geom.contour_direction in the prototype does.
 */
export function pathDirection(path) {
  const a = pathArea(path);
  if (Math.abs(a) <= ZERO_AREA) return 'undefined';
  return a > 0 ? 'counterclockwise' : 'clockwise';
}

/**
 * A point on a path to test its containment by: inside its longest segment (t = 0.37),
 * not at a node, where a ray can slip through the floating-point gap between two
 * segments that should meet exactly. The prototype's geom._inside_point.
 */
export function pathProbe(path) {
  let best = null, bestLen = -1;
  for (const c of pathCubics(path)) {
    const l = dist(c[0], c[3]);
    if (l > bestLen) { best = c; bestLen = l; }
  }
  return best ? cubicAt(best, 0.37) : null;
}

/**
 * Role of each path: 'outer' or 'counter' by nesting depth parity, where a path's depth
 * is the number of other closed paths whose exact outline contains its probe point
 * (nonzero winding). 'open' for open or empty paths. Returns an array aligned with layer.paths.
 */
export function pathRoles(layer) {
  const cubics = layer.paths.map((p) => (p.closed ? pathCubics(p) : []));
  // Control-point boxes contain the curves, so a probe outside one needs no ray cast.
  const boxes = cubics.map((cs) => {
    let xMin = Infinity, yMin = Infinity, xMax = -Infinity, yMax = -Infinity;
    for (const c of cs) for (const p of c) { xMin = Math.min(xMin, p.x); yMin = Math.min(yMin, p.y); xMax = Math.max(xMax, p.x); yMax = Math.max(yMax, p.y); }
    return { xMin, yMin, xMax, yMax };
  });
  return layer.paths.map((path, i) => {
    if (!path.closed || cubics[i].length === 0) return 'open';
    const probe = pathProbe(path);
    let depth = 0;
    cubics.forEach((cs, j) => {
      const b = boxes[j];
      if (j === i || cs.length < 2 || probe.x < b.xMin || probe.x > b.xMax || probe.y < b.yMin || probe.y > b.yMax) return;
      if (windingNumber(cs, probe) !== 0) depth++;
    });
    return depth % 2 === 0 ? 'outer' : 'counter';
  });
}

// ---- construction helpers ----

/**
 * Build a path from a compact spec, allocating ids on the layer.
 * spec: { closed, points: [[x, y, 'corner'|'smooth'|'tangent'|'g2'|'o'], ...] } where 'o' marks a handle.
 */
export function makePath(layer, spec) {
  const path = { id: newId(layer, 'p'), closed: spec.closed !== false, points: [] };
  for (const [x, y, t = 'corner'] of spec.points) {
    if (t === 'o') path.points.push({ id: newId(layer, 'h'), x, y, kind: 'handle' });
    else path.points.push({ id: newId(layer, 'n'), x, y, kind: 'node', nodeType: t });
  }
  return path;
}

export function makeLayer(glyph, masterId, width, pathSpecs = []) {
  const layer = { glyph, masterId, width, paths: [], seq: 0 };
  for (const spec of pathSpecs) layer.paths.push(makePath(layer, spec));
  return layer;
}

/** Rotate a closed path's point list so that it starts at a node (the start node). */
export function normalizeStart(path) {
  if (!path.closed || path.points.length === 0 || path.points[0].kind === 'node') return path;
  const i = path.points.findIndex((p) => p.kind === 'node');
  if (i > 0) path.points = path.points.slice(i).concat(path.points.slice(0, i));
  return path;
}

export function masterById(font, id) {
  return font.masters.find((m) => m.id === id || m.name === id) ?? null;
}

// ------------------------------------------------------------ font settings

// Per-font settings and their defaults (decided 11 December 2026). The shape
// follows the .stemma project folder draft: settings/font.json holds the font
// keys and settings/agent.json the agent keys.
export const DEFAULT_SETTINGS = Object.freeze({
  font: Object.freeze({
    rounding: Object.freeze({ enabled: true, grid: 1 }), // round committed coordinates to the grid
    sharpCornerTurn: 85, // "sharp" means the path turns at least this many degrees
    moveInAllMasters: false, // the opt-in all-masters mode for gestures starts off
  }),
  agent: Object.freeze({
    autonomy: 'direct-with-undo',
    reviewThreshold: Object.freeze({ glyphs: 20 }), // edits touching more glyphs than this become proposals
    // Operation names that always become proposals. Kim decided export and overlap
    // removal propose first; delete and decompose stay direct with undo. Neither
    // operation exists in the registry yet.
    alwaysPropose: Object.freeze(['removeOverlap', 'export']),
  }),
});

export function settingsOf(font) {
  const f = font?.settings?.font ?? {}, a = font?.settings?.agent ?? {};
  return {
    font: { ...DEFAULT_SETTINGS.font, ...f, rounding: { ...DEFAULT_SETTINGS.font.rounding, ...(f.rounding ?? {}) } },
    agent: { ...DEFAULT_SETTINGS.agent, ...a, reviewThreshold: { ...DEFAULT_SETTINGS.agent.reviewThreshold, ...(a.reviewThreshold ?? {}) } },
  };
}

/** A copy of a layer with every point on the grid. Returns the same layer if nothing moves. */
export function roundLayer(layer, grid = 1) {
  const snap = (v) => Math.round(v / grid) * grid;
  let changed = false;
  const paths = layer.paths.map((path) => {
    let pc = false;
    const points = path.points.map((pt) => {
      const x = snap(pt.x), y = snap(pt.y);
      if (x === pt.x && y === pt.y) return pt;
      pc = true;
      return { ...pt, x, y };
    });
    if (!pc) return path;
    changed = true;
    return { ...path, points };
  });
  const width = Math.round(layer.width);
  if (!changed && width === layer.width) return layer;
  return { ...layer, paths, width };
}

/** Round the layers of `after` that differ from `before`; untouched layers keep their identity. */
export function roundChangedLayers(before, after, grid = 1) {
  let changed = false;
  const layers = {};
  for (const [mid, layer] of Object.entries(after.layers)) {
    const r = before?.layers?.[mid] === layer ? layer : roundLayer(layer, grid);
    if (r !== layer) changed = true;
    layers[mid] = r;
  }
  return changed ? { ...after, layers } : after;
}
