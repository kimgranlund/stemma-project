// Whether a trimmed stroke plan, or one with freed ends, may be kept: what its outline must hold against the untrimmed one, and against the region
// its skeleton sweeps, in every master (strokePlan in stroke.js, which plans the trims; docs/design/glyph-creation.md,
// decisions of 17 and 18 December 2026).
//
//   curvesHold(outlines)      every new curve keeps its handles off their nodes and in their triangle once rounded
//   areasHold(outlines)       no contour that enclosed area loses it once rounded
//   trimsHold(segs, …)        the outline strays no further from the swept region than the untrimmed one
//   freedHolds(masters)       a closed stroke's freed ends win ink back and lose none, in every master
//   strokeRegion, byCell      that region, and a lookup by cell; INK_SLACK: how far from it counts as near. stroke.js
//                             reads these for its own cuts (cutInside)

import { add, sub, scale, dot, dist, cubicAt, cubicDerivative, snap, roundsClean, cubicSignedArea } from './geometry.js';
import { ZERO_AREA } from './model.js';

/** @import { Vec } from './types.js' */
/** @import { SkeletonSegment, OutlinePoint, Outline, StrokePlan } from './stroke.js' */

/** @param {number} x @param {number} y @returns {Vec} */
const P = (x, y) => ({ x, y });

/** Units: how far outside the stroke a point the cut-away part of a side encloses may lie (cutInside), and how much further from the swept region a trimmed outline may stray than the untrimmed one (trimsHold). */
export const INK_SLACK = 0.5;

/** The region a stroke's skeleton sweeps (strokeRegion): discs along its skeleton and at its nodes, and whether a point lies in the normals of the segments. @typedef {{ ink: { p: Vec, h: number }[], has: (q: Vec) => boolean }} StrokeRegion */

/**
 * Items sorted into square cells, so a point's test reads only the items whose box [x0, y0, x1, y1] reaches its cell: the
 * same answer as testing every item, where most lie far from the point. A cell is a sixteenth of the widest box across, so
 * each item sits in a few hundred cells at most.
 * @template T @param {T[]} items @param {(item: T) => number[]} box @returns {(q: Vec) => T[]}
 */
export function byCell(items, box) {
  const boxes = items.map(box), side = Math.max(4, ...boxes.map(([x0, y0, x1, y1]) => Math.max(x1 - x0, y1 - y0) / 16));
  /** @type {Map<number, T[]>} */
  const cells = new Map(), key = (/** @type {number} */ cx, /** @type {number} */ cy) => (cx + 1e6) * 4e6 + cy + 1e6;
  items.forEach((item, i) => {
    const [x0, y0, x1, y1] = boxes[i].map((v) => Math.floor(v / side));
    for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) { const k = key(cx, cy), cell = cells.get(k); if (cell) cell.push(item); else cells.set(k, [item]); }
  });
  return (q) => cells.get(key(Math.floor(q.x / side), Math.floor(q.y / side))) ?? [];
}

/**
 * The region a stroke's skeleton sweeps: the normals c(t) ± h(t)·n(t) of each segment, and a disc at each node. A point is
 * in a segment's part of it where it lies within h of the skeleton point it is square to, found between samples.
 * @param {SkeletonSegment[]} segs @param {number[]} half
 * @returns {StrokeRegion}
 */
export function strokeRegion(segs, half) {
  const samples = segs.map((seg) => Array.from({ length: 33 }, (_, i) => ({ p: cubicAt(seg.c, i / 32), d: cubicDerivative(seg.c, i / 32), h: half[seg.a] + ((half[seg.b] - half[seg.a]) * i) / 32 })));
  /** @type {((q: Vec) => { a: typeof samples[0][0], b: typeof samples[0][0] }[]) | undefined} */
  let legs;
  return {
    ink: [...samples.flat(), ...segs.flatMap((seg) => [{ p: seg.c[0], h: half[seg.a] }, { p: seg.c[3], h: half[seg.b] }])],
    // Only the legs whose box, widened by their half-widths, holds q can hold it: the point square to q lies on the leg,
    // within h of q.
    has: (q) => (legs ??= byCell(samples.flatMap((ss) => ss.slice(1).map((a, i) => ({ a, b: ss[i] }))), ({ a, b }) => { const h = Math.max(a.h, b.h); return [Math.min(a.p.x, b.p.x) - h, Math.min(a.p.y, b.p.y) - h, Math.max(a.p.x, b.p.x) + h, Math.max(a.p.y, b.p.y) + h]; }))(q).some(({ a, b }) => {
      const fa = (q.x - a.p.x) * a.d.x + (q.y - a.p.y) * a.d.y, fb = (q.x - b.p.x) * b.d.x + (q.y - b.p.y) * b.d.y;
      if ((fa > 0) === (fb > 0)) return false;
      const f = fb / (fb - fa);
      return Math.hypot(q.x - (b.p.x + (a.p.x - b.p.x) * f), q.y - (b.p.y + (a.p.y - b.p.y) * f)) <= b.h + (a.h - b.h) * f;
    }),
  };
}

