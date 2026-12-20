// The font model is plain data: JSON-shaped objects with no classes, methods
// or DOM references, so any part of it can be structured-cloned to a worker.
//
//   Font   { familyName, unitsPerEm, masters: [Master], glyphs: { [name]: Glyph }, rev }
//   Master { id, name, location: { [axisTag]: number }, metrics: { ascender, capHeight, xHeight, baseline, descender } }
//   Glyph  { name, unicodes: [number], category, subCategory, case, layers: { [masterId]: Layer } }
//   Layer  { glyph, masterId, width, paths: [Path], components?: [Component], anchors?: [Anchor], seq }
//   Component { id, base, transform: [xScale, xyScale, yxScale, yScale, xOffset, yOffset] }   (UFO's order)
//   Anchor { id, name, x, y, attrs? }                 a named attachment point; attrs keeps UFO attributes such as color
//   Path   { id, closed, points: [Point] }           points are ordered, cyclic when closed
//   Point  { id, x, y, kind: 'node'|'handle', nodeType?: 'corner'|'smooth'|'tangent'|'g2' }
//
// Names are concept ids from the Stemma vocabulary (src/vocab/schemes).
// Segments are derived from the point list and never stored. A segment is
// addressed by the id of the node that ends it: segment 's7' ends at node 'n7'.

import { isSmart, smartBase } from './smart.js';
import { cubicAt, lerp, cubicBBox, cubicSignedArea, windingNumber, dist } from './geometry.js';

/** @import { Vec, Cubic, BBox, NodeType, Point, Path, Segment, Transform, Component, Layer, Glyph, Master, Font } from './types.js' */

/**
 * Deep copy of model data. The model is plain JSON-shaped data, so a plain
 * recursive copy is enough, and it is about five times faster than
 * structuredClone on a 1,500-point layer (0.13 ms against 0.65 ms in Node 22).
 * Anything that is not a plain object or array (a typed array, a Map) falls
 * back to structuredClone, so the copy is never shallow.
 * @param {any} x
 * @returns {any}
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
  /** @type {Record<string, any>} */
  const out = /** @type {Record<string, any>} */ ({});
  for (const k in x) out[k] = clone(x[k]);
  return out;
}

/**
 * The default master: the one font.defaultMaster names, else the first.
 * @param {Font} font
 * @returns {Master}
 */
export const defaultMasterOf = (font) => font.masters.find((m) => m.id === font.defaultMaster) ?? font.masters[0];

// ---- ids and addresses ----

/**
 * Allocate a new point or path id on a layer. Layers edited in step keep equal seq, so ids match across masters.
 * @param {{ seq?: number }} layer
 * @param {string} prefix
 * @returns {string}
 */
export function newId(layer, prefix) {
  layer.seq = (layer.seq ?? 0) + 1;
  return `${prefix}${layer.seq}`;
}

/**
 * The font's units per em, or 1000 (the UFO default) when the font does not say. Takes a font or
 * anything that carries its unitsPerEm, such as a treatment env.
 * @param {{ unitsPerEm?: number } | null | undefined} font
 * @returns {number}
 */
export const unitsPerEmOf = (font) => font?.unitsPerEm ?? 1000;

/**
 * @param {string} nodeId
 * @returns {string}
 */
export const segIdFor = (nodeId) => 's' + nodeId.slice(1);
/**
 * @param {string} segId
 * @returns {string}
 */
export const nodeIdForSeg = (segId) => 'n' + segId.slice(1);
/**
 * @param {unknown} id
 * @returns {boolean}
 */
export const isSegId = (id) => typeof id === 'string' && id[0] === 's';

/**
 * Parse an address. Full form 'glyph/master/p2/n14' (master may be '*'), or a bare local id 'n14' / 's14' / 'p2'.
 * Returns { glyph, master, path, id } with missing parts null.
 * @param {unknown} addr
 * @returns {{ glyph: string | null, master: string | null, path: string | null, id: string | null }}
 */
export function parseAddress(addr) {
  const parts = String(addr).split('/');
  if (parts.length === 1) return { glyph: null, master: null, path: null, id: parts[0] };
  if (parts.length === 2) return { glyph: null, master: null, path: parts[0], id: parts[1] };
  if (parts.length === 3) return { glyph: parts[0], master: parts[1], path: parts[2], id: null };
  return { glyph: parts[0], master: parts[1], path: parts[2], id: parts.slice(3).join('/') };
}

/**
 * @param {string | null} [glyph]
 * @param {string | null} [masterName]
 * @param {string | null} [pathId]
 * @param {string | null} [id]
 * @returns {string}
 */
export function formatAddress(glyph, masterName, pathId, id) {
  return [glyph, masterName, pathId, id].filter((x) => x != null).join('/');
}

/** The path part of a junction's address (n/Regular/ink/nx19x21): a corner of the ink outline, not a drawn point. */
export const INK_PATH = 'ink';
/**
 * Whether an address names a junction of the ink outline, which apply and cuts take and no op can edit.
 * @param {string} addr
 * @returns {boolean}
 */
export const isInkAddress = (addr) => parseAddress(addr).path === INK_PATH;

/**
 * Local id of an address or id.
 * @param {unknown} addr
 * @returns {string | null}
 */
export const localId = (addr) => parseAddress(addr).id ?? parseAddress(addr).path;

