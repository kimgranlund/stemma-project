// Rebuilds the path-ops contract from a library's raw boolean output, for the WebAssembly
// benchmark (scripts/bench-ink-outline.mjs --backend). A library such as Skia's PathOps returns
// bare contours; the contract in src/pathops/index.js also needs every output node mapped back to
// a source node or to the two source segments that cross there, with the same ids the JS backend
// gives (so ids match across masters), and an outline with no overlaps returned unchanged. This
// module does that by geometry: each output segment is matched to the source segment it lies on,
// and each output node is a source node or a junction of its two neighbours' source segments.
//
//   recoverSource(sourcePaths, contours) -> { paths, source, changed, unmatched }
//   contours: [[{ type: 'line' | 'cubic', p: [p0, (c1, c2,) p3] }]], each closed.
// `unmatched` counts output segments that lie on no source segment: the contract is broken there.

import { segmentsOf, segmentCubic } from '../../src/core/model.js';
import { cubicAt, cubicNearest, cubicBBox, cubicSignedArea, windingNumber, splitCubic, cubicDerivative, lerp } from '../../src/core/geometry.js';

const TOL = 1e-3; // font units: a point this close to a source node or curve lies on it
const T_EPS = 1e-6;

/** @param {any[]} sourcePaths @param {any[][]} contours */
export function recoverSource(sourcePaths, contours) {
  // The source: every closed path's segments with their cubics and boxes, and its nodes by place.
  const segs = [];
  const nodesAt = new Map();
  const key = (p) => `${Math.round(p.x / TOL)},${Math.round(p.y / TOL)}`;
  const closed = sourcePaths.filter((p) => p.closed && p.points.some((q) => q.kind === 'node'));
  closed.forEach((path, pi) => {
    segmentsOf(path).forEach((seg, si) => {
      const c = segmentCubic(path, seg);
      const b = cubicBBox(c);
      segs.push({ path, pi, si, seg, c, b, id: seg.id });
    });
    for (const pt of path.points) if (pt.kind === 'node') {
      const k = key(pt);
      if (!nodesAt.has(k)) nodesAt.set(k, []);
      nodesAt.get(k).push({ pt, path, pi });
    }
  });
  const nodeAtPoint = (p) => {
    for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) {
      const list = nodesAt.get(`${Math.round(p.x / TOL) + dx},${Math.round(p.y / TOL) + dy}`);
      if (list) for (const n of list) if (Math.hypot(n.pt.x - p.x, n.pt.y - p.y) <= TOL) return n;
    }
    return null;
  };
  /** The source segment a point lies on, with its t, preferring `hint`. */
  const onSegment = (p, hint) => {
    if (hint) { const r = cubicNearest(hint.c, p, 16); if (r.distance <= TOL) return { s: hint, t: r.t }; }
    for (const s of segs) {
      if (p.x < s.b.xMin - TOL || p.x > s.b.xMax + TOL || p.y < s.b.yMin - TOL || p.y > s.b.yMax + TOL) continue;
      const r = cubicNearest(s.c, p, 16);
      if (r.distance <= TOL) return { s, t: r.t };
    }
    return null;
  };

  // Direction: the contract keeps ink on the left (counterclockwise outer contours, clockwise
  // counters, y up). Skia's simplify does not orient its contours consistently, so each is turned by
  // its nesting depth: how many other contours enclose a point of it (they do not cross each other).
  const cubicsOf = contours.map((ct) => ct.map(asCubic));
  const oriented = contours.map((ct, i) => {
    const q = cubicAt(cubicsOf[i][0], 0.5);
    let depth = 0;
    cubicsOf.forEach((other, j) => { if (j !== i && windingNumber(other, q) !== 0) depth++; });
    const area = cubicsOf[i].reduce((a, c) => a + cubicSignedArea(c), 0);
    return (area > 0) === (depth % 2 === 0) ? ct : reverseContour(ct);
  });

  let unmatched = 0;
  const source = new Map();
  const usedIds = new Set();
  const junctionGroups = new Map();
  const built = [];
  const allNodes = [...nodesAt.values()].flat().map((n) => n.pt);
  for (const raw of oriented) {
    const ct = raw.flatMap((g) => (g.type === 'line' ? splitAtNodes(g, allNodes) : [g]));
    // Each output segment's source segment and t range, found from its midpoint and ends.
    const runs = ct.map((g) => {
      const c = asCubic(g);
      const mid = onSegment(cubicAt(c, 0.5));
      if (!mid) { unmatched++; return { g, c, s: null, t0: 0, t1: 1 }; }
      const a = onSegment(c[0], mid.s), b = onSegment(c[3], mid.s);
      return { g, c, s: mid.s, t0: a ? a.t : 0, t1: b ? b.t : 1 };
    });
    mergeSplits(runs);
    // Skia computes in float32, so its curves sit a few millionths of a unit off the source. The
    // contract keeps curves exact, so each run is rebuilt from its source curve between its t values.
    // Where two source curves cross, Skia's float32 crossing is refined on the curves themselves, so
    // both runs end at one exact point, as the JS backend's refined crossings do.
    runs.forEach((r, k) => {
      const prev = runs[(k - 1 + runs.length) % runs.length];
      if (prev === r || !prev.s || !r.s || prev.s === r.s) return;
      const inside = (t) => t > T_EPS && t < 1 - T_EPS;
      if (inside(prev.t1) || inside(r.t0)) { const x = refineCrossing(prev.s.c, prev.t1, r.s.c, r.t0); prev.t1 = x[0]; r.t0 = x[1]; }
    });
    for (const r of runs) if (r.s) rebuildRun(r);
    const nodes = runs.map((r, k) => {
      const prev = runs[(k - 1 + runs.length) % runs.length];
      const at = r.c[0];
      const n = nodeAtPoint(at);
      if (n && !usedIds.has(n.pt.id)) {
        usedIds.add(n.pt.id);
        const same = prev.s && r.s && prev.s.path === n.path && r.s.path === n.path;
        return { id: n.pt.id, x: n.pt.x, y: n.pt.y, kind: 'node', nodeType: same ? n.pt.nodeType : 'corner', _src: { node: n.pt.id } };
      }
      if (!prev.s || !r.s) return { id: `nq${built.length}_${k}`, x: at.x, y: at.y, kind: 'node', nodeType: 'corner' };
      const sa = prev.s.path.points[prev.s.seg.end].id.slice(1), sb = r.s.path.points[r.s.seg.end].id.slice(1);
      const swap = sb < sa;
      const junction = swap ? { a: 's' + sb, ta: r.t0, b: 's' + sa, tb: prev.t1 } : { a: 's' + sa, ta: prev.t1, b: 's' + sb, tb: r.t0 };
      const base = `nx${swap ? sb : sa}x${swap ? sa : sb}`;
      const node = { id: base, x: at.x, y: at.y, kind: 'node', nodeType: 'corner', _src: { junction } };
      if (!junctionGroups.has(base)) junctionGroups.set(base, []);
      junctionGroups.get(base).push(node);
      return node;
    });
    built.push({ runs, nodes });
  }
  for (const [base, list] of junctionGroups) {
    list.sort((p, q) => p._src.junction.ta - q._src.junction.ta);
    list.forEach((node, k) => { node.id = k === 0 ? base : `${base}_${k}`; });
  }

  // Order and name paths as the JS backend does: by the lowest source path and segment they use.
  const rank = (o) => o.runs.reduce((m, r) => (r.s && (r.s.pi < m[0] || (r.s.pi === m[0] && r.s.si < m[1])) ? [r.s.pi, r.s.si] : m), [Infinity, Infinity]);
  built.sort((p, q) => { const a = rank(p), b = rank(q); return a[0] - b[0] || a[1] - b[1]; });
  const paths = [];
  const usedPathIds = new Set();
  let fresh = 0;
  for (const { runs, nodes } of built) {
    const first = closed[rank({ runs })[0]];
    let id = first?.id ?? `px${++fresh}`;
    if (usedPathIds.has(id)) { do id = `px${++fresh}`; while (usedPathIds.has(id)); }
    usedPathIds.add(id);
    const points = [];
    runs.forEach((r, k) => {
      const end = nodes[(k + 1) % nodes.length];
      if (r.g.type === 'cubic') {
        const S = r.s?.seg, P = r.s?.path.points;
        const full = S && S.handles.length === 2 && Math.abs(r.t0) < T_EPS && Math.abs(r.t1 - 1) < T_EPS;
        const fullRev = S && S.handles.length === 2 && Math.abs(r.t0 - 1) < T_EPS && Math.abs(r.t1) < T_EPS;
        const ids = full ? [P[S.handles[0]].id, P[S.handles[1]].id] : fullRev ? [P[S.handles[1]].id, P[S.handles[0]].id] : [`hx${end.id.slice(1)}a`, `hx${end.id.slice(1)}b`];
        points.push({ id: ids[0], x: r.c[1].x, y: r.c[1].y, kind: 'handle' }, { id: ids[1], x: r.c[2].x, y: r.c[2].y, kind: 'handle' });
      }
      points.push(end);
    });
    const startId = first?.points.find((p) => p.kind === 'node')?.id;
    let s = points.findIndex((p) => p.id === startId);
    if (s < 0) s = points.findIndex((p) => p.kind === 'node' && !p.id.startsWith('nx'));
    if (s < 0) s = points.findIndex((p) => p.kind === 'node');
    const ordered = points.slice(s).concat(points.slice(0, s));
    for (const p of ordered) if (p._src) { source.set(p.id, p._src); delete p._src; }
    paths.push({ id, closed: true, points: ordered });
  }
  const changed = !samePaths(paths, closed);
  return { paths: changed ? paths : closed, source, changed, unmatched };
}

