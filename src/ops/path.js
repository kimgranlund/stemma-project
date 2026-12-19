// path namespace: openPathAtNode, connectEnds, closePath, setStartNode, reversePath, setPathOrder,
// correctDirection, addExtremes, tidyPaths, addPath, addPathPoints, deletePath,
// transformPoints, offsetPaths, splitCorner, joinCorner, renamePoints, setLayerFrom

import { S } from '../core/schema.js';
import {
  findPoint, findPath, segmentsOf, segmentCubic, segmentById, segIdFor, pathRoles, pathDirection,
  makePath, newId, normalizeStart, segmentsAtNode, pathCubics, clone, layerBounds, masterById,
} from '../core/model.js';
import { dist, sub, add, scale, norm, cross, signedTurn, cubicAt, cubicExtrema, reversedPoints, lineIntersection, lineNearest, windingNumber, handlesInTriangle, interiorExtrema, extremumSide, insideMargin, splitCubic, splitSound, snap, CORNER_TOLERANCE, roundingTurn } from '../core/geometry.js';
import { mustPoint, mustPoints, mustPaths, mustSegment } from './util.js';
import { replaceBetween, splitSegmentAt } from '../core/pathEdit.js';
import { pointsFor } from './shape.js';

/** @import { Cubic, Font, Layer, NodeType, OpContext, Path, Point, Segment, Vec } from '../core/types.js' */
/** @import { Registry } from '../core/registry.js' */

/**
 * A 32-bit FNV-1a hash of a string, as base-36 text.
 * @param {string} text
 */
function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36);
}

/** How far a piece may move when addExtremes shortens its handles: half a unit, as far as rounding already moves it (#462). */
const SPLIT_SLACK = 0.5;

/**
 * One piece addExtremes split off, with its handles kept in their triangle once rounded to the unit grid (#339), as a
 * cubic: the cut piece, or the piece itself where no cut applies. Only a piece whose exact handles lie inside their
 * triangle is cut, and only its handle lengths change, so its tangents, node types and node count stay as they are and
 * every master keeps the same structure. The cut is kept only if it stays within SPLIT_SLACK of the exact piece;
 * otherwise the exact split stays, so the op keeps its shape. Pure, so addExtremes' plan tests the pieces run leaves (#483).
 * @param {Cubic} c
 * @returns {Cubic}
 */
function trianglePiece(c) {
  const [p0, p1, p2, p3] = c;
  const a = dist(p0, p1), b = dist(p3, p2);
  if (a < 1e-9 || b < 1e-9) return c;
  const d0 = scale(sub(p1, p0), 1 / a), d1 = scale(sub(p2, p3), 1 / b);
  const hit = lineIntersection(p0, d0, p3, d1);
  // An S-curve or parallel handles have no triangle; a handle already past the crossing is the curve's own shape.
  if (!hit || hit.s <= 0 || hit.u <= 0 || hit.s < a || hit.u < b) return c;
  const k = handlesInTriangle(p0, d0, a, p3, d1, b);
  if (!k.clamped) return c;
  /** @type {Cubic} */
  const cut = [p0, add(p0, scale(d0, k.a)), add(p3, scale(d1, k.b)), p3];
  return pieceDistance(c, cut) > SPLIT_SLACK ? c : cut;
}

/**
 * Put one split-off piece's handles where trianglePiece says.
 * @param {{ path: Path, seg: Segment }} hit
 */
function keepSplitInTriangle({ path, seg }) {
  if (seg.type !== 'cubic') return;
  const c = segmentCubic(path, seg);
  const cut = trianglePiece(c);
  if (cut === c) return;
  const h0 = path.points[seg.handles[0]], h1 = path.points[seg.handles[1]];
  Object.assign(h0, { x: cut[1].x, y: cut[1].y });
  Object.assign(h1, { x: cut[2].x, y: cut[2].y });
}

/**
 * How near, in units, a split addExtremes reconciles across masters may come to a segment's end node or to another split
 * in the same segment (#483). Fable's probe (17 December 2026): a split 1, 2 or 3 units from a node left a handle on its
 * node once rounded in 40, 27 and 1 of 40 grid placements, and 0 at 4. At most 4 (the cap fixed before tuning).
 */
const SPLIT_ROOM = 3;

/** The order a key is dropped in when two reconciled splits crowd. */
const KEY_ORDER = ['xmin', 'xmax', 'ymin', 'ymax'];

/** Merges splits within this much t, as addExtremes always has. */
const MERGE_T = 0.01;

/**
 * @typedef {{ segment: string, axis: 'x' | 'y', side: 'min' | 'max', reason: 'near' | 'room', room?: 'end' | 'crowded' | 'unsound' | 'kink', distance: Record<string, number> }} ExtremumSkip
 * @typedef {{ segment: string, axis: 'x' | 'y', side: 'min' | 'max', at: Record<string, number>, carried: string[] }} ExtremumReconciled
 * @typedef {{ splits: Record<string, Record<string, number[]>>, skipped: ExtremumSkip[], reconciled?: ExtremumReconciled[] }} ExtremesPlan
 */

/**
 * Where addExtremes splits each layer, decided once from every layer the step runs on (#483). A key (axis and side) every
 * layer has inside a segment is split as before, in each layer at its own t. A key some layer lacks is skipped in every
 * layer when every layer that has it holds it within SPLIT_ROOM of an end node ('near'); otherwise every layer splits for
 * it, a layer that has it at its own t and one that lacks it at the mean of theirs, or at its own hidden extremum where
 * that has room and rounds clean. A reconciled split is never moved: where any layer has no room at its t (end nodes,
 * then other splits, then pieces that round clean, then a node that stays smooth halfway between the layers), the key is
 * skipped in every layer ('room'). So every layer makes the same number of splits on the same segments in the same order,
 * and gets the same new ids.
 * @param {Record<string, Layer>} layers
 * @param {string[] | undefined} paths
 * @returns {ExtremesPlan}
 */
function planExtremes(layers, paths) {
  const targets = Object.keys(layers);
  /** @type {ExtremesPlan} */
  const plan = { splits: {}, skipped: [], reconciled: [] };
  /** @type {Set<string>} */
  const seen = new Set();
  // Every layer's segments, not only the first's: a path one layer lacks is still planned in the layers that share it.
  for (const tg0 of targets) {
    for (const path of layers[tg0].paths) {
      if (paths && !paths.includes(path.id)) continue;
      for (const s of segmentsOf(path)) {
        if (s.type !== 'cubic') continue;
        const segId = segIdFor(path.points[s.end].id);
        if (seen.has(segId)) continue;
        seen.add(segId);
        // The layers where the segment is a curve plan together; a layer where it is a line or missing is already
        // incompatible there, and splits at its own extrema (run's fallback) without taking the segment from the rest.
        /** @type {string[]} */
        const tgs = [];
        /** @type {Cubic[]} */
        const cs = [];
        for (const tg of targets) {
          const hit = segmentById(layers[tg], segId);
          if (hit && hit.seg.type === 'cubic') { tgs.push(tg); cs.push(segmentCubic(hit.path, hit.seg)); }
        }
        if (tgs.length >= 2) planSegment(segId, tgs, cs, plan);
      }
    }
  }
  return plan;
}

/**
 * One segment's part of the plan. @param {string} segId @param {string[]} targets @param {Cubic[]} cs @param {ExtremesPlan} plan
 */