/**
 * A contour's curves in order, each as its points: a line's two, a cubic's four.
 * @param {{ points: OutlinePoint[] }} path @returns {OutlinePoint[][]}
 */
function contourCurves({ points }) {
  const n = points.length, out = [];
  let j = points.findIndex((q) => q[2] !== 'o');
  for (let c = 0; c < n;) {
    const k = points[(j + 1) % n][2] === 'o' ? 3 : 1;
    out.push(Array.from({ length: k + 1 }, (_, i) => points[(j + i) % n]));
    j += k; c += k;
  }
  return out;
}

/** A curve of an outline as a key, by its points (a line's two, a cubic's four). @param {OutlinePoint[]} pts */
const curveKey = (pts) => pts.map((q) => `${q[0]},${q[1]}`).join(' ');

/**
 * Whether every curve a trimmed plan draws that the untrimmed one does not keeps its handles off their nodes and inside
 * their triangle once rounded (roundsClean). planTrims holds each trimmed piece to the grid as partCubic draws it, but
 * expandStroke then moves a merge's node to the middle, gives two curves the mean of their tangents, and refits a piece
 * onto a level or plumb extreme (moveOntoExtremes), so the drawn piece can differ: a figure-eight's trimmed side rounded a
 * handle onto its node in Bold (closed fuzz, seed 2, figure-eight 123; #488, the open item Fable's third plan review left as note 6).
 * @param {[Outline, Outline]} outlines the untrimmed and the trimmed plan, drawn
 */
export function curvesHold([untrimmed, trimmed]) {
  const had = new Set(untrimmed.flatMap(contourCurves).map(curveKey));
  return trimmed.flatMap(contourCurves).every((pts) => pts.length !== 4 || had.has(curveKey(pts)) || roundsClean(pts.map(([x, y]) => P(x, y))));
}

/**
 * Whether every contour of a trimmed plan's outline still encloses area once rounded to the grid, where the untrimmed one's
 * does: a fold trimmed on a round whose half-width is just under its short radius left a counter a fraction of a unit wide,
 * which rounding flattened (zeroArea, an oval 315 by 156.58 at 156; #488, an open item of Fable's third plan review). The
 * threshold is check's own (ZERO_AREA in src/core/model.js), so a refusal here is exactly a zeroArea finding avoided.
 * @param {[Outline, Outline]} outlines the untrimmed and the trimmed plan, drawn
 */
export function areasHold([untrimmed, trimmed]) {
  const area = (/** @type {{ points: OutlinePoint[] }} */ path) => contourCurves(path).reduce((sum, c) => {
    const q = c.map(([x, y]) => snap(P(x, y)));
    return sum + cubicSignedArea(q.length === 2 ? [q[0], q[0], q[1], q[1]] : q);
  }, 0);
  const was = untrimmed.map(area), now = trimmed.map(area);
  return now.every((a, i) => Math.abs(a) > ZERO_AREA || Math.abs(was[i] ?? 0) <= ZERO_AREA);
}

/**
 * The box of the curves one outline has and the other lacks, each curve by its points (a line by its two, a cubic by its
 * four): null where every curve is in both. The curves the two have in common cancel, so what is left is closed loops
 * (each outline's curves close up, so their difference does too), and the two outlines wind alike at every point outside
 * the box of those loops' points, which holds each curve (a cubic lies inside its control points' hull).
 * @param {{ points: OutlinePoint[] }[]} a @param {{ points: OutlinePoint[] }[]} b
 * @returns {{ x0: number, y0: number, x1: number, y1: number } | null}
 */
