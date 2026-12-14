// What a canvas selection resolves to for the actions that need whole things:
// the closed paths a union takes, the curve a tension preview tunes. Pure
// functions of a layer and a selection; a selection that does not resolve
// cleanly gives a reason, never a wider guess (a union never falls back to the
// whole layer).
//
//   selectedClosedPaths(layer, selection) -> { paths } | { error }
//   tensionTarget(layer, selection)       -> { segment, tensions } | { error } | null
//   selectionBounds(layer, selection)     -> { points, ink } | null   (control points vs the curves)
//   resizeStep(layer, selection, { width, height, pivot }) -> { op, args } | { error }
//   cornerAction(layer, selection)        -> { op, args } | { error } | null   (split or rejoin)
//   nextPoint(layer, selection, dir)      -> id | null   (Tab and Shift-Tab)
//   fitCurveSegments(layer, selection)    -> segment ids   (Fit Curve, Option-Ctrl-1 to 8)
//   fitCurveTension(index)                -> tension of Fit Curve button 1 to 8
//   invertSelection(layer, selection)     -> ids           (Cmd-Option-Shift-I)

import { segmentsOf, segmentCubic, findPoint, segIdFor, layerInView, targetLabel } from '../core/model.js';
import { tunni, cubicBBox, bboxOf } from '../core/geometry.js';

/**
 * Paths whose every point is selected. A union needs two or more, all closed;
 * a path selected in part makes the whole request fail, so nothing outside the
 * selection is ever merged.
 * @param {any} layer
 * @param {Set<string>} selection
 * @returns {{ paths: string[] } | { error: string }}
 */
export function selectedClosedPaths(layer, selection) {
  if (!selection.size) return { error: 'Select the paths to join first: double-click a path, or Shift-click more' };
  const whole = [], partial = [];
  for (const path of layer.paths) {
    const n = path.points.filter((p) => selection.has(p.id)).length;
    if (!n) continue;
    if (n === path.points.length) whole.push(path); else partial.push(path.id);
  }
  const stale = [...selection].filter((id) => !findPoint(layer, id));
  if (stale.length) return { error: `${stale.length} selected point${stale.length > 1 ? 's are' : ' is'} no longer on this layer; select again` };
  if (partial.length) return { error: `${partial.join(', ')} ${partial.length > 1 ? 'are' : 'is'} only partly selected; select whole paths (double-click a path) to join them` };
  const open = whole.filter((p) => !p.closed).map((p) => p.id);
  if (open.length) return { error: `${open.join(', ')} ${open.length > 1 ? 'are' : 'is'} open; only closed paths join` };
  if (whole.length < 2) return { error: 'Select two or more whole closed paths to join' };
  return { paths: whole.map((p) => p.id) };
}

/**
 * The cubic a tension preview tunes: the segment of one selected handle, or the
 * one segment whose two nodes are the whole selection. null when the selection
 * is not about one curve; an error when that curve has no Tunni point.
 * @param {any} layer
 * @param {Set<string>} selection
 * @returns {{ segment: string, tensions: [number, number] } | { error: string, segment: string } | null}
 */
export function tensionTarget(layer, selection) {
  if (!selection.size || selection.size > 2) return null;
  for (const path of layer.paths) {
    const P = path.points;
    for (const seg of segmentsOf(path)) {
      if (seg.type !== 'cubic') continue;
      const ids = [seg.start, ...seg.handles, seg.end].map((i) => P[i].id);
      const [n0, h0, h1, n1] = ids;
      const one = selection.size === 1 && (selection.has(h0) || selection.has(h1));
      const both = selection.size === 2 && selection.has(n0) && selection.has(n1);
      if (!one && !both) continue;
      const segment = segIdFor(n1);
      const tn = tunni(segmentCubic(path, seg));
      if (!tn) return { segment, error: `${segment} has no Tunni point (its handles are parallel or cross); tension is undefined there` };
      return { segment, tensions: [tn.t1, tn.t2] };
    }
  }
  return null;
}

/**
 * Two boxes for the selection. points: every selected point, handles included,
 * the box a transform scales. ink: the exact extent of the selected segments'
 * curves (extrema included), the box the letter shows; a handle that reaches
 * past the curve makes points larger than ink. null with fewer than two points.
 * @param {any} layer
 * @param {Set<string>} selection
 */