function planSegment(segId, targets, cs, plan) {
  /** Each layer's extrema by key. */
  const found = cs.map((c) => new Map(interiorExtrema(c).map((e) => [e.axis + e.side, e.t])));
  // The merge addExtremes always made: a split within MERGE_T of the one before it (largest first) goes, in each layer.
  // Where every layer merges alike the plan does as before (done line 4).
  const merged = found.map((m) => {
    const desc = [...m.entries()].sort((a, b) => b[1] - a[1]);
    /** @type {Set<string>} */
    const drop = new Set();
    // As addExtremes always merged: each t against the one before it, kept or not.
    for (let k = 1; k < desc.length; k++) {
      if (Math.abs(desc[k - 1][1] - desc[k][1]) <= MERGE_T) drop.add(desc[k][0]);
    }
    return { drop };
  });
  // A key merged away in some layers only is one those layers lack, and is reconciled like any other.
  merged.forEach((x, i) => { for (const k of x.drop) found[i].delete(k); });
  const keys = KEY_ORDER.filter((k) => found.some((m) => m.has(k)));
  const nearEnd = (/** @type {Cubic} */ c, /** @type {number} */ t) => { const p = cubicAt(c, t); return Math.min(dist(p, c[0]), dist(p, c[3])); };
  /** The t each layer splits at for each key, or null for a key skipped. @type {Map<string, number[]>} */
  const at = new Map();
  /** @type {Set<string>} */
  const reconciled = new Set();
  /** The layers that split for a reconciled key at the carried t. @type {Map<string, string[]>} */
  const carriedBy = new Map();
  /** @param {string} key @param {'near' | 'room'} reason @param {ExtremumSkip['room']} [room] which room rule */
  const skip = (key, reason, room) => {
    at.delete(key);
    reconciled.delete(key);
    /** @type {Record<string, number>} */
    const distance = {};
    found.forEach((m, i) => { const t = m.get(key); if (t != null) distance[targets[i]] = Math.round(nearEnd(cs[i], t) * 100) / 100; });
    plan.skipped.push({ segment: segId, axis: /** @type {'x' | 'y'} */ (key[0]), side: /** @type {'min' | 'max'} */ (key.slice(1)), reason, ...(room ? { room } : {}), distance });
  };
  /** Each layer's splits with these keys, and the pieces run leaves, both in path order: piece k ends at split k. @param {Map<string, number[]>} splits */
  const cut = (splits) => cs.map((c, i) => {
    const order = [...splits].map(([key, ts]) => ({ key, t: ts[i] })).sort((a, b) => a.t - b.t);
    // From the end backward, as run splits, so that the pieces are the same to the last bit.
    /** @type {Cubic[]} */
    const pieces = [];
    let left = c, span = 1;
    for (const { t } of [...order].reverse()) {
      const [l, r] = splitCubic(left, t / span);
      pieces.unshift(trianglePiece(r));
      left = l; span = t;
    }
    return { keys: order.map((x) => x.key), pieces: [trianglePiece(left), ...pieces] };
  });
  /** Whether both pieces beside a key's split are sound in every layer. @param {string} key @param {ReturnType<typeof cut>} layers */
  const soundAt = (key, layers) => layers.every((l) => { const k = l.keys.indexOf(key); return splitSound(l.pieces[k]) && splitSound(l.pieces[k + 1]); });
  /** How many new nodes, as run pairs them across the layers by path order, kink at the instance halfway between the rounded layers. @param {ReturnType<typeof cut>} layers */
  const kinksHalfway = (layers) => {
    const whole = layers.map((l) => l.pieces.map((q) => q.map((p) => snap(p))));
    // Whole numbers are added before dividing, so the sum is exact and the order of the masters cannot change it.
    const mean = whole[0].map((q, n) => q.map((_, p) => scale(whole.reduce((sum, l) => add(sum, l[n][p]), { x: 0, y: 0 }), 1 / cs.length)));
    return mean.slice(1).filter((q, n) => blendKinks(mean[n], q)).length;
  };
  for (const key of keys) {
    const ts = found.map((m) => m.get(key));
    if (ts.every((t) => t != null)) { at.set(key, /** @type {number[]} */ (ts)); continue; }
    const have = ts.flatMap((t, i) => (t != null ? [i] : []));
    if (have.every((i) => nearEnd(cs[i], /** @type {number} */ (ts[i])) < SPLIT_ROOM)) { skip(key, 'near'); continue; }
    const carried = have.reduce((sum, i) => sum + /** @type {number} */ (ts[i]), 0) / have.length;
    /** @type {string[]} */
    const by = [];
    at.set(key, ts.map((t, i) => {
      if (t != null) return t;
      // A layer's own extremum for the key, hidden by the margin, where it has room and rounds clean; else the carried t.
      const own = hiddenExtremum(cs[i], key);
      if (own != null && nearEnd(cs[i], own) >= SPLIT_ROOM && splitCubic(cs[i], own).every((q) => splitSound(trianglePiece(q)))) return own;
      by.push(targets[i]);
      return carried;
    }));
    carriedBy.set(key, by);
    reconciled.add(key);
  }
  // Room for reconciled splits only, in order: end nodes, then other splits, then pieces that round clean, then smoothness.
  for (const key of [...reconciled]) if (at.get(key)?.some((t, i) => !(t > 0 && t < 1) || nearEnd(cs[i], t) < SPLIT_ROOM)) skip(key, 'room', 'end');
  for (let changed = true; changed;) {
    changed = false;
    for (const key of [...reconciled].reverse()) {
      const crowded = cs.some((c, i) => {
        const p = cubicAt(c, /** @type {number[]} */ (at.get(key))[i]);
        return [...at.entries()].some(([k, ts]) => k !== key && (!reconciled.has(k) || KEY_ORDER.indexOf(k) < KEY_ORDER.indexOf(key)) && dist(p, cubicAt(c, ts[i])) < SPLIT_ROOM);
      });
      if (crowded) { skip(key, 'room', 'crowded'); changed = true; break; }
    }
  }
  // Then pieces that round clean. A skip lengthens its neighbours' pieces, so all are tested again.
  let layers = cut(at);
  for (;;) {
    const key = [...reconciled].reverse().find((k) => !soundAt(k, layers));
    if (!key) break;
    skip(key, 'room', 'unsound');
    layers = cut(at);
  }
  // Last, nodes that stay smooth at the instance halfway between the layers (outlineQuality's smoothness; Fable's review
  // of PR 513). run pairs splits by path order (#516), so one key's node can kink because of another. Of all the ways to
  // leave keys out, take one with the fewest kinks, and of those one that leaves out the fewest keys, the last first.
  let fewest = reconciled.size ? kinksHalfway(layers) : 0;
  if (fewest) {
    /** @type {string[][]} */
    let ways = [[]];
    for (const key of [...reconciled].reverse()) ways = [...ways, ...ways.map((w) => [...w, key])];
    /** @type {string[]} */
    let out = [];
    for (const way of ways.sort((a, b) => a.length - b.length)) {
      const kept = cut(new Map([...at].filter(([k]) => !way.includes(k))));
      const kinks = kinksHalfway(kept);
      if (kinks >= fewest || [...reconciled].some((k) => !way.includes(k) && !soundAt(k, kept))) continue;
      out = way; fewest = kinks;
      if (!kinks) break;
    }
    // One that the skips before it left unsound says so.
    for (const key of out) skip(key, 'room', soundAt(key, cut(at)) ? 'kink' : 'unsound');
  }
  for (const key of reconciled) {
    const ts = /** @type {number[]} */ (at.get(key));
    (plan.reconciled ??= []).push({ segment: segId, axis: /** @type {'x' | 'y'} */ (key[0]), side: /** @type {'min' | 'max'} */ (key.slice(1)), at: Object.fromEntries(targets.map((tg, i) => [tg, ts[i]])), carried: carriedBy.get(key) ?? [] });
  }
  // Path order wins: each layer's k-th split pairs with the k-th of every other layer. Stored end first, as run splits.
  /** @type {Record<string, number[]>} */
  const splits = {};
  targets.forEach((tg, i) => { splits[tg] = [...at.values()].map((v) => v[i]).sort((a, b) => b - a); });
  plan.splits[segId] = splits;
}

/**
 * Whether the smooth node between two pieces turns past outlineQuality's smoothness allowance: half a degree, or the turn
 * rounding to whole units can make on handles this long (src/measure/quality.js). A handle of no length has the direction
 * of the next control point.
 * @param {Vec[]} left @param {Vec[]} right
 */
function blendKinks(left, right) {
  /** The direction a piece leaves its first point in. @param {Vec[]} c */
  const leaves = (c) => c.slice(1).map((p) => sub(p, c[0])).find((v) => Math.hypot(v.x, v.y) > 1e-9) ?? { x: 0, y: 0 };
  const vin = scale(leaves([...left].reverse()), -1), vout = leaves(right);
  const turn = Math.abs(Math.atan2(cross(vin, vout), vin.x * vout.x + vin.y * vout.y)) * 180 / Math.PI;
  return turn > Math.max(CORNER_TOLERANCE, roundingTurn(dist(left[3], left[2])) + roundingTurn(dist(right[0], right[1])));
}

