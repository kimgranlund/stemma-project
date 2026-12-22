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
// The caps are chosen once, in the glyph's first master, and named by the ids of the nodes at
// their corners, so every master runs its strands between the same nodes in the same direction
// and the strands interpolate. A cut end is the run between two corners (a turn of CORNER° or
// more, measured over a short length so a slightly rounded corner still counts); a stroke with
// no corners has round ends at its two farthest points, where the strands stop once the stroke
// is too narrow to hold them all. A stroke with a counter or a junction is read as a skeleton
// instead (skeleton.js), and branchStrands spreads strands along each of its branches the same
// way, from that branch's lines across (slice 3).

import { polygonArea, pointInPolygon, cubicAt, lineIntersection, segmentsCross, round2 as round } from '../core/geometry.js';
import { segmentsOf, segmentCubic } from '../core/model.js';

/** @import { Vec } from '../core/types.js' */

/**
 * A stroke's outline, flattened and counterclockwise, with the id of the node each point sits on
 * (null between nodes).
 * @typedef {{ pts: Vec[], ids: (string | null)[] }} Stroke
 */
/**
 * The two caps of a stroke by the ids of their corner nodes, cap 1 first; a round end is one node.
 * @typedef {{ caps: [string, string][], round: boolean }} Caps
 */

const STRAND_POINTS = 48; // points along each strand, the same in every master
const STEPS = 12; // line pieces per curve
const CORNER = 40; // a turn of this many degrees or more is a corner
const FINE = 4; // cross-lines sampled per strand point when finding where round ends narrow
const RING_POINTS = 64; // points round a closed strand (a ring), as concentric lines have

/**
 * A closed path as a Stroke: flattened, repeated points dropped, turned counterclockwise.
 * @param {any} path
 * @returns {Stroke}
 */
export function strokeOf(path) {
  /** @type {Vec[]} */
  let pts = [];
  /** @type {(string | null)[]} */
  let ids = [];
  for (const seg of segmentsOf(path)) {
    const c = segmentCubic(path, seg);
    const start = path.points[seg.start].id;
    const steps = seg.type === 'line' ? 1 : STEPS;
    for (let i = 0; i < steps; i++) {
      const p = i ? cubicAt(c, i / steps) : { x: c[0].x, y: c[0].y };
      const last = pts[pts.length - 1];
      if (last && Math.hypot(p.x - last.x, p.y - last.y) < 1e-6) { if (i === 0) ids[ids.length - 1] = start; continue; }
      pts.push(p);
      ids.push(i ? null : start);
    }
  }
  while (pts.length > 1 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 1e-6) { pts.pop(); ids.pop(); }
  if (polygonArea(pts) < 0) { pts = pts.reverse(); ids = ids.reverse(); }
  return { pts, ids };
}

/**
 * The stroke's caps, by node id: the pair of runs between corners that do not touch, whose
 * lengths add up least; with no corners, the nodes nearest its two farthest points. The lower
 * cap comes first, then the left one. Refused with one to three corners, which give no clear
 * pair of ends.
 * @param {Stroke} stroke @param {number} reach the length a turn is measured over
 * @returns {Caps | { reason: string }}
 */
