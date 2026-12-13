// Which point of one master pairs with which point of another: the landmark
// report behind master compatibility (GitHub issues #58 and #65). Read-only.
//
// Interpolation pairs points by position in each path. When a master's matching
// contour starts at another corner, runs the other way or sits at another place
// in the path order, every check that counts points passes and the instance
// still draws the wrong shape (a rectangle can blend to a point). The report
// finds, per master and path, the start shift, direction and path order that fit
// the reference master's shape best, and names the steps that would repair that
// one master: reversePath, then setStartNode, as edit steps with scope "this"
// (Kim's decision of 12 December 2026). It never applies them; edit does, as a proposal.
//
//   correspondence(font, glyph, { reference }) -> { reference, masters: [{ master, paths, order, findings }] }
//
// Shapes are compared after each path is scaled to its own node box, so a bold
// and a light master of one design still match; a candidate is tied when another
// fits within TIE of the best, and a tied, open or mismatched path is reported
// without a repair.

import { pathDirection, defaultMasterOf } from './model.js';
import { reversedPoints } from './geometry.js';
/** @import { Point, Path, Layer, Font } from './types.js' */

/**
 * A landmark finding: what is off, the one-master steps that would repair it, or why none is offered.
 * @typedef {{ kind: string, path?: string, problem: string, repair: Record<string, any>[] | null, why?: string, fit?: { now: number | null, best: number }, masters?: string[], pairsAfter?: Record<string, string> | null }} Finding
 */
/** A start node and direction of a path, and how far its shape is from the reference's. @typedef {{ reversed: boolean, start: string, shift: number | null, points: Point[], cost: number }} Candidate */

const TIE = 1e-6;

/**
 * Points scaled to the box of the path's nodes: x and y in 0..1 (a flat side stays 0).
 * @param {Point[]} points
 * @returns {[number, number][]}
 */
function normalized(points) {
  const nodes = points.filter((p) => p.kind === 'node');
  const xs = nodes.map((p) => p.x), ys = nodes.map((p) => p.y);
  const x0 = Math.min(...xs), y0 = Math.min(...ys);
  const w = Math.max(...xs) - x0 || 1, h = Math.max(...ys) - y0 || 1;
  return points.map((p) => [(p.x - x0) / w, (p.y - y0) / h]);
}

/** @param {Point[]} points */
const kindsOf = (points) => points.map((p) => p.kind).join(',');
/** @param {Point[]} points @param {number} k */
const rotate = (points, k) => points.slice(k).concat(points.slice(0, k));

/** Every start node and direction of `path` whose point kinds line up with `ref`, best fit first.
 * @param {Path} ref
 * @param {Path} path
 * @returns {Candidate[]}
 */
function candidates(ref, path) {
  const target = normalized(ref.points);
  const kinds = kindsOf(ref.points);
  /** @type {Candidate[]} */
  const out = [];
  for (const reversed of [false, true]) {
    const pts = reversed ? reversedPoints(path.points, true) : path.points;
    pts.forEach((p, k) => {
      if (p.kind !== 'node') return;
      const q = rotate(pts, k);
      if (kindsOf(q) !== kinds) return;
      const n = normalized(q);
      const cost = n.reduce((s, [x, y], i) => s + (x - target[i][0]) ** 2 + (y - target[i][1]) ** 2, 0) / n.length;
      out.push({ reversed, start: q[0].id, shift: reversed ? null : k, points: q, cost });
    });
  }
  return out.sort((a, b) => a.cost - b.cost);
}

/** The path of `paths` whose centre, in the glyph's node box, is nearest each reference path's: master path index per reference index.
 * @param {Path[]} refPaths
 * @param {Path[]} paths
 * @returns {number[]}
 */
function pathOrder(refPaths, paths) {
  /** @param {Path[]} ps @returns {[number, number][]} */
  const centre = (ps) => {
    const nodes = ps.flatMap((p) => p.points.filter((q) => q.kind === 'node'));
    const xs = nodes.map((p) => p.x), ys = nodes.map((p) => p.y);
    const x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0 || 1, h = Math.max(...ys) - y0 || 1;
    return ps.map((p) => {
      const n = p.points.filter((q) => q.kind === 'node');
      return [n.reduce((s, q) => s + (q.x - x0) / w, 0) / n.length, n.reduce((s, q) => s + (q.y - y0) / h, 0) / n.length];
    });
  };
  const a = centre(refPaths), b = centre(paths);
  const taken = new Set();
  return a.map(([x, y], i) => {
    let best = -1, bestD = Infinity;
    b.forEach(([u, v], j) => {
      if (taken.has(j) || paths[j].points.length !== refPaths[i].points.length || paths[j].closed !== refPaths[i].closed) return;
      const d = (u - x) ** 2 + (v - y) ** 2;
      if (d < bestD) { bestD = d; best = j; }
    });
    if (best >= 0) taken.add(best);
    return best;
  });
}

