// Type quality of an outline (#339): the checks a type designer reads before asking how close a drawing
// is to its reference. Each row is { check, value, limit, pass, at }: at lists the node or segment ids
// that fail it, in the layer's own ids, so the agent can find and fix them. pass is null when the row
// cannot be judged (a stem check on a letter with fewer than two straight stems).
//
//   extremes     curves with an interior horizontal or vertical extreme (checkExtremes); none allowed
//   handles      handles that leave the triangle of their segment (checkHandleTriangle); none allowed
//   smoothness   smooth nodes whose two tangents turn by more than CORNER_TOLERANCE (a kink); none allowed
//   stems        the spread of the main straight upright stems, (widest - narrowest) / median; at most 2% or
//                1 unit. Only straight sides are paired, so a curved, traced stem is not judged here.
//   nodes        nodes a designer would not draw: a smooth node between two curves that is neither an
//                extreme nor an inflection, or a node between two lines that run on in one direction.
//                A node where a line meets a curve is a tangent node and is never counted. None allowed.
//   notches      a short edge (under a quarter of the stem, or 1/40 em without a stem) between two corners
//                that turn opposite ways: a step or spur copied from the ink's wobble. None allowed.

import { segmentsOf, segmentCubic, segmentsAtNode, segIdFor } from '../core/model.js';
import { cubicCurvature } from '../core/geometry.js';
import { checkExtremes, checkHandleTriangle } from '../core/checks.js';
import { measureLayer, CORNER_TOLERANCE } from './index.js';
import { stems } from './anatomy.js';
/** @import { Layer } from '../core/types.js' */

/** How far the straight stems of one letter may differ, as a share of their median width. */
const STEM_SPREAD = 0.02;
/** A corner this sharp or sharper bounds a notch. */
const NOTCH_TURN = 30;

/**
 * @typedef {{ check: string, value: number | null, limit: number, pass: boolean | null, at: string[], note?: string }} QualityRow
 */

/**
 * The type-quality rows of one layer's own outline.
 * @param {Layer} layer a glyph layer (its own paths; components are other glyphs)
 * @param {{ upm?: number, italicAngle?: number, stem?: number | null }} [opts] stem: the system's stem, for the notch size
 * @returns {{ rows: QualityRow[], passed: number, judged: number, failing: string[] }}
 */
