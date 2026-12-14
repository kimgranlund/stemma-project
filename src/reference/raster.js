// Rasterizing an outline onto a reference image's pixel grid, so the two can be compared pixel
// for pixel. A pixel is ink when its centre is inside the outline by the nonzero rule, the fill
// rule fonts use.

import { cubicAt } from '../core/geometry.js';
/** @import { PixelBox } from './bitmap.js' */
/** @import { Vec } from '../core/types.js' */

/**
 * The closed paths of a layer as polygons, curves flattened to steps of at most tol units.
 * A segment with two handles is a cubic, with one a quadratic.
 * @param {{ closed: boolean, points: { x: number, y: number, kind: string }[] }[]} paths
 * @param {number} [steps] line pieces per curve
 * @returns {Vec[][]}
 */
export function polygonsOf(paths, steps = 16) {
  const out = [];
  for (const path of paths) {
    if (!path.closed || path.points.length < 2) continue;
    const pts = path.points;
    const start = pts.findIndex((p) => p.kind !== 'handle');
    if (start < 0) continue;
    const n = pts.length;
    /** @type {Vec[]} */
    const poly = [];
    let i = start;
    do {
      const a = pts[i];
      const hs = [];
      let j = (i + 1) % n;
      while (pts[j].kind === 'handle' && j !== i) { hs.push(pts[j]); j = (j + 1) % n; }
      const b = pts[j];
      poly.push({ x: a.x, y: a.y });
      if (hs.length >= 2) {
        const c = [a, hs[0], hs[hs.length - 1], b];
        for (let k = 1; k < steps; k++) poly.push(cubicAt(c, k / steps));
      } else if (hs.length === 1) {
        const h = hs[0];
        const c = [a, { x: a.x + (2 / 3) * (h.x - a.x), y: a.y + (2 / 3) * (h.y - a.y) }, { x: b.x + (2 / 3) * (h.x - b.x), y: b.y + (2 / 3) * (h.y - b.y) }, b];
        for (let k = 1; k < steps; k++) poly.push(cubicAt(c, k / steps));
      }
      i = j;
    } while (i !== start);
    if (poly.length >= 3) out.push(poly);
  }
  return out;
}

/**
 * Fill polygons given in pixel coordinates (y down) into a mask of width × height, over a box.
 * @param {Vec[][]} polys @param {number} width @param {number} height @param {PixelBox} [box]
 */
export function fillPolygons(polys, width, height, box = { x0: 0, y0: 0, x1: width, y1: height }) {
  const mask = new Uint8Array(width * height);
  const edges = [];
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      if (a.y === b.y) continue;
      edges.push(a.y < b.y ? { y0: a.y, y1: b.y, x0: a.x, dx: (b.x - a.x) / (b.y - a.y), w: 1 } : { y0: b.y, y1: a.y, x0: b.x, dx: (a.x - b.x) / (a.y - b.y), w: -1 });
    }
  }
  /** @type {{ x: number, w: number }[]} */
  const xs = [];
  for (let y = box.y0; y < box.y1; y++) {
    const cy = y + 0.5;
    xs.length = 0;
    for (const e of edges) if (cy >= e.y0 && cy < e.y1) xs.push({ x: e.x0 + (cy - e.y0) * e.dx, w: e.w });
    if (!xs.length) continue;
    xs.sort((a, b) => a.x - b.x);
    let wind = 0;
    for (let k = 0; k < xs.length - 1; k++) {
      wind += xs[k].w;
      if (!wind) continue;
      const from = Math.max(box.x0, Math.ceil(xs[k].x - 0.5)), to = Math.min(box.x1 - 1, Math.floor(xs[k + 1].x - 0.5));
      for (let x = from; x <= to; x++) mask[y * width + x] = 1;
    }
  }
  return mask;
}
