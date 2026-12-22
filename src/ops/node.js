// node namespace: insertNode, insertNodeAtExtremum, deleteNodes, moveNodes, nudgeNodes, setNodeType, alignPoints

import { S, validate } from '../core/schema.js';
import { segmentsOf, segmentsAtNode, segmentCubic, findPoint, pointIndex, segIdFor } from '../core/model.js';
import { sub, add, scale, len, norm, dist, cubicAt, cubicExtrema, extremumSide, insideMargin, fitTwoCubics, angleOf, signedTurn } from '../core/geometry.js';
import {
  mustPoint, mustPoints, mustSegment, nodeSides, nodeSidesTable, enforceNode, resolveT, solveG2,
} from './util.js';
import { splitSegmentAt, replaceBetween } from '../core/pathEdit.js';
/** @import { Registry } from '../core/registry.js' */
/** @import { Cubic, Layer } from '../core/types.js' */

/** @param {Registry} registry */
export function register(registry) {
  registry.define({
    name: 'insertNode',
    inverse: 'deleteNodes',
    namespace: 'node',
    summary: 'Insert a node on a segment without changing its shape. at defaults to the arc-length midpoint.',
    args: { type: 'object', properties: { segment: S.segment, at: S.at }, required: ['segment'], additionalProperties: false },
    effects: { structural: true },
    masters: 'all',
    example: { segment: 's7', at: { arc: 0.5 } },
    // In all masters, the node goes in at the same t as in the master the person is editing.
    // An at with a number that is not finite stays as given, so the check names it as the person wrote it (#737).
    resolveArgs(layer, args) {
      if (validate(null, args.at).length) return args;
      const { path, seg } = segmentLookup(layer, args.segment);
      if (!seg) return args;
      const t = resolveT(segmentCubic(path, seg), args.at, seg.type === 'line');
      return t == null ? args : { ...args, at: { t } };
    },
    run(layer, { segment, at }, ctx) {
      const { path, seg } = mustSegment(layer, segment, ctx);
      if (seg.type === 'quadratic') return ctx.fail('quadratic segments are read and preserved but not editable in v1');
      const t = resolveT(segmentCubic(path, seg), at, seg.type === 'line');
      if (t == null) return ctx.fail(`segment ${segment} has no extremum on that axis`);
      if (t <= 0 || t >= 1) return ctx.fail(`t=${t} is outside 0..1 (exclusive). To place a node halfway along its length use { at: { arc: 0.5 } }`);
      const node = splitSegmentAt(layer, path, seg, t);
      return { created: [node.id], t };
    },
  });

  registry.define({
    name: 'insertNodeAtExtremum',
    inverse: 'deleteNodes',
    namespace: 'node',
    summary: 'Insert a node at the first horizontal or vertical extremum inside a curve segment.',
    args: { type: 'object', properties: {
      segment: S.segment, axis: { enum: ['x', 'y', 'any'] },
      at: { type: 'object', description: 'Set by Stemma: the t in each master, decided once so they keep one structure', additionalProperties: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1 } },
    }, required: ['segment'], additionalProperties: false },
    effects: { structural: true },
    masters: 'all',
    example: { segment: 's7', axis: 'any' },
    // One extremum for every master, so none gets a node another lacks or has on another extremum (#503).
    resolveArgs(layer, args, _env, layers) {
      if (!layers || Object.keys(layers).length < 2) return args;
      if (args.at) {
        // A caller's at must fit every layer that has the curve, or none is split.
        for (const [target, l] of Object.entries(layers)) {
          const problem = segmentLookup(l, args.segment).seg?.type === 'cubic' ? atProblem(args.at, target) : null;
          if (problem) throw new Error(`insertNodeAtExtremum: ${problem}`);
        }
        return args;
      }
      const at = sameExtremum(layer, layers, args.segment, args.axis);
      return at ? { ...args, at } : args;
    },
    run(layer, { segment, axis = 'any', at }, ctx) {
      const { path, seg } = mustSegment(layer, segment, ctx);
      if (seg.type !== 'cubic') return ctx.fail(`segment ${segment} is a ${seg.type}; only curves have interior extrema`);
      const c = segmentCubic(path, seg);
      const extrema = extremaOn(c, axis);
      const problem = at ? atProblem(at, ctx.env.target) : null;
      if (problem) return ctx.fail(problem);
      const t = at ? at[ctx.env.target] : firstExtremum(extrema)?.t;
      if (t == null) {
        ctx.warn('noExtremum', `segment ${segment} has no extremum inside it`, [segment]);
        return { created: [] };
      }
      if (at && !extrema.some((e) => e.t === t)) ctx.warn('noExtremum', `segment ${segment} does not have the extremum another master has, or has it too near an end; its node goes in at t=${Math.round(t * 1000) / 1000}, so the masters keep one structure`, [segment]);
      const node = splitSegmentAt(layer, path, seg, t);
      return { created: [node.id], t };
    },
  });

  registry.define({
    name: 'deleteNodes',
    namespace: 'node',
    summary: 'Delete nodes, keep the path closed and refit one curve through the removed span (least squares on 32 samples).',
    args: { type: 'object', properties: { ids: S.ids }, required: ['ids'], additionalProperties: false },
    effects: { structural: true, destructive: true },
    masters: 'all',
    example: { ids: ['n9'] },
    run(layer, { ids }, ctx) {
      mustPoints(layer, ids, ctx);
      const removed = [];
      for (const id of ids) {
        const hit = findPoint(layer, id);
        // Checked above, so it went earlier in this call: named twice, or a handle an earlier delete took with its node.
        if (!hit) continue;
        if (hit.point.kind === 'handle') { ctx.warn('notANode', `${id} is a handle; use retract to remove handles`, [id]); continue; }
        deleteOneNode(layer, hit, ctx);
        removed.push(id);
      }
      return { removed };
    },
  });

  const moveArgs = {
    type: 'object',
    properties: {
      ids: S.ids,
      dx: S.number,
      dy: S.number,
      keepHandles: { type: 'boolean', description: 'Adjacent handles move with their node (default true). Option-drag sets false.' },
      preserveCurvature: { type: 'boolean', description: 'Scale nearby unselected handles in proportion (Ctrl-Opt drag).' },
    },
    required: ['ids', 'dx', 'dy'],
    additionalProperties: false,
  };

  // moveNodes runs on every pointer move of a drag, so it is written to stay
  // linear in the size of the layer: segments are derived once per path, and
  // only nodes next to a moved point are revisited. 20 of 500 nodes moves in
  // well under a millisecond (it took 23 ms when each node re-derived its path).
  const moveRun = (layer, { ids, dx, dy, keepHandles = true, preserveCurvature = false }, ctx) => {
    const selected = new Set(ids);
    const moved = new Set();
    // Counts the named points met in the one pass below, so a missing id costs a drag nothing.
    let found = 0;
    // Ctrl-Opt drag needs the positions from before the move, nothing else.
    const before = preserveCurvature ? layer.paths.map((path) => path.points.map((p) => ({ x: p.x, y: p.y }))) : null;
    const sidesByPath = [];
    for (const path of layer.paths) {
      const P = path.points;
      let sides = null;
      for (let i = 0; i < P.length; i++) {
        const p = P[i];
        if (!selected.has(p.id)) continue;
        found++;
        if (!moved.has(p.id)) { p.x += dx; p.y += dy; moved.add(p.id); }
        if (p.kind === 'node' && keepHandles) {
          sides ??= nodeSidesTable(path);
          const s = sides[i];
          for (const side of [s.in, s.out]) {
            if (side?.handle === undefined) continue;
            const h = P[side.handle];
            if (!moved.has(h.id)) { h.x += dx; h.y += dy; moved.add(h.id); }
          }
        }
      }
      sidesByPath.push(sides);
    }
    // A named point that is not here refuses the whole move (the draft is thrown away).
    if (found < selected.size) mustPoints(layer, ids, ctx);
    if (preserveCurvature) scaleNearbyHandles(layer, before, selected);
    // Re-apply continuity at smooth nodes next to moved points (tangent nodes follow their lines).
    layer.paths.forEach((path, pi) => {
      const P = path.points;
      // A path with nothing moved needs no pass.
      if (!P.some((p) => moved.has(p.id))) return;
      const sides = (sidesByPath[pi] ??= nodeSidesTable(path));
      for (let i = 0; i < P.length; i++) {
        const p = P[i];
        if (p.kind !== 'node' || p.nodeType === 'corner') continue;
        // Option-drag: the spec keeps this node's handles exactly where they were.
        if (!keepHandles && selected.has(p.id)) continue;
        const s = sides[i];
        const near = moved.has(p.id)
          || (s.in?.line !== undefined && moved.has(P[s.in.line].id))
          || (s.out?.line !== undefined && moved.has(P[s.out.line].id));
        if (near) enforceNode(path, i, 'in', s);
      }
    });
    return { moved: [...moved] };
  };

  registry.define({
    name: 'moveNodes',
    namespace: 'node',
    summary: 'Move points by dx, dy. Nodes carry their handles unless keepHandles is false; a selected handle moves once.',
    args: moveArgs,
    effects: {},
    masters: 'local',
    example: { ids: ['n3'], dx: 0, dy: 8, keepHandles: true },
    run: (layer, args, ctx) => moveRun(layer, /** @type {any} */ (args), ctx),
  });

  registry.define({
    name: 'nudgeNodes',
    aliases: ['nudge'],
    namespace: 'node',
    summary: 'Nudge points with the arrow keys: 1 unit, Shift 10, Cmd 100.',
    args: {
      type: 'object',
      properties: { ids: S.ids, dx: S.number, dy: S.number, preserveCurvature: S.bool },
      required: ['ids', 'dx', 'dy'],
      additionalProperties: false,
    },
    effects: {},
    masters: 'local',
    example: { ids: ['n3'], dx: 10, dy: 0 },
    run: (layer, args, ctx) => moveRun(layer, /** @type {any} */ ({ ...args, keepHandles: true }), ctx),
  });

  registry.define({
    name: 'setNodeType',
    namespace: 'node',
    summary: 'Set nodes to corner, smooth or g2 (super-smooth). Smooth snaps both handles to their length-weighted mean angle; keepShape only marks nodes that are already within 0.5 degrees.',
    args: {
      type: 'object',
      properties: { ids: S.ids, type: { enum: ['corner', 'smooth', 'g2', 'toggle'] }, keepShape: S.bool },
      required: ['ids', 'type'],
      additionalProperties: false,
    },
    effects: { structural: true, idempotent: true },
    masters: 'all',
    example: { ids: ['n4'], type: 'smooth' },
    run(layer, { ids, type, keepShape = false }, ctx) {
      mustPoints(layer, ids, ctx);
      const changed = [];
      for (const id of ids) {
        const hit = findPoint(layer, id);
        if (!hit || hit.point.kind !== 'node') { ctx.warn('notANode', `${id} is not a node`, [id]); continue; }
        const { path, index: i, point: node } = hit;
        let want = type;
        if (type === 'toggle') want = node.nodeType === 'corner' ? 'smooth' : 'corner';
        if (want === 'corner') { node.nodeType = 'corner'; changed.push(id); continue; }
        const s = nodeSides(path, i);
        const hasIn = s.in?.handle !== undefined, hasOut = s.out?.handle !== undefined;
        if (!hasIn && !hasOut) {
          ctx.warn('cannotSmooth', `${id} sits between two lines, so it stays a corner`, [id]);
          continue;
        }
        if (!hasIn || !hasOut) {
          // Tangent: one side is a line.
          node.nodeType = want === 'g2' ? 'g2' : 'tangent';
          if (!keepShape) enforceNode(path, i, s.in?.line !== undefined ? 'in' : 'out');
          changed.push(id);
          continue;
        }
        const P = path.points;
        const hin = P[s.in.handle], hout = P[s.out.handle];
        const vin = sub(node, hin), vout = sub(hout, node);
        const lin = len(vin), lout = len(vout);
        if (keepShape) {
          const off = Math.abs(signedTurn(vin, vout));
          if (off > 0.5) { ctx.warn('notCollinear', `${id} handles are ${off.toFixed(1)}° from collinear, kept as corner`, [id]); continue; }
          node.nodeType = want;
          changed.push(id);
          continue;
        }
        const mean = norm(add(scale(norm(vin), lin), scale(norm(vout), lout)));
        if (len(mean) > 0) {
          Object.assign(hin, sub(node, scale(mean, lin)));
          Object.assign(hout, add(node, scale(mean, lout)));
        }
        node.nodeType = want;
        if (want === 'g2' && !solveG2(path, i)) ctx.warn('g2NoSolution', `${id}: no position between its handles matches curvature; kept smooth`, [id]);
        changed.push(id);
      }
      return { changed };
    },
  });

  registry.define({
    name: 'alignPoints',
    namespace: 'node',
    summary: 'Align points on one axis to their mean position.',
    args: { type: 'object', properties: { ids: S.ids, axis: { enum: ['x', 'y'] } }, required: ['ids', 'axis'], additionalProperties: false },
    effects: {},
    masters: 'local',
    example: { ids: ['n3', 'n7'], axis: 'y' },
    run(layer, { ids, axis }, ctx) {
      const idx = pointIndex(layer);
      const pts = ids.map((id) => idx.get(id)).filter(Boolean).map(([pi, i]) => layer.paths[pi].points[i]);
      if (pts.length < 2) return ctx.fail('needs at least two existing points');
      const mean = pts.reduce((s, p) => s + p[axis], 0) / pts.length;
      for (const p of pts) p[axis] = mean;
      return { value: mean };
    },
  });
}

