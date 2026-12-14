// Fill with lines (a line-fill): a shape drawn as thin lines instead of solid ink, as in
// engraved or op-art display type (GitHub #295). The concentric pattern, built here, draws count
// closed lines across the stroke, each a ribbon weight wide:
//
//     outline ┌──────────────┐        a part with one counter (o, 0, D): line j runs where the
//             │ ┌──────────┐ │        share of the way from the outline to the counter is
//     line 1  │ │ ┌──────┐ │ │        (j - ½) / count, measured by exact distances to both, so
//     line 2  │ │ │      │ │ │        the lines spread where the stroke swells and close up
//     counter │ │ │      │ │ │        where it thins. A part with no counter (a ball, I) gets
//             └─┴─┴──────┴─┴─┘        rings at that share of its deepest point's depth.
//
// Each line is found along POINTS spokes: straight runs from the outline to the counter (or to
// the deepest point), paired by length along each from the point below the part's centre,
// counterclockwise. On each spoke the point where the share is the line's is solved for. So
// every master gives the same contours with the same point counts in the same order, starting
// at the same place, and they interpolate by id. A part with two counters, a spoke that leaves
// the shape (a waist, or a shape that is not round enough to see from its deepest point) or a
// line that folds is not drawn, and says why: a guess would give masters different contours.
// The flow pattern (strands along the skeleton) is a later slice. The parameter is pattern, not
// mode, because apply's --mode already says live or bake.

import { newId, unitsPerEmOf, flattenPath } from '../core/model.js';
import { polygonArea, pointInPolygon } from '../core/geometry.js';
import { inkOutline } from '../pathops/index.js';
import { resolveLength } from './inkTrap.js';

/** @import { Vec } from '../core/types.js' */

const PATTERNS = ['concentric', 'flow'];
const POINTS = 64; // points per line edge, the same in every master
const STEPS = 12; // line pieces per curve when measuring distances

export const fillLines = {
  id: 'fillLines',
  label: 'Fill with lines',
  summary: 'Draw a shape as thin lines instead of solid ink: concentric lines across the stroke.',
  appliesTo: 'shapes (the whole glyph or one path)',
  targetKind: 'shape',
  params: {
    type: 'object',
    properties: {
      pattern: { type: 'string', enum: PATTERNS, description: 'concentric (closed lines across the stroke); flow (along the skeleton) comes later' },
      count: { type: 'integer', minimum: 1, maximum: 40, description: 'Lines across the stroke; one number for every master' },
      weight: { description: "Line weight: 6, '0.08stem', '0.6%em', or { Light: 5, Bold: 8 }" },
      inset: { description: "Gap left at the outline and the counter: 0, '0.05stem', or per master" },
    },
    additionalProperties: false,
  },
  plan,
  apply,
};

/** The shape a target id names: '*' or a path id. */
const shapeOf = (/** @type {string} */ target) => (target.startsWith('shape:') ? target.slice(6) : target);

/**
 * Measure the shape and place its lines; nothing is changed.
 * @param {any} layer @param {string} target @param {any} params @param {any} [env]
 */