function changedBox(a, b) {
  const curvesOf = (/** @type {{ points: OutlinePoint[] }[]} */ paths) => paths.flatMap(contourCurves);
  /** @type {Map<string, { pts: OutlinePoint[], n: number }>} */
  const tally = new Map();
  for (const [paths, by] of /** @type {[{ points: OutlinePoint[] }[], number][]} */ ([[a, 1], [b, -1]])) {
    for (const pts of curvesOf(paths)) {
      const key = curveKey(pts);
      const t = tally.get(key) ?? { pts, n: 0 };
      t.n += by; tally.set(key, t);
    }
  }
  const odd = [...tally.values()].filter((t) => t.n !== 0).flatMap((t) => t.pts);
  if (!odd.length) return null;
  const xs = odd.map((q) => q[0]), ys = odd.map((q) => q[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/** How deep a trim on a closed stroke may get a cell wrong, in units, at least: the measure's own grid and 24-leg curves put
 * a sound trim's corner up to 1.73 units off in the fuzz (round 167), and the trims that cut real ink on stars were 2 to
 * 28 deep. Above this floor the depth grows with the stroke (CUT_DEPTH_SHARE), so the same shape is not refused more as it grows. */
const CUT_DEPTH = 2;
/** The depth a closed trim may get a cell wrong, as a share of the master's largest half-width (#543). 0.05 is the largest
 * share tried with which no stroke of the closed fuzz's seed 1 lost ink at 1×, 2× or 4×; 0.065 already let a star and a
 * blob lose ink at 4×. Seeds 2 and 3 and 600 stars flag a few strokes whose extra ink falls further than their missing
 * ink rises (docs/design/glyph-creation.md, 18 December 2026). */
const CUT_DEPTH_SHARE = 0.05;
/** trimsHold's grid cells in blocks this many units square at first, halved down to SMALL_BLOCK (mostWrong). */
const BLOCK = 32;
const SMALL_BLOCK = 4;
/**
 * The most any cell is wrong (0 with none), each by its own distance (fs[cell.by]), which moves at most a unit per unit (a
 * distance to a set, or one less a constant): a block of side s whose middle is at v holds no cell past v + s·√2/2. Blocks
 * are taken from the highest such bound down, each split in four until it is SMALL_BLOCK units, whose cells are measured,
 * and the search stops once the highest bound left is no more than the worst found. The same answer as measuring every
 * cell, from a fraction of the distances where the cells run to thousands (a wide figure-eight's folds, a 12-node star).
 * Exported for its test (test/trimHolds.test.js), which holds the bound against a plain maximum.
 * @param {{ q: Vec, by: number }[]} cells @param {((q: Vec) => number)[]} fs
 */
export function mostWrong(cells, fs) {
  /** @typedef {{ bound: number, x: number, y: number, size: number, by: number, cells: typeof cells }} Block */
  /** @type {Block[]} a max-heap by bound */
  const heap = [];
  const push = (/** @type {Block} */ b) => {
    heap.push(b);
    for (let i = heap.length - 1; i > 0;) { const up = (i - 1) >> 1; if (heap[up].bound >= heap[i].bound) break; [heap[up], heap[i]] = [heap[i], heap[up]]; i = up; }
  };
  const pop = () => {
    const top = heap[0], end = /** @type {Block} */ (heap.pop());
    if (heap.length) {
      heap[0] = end;
      for (let i = 0; ;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < heap.length && heap[l].bound > heap[m].bound) m = l;
        if (r < heap.length && heap[r].bound > heap[m].bound) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]]; i = m;
      }
    }
    return top;
  };
  /** The blocks of side size holding these cells, each with its bound. @param {typeof cells} list @param {number} size */
  const blocksOf = (list, size) => {
    /** @type {Map<string, Block>} */
    const out = new Map();
    for (const cell of list) {
      const bx = Math.floor(cell.q.x / size), by = Math.floor(cell.q.y / size), key = `${bx},${by},${cell.by}`;
      let b = out.get(key);
      if (!b) { b = { bound: fs[cell.by](P((bx + 0.5) * size, (by + 0.5) * size)) + (size * Math.SQRT2) / 2 + 0.01, x: bx, y: by, size, by: cell.by, cells: [] }; out.set(key, b); }
      b.cells.push(cell);
    }
    for (const b of out.values()) push(b);
  };
  blocksOf(cells, BLOCK);
  let worst = 0;
  while (heap.length && heap[0].bound > worst) {
    const b = pop();
    if (b.size > SMALL_BLOCK && b.cells.length > 4) blocksOf(b.cells, b.size / 2);
    else for (const { q, by } of b.cells) worst = Math.max(worst, fs[by](q));
  }
  return worst;
}