// ---- lookup ----

/**
 * Map from point id to [pathIndex, pointIndex].
 * @param {{ paths: Path[] }} layer
 * @returns {Map<string, [number, number]>}
 */
export function pointIndex(layer) {
  const m = new Map();
  layer.paths.forEach((path, pi) => path.points.forEach((p, i) => m.set(p.id, [pi, i])));
  return m;
}

/**
 * @param {{ paths: Path[] }} layer
 * @param {string} id
 * @returns {{ path: Path, pathIndex: number, index: number, point: Point } | null}
 */
export function findPoint(layer, id) {
  for (let pi = 0; pi < layer.paths.length; pi++) {
    const path = layer.paths[pi];
    const i = path.points.findIndex((p) => p.id === id);
    if (i >= 0) return { path, pathIndex: pi, index: i, point: path.points[i] };
  }
  return null;
}

/**
 * @param {{ paths: Path[] }} layer
 * @param {string} pathId
 * @returns {{ path: Path, pathIndex: number } | null}
 */
export function findPath(layer, pathId) {
  const pathIndex = layer.paths.findIndex((p) => p.id === pathId);
  return pathIndex < 0 ? null : { path: layer.paths[pathIndex], pathIndex };
}

/**
 * Point at index i + step along a path, wrapping when closed; null past the ends of an open path.
 * @param {Path} path
 * @param {number} i
 * @param {number} step
 * @returns {number | null}
 */
export function stepIndex(path, i, step) {
  const n = path.points.length;
  const j = i + step;
  if (path.closed) return ((j % n) + n) % n;
  return j < 0 || j >= n ? null : j;
}

/**
 * @param {Path} path
 * @returns {number[]}
 */
export function nodeIndices(path) {
  /** @type {number[]} */
  const out = [];
  path.points.forEach((p, i) => p.kind === 'node' && out.push(i));
  return out;
}

// ---- segments ----

/**
 * Derive the segments of a path. Each segment:
 *   { id, type: 'line'|'cubic'|'quadratic', start, end, handles: [indices] }
 * where start and end are point indices of its two nodes.
 * @param {Path} path
 * @returns {Segment[]}
 */
export function segmentsOf(path) {
  const pts = path.points;
  const n = pts.length;
  const nodes = nodeIndices(path);
  /** @type {Segment[]} */
  const out = [];
  if (nodes.length === 0) return out;
  for (let k = 0; k < nodes.length; k++) {
    const end = nodes[k];
    let start;
    if (k > 0) start = nodes[k - 1];
    else if (path.closed) start = nodes[nodes.length - 1];
    else continue; // first node of an open path starts no segment
    /** @type {number[]} */
    const handles = [];
    let j = (start + 1) % n;
    while (j !== end) { handles.push(j); j = (j + 1) % n; }
    if (start === end && !path.closed) continue;
    /** @type {Segment['type']} */
    const type = handles.length === 0 ? 'line' : handles.length === 2 ? 'cubic' : 'quadratic';
    out.push({ id: segIdFor(pts[end].id), type, start, end, handles });
  }
  // Order segments from the start node: the closing segment (ending at the start node) goes last.
  if (path.closed && out.length > 1 && out[0].end === nodes[0]) out.push(/** @type {Segment} */ (out.shift()));
  return out;
}

/**
 * @param {{ paths: Path[] }} layer
 * @param {string} segId
 * @returns {{ path: Path, pathIndex: number, seg: Segment } | null}
 */
export function segmentById(layer, segId) {
  const nodeId = nodeIdForSeg(segId);
  for (let pi = 0; pi < layer.paths.length; pi++) {
    const path = layer.paths[pi];
    const seg = segmentsOf(path).find((s) => path.points[s.end].id === nodeId);
    if (seg) return { path, pathIndex: pi, seg };
  }
  return null;
}

/**
 * Control polygon of a segment as a cubic [p0, p1, p2, p3]. Lines become degenerate cubics at 1/3 and 2/3.
 * @param {Path} path
 * @param {Segment} seg
 * @returns {any[]} four points: the path's own for a cubic, its nodes and computed positions otherwise
 */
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

/**
 * The segment ending at node index i, and the one starting there.
 * @param {Path} path
 * @param {number} i
 * @returns {{ incoming: Segment | null, outgoing: Segment | null }}
 */
export function segmentsAtNode(path, i) {
  const segs = segmentsOf(path);
  return {
    incoming: segs.find((s) => s.end === i) ?? null,
    outgoing: segs.find((s) => s.start === i) ?? null,
  };
}

/**
 * Polyline approximation of a path, for area, direction and containment.
 * @param {Path} path
 * @param {number} [steps]
 * @returns {Vec[]}
 */