export function capsOf(stroke, reach) {
  const { pts, ids } = stroke;
  const n = pts.length;
  if (n < 4) return { reason: 'the stroke has too few points to follow' };
  const corners = cornersOf(pts, reach);
  if (corners.length > 0 && corners.length < 4) return { reason: `the stroke has ${corners.length} corner${corners.length > 1 ? 's' : ''}; flow strands need two ends, either two cut ends (four corners) or two round ones (none)` };
  /** @type {number[][]} */
  let caps;
  if (corners.length) {
    const m = corners.length, cum = lengths(pts);
    const run = (/** @type {number} */ k) => span(cum, corners[k], corners[(k + 1) % m]);
    let best = null, least = Infinity;
    for (let i = 0; i < m; i++) {
      for (let j = i + 2; j < m; j++) {
        if (i === 0 && j === m - 1) continue; // runs m-1 and 0 touch at corner 0
        const l = run(i) + run(j);
        if (l < least - 1e-9) { least = l; best = [i, j]; }
      }
    }
    if (!best) return { reason: 'the stroke has no two ends to run between' };
    caps = best.map((k) => [corners[k], corners[(k + 1) % m]]);
  } else {
    let far = -1, pair = [0, 0];
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const d = (pts[j].x - pts[i].x) ** 2 + (pts[j].y - pts[i].y) ** 2;
        if (d > far + 1e-9) { far = d; pair = [i, j]; }
      }
    }
    caps = pair.map((i) => [nearestNode(ids, i), nearestNode(ids, i)]);
  }
  const mid = (/** @type {number[]} */ [s, e]) => ({ x: (pts[s].x + pts[e].x) / 2, y: (pts[s].y + pts[e].y) / 2 });
  const [m1, m2] = caps.map(mid);
  if (m2.y < m1.y - 1e-6 || (Math.abs(m2.y - m1.y) <= 1e-6 && m2.x < m1.x)) caps.reverse();
  // A corner between nodes (a rounded corner) is named by the node nearest it.
  const named = caps.map(([s, e]) => /** @type {[string, string]} */ ([/** @type {string} */ (ids[nearestNode(ids, s)]), /** @type {string} */ (ids[nearestNode(ids, e)])]));
  if (named.flat().some((id) => id == null)) return { reason: 'the stroke has no nodes to name its ends by' };
  return { caps: named, round: !corners.length };
}

/**
 * The widest cross-line between the stroke's walls, which the default weight scales with.
 * @param {Stroke} stroke @param {Caps} caps
 * @returns {{ stem: number } | { reason: string }}
 */
export function strokeStem(stroke, caps) {
  const walls = wallsOf(stroke, caps);
  if ('reason' in walls) return walls;
  const a = along(walls.a, STRAND_POINTS), b = along(walls.b, STRAND_POINTS);
  return { stem: Math.max(...a.map((p, i) => Math.hypot(b[i].x - p.x, b[i].y - p.y))) };
}

/**
 * Whether some line across the stroke between its walls leaves the shape: then it is not one
 * stroke (a junction or a bowl), and its skeleton is read instead.
 * @param {Stroke} stroke @param {Caps} caps
 */
export function crossesOut(stroke, caps) {
  const walls = wallsOf(stroke, caps);
  if ('reason' in walls) return false;
  const a = along(walls.a, STRAND_POINTS), b = along(walls.b, STRAND_POINTS);
  for (let i = 1; i < STRAND_POINTS - 1; i++) if (leaves(a[i], b[i], stroke.pts)) return true;
  return false;
}

/**
 * Strands along one branch of a skeleton (skeleton.js), from its lines across in order: count
 * strands at (k + ½) / count of the way across each line, after inset off both walls, each
 * STRAND_POINTS long (RING_POINTS round a ring, closed). At a round end the strands stop where
 * the branch is too narrow to hold them all, as on one stroke.
 * @param {{ a: Vec[], b: Vec[], closed: boolean, ends: string[] }} branch
 * @param {{ count: number, inset: number, weight: number }} o
 * @returns {{ strands: Vec[][], ends: [Vec, Vec], closed: boolean } | { reason: string }}
 */
