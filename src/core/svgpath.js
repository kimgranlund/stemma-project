// Model -> SVG path data. M at the start node, L for a line node, C with the
// two preceding handles for a curve node, Z when closed. Up to two decimals.
// Smooth and G2 are editor constraints and leave no trace in SVG.

import { segmentsOf, segmentCubic } from './model.js';
import { escapeHtml } from './html.js';
/** @import { Path } from './types.js' */

/** @param {number} v */
const n = (v) => String(Math.round(v * 100) / 100);

/**
 * One path as SVG path data.
 * @param {Path} path
 */
export function pathToD(path) {
  const segs = segmentsOf(path);
  const P = path.points;
  if (!P.length) return '';
  const first = P.findIndex((p) => p.kind === 'node');
  if (first < 0) return '';
  let d = `M${n(P[first].x)} ${n(P[first].y)}`;
  for (const seg of segs) {
    const end = P[seg.end];
    if (seg.type === 'line') {
      // The closing line back to the start node is drawn by Z.
      if (!(path.closed && seg.end === first)) d += `L${n(end.x)} ${n(end.y)}`;
    }
    else if (seg.type === 'quadratic' && seg.handles.length === 1) d += `Q${n(P[seg.handles[0]].x)} ${n(P[seg.handles[0]].y)} ${n(end.x)} ${n(end.y)}`;
    else {
      const [a, b] = seg.type === 'cubic' ? [P[seg.handles[0]], P[seg.handles[1]]] : segmentCubic(path, seg).slice(1, 3);
      d += `C${n(a.x)} ${n(a.y)} ${n(b.x)} ${n(b.y)} ${n(end.x)} ${n(end.y)}`;
    }
  }
  if (path.closed) d += 'Z';
  return d;
}

/**
 * A layer's paths as SVG path data.
 * @param {{ paths: Path[] }} layer
 */
export function layerToD(layer) {
  return layer.paths.map(pathToD).join('');
}

/**
 * A standalone SVG of one layer, y flipped, for export or for the agent to look at.
 * @param {any} layer
 * @param {{ metrics?: Record<string, number>, pad?: number, fill?: string, desc?: string }} [opts] metrics: ascender, descender and width are read;
 *   desc: what the picture says of itself, as when a base is drawn as in its master
 */
export function layerToSVG(layer, { metrics, pad = 50, fill = '#111', desc = '' } = {}) {
  const top = (metrics?.ascender ?? 800) + pad, bottom = (metrics?.descender ?? -200) - pad;
  const w = layer.width + 2 * pad, h = top - bottom;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-pad} ${-top} ${w} ${h}" width="${w / 2}" height="${h / 2}">${desc ? `<desc>${escapeHtml(desc)}</desc>` : ''}` +
    `<path transform="scale(1,-1)" fill="${fill}" fill-rule="nonzero" d="${layerToD(layer)}"/></svg>`;
}