/**
 * Skia splits a curve where the JS backend does not (at a self-touch or an extremum it found while
 * simplifying). Pieces that continue along one source segment become one run again, rebuilt from the
 * source curve between their t values, as the JS backend's rebuild does.
 */
function mergeSplits(runs) {
  const continues = (a, b) => a.s && a.s === b.s && Math.abs(a.t1 - b.t0) < T_EPS && (a.t1 - a.t0) * (b.t1 - b.t0) > 0;
  for (let k = runs.length - 1; k >= 1; k--) if (continues(runs[k - 1], runs[k])) { join(runs[k - 1], runs[k]); runs.splice(k, 1); }
  if (runs.length > 1 && continues(runs[runs.length - 1], runs[0])) { const last = runs.pop(); join(last, runs[0]); runs[0] = last; }
  function join(a, b) { a.t1 = b.t1; }
}

/**
 * Skia joins collinear lines from different sources into one (two squares that touch along an edge
 * come back with one top edge), so a line is cut again at every source node that lies inside it.
 */
function splitAtNodes(g, nodes) {
  const [a, b] = g.p;
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  if (l2 < 1e-12) return [g];
  const cuts = [];
  for (const n of nodes) {
    if (n.x < Math.min(a.x, b.x) - TOL || n.x > Math.max(a.x, b.x) + TOL || n.y < Math.min(a.y, b.y) - TOL || n.y > Math.max(a.y, b.y) + TOL) continue;
    const t = ((n.x - a.x) * dx + (n.y - a.y) * dy) / l2;
    if (t <= T_EPS || t >= 1 - T_EPS) continue;
    if (Math.abs((n.x - a.x) * dy - (n.y - a.y) * dx) / Math.sqrt(l2) > TOL) continue;
    cuts.push({ t, p: { x: n.x, y: n.y } });
  }
  if (!cuts.length) return [g];
  cuts.sort((u, v) => u.t - v.t);
  for (let i = cuts.length - 1; i > 0; i--) if (Math.abs(cuts[i].t - cuts[i - 1].t) < T_EPS) cuts.splice(i, 1);
  const pts = [a, ...cuts.map((c) => c.p), b];
  return pts.slice(1).map((p, i) => ({ type: 'line', p: [pts[i], p] }));
}