export function branchStrands(branch, { count, inset, weight }) {
  const need = count * weight + 2 * inset;
  let t0 = 0, t1 = 1;
  if (!branch.closed && branch.ends.includes('round')) {
    const N = STRAND_POINTS * FINE;
    const { a, b } = acrossEvenly(branch, N, 0, 1);
    const wide = a.map((p, i) => Math.hypot(b[i].x - p.x, b[i].y - p.y) >= need);
    const first = branch.ends[0] === 'round' ? wide.indexOf(true) : 0, last = branch.ends[1] === 'round' ? wide.lastIndexOf(true) : N - 1;
    if (first < 0 || last - first < FINE) return { reason: `a stroke is nowhere ${round(need)} wide, which ${count} strands ${round(weight)} wide need; use a lighter weight or fewer strands` };
    t0 = first / (N - 1); t1 = last / (N - 1);
  }
  const n = branch.closed ? RING_POINTS : STRAND_POINTS;
  const { a, b } = acrossEvenly(branch, n, t0, t1);
  let thin = Infinity;
  for (let i = 0; i < n; i++) thin = Math.min(thin, Math.hypot(b[i].x - a[i].x, b[i].y - a[i].y));
  if (2 * inset >= thin) return { reason: `an inset of ${round(inset)} leaves no room: it must be under ${round(thin / 2)}, half the thinnest part of a stroke` };
  if (need > thin + 1e-6) return { reason: `${count} strands ${round(weight)} wide need ${round(need)}, but a stroke is ${round(thin)} wide at its thinnest; use a lighter weight or fewer strands` };
  /** @type {Vec[][]} */
  const strands = Array.from({ length: count }, () => []);
  for (let i = 0; i < n; i++) {
    const g = inset / Math.hypot(b[i].x - a[i].x, b[i].y - a[i].y);
    for (let k = 0; k < count; k++) {
      const t = g + ((k + 0.5) / count) * (1 - 2 * g);
      strands[k].push({ x: a[i].x + (b[i].x - a[i].x) * t, y: a[i].y + (b[i].y - a[i].y) * t });
    }
  }
  const dir = (/** @type {number} */ i) => {
    const dx = b[i].x - a[i].x, dy = b[i].y - a[i].y, l = Math.hypot(dx, dy) || 1;
    return { x: dx / l, y: dy / l };
  };
  return { strands, ends: [dir(0), dir(n - 1)], closed: branch.closed };
}

/**
 * n lines across a branch, evenly by the length of its middle line, between the fractions t0
 * and t1 of it; round a ring, n lines from the first on, not repeating it.
 * @param {{ a: Vec[], b: Vec[], closed: boolean }} branch @param {number} n @param {number} t0 @param {number} t1
 */
function acrossEvenly({ a, b, closed }, n, t0, t1) {
  const m = a.length, mid = a.map((p, i) => ({ x: (p.x + b[i].x) / 2, y: (p.y + b[i].y) / 2 }));
  const cum = [0];
  for (let i = 1; i < m + (closed ? 1 : 0); i++) cum.push(cum[i - 1] + Math.hypot(mid[i % m].x - mid[i - 1].x, mid[i % m].y - mid[i - 1].y));
  const total = cum[cum.length - 1];
  /** @type {Vec[]} */ const oa = [];
  /** @type {Vec[]} */ const ob = [];
  let k = 0;
  for (let i = 0; i < n; i++) {
    const d = closed ? (i / n) * total : (t0 + (i / (n - 1)) * (t1 - t0)) * total;
    while (k < cum.length - 2 && cum[k + 1] < d) k++;
    const t = (d - cum[k]) / (cum[k + 1] - cum[k] || 1), j = (k + 1) % m;
    oa.push({ x: a[k].x + (a[j].x - a[k].x) * t, y: a[k].y + (a[j].y - a[k].y) * t });
    ob.push({ x: b[k].x + (b[j].x - b[k].x) * t, y: b[k].y + (b[j].y - b[k].y) * t });
  }
  return { a: oa, b: ob };
}

/**
 * The centre lines of count strands weight wide along a stroke, inset from its walls, and the
 * direction of each end's cross-line (from wall A to wall B), which the strands' ends lie along.
 * @param {Stroke} stroke @param {Caps} caps
 * @param {{ count: number, inset: number, weight: number }} o
 * @returns {{ strands: Vec[][], ends: [Vec, Vec] } | { reason: string }}
 */