export function selectionBounds(layer, selection) {
  const pts = [], boxes = [];
  for (const path of layer.paths) {
    const P = path.points;
    for (const p of P) if (selection.has(p.id)) pts.push(p);
    for (const seg of segmentsOf(path)) {
      if (selection.has(P[seg.start].id) && selection.has(P[seg.end].id)) boxes.push(cubicBBox(segmentCubic(path, seg)));
    }
  }
  if (pts.length < 2) return null;
  const points = bboxOf(pts);
  const ink = boxes.length ? bboxOf(boxes.flatMap((b) => [{ x: b.xMin, y: b.yMin }, { x: b.xMax, y: b.yMax }])) : null;
  return { points, ink };
}

const PIVOTS = { center: [0.5, 0.5], bottomLeft: [0, 0], bottom: [0.5, 0], bottomRight: [1, 0], left: [0, 0.5], right: [1, 0.5], topLeft: [0, 1], top: [0.5, 1], topRight: [1, 1] };
export const PIVOT_NAMES = Object.keys(PIVOTS);

/**
 * Scale the selected points to a new width and/or height of their point bounds,
 * around a pivot of that box (center, bottomLeft ... topRight), as one
 * transformPoints step. A side with no span (all points on one vertical line,
 * say) has no scale that reaches another size: that is refused, never a divide
 * by zero; keeping the size on such a side is a no-op for it.
 * @param {any} layer
 * @param {Set<string>} selection
 * @param {{ width?: number, height?: number, pivot?: string }} o
 * @returns {{ op: string, args: { ids: string[], matrix: number[] } } | { error: string }}
 */
export function resizeStep(layer, selection, { width, height, pivot = 'center' }) {
  const b = selectionBounds(layer, selection);
  if (!b) return { error: 'select two or more points to resize' };
  const at = PIVOTS[pivot];
  if (!at) return { error: `pivot must be one of ${PIVOT_NAMES.join(', ')}` };
  // A span under a twentieth of a unit shows as 0 and has no meaningful scale.
  const FLAT = 0.05;
  const scaleFor = (want, span, axis) => {
    if (want == null || !Number.isFinite(want)) return 1;
    if (span < FLAT) return Math.abs(want - span) < FLAT ? 1 : { error: `the selection has no ${axis} (its points line up), so no scale gives it ${want}; select points that span it` };
    if (want <= 0) return { error: `${axis} must be more than 0` };
    return want / span;
  };
  const w = b.points.xMax - b.points.xMin, h = b.points.yMax - b.points.yMin;
  const sx = scaleFor(width, w, 'width'), sy = scaleFor(height, h, 'height');
  if (typeof sx === 'object') return sx;
  if (typeof sy === 'object') return sy;
  const px = b.points.xMin + at[0] * w, py = b.points.yMin + at[1] * h;
  // A selected node brings its handles, so a curve keeps its shape as it scales.
  const ids = new Set([...selection].filter((id) => findPoint(layer, id)));
  for (const path of layer.paths) {
    const P = path.points;
    for (const seg of segmentsOf(path)) {
      if (seg.type === 'line') continue;
      const [first, ...rest] = seg.handles;
      if (ids.has(P[seg.start].id) && first != null) ids.add(P[first].id);
      const last = rest.length ? rest[rest.length - 1] : first;
      if (ids.has(P[seg.end].id) && last != null) ids.add(P[last].id);
    }
  }
  return { op: 'transformPoints', args: { ids: [...ids], matrix: [sx, 0, 0, sy, px - sx * px, py - sy * py] } };
}

/**
 * resizeStep for each master, each from that master's own bounds, so every master
 * keeps its own size and pivot: one step per master, pinned to it.
 * @param {any} font
 * @param {any} glyph
 * @param {Set<string>} selection
 * @param {{ width?: number, height?: number, pivot?: string }} o
 * @param {string[]} masterIds  the masters to resize, the current one first
 * @returns {{ steps: any[] } | { error: string }}
 */
export function resizeSteps(font, glyph, selection, o, masterIds) {
  const first = layerInView(glyph, masterIds[0]);
  const b = selectionBounds(first, selection);
  if (!b) return { error: 'select two or more points to resize' };
  // The size typed is for the master in view; the others scale by the same factor around their own pivot.
  const sx = o.width != null && b.points.xMax - b.points.xMin >= 0.05 ? o.width / (b.points.xMax - b.points.xMin) : null;
  const sy = o.height != null && b.points.yMax - b.points.yMin >= 0.05 ? o.height / (b.points.yMax - b.points.yMin) : null;
  const steps = [];
  for (const mid of masterIds) {
    const layer = layerInView(glyph, mid);
    const lb = selectionBounds(layer, selection);
    if (!lb) continue;
    const want = mid === masterIds[0] ? o : {
      pivot: o.pivot,
      width: sx == null ? o.width : sx * (lb.points.xMax - lb.points.xMin),
      height: sy == null ? o.height : sy * (lb.points.yMax - lb.points.yMin),
    };
    const st = resizeStep(layer, selection, want);
    if ('error' in st) return { error: `${st.error} (in ${targetLabel(font, mid)})` };
    steps.push({ ...st, master: mid, allMasters: false });
  }
  return { steps };
}

