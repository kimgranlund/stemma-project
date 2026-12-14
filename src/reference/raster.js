// Rasterizing an outline onto a reference image's pixel grid, so the two can be compared pixel
// for pixel. A pixel is ink when its centre is inside the outline by the nonzero rule, the fill
// rule fonts use.

import { cubicAt } from '../core/geometry.js';
/** @import { PixelBox } from './bitmap.js' */
/** @import { Vec } from '../core/types.js' */

/** @param {Vec} a @param {Vec} b */
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** Push a quadratic from a through control q to b, as steps line pieces (without a). @param {Vec[]} out @param {Vec} a @param {Vec} q @param {Vec} b @param {number} steps */
function pushQuad(out, a, q, b, steps) {
  const c = [a, { x: a.x + (2 / 3) * (q.x - a.x), y: a.y + (2 / 3) * (q.y - a.y) }, { x: b.x + (2 / 3) * (q.x - b.x), y: b.y + (2 / 3) * (q.y - b.y) }, b];
  for (let k = 1; k <= steps; k++) out.push(cubicAt(c, k / steps));
}

/**
 * The closed paths of a layer as polygons, curves flattened. Between two nodes, two handles are
 * a cubic; one handle, or any number before a qcurve node (UFO's quadratic B-spline, as TrueType
 * outlines are), is a run of quadratics with an on-curve point implied midway between each pair
 * of handles. A closed path of handles only is that spline all the way round.
 * @param {{ closed: boolean, points: { x: number, y: number, kind: string, ufoType?: string }[] }[]} paths
 * @param {number} [steps] line pieces per curve
 * @returns {Vec[][]}
 */
export function polygonsOf(paths, steps = 16) {
  const out = [];
  for (const path of paths) {
    if (!path.closed || path.points.length < 2) continue;
    const pts = path.points;
    const n = pts.length;
    /** @type {Vec[]} */
    const poly = [];
    const start = pts.findIndex((p) => p.kind !== 'handle');
    if (start < 0) {
      // Handles only: every on-curve point is implied.
      for (let i = 0; i < n; i++) pushQuad(poly, mid(pts[(i - 1 + n) % n], pts[i]), pts[i], mid(pts[i], pts[(i + 1) % n]), steps);
      if (poly.length >= 3) out.push(poly);
      continue;
    }
    let i = start;
    do {
      const a = pts[i];
      /** @type {Vec[]} */
      const hs = [];
      let j = (i + 1) % n;
      while (pts[j].kind === 'handle' && j !== i) { hs.push(pts[j]); j = (j + 1) % n; }
      const b = pts[j];
      poly.push({ x: a.x, y: a.y });
      if (hs.length === 2 && b.ufoType !== 'qcurve') {
        const c = [a, hs[0], hs[1], b];
        for (let k = 1; k < steps; k++) poly.push(cubicAt(c, k / steps));
      } else if (hs.length) {
        let from = /** @type {Vec} */ (a);
        hs.forEach((q, k) => {
          const to = k === hs.length - 1 ? b : mid(q, hs[k + 1]);
          pushQuad(poly, from, q, to, steps);
          if (k === hs.length - 1) poly.pop(); // b is pushed as the next run's start
          from = to;
        });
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
