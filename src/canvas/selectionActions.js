// What a canvas selection resolves to for the actions that need whole things:
// the closed paths a union takes, the curve a tension preview tunes. Pure
// functions of a layer and a selection; a selection that does not resolve
// cleanly gives a reason, never a wider guess (a union never falls back to the
// whole layer).
//
//   selectedClosedPaths(layer, selection) -> { paths } | { error }
//   tensionTarget(layer, selection)       -> { segment, tensions } | { error } | null

import { segmentsOf, segmentCubic, findPoint, segIdFor } from '../core/model.js';
import { tunni } from '../core/geometry.js';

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
