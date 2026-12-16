// Checkers for the invariant and effect kinds of the prototype's operation contracts
// (kimgranlund/stemma-prototype ontology/schemes/operation.json; the kinds are listed in
// its registry/vocabulary.json, ontology.contract.kinds). Shared by test/contracts.test.js
// and the `contract` assertion in evals/run.mjs.
//
// A checker compares a layer before and after an operation and returns null when the kind
// is unchanged, or a sentence saying what changed. An invariant passes when its checker
// returns null; an effect is observed when it does not.
//
// A kind's text differs between contracts ("point-positions" is every point when a contour
// is reversed, only the segment's nodes when handles are balanced), so each checker takes
// a reading: { points: 'all' | 'nodes' | 'unselected' | 'existing', modulo: 'x-translation',
// tolerance, countMay: 'fall' }. test/contracts.test.js writes the reading for each clause.

import { segmentsOf, segmentCubic, pathDirection, layerMetrics } from '../../src/core/model.js';

const findPath = (layer, id) => layer.paths.find((p) => p.id === id) ?? null;
import { cubicAt, cubicNearest } from '../../src/core/geometry.js';
import { measureLayer } from '../../src/measure/index.js';

const allPoints = (layer) => layer.paths.flatMap((p) => p.points);
const byId = (layer) => new Map(allPoints(layer).map((p) => [p.id, p]));
const countBy = (layer, kind) => allPoints(layer).filter((p) => (kind ? p.kind === kind : true)).length;

function compareCount(label, a, b, reading) {
  if (a === b) return null;
  if (reading?.countMay === 'fall' && b < a) return null;
  return `${label} ${a} -> ${b}`;
}

/** Ids whose positions the reading says must stay. */
function heldIds(before, after, reading, args) {
  const ids = new Set(allPoints(before).map((p) => p.id));
  const scope = reading?.points ?? 'all';
  if (scope === 'all' || scope === 'existing') return [...ids];
  if (scope === 'nodes') return [...ids].filter((id) => byId(before).get(id).kind === 'node');
  if (scope === 'unselected') {
    const sel = new Set(args?.ids ?? []);
    return [...ids].filter((id) => !sel.has(id));
  }
  throw new Error(`unknown points reading ${scope}`);
}

/** Outline samples of a layer, 16 per segment, optionally shifted. */
function samples(layer, dx = 0) {
  const out = [];
  for (const path of layer.paths) for (const seg of segmentsOf(path)) {
    const c = segmentCubic(path, seg);
    for (let i = 0; i <= 16; i++) { const p = cubicAt(c, i / 16); out.push({ x: p.x + dx, y: p.y }); }
  }
  return out;
}
function cubicsOf(layer, dx = 0) {
  return layer.paths.flatMap((path) => segmentsOf(path).map((seg) => segmentCubic(path, seg).map((p) => ({ x: p.x + dx, y: p.y }))));
}
/** Sampled two-way distance between two outlines (an approximate Hausdorff distance). */
export function outlineDistance(a, b, dxB = 0) {
  const ca = cubicsOf(a), cb = cubicsOf(b, dxB);
  let worst = 0;
  const far = (pts, cubics) => {
    for (const p of pts) {
      let best = Infinity;
      for (const c of cubics) best = Math.min(best, cubicNearest(c, p, 16).distance);
      worst = Math.max(worst, best);
    }
  };
  if (!ca.length || !cb.length) return ca.length === cb.length ? 0 : Infinity;
  far(samples(b, dxB), ca);
  far(samples(a), cb);
  return worst;
}

const segTypes = (path) => segmentsOf(path).map((s) => s.type).join(',');
const smoothNodes = (layer) => {
  const m = measureLayer(layer).nodes;
  return new Map([...m.values()].map((n) => [n.id, n.isCorner ? 'corner' : 'smooth']));
};

