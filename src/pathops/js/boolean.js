// Pure-JS path booleans on cubic Bezier outlines.
//
// The method keeps the curves exact:
//   1. Flatten every closed path into a polyline whose vertices carry their
//      source tag (path, segment, t).
//   2. Find every crossing (and collinear overlap) between polyline edges,
//      refine each crossing on the real curves, and split edges there.
//   3. Cut each contour into runs between crossings and keep a run when the
//      operation's inside differs on its two sides (nonzero winding). Kept runs
//      are turned so the ink is on their left.
//   4. Trace the kept runs into loops, then rebuild each loop from the source
//      curves split at the tagged t values. No curve is refitted, so an outline
//      with no overlaps comes back unchanged, ids included.
//
// Every output node maps back to the source: an untouched node keeps its id,
// and a new node where two outlines cross gets an id made from the two
// segments that cross ('nx7x22' for segments s7 and s22) with both t values in
// `source`. The same drawing in two compatible masters gives the same ids.

import { segmentsOf, segmentCubic } from '../../core/model.js';
import {
  sub, add, scale, cross, dot, len, dist, lerp, cubicAt, splitCubic, cubicDerivative, signedTurn, EPS,
} from '../../core/geometry.js';

const FLATNESS = 0.2; // font units: largest gap between a curve and its polyline
const MERGE = 1e-4; // font units: vertices closer than this are one graph vertex
const T_EPS = 1e-9;

// ------------------------------------------------------------ flattening

function flattenCubicTs(c, t0, t1, out, depth = 0) {
  const [p0, p1, p2, p3] = c;
  const d = sub(p3, p0);
  const l = len(d);
  const off = (p) => (l < EPS ? dist(p, p0) : Math.abs(cross(sub(p, p0), d)) / l);
  if (depth >= 10 || Math.max(off(p1), off(p2)) <= FLATNESS) { out.push(t1); return; }
  const [a, b] = splitCubic(c, 0.5);
  const tm = (t0 + t1) / 2;
  flattenCubicTs(a, t0, tm, out, depth + 1);
  flattenCubicTs(b, tm, t1, out, depth + 1);
}

/** A closed path as contour data: { path, segs, cubics, verts: [{ x, y, seg, t }] } (cyclic). */
function contourOf(path, index, operand) {
  const segs = segmentsOf(path);
  const cubics = segs.map((s) => segmentCubic(path, s));
  const verts = [];
  segs.forEach((seg, k) => {
    const c = cubics[k];
    verts.push({ x: c[0].x, y: c[0].y, seg: k, t: 0 });
    if (seg.type === 'line') return;
    const ts = [];
    flattenCubicTs(c, 0, 1, ts);
    ts.pop(); // t = 1 is the next segment's start
    for (const t of ts) { const p = cubicAt(c, t); verts.push({ x: p.x, y: p.y, seg: k, t }); }
  });
  return { path, index, operand, segs, cubics, verts };
}

function edgesOf(contour) {
  const { verts } = contour;
  const n = verts.length;
  return verts.map((a, i) => {
    const b = verts[(i + 1) % n];
    return { contour, i, a, b, seg: a.seg, t0: a.t, t1: b.seg === a.seg ? b.t : 1, splits: [] };
  });
}

// ------------------------------------------------------------ winding

function windingAt(p, edges) {
  let w = 0;
  for (const { a, b } of edges) {
    if (a.y <= p.y) {
      if (b.y > p.y && cross(sub(b, a), sub(p, a)) > 0) w++;
    } else if (b.y <= p.y && cross(sub(b, a), sub(p, a)) < 0) w--;
  }
  return w;
}

/**
 * The distance from p to the nearest edge that does not pass through it (within MERGE), when under `reach`.
 * @param {{ x: number, y: number }} p
 * @param {{ a: { x: number, y: number }, b: { x: number, y: number } }[]} edges
 * @param {number} reach
 */