export function flowStrands(stroke, caps, { count, inset, weight }) {
  const walls = wallsOf(stroke, caps);
  if ('reason' in walls) return walls;
  const need = count * weight + 2 * inset;
  // A round end narrows to a point, so the strands stop where the stroke can still hold them all.
  let t0 = 0, t1 = 1;
  if (caps.round) {
    const N = STRAND_POINTS * FINE;
    const fa = along(walls.a, N), fb = along(walls.b, N);
    const wide = fa.map((p, i) => Math.hypot(fb[i].x - p.x, fb[i].y - p.y) >= need);
    const first = wide.indexOf(true), last = wide.lastIndexOf(true);
    if (first < 0 || last - first < FINE) return { reason: `the stroke is nowhere ${round(need)} wide, which ${count} strands ${round(weight)} wide need; use a lighter weight or fewer strands` };
    t0 = first / (N - 1); t1 = last / (N - 1);
  }
  const a = along(walls.a, STRAND_POINTS, t0, t1), b = along(walls.b, STRAND_POINTS, t0, t1);
  let thin = Infinity, at = 0;
  for (let i = 0; i < STRAND_POINTS; i++) {
    const len = Math.hypot(b[i].x - a[i].x, b[i].y - a[i].y);
    if (len < thin) { thin = len; at = i; }
    if (i > 0 && i < STRAND_POINTS - 1 && leaves(a[i], b[i], stroke.pts)) return { reason: 'a line across the stroke leaves the shape (a junction or a bowl); strands through junctions come later' };
  }
  if (2 * inset >= thin) return { reason: `an inset of ${round(inset)} leaves no room: it must be under ${round(thin / 2)}, half the thinnest part of the stroke` };
  if (need > thin + 1e-6) return { reason: `${count} strands ${round(weight)} wide need ${round(need)}, but the stroke is ${round(thin)} wide ${at === 0 || at === STRAND_POINTS - 1 ? 'at an end' : 'at its thinnest'}; use a lighter weight or fewer strands` };
  /** @type {Vec[][]} */
  const strands = Array.from({ length: count }, () => []);
  for (let i = 0; i < STRAND_POINTS; i++) {
    const len = Math.hypot(b[i].x - a[i].x, b[i].y - a[i].y);
    const g = inset / len;
    for (let k = 0; k < count; k++) {
      const t = g + ((k + 0.5) / count) * (1 - 2 * g);
      strands[k].push({ x: a[i].x + (b[i].x - a[i].x) * t, y: a[i].y + (b[i].y - a[i].y) * t });
    }
  }
  const dir = (/** @type {number} */ i) => {
    const dx = b[i].x - a[i].x, dy = b[i].y - a[i].y, l = Math.hypot(dx, dy);
    return { x: dx / l, y: dy / l };
  };
  return { strands, ends: [dir(0), dir(STRAND_POINTS - 1)] };
}

/**
 * Whether a stroke's ends, named by node id from another layer, are still ends here. A node is at a corner when the
 * corner's peak is within reach of it along the outline, or lies inside the run of curved pieces that starts at the node,
 * either way, up to the first straight one (a rounded corner's peak falls on its arc, however far from its nodes and
 * however many nodes split it). An end's two nodes must be at the same corner (an end shorter than reach) or at
 * neighbouring ones. Round ends have no corners to judge by.
 * @param {Stroke} stroke @param {Caps} caps @param {number} reach
 */
