// Checks are rules that return warnings. They never change the model.
// Each warning: { code, message, ids }. Codes are concept ids in the 'check' scheme.

import {
  segmentsOf, segmentCubic, pathDirection, pathRoles, findPoint,
} from './model.js';
import { dist, sub, lineIntersection, cubicExtrema } from './geometry.js';
/** @import { Layer, Glyph, Path } from './types.js' */

/** A check's warning; master says which master's layer it is about. @typedef {{ code: string, message: string, ids: string[], master?: string }} CheckWarning */
/** What the zone checks read of a master. @typedef {{ metrics?: Record<string, number>, zones?: Record<string, number> }} ZoneMaster */
/** @typedef {{ id: string, path: string, y: number, metric: string, line: number, zone: number, place: 'on' | 'inside' | 'outside', off: number }} ZoneHit */
/** What the layer checks read of a layer. @typedef {{ paths: Path[], components?: { id: string, base: string }[] }} CheckedLayer */

/** Compatibility across masters: same components, paths, point counts, kinds, node types and start nodes.
 * @param {Record<string, CheckedLayer>} layers
 * @returns {CheckWarning[]}
 */
export function checkCompatibility(layers) {
  /** @type {CheckWarning[]} */
  const warnings = [];
  const entries = Object.entries(layers);
  if (entries.length < 2) return warnings;
  const [refId, ref] = entries[0];
  for (const [mid, layer] of entries.slice(1)) {
    /** @param {CheckedLayer} l */
    const bases = (l) => (l.components ?? []).map((c) => c.base).join(',');
    if (bases(layer) !== bases(ref)) {
      warnings.push({ code: 'incompatible', message: `Master ${mid} has components [${bases(layer)}], ${refId} has [${bases(ref)}]`, ids: (layer.components ?? []).map((c) => c.id) });
    }
    if (layer.paths.length !== ref.paths.length) {
      warnings.push({ code: 'incompatible', message: `Master ${mid} has ${layer.paths.length} paths, ${refId} has ${ref.paths.length}`, ids: [] });
      continue;
    }
    layer.paths.forEach((path, pi) => {
      const rp = ref.paths[pi];
      if (path.points.length !== rp.points.length || path.closed !== rp.closed) {
        warnings.push({ code: 'incompatible', message: `Path ${pi} differs in point count or closure between ${refId} and ${mid}`, ids: [path.id] });
        return;
      }
      path.points.forEach((p, i) => {
        const q = rp.points[i];
        const typeA = p.kind === 'node' ? (p.nodeType === 'corner' ? 'corner' : 'smooth') : 'handle';
        const typeB = q.kind === 'node' ? (q.nodeType === 'corner' ? 'corner' : 'smooth') : 'handle';
        if (typeA !== typeB) warnings.push({ code: 'incompatible', message: `Point ${i} of path ${pi} is ${typeB} in ${refId} but ${typeA} in ${mid}`, ids: [p.id] });
      });
    });
  }
  return warnings;
}

/**
 * Outer contours counterclockwise, counters clockwise.
 * @param {CheckedLayer} layer
 * @returns {CheckWarning[]}
 */
export function checkDirection(layer) {
  const roles = pathRoles(layer);
  /** @type {CheckWarning[]} */
  const out = [];
  layer.paths.forEach((path, i) => {
    if (!path.closed) return;
    const dir = pathDirection(path);
    const want = roles[i] === 'outer' ? 'counterclockwise' : 'clockwise';
    if (dir === 'undefined') out.push({ code: 'zeroArea', message: `${path.id} is closed but encloses no area`, ids: [path.id] });
    else if (dir !== want) out.push({ code: 'wrongDirection', message: `${path.id} is ${roles[i]} but runs ${dir}`, ids: [path.id] });
  });
  return out;
}

/**
 * Open paths.
 * @param {CheckedLayer} layer
 * @returns {CheckWarning[]}
 */
export function checkOpenPaths(layer) {
  return layer.paths.filter((p) => !p.closed).map((p) => ({ code: 'openPath', message: `${p.id} is open`, ids: [p.id] }));
}

/** Smooth nodes with zero-length handles, and handles sitting on their node.
 * @param {CheckedLayer} layer
 * @returns {CheckWarning[]}
 */