function nearestEdge(p, edges, reach) {
  let best = reach;
  for (const { a, b } of edges) {
    if ((a.x > p.x + best && b.x > p.x + best) || (a.x < p.x - best && b.x < p.x - best) || (a.y > p.y + best && b.y > p.y + best) || (a.y < p.y - best && b.y < p.y - best)) continue;
    const ab = sub(b, a), l2 = dot(ab, ab);
    const t = l2 > 0 ? Math.min(1, Math.max(0, dot(sub(p, a), ab) / l2)) : 0;
    const d = dist(p, add(a, scale(ab, t)));
    if (d > MERGE && d < best) best = d;
  }
  return best;
}

const RULES = {
  union: (a, b) => a || b,
  intersection: (a, b) => a && b,
  difference: (a, b) => a && !b,
  xor: (a, b) => a !== b,
};

// ------------------------------------------------------------ crossings

/** Refine a crossing on the real curves by Newton steps on A(s) - B(u) = 0. */
function refine(ca, sa, cb, sb) {
  let s = sa, u = sb;
  for (let k = 0; k < 8; k++) {
    const f = sub(cubicAt(ca, s), cubicAt(cb, u));
    if (len(f) < 1e-9) break;
    const da = cubicDerivative(ca, s), db = cubicDerivative(cb, u);
    const det = -cross(da, db);
    if (Math.abs(det) < EPS) return null;
    // [da, -db] [ds, du]^T = -f
    const ds = (-f.x * -db.y - -db.x * -f.y) / det;
    const du = (da.x * -f.y - -f.x * da.y) / det;
    s += ds; u += du;
    if (s < -1e-6 || s > 1 + 1e-6 || u < -1e-6 || u > 1 + 1e-6) return null;
  }
  if (Math.abs(s - sa) > 0.05 || Math.abs(u - sb) > 0.05) return null;
  return { s: Math.min(1, Math.max(0, s)), u: Math.min(1, Math.max(0, u)) };
}

function srcT(e, f) { return e.t0 + (e.t1 - e.t0) * f; }

function addCrossing(e, fe, f, ff, junctions) {
  // fe, ff: fractions along edges e and f. Returns nothing; records splits.
  // Topology uses the polyline crossing (so splits and inside tests agree);
  // the source t values are refined on the real curves for the rebuilt
  // outline, but kept inside each edge's own t range so runs stay in order.
  let ta = srcT(e, fe), tb = srcT(f, ff);
  const p = lerp(e.a, e.b, fe);
  const ca = e.contour.cubics[e.seg], cb = f.contour.cubics[f.seg];
  const lineA = e.contour.segs[e.seg].type === 'line', lineB = f.contour.segs[f.seg].type === 'line';
  if (!(lineA && lineB)) {
    const r = refine(ca, ta, cb, tb);
    const clampTo = (t, g) => Math.min(Math.max(g.t0, g.t1), Math.max(Math.min(g.t0, g.t1), t));
    if (r) { ta = clampTo(r.s, e); tb = clampTo(r.u, f); }
  }
  const tagA = { contour: e.contour, seg: e.seg, t: ta };
  const tagB = { contour: f.contour, seg: f.seg, t: tb };
  if (fe > T_EPS && fe < 1 - T_EPS) e.splits.push({ f: fe, p, tag: tagA });
  if (ff > T_EPS && ff < 1 - T_EPS) f.splits.push({ f: ff, p, tag: tagB });
  junctions.push({ p, tags: [tagA, tagB] });
}

function adjacent(e, f) {
  if (e.contour !== f.contour) return false;
  const n = e.contour.verts.length;
  return (e.i + 1) % n === f.i || (f.i + 1) % n === e.i;
}

function findCrossings(edges) {
  const junctions = [];
  const items = edges.map((e) => ({
    e, xMin: Math.min(e.a.x, e.b.x), xMax: Math.max(e.a.x, e.b.x), yMin: Math.min(e.a.y, e.b.y), yMax: Math.max(e.a.y, e.b.y),
  }));
  items.sort((p, q) => p.xMin - q.xMin);
  const active = [];
  for (const it of items) {
    for (let k = active.length - 1; k >= 0; k--) if (active[k].xMax < it.xMin - MERGE) active.splice(k, 1);
    for (const o of active) {
      if (o.yMax < it.yMin - MERGE || it.yMax < o.yMin - MERGE) continue;
      intersectEdges(o.e, it.e, junctions);
    }
    active.push(it);
  }
  return junctions;
}

