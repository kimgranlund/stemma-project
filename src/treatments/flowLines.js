// The flow pattern of fill with lines (GitHub #295, slice 2): count strands run along a stroke
// from one end to the other, spread evenly across its width, so they fan out where the stroke
// swells and close up where it thins:
//
//            cap 2
//         ┌─────────┐          The outline is split at its two ends (caps) into two walls,
//         │ │ │ │ │ │          A on the right and B on the left, both walked from cap 1 to
//   B     │ │ │ │ │ │   A      cap 2 and cut into STRAND_POINTS pieces of equal length. Strand
//        ┌┘ │ │ │ │ └┐         k joins the points (k + ½) / count of the way across from A to B,
//       ┌┘ ╱ ╱ │ ╲ ╲ └┐        so it ends on both caps and fans with the walls.
//       └─────────────┘
//            cap 1
//
// The ends are the two shortest runs between corners that face each other (an I's top and
// bottom, a c's two cut ends); a stroke with fewer than four corners (round ends) ends at the two
// points farthest apart. A stroke with a counter, or one whose cross-lines leave the shape (a
// junction, as in n), is refused with its reason: strands through junctions are slice 3. Every
// master gives the same strands with the same point counts, so they interpolate.

import { polygonArea, pointInPolygon } from '../core/geometry.js';

/** @import { Vec } from '../core/types.js' */

const STRAND_POINTS = 48; // points along each strand, the same in every master
const CORNER = 40; // a turn of this many degrees or more at one point is a corner

/**
 * The centre lines of count strands along a stroke with no counter, inset from its walls.
 * @param {Vec[]} outline the stroke's outline, flattened, either direction
 * @param {number} count @param {number} inset
 * @returns {{ strands: Vec[][], stem: number, thin: number } | { reason: string }}
 */
export function flowStrands(outline, count, inset) {
  const walls = wallsOf(outline);
  if ('reason' in walls) return walls;
  const a = along(walls.a, STRAND_POINTS), b = along(walls.b, STRAND_POINTS);
  const poly = polygonArea(outline) < 0 ? [...outline].reverse() : outline;
  let stem = 0, thin = Infinity;
  for (let i = 0; i < STRAND_POINTS; i++) {
    const len = Math.hypot(b[i].x - a[i].x, b[i].y - a[i].y);
    if (len > stem) stem = len;
    // The caps themselves are the first and last cross-lines; a round end's are points.
    if (i === 0 || i === STRAND_POINTS - 1) continue;
    if (len < thin) thin = len;
    if (leaves(a[i], b[i], poly)) return { reason: 'a line across the stroke leaves the shape (a junction or a bowl); strands through junctions come later' };
  }
  if (2 * inset >= thin) return { reason: `an inset of ${round(inset)} leaves no room: it must be under ${round(thin / 2)}, half the thinnest part of the stroke` };
  /** @type {Vec[][]} */
  const strands = Array.from({ length: count }, () => []);
  for (let i = 0; i < STRAND_POINTS; i++) {
    const len = Math.hypot(b[i].x - a[i].x, b[i].y - a[i].y);
    const g = len > 1e-9 ? Math.min(inset / len, 0.5) : 0;
    for (let k = 0; k < count; k++) {
      const t = g + ((k + 0.5) / count) * (1 - 2 * g);
      strands[k].push({ x: a[i].x + (b[i].x - a[i].x) * t, y: a[i].y + (b[i].y - a[i].y) * t });
    }
  }
  return { strands, stem, thin };
}

/**
 * The stroke's two walls, both from cap 1 to cap 2: a on the right, b on the left. Cap 1 is the
 * lower end (then the left one), so the strands run the same way in every master.
 * @param {Vec[]} outline
 * @returns {{ a: Vec[], b: Vec[] } | { reason: string }}
 */
function wallsOf(outline) {
  const pts = polygonArea(outline) < 0 ? [...outline].reverse() : [...outline];
  const n = pts.length;
  if (n < 4) return { reason: 'the stroke has too few points to follow' };
  const caps = capsOf(pts);
  if (!caps) return { reason: 'the stroke has no two ends to run between' };
  let [[s1, e1], [s2, e2]] = caps;
  const mid = (/** @type {number} */ s, /** @type {number} */ e) => {
    const p = pts[s], q = pts[e];
    return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
  };
  const m1 = mid(s1, e1), m2 = mid(s2, e2);
  if (m2.y < m1.y - 1e-6 || (Math.abs(m2.y - m1.y) <= 1e-6 && m2.x < m1.x)) [[s1, e1], [s2, e2]] = [[s2, e2], [s1, e1]];
  // Counterclockwise, the inside is on the left: from the end of cap 1 to the start of cap 2 is
  // the right wall, and from the end of cap 2 back to the start of cap 1 the left, reversed.
  const run = (/** @type {number} */ from, /** @type {number} */ to) => {
    const out = [pts[from]];
    for (let i = from; i !== to; ) { i = (i + 1) % n; out.push(pts[i]); }
    return out;
  };
  return { a: run(e1, s2), b: run(e2, s1).reverse() };
}

/**
 * The two caps, each as [start, end] point indices along the counterclockwise outline: the pair
 * of runs between corners that do not touch, whose lengths add up least; or, with fewer than
 * four corners, the two points farthest apart, each a cap of no length.
 * @param {Vec[]} pts
 * @returns {[[number, number], [number, number]] | null}
 */