export function outlineQuality(layer, { upm = 1000, italicAngle = 0, stem = null } = {}) {
  const m = measureLayer(layer);
  /** @type {QualityRow[]} */
  const rows = [];
  const none = (/** @type {string} */ check, /** @type {string[]} */ at) => rows.push({ check, value: at.length, limit: 0, pass: at.length === 0, at });

  none('extremes', checkExtremes(layer).flatMap((w) => w.ids ?? []));
  none('handles', [...new Set(checkHandleTriangle(layer).flatMap((w) => w.ids ?? []))]);
  // Coordinates are whole units, so a smooth node's handles can be off line by up to half a unit each way:
  // the turn that rounding alone makes is about atan(0.71 / length) per handle, more for short handles.
  const roundingTurn = (/** @type {number} */ length) => (length > 0 ? (Math.atan(0.71 / length) * 180) / Math.PI : 0);
  const kinks = [...m.nodes.values()].filter((n) => {
    if (n.type !== 'smooth' || n.turnAngle <= CORNER_TOLERANCE) return false;
    const lengths = [...m.handles.values()].filter((h) => h.node === n.id).map((h) => h.length);
    return n.turnAngle > Math.max(CORNER_TOLERANCE, lengths.reduce((t, l) => t + roundingTurn(l), 0));
  });
  none('smoothness', kinks.map((n) => n.id));

  // A main stem is long: at least one and a half times as long as it is wide and 35% as long as the longest
  // (a Bold n's arch stem is 110 by 300; an h's is 300 beside its 750 ascender stem). The short upright pairs
  // a bar's ends make (20 by 40 in a monoline H) are not stems a designer would match.
  const vertical = stems(layer, { upm, italicAngle }).filter((s) => s.direction === 'vertical');
  const longest = Math.max(0, ...vertical.map((s) => s.overlap));
  // A pair inside a wider stem is two overlapping paths (a bar drawn into its stem), not a stem of its own.
  const span = (/** @type {any} */ s) => { const xs = [s.a.a.x, s.a.b.x, s.b.a.x, s.b.b.x]; return [Math.min(...xs), Math.max(...xs)]; };
  const inside = (/** @type {any} */ s) => vertical.some((t) => t !== s && t.width > s.width && span(t)[0] <= span(s)[0] + 0.5 && span(s)[1] <= span(t)[1] + 0.5);
  const main = vertical.filter((s) => s.overlap >= Math.max(1.5 * s.width, 0.35 * longest) && !inside(s));
  const upright = main.map((s) => s.width);
  if (upright.length < 2) rows.push({ check: 'stems', value: null, limit: STEM_SPREAD, pass: null, at: [], note: upright.length ? 'one straight stem: nothing to compare' : 'no straight stems' });
  else {
    const sorted = [...upright].sort((a, b) => a - b);
    const median = sorted[Math.floor((sorted.length - 1) / 2)] / 2 + sorted[Math.ceil((sorted.length - 1) / 2)] / 2;
    const range = sorted[sorted.length - 1] - sorted[0];
    const spread = Math.round((range / median) * 1000) / 1000;
    // Two percent of the median, or one unit, whichever is more: whole-unit coordinates make a 40 and a 41.
    const pass = range <= Math.max(STEM_SPREAD * median, 1);
    // A failing row names the sides of the stems furthest from the median, so the agent can find them.
    const off = pass ? [] : main.filter((s) => Math.abs(s.width - median) > Math.max(STEM_SPREAD * median, 1) / 2).flatMap((s) => [s.a.from, s.a.to, s.b.from, s.b.to]).filter(Boolean);
    rows.push({ check: 'stems', value: spread, limit: STEM_SPREAD, pass, at: [...new Set(off)], note: `widths ${upright.map((w) => Math.round(w * 10) / 10).join(', ')}` });
  }

  /** @type {string[]} */
  const extra = [];
  /** @type {string[]} */
  const notches = [];
  const short = stem ? stem / 4 : upm / 40;
  for (const path of layer.paths) {
    path.points.forEach((/** @type {any} */ p, /** @type {number} */ i) => {
      if (p.kind !== 'node') return;
      const n = m.nodes.get(p.id);
      const { incoming, outgoing } = segmentsAtNode(path, i);
      if (!n || !incoming || !outgoing) return;
      if (incoming.type === 'line' && outgoing.type === 'line') { if (!n.isCorner) extra.push(p.id); return; }
      if (incoming.type !== 'cubic' || outgoing.type !== 'cubic' || n.isCorner || n.isExtremum) return;
      const k1 = cubicCurvature(segmentCubic(path, incoming), 1), k2 = cubicCurvature(segmentCubic(path, outgoing), 0);
      // An inflection: the curve bends one way into the node and the other way out of it, or is straight on one
      // side of it (zero curvature there, as with a handle in line with the next node).
      const flat = Math.min(Math.abs(k1), Math.abs(k2)) <= 1e-3 * Math.max(Math.abs(k1), Math.abs(k2), 1e-12);
      if (!(k1 * k2 < 0) && !flat) extra.push(p.id);
    });
    for (const seg of segmentsOf(path)) {
      const a = m.nodes.get(path.points[seg.start].id), b = m.nodes.get(path.points[seg.end].id);
      const length = m.segments.get(segIdFor(path.points[seg.end].id))?.length ?? Infinity;
      if (!a || !b || length >= short) continue;
      if (a.turnAngle >= NOTCH_TURN && b.turnAngle >= NOTCH_TURN && a.side && b.side && a.side !== b.side) notches.push(a.id, b.id);
    }
  }
  none('nodes', extra);
  none('notches', [...new Set(notches)]);

  const judged = rows.filter((r) => r.pass !== null);
  return { rows, passed: judged.filter((r) => r.pass).length, judged: judged.length, failing: judged.filter((r) => !r.pass).map((r) => r.check) };
}