function intersectEdges(e, f, junctions) {
  if (adjacent(e, f)) return;
  const r = sub(e.b, e.a), s = sub(f.b, f.a), q = sub(f.a, e.a);
  const lr = len(r), ls = len(s);
  if (lr < EPS || ls < EPS) return;
  const den = cross(r, s);
  if (Math.abs(den) > 1e-9 * lr * ls) {
    const fe = cross(q, s) / den, ff = cross(q, r) / den;
    const te = 1e-9, ok = (x) => x >= -te && x <= 1 + te;
    if (!ok(fe) || !ok(ff)) return;
    const ce = Math.min(1, Math.max(0, fe)), cf = Math.min(1, Math.max(0, ff));
    const atEndE = ce <= T_EPS || ce >= 1 - T_EPS, atEndF = cf <= T_EPS || cf >= 1 - T_EPS;
    // Two polyline vertices that meet (not a real crossing of edges) are found
    // once, from the edges that start there, to avoid four copies.
    if (atEndE && atEndF && (ce > 0.5 || cf > 0.5)) return;
    addCrossing(e, ce, f, cf, junctions);
    return;
  }
  // Parallel: collinear overlap only.
  if (Math.abs(cross(q, r)) / lr > MERGE) return;
  const projE = (p) => dot(sub(p, e.a), r) / (lr * lr);
  const projF = (p) => dot(sub(p, f.a), s) / (ls * ls);
  for (const [p, fe] of [[f.a, projE(f.a)], [f.b, projE(f.b)]]) {
    if (fe > T_EPS && fe < 1 - T_EPS) {
      const ff = p === f.a ? 0 : 1;
      addCrossing(e, fe, f, ff, junctions);
    }
  }
  for (const [p, ff] of [[e.a, projF(e.a)], [e.b, projF(e.b)]]) {
    if (ff > T_EPS && ff < 1 - T_EPS) {
      const fe = p === e.a ? 0 : 1;
      addCrossing(e, fe, f, ff, junctions);
    }
  }
}

// ------------------------------------------------------------ vertex merging

function vertexIndex() {
  // Cells by column, then row: number keys, as a string key per probe made this the export's hottest
  // function (issue #190).
  /** @type {Map<number, Map<number, any[]>>} */
  const cells = new Map();
  const list = [];
  const SIZE = MERGE * 4;
  return {
    list,
    get(p) {
      const cx = Math.floor(p.x / SIZE), cy = Math.floor(p.y / SIZE);
      for (let dx = -1; dx <= 1; dx++) {
        const col = cells.get(cx + dx);
        if (!col) continue;
        for (let dy = -1; dy <= 1; dy++) {
          const cell = col.get(cy + dy);
          if (cell) for (const v of cell) if (dist(v, p) <= MERGE) return v;
        }
      }
      const v = { id: list.length, x: p.x, y: p.y, junction: false, tags: [] };
      list.push(v);
      let col = cells.get(cx);
      if (!col) cells.set(cx, (col = new Map()));
      let cell = col.get(cy);
      if (!cell) col.set(cy, (cell = []));
      cell.push(v);
      return v;
    },
  };
}

// ------------------------------------------------------------ the operation

/**
 * Boolean of two path sets under nonzero winding.
 *   subject, clip: model paths (open paths are ignored here; the caller keeps them)
 *   op: 'union' | 'intersection' | 'difference' | 'xor'
 * Returns { paths, source, changed } where source maps each output node id to
 * { node: id } or { junction: { a, ta, b, tb } } (segment ids and t values).
 */