/**
 * A cubic's extremum for a key that the margin hides: a root of the axis' derivative in (0, 1) on the key's side.
 * @param {Cubic} c @param {string} key @returns {number | null}
 */
function hiddenExtremum(c, key) {
  const axis = /** @type {'x' | 'y'} */ (key[0]);
  for (const t of cubicExtrema(c, axis)) {
    if (!(t > 0 && t < 1) || insideMargin(t)) continue;
    if (extremumSide(c, axis, t) === key.slice(1)) return t;
  }
  return null;
}

/** Whether a layer's splits are ts strictly inside (0, 1), largest first, as run splits. @param {number[]} ts */
const descendingTs = (ts) => ts.every((t, k) => t > 0 && t < 1 && (k === 0 || t < ts[k - 1]));

/**
 * Refuse a plan a caller passes that does not fit the layers: a segment that is a curve in two or more layers left out,
 * no entry for a layer where the segment is a curve, an entry where it is not, unequal counts of splits, or ts out of
 * order (C2).
 * @param {any} plan @param {Record<string, Layer>} layers @param {string[] | undefined} paths
 */
function checkExtremesPlan(plan, layers, paths) {
  const fix = 'leave plan out and addExtremes decides it from every master';
  // A segment that is a curve in two or more layers must be in the plan, or each layer would split it on its own.
  for (const segId of Object.keys(planExtremes(layers, paths).splits)) {
    if (!plan.splits?.[segId]) throw new Error(`addExtremes: plan.splits has no entry for ${segId}, a curve in more than one layer; ${fix}`);
  }
  for (const [segId, per] of Object.entries(plan.splits ?? {})) {
    const counts = new Set();
    for (const [tg, layer] of Object.entries(layers)) {
      const ts = /** @type {Record<string, number[]>} */ (per)[tg];
      const hit = segmentById(layer, segId);
      const curve = hit && hit.seg.type === 'cubic';
      if (!curve) {
        if (ts) throw new Error(`addExtremes: plan.splits names ${segId}, which is not a curve segment in layer ${tg}; ${fix}`);
        continue;
      }
      if (!ts) throw new Error(`addExtremes: plan.splits.${segId} has no entry for layer ${tg}; ${fix}`);
      if (!descendingTs(ts)) throw new Error(`addExtremes: plan.splits.${segId}.${tg} must list ts between 0 and 1, largest first, such as [0.7, 0.3]; ${fix}`);
      counts.add(ts.length);
    }
    if (counts.size === 0) throw new Error(`addExtremes: plan.splits names ${segId}, which is not a curve segment in any layer; ${fix}`);
    if (counts.size > 1) throw new Error(`addExtremes: plan.splits.${segId} splits the layers a different number of times, so the masters would part; ${fix}`);
  }
}

/**
 * The largest distance from either cubic to the other, on samples (a Hausdorff distance, near enough for a half-unit gate).
 * @param {Cubic} c @param {Cubic} d
 */
function pieceDistance(c, d) {
  const N = 64;
  const P = Array.from({ length: 4 * N + 1 }, (_, i) => cubicAt(c, i / (4 * N)));
  const Q = Array.from({ length: 4 * N + 1 }, (_, i) => cubicAt(d, i / (4 * N)));
  /** @param {Cubic} e @param {Cubic[number][]} pts */
  const far = (e, pts) => {
    let worst = 0;
    for (let i = 0; i <= N; i++) {
      const p = cubicAt(e, i / N);
      let m = Infinity;
      for (let j = 1; j < pts.length; j++) m = Math.min(m, lineNearest(pts[j - 1], pts[j], p).distance);
      worst = Math.max(worst, m);
    }
    return worst;
  };
  return Math.max(far(d, P), far(c, Q));
}

/**
 * Break a path at a node. Returns ids created. Shared with segment.split.
 * @param {Layer} layer
 * @param {{ path: Path, index: number, point: Point }} hit
 * @param {OpContext} ctx
 * @returns {string[]}
 */
export function breakPathAt(layer, hit, ctx) {
  const { path, index: i, point } = hit;
  if (point.kind !== 'node') return ctx.fail(`${point.id} is a handle; break a path at a node`);
  const P = path.points;
  /** @type {Point} */
  const copy = { ...point, id: newId(layer, 'n'), nodeType: 'corner' };
  point.nodeType = 'corner';
  if (path.closed) {
    path.points = P.slice(i).concat(P.slice(0, i), [copy]);
    path.closed = false;
    return [copy.id];
  }
  if (i === 0 || i === P.length - 1) {
    ctx.warn('alreadyEnd', `${point.id} is already an end of an open path`, [point.id]);
    return [];
  }
  const second = { id: newId(layer, 'p'), closed: false, points: [copy, ...P.slice(i + 1)], ...(path.perMaster ? { perMaster: path.perMaster } : {}) };
  path.points = P.slice(0, i + 1);
  const at = layer.paths.indexOf(path);
  layer.paths.splice(at + 1, 0, second);
  return [copy.id, second.id];
}

/** @param {Path} path */
function reversePoints(path) {
  path.points = reversedPoints(path.points, path.closed);
}