export function endsStay({ pts, ids }, { caps, round }, reach) {
  if (round) return true;
  const n = pts.length, corners = cornersOf(pts, reach), m = corners.length, cum = lengths(pts);
  /** How many points on from a to b, round the outline. @param {number} a @param {number} b */
  const ahead = (a, b) => (b - a + n) % n;
  /** The node after i (step 1) or before it (step -1). @param {number} i @param {number} step */
  const nodeFrom = (i, step) => { let k = i; do k = (k + step + n) % n; while (ids[k] == null && k !== i); return k; };
  /** Where the run of curved pieces from node i ends, going one way; a straight piece has no samples between its nodes. @param {number} i @param {number} step */
  const runFrom = (i, step) => {
    let at = i;
    for (let guard = 0; guard < n; guard++) {
      const k = nodeFrom(at, step);
      if ((step > 0 ? ahead(at, k) : ahead(k, at)) <= 1 || k === i) break;
      at = k;
    }
    return at;
  };
  /** The corners a node is at, by their place among the corners. @param {string} id @returns {number[]} */
  const cornersAt = (id) => {
    const i = ids.indexOf(id);
    if (i < 0) return [];
    const next = runFrom(i, 1), prev = runFrom(i, -1);
    let near = -1, least = Infinity;
    const at = new Set();
    for (const [k, c] of corners.entries()) {
      const d = Math.min(span(cum, i, c), span(cum, c, i));
      if (d < least) { least = d; near = k; }
      const on = ahead(i, c), back = ahead(prev, c);
      if ((on > 0 && on < ahead(i, next)) || (back > 0 && back < ahead(prev, i))) at.add(k);
    }
    if (least <= reach) at.add(near);
    return [...at];
  };
  return caps.every(([s, e]) => {
    const js = cornersAt(e);
    return cornersAt(s).some((i) => js.some((j) => i === j || (i + 1) % m === j || (j + 1) % m === i));
  });
}

/**
 * Where the outline turns CORNER° or more, as point indices: the turn at each point is measured
 * between the chords reach back and reach on along the outline, and of the points within reach
 * of each other that pass, the one that turns most is the corner.
 * @param {Vec[]} pts @param {number} reach
 */
function cornersOf(pts, reach) {
  const n = pts.length, cum = lengths(pts), total = cum[n];
  const turns = pts.map((p, i) => {
    const q = pointAt(pts, cum, cum[i] - reach), r = pointAt(pts, cum, cum[i] + reach);
    const ux = p.x - q.x, uy = p.y - q.y, vx = r.x - p.x, vy = r.y - p.y;
    const l = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    return l < 1e-12 ? 0 : Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy) / l))) * (180 / Math.PI);
  });
  /** @type {number[]} */
  const corners = [];
  for (let i = 0; i < n; i++) {
    if (turns[i] < CORNER) continue;
    let peak = true;
    for (let j = 0; j < n && peak; j++) {
      if (j === i) continue;
      const d = Math.abs(cum[j] - cum[i]), gap = Math.min(d, total - d);
      if (gap <= reach && (turns[j] > turns[i] + 1e-9 || (Math.abs(turns[j] - turns[i]) <= 1e-9 && j < i))) peak = false;
    }
    if (peak) corners.push(i);
  }
  return corners;
}

/** The index of the node nearest point i along the outline. @param {(string | null)[]} ids @param {number} i */
function nearestNode(ids, i) {
  const n = ids.length;
  for (let d = 0; d < n; d++) {
    if (ids[(i + d) % n] != null) return (i + d) % n;
    if (ids[(i - d + n) % n] != null) return (i - d + n) % n;
  }
  return i;
}

/**
 * The stroke's two walls, both from cap 1 to cap 2: a on the right, b on the left, found from the
 * caps' node ids in this master.
 * @param {Stroke} stroke @param {Caps} caps
 * @returns {{ a: Vec[], b: Vec[] } | { reason: string }}
 */