export function booleanOp(subject, clip = [], op = 'union') {
  const rule = RULES[op];
  if (!rule) throw new Error(`Unknown boolean ${op}. Use union, intersection, difference or xor.`);
  const contours = [];
  for (const [paths, operand] of [[subject, 0], [clip, 1]]) {
    for (const path of paths) {
      if (!path.closed || !path.points.some((p) => p.kind === 'node')) continue;
      const c = contourOf(path, contours.length, operand);
      if (c.verts.length >= 2) contours.push(c);
    }
  }
  const edgeSets = contours.map(edgesOf);
  const all = edgeSets.flat();
  const opEdges = [all.filter((e) => e.contour.operand === 0), all.filter((e) => e.contour.operand === 1)];
  const junctions = findCrossings(all);

  // Graph vertices; junction vertices break runs.
  const V = vertexIndex();
  for (const j of junctions) { const v = V.get(j.p); v.junction = true; v.tags.push(...j.tags); }

  // Pieces per contour: polyline edges split at their crossings.
  const pieces = contours.map(() => []);
  edgeSets.forEach((edges, ci) => {
    for (const e of edges) {
      const pts = [{ f: 0, p: e.a, t: e.t0 }, ...e.splits.sort((x, y) => x.f - y.f).map((s) => ({ f: s.f, p: s.p, t: s.tag.t })), { f: 1, p: e.b, t: e.t1 }];
      for (let k = 0; k < pts.length - 1; k++) {
        const from = V.get(pts[k].p), to = V.get(pts[k + 1].p);
        if (from === to) continue;
        pieces[ci].push({ contour: contours[ci], from, to, seg: e.seg, t0: pts[k].t, t1: pts[k + 1].t });
      }
    }
  });

  // The ends of a piece two contours share (or one contour runs twice) are junctions too: where outlines meet only
  // at vertices and their edges there are collinear (a square and a wider rectangle with nodes on its corners), no
  // edge crosses another, and without the break a run half on the shared edge is judged by that half and dropped.
  /** @type {Map<string, number>} */
  const spans = new Map();
  /** @param {{ from: { id: number }, to: { id: number } }} pc */
  const spanOf = (pc) => (pc.from.id < pc.to.id ? `${pc.from.id}-${pc.to.id}` : `${pc.to.id}-${pc.from.id}`);
  /** @type {any[][]} */
  const allPieces = pieces;
  for (const list of allPieces) for (const pc of list) spans.set(spanOf(pc), (spans.get(spanOf(pc)) ?? 0) + 1);
  for (const list of allPieces) for (const pc of list) if ((spans.get(spanOf(pc)) ?? 0) > 1) { pc.from.junction = true; pc.to.junction = true; }

  // Runs between junction vertices, classified by a sample beside one piece.
  const kept = [];
  let crossed = false;
  pieces.forEach((list, ci) => {
    if (!list.length) return;
    let start = list.findIndex((pc) => pc.from.junction);
    if (start > 0) crossed = true;
    if (start < 0) start = 0; else crossed = true;
    const runs = [];
    let run = [];
    for (let k = 0; k < list.length; k++) {
      const pc = list[(start + k) % list.length];
      if (pc.from.junction && run.length) { runs.push(run); run = []; }
      run.push(pc);
    }
    if (run.length) runs.push(run);
    for (const r of runs) {
      const pc = r.reduce((best, x) => (dist(x.from, x.to) > dist(best.from, best.to) ? x : best), r[Math.floor(r.length / 2)]);
      const d = sub(pc.to, pc.from), l = len(d);
      const n = { x: -d.y / l, y: d.x / l };
      const m = lerp(pc.from, pc.to, 0.5);
      // The samples stay nearer than any other edge, so each lands in the face beside the piece: a sliver thinner
      // than 0.01 (two outlines that cross within the flattening tolerance) once had its sides judged across it, and
      // the kept pieces no longer closed into loops (PR 453).
      const delta = Math.min(0.01, l * 0.25, nearestEdge(m, all, 0.02) / 2);
      const L = add(m, scale(n, delta)), R = add(m, scale(n, -delta));
      const inside = (p) => rule(windingAt(p, opEdges[0]) !== 0, windingAt(p, opEdges[1]) !== 0);
      const inL = inside(L), inR = inside(R);
      if (inL === inR) continue;
      if (inL) kept.push(...r);
      else for (const x of [...r].reverse()) kept.push({ ...x, from: x.to, to: x.from, t0: x.t1, t1: x.t0 });
    }
  });
  void crossed;

  // Drop duplicate pieces (shared edges of coincident outlines).
  const seen = new Set();
  const directed = [];
  for (const pc of kept) {
    const k = `${pc.from.id}>${pc.to.id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    directed.push(pc);
  }

  // Trace loops.
  const outs = new Map();
  for (const pc of directed) { if (!outs.has(pc.from.id)) outs.set(pc.from.id, []); outs.get(pc.from.id).push(pc); }
  const used = new Set();
  const loops = [];
  for (const first of directed) {
    if (used.has(first)) continue;
    const loop = [];
    let pc = first;
    while (pc && !used.has(pc)) {
      used.add(pc);
      loop.push(pc);
      if (pc.to === first.from) break;
      const cands = (outs.get(pc.to.id) ?? []).filter((x) => !used.has(x));
      if (cands.length <= 1) { pc = cands[0]; continue; }
      const din = sub(pc.to, pc.from);
      pc = cands.reduce((best, x) => (signedTurn(din, sub(x.to, x.from)) > signedTurn(din, sub(best.to, best.from)) ? x : best));
    }
    if (loop.length >= 2 && loop[loop.length - 1].to === loop[0].from) loops.push(loop);
  }

  return rebuild(loops, contours);
}

// ------------------------------------------------------------ rebuilding curves

function subCubic(c, a, b) {
  const lo = Math.min(a, b), hi = Math.max(a, b);
  let part = c;
  if (hi < 1 - T_EPS) part = splitCubic(part, hi)[0];
  if (lo > T_EPS) part = splitCubic(part, lo / (hi < 1 - T_EPS ? hi : 1))[1];
  return a <= b ? part : [part[3], part[2], part[1], part[0]];
}

function rebuild(loops, contours) {
  const source = new Map();
  const out = [];
  const usedIds = new Set();
  const usedPathIds = new Set();
  const junctionGroups = new Map();

  const built = loops.map((loop) => {
    // Merge pieces that continue along one source segment.
    const runs = [];
    for (const pc of loop) {
      const last = runs[runs.length - 1];
      if (last && last.contour === pc.contour && last.seg === pc.seg && Math.abs(last.t1 - pc.t0) < 1e-7 && (last.t1 - last.t0) * (pc.t1 - pc.t0) >= 0) {
        last.t1 = pc.t1; last.to = pc.to;
      } else runs.push({ ...pc });
    }
    if (runs.length > 1) {
      const a = runs[runs.length - 1], b = runs[0];
      if (a.contour === b.contour && a.seg === b.seg && Math.abs(a.t1 - b.t0) < 1e-7 && (a.t1 - a.t0) * (b.t1 - b.t0) >= 0) {
        b.t0 = a.t0; b.from = a.from;
        runs.pop();
      }
    }
    return runs;
  });

  const nodeAt = (prev, next) => {
    // The node between run `prev` (ending) and run `next` (starting).
    const c = next.contour, seg = c.segs[next.seg];
    const pc = prev.contour, pseg = pc.segs[prev.seg];
    const P = c.path.points, PP = pc.path.points;
    let orig = null;
    if (next.t0 <= T_EPS) orig = { contour: c, point: P[seg.start] };
    else if (next.t0 >= 1 - T_EPS) orig = { contour: c, point: P[seg.end] };
    else if (prev.t1 >= 1 - T_EPS) orig = { contour: pc, point: PP[pseg.end] };
    else if (prev.t1 <= T_EPS) orig = { contour: pc, point: PP[pseg.start] };
    if (orig && !usedIds.has(orig.point.id)) {
      usedIds.add(orig.point.id);
      // Keep the node type only when both sides are the node's own segments.
      const sameSides = prev.contour === next.contour && prev.contour === orig.contour;
      return { id: orig.point.id, x: orig.point.x, y: orig.point.y, kind: 'node', nodeType: sameSides ? orig.point.nodeType : 'corner', _src: { node: orig.point.id } };
    }
    const sa = pc.path.points[pseg.end].id.slice(1), sb = c.path.points[seg.end].id.slice(1);
    const p = cubicAt(c.cubics[next.seg], next.t0);
    const swap = sb < sa;
    const junction = swap
      ? { a: 's' + sb, ta: next.t0, b: 's' + sa, tb: prev.t1 }
      : { a: 's' + sa, ta: prev.t1, b: 's' + sb, tb: next.t0 };
    const base = `nx${swap ? sb : sa}x${swap ? sa : sb}`;
    const node = { id: base, x: p.x, y: p.y, kind: 'node', nodeType: 'corner', _src: { junction } };
    if (!junctionGroups.has(base)) junctionGroups.set(base, []);
    junctionGroups.get(base).push(node);
    return node;
  };

  for (const runs of built) {
    if (!runs.length) continue;
    const nodes = runs.map((r, k) => nodeAt(runs[(k - 1 + runs.length) % runs.length], r));
    out.push({ runs, nodes });
  }

  // Junction ids: one crossing keeps the base id; repeats get _1, _2 in order of t on the first segment.
  for (const [base, list] of junctionGroups) {
    list.sort((p, q) => p._src.junction.ta - q._src.junction.ta);
    list.forEach((node, k) => { node.id = k === 0 ? base : `${base}_${k}`; });
  }

  // Order loops deterministically and build paths.
  const rank = (o) => {
    let best = [Infinity, Infinity];
    o.runs.forEach((r) => { const v = [r.contour.index, r.seg]; if (v[0] < best[0] || (v[0] === best[0] && v[1] < best[1])) best = v; });
    return best;
  };
  out.sort((p, q) => { const a = rank(p), b = rank(q); return a[0] - b[0] || a[1] - b[1]; });

  const paths = [];
  let fresh = 0;
  for (const { runs, nodes } of out) {
    const pathContour = runs.reduce((m, r) => (r.contour.index < m.index ? r.contour : m), runs[0].contour);
    let id = pathContour.path.id;
    if (usedPathIds.has(id)) { do id = `px${++fresh}`; while (usedPathIds.has(id)); }
    usedPathIds.add(id);
    const points = [];
    runs.forEach((r, k) => {
      const start = nodes[k], end = nodes[(k + 1) % nodes.length];
      const c = r.contour, seg = c.segs[r.seg];
      if (seg.type !== 'line') {
        const cub = subCubic(c.cubics[r.seg], r.t0, r.t1);
        const P = c.path.points;
        const full = Math.abs(r.t0) < T_EPS && Math.abs(r.t1 - 1) < T_EPS;
        const fullRev = Math.abs(r.t0 - 1) < T_EPS && Math.abs(r.t1) < T_EPS;
        let ids;
        if (full && seg.handles.length === 2) ids = [P[seg.handles[0]].id, P[seg.handles[1]].id];
        else if (fullRev && seg.handles.length === 2) ids = [P[seg.handles[1]].id, P[seg.handles[0]].id];
        else ids = [`hx${end.id.slice(1)}a`, `hx${end.id.slice(1)}b`];
        points.push({ id: ids[0], x: cub[1].x, y: cub[1].y, kind: 'handle' }, { id: ids[1], x: cub[2].x, y: cub[2].y, kind: 'handle' });
      }
      points.push(end);
      void start;
    });
    // Start at the source path's start node when it survives, else at the lowest-ranked node.
    const startId = pathContour.path.points.find((p) => p.kind === 'node')?.id;
    let s = points.findIndex((p) => p.id === startId);
    if (s < 0) s = points.findIndex((p) => p.kind === 'node' && !p.id.startsWith('nx'));
    if (s < 0) s = points.findIndex((p) => p.kind === 'node');
    const ordered = points.slice(s).concat(points.slice(0, s));
    for (const p of ordered) if (p._src) { source.set(p.id, p._src); delete p._src; }
    paths.push({ id, closed: true, points: ordered });
  }

  const changed = !samePaths(paths, contours.map((c) => c.path));
  return { paths, source, changed };
}

function samePaths(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const p = a[i], q = b.find((x) => x.id === p.id);
    if (!q || q.points.length !== p.points.length) return false;
    for (let k = 0; k < p.points.length; k++) {
      const u = p.points[k], v = q.points[k];
      if (u.id !== v.id || Math.abs(u.x - v.x) > 1e-6 || Math.abs(u.y - v.y) > 1e-6) return false;
    }
  }
  return true;
}