export const KINDS = {
  'point-count': (b, a, { reading }) => compareCount('points', countBy(b), countBy(a), reading),
  'on-curve-point-count': (b, a, { reading }) => compareCount('nodes', countBy(b, 'node'), countBy(a, 'node'), reading),
  'off-curve-point-count': (b, a, { reading }) => compareCount('handles', countBy(b, 'handle'), countBy(a, 'handle'), reading),
  'contour-count': (b, a) => (b.paths.length === a.paths.length ? null : `paths ${b.paths.length} -> ${a.paths.length}`),
  /** The stored order of the contours, by path id. */
  'contour-order': (b, a) => (b.paths.map((p) => p.id).join() === a.paths.map((p) => p.id).join() ? null : `order ${b.paths.map((p) => p.id).join(' ')} -> ${a.paths.map((p) => p.id).join(' ')}`),

  /** Points present before and after keep their order within each path that survives. */
  'point-order': (b, a) => {
    for (const pb of b.paths) {
      const pa = findPath(a, pb.id);
      if (!pa) continue;
      const keep = new Set(pa.points.map((p) => p.id));
      const was = pb.points.map((p) => p.id).filter((id) => keep.has(id));
      const now = pa.points.map((p) => p.id).filter((id) => was.includes(id));
      if (was.join() !== now.join()) return `${pb.id} order ${was.join(' ')} -> ${now.join(' ')}`;
    }
    return null;
  },
  'start-point': (b, a) => {
    for (const pb of b.paths) {
      const pa = findPath(a, pb.id);
      if (pa && pa.points[0]?.id !== pb.points[0]?.id) return `${pb.id} starts at ${pb.points[0]?.id} -> ${pa.points[0]?.id}`;
    }
    return null;
  },
  'segment-types': (b, a) => {
    for (const pb of b.paths) {
      const pa = findPath(a, pb.id);
      if (pa && segTypes(pa) !== segTypes(pb)) return `${pb.id} segments ${segTypes(pb)} -> ${segTypes(pa)}`;
    }
    return null;
  },
  direction: (b, a) => {
    for (const pb of b.paths) {
      const pa = findPath(a, pb.id);
      if (pa && pb.closed && pa.closed && pathDirection(pa) !== pathDirection(pb)) return `${pb.id} runs ${pathDirection(pb)} -> ${pathDirection(pa)}`;
    }
    return null;
  },
  'point-positions': (b, a, { reading, args }) => {
    const after = byId(a), before = byId(b);
    for (const id of heldIds(b, a, reading, args)) {
      const p = before.get(id), q = after.get(id);
      if (!q) { if (reading?.points === 'existing') return `${id} was removed`; continue; }
      if (Math.hypot(p.x - q.x, p.y - q.y) > (reading?.tolerance ?? 1e-9)) return `${id} moved (${p.x}, ${p.y}) -> (${q.x}, ${q.y})`;
    }
    return null;
  },
  shape: (b, a, { reading }) => {
    let dx = 0;
    if (reading?.modulo === 'x-translation') {
      const mb = layerMetrics(b), ma = layerMetrics(a);
      if (mb.left !== null && ma.left !== null) dx = mb.left - ma.left;
    }
    const d = outlineDistance(b, a, dx);
    return d <= (reading?.tolerance ?? 0.01) ? null : `outline moved up to ${d.toFixed(3)} units`;
  },
  sidebearings: (b, a) => {
    const mb = layerMetrics(b), ma = layerMetrics(a);
    const near = (x, y) => (x === null || y === null ? x === y : Math.abs(x - y) <= 1e-9);
    return near(mb.left, ma.left) && near(mb.right, ma.right) ? null : `sidebearings ${mb.left}/${mb.right} -> ${ma.left}/${ma.right}`;
  },
  /** Tangent continuity: nodes keep being corners or smooth joins (G1 or better). */
  'geometric-continuity': (b, a) => {
    const sb = smoothNodes(b), sa = smoothNodes(a);
    for (const [id, kind] of sb) if (sa.has(id) && sa.get(id) !== kind) return `${id} ${kind} -> ${sa.get(id)}`;
    return null;
  },
};

/**
 * Kinds the contracts use that need data a single layer does not have (other masters,
 * kerning, components) or that no checker here can decide yet. A clause of only these
 * kinds is counted, not checked.
 */
export const NOT_CHECKABLE = new Set([
  'master-compatibility', 'source-masters', 'kerning-values', 'kerning-groups', 'base-glyph',
  'own-contours', 'stem-thickness', 'filled-shape', 'other',
]);

/** Every kind the prototype defines must be one or the other, so a new kind fails loudly. */
export function classify(kind) {
  if (KINDS[kind]) return 'checkable';
  if (NOT_CHECKABLE.has(kind)) return 'not-checkable';
  throw new Error(`unknown contract kind "${kind}": add a checker or list it in NOT_CHECKABLE`);
}

/**
 * Check one contract on one before/after pair. readings: { [kind]: reading } for invariants,
 * and include: { [condition text]: true } to opt in a conditional invariant whose condition
 * the caller guarantees. Returns { problems, checked, skipped, effects } where effects maps each
 * checkable effect kind to whether a change was observed.
 */
export function checkContract(contract, before, after, { args, readings = {}, include = {}, effectReadings = {} } = {}) {
  const problems = [], checked = [], skipped = [];
  for (const clause of contract.invariants ?? []) {
    for (const kind of clause.kinds ?? []) {
      const cls = classify(kind);
      if (!clause.preserved) { skipped.push({ kind, why: 'not preserved' }); continue; }
      if (clause.condition && !include[clause.condition]) { skipped.push({ kind, why: `condition: ${clause.condition}` }); continue; }
      if (cls === 'not-checkable') { skipped.push({ kind, why: 'not checkable' }); continue; }
      checked.push(kind);
      const p = KINDS[kind](before, after, { args, reading: readings[kind] });
      if (p) problems.push(`${kind} (${clause.text}): ${p}`);
    }
  }
  const effects = {};
  for (const clause of contract.effect ?? []) {
    for (const kind of clause.kinds ?? []) {
      if (classify(kind) !== 'checkable') continue;
      effects[kind] = KINDS[kind](before, after, { args, reading: effectReadings[kind] }) !== null;
    }
  }
  return { problems, checked, skipped, effects };
}