function segmentLookup(layer, segId) {
  for (const path of layer.paths) {
    const seg = segmentsOf(path).find((s) => segIdFor(path.points[s.end].id) === segId);
    if (seg) return { path, seg };
  }
  return {};
}

/** A cubic's extrema on an axis, or on both, in the order the curve meets them. @param {Cubic} c @param {string} [axis] */
const extremaOn = (c, axis = 'any') => /** @type {const} */ (['x', 'y']).filter((k) => axis === 'any' || axis === k)
  .flatMap((k) => cubicExtrema(c, k).map((t) => ({ t, key: k + extremumSide(c, k, t) }))).sort((a, b) => a.t - b.t);

/** An extremum far enough from the segment's ends to be more than rounding there (EXTREMUM_MARGIN). @param {{ t: number }} e */
const clear = (e) => insideMargin(e.t);
/** The first extremum clear of the ends, or else the first. @param {{ t: number, key: string }[]} extrema */
const firstExtremum = (extrema) => extrema.find(clear) ?? extrema[0];

/** What is wrong with a caller's at for a layer, or null. @param {Record<string, any>} at @param {string} target */
function atProblem(at, target) {
  const t = at[target], fix = 'leave at out and insertNodeAtExtremum decides it from every master';
  if (t == null) return `at has no entry for layer ${target}; ${fix}`;
  return typeof t === 'number' && t > 0 && t < 1 ? null : `at.${target} is ${JSON.stringify(t)}, not a number between 0 and 1 (exclusive); ${fix}`;
}