/**
 * The corner key: one selected node that is a straight join splits; the two
 * nodes of a splitCorner crossover (one following the other on a short line)
 * rejoin. distance: how far the edges run on, in font units. The ops decide
 * whether the geometry allows it and say why not.
 * @param {any} layer
 * @param {Set<string>} selection
 * @param {number} [distance]
 * @returns {{ op: string, args: Record<string, any> } | { error: string } | null}
 */
export function cornerAction(layer, selection, distance = 20) {
  const ids = [...selection].filter((id) => findPoint(layer, id)?.point.kind === 'node');
  if (ids.length === 1) return { op: 'splitCorner', args: { id: ids[0], distance } };
  if (ids.length === 2) {
    for (const path of layer.paths) {
      const P = path.points;
      const seg = segmentsOf(path).find((s) => s.type === 'line' && ids.includes(P[s.start].id) && ids.includes(P[s.end].id));
      if (seg) return { op: 'joinCorner', args: { ids: [P[seg.start].id, P[seg.end].id] } };
    }
    return { error: 'the two nodes are not neighbours on a straight line; select the two nodes of a split corner' };
  }
  return null;
}

/**
 * Tab and Shift-Tab, as in the Glyphs Handbook (Editing Paths > Selecting Paths, read 13 December 2026): with one
 * node or handle selected, the following or previous point on its path, handles included, wrapping at the ends.
 * With no point or several selected, the first (or last) node of the first path, so Tab always lands somewhere.
 * @param {any} layer @param {Set<string>} selection @param {1 | -1} dir
 * @returns {string | null}
 */
export function nextPoint(layer, selection, dir) {
  const paths = layer.paths.filter((/** @type {any} */ p) => p.points.length);
  if (!paths.length) return null;
  // Step from the first selected point in path order, on its own path, so a node and its handle
  // selected together still move along the path being worked on.
  for (const path of paths) {
    const ids = path.points.map((/** @type {any} */ q) => q.id);
    const k = ids.findIndex((/** @type {string} */ id) => selection.has(id));
    if (k >= 0) return ids[(k + dir + ids.length) % ids.length];
  }
  const nodes = paths[0].points.filter((/** @type {any} */ q) => q.kind === 'node');
  return (dir > 0 ? nodes.at(0) : nodes.at(-1))?.id ?? null;
}

/**
 * Fit Curve's eight buttons run from 20 % to 100 % in even steps, the range the Glyphs Handbook shows
 * (Palette > Fit Curve, read 13 December 2026); Glyphs lets the two ends be typed, Stemma keeps them fixed for now.
 */
const FIT_CURVE = { min: 0.2, max: 1 };

/** The handle tension (Tunni ratio) of Fit Curve button index, 0 to 7. @param {number} index */
export const fitCurveTension = (index) => Math.round((FIT_CURVE.min + ((FIT_CURVE.max - FIT_CURVE.min) * index) / 7) * 1000) / 1000;

/**
 * The curves Fit Curve sets: each cubic segment with one of its handles selected, or both of its nodes.
 * "Fit Curve always works on both handles of a segment, even if only one is selected" (same section).
 * @param {any} layer @param {Set<string>} selection
 * @returns {string[]}
 */
export function fitCurveSegments(layer, selection) {
  const out = [];
  for (const path of layer.paths) {
    const ids = path.points.map((/** @type {any} */ q) => q.id);
    for (const seg of segmentsOf(path)) {
      if (seg.type !== 'cubic') continue;
      const handle = seg.handles.some((i) => selection.has(ids[i]));
      if (handle || (selection.has(ids[seg.start]) && selection.has(ids[seg.end]))) out.push(seg.id);
    }
  }
  return out;
}

/**
 * Edit > Invert Selection in Glyphs (Handbook, Selecting Nodes and Paths): every point of the layer not selected,
 * nodes and handles alike, and the anchors likewise.
 * @param {any} layer @param {Set<string>} selection
 * @returns {string[]}
 */
export function invertSelection(layer, selection) {
  const all = [...layer.paths.flatMap((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => q.id)), ...(layer.anchors ?? []).map((/** @type {any} */ a) => a.id)];
  return all.filter((id) => !selection.has(id));
}