/** Newton on A(ta) = B(tb); keeps the start when the curves are parallel there (a touch). */
function refineCrossing(A, ta, B, tb) {
  let a = ta, b = tb;
  for (let i = 0; i < 8; i++) {
    const p = cubicAt(A, a), q = cubicAt(B, b);
    const fx = p.x - q.x, fy = p.y - q.y;
    if (Math.hypot(fx, fy) < 1e-12) break;
    const da = cubicDerivative(A, a), db = cubicDerivative(B, b);
    const det = -da.x * db.y + db.x * da.y;
    if (Math.abs(det) < 1e-12) return [ta, tb];
    a -= (-fx * db.y + db.x * fy) / det;
    b -= (da.x * fy - da.y * fx) / det;
  }
  if (!(a >= -T_EPS && a <= 1 + T_EPS && b >= -T_EPS && b <= 1 + T_EPS)) return [ta, tb];
  return [Math.min(1, Math.max(0, a)), Math.min(1, Math.max(0, b))];
}

function rebuildRun(r) {
  const snap = (t) => (t < T_EPS ? 0 : t > 1 - T_EPS ? 1 : t);
  r.t0 = snap(r.t0); r.t1 = snap(r.t1);
  r.c = subCubic(r.s.c, r.t0, r.t1);
  r.g = { type: r.s.seg.type === 'line' ? 'line' : 'cubic', p: r.s.seg.type === 'line' ? [r.c[0], r.c[3]] : r.c };
}