function plan(layer, target, params, env = {}) {
  const shape = shapeOf(target);
  const pattern = params.pattern ?? 'concentric';
  if (pattern === 'flow') return { ok: false, reason: 'the flow pattern is not built yet (GitHub #295); use pattern concentric' };
  if (!PATTERNS.includes(pattern)) return { ok: false, reason: `pattern is concentric or flow, not ${pattern}` };
  const count = params.count ?? 8;
  if (!Number.isInteger(count) || count < 1 || count > 40) return { ok: false, reason: `count is a whole number of lines from 1 to 40, not ${count}` };
  /** @type {any[]} */
  const paths = shape === '*' ? layer.paths.filter((/** @type {any} */ p) => p.closed) : layer.paths.filter((/** @type {any} */ p) => p.id === shape && p.closed);
  if (!paths.length) return { ok: false, reason: shape === '*' ? 'this layer has no closed path to fill' : `no closed path ${shape} on this layer` };
  // The whole glyph is its ink outline, so overlapping paths are one shape with one boundary.
  const outline = shape === '*' ? inkOutline({ ...layer, paths }).layer.paths.filter((/** @type {any} */ p) => p.closed) : paths;
  const parts = partsOfShape(outline.map((/** @type {any} */ p) => flattenPath(p, STEPS)));
  if (!parts.length) return { ok: false, reason: 'the shape draws nothing' };
  const where = shape === '*' ? 'the glyph' : shape;
  for (const part of parts) {
    if (part.counters.length > 1) return { ok: false, reason: `a part of ${where} has ${part.counters.length} counters; concentric lines go round a part with at most one (the flow pattern, for shapes like 8 and B, comes later)` };
  }

  // Spokes, and the stem: the thickest stroke, twice the greatest depth half way along a spoke.
  const spoked = parts.map(spokesOf);
  const bad = spoked.find((x) => 'reason' in x);
  if (bad) return { ok: false, reason: `${/** @type {any} */ (bad).reason} in ${where}; use the flow pattern when it comes, or fill one path` };
  const ready = /** @type {{ spokes: [Vec, Vec][], stem: number, depth: number }[]} */ (spoked);
  const stem = Math.max(...ready.map((x) => x.stem));
  const scale = { stem, unitsPerEm: unitsPerEmOf(env), master: env.master };
  /** @type {number | null} */
  let weight = null;
  /** @type {number | null} */
  let inset = null;
  try {
    weight = resolveLength(params.weight ?? '0.08stem', scale);
    inset = resolveLength(params.inset ?? 0, scale);
  } catch (err) {
    return { ok: false, reason: /** @type {Error} */ (err).message };
  }
  if (weight == null || !(weight > 0)) return { ok: false, reason: `weight must be a length more than 0, such as 6 or '0.08stem' (it is ${weight})` };
  if (inset == null || !(inset >= 0)) return { ok: false, reason: `inset must be a length of 0 or more, such as 4 or '0.05stem' (it is ${inset})` };
  const w = weight, gap = inset;

  /** @type {Vec[][][]} */
  const lines = [];
  for (const [k, part] of parts.entries()) {
    const { spokes, depth } = ready[k];
    const share = shareOf(part, gap, depth);
    const centres = Array.from({ length: count }, () => /** @type {Vec[]} */ ([]));
    for (const [o, c] of spokes) {
      let from = 0;
      for (let j = 0; j < count; j++) {
        const v = (j + 0.5) / count;
        const t = solve((u) => share(lerp(o, c, u)) - v, from, 1, Math.max(from, v));
        centres[j].push(lerp(o, c, t));
        from = t;
      }
    }
    for (const [j, centre] of centres.entries()) {
      if (folds(centre)) return { ok: false, reason: `line ${j + 1} of ${count} folds back on itself in ${where}; use fewer lines` };
      const edges = ribbon(centre, w / 2, part.sign);
      if (!edges) return { ok: false, reason: `line ${j + 1} of ${count} is too tight for a weight of ${round(w)} in ${where}; use a lighter weight or fewer lines` };
      lines.push(edges);
    }
  }
  return { ok: true, pattern, count, weight: round(w), inset: round(gap), stem: round(stem), contours: lines.length * 2, lines, replace: paths.map((p) => p.id) };
}

/** @param {Vec} a @param {Vec} b @param {number} t */
const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/**
 * The shape's parts: each outer polygon with the counters directly inside it. Outer polygons run
 * the way the largest one does; a counter belongs to the smallest outer that holds it.
 * @param {Vec[][]} polys
 */
function partsOfShape(polys) {
  const withArea = polys.map((poly) => ({ poly, area: polygonArea(poly) })).filter((p) => Math.abs(p.area) > 1e-6);
  if (!withArea.length) return [];
  const sign = Math.sign(withArea.reduce((a, b) => (Math.abs(b.area) > Math.abs(a.area) ? b : a)).area);
  const outers = withArea.filter((p) => Math.sign(p.area) === sign).sort((a, b) => Math.abs(a.area) - Math.abs(b.area));
  const parts = outers.map((o) => ({ outer: o.poly, counters: /** @type {Vec[][]} */ ([]), sign }));
  for (const c of withArea.filter((p) => Math.sign(p.area) !== sign)) {
    const k = outers.findIndex((o) => pointInPolygon(c.poly[0], o.poly));
    if (k >= 0) parts[k].counters.push(c.poly);
  }
  return parts;
}