function wallsOf({ pts, ids }, { caps }) {
  const n = pts.length;
  const at = caps.map(([s, e]) => [ids.indexOf(s), ids.indexOf(e)]);
  if (at.some(([s, e]) => s < 0 || e < 0)) return { reason: 'the stroke has an end node on top of the node beside it, so its strands have no end to start from' };
  const [[s1, e1], [s2, e2]] = at;
  // Counterclockwise, the inside is on the left: from the end of cap 1 to the start of cap 2 is
  // the right wall, and from the end of cap 2 back to the start of cap 1 the left, reversed.
  const run = (/** @type {number} */ from, /** @type {number} */ to) => {
    const out = [pts[from]];
    for (let i = from; i !== to; ) { i = (i + 1) % n; out.push(pts[i]); }
    return out;
  };
  const a = run(e1, s2), b = run(e2, s1).reverse();
  if (a.length < 2 || b.length < 2) return { reason: 'the stroke has a side with no length, so its strands have nothing to run along' };
  return { a, b };
}

/** Running lengths along a closed outline, with the closing edge's at the end. @param {Vec[]} pts */
function lengths(pts) {
  const n = pts.length, cum = [0];
  for (let i = 0; i < n; i++) cum.push(cum[i] + Math.hypot(pts[(i + 1) % n].x - pts[i].x, pts[(i + 1) % n].y - pts[i].y));
  return cum;
}

/** The length along a closed outline from point i on to point j. @param {number[]} cum @param {number} i @param {number} j */
function span(cum, i, j) {
  const total = cum[cum.length - 1];
  return j >= i ? cum[j] - cum[i] : total - cum[i] + cum[j];
}

/** The point at length d along a closed outline, wrapping round. @param {Vec[]} pts @param {number[]} cum @param {number} d */
function pointAt(pts, cum, d) {
  const n = pts.length, total = cum[n];
  d = ((d % total) + total) % total;
  let lo = 0, hi = n;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= d) lo = m; else hi = m; }
  const p = pts[lo], q = pts[(lo + 1) % n], t = (d - cum[lo]) / (cum[lo + 1] - cum[lo] || 1);
  return { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t };
}

/**
 * n points along an open polyline, evenly by length, between the fractions t0 and t1 of it.
 * @param {Vec[]} line @param {number} n @param {number} [t0] @param {number} [t1]
 */
function along(line, n, t0 = 0, t1 = 1) {
  const cum = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + Math.hypot(line[i].x - line[i - 1].x, line[i].y - line[i - 1].y));
  const total = cum[cum.length - 1];
  const out = [];
  let k = 0;
  for (let i = 0; i < n; i++) {
    const d = (t0 + (i / (n - 1)) * (t1 - t0)) * total;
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
  for (let i = 0, n = poly.length; i < n; i++) if (segmentsCross(p, q, poly[i], poly[(i + 1) % n])) return true;
  return false;
}

/**
 * An offset edge with its backward runs trimmed. Inside a sharp corner whose samples sit closer
 * than half the weight, a few offset segments run backwards past the corner. Each such run,
 * widened until the edge either side runs forwards into it, collapses to the point where those
 * two sides meet: the corner the edge should have. The point count stays the same in every
 * master. An edge that would lose more than a quarter of its points bends tighter than half the
 * weight everywhere (a ring offset past its own centre): null. An open edge (a strand's) keeps
 * its two end points, so a run that reaches one is left as it is.
 * @param {Vec[]} edge @param {Vec[]} c the centre line @param {boolean} [closed]
 */
