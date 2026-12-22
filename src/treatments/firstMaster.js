// A glyph's first master, which the treatments that count from it (the inline, and the flow pattern of fill with
// lines) match every other layer to, so that the glyph's layers interpolate; whether its parts come in another order in a
// later layer (movedPaths); and whether the first master is itself the one that differs (oddFirst).

import { PAIRING_MARGIN } from '../core/checks.js';

/**
 * The glyph's first master's layer, when it is not this one. The layer drawn is the env's (`layer`, such as 'm1~i1'),
 * so an intermediate layer of the first master matches the first too; without it, the layer's own master.
 * @param {any} layer @param {any} env
 */
export function firstLayer(layer, env) {
  const layers = layer && env?.glyphs?.[layer.glyph]?.layers;
  const first = layers ? Object.keys(layers)[0] : null;
  return first && first !== (env?.layer ?? layer.masterId) ? layers[first] : null;
}

/** The layer drawn, by name: its master's, or an intermediate layer's ('Light~i1 ({500})'). @param {any} layer @param {any} env */
export const layerName = (layer, env) => env?.sources?.find((/** @type {any} */ s) => s.target === env.layer)?.name ?? env?.master?.name ?? layer.masterId;

/** Under this squared distance, a hundredth of the glyph's box, a path is where its pair is. */
const IN_PLACE = 1e-4;

/**
 * Each path's box, by its nodes, as [left, bottom, right, top] in the box of them all, which runs from 0 to 1.
 * @param {any[]} paths
 */
function boxesOf(paths) {
  const boxes = paths.map((path) => {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of path.points) {
      if (p.kind !== 'node') continue;
      if (p.x < b[0]) b[0] = p.x;
      if (p.y < b[1]) b[1] = p.y;
      if (p.x > b[2]) b[2] = p.x;
      if (p.y > b[3]) b[3] = p.y;
    }
    return b;
  });
  const all = [Infinity, Infinity, -Infinity, -Infinity];
  for (const b of boxes) for (let k = 0; k < 4; k++) all[k] = k < 2 ? Math.min(all[k], b[k]) : Math.max(all[k], b[k]);
  const w = all[2] - all[0] || 1, h = all[3] - all[1] || 1;
  return boxes.map((b) => [(b[0] - all[0]) / w, (b[1] - all[1]) / h, (b[2] - all[0]) / w, (b[3] - all[1]) / h]);
}

/**
 * The paths, by their place in the lists, that change places among themselves between two lists paired by place: each lies
 * nearest to where another of the first list does, following them from one to the next comes back round, and so paired
 * they are at least PAIRING_MARGIN times closer, the margin `check` uses for a path's start. So a part that a design
 * moves or resizes is not taken for another. `check`, which pairs paths by place, says nothing of these. Places are
 * compared by box, as landmarks does, which tells a counter from the path round it. Lists of one length.
 * @param {any[]} ref @param {any[]} own @returns {Set<number>}
 */
export function movedPaths(ref, own) {
  /** @type {Set<number>} */
  const moved = new Set();
  if (own.length < 2) return moved;
  const A = boxesOf(ref), B = boxesOf(own);
  const apart = (/** @type {number} */ i, /** @type {number} */ j) => { let s = 0; for (let k = 0; k < 4; k++) s += (A[i][k] - B[j][k]) ** 2; return s; };
  /** For each path that lies nearest to where another of the first list does: which, and how near. @type {Map<number, { at: number, d: number }>} */
  const to = new Map();
  for (let j = 0; j < B.length; j++) {
    let at = j, d = apart(j, j);
    if (!(d > IN_PLACE)) continue;
    for (let i = 0; i < A.length; i++) { const e = apart(i, j); if (e < d) { d = e; at = i; } }
    if (at !== j) to.set(j, { at, d });
  }
  for (const start of to.keys()) {
    if (moved.has(start)) continue;
    const round = [start];
    let asIs = apart(start, start), swapped = 0;
    for (let next = to.get(start); next && round.length <= to.size; next = to.get(next.at)) {
      swapped += next.d;
      if (next.at === start) { if (swapped * PAIRING_MARGIN ** 2 < asIs) for (const k of round) moved.add(k); break; }
      round.push(next.at);
      asIs += apart(next.at, next.at);
    }
  }
  return moved;
}

/**
 * The first master's name, when it is the odd one out: a later layer does not match it, and that layer and the
 * masters that match the layer are more than half of the glyph's. Then what to mend is the first master, not each of them.
 * @param {any} layer @param {any} env @param {(other: any) => boolean} alike whether another master matches this layer
 * @returns {string | null}
 */
export function oddFirst(layer, env, alike) {
  const [[id], ...later] = Object.entries(env.glyphs[layer.glyph].layers);
  const others = later.filter(([mid]) => mid !== (env.layer ?? layer.masterId)).map(([, l]) => l);
  const same = 1 + others.filter(alike).length;
  return same * 2 > others.length + 2 ? env.masters?.[id]?.name ?? id : null;
}