export function checkZeroHandles(layer) {
  /** @type {CheckWarning[]} */
  const out = [];
  for (const path of layer.paths) {
    for (const seg of segmentsOf(path)) {
      if (seg.type !== 'cubic') continue;
      const [p0, p1, p2, p3] = segmentCubic(path, seg);
      if (dist(p0, p1) < 0.01) out.push({ code: 'zeroHandle', message: `Handle ${p1.id} sits on its node`, ids: [p1.id] });
      if (dist(p3, p2) < 0.01) out.push({ code: 'zeroHandle', message: `Handle ${p2.id} sits on its node`, ids: [p2.id] });
    }
  }
  return out;
}

/**
 * Handle triangle rule: both handles should stay inside the triangle formed by
 * the two nodes and the point where the handle extensions cross.
 * @param {CheckedLayer} layer
 * @returns {CheckWarning[]}
 */
export function checkHandleTriangle(layer) {
  /** @type {CheckWarning[]} */
  const out = [];
  for (const path of layer.paths) {
    for (const seg of segmentsOf(path)) {
      if (seg.type !== 'cubic') continue;
      const [p0, p1, p2, p3] = segmentCubic(path, seg);
      const hit = lineIntersection(p0, sub(p1, p0), p3, sub(p2, p3));
      // s and u count handle lengths from each node to the crossing. Negative means an S-curve, which has
      // no triangle; between 0 and 1 means the handle tip reaches past the crossing.
      if (!hit || hit.s <= 0 || hit.u <= 0) continue;
      if (hit.s < 1 - 1e-6 || hit.u < 1 - 1e-6) {
        out.push({ code: 'handleTriangle', message: `A handle of segment ${seg.id} leaves its triangle`, ids: [p1.id, p2.id] });
      }
    }
  }
  return out;
}

/** Missing extremes: a curve segment with an interior horizontal or vertical extremum.
 * @param {CheckedLayer} layer
 * @returns {CheckWarning[]}
 */
export function checkExtremes(layer) {
  /** @type {CheckWarning[]} */
  const out = [];
  for (const path of layer.paths) {
    for (const seg of segmentsOf(path)) {
      if (seg.type !== 'cubic') continue;
      const c = segmentCubic(path, seg);
      const ts = [...cubicExtrema(c, 'x'), ...cubicExtrema(c, 'y')].filter((t) => t > 0.02 && t < 0.98);
      if (ts.length) out.push({ code: 'missingExtremum', message: `Segment ${seg.id} has an extremum inside it`, ids: [path.points[seg.end].id] });
    }
  }
  return out;
}

/**
 * All single-layer checks.
 * @param {CheckedLayer} layer
 */
function checkLayer(layer) {
  return [
    ...checkDirection(layer),
    ...checkOpenPaths(layer),
    ...checkZeroHandles(layer),
    ...checkHandleTriangle(layer),
    ...checkExtremes(layer),
  ];
}

/**
 * Every check on a glyph: compatibility, then each master's layer checks.
 * @param {Glyph} glyph
 * @returns {CheckWarning[]}
 */
export function checkGlyph(glyph) {
  const out = checkCompatibility(glyph.layers);
  for (const [mid, layer] of Object.entries(glyph.layers)) {
    for (const w of checkLayer(layer)) out.push({ ...w, master: mid });
  }
  return out;
}

/** The vertical metrics a master can give an overshoot zone (src/ops/master.js setMaster), top down. */
const ZONE_METRICS = ['ascender', 'capHeight', 'xHeight', 'baseline', 'descender'];

/**
 * A master's overshoot zones that hang on a line it has: [{ metric, line, zone }].
 * @param {ZoneMaster} master
 */
export function zonesOf(master) {
  return Object.entries(master.zones ?? {})
    .filter(([k, z]) => ZONE_METRICS.includes(k) && Number.isFinite(z) && z !== 0)
    // A master's baseline is 0 unless it says otherwise (src/store/ufo.js reads it the same way).
    .map(([k, z]) => ({ metric: k, line: master.metrics?.[k] ?? (k === 'baseline' ? 0 : NaN), zone: z }))
    .filter((z) => Number.isFinite(z.line));
}

/** The metrics whose zones are BlueValues; the descender's zone is an OtherBlues pair. */
export const BLUE_METRICS = ['baseline', 'xHeight', 'capHeight', 'ascender'];