export function trimmed(edge, c, closed = true) {
  const n = edge.length, at = (/** @type {number} */ i) => ((i % n) + n) % n;
  const dot = (/** @type {Vec} */ p, /** @type {Vec} */ q, /** @type {number} */ i) => (q.x - p.x) * (c[at(i + 1)].x - c[at(i)].x) + (q.y - p.y) * (c[at(i + 1)].y - c[at(i)].y);
  const out = [...edge], last = closed ? n : n - 1;
  // Most edges have no backward run: they are passed as they are (#737).
  let first = 0;
  for (; first < last; first++) {
    const j = first + 1 < n ? first + 1 : 0, p = edge[first], q = edge[j], a = c[first], b = c[j];
    if (!((q.x - p.x) * (b.x - a.x) + (q.y - p.y) * (b.y - a.y) > 0)) break;
  }
  if (first === last) return out;
  const done = new Uint8Array(n);
  let lost = 0;
  for (let i = first; i < last; i++) {
    if (done[i] || dot(edge[i], edge[at(i + 1)], i) > 0) continue;
    // Points lo..hi (counted on from i, so hi may pass n) collapse to one meeting point.
    let lo = i, hi = i + 1;
    for (;;) {
      if (hi - lo + 1 > n / 4) return null;
      // An open edge keeps its end points on the cap: a run that reaches one stays as drawn,
      // as a strand's edges were before they were trimmed, and selfCrosses judges it.
      if (!closed && (lo < 2 || hi > n - 3)) break;
      const a0 = edge[at(lo - 2)], a1 = edge[at(lo - 1)], b0 = edge[at(hi + 1)], b1 = edge[at(hi + 2)];
      const hit = lineIntersection(a1, { x: a1.x - a0.x, y: a1.y - a0.y }, b0, { x: b1.x - b0.x, y: b1.y - b0.y });
      if (!hit) return null;
      const m = hit.point;
      // The kept point before the run must still run forwards into the corner, and the corner
      // forwards into the kept point after it; otherwise the run takes one more point that side.
      if (dot(a1, m, lo - 1) <= 0 || dot(a0, a1, lo - 2) <= 0) { lo--; continue; }
      if (dot(m, b0, hi) <= 0 || dot(b0, b1, hi + 1) <= 0) { hi++; continue; }
      for (let k = lo; k <= hi; k++) { out[at(k)] = { x: round(m.x), y: round(m.y) }; done[at(k)] = 1; }
      lost += hi - lo;
      break;
    }
  }
  return lost > n / 4 ? null : out;
}

/**
 * The outline of an open strand weight 2·half wide: its right edge forward, then its left edge
 * back, with mitred bends, one closed contour turning the outline's way (sign). Its two ends lie
 * along the end cross-lines (ends, unit directions), so a strand stops on a slanted cap instead
 * of poking past it. Null where the strand turns back more than about 150° at one point, or
 * meets a cap at less than about 17°.
 * @param {Vec[]} c @param {number} half @param {number} sign @param {[Vec, Vec]} ends
 */
export function strandOutline(c, half, sign, ends) {
  const n = c.length;
  const left = [], right = [];
  // The left normal of the piece before c[i] and of the one after it, each worked out once (#737).
  let px = 0, py = 0, qx = 0, qy = 0;
  for (let i = 0; i < n; i++) {
    px = qx; py = qy;
    if (i < n - 1) {
      const a = c[i], b = c[i + 1], tx = b.x - a.x, ty = b.y - a.y, l = Math.hypot(tx, ty) || 1;
      qx = -ty / l; qy = tx / l;
    }
    let mx, my;
    if (i === 0 || i === n - 1) {
      // Along the cap line, far enough that the edge sits half the weight from the strand.
      const u = ends[i === 0 ? 0 : 1], s = u.x * qx + u.y * qy;
      if (Math.abs(s) < 0.3) return null;
      mx = u.x / s; my = u.y / s;
    } else {
      const k = 1 + px * qx + py * qy;
      if (k < 0.1) return null;
      mx = (px + qx) / k; my = (py + qy) / k;
    }
    left.push({ x: round(c[i].x + mx * half), y: round(c[i].y + my * half) });
    right.push({ x: round(c[i].x - mx * half), y: round(c[i].y - my * half) });
  }
  // Where the strand bends tighter than half its weight, the inner edge's backward run collapses
  // to its corner, as a concentric line's does.
  const r = trimmed(right, c, false), l = trimmed(left, c, false);
  if (!r || !l) return null;
  // Right edge forward then left edge back runs counterclockwise round the strand.
  const loop = [...r, ...l.reverse()];
  return sign > 0 ? loop : loop.reverse();
}