export function flattenPath(path, steps = 8) {
  /** @type {Vec[]} */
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
 * @param {{ paths: Path[], components?: Component[], masterId?: string }} layer
 * @param {Font} [font]
 * @returns {BBox | null}
 */
export function layerBounds(layer, font) {
  /** @type {BBox | null} */
  let box = null;
  /** @param {BBox} b */
  const grow = (b) => {
    if (!box) { box = { ...b }; return; }
    box.xMin = Math.min(box.xMin, b.xMin); box.yMin = Math.min(box.yMin, b.yMin);
    box.xMax = Math.max(box.xMax, b.xMax); box.yMax = Math.max(box.yMax, b.yMax);
  };
  for (const path of layer.paths) {
    for (const p of path.points) if (p.kind === 'node') grow({ xMin: p.x, yMin: p.y, xMax: p.x, yMax: p.y });
    for (const seg of segmentsOf(path)) if (seg.type !== 'line') grow(cubicBBox(segmentCubic(path, seg)));
  }
  if (font && layer.components?.length) {
    for (const path of componentPaths(layer, font)) {
      const b = layerBounds({ paths: [path] });
      if (b) grow(b);
    }
  }
  return box;
}

/**
 * Apply a UFO transform [xx, xy, yx, yy, dx, dy] to a point.
 * @param {Transform} t
 * @param {Vec} p
 * @returns {Vec}
 */
export function transformPoint(t, p) {
  const [a, b, c, d, e, f] = t;
  return { x: a * p.x + c * p.y + e, y: b * p.x + d * p.y + f };
}

/**
 * Compose two UFO transforms: outer after inner.
 * @param {Transform} outer
 * @param {Transform} inner
 * @returns {Transform}
 */
export function composeTransforms(outer, inner) {
  const [a, b, c, d, e, f] = outer, [A, B, C, D, E, F] = inner;
  return [a * A + c * B, b * A + d * B, a * C + c * D, b * C + d * D, a * E + c * F + e, b * E + d * F + f];
}

/**
 * The outlines a layer's components draw, flattened: copies of each base glyph's
 * paths in the same master, transformed, nested components included. Path and
 * point ids are prefixed with the component id ('c3:p1'), so they never clash
 * with the layer's own. A missing base or a loop draws nothing.
 * @param {{ components?: Component[], masterId?: string }} layer
 * @param {{ glyphs: Record<string, Glyph>, masters?: Master[] }} font
 * @param {number} [depth]
 * @param {string} [prefix]
 * @returns {(Path & { mirrored?: boolean })[]}
 */
export function componentPaths(layer, font, depth = 0, prefix = '') {
  // Each path carries mirrored: true when the transforms that place it, composed, mirror it.
  /** @type {(Path & { mirrored?: boolean })[]} */
  const out = [];
  if (!layer.components?.length || depth > 16) return out;
  for (const comp of layer.components) {
    // A smart part is drawn at this placement's values (src/core/smart.js).
    const g = glyphNamed(font, comp.base);
    const base = isSmart(g) ? smartBase(font, comp.base, layer.masterId, comp.values) : g?.layers[/** @type {string} */ (layer.masterId)];
    if (!base) continue;
    const pre = `${prefix}${comp.id}:`;
    // A transform with a negative determinant mirrors, which reverses a path's direction.
    const [a, b, c, d] = comp.transform;
    const flips = a * d - b * c < 0;
    const own = base.paths.map((/** @type {Path} */ path) => ({
      ...path, id: pre + path.id,
      points: path.points.map((/** @type {Point} */ pt) => ({ ...pt, id: pre + pt.id, ...transformPoint(comp.transform, pt) })),
      ...(flips ? { mirrored: true } : {}),
    }));
    const nested = componentPaths(base, font, depth + 1, pre).map(({ mirrored, ...path }) => ({
      ...path, points: path.points.map((pt) => ({ ...pt, ...transformPoint(comp.transform, pt) })),
      ...(!!mirrored !== flips ? { mirrored: true } : {}),
    }));
    out.push(...own, ...nested);
  }
  return out;
}

/**
 * Every layer a glyph has, each with its target: the masters' ('m1'), the intermediate layers ('m1~i1') and the smart
 * layers ('m1~s1').
 * @param {Pick<Glyph, 'layers' | 'intermediates' | 'smartLayers'>} glyph
 * @returns {[target: string, layer: Layer][]}
 */
export function everyLayer(glyph) {
  return [
    ...Object.entries(glyph.layers),
    ...Object.entries(glyph.intermediates ?? {}).map(([iid, l]) => /** @type {[string, Layer]} */ ([`${l.masterId}~${iid}`, l])),
    ...Object.entries(glyph.smartLayers ?? {}).flatMap(([mid, ls]) => ls.map((l) => /** @type {[string, Layer]} */ ([`${mid}~${/** @type {any} */ (l).smartId}`, l]))),
  ];
}

/**
 * The glyph names a glyph reaches through its components, in every master (itself excluded unless it loops). With an
 * intermediate's id, a glyph that has a layer there is followed through that layer, as it is drawn there.
 * @param {Font} font
 * @param {string} name
 * @param {Set<string>} [seen]
 * @param {string | null} [intermediate]
 * @returns {Set<string>}
 */
export function componentClosure(font, name, seen = new Set(), intermediate) {
  const g = glyphNamed(font, name);
  if (!g) return seen;
  const there = intermediate && g.intermediates?.[intermediate];
  for (const layer of there ? [there] : Object.values(g.layers)) {
    for (const c of layer.components ?? []) {
      if (seen.has(c.base)) continue;
      seen.add(c.base);
      componentClosure(font, c.base, seen, intermediate);
    }
  }
  return seen;
}

/**
 * Component placements in the glyphs `names` that draw nothing in `font`: a base
 * glyph that is missing (or has no layer in that master), or one that leads back
 * to its host, on any layer. Each is { host, target, placement, base, reason: 'missing' | 'cycle' }, the target being
 * the layer's (everyLayer; targetLabel names it).
 * @param {Font} font
 * @param {Iterable<string>} names
 * @returns {{ host: string, target: string, placement: string, base: string, reason: 'missing' | 'cycle' }[]}
 */
export function brokenComponents(font, names) {
  /** @type {{ host: string, target: string, placement: string, base: string, reason: 'missing' | 'cycle' }[]} */
  const out = [];
  for (const host of names) {
    const g = glyphNamed(font, host);
    if (!g) continue;
    for (const [target, layer] of everyLayer(g)) {
      const [master, sub] = splitTarget(target);
      const smart = !!sub && layer !== g.intermediates?.[sub];
      for (const c of layer.components ?? []) {
        const base = glyphNamed(font, c.base);
        const missing = !base || (!isSmart(base) && !base.layers[master]);
        // A smart layer's plain placements are not drawn where the glyph is placed, only its smart ones (smart.js). The way back is followed
        // through master layers, so a loop that runs through a second glyph's smart layer is not found.
        const loops = !missing && (!smart || isSmart(base)) && (c.base === host || componentClosure(font, c.base, new Set(), sub).has(host));
        if (missing || loops) out.push({ host, target, placement: c.id, base: c.base, reason: missing ? 'missing' : 'cycle' });
      }
    }
  }
  return out;
}

/** How deep a chain of components componentUses follows before it calls the search incomplete. */
const USES_DEPTH = 16;
/** How many routes componentUses lists before it calls the search incomplete. */
const USES_LIMIT = 2000;

/**
 * Every place `name` is drawn through components in one master: the hosts that
 * place it directly, and those that place a glyph that places it, each route
 * counted once (two placements, or two routes through one glyph, are two
 * occurrences). Each occurrence has its chain of { glyph, placement } from the
 * host down to the source and the composed transform that maps a source point
 * into the host. Read-only.
 * Returns { source, master, rev, hosts, occurrences: { direct, indirect, total },
 * uses: [...], diagnostics: [...], complete }.
 * @param {Font} font
 * @param {string} name
 * @param {string} masterId
 */
export function componentUses(font, name, masterId) {
  if (!glyphNamed(font, name)) throw new Error(`No glyph ${name}`);
  if (!font.masters.some((m) => m.id === masterId)) throw new Error(`No master ${masterId}. Masters: ${font.masters.map((m) => m.id).join(', ')}`);
  // Reverse edges in this master: base -> placements of it.
  const into = new Map();
  for (const g of Object.values(font.glyphs)) {
    for (const c of g.layers[masterId]?.components ?? []) {
      if (!into.has(c.base)) into.set(c.base, []);
      into.get(c.base).push({ host: g.name, placement: c.id, transform: c.transform });
    }
  }
  /** @typedef {{ host: string, hostId: string | null, chain: { glyph: string, placement: string }[], depth: number, transform: Transform }} Use */
  /** @type {Use[]} */
  const uses = [];
  /** @type {Record<string, any>[]} */
  const diagnostics = [];
  const noted = new Set();
  /** @param {Record<string, any>} d */
  const note = (d) => { const k = JSON.stringify(d); if (!noted.has(k)) { noted.add(k); diagnostics.push(d); } };
  let complete = true;
  /**
   * @param {string} base
   * @param {{ glyph: string, placement: string }[]} below
   * @param {Transform} matrix
   * @param {Set<string>} seen
   */
  const walk = (base, below, matrix, seen) => {
    for (const e of into.get(base) ?? []) {
      const chain = [{ glyph: e.host, placement: e.placement }, ...below];
      if (seen.has(e.host)) {
        diagnostics.push({ kind: 'cycle', chain: chain.map((c) => `${c.glyph}:${c.placement}`) });
        complete = false;
        continue;
      }
      if (uses.length >= USES_LIMIT) {
        if (!noted.has('limit')) { noted.add('limit'); diagnostics.push({ kind: 'limit', note: `stopped after ${USES_LIMIT} routes` }); }
        complete = false;
        return;
      }
      const m = composeTransforms(e.transform, matrix);
      const baseGlyph = font.glyphs[base];
      // The base draws nothing in this master, so the route is reported but the answer is not complete.
      if (!baseGlyph.layers[masterId] && !isSmart(baseGlyph)) { note({ kind: 'missingLayer', glyph: base, host: e.host, placement: e.placement }); complete = false; }
      if (isSmart(baseGlyph)) note({ kind: 'smart', glyph: base, host: e.host, placement: e.placement, note: 'a smart placement draws an interpolation of the part, so its points do not move one for one' });
      uses.push({ host: e.host, hostId: font.glyphs[e.host].id ?? null, chain, depth: chain.length, transform: m });
      if (chain.length >= USES_DEPTH && into.get(e.host)?.length) { complete = false; diagnostics.push({ kind: 'truncated', chain: chain.map((c) => `${c.glyph}:${c.placement}`) }); continue; }
      walk(e.host, chain, m, new Set([...seen, e.host]));
    }
  };
  walk(name, [], [1, 0, 0, 1, 0, 0], new Set([name]));
  /** @param {Use} u */
  const key = (u) => `${u.host}\u0000${u.chain.map((c) => c.placement).join('/')}`;
  const collator = new Intl.Collator('en', { numeric: true });
  uses.sort((a, b) => collator.compare(key(a), key(b)));
  const direct = uses.filter((u) => u.depth === 1).length;
  return {
    source: name, sourceId: font.glyphs[name].id ?? null, master: masterId, rev: font.rev ?? 0,
    hosts: new Set(uses.map((u) => u.host)).size,
    occurrences: { direct, indirect: uses.length - direct, total: uses.length },
    complete, diagnostics, uses,
  };
}

/**
 * A glyph with fn run on every layer it has: the masters', its intermediate layers and its smart layers.
 * A change that must reach all of them (a rename) goes through here, so none is left behind.
 * @template {Pick<Glyph, 'layers' | 'intermediates' | 'smartLayers'>} G
 * @param {G} glyph @param {(layer: Layer) => Layer} fn @returns {G}
 */
export function mapLayers(glyph, fn) {
  const each = (/** @type {Record<string, Layer>} */ ls) => Object.fromEntries(Object.entries(ls).map(([id, l]) => [id, fn(l)]));
  return {
    ...glyph, layers: each(glyph.layers),
    ...(glyph.intermediates ? { intermediates: each(glyph.intermediates) } : {}),
    ...(glyph.smartLayers ? { smartLayers: Object.fromEntries(Object.entries(glyph.smartLayers).map(([mid, ls]) => [mid, ls.map(fn)])) } : {}),
  };
}

/** A layer as far as its components go. @typedef {{ components?: Component[] }} Placing */

/**
 * Glyphs that use `name` as a component directly, on any layer: a master's, an intermediate or a smart one.
 * @param {{ glyphs: Record<string, { name: string, layers: Record<string, Placing>, intermediates?: Record<string, Placing>, smartLayers?: Record<string, Placing[]> }> }} font
 * @param {string} name
 * @returns {string[]}
 */
export function componentUsers(font, name) {
  const places = (/** @type {Placing} */ l) => !!l.components?.some((c) => c.base === name);
  return Object.values(font.glyphs)
    .filter((g) => everyLayer(/** @type {any} */ (g)).some(([, l]) => places(l)))
    .map((g) => g.name);
}

/**
 * Width and sidebearings of a layer: { width, left, right, bounds } (left and right null when empty).
 * @param {Layer} layer
 * @param {Font} [font]
 * @param {BBox | null} [bounds]
 * @returns {{ width: number, left: number | null, right: number | null, bounds: BBox | null }}
 */
export function layerMetrics(layer, font, bounds = layerBounds(layer, font)) {
  if (!bounds) return { width: layer.width, left: null, right: null, bounds: null };
  return { width: layer.width, left: bounds.xMin, right: layer.width - bounds.xMax, bounds };
}

/**
 * The segments of a path as cubics (lines and quadratics as exactly equivalent cubics).
 * @param {Path} path
 * @returns {Cubic[]}
 */
export function pathCubics(path) {
  return segmentsOf(path).map((seg) => segmentCubic(path, seg));
}

/**
 * Exact signed area of a closed path (Green's theorem on its cubics), positive when it runs
 * counterclockwise with y up. Open paths have no area here: callers check path.closed.
 * @param {Path} path
 * @returns {number}
 */
export function pathArea(path) {
  return pathCubics(path).reduce((sum, c) => sum + cubicSignedArea(c), 0);
}

/** Below this area (square font units) a closed path has no direction. */
export const ZERO_AREA = 1e-9;

/**
 * 'counterclockwise', 'clockwise' (y up) or 'undefined' when the path encloses no area,
 * as geom.contour_direction in the prototype does.
 * @param {Path} path
 * @returns {'counterclockwise' | 'clockwise' | 'undefined'}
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
 * @param {Path} path
 * @returns {Vec | null}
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
 * is the number of other closed paths whose exact outline contains all of it (nonzero winding).
 * "All of it" is tested at a probe inside every segment, not at nodes, where a ray can slip
 * between segments: a stroke drawn overlapping another (a K's leg starting inside its arm)
 * is partly inside and stays an outer contour. 'open' for open or empty paths. Returns an array aligned with layer.paths.
 * @param {{ paths: Path[] }} layer
 * @returns {('outer' | 'counter' | 'open')[]}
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
    const probes = cubics[i].map((c) => cubicAt(c, 0.37));
    let depth = 0;
    cubics.forEach((cs, j) => {
      const b = boxes[j];
      if (j === i || cs.length < 2) return;
      if (probes.every((q) => q.x >= b.xMin && q.x <= b.xMax && q.y >= b.yMin && q.y <= b.yMax && windingNumber(cs, q) !== 0)) depth++;
    });
    return depth % 2 === 0 ? 'outer' : 'counter';
  });
}

// ---- construction helpers ----

/**
 * Build a path from a compact spec, allocating ids on the layer.
 * spec: { closed, points: [[x, y, 'corner'|'smooth'|'tangent'|'g2'|'o'], ...] } where 'o' marks a handle.
 * @param {{ seq?: number }} layer
 * @param {{ closed?: boolean, points: any[][] }} spec
 * @returns {Path}
 */
export function makePath(layer, spec) {
  /** @type {Path} */
  const path = { id: newId(layer, 'p'), closed: spec.closed !== false, points: [] };
  for (const [x, y, t = 'corner'] of spec.points) {
    if (t === 'o') path.points.push({ id: newId(layer, 'h'), x, y, kind: 'handle' });
    else path.points.push({ id: newId(layer, 'n'), x, y, kind: 'node', nodeType: /** @type {NodeType} */ (t) });
  }
  return path;
}

/**
 * @param {string} glyph
 * @param {string} masterId
 * @param {number} width
 * @param {{ closed?: boolean, points: any[][] }[]} [pathSpecs]
 * @returns {Layer}
 */
export function makeLayer(glyph, masterId, width, pathSpecs = []) {
  /** @type {Layer} */
  const layer = { glyph, masterId, width, paths: [], seq: 0 };
  for (const spec of pathSpecs) layer.paths.push(makePath(layer, spec));
  return layer;
}

/**
 * Rotate a closed path's point list so that it starts at a node (the start node).
 * @param {Path} path
 * @returns {Path}
 */
export function normalizeStart(path) {
  if (!path.closed || path.points.length === 0 || path.points[0].kind === 'node') return path;
  const i = path.points.findIndex((p) => p.kind === 'node');
  if (i > 0) path.points = path.points.slice(i).concat(path.points.slice(0, i));
  return path;
}

/**
 * @param {Font} font
 * @param {string | null | undefined} id
 * @returns {Master | null}
 */
export function masterById(font, id) {
  return font.masters.find((m) => m.id === id || m.name === id) ?? null;
}

/**
 * A layer target from a master name or id, or 'Bold~s2' for a part glyph's
 * smart layer s2 in Bold: the master id, with '~s2' kept. null when no such master.
 * @param {Font} font
 * @param {unknown} spec
 * @returns {string | null}
 */
export function resolveTarget(font, spec) {
  const [name, smart] = String(spec).split('~');
  const m = masterById(font, name);
  return m ? (smart ? `${m.id}~${smart}` : m.id) : null;
}

/**
 * resolveTarget for a reader that takes a master or one of its intermediate layers (metrics, uses,
 * kerning, spacing): a sub-layer id must name an intermediate layer of that master, or a smart layer
 * some glyph has in it, so Light~bogus or Light~i2 (an intermediate of Bold) is refused, not read as Light.
 * Throws a teaching error; null spec gives null.
 * @param {Font} font
 * @param {unknown} spec
 * @returns {string | null}
 */
export function resolveLayerTarget(font, spec) {
  if (spec == null || spec === '') return null;
  const t = resolveTarget(font, spec);
  const names = font.masters.map((m) => m.name).join(', ');
  if (!t) throw new Error(`No master ${spec}. Masters: ${names}; an intermediate layer is Master~id, such as Light~i1.`);
  const [mid, sid] = splitTarget(t);
  if (!sid) return t;
  const own = (/** @type {any} */ (font).designspace?.intermediates ?? []).filter((/** @type {any} */ x) => x.master === mid);
  if (own.some((/** @type {any} */ x) => x.id === sid)) return t;
  if (Object.values(font.glyphs).some((g) => /** @type {any} */ (g).smartLayers?.[mid]?.some((/** @type {any} */ x) => x.smartId === sid))) return t;
  const m = masterById(font, mid);
  throw new Error(`${m?.name ?? mid} has no intermediate layer ${sid}. ${own.length ? `Its intermediate layers: ${own.map((/** @type {any} */ x) => `${m?.name}~${x.id} (${x.name})`).join(', ')}.` : 'It has no intermediate layers.'}`);
}

// ------------------------------------------------------------ layer targets

/**
 * A layer target names one layer of a glyph: a master id ('m1'), or the master id
 * with a tilde and the id of one of the glyph's smart layers ('m1~s2') or of an
 * intermediate layer ('m1~i1'). The layer in view (session state.master) is one,
 * and so is the master part of a point address (s/Light~i1/p1/n4).
 * @param {unknown} target
 * @returns {[string, string | null]} the master id and the sub-layer id, or null
 */
export function splitTarget(target) {
  const t = String(target ?? '');
  const i = t.indexOf('~');
  return i < 0 ? [t, null] : [t.slice(0, i), t.slice(i + 1)];
}

/**
 * The master a layer target belongs to: 'm1~i1' -> 'm1', 'm1' -> 'm1'. For what
 * stays per master while an intermediate layer is in view: metrics, zones,
 * kerning, treatment defaults, names.
 * @param {string} target
 */
export const masterOfTarget = (target) => splitTarget(target)[0];

/**
 * The glyph's intermediate layer sid in master mid, or null (a smart layer of the same id wins).
 * @param {any} glyph @param {string} mid @param {string} sid
 */
function intermediateOf(glyph, mid, sid) {
  const l = glyph?.intermediates?.[sid];
  return l && (l.masterId == null || l.masterId === mid) && !glyph.smartLayers?.[mid]?.some((/** @type {any} */ x) => x.smartId === sid) ? l : null;
}

/**
 * The glyph of this name, or undefined. Use it for a name a person or a model gave: font.glyphs is a plain
 * object, so font.glyphs['constructor'] is Object's own when the font has no such glyph.
 * @template T
 * @param {{ glyphs: Record<string, T> }} font
 * @param {string | null | undefined} name
 * @returns {T | undefined}
 */
export function glyphNamed(font, name) {
  return name != null && Object.hasOwn(font.glyphs, name) ? font.glyphs[name] : undefined;
}

/**
 * The layer a target names in a glyph: a master layer, a smart layer or an
 * intermediate layer; undefined when the glyph has none there.
 * @param {any} glyph
 * @param {string} target
 * @returns {Layer | undefined}
 */
export function layerInView(glyph, target) {
  if (!glyph) return undefined;
  const [mid, sid] = splitTarget(target);
  if (!sid) return glyph.layers[mid];
  return glyph.smartLayers?.[mid]?.find((/** @type {any} */ l) => l.smartId === sid) ?? intermediateOf(glyph, mid, sid) ?? undefined;
}

/**
 * The layer a target names, or, for a glyph with no drawing there, its master's layer: for
 * reads over many glyphs (a find in "the current master" while an intermediate layer is in view),
 * where a glyph without that intermediate is drawn by its master. null when neither exists.
 * @param {any} glyph
 * @param {string} target
 * @returns {{ target: string, layer: Layer } | null}
 */
export function layerOrMaster(glyph, target) {
  const own = layerInView(glyph, target);
  if (own) return { target, layer: own };
  const mid = masterOfTarget(target);
  const layer = glyph?.layers[mid];
  return layer ? { target: mid, layer } : null;
}

/**
 * The layer a glyph is drawn from where many glyphs show at once (the Grid, the glyph list, the SVG export) and in
 * `render`: the glyph in view shows the layer in view, a smart or intermediate layer included; every other glyph,
 * and the glyph in view when it has no drawing there, shows its master's layer (#251). null when neither exists.
 * @param {any} glyph
 * @param {string} target the layer in view
 * @param {boolean} inView whether this glyph is the glyph in view
 * @returns {{ target: string, layer: Layer } | null}
 */
export function layerShown(glyph, target, inView) {
  return layerOrMaster(glyph, inView ? target : masterOfTarget(target));
}

/**
 * The glyph with the layer a target names replaced.
 * @param {any} glyph @param {string} target @param {Layer} layer
 */
export function withLayerInView(glyph, target, layer) {
  const [mid, sid] = splitTarget(target);
  if (!sid) return { ...glyph, layers: { ...glyph.layers, [mid]: layer } };
  if (intermediateOf(glyph, mid, sid)) return { ...glyph, intermediates: { ...glyph.intermediates, [sid]: layer } };
  return { ...glyph, smartLayers: { ...glyph.smartLayers, [mid]: glyph.smartLayers[mid].map((/** @type {any} */ l) => (l.smartId === sid ? layer : l)) } };
}

/**
 * Every layer target of a glyph that interpolates: its master layers, then its
 * intermediate layers ('m1~i1'), in font order. What "move in all masters" runs in.
 * @param {any} glyph
 * @returns {string[]}
 */
export function sourceTargets(glyph) {
  return [...Object.keys(glyph.layers), ...Object.entries(glyph.intermediates ?? {}).map(([iid, /** @type {any} */ l]) => `${l.masterId}~${iid}`)];
}

/**
 * A layer target as an address spells it: the master's name, with the sub-layer id kept
 * ('Light~i1', as in s/Light~i1/p1/n4).
 * @param {Font} font
 * @param {string} target
 */
export function targetSpelling(font, target) {
  const [mid, sid] = splitTarget(target);
  const name = masterById(font, mid)?.name ?? mid;
  return sid ? `${name}~${sid}` : name;
}

/**
 * A layer target as people read it: the master's name, then an intermediate's
 * name ('Light {500}'); a smart layer's id stays as typed ('Light~s1').
 * @param {Font} font
 * @param {string} target
 */
export function targetLabel(font, target) {
  const [mid, sid] = splitTarget(target);
  const name = masterById(font, mid)?.name ?? mid;
  if (!sid) return name;
  const im = (font.designspace?.intermediates ?? []).find((/** @type {any} */ x) => x.id === sid && x.master === mid);
  return im ? `${name} ${im.name}` : `${name}~${sid}`;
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

/**
 * @param {Font | null | undefined} font
 */
export function settingsOf(font) {
  const f = font?.settings?.font ?? {}, a = font?.settings?.agent ?? {};
  // The caller policy (src/core/policy.js) refuses a threshold that is not a count and a list that is
  // not a list, so a hand-edited settings file ("50", null) is read here: a number in a string is
  // taken, and anything else falls back to the default, rather than every edit throwing.
  const raw = a.reviewThreshold?.glyphs;
  const given = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(raw) ? Number(raw) : NaN;
  const glyphs = Number.isFinite(given) && given >= 0 ? given : DEFAULT_SETTINGS.agent.reviewThreshold.glyphs;
  const alwaysPropose = Array.isArray(a.alwaysPropose) ? a.alwaysPropose.filter((/** @type {unknown} */ x) => typeof x === 'string') : DEFAULT_SETTINGS.agent.alwaysPropose;
  return {
    font: { ...DEFAULT_SETTINGS.font, ...f, rounding: { ...DEFAULT_SETTINGS.font.rounding, ...(f.rounding ?? {}) } },
    agent: { ...DEFAULT_SETTINGS.agent, ...a, reviewThreshold: { ...DEFAULT_SETTINGS.agent.reviewThreshold, ...(a.reviewThreshold && typeof a.reviewThreshold === 'object' ? a.reviewThreshold : {}), glyphs }, alwaysPropose },
  };
}

/**
 * A copy of a layer with its points on the grid. Returns the same layer if nothing moves.
 *
 * With no `before`, every point is snapped. With `before` (the layer as it was
 * before the edit), only what the edit moved is rounded, so off-grid points the
 * edit did not touch, such as imported ones, stay exactly where they were:
 *   - a point whose id is new is snapped;
 *   - a point that moved by a fraction of the grid is snapped;
 *   - a point that moved by whole grid steps on both axes keeps its offset from
 *     the grid (a whole-outline shift does not reshape an off-grid outline);
 *   - a point that did not move is left alone.
 * The width is rounded to whole units only when the edit changed it.
 * @param {Layer} layer
 * @param {number} [grid]
 * @param {Layer | null} [before]
 * @returns {Layer}
 */
export function roundLayer(layer, grid = 1, before = null) {
  /** @param {number} v */
  const snap = (v) => Math.round(v / grid) * grid;
  /** @param {number} d */
  const whole = (d) => Math.abs(d / grid - Math.round(d / grid)) < 1e-9;
  let old = null;
  if (before) {
    old = new Map();
    for (const path of before.paths ?? []) for (const pt of path.points) old.set(pt.id, pt);
  }
  let changed = false;
  const paths = layer.paths.map((path) => {
    let pc = false;
    const points = path.points.map((pt) => {
      const o = old?.get(pt.id);
      if (o) {
        const dx = pt.x - o.x, dy = pt.y - o.y;
        if (dx === 0 && dy === 0) return pt;
        if (whole(dx) && whole(dy)) return pt;
      }
      const x = snap(pt.x), y = snap(pt.y);
      if (x === pt.x && y === pt.y) return pt;
      pc = true;
      return { ...pt, x, y };
    });
    if (!pc) return path;
    // A handle level or plumb with its node stays so: snapped apart, the two would leave an extremum inside the curve.
    const src = path.points, n = src.length;
    for (let i = 0; i < n; i++) {
      if (src[i].kind !== 'handle') continue;
      for (const j of [(i + n - 1) % n, (i + 1) % n]) {
        if (src[j].kind === 'handle' || (!path.closed && Math.abs(i - j) !== 1)) continue;
        const h = points[i], node = points[j];
        if (Math.abs(src[i].y - src[j].y) < 1e-3 && h.y !== node.y) points[i] = { ...h, y: node.y };
        if (Math.abs(src[i].x - src[j].x) < 1e-3 && h.x !== node.x) points[i] = { ...points[i], x: node.x };
        break;
      }
    }
    changed = true;
    return { ...path, points };
  });
  const width = before && layer.width === before.width ? layer.width : Math.round(layer.width);
  // Component offsets go on the grid by the same rule as points; their scale stays as it is.
  const oldComp = new Map((before?.components ?? []).map((c) => [c.id, c]));
  let components = layer.components;
  if (components?.length) {
    let cc = false;
    const next = components.map((c) => {
      const o = oldComp.get(c.id);
      const [dx, dy] = o ? [c.transform[4] - o.transform[4], c.transform[5] - o.transform[5]] : [NaN, NaN];
      if (o && ((dx === 0 && dy === 0) || (whole(dx) && whole(dy)))) return c;
      const x = snap(c.transform[4]), y = snap(c.transform[5]);
      if (x === c.transform[4] && y === c.transform[5]) return c;
      cc = true;
      return { ...c, transform: [...c.transform.slice(0, 4), x, y] };
    });
    if (cc) { components = next; changed = true; }
  }
  // Anchors go on the grid by the same rule.
  const oldAnchor = new Map((before?.anchors ?? []).map((a) => [a.id, a]));
  let anchors = layer.anchors;
  if (anchors?.length) {
    let ac = false;
    const next = anchors.map((a) => {
      const o = oldAnchor.get(a.id);
      if (o && ((a.x === o.x && a.y === o.y) || (whole(a.x - o.x) && whole(a.y - o.y)))) return a;
      const x = snap(a.x), y = snap(a.y);
      if (x === a.x && y === a.y) return a;
      ac = true;
      return { ...a, x, y };
    });
    if (ac) { anchors = next; changed = true; }
  }
  if (!changed && width === layer.width) return layer;
  const out = { ...layer, paths, width };
  if (components) out.components = components;
  if (anchors) out.anchors = anchors;
  return out;
}

/**
 * Round the layers of `after` that differ from `before`, moving only the points
 * the edit moved or added (see roundLayer). Untouched layers keep their identity;
 * a layer with no counterpart in `before` is rounded whole.
 * @param {Glyph | null | undefined} before
 * @param {Glyph} after
 * @param {number} [grid]
 * @returns {Glyph}
 */
export function roundChangedLayers(before, after, grid = 1) {
  let changed = false;
  /** @type {Record<string, Layer>} */
  const layers = /** @type {Record<string, any>} */ ({});
  for (const [mid, layer] of Object.entries(after.layers)) {
    const prev = before?.layers?.[mid];
    const r = prev === layer ? layer : roundLayer(layer, grid, prev ?? null);
    if (r !== layer) changed = true;
    layers[mid] = r;
  }
  return changed ? { ...after, layers } : after;
}
