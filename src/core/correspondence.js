// Which point of one master pairs with which point of another: the landmark
// report behind master compatibility (GitHub issues #58 and #65). Read-only.
//
// Interpolation pairs points by position in each path. When a master's matching
// contour starts at another corner, runs the other way or sits at another place
// in the path order, every check that counts points passes and the instance
// still draws the wrong shape (a rectangle can blend to a point). The report
// finds, per master and path, the start shift, direction and path order that fit
// the reference master's shape best, and names the steps that would repair that
// one master: reversePath, setStartNode, setPathOrder and renamePoints, as edit steps
// with scope "this" (Kim's decision of 12 December 2026). It never applies them; edit
// does, as a proposal.
//
//   correspondence(font, glyph, { reference }) -> { reference, masters: [{ master, paths, order, findings }] }
//
// Shapes are compared after each path is scaled to its own node box, so a bold
// and a light master of one design still match; a candidate is tied when another
// fits within TIE of the best, and a tied or mismatched path is reported without a
// repair. An open path can only be reversed, never started elsewhere.

import { pathDirection, defaultMasterOf, glyphNamed } from './model.js';
import { reversedPoints } from './geometry.js';
import { pairingMismatch } from './checks.js';
import { boxesOf, sameWay } from './inStep.js';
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

/**
 * How an open path pairs with an open reference path: as drawn, and reversed where its points then sit far closer, by the
 * rule `check` uses (pairingMismatch). Corner and smooth types are left out, as for closed paths, so a node that is a
 * corner in one master only does not hide a reversal. Null for a way its node and handle pattern does not line up.
 * @param {Path} ref
 * @param {Path} path
 * @returns {{ asDrawn: Candidate | null, reversed: Candidate | null }}
 */
function openCandidates(ref, path) {
  if (ref.closed || path.closed || !path.points.length || path.points.length !== ref.points.length) return { asDrawn: null, reversed: null };
  const target = normalized(ref.points), kinds = kindsOf(ref.points);
  /** @param {Point[]} points @param {boolean} reversed @returns {Candidate | null} */
  const fit = (points, reversed) => (kindsOf(points) !== kinds ? null : {
    reversed, start: points[0].id, shift: reversed ? null : 0, points,
    cost: normalized(points).reduce((s, [x, y], i) => s + (x - target[i][0]) ** 2 + (y - target[i][1]) ** 2, 0) / points.length,
  });
  const asDrawn = fit(path.points, false), back = fit(reversedPoints(path.points, false), true);
  /** @param {Path} p @returns {Path} */
  const plain = (p) => ({ ...p, points: p.points.map((q) => ({ ...q, nodeType: 'corner' })) });
  return { asDrawn, reversed: back && pairingMismatch(plain(ref), plain(path)) === 'reversed' ? back : null };
}

/** The path of `paths` whose node box, in the glyph's node box, is nearest each reference path's: master path index per
 * reference index, and whether that matching is certain. The box, not only its centre, tells an o's outer contour from
 * its counter, which share a centre. It is certain when every pair is each other's nearest (among paths with the same
 * point count and closedness) with no other path exactly as near; otherwise a path-order repair would be a guess, so none is offered.
 * @param {Path[]} refPaths
 * @param {Path[]} paths
 * @returns {{ order: number[], certain: boolean }}
 */