/**
 * A master's zones as postscriptBlueValues and postscriptOtherBlues, each a flat list of
 * bottom, top pairs from low to high (the UFO 3 fontinfo.plist keys; the store writes them, and
 * the CFF autohinter puts them in the Private DICT).
 * @param {ZoneMaster} m
 * @returns {{ postscriptBlueValues: number[], postscriptOtherBlues: number[] }}
 */
export function zonesToBlues(m) {
  /** @param {string} k */
  const pair = (k) => { const at = k === 'baseline' ? (m.metrics?.baseline ?? 0) : m.metrics?.[k]; const z = m.zones?.[k]; return at == null || z == null ? null : [Math.min(at, at + z), Math.max(at, at + z)]; };
  /** @param {string[]} ks */
  const flat = (ks) => ks.map(pair).filter((p) => p !== null).sort((p, q) => p[0] - q[0]).flat();
  return { postscriptBlueValues: flat(BLUE_METRICS), postscriptOtherBlues: flat(['descender']) };
}

/**
 * Where each node of a layer sits against its master's overshoot zones (issue #78): `on` the
 * metric line, `inside` the zone (from the line to the zone's edge, both ends included), or
 * `outside` it. A zone is signed: +16 at the cap height reaches from 700 to 716, -16 at the
 * baseline from 0 to -16. Only nodes near a zone are listed, so the list is short: within the
 * zone's own depth beyond its edge, or the same depth on the other side of the line. Handles
 * are not listed; smoothness plays no part. The drawn outline is read (not components or live
 * treatments), so every listed id can be selected. Read-only.
 * @param {{ paths?: { id: string, points: { id: string, kind: string, x: number, y: number }[] }[] }} layer
 * @param {ZoneMaster} master
 * @returns {ZoneHit[]}
 */
export function zoneHits(layer, master) {
  const zones = zonesOf(master);
  /** @type {ZoneHit[]} */
  const out = [];
  if (!zones.length) return out;
  // One tolerance for every class, so a node is never "0 units outside" (offsets print to 0.01).
  const eps = 0.005;
  /** @type {Record<ZoneHit['place'], number>} */
  const rank = { on: 0, inside: 1, outside: 2 };
  for (const path of layer.paths ?? []) {
    for (const p of path.points) {
      if (p.kind !== 'node') continue;
      /** @type {ZoneHit | null} */
      let best = null;
      for (const z of zones) {
        // d: how far the node is from the line, measured toward the zone (positive inside the zone's side).
        const d = (p.y - z.line) * Math.sign(z.zone), depth = Math.abs(z.zone);
        if (d < -depth - eps || d > 2 * depth + eps) continue;
        /** @type {ZoneHit['place']} */
        const place = Math.abs(d) <= eps ? 'on' : d > 0 && d <= depth + eps ? 'inside' : 'outside';
        const off = place === 'outside' ? Math.round((d > 0 ? d - depth : -d) * 100) / 100 : 0;
        const hit = { id: p.id, path: path.id, y: p.y, metric: z.metric, line: z.line, zone: z.zone, place, off };
        // Between two close zones a node belongs to the one it is in, then to the nearer line.
        if (!best || rank[place] < rank[best.place] || (rank[place] === rank[best.place] && Math.abs(p.y - z.line) < Math.abs(best.y - best.line))) best = hit;
      }
      if (best) out.push(best);
    }
  }
  return out;
}

/**
 * Nodes that overshoot past a zone's edge, as check warnings (code outsideZone). A node on the
 * other side of the line is left to the Zones pane: serifs and brackets sit there on purpose.
 * @param {{ paths?: Path[] }} layer
 * @param {ZoneMaster} master
 * @returns {CheckWarning[]}
 */
export function checkZones(layer, master) {
  return zoneHits(layer, master).filter((h) => h.place === 'outside' && (h.y - h.line) * Math.sign(h.zone) > 0).map((h) => {
    const edge = h.line + h.zone;
    return { code: 'outsideZone', message: `${h.id} at y ${h.y} is ${h.off} unit${h.off === 1 ? '' : 's'} outside the ${h.metric} zone (${Math.min(h.line, edge)} to ${Math.max(h.line, edge)})`, ids: [h.id] };
  });
}

export { findPoint };