/**
 * Where each layer takes its node for one extremum, told apart by its axis and side: the first the edited layer has
 * clear of the ends, or else the first another has, or else one at an end. A layer without it, or with it at an end
 * where others have it clear, takes the mean t of those that have it. Null where none has one.
 * @param {Layer} layer the edited layer
 * @param {Record<string, Layer>} layers
 * @param {string} segment @param {string} [axis]
 * @returns {Record<string, number> | null}
 */
function sameExtremum(layer, layers, segment, axis) {
  /** @param {Layer} l */
  const of = (l) => {
    const { path, seg } = segmentLookup(l, segment);
    return seg?.type === 'cubic' ? extremaOn(segmentCubic(path, seg), axis) : null;
  };
  const found = Object.entries(layers).flatMap(([target, l]) => { const extrema = of(l); return extrema ? [{ target, extrema }] : []; });
  const lists = [of(layer) ?? [], ...found.map((f) => f.extrema)];
  const first = lists.flatMap((l) => l.filter(clear).slice(0, 1))[0] ?? lists.flat()[0];
  if (!first) return null;
  const own = found.map((f) => f.extrema.find((e) => e.key === first.key && (clear(e) || !clear(first)))?.t);
  const have = own.filter((t) => t != null);
  const mean = have.reduce((sum, t) => sum + t, 0) / have.length;
  return Object.fromEntries(found.map((f, i) => [f.target, own[i] ?? mean]));
}