/** @param {Registry} registry */
export function register(registry) {
  registry.define({
    name: 'openPathAtNode',
    aliases: ['breakAt'],
    namespace: 'path',
    summary: 'Open a closed path at a node, or split an open path in two there (Shift-Delete).',
    args: { type: 'object', properties: { id: S.id }, required: ['id'], additionalProperties: false },
    effects: { structural: true },
    masters: 'all',
    example: { id: 'n4' },
    run(layer, { id }, ctx) {
      return { created: breakPathAt(layer, mustPoint(layer, id, ctx), ctx) };
    },
  });

  registry.define({
    name: 'closePath',
    namespace: 'path',
    summary: 'Close an open path with a line from its last node to its first; coincident end nodes merge.',
    args: { type: 'object', properties: { path: S.pathId }, required: ['path'], additionalProperties: false },
    effects: { structural: true },
    masters: 'all',
    example: { path: 'p2' },
    run(layer, { path: pathId }, ctx) {
      const hit = findPath(layer, pathId);
      if (!hit) return ctx.fail(`no path ${pathId}`);
      const path = hit.path;
      if (path.closed) { ctx.warn('alreadyClosed', `${pathId} is already closed`, [pathId]); return; }
      const P = path.points;
      if (P.length > 2 && dist(P[0], P[P.length - 1]) < 0.5) P.pop();
      path.closed = true;
      normalizeStart(path);
    },
  });

  registry.define({
    name: 'connectEnds',
    namespace: 'path',
    summary: 'Connect two end nodes of open paths with a line, joining the paths (or closing one path).',
    args: { type: 'object', properties: { a: S.id, b: S.id }, required: ['a', 'b'], additionalProperties: false },
    effects: { structural: true },
    masters: 'all',
    example: { a: 'n9', b: 'n12' },
    run(layer, { a, b }, ctx) {
      const A = mustPoint(layer, a, ctx), B = mustPoint(layer, b, ctx);
      for (const h of [A, B]) {
        if (h.path.closed || (h.index !== 0 && h.index !== h.path.points.length - 1)) return ctx.fail(`${h.point.id} is not an end of an open path`);
      }
      if (A.path === B.path) {
        const path = A.path;
        if (dist(path.points[0], path.points[path.points.length - 1]) < 0.5) path.points.pop();
        path.closed = true;
        return;
      }
      if (A.index === 0) reversePoints(A.path);
      if (B.index !== 0) reversePoints(B.path);
      const tail = B.path.points;
      const last = A.path.points[A.path.points.length - 1];
      if (dist(last, tail[0]) < 0.5) tail.shift();
      A.path.points = A.path.points.concat(tail);
      if (B.path.perMaster) A.path.perMaster = B.path.perMaster;
      layer.paths = layer.paths.filter((p) => p !== B.path);
    },
  });

  registry.define({
    name: 'setStartNode',
    namespace: 'path',
    summary: 'Make a node the start node of its closed path.',
    args: { type: 'object', properties: { id: S.id }, required: ['id'], additionalProperties: false },
    effects: { structural: true, idempotent: true },
    masters: 'all',
    example: { id: 'n4' },
    run(layer, { id }, ctx) {
      const { path, index, point } = mustPoint(layer, id, ctx);
      if (!path.closed) return ctx.fail(`${path.id} is open; an open path starts at its first node`);
      if (point.kind !== 'node') return ctx.fail(`${id} is a handle`);
      path.points = path.points.slice(index).concat(path.points.slice(0, index));
    },
  });

  registry.define({
    name: 'reversePath',
    namespace: 'path',
    summary: 'Reverse the direction of a path, keeping its start node.',
    args: { type: 'object', properties: { path: S.pathId }, required: ['path'], additionalProperties: false },
    effects: { structural: true },
    masters: 'all',
    example: { path: 'p1' },
    run(layer, { path: pathId }, ctx) {
      const hit = findPath(layer, pathId);
      if (!hit) return ctx.fail(`no path ${pathId}`);
      reversePoints(hit.path);
    },
  });

  registry.define({
    name: 'setPathOrder',
    namespace: 'path',
    summary: 'Put the paths of the layer in another order: order lists every path id once. Interpolation pairs paths by their place in this order, so a master whose paths sit in another order than the reference\'s draws a wrong instance; landmarks names the order that fits. Path ids keep naming the same paths.',
    args: { type: 'object', properties: { order: { type: 'array', items: S.pathId, description: 'Every path id of the layer, once each, in the new order' } }, required: ['order'], additionalProperties: false },
    effects: { structural: true, idempotent: true },
    masters: 'all',
    strictMasters: true,
    example: { order: ['p2', 'p1'] },
    run(layer, { order }, ctx) {
      const ids = layer.paths.map((p) => p.id);
      const seen = new Set();
      for (const id of order) {
        if (!ids.includes(id)) return ctx.fail(`no path ${id}`);
        if (seen.has(id)) return ctx.fail(`${id} is listed twice`);
        seen.add(id);
      }
      const missing = ids.filter((id) => !seen.has(id));
      if (missing.length) return ctx.fail(`order must list every path of the layer; it leaves out ${missing.join(', ')}`);
      if (order.every((/** @type {string} */ id, /** @type {number} */ i) => id === ids[i])) { ctx.warn('noChange', 'the paths are already in this order'); return; }
      const byId = new Map(layer.paths.map((p) => [p.id, p]));
      layer.paths = order.map((/** @type {string} */ id) => /** @type {Path} */ (byId.get(id)));
    },
  });

  registry.define({
    name: 'correctDirection',
    namespace: 'path',
    summary: 'Make outer paths run counterclockwise and counters clockwise (Cmd-Shift-R).',
    args: { type: 'object', properties: {}, additionalProperties: false },
    effects: { structural: true, idempotent: true },
    masters: 'all',
    example: {},
    run(layer) {
      const roles = pathRoles(layer);
      /** @type {string[]} */
      const reversed = [];
      layer.paths.forEach((path, i) => {
        if (!path.closed) return;
        const want = roles[i] === 'outer' ? 'counterclockwise' : 'clockwise';
        const dir = pathDirection(path);
        if (dir !== 'undefined' && dir !== want) { reversePoints(path); reversed.push(path.id); }
      });
      return { reversed };
    },
  });

  registry.define({
    name: 'addExtremes',
    inverse: 'deleteNodes',
    namespace: 'path',
    summary: 'Insert nodes at every horizontal and vertical extremum inside curve segments.',
    args: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: S.pathId },
        plan: {
          type: 'object',
          description: 'Set by Stemma: where each master splits, decided from every master so they keep one structure',
          properties: {
            splits: { type: 'object', additionalProperties: { type: 'object', additionalProperties: { type: 'array', items: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1 } } } },
            skipped: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  segment: { type: 'string' }, axis: { enum: ['x', 'y'] }, side: { enum: ['min', 'max'] }, reason: { enum: ['near', 'room'] }, room: { enum: ['end', 'crowded', 'unsound', 'kink'] },
                  distance: { type: 'object', additionalProperties: { type: 'number' } },
                },
                required: ['segment', 'axis', 'side', 'reason', 'distance'],
                additionalProperties: false,
              },
            },
            reconciled: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  segment: { type: 'string' }, axis: { enum: ['x', 'y'] }, side: { enum: ['min', 'max'] },
                  at: { type: 'object', additionalProperties: { type: 'number' } }, carried: { type: 'array', items: { type: 'string' } },
                },
                required: ['segment', 'axis', 'side', 'at', 'carried'],
                additionalProperties: false,
              },
            },
          },
          required: ['splits'],
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    effects: { structural: true },
    masters: 'all',
    example: { paths: ['p1'] },
    // Every master's extrema, so a key one master has and another lacks is split in all or skipped in all (#483).
    resolveArgs(_layer, args, _env, layers) {
      if (!layers || Object.keys(layers).length < 2) return args;
      if (args.plan) { checkExtremesPlan(args.plan, layers, args.paths); return args; }
      return { ...args, plan: planExtremes(layers, args.paths) };
    },
    run(layer, { paths, plan }, ctx) {
      if (paths) mustPaths(layer, paths, ctx);
      const target = ctx.env.target;
      /** @type {string[]} */
      const created = [];
      /** @param {string} segId @param {number[]} ts end first */
      const splitAt = (segId, ts) => {
        let hit = mustSegment(layer, segId, ctx);
        // Split from the end backward; the left piece keeps the parameterisation scaled by the last split.
        let span = 1;
        let current = segId;
        const pieces = [segId];
        for (const t of ts) {
          hit = mustSegment(layer, current, ctx);
          const node = splitSegmentAt(layer, hit.path, hit.seg, t / span);
          created.push(node.id);
          span = t;
          current = segIdFor(node.id);
          pieces.push(current);
        }
        if (ts.length) for (const piece of pieces) keepSplitInTriangle(mustSegment(layer, piece, ctx));
      };
      /** @type {string[]} */
      const unplanned = [];
      for (const path of layer.paths) {
        if (paths && !paths.includes(path.id)) continue;
        // Ids first: a split inserts points, so indices read after it would name the wrong segment.
        const segIds = segmentsOf(path).filter((x) => x.type === 'cubic').map((x) => segIdFor(path.points[x.end].id));
        for (const segId of segIds) {
          const per = plan?.splits[segId];
          if (!per) { unplanned.push(segId); continue; }
          const ts = per[target];
          if (!ts) return ctx.fail(`the plan has no splits for layer ${target}; leave plan out and addExtremes decides it from every master`);
          if (!descendingTs(ts)) return ctx.fail(`plan.splits.${segId}.${target} must list ts between 0 and 1, largest first, such as [0.7, 0.3]`);
          splitAt(segId, ts);
        }
      }
      // Segments the plan has no entry for (not a curve in every layer, or no plan): each layer's own extrema, after
      // the planned splits, so the planned new ids stay equal across layers.
      for (const segId of unplanned) {
        const hit = mustSegment(layer, segId, ctx);
        const ts = interiorExtrema(segmentCubic(hit.path, hit.seg)).map((e) => e.t)
          .sort((x, y) => y - x)
          .filter((t, k, arr) => k === 0 || Math.abs(arr[k - 1] - t) > MERGE_T);
        splitAt(segId, ts);
      }
      for (const s of plan?.skipped ?? []) {
        const d = s.distance?.[target];
        if (d == null) continue;
        const hit = segmentById(layer, s.segment);
        ctx.warn('extremumSkipped', `Segment ${s.segment} keeps its ${s.axis === 'x' ? 'horizontal' : 'vertical'} ${s.side} ${d} units from its node: ${s.reason === 'near' ? 'every master that has it holds it that near a node, and another master has none' : 'not every master has room there for a node that rounds cleanly and stays smooth between the masters'}, so no master gets a node there and the masters keep one structure`, hit ? [hit.path.points[hit.seg.end].id] : []);
      }
      return { created };
    },
  });

  registry.define({
    name: 'tidyPaths',
    aliases: ['tidy'],
    namespace: 'path',
    summary: 'Remove duplicate nodes and redundant nodes in the middle of straight lines (Cmd-Shift-T).',
    args: { type: 'object', properties: { paths: { type: 'array', items: S.pathId } }, additionalProperties: false },
    effects: { structural: true, destructive: true },
    masters: 'all',
    example: {},
    run(layer, { paths }, ctx) {
      if (paths) mustPaths(layer, paths, ctx);
      const removed = [];
      for (const path of layer.paths) {
        if (paths && !paths.includes(path.id)) continue;
        let changed = true;
        while (changed) {
          changed = false;
          for (const seg of segmentsOf(path)) {
            const P = path.points;
            const nodeCount = P.filter((p) => p.kind === 'node').length;
            if (nodeCount <= 2) break;
            // Duplicate: a zero-length line.
            if (seg.type === 'line' && dist(P[seg.start], P[seg.end]) < 0.01) {
              removed.push(P[seg.end].id);
              path.points = P.filter((_, k) => k !== seg.end);
              normalizeStart(path);
              changed = true;
              break;
            }
            // Redundant: a node between two collinear lines.
            const next = segmentsOf(path).find((s) => s.start === seg.end);
            if (seg.type === 'line' && next?.type === 'line') {
              const turn = signedTurn(sub(P[seg.end], P[seg.start]), sub(P[next.end], P[seg.end]));
              if (Math.abs(turn) < 0.1) {
                removed.push(P[seg.end].id);
                replaceBetween(path, seg.start, next.end, []);
                changed = true;
                break;
              }
            }
          }
        }
      }
      return { removed };
    },
  });

  registry.define({
    name: 'addPath',
    inverse: 'deletePath',
    namespace: 'path',
    summary: 'Add a path from a list of [x, y, type] points, where type is corner, smooth, tangent, g2, or o for a handle. Like every structural edit it runs in every master, with the same ids; x and y may be one number or one per master ({ "Light": 40, "Bold": 110 }). A step that names one master adds the path there only.',
    args: {
      type: 'object',
      properties: {
        points: { type: 'array', minItems: 2, items: { type: 'array' } },
        closed: S.bool,
      },
      required: ['points'],
      additionalProperties: false,
    },
    effects: { structural: true },
    masters: 'all',
    example: { points: [[100, 0], [200, 0], [200, 100], [100, 100]], closed: true },
    run(layer, { points, closed = true }, ctx) {
      const path = normalizeStart(makePath(layer, { closed, points: pointsFor(points, layer, ctx.env, ctx) }));
      layer.paths.push(path);
      return { created: [path.id] };
    },
  });

  registry.define({
    name: 'deletePath',
    namespace: 'path',
    summary: 'Delete a whole path.',
    args: { type: 'object', properties: { path: S.pathId }, required: ['path'], additionalProperties: false },
    effects: { structural: true, destructive: true },
    masters: 'all',
    example: { path: 'p2' },
    run(layer, { path: pathId }, ctx) {
      if (!findPath(layer, pathId)) return ctx.fail(`no path ${pathId}`);
      layer.paths = layer.paths.filter((p) => p.id !== pathId);
    },
  });

  registry.define({
    name: 'transformPoints',
    aliases: ['transform'],
    namespace: 'path',
    summary: 'Apply an affine matrix [a, b, c, d, e, f] (x\' = a x + c y + e, y\' = b x + d y + f) to points, or to the whole layer: then anchors move with it and component offsets take its linear part.',
    args: {
      type: 'object',
      properties: { ids: S.ids, matrix: { type: 'array', items: { type: 'number' }, minItems: 6 } },
      required: ['matrix'],
      additionalProperties: false,
    },
    effects: {},
    masters: 'local',
    example: { ids: ['n1', 'n2'], matrix: [1, 0, 0, 1, 10, 0] },
    run(layer, { ids, matrix }, ctx) {
      if (ids) mustPoints(layer, ids, ctx);
      const [a, b, c, d, e, f] = matrix;
      const set = ids ? new Set(ids) : null;
      for (const path of layer.paths) {
        for (const p of path.points) {
          if (set && !set.has(p.id)) continue;
          const { x, y } = p;
          p.x = a * x + c * y + e;
          p.y = b * x + d * y + f;
        }
      }
      if (set) return;
      // The whole layer: anchors follow it. A component's offset takes only the linear part of the
      // matrix: the glyph it uses is transformed in its own layer, translation included, so adding
      // e and f here would move the composite twice. Its own scale is left alone for the same reason.
      for (const anc of layer.anchors ?? []) {
        const { x, y } = anc;
        anc.x = matrix[0] * x + matrix[2] * y + matrix[4];
        anc.y = matrix[1] * x + matrix[3] * y + matrix[5];
      }
      for (const comp of layer.components ?? []) {
        // A moved (pure translation) placement bound live to an anchor follows the anchor; the binder
        // refuses a scaled one, so that one is moved here.
        const t = comp.transform;
        if (comp.bind?.mode === 'live' && comp.bind.anchor && t[0] === 1 && t[1] === 0 && t[2] === 0 && t[3] === 1) continue;
        const [x, y] = [t[4], t[5]];
        comp.transform = [...t.slice(0, 4), a * x + c * y, b * x + d * y];
      }
    },
  });

  registry.define({
    name: 'offsetPaths',
    namespace: 'path',
    summary: 'Move every node of closed paths away from the ink by distance units along the outline\'s normal (negative moves into the ink), corners mitred, same points so masters stay compatible. horizontal and vertical give stems and horizontals their own distance (horizontal 20 vertical 0 for a condensed master, horizontal 0 vertical -10 for contrast). Derive a Bold by running it in the Bold master only.',
    args: {
      type: 'object',
      properties: {
        distance: { type: 'number', description: 'Units to move away from the ink; negative thins. The default for horizontal and vertical' },
        horizontal: { type: 'number', description: 'Units the x part moves (stems); default distance' },
        vertical: { type: 'number', description: 'Units the y part moves (horizontals, tops and bottoms); default distance' },
        paths: { type: 'array', items: S.pathId, description: 'Paths to offset; default every closed path' },
      },
      additionalProperties: false,
    },
    effects: {},
    masters: 'local',
    example: { distance: 20 },
    run(layer, { distance, horizontal, vertical, paths }, ctx) {
      const hx = horizontal ?? distance, vy = vertical ?? distance;
      if (hx == null || vy == null) return ctx.fail('offsetPaths: give distance, or both horizontal and vertical (one of them may be 0), in font units; negative thins');
      if (paths) mustPaths(layer, paths, ctx);
      const roles = pathRoles(layer);
      const only = paths ? new Set(paths) : null;
      /** @type {string[]} */
      const moved = [];
      layer.paths.forEach((path, pi) => {
        if (!path.closed || (only && !only.has(path.id)) || path.points.length < 3) return;
        const dir = pathDirection(path);
        if (dir === 'undefined') return;
        // Ink is on the left of travel when the path runs the font's way (outer counterclockwise).
        const inkLeft = (roles[pi] === 'outer') === (dir === 'counterclockwise');
        const d = inkLeft ? 1 : -1; // a unit offset, scaled per axis below
        const pts = path.points;
        const n = pts.length;
        /** @type {({ x: number, y: number } | null)[]} */
        const shifts = pts.map(() => null);
        // A handle beside a node moves with it. Any other handle (the inner off-curves of a qcurve run) offsets
        // as a corner of the control polygon, like a node. A path of handles only has no direction to read
        // (pathDirection is undefined), so it was skipped above and is not listed in moved.
        const node = (/** @type {number} */ i) => pts[i].kind !== 'handle';
        const isNode = (/** @type {number} */ i) => node(i) || !(node((i + n - 1) % n) || node((i + 1) % n));
        pts.forEach((p, i) => {
          if (!isNode(i)) return;
          // The tangent in and out, from the neighbouring points (handles first), skipping any at the same place.
          const neighbour = (/** @type {number} */ step) => {
            for (let k = 1; k < n; k++) { const q = pts[(i + step * k + n * k) % n]; if (dist(q, p) > 1e-9) return q; }
            return p;
          };
          const tin = norm(sub(p, neighbour(-1))), tout = norm(sub(neighbour(1), p));
          const nin = { x: tin.y, y: -tin.x }, nout = { x: tout.y, y: -tout.x }; // right of travel
          // Each edge moves along its own normal by its own distance: horizontal for the x part of the normal,
          // vertical for the y part (h nx² + v ny²), so a stem moves by h, a horizontal by v and a diagonal by a blend.
          // The node goes where the two offset edges meet, so straight edges stay straight and parallel.
          const ein = d * (hx * nin.x * nin.x + vy * nin.y * nin.y), eout = d * (hx * nout.x * nout.x + vy * nout.y * nout.y);
          const det = nin.x * nout.y - nin.y * nout.x;
          let sh;
          if (Math.abs(det) < 1e-6) {
            // Tangent (or a reversal): one normal, one distance.
            sh = scale(nin, (ein + eout) / 2);
          } else {
            sh = { x: (ein * nout.y - eout * nin.y) / det, y: (nin.x * eout - nout.x * ein) / det };
          }
          // A mitre, limited to four times the larger edge distance at a spike.
          const lim = 4 * Math.max(Math.abs(ein), Math.abs(eout));
          const sl = Math.hypot(sh.x, sh.y);
          if (sl > lim && sl > 0) sh = scale(sh, lim / sl);
          shifts[i] = sh;
          // A node's handles move with it.
          for (const step of [-1, 1]) {
            const h = (i + step + n) % n;
            if (!node(h) && node(i)) shifts[h] = shifts[i];
          }
        });
        pts.forEach((p, i) => { const sh = /** @type {{ x: number, y: number }} */ (shifts[i]); p.x += sh.x; p.y += sh.y; });
        moved.push(path.id);
      });
      return hx === vy ? { moved, distance: hx } : { moved, horizontal: hx, vertical: vy };
    },
  });

  registry.define({
    name: 'addPathPoints',
    inverse: 'deleteNodes',
    namespace: 'path',
    summary: 'Continue an open path from one of its end nodes (the Pen resuming a path). points are [x, y, type] as in addPath, drawn outward from that end, and never repeat an existing node. closed: true then runs on to the other end node and closes the path, with a line, or a curve when points end on two handles. The path keeps its direction.',
    args: {
      type: 'object',
      properties: {
        id: S.id,
        points: { type: 'array', items: { type: 'array' } },
        closed: S.bool,
      },
      required: ['id', 'points'],
      additionalProperties: false,
    },
    effects: { structural: true },
    masters: 'all',
    strictMasters: true,
    example: { id: 'n9', points: [[300, 100, 'o'], [300, 200, 'o'], [200, 300, 'smooth']] },
    run(layer, { id, points, closed = false }, ctx) {
      const { path, index, point } = mustPoint(layer, id, ctx);
      const P = path.points;
      if (path.closed) return ctx.fail(`${path.id} is closed; open it first with openPathAtNode, or draw a new path with addPath`);
      if (point.kind !== 'node' || (index !== 0 && index !== P.length - 1)) return ctx.fail(`${id} is not an end node of ${path.id}; its ends are ${P[0].id} and ${P[P.length - 1].id}`);
      const pts = /** @type {PointRun} */ (pointsFor(points, layer, ctx.env, ctx));
      checkPointRun(pts, closed, ctx);
      const nodes = P.filter((q) => q.kind === 'node').length + pts.filter((q) => q[2] !== 'o').length;
      if (!closed && !pts.length) return ctx.fail('no points to add');
      const curved = pts.some((q) => q[2] === 'o') || P.some((q) => q.kind === 'handle');
      if (closed && (nodes < 2 || (nodes < 3 && !curved))) return ctx.fail(`a closed path needs three nodes, or two with a curve; ${path.id} would have ${nodes}`);
      /** @type {Point[]} */
      const added = pts.map(([x, y, t = 'corner']) => (t === 'o'
        ? { id: newId(layer, 'h'), x, y, kind: 'handle' }
        : { id: newId(layer, 'n'), x, y, kind: 'node', nodeType: /** @type {NodeType} */ (t) }));
      if (index === 0 && P.length > 1) path.points = reversedPoints(added, false).concat(P);
      else path.points = P.concat(added);
      if (closed) { path.closed = true; normalizeStart(path); }
      return { created: added.map((q) => q.id) };
    },
  });

  registry.define({
    name: 'splitCorner',
    inverse: 'joinCorner',
    namespace: 'path',
    summary: 'Separate a concave join of two straight edges inside a closed path into a small crossover: both edges run on past the corner by distance units and a short line inside the ink connects them, so each edge can move alone while the outline and its fill stay the same. joinCorner puts the corner back where the two edges now meet.',
    args: {
      type: 'object',
      properties: { id: S.id, distance: { type: 'number', exclusiveMinimum: 0, description: 'How far each edge runs on past the corner, in font units' } },
      required: ['id', 'distance'],
      additionalProperties: false,
    },
    effects: { structural: true },
    masters: 'all',
    strictMasters: true,
    example: { id: 'n7', distance: 20 },
    run(layer, { id, distance }, ctx) {
      const { path, index, point } = mustPoint(layer, id, ctx);
      if (!path.closed) return ctx.fail(`${path.id} is open; splitCorner keeps a closed path closed, so it needs one`);
      if (point.kind !== 'node') return ctx.fail(`${id} is a handle; name the corner node`);
      const { incoming, outgoing } = segmentsAtNode(path, index);
      if (incoming?.type !== 'line' || outgoing?.type !== 'line') return ctx.fail(`${id} is not a join of two straight edges; curved joins are not supported yet`);
      const P = path.points;
      const prev = P[incoming.start], next = P[outgoing.end];
      const uIn = norm(sub(point, prev)), uOut = norm(sub(next, point));
      const turn = cross(uIn, uOut);
      if (Math.abs(turn) < 1e-3) return ctx.fail(`the edges at ${id} are parallel; there is no corner to separate`);
      if (distance >= dist(prev, point) || distance >= dist(point, next)) return ctx.fail(`distance ${distance} is as long as an edge at ${id} (${Math.round(dist(prev, point))} and ${Math.round(dist(point, next))} units); give a shorter distance`);
      const a = add(point, scale(uIn, distance)), b = sub(point, scale(uOut, distance));
      // Inside corner: the small triangle the edges run on into is ink. Winding decides, so outers, counters and misdirected paths all read right.
      const centroid = scale(add(add(point, a), b), 1 / 3);
      if (windingNumber(layer.paths.filter((q) => q.closed).flatMap(pathCubics), centroid) === 0) return ctx.fail(`${id} is not an inside (concave) corner of the ink; splitCorner only cuts inside the ink`);
      // The crossover's three new edges (corner to a, a to b, b to corner) must cross no other edge.
      const chords = [];
      for (const q of layer.paths) for (const seg of segmentsOf(q)) {
        if (q === path && (seg === incoming || seg === outgoing)) continue;
        const c = /** @type {any} */ (segmentCubic(q, seg));
        const n = seg.type === 'line' ? 1 : 16;
        for (let k = 0; k < n; k++) chords.push([k === 0 ? c[0] : cubicAt(c, k / n), k === n - 1 ? c[3] : cubicAt(c, (k + 1) / n), q.id]);
      }
      for (const [u, v] of [[point, a], [a, b], [b, point]]) {
        for (const [p0, p1, pid] of chords) {
          const hit = lineIntersection(u, sub(v, u), p0, sub(p1, p0));
          if (hit && hit.s > 1e-6 && hit.s < 1 - 1e-6 && hit.u >= 0 && hit.u <= 1) return ctx.fail(`the crossover at ${id} would cross ${pid}; give a shorter distance`);
        }
      }
      // The fill must not change: the little triangle stays inked after the split.
      const before = layer.paths.filter((q) => q.closed).flatMap(pathCubics);
      const c = centroid;
      point.x = a.x; point.y = a.y; point.nodeType = 'corner';
      /** @type {Point} */
      const twin = { id: newId(layer, 'n'), x: b.x, y: b.y, kind: 'node', nodeType: 'corner' };
      P.splice(index + 1, 0, twin);
      const after = layer.paths.filter((q) => q.closed).flatMap(pathCubics);
      if (windingNumber(before, c) === 0 || windingNumber(after, c) === 0) return ctx.fail(`${id} is not an inside (concave) corner of the ink; splitCorner only cuts inside the ink`);
      return { created: [twin.id], crossover: [id, twin.id] };
    },
  });

  registry.define({
    name: 'joinCorner',
    namespace: 'path',
    summary: 'Undo a splitCorner crossover: ids are its two nodes (the corner and the node after it). The corner moves to where the two straight edges now meet and the second node goes, so an edge moved after the split keeps its new line. Only a crossover joins: both edges must already run past the point where they meet.',
    args: { type: 'object', properties: { ids: { ...S.ids, minItems: 2, maxItems: 2 } }, required: ['ids'], additionalProperties: false },
    effects: { structural: true, destructive: true },
    masters: 'all',
    strictMasters: true,
    example: { ids: ['n7', 'n31'] },
    run(layer, { ids: [aId, bId] }, ctx) {
      const A = mustPoint(layer, aId, ctx), B = mustPoint(layer, bId, ctx);
      if (A.path !== B.path) return ctx.fail(`${aId} and ${bId} are on different paths`);
      const path = A.path;
      const segs = segmentsOf(path);
      const mid = segs.find((s) => s.start === A.index && s.end === B.index);
      if (!mid || mid.type !== 'line') return ctx.fail(`${bId} must follow ${aId} on a straight line, as splitCorner leaves them`);
      const inSeg = segs.find((s) => s.end === A.index), outSeg = segs.find((s) => s.start === B.index);
      if (inSeg?.type !== 'line' || outSeg?.type !== 'line') return ctx.fail(`the edges into ${aId} and out of ${bId} must be straight`);
      const P = path.points;
      const p = P[inSeg.start], q = P[outSeg.end];
      const hit = lineIntersection(p, sub(A.point, p), q, sub(B.point, q));
      if (!hit) return ctx.fail(`the edges into ${aId} and out of ${bId} are parallel; they never meet`);
      // A crossover: the edges meet inside both of them. Anything else would delete a real edge.
      if (!(hit.s > 0 && hit.s < 1 && hit.u > 0 && hit.u < 1)) return ctx.fail(`${aId} and ${bId} are not a crossover (the edges do not cross before their ends); joinCorner only rejoins what splitCorner separated`);
      A.point.x = hit.point.x; A.point.y = hit.point.y;
      path.points = P.filter((x) => x !== B.point);
      normalizeStart(path);
      return { removed: [bId], moved: [aId] };
    },
  });

  registry.define({
    name: 'renamePoints',
    namespace: 'path',
    summary: 'Give points, and paths, other ids in this master only, so they match the master they interpolate with (after a one-master start, direction or path order repair): map is { oldPointId: newPointId }, paths is { oldPathId: newPathId }. With path, map names points of that path only; without it, points of any path of the layer, so two paths can swap ids in one step. Geometry does not move. The layer\'s live treatments on those nodes, segments and paths follow; a junction treatment on them, an id the layer already uses, or a node renamed to a handle id refuses the whole step.',
    args: {
      type: 'object',
      properties: {
        path: { ...S.pathId, description: 'Limit map to the points of this path' },
        map: { type: 'object', additionalProperties: { type: 'string' }, description: 'Old point id -> new point id, such as { "n4": "n2", "n2": "n4" }' },
        paths: { type: 'object', additionalProperties: { type: 'string' }, description: 'Old path id -> new path id, such as { "p2": "p1", "p1": "p2" }' },
      },
      required: ['map'],
      additionalProperties: false,
    },
    effects: { structural: false, idempotent: false },
    masters: 'local',
    example: { path: 'p1', map: { n4: 'n2', h5: 'h3', h6: 'h4', n7: 'n5' } },
    run(layer, { path: pathId, map, paths: pathMap = {} }, ctx) {
      /** @type {Path[]} */
      let scope = layer.paths;
      if (pathId != null) {
        const hit = findPath(layer, pathId);
        if (!hit) return ctx.fail(`no path ${pathId}`);
        scope = [hit.path];
      }
      const where = pathId != null ? `a point of ${pathId}` : 'a point of this layer';
      const own = new Map(scope.flatMap((p) => p.points.map((q) => /** @type {[string, Point]} */ ([q.id, q]))));
      const pairs = Object.entries(map).filter(([from, to]) => from !== to);
      for (const [from, to] of pairs) {
        const q = own.get(from);
        if (!q) return ctx.fail(`${from} is not ${where}`);
        if (!/^[nh]\w+$/.test(to) || to[0] !== (q.kind === 'node' ? 'n' : 'h')) return ctx.fail(`${from} is a ${q.kind}, so its new id starts with ${q.kind === 'node' ? 'n' : 'h'}, not ${to}`);
      }
      const targets = pairs.map(([, to]) => to);
      if (new Set(targets).size !== targets.length) return ctx.fail('two points would get the same id; the map must be one to one');
      // A new id must be free once the renamed points have let go of theirs.
      const leaving = new Set(pairs.map(([from]) => from));
      const used = new Set(layer.paths.flatMap((p) => p.points.map((q) => q.id)).filter((id) => !leaving.has(id)));
      for (const a of layer.anchors ?? []) if (a.id) used.add(a.id);
      for (const to of targets) if (used.has(to)) ctx.fail(`${to} is already used on this layer by a point that is not renamed`);
      // Path ids: same rules, kept apart from points by their p prefix.
      const pathPairs = Object.entries(pathMap).filter(([from, to]) => from !== to);
      const pathIds = new Set(layer.paths.map((p) => p.id));
      for (const [from, to] of pathPairs) {
        if (!pathIds.has(from)) return ctx.fail(`no path ${from}`);
        if (!/^p\w+$/.test(to)) return ctx.fail(`${from} is a path, so its new id starts with p, not ${to}`);
      }
      const pathTargets = pathPairs.map(([, to]) => to);
      if (new Set(pathTargets).size !== pathTargets.length) return ctx.fail('two paths would get the same id; paths must be one to one');
      const pathLeaving = new Set(pathPairs.map(([from]) => from));
      for (const to of pathTargets) if (pathIds.has(to) && !pathLeaving.has(to)) ctx.fail(`${to} is already used on this layer by a path that is not renamed`);
      if (!pairs.length && !pathPairs.length) { ctx.warn('noChange', 'every id already has the name the map gives it'); return { renamed: {} }; }
      const nodeMap = new Map(pairs.filter(([from]) => own.get(from)?.kind === 'node'));
      const segMap = new Map([...nodeMap].map(([from, to]) => [segIdFor(from), segIdFor(to)]));
      const shapeMap = new Map(pathPairs);
      // Live treatments name nodes, segments and paths of this layer; a junction id is built from two segments
      // and its ordinal, so renaming one of its segments could make it name another crossing: refuse.
      const treatments = (layer.treatments ?? []).map((t) => {
        const tg = t.target ?? {};
        if (tg.junction != null) {
          const m = /^nx(\d+)x(\d+)/.exec(tg.junction);
          if (m && (nodeMap.has(`n${m[1]}`) || nodeMap.has(`n${m[2]}`))) return ctx.fail(`treatment ${t.id} sits at junction ${tg.junction}, which these segments make; detach it or bake it before renaming`);
          return t;
        }
        if (tg.node != null && nodeMap.has(tg.node)) return { ...t, target: { node: nodeMap.get(tg.node) } };
        if (tg.ending != null && segMap.has(tg.ending)) return { ...t, target: { ending: segMap.get(tg.ending) } };
        if (tg.shape != null && shapeMap.has(tg.shape)) return { ...t, target: { shape: shapeMap.get(tg.shape) } };
        return t;
      });
      for (const p of scope) for (const q of p.points) if (map[q.id] != null) q.id = map[q.id];
      for (const p of layer.paths) if (shapeMap.has(p.id)) p.id = /** @type {string} */ (shapeMap.get(p.id));
      if (layer.treatments) layer.treatments = treatments;
      // Later ids are allocated past every id in use.
      const top = Math.max(0, ...[...targets, ...pathTargets].map((id) => Number(id.slice(1))).filter(Number.isFinite));
      if ((layer.seq ?? 0) < top) layer.seq = top;
      // Anything that held the old ids (a selection, an open proposal) now names other points.
      // The token is a pure function of the previous token and the map (rule C3), so replaying the
      // same steps gives the same font, and an undo followed by a different rename gives another token.
      const sorted = (/** @type {Record<string, string>} */ m) => Object.entries(m).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      layer.idEpoch = `r${fnv1a(`${layer.idEpoch ?? ''}|${JSON.stringify(sorted(map))}${pathPairs.length ? `|${JSON.stringify(sorted(pathMap))}` : ''}`)}`;
      return { renamed: Object.fromEntries(pairs), ...(pathPairs.length ? { paths: Object.fromEntries(pathPairs) } : {}) };
    },
  });

  registry.define({
    name: 'setLayerFrom',
    namespace: 'path',
    summary: 'Transfer a drawing from another master\'s layer of the same glyph into this one. take "outlines" brings the paths and keeps this layer\'s width; "bearings" brings the paths and the donor\'s sidebearings and advance; "layer" brings everything (paths, components, anchors, width, live treatments). mode "replace" (default) swaps this layer\'s paths for the donor\'s with the donor\'s point ids, so the two masters stay compatible; "append" adds them beside what is here with fresh ids, as an independent paste. Only the layer of master to changes; every other master is left as it is, and the edit is always a proposal in a font with more than one master. A note gives the sidebearings and advance before and after. CLI: edit setLayerFrom from=Light to=Bold take=bearings.',
    args: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'The donor master, by name or id' },
        to: { type: 'string', description: 'The destination master, by name or id: the only layer that changes' },
        take: { enum: ['outlines', 'bearings', 'layer'], description: 'outlines (default), bearings, or layer' },
        mode: { enum: ['replace', 'append'], description: 'replace (default) or append' },
      },
      required: ['from', 'to'],
      additionalProperties: false,
    },
    effects: { structural: true, destructive: true },
    masters: 'all',
    example: { from: 'Regular', to: 'Bold', take: 'bearings', mode: 'replace' },
    run(layer, { from, to, take = 'outlines', mode = 'replace' }, ctx) {
      const font = /** @type {Font | undefined} */ (ctx.env?.font);
      const donorMaster = font && masterById(font, from);
      if (!font || !donorMaster) return ctx.fail(`no master ${from}${font ? `. Masters: ${font.masters.map((m) => m.name).join(', ')}` : ''}`);
      const toMaster = masterById(font, to);
      if (!toMaster) return ctx.fail(`no master ${to}. Masters: ${font.masters.map((m) => m.name).join(', ')}`);
      if (toMaster.id === donorMaster.id) return ctx.fail(`from and to are both ${donorMaster.name}; name the master to change in to`);
      // The op runs in every master so it stays structural, but only the destination's layer changes.
      if (layer.masterId !== toMaster.id) return { from: donorMaster.name, to: toMaster.name, changed: false };
      const glyph = font.glyphs[/** @type {string} */ (layer.glyph)];
      const donor = glyph?.layers[donorMaster.id];
      if (!donor) return ctx.fail(`${layer.glyph} has no layer in ${donorMaster.name}`);
      // A smart layer would keep its old drawing under a transferred master (or get the master's): refused, not guessed.
      if (layer.smartId || Object.values(glyph.smartLayers ?? {}).some((ls) => ls?.length)) return ctx.fail(`${layer.glyph} has smart layers, which a transfer would leave behind; copying them is not built yet, so remove them or copy them by hand first`);
      if (mode === 'replace' && !donor.paths.length && !(take === 'layer' && donor.components?.length)) return ctx.fail(`${donorMaster.name}'s ${layer.glyph} is empty, so a replace would only wipe this layer; use deletePath if that is meant`);
      if (mode === 'append' && take !== 'outlines') return ctx.fail(`append brings paths only; take "${take}" replaces this layer's ${take === 'layer' ? 'contents' : 'spacing'}, so use mode "replace"`);
      if (take !== 'layer' && donor.components?.length) return ctx.fail(`${donorMaster.name}'s ${layer.glyph} has components (${donor.components.map((c) => c.base).join(', ')}), which take "${take}" does not bring; use take "layer", or decompose them there first`);
      /** @param {Layer} l */
      const describe = (l) => {
        const box = layerBounds(l, font);
        return { occupied: !!(l.paths.length || l.components?.length), paths: l.paths.length, bounds: box && { xMin: box.xMin, yMin: box.yMin, xMax: box.xMax, yMax: box.yMax }, left: box ? box.xMin : null, right: box ? l.width - box.xMax : null, width: l.width };
      };
      const before = describe(layer);
      /** @type {Path[]} */
      const paths = clone(donor.paths);
      if (mode === 'append') {
        for (const p of paths) {
          p.id = newId(layer, 'p');
          for (const q of p.points) q.id = newId(layer, q.kind === 'node' ? 'n' : 'h');
        }
        layer.paths = [...layer.paths, ...paths];
      } else {
        // The layer's own live treatments must still find their targets on the new paths.
        if (take !== 'layer') {
          const ids = new Set(paths.flatMap((p) => p.points.map((q) => q.id)));
          const lost = (layer.treatments ?? []).filter((t) => {
            const tg = t.target ?? {};
            if (tg.node != null) return !ids.has(tg.node);
            if (tg.ending != null) {
              // An ending names the first or last segment of an open path; it must still be one.
              const id = `n${tg.ending.slice(1)}`;
              const host = paths.find((p) => p.points.some((q) => q.id === id));
              const nodes = host?.points.filter((q) => q.kind === 'node') ?? [];
              return !host || host.closed || !(nodes[1]?.id === id || nodes.at(-1)?.id === id);
            }
            return true; // a junction depends on how the new paths cross: not guessed
          });
          if (lost.length) return ctx.fail(`${lost.map((t) => `treatment ${t.id} on ${Object.values(t.target)[0]}`).join(', ')} would lose ${lost.length === 1 ? 'its target' : 'their targets'} on the new paths; take "layer" brings ${donorMaster.name}'s treatments instead, or detach or bake ${lost.length === 1 ? 'it' : 'them'} first`);
        }
        // Ids that now name other points: anything holding the old ones (a selection, an open proposal)
        // must let go, as after renamePoints. The token is a pure function of the ids (rule C3).
        /** @param {Path[]} ps */
        const sig = (ps) => ps.flatMap((p) => [p.id, ...p.points.map((q) => `${q.id}@${q.x},${q.y}`)]).join(' ');
        const was = sig(layer.paths), now = sig(paths);
        if (was !== now) layer.idEpoch = `t${fnv1a(`${layer.idEpoch ?? ''}|${was}|${now}`)}`;
        layer.paths = paths;
        layer.seq = Math.max(layer.seq ?? 0, donor.seq ?? 0);
        if (take === 'bearings' || take === 'layer') layer.width = donor.width;
        if (take === 'layer') {
          for (const k of /** @type {const} */ (['components', 'anchors', 'treatments'])) { if (donor[k]?.length) /** @type {any} */ (layer)[k] = clone(donor[k]); else delete layer[k]; }
        }
      }
      const after = describe(layer);
      // Step results do not reach the caller for layer ops, so the before and after go out as a note.
      /** @param {ReturnType<typeof describe>} d */
      const side = (d) => `left ${d.left ?? '-'}, right ${d.right ?? '-'}, advance ${d.width}`;
      ctx.warn('transferred', `${layer.glyph} from ${donorMaster.name} (${take}, ${mode}): ${before.occupied ? `${before.paths} path(s)` : 'empty'}, ${side(before)} → ${after.paths} path(s), ${side(after)}`);
      return { from: donorMaster.name, take, mode, changed: true, before, after };
    },
  });
}

/** Points as [x, y, type], where type is 'o' for a handle or a node type. @typedef {[number, number, string?][]} PointRun */

/**
 * A run of [x, y, type] points: handles come in pairs between nodes. Only a run
 * that closes onto an existing node may end on its pair of handles.
 * @param {PointRun} pts
 * @param {boolean} closed
 * @param {OpContext} ctx
 */
function checkPointRun(pts, closed, ctx) {
  let h = 0;
  for (const [, , t] of pts) {
    if (t === 'o') { h++; if (h > 2) return ctx.fail('more than two handles in a row; a cubic segment has two'); continue; }
    if (h === 1) return ctx.fail('a lone handle; a cubic segment has two handles, a line none');
    h = 0;
  }
  if (h === 1) return ctx.fail('a lone handle at the end; a cubic segment has two handles, a line none');
  if (h === 2 && !closed) return ctx.fail('the points end on handles; end on a node, or close the path (closed: true) to curve onto the other end');
}

export { findPoint };