function capsOf(pts) {
  const n = pts.length;
  /** @type {number[]} */
  const corners = [];
  for (let i = 0; i < n; i++) {
    const p = pts[(i - 1 + n) % n], q = pts[i], r = pts[(i + 1) % n];
    const ux = q.x - p.x, uy = q.y - p.y, vx = r.x - q.x, vy = r.y - q.y;
    const l = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    if (l < 1e-12) continue;
    const turn = Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy) / l))) * (180 / Math.PI);
    if (turn >= CORNER) corners.push(i);
  }
  if (corners.length >= 4) {
    const m = corners.length;
    const len = corners.map((c, k) => {
      let s = 0;
      for (let i = c; i !== corners[(k + 1) % m]; i = (i + 1) % n) s += Math.hypot(pts[(i + 1) % n].x - pts[i].x, pts[(i + 1) % n].y - pts[i].y);
      return s;
    });
    let best = null, least = Infinity;
    for (let i = 0; i < m; i++) {
      for (let j = i + 2; j < m; j++) {
        if (i === 0 && j === m - 1) continue; // runs m-1 and 0 touch at corner 0
        if (len[i] + len[j] < least - 1e-9) { least = len[i] + len[j]; best = [i, j]; }
      }
    }
    if (!best) return null;
    const [i, j] = best;
    return [[corners[i], corners[(i + 1) % m]], [corners[j], corners[(j + 1) % m]]];
  }
  let far = -1, pair = null;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = (pts[j].x - pts[i].x) ** 2 + (pts[j].y - pts[i].y) ** 2;
      if (d > far + 1e-9) { far = d; pair = [i, j]; }
    }
  }
  return pair ? [[pair[0], pair[0]], [pair[1], pair[1]]] : null;
}

/**
 * n points along an open polyline, evenly by length, from its first point to its last.
 * @param {Vec[]} line @param {number} n
 */
function along(line, n) {
  const cum = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + Math.hypot(line[i].x - line[i - 1].x, line[i].y - line[i - 1].y));
  const total = cum[cum.length - 1];
  const out = [];
  let k = 0;
  for (let i = 0; i < n; i++) {
    const d = (i / (n - 1)) * total;
    while (k < cum.length - 2 && cum[k + 1] < d) k++;
    const t = (d - cum[k]) / (cum[k + 1] - cum[k] || 1);
    out.push({ x: line[k].x + (line[k + 1].x - line[k].x) * t, y: line[k].y + (line[k + 1].y - line[k].y) * t });
  }
  return out;
}

/**
 * Whether the cross-line from a to b leaves the shape: its middle is outside, or it crosses an
 * edge of the outline away from its own two ends.
 * @param {Vec} a @param {Vec} b @param {Vec[]} poly
 */
function leaves(a, b, poly) {
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  if (!pointInPolygon(mid, poly)) return true;
  const e = 1e-3, p = { x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e }, q = { x: b.x + (a.x - b.x) * e, y: b.y + (a.y - b.y) * e };
  const side = (/** @type {Vec} */ u, /** @type {Vec} */ v, /** @type {Vec} */ w) => (v.x - u.x) * (w.y - u.y) - (v.y - u.y) * (w.x - u.x);
  for (let i = 0, n = poly.length; i < n; i++) {
    const c = poly[i], d = poly[(i + 1) % n];
    if (side(p, q, c) * side(p, q, d) < 0 && side(c, d, p) * side(c, d, q) < 0) return true;
  }
  return false;
}

/**
 * The outline of an open strand weight 2·half wide: its right edge forward, then its left edge
 * back, with mitred corners and square ends, one closed contour turning the outline's way (sign).
 * Null where the strand turns back more than about 150° at one point.
 * @param {Vec[]} c @param {number} half @param {number} sign
 */
export function strandOutline(c, half, sign) {
  const n = c.length;
  /** Left normal of the piece from c[i] to c[i + 1], or of the nearest piece with length. @param {number} i */
  const normal = (i) => {
    for (let j = i, step = 0; step < n; step++) {
      const a = c[j], b = c[j + 1], tx = b.x - a.x, ty = b.y - a.y, l = Math.hypot(tx, ty);
      if (l > 1e-9) return { x: -ty / l, y: tx / l };
      j = j + 1 < n - 1 ? j + 1 : Math.max(0, j - 1);
    }
    return { x: 0, y: 1 };
  };
  const left = [], right = [];
  for (let i = 0; i < n; i++) {
    const n1 = normal(Math.max(0, i - 1)), n2 = normal(Math.min(n - 2, i));
    const k = 1 + n1.x * n2.x + n1.y * n2.y;
    if (k < 0.1) return null;
    const mx = (n1.x + n2.x) / k, my = (n1.y + n2.y) / k;
    left.push({ x: round(c[i].x + mx * half), y: round(c[i].y + my * half) });
    right.push({ x: round(c[i].x - mx * half), y: round(c[i].y - my * half) });
  }
  // Right edge forward then left edge back runs counterclockwise round the strand.
  const loop = [...right, ...left.reverse()];
  return sign > 0 ? loop : loop.reverse();
}

const round = (/** @type {number} */ v) => Math.round(v * 100) / 100;