/**
 * Whether a trimmed plan draws a stroke no further from the region its skeleton sweeps than the untrimmed plan, by
 * more than INK_SLACK (inkWrong).
 * @param {SkeletonSegment[]} segs the skeleton's segments @param {boolean} closed whether the skeleton is closed
 * @param {number[]} widths @param {StrokePlan['caps']} planCaps
 * @param {[Outline, Outline]} outlines the untrimmed and the trimmed plan, drawn
 */
export function trimsHold(segs, closed, widths, planCaps, outlines) {
  const wrong = inkWrong(segs, closed, widths, planCaps, outlines);
  if (!wrong) return true;
  const trimmedWrong = wrong.depth(1);
  // A closed stroke's untrimmed outline can be wrong deep in its loops all round (a 12-node star), so the worst against the
  // worst would let a trim cut real ink anywhere as deep; there no cell the trim gets wrong may be deeper than its cut depth.
  if (closed && trimmedWrong > cutDepth(widths)) return false;
  return trimmedWrong <= wrong.depth(0) + INK_SLACK;
}

/** How deep a trim on a closed stroke may get a cell wrong (CUT_DEPTH, CUT_DEPTH_SHARE). @param {number[]} widths */
const cutDepth = (widths) => Math.max(CUT_DEPTH, (CUT_DEPTH_SHARE * Math.max(...widths)) / 2);

/**
 * Whether freeing a closed stroke's folded ends (strokePlan) wins ink back: in every master the freed outline gets no more
 * cells wrong than the one before it and none deeper than a trim may, and in some master it gets fewer wrong where the
 * one before was wrong deeper than CUT_DEPTH. Without the gain a fold that cost no ink was redrawn for nothing, and on a gain
 * of a cell or two the plan depended on the node the skeleton starts at (#538).
 * @param {{ segs: SkeletonSegment[], widths: number[], drawn: [Outline, Outline] }[]} masters each with its outline before and after
 */
export function freedHolds(masters) {
  let gains = false;
  for (const { segs, widths, drawn } of masters) {
    const wrong = inkWrong(segs, true, widths, null, drawn);
    if (!wrong) continue;
    if (wrong.cells[1] > wrong.cells[0] || wrong.depth(1) > cutDepth(widths)) return false;
    gains ||= wrong.cells[1] < wrong.cells[0] && wrong.depth(0) > CUT_DEPTH;
  }
  return gains;
}

/**
 * Where two outlines of one stroke fill differently, which is wrong and by how much: on a one-unit grid, where the two outlines fill differently (nonzero), the one that disagrees with
 * the region is wrong there by its distance to the region (ink on paper) or to its own edges (paper in the stroke). The
 * region is the normals c(t) ± h(t)·n(t) and a disc at each inner node, at every node of a closed stroke, and at each end
 * with a round cap. A cut that
 * passes every other test can still leave paper inside the stroke where the outline's overlaps cancel, or fill it where a
 * trimmed piece strays (Fable's hook fuzz, 17 December 2026).
 * @param {SkeletonSegment[]} segs the skeleton's segments @param {boolean} closed whether the skeleton is closed
 * @param {number[]} widths @param {StrokePlan['caps']} planCaps
 * @param {[Outline, Outline]} outlines the outline before and after
 * @returns {{ cells: [number, number], depth: (o: 0 | 1) => number } | null} the cells each gets wrong and its worst, or null where the two are the same
 */
