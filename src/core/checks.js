// Checks are rules that return warnings. They never change the model.
// Each warning: { code, message, ids }. Codes are concept ids in the 'check' scheme.

import {
  segmentsOf, segmentCubic, pathDirection, pathRoles, findPoint,
} from './model.js';
import { dist, sub, lineIntersection, cubicExtrema } from './geometry.js';

/** Compatibility across masters: same components, paths, point counts, kinds, node types and start nodes. */
export function checkCompatibility(layers) {
  const warnings = [];
  const entries = Object.entries(layers);
  if (entries.length < 2) return warnings;
  const [refId, ref] = entries[0];
  for (const [mid, layer] of entries.slice(1)) {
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

/** Outer contours counterclockwise, counters clockwise. */
export function checkDirection(layer) {
  const roles = pathRoles(layer);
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

export function checkOpenPaths(layer) {
  return layer.paths.filter((p) => !p.closed).map((p) => ({ code: 'openPath', message: `${p.id} is open`, ids: [p.id] }));
}

/** Smooth nodes with zero-length handles, and handles sitting on their node. */
export function checkZeroHandles(layer) {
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
 */
export function checkHandleTriangle(layer) {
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

/** Missing extremes: a curve segment with an interior horizontal or vertical extremum. */
export function checkExtremes(layer) {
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

/** All single-layer checks. */
export function checkLayer(layer) {
  return [
    ...checkDirection(layer),
    ...checkOpenPaths(layer),
    ...checkZeroHandles(layer),
    ...checkHandleTriangle(layer),
    ...checkExtremes(layer),
  ];
}

export function checkGlyph(glyph) {
  const out = checkCompatibility(glyph.layers);
  for (const [mid, layer] of Object.entries(glyph.layers)) {
    for (const w of checkLayer(layer)) out.push({ ...w, master: mid });
  }
  return out;
}

export { findPoint };
