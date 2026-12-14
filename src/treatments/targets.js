// Where treatments can go and where they already are, as pickable targets.
//
// The canvas's treatment editing mode and the agent's cuts tool read the same
// list, so a click and a command name the same thing:
//
//   { target: { junction: 'nx4x7' } | { node: 'n6' } | { ending: 's3' } | { shape: '*' | 'p2' }, x, y,
//     eligible: true|false, placed: [{ id: 't1', type: 'inkTrap' }] }
//
// A shape target (the whole glyph, '*', or one path) is for a treatment that draws from
// the whole outline, such as a line-fill (#295). Its position is the centre of its bounds.
// Placed shape treatments are always listed; eligible shapes only with { shapes: true },
// so the corner picking mode does not gain a target in every counter.
// Eligible targets are the inside corners of the ink outline (the union of the
// layer's paths), so the corner where two overlapping strokes cross is a
// junction target and the strokes themselves stay editable. A placed treatment
// whose target no longer exists on the outline is listed with stale: true and
// no position: it cannot be picked, but it is not lost. A junction treatment whose
// segments now cross a different number of times than when it was attached is
// listed the same way with ambiguous: true (GitHub #98), never at the crossing
// that now carries its id.
//
// pickTarget is hit testing in model space: the same point picks the same
// target at every zoom and pan. Two candidates under the pointer are not
// guessed between; the pick is ambiguous and lists them.

import { inkOutline } from '../pathops/index.js';
import { findPoint, segmentById } from '../core/model.js';
import { measureLayer } from '../measure/index.js';
import { targetId, ambiguousJunction } from './index.js';

/**
 * Pickable targets of one layer: eligible inside corners, eligible shapes when asked, and every placed treatment.
 * @param {any} layer
 * @param {{ shapes?: boolean }} [options]
 */
export function treatmentTargets(layer, { shapes = false } = {}) {
  const ink = inkOutline(layer);
  const byId = new Map();
  if (shapes) {
    const ids = /** @type {{ id: string }[]} */ (layer.paths).map((p) => p.id);
    for (const target of [{ shape: '*' }, ...ids.map((id) => ({ shape: id }))]) {
      const at = positionOf(layer, ink.layer, target);
      if (at) byId.set(targetId(target), { target, ...at, eligible: true, placed: [] });
    }
  }
  for (const rec of measureLayer(ink.layer).nodes.values()) {
    if (!rec.isCorner || rec.side !== 'concave') continue;
    const src = ink.source.get(rec.id);
    const target = src?.junction ? { junction: rec.id } : { node: src?.node ?? rec.id };
    byId.set(targetId(target), { target, x: rec.x, y: rec.y, eligible: true, placed: [] });
  }
  for (const t of layer.treatments ?? []) {
    const id = targetId(t.target);
    if (ambiguousJunction(t, ink.source)) {
      const key = `${id}?ambiguous`;
      if (!byId.has(key)) byId.set(key, { target: { ...t.target }, x: null, y: null, eligible: false, ambiguous: true, placed: [] });
      byId.get(key).placed.push({ id: t.id, type: t.type });
      continue;
    }
    let entry = byId.get(id);
    if (!entry) {
      const at = positionOf(layer, ink.layer, t.target);
      entry = at ? { target: { ...t.target }, ...at, eligible: false, placed: [] } : { target: { ...t.target }, x: null, y: null, eligible: false, stale: true, placed: [] };
      byId.set(id, entry);
    }
    entry.placed.push({ id: t.id, type: t.type });
  }
  return [...byId.values()];
}

/**
 * Model-space position of a target, or null when it is gone from the outline.
 * @param {any} layer
 * @param {any} inkLayer
 * @param {any} target
 */
function positionOf(layer, inkLayer, target) {
  if (target.shape != null) {
    /** @type {{ id: string, points: { x: number, y: number }[] }[]} */
    const all = layer.paths;
    const pts = (target.shape === '*' ? all : all.filter((p) => p.id === target.shape)).flatMap((p) => p.points);
    if (!pts.length) return null;
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
    return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
  }
  if (target.ending != null) {
    const hit = segmentById(layer, target.ending);
    if (!hit) return null;
    const a = hit.path.points[hit.seg.start], b = hit.path.points[hit.seg.end];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }
  const p = findPoint(target.junction != null ? inkLayer : layer, targetId(target))?.point;
  return p && p.kind === 'node' ? { x: p.x, y: p.y } : null;
}

/**
 * The target under a model point. r: pick radius in font units (screen pixels / zoom).
 * Each placed treatment is its own candidate; an eligible target with none is one too.
 * Returns { hit: { target, treatment, x, y, distance } }, { ambiguous: [candidates] } or null.
 */
export function pickTarget(targets, pt, r) {
  const found = [];
  for (const t of targets) {
    if (t.x == null) continue;
    const distance = Math.hypot(t.x - pt.x, t.y - pt.y);
    if (distance > r) continue;
    const base = { target: t.target, x: t.x, y: t.y, distance };
    if (t.placed.length) for (const p of t.placed) found.push({ ...base, treatment: p.id, type: p.type });
    else found.push({ ...base, treatment: null, type: null });
  }
  if (!found.length) return null;
  found.sort((a, b) => a.distance - b.distance);
  return found.length === 1 ? { hit: found[0] } : { ambiguous: found };
}