/**
 * The landmark report for one glyph: each master against the reference master (the default master
 * unless named). Per master: every path's start node, direction and point count; `pairs` maps each
 * of the master's point ids to the reference point it interpolates with now; `order` is the master
 * path that best fits each reference path; findings name a start, direction or order mismatch with
 * the one-master steps that would repair it, or why no repair is offered.

 * @param {Font} font
 * @param {string} glyph
 * @param {{ reference?: string }} [options]
 */
export function correspondence(font, glyph, { reference = /** @type {string | undefined} */ (undefined) } = {}) {
  const g = font.glyphs[glyph];
  if (!g) throw new Error(`No glyph ${glyph}.`);
  const refMaster = reference ? font.masters.find((m) => m.id === reference || m.name === reference) : defaultMasterOf(font);
  if (!refMaster) throw new Error(`No master ${reference}. Masters: ${font.masters.map((m) => m.name).join(', ')}`);
  const ref = g.layers[refMaster.id];
  if (!ref) throw new Error(`${glyph} has no layer in ${refMaster.name}.`);
  const masters = [];
  for (const m of font.masters) {
    if (m.id === refMaster.id || !g.layers[m.id]) continue;
    const layer = g.layers[m.id];
    /** @type {Finding[]} */
    const findings = [];
    const paths = layer.paths.map((p) => ({ path: p.id, closed: p.closed, start: p.points.find((q) => q.kind === 'node')?.id ?? null, direction: p.closed ? pathDirection(p) : 'open', points: p.points.length }));
    const pairs = /** @type {Record<string, any>} */ ({});
    layer.paths.forEach((p, i) => p.points.forEach((q, j) => { const r = ref.paths[i]?.points[j]; if (r) pairs[q.id] = r.id; }));
    /** @type {number[] | null} */
    let order = null;
    if (layer.paths.length !== ref.paths.length) {
      findings.push({ kind: 'paths', problem: `${layer.paths.length} paths here, ${ref.paths.length} in ${refMaster.name}`, repair: null, why: 'path counts differ, so no point pairs can be trusted' });
    } else {
      const ord = pathOrder(ref.paths, layer.paths);
      order = ord;
      if (order.every((j) => j >= 0) && order.some((j, i) => j !== i)) {
        findings.push({ kind: 'order', problem: `paths fit ${refMaster.name}'s in the order ${order.map((j) => layer.paths[j]?.id ?? '?').join(', ')}, not ${layer.paths.map((p) => p.id).join(', ')}`, repair: null, why: 'reordering paths has no single-master step yet' });
      }
      ref.paths.forEach((rp, i) => {
        const p = layer.paths[ord[i] >= 0 ? ord[i] : i];
        if (!p) return;
        if (!rp.closed || !p.closed) {
          if (rp.closed !== p.closed) findings.push({ kind: 'paths', path: p.id, problem: `${p.id} is ${p.closed ? 'closed' : 'open'} here and ${rp.closed ? 'closed' : 'open'} in ${refMaster.name}`, repair: null, why: 'open and closed paths do not interpolate' });
          return;
        }
        if (p.points.length !== rp.points.length) {
          findings.push({ kind: 'points', path: p.id, problem: `${p.id} has ${p.points.length} points here, ${rp.points.length} in ${refMaster.name}`, repair: null, why: 'point counts differ' });
          return;
        }
        const c = candidates(rp, p);
        if (!c.length) { findings.push({ kind: 'points', path: p.id, problem: `no start or direction lines up the node and handle pattern of ${p.id} with ${rp.id}`, repair: null, why: 'segment types differ' }); return; }
        const [best, next] = c;
        const asIs = c.find((x) => !x.reversed && x.shift === 0);
        if (asIs && asIs.cost - best.cost <= TIE) return;
        const tied = next && next.cost - best.cost <= TIE;
        // After the repair each point pairs with the reference point at its new position; the repair
        // also gives the points those ids (renamePoints), so a saved project lines up by id again.
        const pairsAfter = tied ? null : Object.fromEntries(best.points.map((q, j) => [q.id, rp.points[j].id]));
        const blocked = pairsAfter && (renameBlocked(layer, p, pairsAfter, best.reversed) ?? (g.smartLayers?.[m.id]?.length ? `${glyph} has smart layers in ${m.name}, which a one-master repair would leave behind` : null));
        const problem = [
          best.reversed ? `${p.id} runs the other way from ${rp.id}` : null,
          best.start !== p.points[0].id ? `${p.id} should start at ${best.start}, the point that pairs with ${rp.points[0].id}` : null,
        ].filter(Boolean).join('; ');
        findings.push({
          kind: best.reversed ? 'direction' : 'start', path: p.id, problem,
          fit: { now: asIs ? round(asIs.cost) : null, best: round(best.cost) },
          // In this master only: reversePath keeps the start node, so it runs before setStartNode.
          // Edit steps for this master only (scope "this"): pass them to edit as they are, which proposes them.
          repair: tied || blocked ? null : [
            ...(best.reversed ? [{ op: 'reversePath', args: { path: p.id } }] : []),
            ...(best.start !== (best.reversed ? reversedPoints(p.points, true) : p.points)[0].id ? [{ op: 'setStartNode', args: { id: best.start } }] : []),
            ...(Object.entries(pairsAfter ?? {}).some(([a, b]) => a !== b) ? [{ op: 'renamePoints', args: { path: p.id, map: Object.fromEntries(Object.entries(pairsAfter ?? {}).filter(([a, b]) => a !== b)) } }] : []),
          ].map((st) => ({ ...st, glyph, master: m.name, scope: 'this' })),
          masters: [m.name],
          pairsAfter,
          ...(tied ? { why: `tied: ${next.reversed ? 'reversed, ' : ''}starting at ${next.start} fits as well, so the landmark is ambiguous` } : blocked ? { why: blocked } : {}),
        });
      });
    }
    masters.push({ master: m.name, paths, order: order && order.map((j) => layer.paths[j]?.id ?? null), pairs, findings });
  }
  return { glyph, reference: refMaster.name, referencePaths: ref.paths.map((p) => ({ path: p.id, start: p.points.find((q) => q.kind === 'node')?.id ?? null, direction: p.closed ? pathDirection(p) : 'open', points: p.points.length })), masters };
}