function pathOrder(refPaths, paths) {
  /** @param {Path[]} ps @returns {number[][]} */
  const centre = (ps) => {
    const nodes = ps.flatMap((p) => p.points.filter((q) => q.kind === 'node'));
    const xs = nodes.map((p) => p.x), ys = nodes.map((p) => p.y);
    const x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0 || 1, h = Math.max(...ys) - y0 || 1;
    return ps.map((p) => {
      const n = p.points.filter((q) => q.kind === 'node');
      const px = n.map((q) => (q.x - x0) / w), py = n.map((q) => (q.y - y0) / h);
      return [Math.min(...px), Math.min(...py), Math.max(...px), Math.max(...py)];
    });
  };
  const a = centre(refPaths), b = centre(paths);
  const fits = (/** @type {number} */ i, /** @type {number} */ j) => paths[j].points.length === refPaths[i].points.length && paths[j].closed === refPaths[i].closed;
  const d = (/** @type {number} */ i, /** @type {number} */ j) => b[j].reduce((sum, v, k) => sum + (v - a[i][k]) ** 2, 0);
  const taken = new Set();
  const order = a.map((_, i) => {
    let best = -1, bestD = Infinity;
    b.forEach((_, j) => {
      if (taken.has(j) || !fits(i, j)) return;
      if (d(i, j) < bestD) { bestD = d(i, j); best = j; }
    });
    if (best >= 0) taken.add(best);
    return best;
  });
  // Two whose boxes nearly coincide stay as they are paired where their ink lies the same way in both, as the drawing has it (#727).
  const A = boxesOf(refPaths), B = boxesOf(paths);
  order.forEach((j, i) => { if (j > i && order[j] === i && sameWay(refPaths, paths, A, B, i, j)) { order[i] = i; order[j] = j; } });
  // Each pair must be the nearest both ways; an exact tie (within TIE) counts as not nearest.
  const certain = order.every((j, i) => j >= 0
    && b.every((_, k) => k === j || !fits(i, k) || d(i, k) - d(i, j) > TIE)
    && a.every((_, k) => k === i || !fits(k, j) || d(k, j) - d(i, j) > TIE));
  return { order, certain };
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
  const g = glyphNamed(font, glyph);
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
      const { order: ord, certain } = pathOrder(ref.paths, layer.paths);
      order = ord;
      // A corner or head profile is drawn from its first node to its last wherever it is placed, so turning it undoes the fit there.
      const placed = Object.entries(font.glyphs).find(([, other]) => other.layers[m.id]?.treatments?.some((t) => t.params?.source != null && (t.params.source === glyph || t.params.source === g.id)));
      // A one-master repair runs on the master layer only, so smart and intermediate layers in that master
      // would keep the old start, direction, order and ids: no repair is offered there (#65, #251).
      const leftBehind = g.smartLayers?.[m.id]?.length ? `${glyph} has smart layers in ${m.name}, which a one-master repair would leave behind`
        : (font.designspace?.intermediates ?? []).some((/** @type {any} */ im) => im.master === m.id && g.intermediates?.[im.id]) ? `${glyph} has an intermediate layer in ${m.name}, which a one-master repair would leave behind`
        : placed ? `${glyph} is drawn at corners or line ends of ${placed[0]} in ${m.name}, and turning it would change how it fits there; detach it there first` : null;
      /** @type {{ rp: Path, p: Path, best: Candidate | null, finding: Finding | null }[]} */
      const per = [];
      /**
       * A path whose best fit is not as it is drawn, with the finding that says so and its repair.
       * @param {Path} rp @param {Path} p @param {Candidate} best @param {Candidate | null | undefined} asIs @param {Candidate | undefined} next
       * @returns {{ rp: Path, p: Path, best: Candidate | null, finding: Finding }}
       */
      const turned = (rp, p, best, asIs, next) => {
        const tied = next && next.cost - best.cost <= TIE;
        // After the repair each point pairs with the reference point at its new position; the repair
        // also gives the points those ids (renamePoints), so a saved project lines up by id again.
        const pairsAfter = tied ? null : Object.fromEntries(best.points.map((q, j) => [q.id, rp.points[j].id]));
        const blocked = pairsAfter && (renameBlocked(layer, [{ path: p, map: pairsAfter, reversed: best.reversed }]) ?? leftBehind);
        const problem = [
          best.reversed ? `${p.id} runs the other way from ${rp.id}` : null,
          p.closed && best.start !== p.points[0].id ? `${p.id} should start at ${best.start}, the point that pairs with ${rp.points[0].id}` : null,
        ].filter(Boolean).join('; ');
        return { rp, p, best: tied ? null : best, finding: {
          kind: best.reversed ? 'direction' : 'start', path: p.id, problem,
          fit: { now: asIs ? round(asIs.cost) : null, best: round(best.cost) },
          // In this master only: reversePath keeps the start node, so it runs before setStartNode.
          // Edit steps for this master only (scope "this"): pass them to edit as they are, which proposes them.
          repair: tied || blocked ? null : [
            ...shapeSteps(p, best),
            ...(Object.entries(pairsAfter ?? {}).some(([a, b]) => a !== b) ? [{ op: 'renamePoints', args: { path: p.id, map: Object.fromEntries(Object.entries(pairsAfter ?? {}).filter(([a, b]) => a !== b)) } }] : []),
          ].map((st) => ({ ...st, glyph, master: m.name, scope: 'this' })),
          masters: [m.name],
          pairsAfter,
          ...(tied ? { why: `tied: ${next.reversed ? 'reversed, ' : ''}starting at ${next.start} fits as well, so the landmark is ambiguous` } : blocked ? { why: blocked } : {}),
        } };
      };
      /**
       * A path's finding, without its one-path repair where the path sits elsewhere in the order: that would fit it to a
       * reference path it does not pair with now.
       * @param {{ rp: Path, p: Path, finding: Finding | null }} x @returns {Finding}
       */
      const inPlace = ({ rp, p, finding }) => {
        const f = /** @type {Finding} */ (finding), moved = (f.kind === 'start' || f.kind === 'direction') && layer.paths.indexOf(p) !== ref.paths.indexOf(rp);
        return moved ? { ...f, repair: null, why: `${p.id} sits elsewhere in the path order, which is not repaired here` } : f;
      };
      ref.paths.forEach((rp, i) => {
        const p = layer.paths[ord[i] >= 0 ? ord[i] : i];
        if (!p) return;
        if (!rp.closed || !p.closed) {
          // An open path has one start: two pair as drawn or end to end, and only a reversal can turn one (#526).
          const { asDrawn, reversed } = openCandidates(rp, p);
          if (reversed) { per.push(turned(rp, p, reversed, asDrawn, undefined)); return; }
          per.push({ rp, p, best: asDrawn, finding: rp.closed !== p.closed ? { kind: 'paths', path: p.id, problem: `${p.id} is ${p.closed ? 'closed' : 'open'} here and ${rp.closed ? 'closed' : 'open'} in ${refMaster.name}`, repair: null, why: 'open and closed paths do not interpolate' }
            : p.points.length !== rp.points.length ? { kind: 'points', path: p.id, problem: `${p.id} has ${p.points.length} points here, ${rp.points.length} in ${refMaster.name}`, repair: null, why: 'point counts differ' }
            : !asDrawn && p.points.length ? { kind: 'points', path: p.id, problem: `the node and handle pattern of ${p.id} does not line up with ${rp.id}`, repair: null, why: `segment types differ, so ${p.id} cannot be paired with ${rp.id} point for point` } : null });
          return;
        }
        if (p.points.length !== rp.points.length) {
          per.push({ rp, p, best: null, finding: { kind: 'points', path: p.id, problem: `${p.id} has ${p.points.length} points here, ${rp.points.length} in ${refMaster.name}`, repair: null, why: 'point counts differ' } });
          return;
        }
        const c = candidates(rp, p);
        if (!c.length) { per.push({ rp, p, best: null, finding: { kind: 'points', path: p.id, problem: `no start or direction lines up the node and handle pattern of ${p.id} with ${rp.id}`, repair: null, why: 'segment types differ' } }); return; }
        const [best, next] = c;
        const asIs = c.find((x) => !x.reversed && x.shift === 0);
        if (asIs && asIs.cost - best.cost <= TIE) { per.push({ rp, p, best: asIs, finding: null }); return; }
        per.push(turned(rp, p, best, asIs, next));
      });
      if (order.every((j) => j >= 0) && order.some((j, i) => j !== i)) {
        // One proposal for the whole master: each path's start and direction, then the order, then every
        // id at once (a swap of two paths' ids cannot be renamed one path at a time). The per-path
        // findings of these paths fold into it, since their renames would clash with this one.
        const problem = `paths fit ${refMaster.name}'s in the order ${order.map((j) => layer.paths[j]?.id ?? '?').join(', ')}, not ${layer.paths.map((p) => p.id).join(', ')}`;
        const stuck = per.find((x) => !x.best);
        const unsure = !certain ? 'two paths sit about as near the same reference path, so the order is ambiguous'
          : stuck ? (stuck.finding?.why ?? `${stuck.p.id} cannot be paired with ${stuck.rp.id} point for point, so the order is not repaired`) : null;
        const pairsAfter = unsure ? null : Object.fromEntries(per.flatMap(({ rp, best }) => /** @type {Candidate} */ (best).points.map((q, j) => [q.id, rp.points[j].id])));
        const pathsAfter = unsure ? null : Object.fromEntries(per.map(({ rp, p }) => [p.id, rp.id]));
        const blocked = pairsAfter && (renameBlocked(layer, per.map(({ p, best }) => ({ path: p, map: Object.fromEntries((/** @type {Candidate} */ (best)).points.map((q, j) => [q.id, /** @type {Record<string, string>} */ (pairsAfter)[q.id]])), reversed: /** @type {Candidate} */ (best).reversed })), { paths: pathsAfter ?? {} }) ?? leftBehind);
        const why = unsure ?? blocked;
        // With a repair, the paths' own start and direction findings fold into it (their renames would clash);
        // without one, they stay as they are, each with its own repair, as before.
        const folded = (/** @type {Finding | null} */ f) => !why && !!f && (f.kind === 'start' || f.kind === 'direction');
        const sub = per.filter((x) => folded(x.finding)).map((x) => /** @type {Finding} */ (x.finding).problem);
        const rename = Object.fromEntries(Object.entries(pairsAfter ?? {}).filter(([a, b]) => a !== b));
        const renamePaths = Object.fromEntries(Object.entries(pathsAfter ?? {}).filter(([a, b]) => a !== b));
        findings.push({
          kind: 'order', problem: [problem, ...sub].join('; '),
          repair: why ? null : [
            ...per.flatMap(({ p, best }) => shapeSteps(p, /** @type {Candidate} */ (best))),
            { op: 'setPathOrder', args: { order: order.map((j) => layer.paths[j].id) } },
            ...(Object.keys(rename).length || Object.keys(renamePaths).length ? [{ op: 'renamePoints', args: { map: rename, ...(Object.keys(renamePaths).length ? { paths: renamePaths } : {}) } }] : []),
          ].map((st) => ({ ...st, glyph, master: m.name, scope: 'this' })),
          masters: [m.name],
          pairsAfter,
          ...(why ? { why } : {}),
        });
        for (const x of per) if (x.finding && !folded(x.finding)) findings.push(inPlace(x));
      } else {
        for (const x of per) if (x.finding) findings.push(inPlace(x));
      }
    }
    masters.push({ master: m.name, paths, order: order && order.map((j) => layer.paths[j]?.id ?? null), pairs, findings });
  }
  return { glyph, reference: refMaster.name, referencePaths: ref.paths.map((p) => ({ path: p.id, start: p.points.find((q) => q.kind === 'node')?.id ?? null, direction: p.closed ? pathDirection(p) : 'open', points: p.points.length })), masters };
}

