// The chamfer (a bevel): a corner cut off by a straight line.
//
//   ─────────────●C          ─────────●A             A (C's id) and B lie
//                │    =>                ╲            length back from C along
//                │                       ●B          each side, measured along
//                │                       │           the side when it is curved.
//
// Inside and outside corners are cut alike; inside, the cut fills the corner
// with ink. Each corner adds one node and no handles whatever the numbers, so
// masters stay compatible. plan() only reads; apply() edits a draft in place.

import { round1 as round } from '../core/geometry.js';
import { cornerToCut, resolveCut, fitsSides, cutBack } from './cornerCut.js';

export const chamfer = {
  id: 'chamfer',
  label: 'Chamfers',
  targetKind: 'corner',
  summary: 'Cut a corner off with a straight line, the same length back along each side.',
  appliesTo: 'corners, inside or outside, with straight or curved sides',
  // With no target: every outside corner of the glyph in view, as roundCorner.
  defaultTarget: '@current / all >> corner[convex]',
  params: {
    type: 'object',
    properties: {
      length: { description: "How far back from the corner the cut starts, along each side: 10, '0.25stem', '1%em', or { Light: 8, Bold: 14 }" },
      minTurn: { type: 'number', minimum: 0, maximum: 180, description: 'Skip corners that turn less than this many degrees' },
    },
    additionalProperties: false,
  },
  plan,
  apply,
};

/**
 * Check one corner and resolve its length. Changes nothing.
 * Returns { ok: true, length, cut, turn, stem } or { ok: false, reason }.
 * @param {any} layer @param {string} nodeId @param {Record<string, any>} [params] @param {any} [env]
 */
function plan(layer, nodeId, params = {}, env = {}) {
  const c = cornerToCut(layer, nodeId, params);
  if (!c.ok) return c;
  const r = resolveCut('length', params.length, c.stem, env, nodeId);
  if (r.reason !== undefined) return { ok: false, reason: r.reason };
  const tooLong = fitsSides(c.g, r.value, `length ${round(r.value)}u`);
  if (tooLong) return { ok: false, reason: tooLong };
  return { ok: true, length: r.value, cut: r.value, turn: c.turn, stem: c.stem };
}

/**
 * Cut the corner off in a draft layer (mutates it). `r` is a successful plan().
 * Returns { ok, added: [new node ids], reason }.
 * @param {any} draft @param {string} nodeId @param {any} r
 */
function apply(draft, nodeId, r) {
  const cut = cutBack(draft, nodeId, r.cut, r.turn);
  if ('reason' in cut) return { ok: false, reason: cut.reason };
  cut.C.nodeType = 'corner';
  cut.B.nodeType = 'corner';
  return { ok: true, added: [cut.B.id] };
}