/** Remove one node, refitting the curve over its two segments. */
function deleteOneNode(layer, hit, ctx) {
  const { path, index: i } = hit;
  const P = path.points;
  const { incoming, outgoing } = segmentsAtNode(path, i);
  if (!path.closed && (!incoming || !outgoing)) {
    // End of an open path: drop the node and the handles of its one segment.
    const seg = incoming ?? outgoing;
    const drop = new Set([i, ...(seg ? seg.handles : [])]);
    path.points = P.filter((_, k) => !drop.has(k));
    if (path.points.filter((p) => p.kind === 'node').length < 2) removePath(layer, path, ctx);
    return;
  }
  if (!incoming || !outgoing) return;
  const nodesLeft = P.filter((p) => p.kind === 'node').length - 1;
  if (nodesLeft < 2) { removePath(layer, path, ctx); return; }
  const a = incoming.start, b = outgoing.end;
  if (incoming.type === 'line' && outgoing.type === 'line') {
    replaceBetween(path, a, b, []);
    return;
  }
  const fit = fitTwoCubics(segmentCubic(path, incoming), segmentCubic(path, outgoing));
  const h0 = incoming.type === 'cubic' ? P[incoming.handles[0]] : { id: newHandleId(layer), kind: 'handle' };
  const h1 = outgoing.type === 'cubic' ? P[outgoing.handles[1]] : { id: newHandleId(layer), kind: 'handle' };
  Object.assign(h0, { x: fit[1].x, y: fit[1].y });
  Object.assign(h1, { x: fit[2].x, y: fit[2].y });
  replaceBetween(path, a, b, [h0, h1]);
}