function subCubic(c, a, b) {
  const lo = Math.min(a, b), hi = Math.max(a, b);
  let part = c;
  if (hi < 1 - T_EPS) part = splitCubic(part, hi)[0];
  if (lo > T_EPS) part = splitCubic(part, lo / (hi < 1 - T_EPS ? hi : 1))[1];
  return a <= b ? part : [part[3], part[2], part[1], part[0]];
}

/** A raw segment as four control points; a line as a degenerate cubic at 1/3 and 2/3. */
export function asCubic(g) {
  if (g.type === 'cubic') return g.p;
  const [a, b] = g.p;
  return [a, lerp(a, b, 1 / 3), lerp(a, b, 2 / 3), b];
}

function reverseContour(ct) {
  return ct.slice().reverse().map((g) => ({ type: g.type, p: g.p.slice().reverse() }));
}

function samePaths(a, b) {
  if (a.length !== b.length) return false;
  for (const p of a) {
    const q = b.find((x) => x.id === p.id);
    if (!q || q.points.length !== p.points.length) return false;
    for (let k = 0; k < p.points.length; k++) {
      const u = p.points[k], v = q.points[k];
      if (u.id !== v.id || Math.abs(u.x - v.x) > 1e-6 || Math.abs(u.y - v.y) > 1e-6) return false;
    }
  }
  return true;
}

/**
 * Raw contours from a list of verbs, as Skia's toCmds() gives them: [verb, ...coords].
 * Verbs: 0 move, 1 line, 4 cubic, 5 close (PathKit and CanvasKit agree). Zero-length lines,
 * including the closing line Skia writes back to the start, are dropped.
 * @param {Iterable<number[]>} cmds
 */
export function contoursFromCmds(cmds) {
  const out = [];
  let ct = null, start = null, at = null;
  const close = () => {
    if (!ct) return;
    if (at && start && Math.hypot(at.x - start.x, at.y - start.y) > 1e-9) ct.push({ type: 'line', p: [at, start] });
    if (ct.length) out.push(ct);
    ct = null;
  };
  for (const c of cmds) {
    const v = c[0];
    if (v === 0) { close(); ct = []; start = at = { x: c[1], y: c[2] }; }
    else if (v === 1) { const p = { x: c[1], y: c[2] }; if (Math.hypot(p.x - at.x, p.y - at.y) > 1e-9) ct.push({ type: 'line', p: [at, p] }); at = p; }
    else if (v === 4) { const p = { x: c[5], y: c[6] }; ct.push({ type: 'cubic', p: [at, { x: c[1], y: c[2] }, { x: c[3], y: c[4] }, p] }); at = p; }
    else if (v === 5) close();
    else throw new Error(`Unexpected path verb ${v}: the bench feeds only lines and cubics`);
  }
  close();
  return out;
}
