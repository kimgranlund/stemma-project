// Path booleans and curve fitting behind one interface.
//
//   pathOps.union(paths)                     overlap removal: { paths, source, changed }
//   pathOps.boolean(subject, clip, op)       op: union | intersection | difference | xor
//   pathOps.fit(points, { tolerance })       points to cubics
//   pathOps.use(backend)                     swap the implementation
//
// The default backend is pure JS (src/pathops/js). A WebAssembly backend can
// be dropped in with use() as long as it keeps the same contract: plain data
// in and out, nothing mutated, and the source map from every output node back
// to a source node or to the two source segments that cross there.
// scripts/bench-ink-outline.mjs times the 200-glyph ink-outline pass so the
// two can be compared on the same work.
//
// Everything here is a pure function of plain data, so it runs the same in a
// Web Worker as on the main thread.

import { booleanOp } from './js/boolean.js';
import { fitPoints, cubicsToSpec } from './js/fit.js';

export const jsBackend = Object.freeze({
  name: 'js',
  boolean: booleanOp,
  fit: fitPoints,
});

let backend = jsBackend;

export const pathOps = {
  get backend() { return backend.name; },
  /** Replace the implementation. Returns the previous one. */
  use(next) {
    for (const k of ['name', 'boolean', 'fit']) if (!next?.[k]) throw new Error(`A path-ops backend needs ${k}`);
    const prev = backend;
    backend = next;
    return prev;
  },
  boolean(subject, clip, op = 'union') { return backend.boolean(subject, clip, op); },
  union(paths) { return backend.boolean(paths, [], 'union'); },
  fit(points, opts) { return backend.fit(points, opts); },
  cubicsToSpec,
};

// ------------------------------------------------------------ the ink outline

const inkCache = new WeakMap();

/**
 * The ink outline of a layer: the union of its closed paths, computed in
 * memory and never saved. Open paths pass through. Cached per layer object,
 * which is per layer revision because layers are immutable.
 *   { layer, source: Map(nodeId -> { node } | { junction }), changed }
 */
export function inkOutline(layer) {
  const hit = inkCache.get(layer);
  if (hit && hit.backend === backend) return hit;
  const closed = layer.paths.filter((p) => p.closed);
  const open = layer.paths.filter((p) => !p.closed);
  const r = backend.boolean(closed, [], 'union');
  const out = {
    layer: { glyph: layer.glyph, masterId: layer.masterId, width: layer.width, seq: layer.seq, paths: [...r.paths, ...open] },
    source: r.source,
    changed: r.changed,
    backend,
  };
  inkCache.set(layer, out);
  return out;
}