/**
 * POINTS spokes across a part, each from a point on its outline to the matching point on its
 * counter, or to its deepest point when it has none; refused when a spoke leaves the part.
 * @param {{ outer: Vec[], counters: Vec[][] }} part
 * @returns {{ spokes: [Vec, Vec][], stem: number, depth: number } | { reason: string }}
 */
function spokesOf(part) {
  const outer = resample(part.outer, POINTS);
  const counter = part.counters[0];
  const deep = counter ? null : deepestPoint(part.outer);
  const inner = counter ? resample(counter, POINTS) : null;
  /** @type {[Vec, Vec][]} */
  const spokes = outer.map((o, i) => [o, inner ? inner[i] : /** @type {{ at: Vec }} */ (deep).at]);
  const walls = counter ? [part.outer, counter] : [part.outer];
  for (const [o, c] of spokes) {
    // A spoke may touch the outline only at its own ends.
    const a = lerp(o, c, 1e-3), b = lerp(o, c, counter ? 1 - 1e-3 : 1);
    if (walls.some((w) => crosses(a, b, w))) return { reason: counter ? 'the counter is too far off centre for straight lines across the stroke' : 'the shape has a waist or a hollow, so rings cannot go round its deepest point' };
  }
  let stem = 0;
  if (counter) {
    const toOuter = edgesOf(part.outer), toCounter = edgesOf(counter);
    for (const [o, c] of spokes) { const m = lerp(o, c, 0.5); stem = Math.max(stem, 2 * Math.min(toOuter(m), toCounter(m))); }
  }
  else stem = 2 * /** @type {{ depth: number }} */ (deep).depth;
  return { spokes, stem, depth: deep ? deep.depth : 0 };
}

/**
 * The share of the way across the stroke at a point: 0 at the outline (or inset from it), 1 at
 * the counter or at the deepest point's depth.
 * @param {{ outer: Vec[], counters: Vec[][] }} part @param {number} inset @param {number} depth
 * @returns {(p: Vec) => number}
 */
function shareOf(part, inset, depth) {
  const counter = part.counters[0];
  const toOuter = edgesOf(part.outer);
  if (!counter) return (p) => Math.max(0, toOuter(p) - inset) / Math.max(1e-9, depth - inset);
  const toCounter = edgesOf(counter);
  return (p) => {
    const a = Math.max(0, toOuter(p) - inset), b = Math.max(0, toCounter(p) - inset);
    return a + b > 0 ? a / (a + b) : 0.5;
  };
}

/**
 * The root of f between lo and hi, where f(lo) < 0 <= f(hi), starting from a guess between
 * them (secant steps kept inside the bracket, bisection when they stall). The share is close to
 * linear along a spoke, so the guess (the share itself) is usually within a step or two.
 * @param {(t: number) => number} f @param {number} lo @param {number} hi @param {number} guess
 */
function solve(f, lo, hi, guess) {
  let t = Math.min(hi, Math.max(lo, guess)), ft = f(t);
  let a = lo, fa = -Infinity, b = hi, fb = Infinity;
  if (ft < 0) { a = t; fa = ft; } else { b = t; fb = ft; }
  let prev = t, fprev = ft, step = (hi - lo) / 8;
  for (let k = 0; k < 40 && Math.abs(ft) > 1e-6; k++) {
    // A secant from the last two points, or a probe one step away before there are two.
    let next = k === 0 ? t + (ft < 0 ? step : -step) : t - (ft * (t - prev)) / (ft - fprev || 1e-12);
    if (!(next > a && next < b)) next = Number.isFinite(fa) && Number.isFinite(fb) ? (a + b) / 2 : ft < 0 ? (t + b) / 2 : (a + t) / 2;
    prev = t; fprev = ft; t = next; ft = f(t);
    if (ft < 0) { a = t; fa = ft; } else { b = t; fb = ft; }
    if (b - a < 1e-9) break;
  }
  return t;
}

/**
 * The point inside a polygon farthest from its edges, and that distance: the best of a 24 by 24
 * grid, then climbed to within a hundredth of a unit.
 * @param {Vec[]} poly
 */
