// The round corner (a fillet): a corner replaced by an arc of a given radius.
//
//   ─────────────●C          ─────────●A╮            d = radius · tan(turn / 2)
//                │    =>                 ╰╮          back from C along each side;
//                │                         ●B        A (C's id) and B are joined
//                │                         │         by one cubic arc.
//
// On two straight sides the arc is the usual one-cubic circle of that radius,
// tangent to both sides. On a curved side the cut is d along the curve and the
// arc is fitted to the side's direction where it is cut, so both joins stay
// smooth (G1) and the radius drawn is the one a circle through A and B with
// those tangents has: applied reports it as drawnRadius. Inside and outside
// corners are rounded alike; inside, the arc fills the corner with ink.
// Glyphs' Round Corners filter and RoundCorner parameter do the same job
// (Glyphs 4 Handbook, Filters > Round Corners; checked 2026-12-16 through
// stemma-prototype registry/features/glyphs/round-corners-filter.json).
//
// Each corner adds one node and two handles whatever the numbers, so masters
// stay compatible. plan() only reads; apply() edits a draft in place.

import { add, scale, sub, round1 as round } from '../core/geometry.js';
import { newId } from '../core/model.js';
import { cornerToCut, resolveCut, fitsSides, cutPoint, cutBack, arcBetween } from './cornerCut.js';

/** @import { Point } from '../core/types.js' */

export const roundCorner = {
  id: 'roundCorner',
  label: 'Round corners',
  targetKind: 'corner',
  summary: 'Replace a corner with an arc of a given radius, tangent to both sides.',
  appliesTo: 'corners, inside or outside, with straight or curved sides',
  // With no target: every outside corner of the glyph in view, as Glyphs' Round Corners filter
  // rounds all outward corners unless some are selected (source above).
  defaultTarget: '@current / all >> corner[convex]',
  params: {
    type: 'object',
    properties: {
      radius: { description: "The arc's radius: 10, '0.25stem', '1%em', or { Light: 8, Bold: 14 }" },
      minTurn: { type: 'number', minimum: 0, maximum: 180, description: 'Skip corners that turn less than this many degrees' },
    },
    additionalProperties: false,
  },
  plan,
  apply,
};

/**
 * Check one corner and resolve its radius. Changes nothing.
 * Returns { ok: true, radius, cut, turn, sign, stem, drawnRadius } or { ok: false, reason }.
 * @param {any} layer @param {string} nodeId @param {Record<string, any>} [params] @param {any} [env]
 */
function plan(layer, nodeId, params = {}, env = {}) {
  const c = cornerToCut(layer, nodeId, params);
  if (!c.ok) return c;
  const r = resolveCut('radius', params.radius, c.stem, env, nodeId);
  if (r.reason !== undefined) return { ok: false, reason: r.reason };
  const radius = r.value;
  const cut = radius * Math.tan((c.turn * Math.PI) / 360);
  const tooLong = fitsSides(c.g, cut, `radius ${round(radius)}u`);
  if (tooLong) return { ok: false, reason: tooLong };
  const a = cutPoint(c.g, 'in', cut), b = cutPoint(c.g, 'out', cut);
  const arc = arcBetween(a.p, a.tan, b.p, b.tan, c.g.turn);
  if (arc.reason !== undefined) return { ok: false, reason: `${nodeId}: ${arc.reason}` };
  return { ok: true, radius, cut, turn: c.turn, sign: c.g.turn, stem: c.stem, drawnRadius: arc.radius };
}

/**
 * Round the corner in a draft layer (mutates it). `r` is a successful plan().
 * Returns { ok, added: [new point ids], reason }.
 * @param {any} draft @param {string} nodeId @param {any} r
 */
function apply(draft, nodeId, r) {
  const cut = cutBack(draft, nodeId, r.cut, r.turn);
  if ('reason' in cut) return { ok: false, reason: cut.reason };
  const { C, B, path, tA, tB } = cut;
  const arc = arcBetween(C, tA, B, tB, r.sign);
  if (arc.reason !== undefined) return { ok: false, reason: `${nodeId}: ${arc.reason}` };
  C.nodeType = cut.inIsLine ? 'tangent' : 'smooth';
  B.nodeType = cut.outIsLine ? 'tangent' : 'smooth';
  /** @type {(p: { x: number, y: number }) => Point} */
  const mk = (p) => ({ id: newId(draft, 'h'), x: p.x, y: p.y, kind: 'handle' });
  const h1 = mk(add(C, scale(tA, arc.handle))), h2 = mk(sub(B, scale(tB, arc.handle)));
  const i = path.points.findIndex((p) => p.id === nodeId);
  path.points.splice(i + 1, 0, h1, h2);
  return { ok: true, added: [B.id] };
}