function newHandleId(layer) {
  layer.seq = (layer.seq ?? 0) + 1;
  return `h${layer.seq}`;
}

function removePath(layer, path, ctx) {
  layer.paths = layer.paths.filter((p) => p !== path);
  ctx.warn('pathRemoved', `${path.id} had fewer than two nodes left and was removed`, [path.id]);
}

/**
 * Ctrl-Opt drag: handles of unselected neighbouring segments scale with the
 * change of their segment's chord, so the curve keeps its fullness.
 */
function scaleNearbyHandles(layer, before, selected) {
  layer.paths.forEach((path, pi) => {
    const O = before[pi];
    if (!O || O.length !== path.points.length) return;
    for (const seg of segmentsOf(path)) {
      if (seg.type !== 'cubic') continue;
      const P = path.points;
      const [s, e] = [seg.start, seg.end];
      const sMoved = selected.has(P[s].id), eMoved = selected.has(P[e].id);
      if (sMoved === eMoved) continue;
      const oldChord = sub(O[e], O[s]), newChord = sub(P[e], P[s]);
      const ol = len(oldChord);
      if (ol < 1e-6) continue;
      const ratio = len(newChord) / ol;
      const rot = (angleOf(newChord) - angleOf(oldChord)) * Math.PI / 180;
      for (const [hk, nk] of [[seg.handles[0], s], [seg.handles[1], e]]) {
        if (selected.has(P[hk].id)) continue;
        const v = sub(O[hk], O[nk]);
        const r = { x: (v.x * Math.cos(rot) - v.y * Math.sin(rot)) * ratio, y: (v.x * Math.sin(rot) + v.y * Math.cos(rot)) * ratio };
        Object.assign(P[hk], add(P[nk], r));
      }
    }
  });
}

export { dist };