function deepestPoint(poly) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of poly) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y; }
  const n = 24;
  const distance = edgesOf(poly);
  let at = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, depth = -1;
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
    const p = { x: x0 + ((x1 - x0) * i) / n, y: y0 + ((y1 - y0) * j) / n };
    if (!pointInPolygon(p, poly)) continue;
    const d = distance(p);
    if (d > depth) { depth = d; at = p; }
  }
  let step = Math.max(x1 - x0, y1 - y0) / n;
  while (step > 0.01) {
    let moved = false;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const p = { x: at.x + dx * step, y: at.y + dy * step };
      if (!pointInPolygon(p, poly)) continue;
      const d = distance(p);
      if (d > depth) { depth = d; at = p; moved = true; }
    }
    if (!moved) step /= 2;
  }
  return { at, depth };
}

/** Whether segment a-b crosses an edge of a closed polygon. @param {Vec} a @param {Vec} b @param {Vec[]} poly */
function crosses(a, b, poly) {
  const side = (/** @type {Vec} */ p, /** @type {Vec} */ q, /** @type {Vec} */ r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  for (let i = 0, n = poly.length; i < n; i++) {
    const c = poly[i], d = poly[(i + 1) % n];
    if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
  }
  return false;
}

/** Whether a closed line turns back on itself anywhere (two steps more than 120° apart). @param {Vec[]} c */
function folds(c) {
  for (let i = 0, n = c.length; i < n; i++) {
    const a = c[i], b = c[(i + 1) % n], d = c[(i + 2) % n];
    const ux = b.x - a.x, uy = b.y - a.y, vx = d.x - b.x, vy = d.y - b.y;
    const l = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    if (l > 1e-12 && (ux * vx + uy * vy) / l < -0.5) return true;
  }
  return false;
}

/**
 * A closed polygon prepared for many distance queries: its edges in flat arrays and bucketed on
 * an 8 by 8 grid over its bounds, so a query looks at the cells nearest the point first and
 * stops once no unvisited cell can hold a nearer edge.
 * @param {Vec[]} poly
 */
function edgesOf(poly) {
  const n = poly.length, G = 8;
  const e = new Float64Array(n * 4);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of poly) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y; }
  const size = Math.max(x1 - x0, y1 - y0, 1e-6) / G;
  /** @type {number[][]} */
  const cells = Array.from({ length: G * G }, () => []);
  const cellX = (/** @type {number} */ x) => Math.min(G - 1, Math.max(0, Math.floor((x - x0) / size)));
  const cellY = (/** @type {number} */ y) => Math.min(G - 1, Math.max(0, Math.floor((y - y0) / size)));
  // An edge's cells are those its box covers; a long diagonal edge sits in a few cells too many, which costs a little time and nothing else.
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    e[i * 4] = a.x; e[i * 4 + 1] = a.y; e[i * 4 + 2] = b.x - a.x; e[i * 4 + 3] = b.y - a.y;
    for (let cx = cellX(Math.min(a.x, b.x)); cx <= cellX(Math.max(a.x, b.x)); cx++) for (let cy = cellY(Math.min(a.y, b.y)); cy <= cellY(Math.max(a.y, b.y)); cy++) cells[cy * G + cx].push(i);
  }
  const seen = new Int32Array(n);
  let stamp = 0;
  /** Distance from a point to the polygon's edges. @param {Vec} p */
  return (p) => {
    stamp++;
    let best = Infinity;
    const px = cellX(p.x), py = cellY(p.y);
    /** @param {number} cx @param {number} cy */
    const visit = (cx, cy) => {
      if (cx < 0 || cy < 0 || cx >= G || cy >= G) return;
      for (const i of cells[cy * G + cx]) {
        if (seen[i] === stamp) continue;
        seen[i] = stamp;
        const k = i * 4, dx = e[k + 2], dy = e[k + 3], l2 = dx * dx + dy * dy;
        const t = l2 ? Math.max(0, Math.min(1, ((p.x - e[k]) * dx + (p.y - e[k + 1]) * dy) / l2)) : 0;
        const ex = e[k] + dx * t - p.x, ey = e[k + 1] + dy * t - p.y;
        const d = ex * ex + ey * ey;
        if (d < best) best = d;
      }
    };
    // Ring r holds the cells r steps from the point's cell; every cell beyond it is at least
    // r cell widths away, so once the best edge is nearer than that the search is done.
    for (let r = 0; r < G; r++) {
      if (r > 0 && best <= ((r - 1) * size) ** 2) break;
      if (r === 0) { visit(px, py); continue; }
      for (let d = -r; d <= r; d++) { visit(px + d, py - r); visit(px + d, py + r); }
      for (let d = -r + 1; d <= r - 1; d++) { visit(px - r, py + d); visit(px + r, py + d); }
    }
    return Math.sqrt(best);
  };
}