function inkWrong(segs, closed, widths, planCaps, outlines) {
  const half = widths.map((w) => w / 2), region = strokeRegion(segs, half);
  const caps = planCaps ?? ['butt', 'butt'];
  const discs = segs.flatMap((seg, k) => [...(k > 0 || caps[0] === 'round' || closed ? [{ p: seg.c[0], h: half[seg.a] }] : []), ...(k === segs.length - 1 && caps[1] === 'round' ? [{ p: seg.c[3], h: half[seg.b] }] : [])]);
  // Within three quarters of a unit of the region counts as in it, as on the grid's own scale (the review's measure).
  const near = [...segs.flatMap((seg) => Array.from({ length: 65 }, (_, i) => ({ p: cubicAt(seg.c, i / 64), h: half[seg.a] + ((half[seg.b] - half[seg.a]) * i) / 64 }))), ...discs];
  // Only the discs and near samples whose box holds a point can hold it (byCell); the same answer as testing every one.
  const discAt = byCell(discs, (d) => [d.p.x - d.h, d.p.y - d.h, d.p.x + d.h, d.p.y + d.h]);
  const nearAt = byCell(near, ({ p, h }) => [p.x - h - 0.75, p.y - h - 0.75, p.x + h + 0.75, p.y + h + 0.75]);
  /** Whether a point lies in the stroke. @param {Vec} q */
  const inStroke = (q) => discAt(q).some((d) => dist(q, d.p) <= d.h) || region.has(q) || nearAt(q).some(({ p, h }) => dist(q, p) <= h + 0.75);
  /** An outline's edges, its curves cut into 24 legs each. @param {{ points: OutlinePoint[] }[]} paths */
  const edgesOf = (paths) => paths.flatMap((path) => {
    const poly = contourCurves(path).flatMap((c) => {
      const q = c.map(([x, y]) => P(x, y));
      return q.length === 4 ? Array.from({ length: 24 }, (_, i) => cubicAt(q, i / 24)) : [q[0]];
    });
    return poly.map((a, i) => [a, poly[(i + 1) % poly.length]]);
  });
  const E = outlines.map(edgesOf);
  const changed = changedBox(outlines[0], outlines[1]);
  if (!changed) return null;
  const toEdges = (/** @type {Vec[][]} */ es, /** @type {Vec} */ q) => Math.min(...es.map(([a, b]) => { const v = sub(b, a), l = dot(v, v), t = l ? Math.max(0, Math.min(1, dot(sub(q, a), v) / l)) : 0; return dist(q, add(a, scale(v, t))); }));
  const toInk = (/** @type {Vec} */ q) => Math.max(0, Math.min(...near.map(({ p, h }) => dist(q, p) - h)));
  const ys = E.flat().map(([a]) => a.y);
  /** Where each outline is the wrong one: the cell, and how it is measured there (0: to the ink, 1: to its own edges). @type {{ q: Vec, by: number }[][]} */
  const wrongAt = [[], []];
  // The two fills can differ only inside the box of the curves one outline has and the other lacks (changedBox), so only
  // rows and cells there are stepped, on the same grid as the whole outline's; edges that miss the box's rows cross none.
  const y0 = Math.floor(Math.min(...ys)) + 0.37, yTop = Math.max(...ys);
  const crossing = E.map((es) => es.filter(([a, b]) => Math.max(a.y, b.y) >= changed.y0 && Math.min(a.y, b.y) <= changed.y1));
  for (let y = y0 + Math.max(0, Math.ceil(changed.y0 - y0)); y < yTop && y <= changed.y1; y += 1) {
    // Each outline's crossings of this row, by x, with the winding each adds.
    const rows = crossing.map((es) => es.flatMap(([a, b]) => ((a.y <= y) !== (b.y <= y) ? [{ x: a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y), w: b.y > a.y ? 1 : -1 }] : [])).sort((p, q) => p.x - q.x));
    if (!rows[0].length && !rows[1].length) continue;
    const from = Math.floor(Math.min(rows[0][0]?.x ?? Infinity, rows[1][0]?.x ?? Infinity)) + 0.41, to = Math.min(changed.x1 + 1, Math.max(rows[0].at(-1)?.x ?? -Infinity, rows[1].at(-1)?.x ?? -Infinity));
    const start = from + Math.max(0, Math.ceil(changed.x0 - from));
    // A cell's winding counts the crossings left of it, so between two crossings in a row both fills hold: only the spans
    // where they differ are stepped, cell by cell, the same cells as stepping the whole row.
    const hits = [...rows[0].map((h) => ({ ...h, o: 0 })), ...rows[1].map((h) => ({ ...h, o: 1 }))].sort((p, q) => p.x - q.x);
    const w = [0, 0];
    for (let k = 0; k < hits.length; k++) {
      w[hits[k].o] += hits[k].w;
      if ((w[0] !== 0) === (w[1] !== 0)) continue;
      const lo = hits[k].x, hi = Math.min(hits[k + 1]?.x ?? Infinity, to);
      for (let x = Math.max(start, from + Math.floor(lo - from)); x <= hi && x < to; x += 1) {
        if (x <= lo) continue;
        const q = P(x, y), wrong = (w[0] !== 0) === inStroke(q) ? 1 : 0;
        wrongAt[wrong].push({ q, by: w[wrong] !== 0 ? 0 : 1 });
      }
    }
  }
  const by = (/** @type {number} */ o) => [toInk, (/** @type {Vec} */ q) => toEdges(E[o], q)];
  return { cells: [wrongAt[0].length, wrongAt[1].length], depth: (o) => mostWrong(wrongAt[o], by(o)) };
}