/** @param {number} v */
const round = (v) => Math.round(v * 1e6) / 1e6;

/**
 * Why the points of `path` cannot take the reference's ids, or null when they can: an id another
 * path of the layer keeps, or a junction treatment built from the path's segments (its ordinal
 * could name another crossing). Never guessed around; the repair is then not offered (#65).

 * @param {Layer} layer
 * @param {Path} path
 * @param {Record<string, string>} map
 * @param {boolean} reversed
 * @returns {string | null}
 */
function renameBlocked(layer, path, map, reversed) {
  const leaving = new Set(path.points.map((q) => q.id));
  const elsewhere = new Set(layer.paths.filter((x) => x !== path).flatMap((x) => x.points.map((q) => q.id)));
  const clash = Object.values(map).find((id) => elsewhere.has(id) && !leaving.has(id));
  if (clash) return `${clash} is used by another path in this master, so ${path.id} cannot take the reference's ids`;
  const bad = Object.entries(map).find(([a, b]) => a !== b && (!/^[nh]\w+$/.test(b) || a[0] !== b[0]));
  if (bad) return `${bad[0]} cannot take the id ${bad[1]}`;
  // Reversing a path changes which segment each sN names (a segment is named by the node that ends it),
  // so a stroke ending or junction treatment on it would follow the wrong side: not guessed at.
  if (reversed) {
    const segs = new Set(path.points.filter((q) => q.kind === 'node').map((q) => q.id.slice(1)));
    const onPath = (layer.treatments ?? []).find((t) => (t.target?.ending != null && segs.has(t.target.ending.slice(1)))
      || (t.target?.junction != null && (/^nx(\d+)x(\d+)/.exec(t.target.junction) ?? []).slice(1).some((k) => segs.has(k))));
    if (onPath) return `treatment ${onPath.id} sits on ${onPath.target.ending ?? onPath.target.junction}, and reversing ${path.id} changes which segment that names; detach or bake it first`;
  }
  const renamed = new Set(Object.entries(map).filter(([a, b]) => a !== b && a[0] === 'n').map(([a]) => a.slice(1)));
  const junction = (layer.treatments ?? []).find((t) => { const m = /^nx(\d+)x(\d+)/.exec(t.target?.junction ?? ''); return m && (renamed.has(m[1]) || renamed.has(m[2])); });
  if (junction) return `treatment ${junction.id} sits at junction ${junction.target.junction}, made by ${path.id}'s segments; renaming them could point it at another crossing, so detach or bake it first`;
  return null;
}