/**
 * The structural steps that give a path the start and direction of a candidate: reversePath keeps the
 * start node, so it runs before setStartNode.
 * @param {Path} p
 * @param {Candidate} best
 * @returns {{ op: string, args: Record<string, any> }[]}
 */
function shapeSteps(p, best) {
  return [
    ...(best.reversed ? [{ op: 'reversePath', args: { path: p.id } }] : []),
    ...(best.start !== (best.reversed ? reversedPoints(p.points, p.closed) : p.points)[0].id ? [{ op: 'setStartNode', args: { id: best.start } }] : []),
  ];
}

/** @param {number} v */
const round = (v) => Math.round(v * 1e6) / 1e6;

/**
 * Why the points of these paths cannot take the reference's ids, or null when they can: an id a path
 * that is not renamed keeps, or a junction treatment built from the paths' segments (its ordinal could
 * name another crossing). Path ids (`paths`) must keep their p prefix and be free. Never guessed around;
 * the repair is then not offered (#65).
 * @param {Layer} layer
 * @param {{ path: Path, map: Record<string, string>, reversed: boolean }[]} items
 * @param {{ paths?: Record<string, string> }} [options]
 * @returns {string | null}
 */
function renameBlocked(layer, items, { paths = {} } = {}) {
  const moving = new Set(items.map((x) => x.path));
  const leaving = new Set(items.flatMap((x) => x.path.points.map((q) => q.id)));
  const elsewhere = new Set(layer.paths.filter((x) => !moving.has(x)).flatMap((x) => x.points.map((q) => q.id)));
  const names = items.map((x) => x.path.id).join(' and ');
  for (const { map } of items) {
    const clash = Object.values(map).find((id) => elsewhere.has(id) && !leaving.has(id));
    if (clash) return `${clash} is used by another path in this master, so ${names} cannot take the reference's ids`;
    const bad = Object.entries(map).find(([a, b]) => a !== b && (!/^[nh]\w+$/.test(b) || a[0] !== b[0]));
    if (bad) return `${bad[0]} cannot take the id ${bad[1]}`;
  }
  const keptPaths = new Set(layer.paths.filter((x) => !(x.id in paths)).map((x) => x.id));
  const badPath = Object.entries(paths).find(([a, b]) => a !== b && (!/^p\w+$/.test(b) || keptPaths.has(b)));
  if (badPath) return `${badPath[0]} cannot take the path id ${badPath[1]}, which another path in this master keeps`;
  for (const { path, reversed } of items) {
    // Reversing a path changes which segment each sN names (a segment is named by the node that ends it),
    // so a stroke ending or junction treatment on it would follow the wrong side: not guessed at.
    if (!reversed) continue;
    const segs = new Set(path.points.filter((q) => q.kind === 'node').map((q) => q.id.slice(1)));
    const onPath = (layer.treatments ?? []).find((t) => (t.target?.ending != null && segs.has(t.target.ending.slice(1)))
      || (t.target?.junction != null && (/^nx(\d+)x(\d+)/.exec(t.target.junction) ?? []).slice(1).some((k) => segs.has(k))));
    if (onPath) return `treatment ${onPath.id} sits on ${onPath.target.ending ?? onPath.target.junction}, and reversing ${path.id} changes which segment that names; detach or bake it first`;
  }
  const renamed = new Set(items.flatMap(({ map }) => Object.entries(map).filter(([a, b]) => a !== b && a[0] === 'n').map(([a]) => a.slice(1))));
  const junction = (layer.treatments ?? []).find((t) => { const m = /^nx(\d+)x(\d+)/.exec(t.target?.junction ?? ''); return m && (renamed.has(m[1]) || renamed.has(m[2])); });
  if (junction) return `treatment ${junction.id} sits at junction ${junction.target.junction}, made by ${names}'s segments; renaming them could point it at another crossing, so detach or bake it first`;
  return null;
}