/** Put the lines in place of the shape's paths, on a draft layer. */
function apply(/** @type {any} */ draft, /** @type {string} */ target, /** @type {any} */ r) {
  const gone = new Set(r.replace);
  draft.paths = draft.paths.filter((/** @type {any} */ p) => !gone.has(p.id));
  let added = 0;
  for (const edges of r.lines) {
    for (const edge of edges) {
      const path = { id: newId(draft, 'p'), closed: true, points: /** @type {any[]} */ ([]) };
      draft.paths.push(path);
      for (const p of edge) path.points.push({ id: newId(draft, 'n'), x: p.x, y: p.y, kind: 'node', nodeType: 'corner' });
      added += edge.length;
    }
  }
  return { ok: true, added };
}

const round = (/** @type {number} */ v) => Math.round(v * 100) / 100;

/**
 * n points evenly along a closed loop, counterclockwise, from the point straight below the
 * centre of its bounds (the lowest crossing of that vertical), so the start is the same place in
 * every master and does not jump along a flat bottom.
 * @param {Vec[]} loop @param {number} n
 */
function resample(loop, n) {
  const pts = polygonArea(loop) < 0 ? [...loop].reverse() : [...loop];
  let x0 = Infinity, x1 = -Infinity;
  for (const p of pts) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; }
  const cx = (x0 + x1) / 2;
  let at = null, k0 = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    if ((a.x - cx) * (b.x - cx) > 0 || a.x === b.x) continue;
    const y = a.y + ((cx - a.x) / (b.x - a.x)) * (b.y - a.y);
    if (!at || y < at.y) { at = { x: cx, y }; k0 = i; }
  }
  if (!at) { at = pts[0]; k0 = pts.length - 1; }
  const ring = [at, ...pts.slice(k0 + 1), ...pts.slice(0, k0 + 1), at];
  const cum = [0];
  for (let i = 1; i < ring.length; i++) cum.push(cum[i - 1] + Math.hypot(ring[i].x - ring[i - 1].x, ring[i].y - ring[i - 1].y));
  const total = cum[cum.length - 1];
  const out = [];
  let k = 0;
  for (let i = 0; i < n; i++) {
    const d = (i / n) * total;
    while (k < cum.length - 2 && cum[k + 1] < d) k++;
    const t = (d - cum[k]) / (cum[k + 1] - cum[k] || 1);
    out.push({ x: ring[k].x + (ring[k + 1].x - ring[k].x) * t, y: ring[k].y + (ring[k + 1].y - ring[k].y) * t });
  }
  return out;
}

/**
 * The two edges of a line weight 2·half wide around a counterclockwise centre line: the outer
 * edge runs the glyph's outer way (sign), the inner one the other way. Null when the inner
 * edge turns inside out (a ring smaller than its weight).
 * @param {Vec[]} c @param {number} half @param {number} sign
 */
function ribbon(c, half, sign) {
  const n = c.length;
  const outer = [], inner = [];
  for (let i = 0; i < n; i++) {
    const a = c[(i - 1 + n) % n], b = c[(i + 1) % n];
    const tx = b.x - a.x, ty = b.y - a.y, l = Math.hypot(tx, ty) || 1;
    const nx = ty / l, ny = -tx / l; // outward for a counterclockwise loop
    outer.push({ x: round(c[i].x + nx * half), y: round(c[i].y + ny * half) });
    inner.push({ x: round(c[i].x - nx * half), y: round(c[i].y - ny * half) });
  }
  const area = polygonArea(c), innerArea = polygonArea(inner);
  if (innerArea <= 0 || innerArea > area) return null;
  return sign > 0 ? [outer, [...inner].reverse()] : [[...outer].reverse(), inner];
}
