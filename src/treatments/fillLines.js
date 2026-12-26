// Fill with lines (a line-fill): a shape drawn as thin lines instead of solid ink, as in
// engraved or op-art display type (GitHub #295). The concentric pattern, built here, draws count
// closed lines across the stroke, each a ribbon weight wide:
//
//     outline ┌──────────────┐        a part with one counter (o, 0, D): line j runs where the
//             │ ┌──────────┐ │        share of the way from the outline to the counter is
//     line 1  │ │ ┌──────┐ │ │        (j - ½) / count, measured by exact distances to both, so
//     line 2  │ │ │      │ │ │        the lines spread where the stroke swells and close up
//     counter │ │ │      │ │ │        where it thins. A part with no counter (a ball, I) gets
//             └─┴─┴──────┴─┴─┘        rings at that share of its deepest point's depth.
//
// Each line is found along POINTS spokes: straight runs from the outline to the counter (or to
// the deepest point), paired by length along each from the point below the part's centre,
// counterclockwise. On each spoke the point where the share is the line's is solved for. So
// every master gives the same contours with the same point counts in the same order, starting
// at the same place, and they interpolate by id. A part with two counters, a spoke that leaves
// the shape (a waist, or a shape that is not round enough to see from its deepest point) or a
// line that folds is not drawn, and says why: a guess would give masters different contours.
// Parts go in the first master's path order, and a layer whose paths come in another is refused.
// The flow pattern (strands along a stroke) is in flowLines.js. The parameter is pattern, not
// mode, because apply's --mode already says live or bake.

import { newId, unitsPerEmOf, flattenPath, masterOfTarget } from '../core/model.js';
import { PAIRING_MARGIN, pairingMismatch } from '../core/checks.js';
import { lineNearest, polygonArea, pointInPolygon, polygonsCross, reversedPoints, segmentsCross, round2 as round, sideOf } from '../core/geometry.js';
import { inkOutline } from '../pathops/index.js';
import { resolveLength } from './inkTrap.js';
import { strokeOf, capsOf, endsStay, strokeStem, flowStrands, strandOutline, crossesOut, branchStrands, trimmed } from './flowLines.js';
import { skeletonOf, signature, tooLarge } from './skeleton.js';
import { firstLayer, firstName, layerName, movedPaths, oddFirst, swappedBySize } from './firstMaster.js';
import { hatchParts, hatchStem } from './hatchLines.js';

/** @import { Vec } from '../core/types.js' */

const PATTERNS = ['concentric', 'flow', 'hatch'];
const POINTS = 64; // points per line edge, the same in every master
const STEPS = 12; // line pieces per curve when measuring distances
const SAMPLES = 9; // exact distance samples along each spoke
const LOOP_REACH = 12; // edges ahead each edge of a line is checked against for a small loop
const MOST_CELLS = 2 ** 18; // about, in the grid that answers how far a point is from the outline: along a side, and in all (three times this and one at the very most)
const BANDS = 48; // heights a part's edges are sorted by, to ask whether a point is inside it
const STRAY = 1 / 64; // of an em a strand may run outside its part: what flat pieces and blunt ends come to is under 12 units in 1000
const SKELETON_SPACING = 125; // a skeleton samples the outline every em / this many units

export const fillLines = {
  id: 'fillLines',
  label: 'Fill with lines',
  summary: 'Draw a shape as thin lines instead of solid ink: strands along a stroke, concentric lines round it, or parallel hatching.',
  appliesTo: 'shapes (the whole glyph or one path)',
  targetKind: 'shape',
  params: {
    type: 'object',
    properties: {
      pattern: { type: 'string', enum: PATTERNS, description: 'flow (strands along a stroke, end to end), concentric (closed lines across the stroke) or hatch (straight parallel lines at angle, step apart)' },
      count: { type: 'integer', minimum: 1, maximum: 40, description: 'Lines across the stroke, for concentric and flow; one number for every master' },
      weight: { description: "Line weight: 6, '0.08stem', '0.6%em', or { Light: 5, Bold: 8 }" },
      inset: { description: "Gap left at the outline and the counter, for concentric and flow: 0, '0.05stem', or per master" },
      angle: { type: 'number', minimum: 0, maximum: 180, description: 'For hatch: the lines\' direction in degrees, counterclockwise from horizontal' },
      step: { description: "For hatch: line centre to centre, at right angles to the lines: 14, '0.2stem', or per master" },
    },
    additionalProperties: false,
  },
  plan,
  apply,
  deps,
  paramsFor,
};

/**
 * The params that mean something for a placement's pattern: hatch has angle and step, the others
 * count and inset. @param {any} params @returns {string[]}
 */
function paramsFor(params) {
  return (params.pattern ?? 'flow') === 'hatch' ? ['pattern', 'angle', 'step', 'weight'] : ['pattern', 'count', 'weight', 'inset'];
}

/**
 * What a glyph's live lines depend on besides its own layer: flow and concentric lines go part by part in the order of the
 * glyph's first master, and flow reads its ends and its skeleton from it too, so an edit there redraws every master's
 * lines (layers are immutable, so identity is the revision). A refusal that compared every master says so itself (comparedAll).
 * @param {any} params @param {any} env @param {any} layer
 */
function deps(params, env, layer) {
  if ((params.pattern ?? 'flow') === 'hatch') return [];
  const first = firstLayer(layer, env);
  return first ? [first] : [];
}

/** The shape a target id names: '*' or a path id. */
const shapeOf = (/** @type {string} */ target) => (target.startsWith('shape:') ? target.slice(6) : target);

/**
 * Measure the shape and place its lines; nothing is changed.
 * @param {any} layer @param {string} target @param {any} params @param {any} [env]
 * @param {any} [stored] the layer as it is stored, where layer is its ink outline
 */
function plan(layer, target, params, env = {}, stored = layer) {
  const shape = shapeOf(target);
  const pattern = params.pattern ?? 'flow';
  if (!PATTERNS.includes(pattern)) return { ok: false, reason: `pattern is flow, concentric or hatch, not ${pattern}` };
  const count = params.count ?? 8;
  if (!Number.isInteger(count) || count < 1 || count > 40) return { ok: false, reason: `count is a whole number of lines from 1 to 40, not ${count}` };
  const covered = shapePaths(layer, shape);
  if ('reason' in covered) return { ok: false, reason: covered.reason };
  /** @type {any[]} */
  const paths = covered.paths;
  // Hatching has its own limit, on its lines.
  const beyond = pattern === 'hatch' ? null : tooLarge(paths, unitsPerEmOf(env) / SKELETON_SPACING, shape === '*' ? 'the glyph' : shape);
  if (beyond) return { ok: false, reason: beyond };
  // The whole glyph is its ink outline, so overlapping paths are one shape with one boundary.
  // Overlapping paths are one shape, so their boundary is the ink outline; paths that do not
  // cross (an o's outer path and counter) are their own boundary, which skips the union.
  const flat = paths.map((/** @type {any} */ p) => flattenPath(p, STEPS));
  const overlap = flat.some((/** @type {Vec[]} */ a, /** @type {number} */ i) => flat.some((/** @type {Vec[]} */ b, /** @type {number} */ j) => j > i && polygonsCross(a, b)));
  const ink = overlap ? inkOutline({ ...layer, paths }) : null;
  const drawn = ink ? ink.layer.paths.filter((/** @type {any} */ p) => p.closed) : paths;
  const polys = ink ? drawn.map((/** @type {any} */ p) => flattenPath(p, STEPS)) : flat;
  const parts = partsOfShape(polys);
  if (!parts.length) return { ok: false, reason: 'the shape draws nothing' };
  const where = shape === '*' ? 'the glyph' : shape;
  if (pattern === 'flow') return planFlow(layer, parts, { count, params, env, where, paths, flat, overlap, stored });
  if (pattern === 'hatch') return planHatch(parts, params, env, where, paths);
  const refLayer = firstLayer(layer, env);
  const from = ink ? sourcesOf(drawn, ink.source, paths) : paths.map((/** @type {any} */ _, /** @type {number} */ i) => [i]);
  const fromOf = new Map(polys.map((/** @type {Vec[]} */ poly, /** @type {number} */ i) => [poly, from[i]]));
  // A part goes by its counter's path as well as its own, since the two may change places (below).
  for (const part of parts) fromOf.set(part.outer, [part.outer, ...part.counters].flatMap((poly) => /** @type {number[]} */ (fromOf.get(poly))));
  if (refLayer) {
    // Rings read no ids and start at the bottom, so paths that change places within one part (a path and its counter, or
    // two that overlap) change nothing: only a path that lies in another part does.
    const partOf = new Map(parts.flatMap((part) => /** @type {number[]} */ (fromOf.get(part.outer)).map((i) => [paths[i], part])));
    const refused = elsewhere(layer, refLayer, env, paths, stored, 'lines', (a, b) => partOf.has(a) && partOf.get(a) === partOf.get(b));
    if (refused) return refused;
  }
  inPathOrder(parts, layer, refLayer, paths, fromOf);
  for (const part of parts) {
    if (part.counters.length > 1) return { ok: false, reason: `a part of ${where} has ${part.counters.length} counters; concentric lines go round a part with at most one; use pattern flow for shapes like 8 and B` };
  }

  // Spokes, and the stem: the thickest stroke, twice the greatest depth half way along a spoke.
  const spoked = parts.map(spokesOf);
  const bad = spoked.find((x) => 'reason' in x);
  if (bad) return { ok: false, reason: `${/** @type {any} */ (bad).reason} in ${where}; try pattern flow for a single stroke, or fill one path` };
  const ready = /** @type {{ spokes: Spoke[], stem: number, depth: number }[]} */ (spoked);
  const stem = Math.max(...ready.map((x) => x.stem));
  const scale = { stem, unitsPerEm: unitsPerEmOf(env), master: env.master };
  const lengths = resolveWeightInset(params, scale);
  if ('reason' in lengths) return { ok: false, reason: lengths.reason };
  const { w, gap } = lengths;
  // An inset of half the thinnest stroke (or the whole depth of a part with no counter) leaves no
  // room: every line would collapse onto one.
  for (const x of ready) {
    const room = x.depth ? x.depth : Math.min(...x.spokes.map((sp) => sp.a[SAMPLES >> 1] + sp.b[SAMPLES >> 1])) / 2;
    if (gap >= room) return { ok: false, reason: `an inset of ${round(gap)} leaves no room in ${where}: it must be under ${round(room)}, ${x.depth ? 'the depth of its deepest point' : 'half its thinnest stroke'}` };
  }

  /** @type {Vec[][][]} */
  const lines = [];
  for (const [k, part] of parts.entries()) {
    const { spokes, depth } = ready[k];
    const centres = Array.from({ length: count }, () => /** @type {Vec[]} */ ([]));
    for (const spoke of spokes) {
      const along = shares(spoke, gap, depth);
      for (let j = 0; j < count; j++) centres[j].push(lerp(spoke.o, spoke.c, crossing(along, (j + 0.5) / count)));
    }
    for (const [j, centre] of centres.entries()) {
      if (folds(centre)) return { ok: false, reason: `line ${j + 1} of ${count} folds back on itself in ${where}; use fewer lines` };
      const edges = ribbon(centre, w / 2, part.sign);
      if (!edges || edges.some(selfCrosses)) return { ok: false, reason: `line ${j + 1} of ${count} is too tight for a weight of ${round(w)} in ${where} (its edges would cross); use a lighter weight or fewer lines` };
      lines.push(edges);
    }
  }
  return { ok: true, pattern, count, weight: round(w), inset: round(gap), stem: round(stem), contours: lines.length * 2, lines, replace: paths.map((/** @type {any} */ p) => p.id) };
}

/**
 * The hatch pattern: straight lines at params.angle, params.step apart, each master hatched on
 * its own (hatchLines.js). Stem-relative lengths resolve against this master's stroke width,
 * measured only when a length asks for it: it is most of a frame's cost on a traced outline.
 * @param {{ outer: Vec[], counters: Vec[][], sign: number }[]} parts @param {any} params @param {any} env
 * @param {string} where @param {any[]} paths
 */
function planHatch(parts, params, env, where, paths) {
  const angle = params.angle ?? 45;
  if (typeof angle !== 'number' || !Number.isFinite(angle) || angle < 0 || angle > 180) return { ok: false, reason: `angle is the lines' direction in degrees from 0 to 180, such as 45, not ${angle}` };
  const byStem = [params.step ?? '0.2stem', params.weight ?? '0.08stem'].some((v) => JSON.stringify(v).includes('stem'));
  const stem = byStem ? hatchStem(parts) : 0;
  if (byStem && !(stem > 0)) return { ok: false, reason: `${where} has no stroke wide enough to measure a stem; give the step and weight in units, such as --step 14 --weight 5` };
  const scale = { stem, unitsPerEm: unitsPerEmOf(env), master: env.master };
  let step;
  try {
    step = resolveLength(params.step ?? '0.2stem', scale);
  } catch (err) {
    return { ok: false, reason: /** @type {Error} */ (err).message };
  }
  const lengths = resolveWeightInset({ weight: params.weight }, scale);
  if ('reason' in lengths) return { ok: false, reason: lengths.reason };
  if (step == null || !(step > 0)) return { ok: false, reason: `step must be a length more than 0, such as 14 or '0.2stem' (it is ${step})` };
  const r = hatchParts(parts, { angle, step, weight: lengths.w, where });
  if (!r.ok) return r;
  const contours = r.lines.reduce((sum, piece) => sum + piece.length, 0);
  return { ok: true, pattern: 'hatch', angle, step: round(step), weight: round(lengths.w), stem: byStem ? round(stem) : undefined, lineCount: r.lineCount, dropped: r.dropped, contours, lines: r.lines, replace: paths.map((/** @type {any} */ p) => p.id) };
}

/**
 * How far a point lies outside a part, 0 where it is inside or no farther out than the limit. Inside is by nonzero winding, as
 * the app fills: a path may lie over itself, as a loop does. The edges are put in bands by height, so a point inside meets the few
 * near its own: strands are drawn again on every frame of a drag. Only one outside is measured against
 * the others, until one is near enough.
 * @param {Vec[][]} polys the part's outline and its counters @param {number} limit @returns {(p: Vec) => number}
 */
function outsideOf(polys, limit) {
  /** @type {[Vec, Vec][]} */
  const edges = polys.flatMap((poly) => poly.map((a, i) => /** @type {[Vec, Vec]} */ ([a, poly[(i + 1) % poly.length]])));
  let low = Infinity, high = -Infinity;
  for (const [a] of edges) { low = Math.min(low, a.y); high = Math.max(high, a.y); }
  const size = (high - low) / BANDS || 1, band = (/** @type {number} */ y) => Math.min(BANDS - 1, Math.max(0, Math.floor((y - low) / size)));
  /** @type {[Vec, Vec][][]} */
  const bands = Array.from({ length: BANDS }, () => []);
  for (const e of edges) for (let i = band(Math.min(e[0].y, e[1].y)); i <= band(Math.max(e[0].y, e[1].y)); i++) bands[i].push(e);
  return (p) => {
    let turns = 0;
    for (const [a, b] of bands[band(p.y)]) if ((a.y > p.y) !== (b.y > p.y) && p.x < a.x + ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y)) turns += b.y > a.y ? 1 : -1;
    if (turns) return 0;
    let far = Infinity;
    for (const [a, b] of edges) if ((far = Math.min(far, lineNearest(a, b, p).distance)) <= limit) return 0;
    return far;
  };
}

/**
 * The flow pattern: count strands along each stroke. A part that is one stroke with two ends
 * runs its strands between its walls (flowLines.js); any other part (a junction, a bowl, a
 * counter, a bend that turns a corner) is read as a skeleton and its strands run along each
 * branch (skeleton.js). Which way a part is read, the order of the parts, and a single stroke's ends come from the
 * glyph's first master, so every master draws the same strands; a master whose skeleton differs
 * from the first master's is not drawn, and says why.
 * @param {any} layer
 * @param {{ outer: Vec[], counters: Vec[][], sign: number }[]} parts
 * @param {{ count: number, params: any, env: any, where: string, paths: any[], flat: Vec[][], overlap: boolean, stored: any }} o
 */
function planFlow(layer, parts, { count, params, env, where, paths, flat, overlap, stored }) {
  if (overlap) return { ok: false, reason: `the paths of ${where} overlap; flow strands follow one outline at a time, so remove overlap first or fill one path` };
  const upm = unitsPerEmOf(env);
  const refLayer = firstLayer(layer, env);
  const shape = { spacing: upm / SKELETON_SPACING, reach: upm / 100 };
  const unread = (/** @type {string} */ why) => ({ ok: false, reason: `the first master's skeleton of ${where} cannot be read (${why}), so the strands of ${layerName(layer, env)} have nothing to match` });
  if (refLayer) {
    const refused = elsewhere(layer, refLayer, env, paths, stored, 'strands');
    if (refused) return refused;
    // All the paths the strands will match, together, since each part's is read by itself below (#737).
    const beyond = tooLarge(paths.map((p) => refLayer.paths.find((/** @type {any} */ q) => q.id === p.id)).filter(Boolean), shape.spacing);
    if (beyond) return unread(beyond);
  }
  inPathOrder(parts, layer, refLayer, paths, new Map(flat.map((poly, i) => [poly, [i]])));
  /** @type {any[]} */
  const pieces = [];
  // A single stroke takes its ends from the first master by node id. Where this layer lacks one of them, or its nodes
  // differ and the end nodes are not at neighbouring corners here, that is what to mend; where its nodes differ but
  // they are, the measured reason stands and the difference is named beside it.
  const unlike = (/** @type {any} */ own, /** @type {any} */ ref, /** @type {{ caps: [string, string][], round: boolean }} */ caps, /** @type {any} */ stroke, /** @type {string} */ why) => {
    if (!refLayer) return why;
    const name = layerName(layer, env);
    const ids = new Set(own.points.map((/** @type {any} */ p) => p.id));
    if (caps.caps.flat().some((/** @type {string} */ id) => !ids.has(id))) return `${name} does not have the end nodes ${where} has in the first master, so its strands cannot run between the same ends; make the layers compatible first`;
    if (nodesOf(own) === nodesOf(ref)) return why;
    if (!endsStay(stroke, caps, upm / 100)) return `the nodes of ${name} are not the first master's in number or order, and the stroke's end nodes in ${where} are not neighbouring corners there, so its strands cannot run between the same ends; make the layers compatible first`;
    return `${why} (the nodes of ${name} are not the first master's in number or order)`;
  };
  for (const part of parts) {
    const own = [part.outer, ...part.counters].map((poly) => paths[flat.indexOf(poly)]);
    // The same paths in the first master, or this one when it is the first.
    const ref = refLayer ? own.map((p) => refLayer.paths.find((/** @type {any} */ q) => q.id === p.id)) : own;
    if (ref.some((p) => !p)) return { ok: false, reason: `${layerName(layer, env)} does not have the paths ${where} has in the first master; make the layers compatible first` };
    const one = part.counters.length ? null : refLayer ? refStroke(ref[0], upm) : singleStroke(ref[0], upm);
    // Strands that would run between other ends than the first master's, or blend into the far side, are refused (#727).
    const single = !!one && 'caps' in one;
    const turned = refLayer ? own.map((path, k) => pairedElsewhere(ref[k], path, single)) : [];
    const sk = single ? null : skeletonOf(own, shape);
    if (turned.some(Boolean) && (!sk || !readsAlike(ref, own, turned, sk, shape))) return startedElsewhere(layer, env, own, turned, single, where, 'strands');
    if (one && 'caps' in one) {
      const stroke = strokeOf(own[0]);
      const stem = strokeStem(stroke, one.caps);
      if ('reason' in stem) return { ok: false, reason: unlike(own[0], ref[0], one.caps, stroke, `${stem.reason} in ${where}`) };
      pieces.push({ stroke, caps: one.caps, stem: stem.stem, sign: part.sign, own: own[0], ref: ref[0], polys: [part.outer] });
      continue;
    }
    if (!sk) continue;
    // A stroke with no counter that is neither one stroke nor a skeleton: its ends say more.
    if ('reason' in sk) return { ok: false, reason: `${one && 'reason' in one ? one.reason : sk.reason} in ${where}` };
    if (refLayer) {
      const want = refSignature(refLayer, ref, shape);
      if (want.reason) return unread(want.reason);
      const have = signature(sk);
      if (want.sig !== have) return { ok: false, reason: `the skeleton of ${where} has ${branchCount(have)} in ${layerName(layer, env)} but ${branchCount(want.sig)} in the first master, so their strands would not match; make the strokes meet the same way in every master` };
    }
    // A branch is as wide as its widest line across; the default weight scales with the widest.
    let stem = 0;
    for (const b of sk.branches) for (let i = 0; i < b.a.length; i++) stem = Math.max(stem, Math.hypot(b.b[i].x - b.a[i].x, b.b[i].y - b.a[i].y));
    pieces.push({ branches: sk.branches, stem, sign: part.sign, polys: [part.outer, ...part.counters] });
  }
  const stem = Math.max(...pieces.map((x) => x.stem));
  const lengths = resolveWeightInset(params, { stem, unitsPerEm: upm, master: env.master });
  if ('reason' in lengths) return { ok: false, reason: lengths.reason };
  const { w, gap } = lengths;
  /** @type {Vec[][][]} */
  const lines = [];
  // A skeleton that reads a letter wrongly, or a heavy line in a single stroke, can run into the white, which no other check here sees (#683).
  const strays = (/** @type {number} */ k, /** @type {Vec[][]} */ edges, /** @type {(p: Vec) => number} */ outside, cure = 'use the hatch pattern') => {
    let far = 0;
    for (const edge of edges) for (const [i, p] of edge.entries()) {
      far = Math.max(far, outside(p));
      const q = edge[(i + 1) % edge.length];
      if (Math.hypot(q.x - p.x, q.y - p.y) > upm * STRAY) far = Math.max(far, outside({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }));
    }
    return far ? { ok: false, reason: `strand ${k + 1} of ${count} would run ${Math.round(far)} units outside ${where}; ${cure}` } : null;
  };
  const tight = (/** @type {number} */ k) => ({ ok: false, reason: `strand ${k + 1} of ${count} is too tight for a weight of ${round(w)} in ${where} (its edges would cross); use a lighter weight or fewer strands` });
  for (const piece of pieces) {
    const outside = outsideOf(piece.polys, upm * STRAY);
    if (!piece.branches) {
      const r = flowStrands(piece.stroke, piece.caps, { count, inset: gap, weight: w });
      if ('reason' in r) return { ok: false, reason: unlike(piece.own, piece.ref, piece.caps, piece.stroke, `${r.reason} in ${where}`) };
      for (const [k, strand] of r.strands.entries()) {
        const edge = strandOutline(strand, w / 2, piece.sign, r.ends);
        if (!edge || selfCrosses(edge)) return { ok: false, reason: unlike(piece.own, piece.ref, piece.caps, piece.stroke, tight(k).reason) };
        const stray = strays(k, [edge], outside, 'use a lighter weight or the hatch pattern');
        if (stray) return stray;
        lines.push([edge]);
      }
      continue;
    }
    for (const branch of piece.branches) {
      const r = branchStrands(branch, { count, inset: gap, weight: w });
      if ('reason' in r) return { ok: false, reason: `${r.reason} in ${where}` };
      for (const [k, strand] of r.strands.entries()) {
        // A ring is drawn as concentric lines are: two edges, the outer one the glyph's way.
        const edges = r.closed ? ribbon(strand, w / 2, piece.sign) : [strandOutline(strand, w / 2, piece.sign, r.ends)];
        if (!edges || edges.some((e) => !e || selfCrosses(e))) return tight(k);
        const stray = strays(k, /** @type {Vec[][]} */ (edges), outside);
        if (stray) return stray;
        lines.push(/** @type {Vec[][]} */ (edges));
      }
    }
  }
  const contours = lines.reduce((n, l) => n + l.length, 0);
  return { ok: true, pattern: 'flow', count, weight: round(w), inset: round(gap), stem: round(stem), contours, lines, replace: paths.map((/** @type {any} */ p) => p.id) };
}

/** @typedef {'start' | 'reversed' | 'ids' | null} Turned how a later layer's path pairs with the first master's: from another start, backwards, or as it is but for its ids */

/**
 * How a later layer's path pairs with the first master's, as its strands read it: a single stroke takes its ends by node
 * id, so its points are put in the first master's id order; a skeleton reads the paths from their start, so there, and
 * where the layer lacks an id, they pair by place. Null where they pair as they are, the points differ in number, or no
 * start pairs their nodes and handles.
 * @param {any} ref @param {any} path @param {boolean} single @returns {Turned}
 */
export function pairedElsewhere(ref, path, single) {
  if (path.points.length !== ref.points.length) return null;
  const byPlace = pairing(ref, path);
  if (!single) return byPlace;
  const at = new Map(path.points.map((/** @type {any} */ p) => [p.id, p]));
  const points = ref.points.map((/** @type {any} */ p) => at.get(p.id));
  if (points.some((/** @type {any} */ p) => !p)) return byPlace;
  return pairing(ref, { ...path, points }) ? byPlace ?? 'ids' : null;
}

/**
 * The refusal of a later layer whose paths pair with the first master's from another start, or backwards.
 * @param {any} layer @param {any} env @param {any[]} own the layer's paths @param {Turned[]} turned how each of them pairs @param {boolean} single as pairedElsewhere takes it
 * @param {string} where @param {string} lines what is drawn, in a word
 */
export function startedElsewhere(layer, env, own, turned, single, where, lines) {
  const odd = oddFirst(layer, env, (other) => own.every((path) => {
    const q = other.paths.find((/** @type {any} */ x) => x.id === path.id);
    return q?.points.length === path.points.length && !pairedElsewhere(q, path, single);
  }));
  const how = turned.includes('reversed') ? 'the other way round' : turned.includes('start') ? 'from another start node' : 'by place but not by id', name = layerName(layer, env);
  return { ok: false, comparedAll: true, reason: `the points of ${where} pair with ${odd ? `those of ${name} and most other masters ${how} in ${odd}, the first master, so the ${lines} of the others` : `the first master's ${how} in ${name}, so its ${lines}`} may run between other ends; ${mendStart(layer, env, turned, odd)}` };
}

/** pairingMismatch for paths whose nodes and handles may stand in another order, which only another start or the other way round pairs. @param {any} ref @param {any} path @returns {'start' | 'reversed' | null} */
function pairing(ref, path) {
  const kinds = (/** @type {any[]} */ list) => list.map((p) => (p.kind === 'node' ? 'n' : 'h')).join('');
  const want = kinds(ref.points), have = kinds(path.points);
  if (have === want) return pairingMismatch(ref, path);
  const k = (have + have).indexOf(want);
  if (k < 0) return [...have].reverse().join('').repeat(2).includes(want) ? 'reversed' : null;
  // Turned so that they line up, the path may still fit better backwards.
  return pairingMismatch(ref, startedAt(path, k)) === 'reversed' ? 'reversed' : 'start';
}

/** The path with its points from the k-th on. @param {any} path @param {number} k */
const startedAt = (path, k) => ({ ...path, points: [...path.points.slice(k), ...path.points.slice(0, k)] });

/** Points about their centre at unit spread, as pairingMismatch compares them. @param {any[]} points */
function centred(points) {
  const mean = (/** @type {(p: any) => number} */ of) => points.reduce((sum, p) => sum + of(p), 0) / points.length, x = mean((p) => p.x), y = mean((p) => p.y);
  const spread = Math.sqrt(mean((p) => (p.x - x) ** 2 + (p.y - y) ** 2)) || 1;
  return points.map((p) => ({ x: (p.x - x) / spread, y: (p.y - y) / spread, node: p.kind === 'node', corner: p.kind === 'node' && p.nodeType === 'corner' }));
}

/**
 * A closed path that pairing finds amiss, from the first start of its own that pairs, or null. Not from its first point,
 * the start found wanting (#737). A start pairs unless another, or the path backwards, lies PAIRING_MARGIN times closer.
 * So the closest is found first, by halving steps, as near starts lie nearly as close; most starts pass its bar within a
 * few points, and pairing judges only those that do not (#727). @param {any} ref @param {any} path
 */
export function pairedStart(ref, path) {
  const [a, b, back] = [ref.points, path.points, reversedPoints(path.points, true)].map(centred), n = a.length;
  /** How far a ring lies from a, read from its k-th point: given up past most, and Infinity where the points differ in type. @param {typeof a} ring @param {number} k @param {number} most @param {boolean} corners whether a corner differs from a smooth node */
  const apart = (ring, k, most, corners) => {
    let sum = 0;
    for (let i = 0; i < n && sum <= most; i++) {
      const p = a[i], q = ring[(i + k) % n];
      if (p.node !== q.node || (corners && p.corner !== q.corner)) return Infinity;
      sum += (p.x - q.x) ** 2 + (p.y - q.y) ** 2;
    }
    return sum;
  };
  let least = Infinity;
  for (let step = n; step >= 1; step >>= 1) for (let k = 0; k < n; k += step) for (const ring of [b, back]) least = Math.min(least, apart(ring, k, least, true));
  // A little over the bar, for rounding: pairing has the last word.
  const bar = least * PAIRING_MARGIN ** 2 * (1 + 1e-6) + n * 1e-9;
  const at = path.points.findIndex((/** @type {any} */ p, /** @type {number} */ i) => i > 0 && p.kind === 'node' && !(apart(b, i, bar, false) > bar) && !pairing(ref, startedAt(path, i)));
  return at < 0 ? null : startedAt(path, at);
}

/**
 * Whether a part's skeleton reads the same strokes, in the same order and direction, from the starts that pair with the
 * first master's as from the ones its paths have: then the start changes nothing the strands follow, and they match.
 * A counter's start counts too: it says which end of a wall a stroke's lines begin at where the wall goes round the counter (a P's bowl).
 * @param {any[]} ref @param {any[]} own @param {Turned[]} turned
 * @param {ReturnType<typeof skeletonOf>} now the part as it is read from its own starts @param {{ spacing: number, reach: number }} shape
 */
function readsAlike(ref, own, turned, now, shape) {
  if ('reason' in now || turned.includes('reversed')) return false;
  const right = own.map((path, k) => (turned[k] ? pairedStart(ref[k], path) : path));
  if (right.some((path) => !path)) return false;
  const then = skeletonOf(right, shape);
  if ('reason' in then || signature(now) !== signature(then)) return false;
  const near = (/** @type {Vec} */ p, /** @type {Vec} */ q) => Math.hypot(p.x - q.x, p.y - q.y) <= shape.reach;
  return now.branches.every((/** @type {any} */ b, /** @type {number} */ i) => {
    const c = then.branches[i];
    return near(b.a[0], c.a[0]) && near(b.b[0], c.b[0]) && near(b.a[b.a.length - 1], c.a[c.a.length - 1]) && near(b.b[b.b.length - 1], c.b[c.b.length - 1]);
  });
}

/**
 * Put a shape's parts, and the counters of each, in the order the first master has their paths (by id; by place where the
 * first master lacks one of them), since lines pair between layers by their order. By size, two bars of about one size can
 * come one way in Light and the other in Bold (#727). An outline drawn from several paths takes the first of them.
 * @param {{ outer: Vec[], counters: Vec[][] }[]} parts @param {any} layer @param {any} refLayer the first master's, or null
 * @param {any[]} paths the shape's @param {Map<Vec[], number[]>} from the paths each outline is drawn from, by their place in paths
 */
function inPathOrder(parts, layer, refLayer, paths, from) {
  const at = new Map((refLayer ?? layer).paths.map((/** @type {any} */ p, /** @type {number} */ i) => [p.id, i]));
  const byId = paths.every((p) => at.has(p.id));
  const rank = new Map([...from].map(([poly, list]) => [poly, Math.min(...list.map((i) => (byId ? at.get(paths[i].id) : i)))]));
  const byRank = (/** @type {Vec[]} */ a, /** @type {Vec[]} */ b) => /** @type {number} */ (rank.get(a)) - /** @type {number} */ (rank.get(b));
  parts.sort((a, b) => byRank(a.outer, b.outer));
  for (const part of parts) part.counters.sort(byRank);
}

/**
 * The paths each path of an ink outline is drawn from, by their place in paths: those its nodes come from, or whose
 * segments cross at them (segment s7 ends at node n7).
 * @param {any[]} drawn @param {Map<string, any>} source @param {any[]} paths @returns {number[][]}
 */
function sourcesOf(drawn, source, paths) {
  const at = new Map(paths.flatMap((p, i) => p.points.map((/** @type {any} */ q) => [q.id.slice(1), i])));
  return drawn.map((path) => [...new Set(path.points.flatMap((/** @type {any} */ p) => {
    const s = source.get(p.id);
    return (s?.node ? [s.node] : s?.junction ? [s.junction.a, s.junction.b] : []).map((/** @type {string} */ id) => at.get(id.slice(1)));
  }))]);
}

/**
 * Why a later layer's lines would pair with another part's, as a refused plan: its paths, paired with the first master's by
 * id (by place where the first master lacks one of the shape's), lie where others of them do (movedPaths; for rings
 * swappedBySize too), or the shape's lines would take another place among the paths that are left. Null where neither is
 * so. A layer whose paths only stand in another order, each with the first master's ids, still draws: the lines follow the ids.
 * @param {any} layer @param {any} refLayer @param {any} env @param {any[]} covered the shape's paths
 * @param {any} stored the layer as it is stored @param {string} lines what the pattern draws, in a word
 * @param {(a: any, b: any) => boolean} [onePart] given for rings, which are refused by the parts' sizes too: whether two of the shape's paths may change places and leave the lines as they are
 * @param {boolean} [listed] given for an inline, whose channels come in the order each layer lists the shape's paths: whether any other order of them counts
 * @returns {{ ok: false, reason: string, comparedAll?: true } | null}
 */
export function elsewhere(layer, refLayer, env, covered, stored, lines, onePart, listed) {
  const shut = (/** @type {any} */ l) => l.paths.filter((/** @type {any} */ p) => p.closed);
  /** The closed paths of this layer, in its order, and those of another they pair with. @param {any} other */
  const paired = (other) => {
    const own = shut(layer), ref = shut(other), byId = new Map(ref.map((/** @type {any} */ p) => [p.id, p]));
    if (own.length === ref.length && covered.some((p) => !byId.has(p.id))) return { own, ref };
    const both = own.filter((/** @type {any} */ p) => byId.has(p.id));
    return { own: both, ref: both.map((/** @type {any} */ p) => byId.get(p.id)) };
  };
  const lost = (/** @type {any[]} */ own, /** @type {Map<number, number>} */ found) => [...found].some(([k, at]) => covered.includes(own[k]) && !onePart?.(own[k], own[at]));
  const byPlace = (/** @type {any[]} */ ref, /** @type {any[]} */ own) => lost(own, movedPaths(ref, own));
  const strays = (/** @type {any[]} */ ref, /** @type {any[]} */ own) => byPlace(ref, own) || (!!onePart && lost(own, swappedBySize(ref, own)));
  const moved = (/** @type {any} */ other) => { const { own, ref } = paired(other); return strays(ref, own); };
  const ids = new Set(covered.map((p) => p.id)), place = (/** @type {any} */ l) => (listed ? l.paths.flatMap((/** @type {any} */ p) => (ids.has(p.id) ? [p.id] : [])).join(' ') : l.paths.findIndex((/** @type {any} */ p) => ids.has(p.id)));
  const shifted = (/** @type {any} */ other) => place(layer) !== place(other) && layer.paths.length === other.paths.length && layer.paths.every((/** @type {any} */ p) => other.paths.some((/** @type {any} */ q) => q.id === p.id));
  const byId = moved(refLayer);
  if (!byId && !shifted(refLayer)) return null;
  const name = layerName(layer, env), first = firstName(layer, env), own = shut(layer), ref = shut(refLayer), has = shut(stored).length;
  // With a path more or less there is no order to give back: that comes first.
  if (has !== ref.length) return { ok: false, reason: `${name} has ${has} closed path${has === 1 ? '' : 's'} and ${first}, the first master, has ${ref.length}, so the layers are incompatible, and the paths they share lie in other places, so its ${lines} would pair with another part's; give the layers the same paths first, then the same order` };
  const odd = oddFirst(layer, env, (other) => !moved(other) && !shifted(other));
  // Where the order is right already, only the ids name other parts.
  const told = !byId || own.length !== ref.length, order = told || strays(ref, own);
  // Rings are also refused where only the parts' sizes say so, however the paths are paired. That is a sign, not a fact.
  const like = paired(refLayer), sized = byId && !byPlace(like.ref, like.own);
  const paths = `${sized ? 'going by the sizes of its parts, ' : ''}the paths of the glyph ${sized ? 'seem to ' : ''}`, mend = sized ? 'if they do, give' : 'give';
  // Flow strands go by place alone, so this does not refuse them, unless the shape's lines would take another place among the paths.
  const meant = sized && !shifted(refLayer) ? '; if the parts are meant to trade sizes, keep them as they are and use pattern flow, which goes by place alone' : '';
  const ops = [...(order ? ['setPathOrder'] : []), ...(byId ? ['renamePoints'] : [])].join(' and ');
  const what = order ? 'come in another order' : 'have other ids', give = [...(order ? ['order'] : []), ...(byId ? ['ids'] : [])].join(' and ');
  // landmarks reads no intermediate layer and no layers with other numbers of paths, says nothing of ids alone, and
  // compares with the font's default master unless told. It goes by place, so of an order only the sizes or the ids tell it may say nothing.
  const target = env.layer ?? layer.masterId, hint = order && masterOfTarget(target) === target && stored.paths.length === refLayer.paths.length ? `; landmarks with ${odd ? name : first} as its reference ${byPlace(ref, own) ? 'shows' : 'may show'} the order` : '';
  return { ok: false, comparedAll: true, reason: odd
    ? `${paths}${what} in ${odd}, the first master, than in ${name} and most other masters, so the ${lines} of the others would pair with another part's; ${mend} the paths of ${odd} the ${give} they have in ${name}, with ${ops} on ${odd} alone (scope "this")${hint}${meant}`
    : `${paths}${what} in ${name} than in the first master, so its ${lines} would pair with another part's; ${mend} them the first master's ${give}, with ${ops} on that layer alone (scope "this")${hint}${meant}` };
}

/** What mends the pairing on one layer alone, this one or the first master when it is the odd one out; landmarks shows where a master's path should start, and reads no intermediate layer. @param {any} layer @param {any} env @param {Turned[]} turned @param {string | null} odd */
function mendStart(layer, env, turned, odd) {
  const moved = turned.some((t) => t && t !== 'ids'), target = env.layer ?? layer.masterId, name = layerName(layer, env);
  const ops = [...(turned.includes('reversed') ? ['reversePath'] : []), ...(moved ? ['setStartNode'] : []), 'renamePoints'];
  return `give its path ${odd ? `${name}'s` : "the first master's"} ${moved ? 'start node and point ids' : 'point ids'}, with ${ops.join(', ').replace(/, ([^,]*)$/, ' and $1')} on ${odd ?? 'that layer'} alone (scope "this")${moved && masterOfTarget(target) === target ? `; landmarks with ${odd ? name : firstName(layer, env)} as its reference shows where it should start` : ''}`;
}

/** A path's points, by id and type, in order. @param {any} path */
const nodesOf = (path) => path.points.map((/** @type {any} */ p) => `${p.id}${p.kind === 'node' ? '' : ' handle'}`).join(' ');

/** "3 branches" from a signature. @param {string} sig */
const branchCount = (sig) => { const n = sig ? sig.split(', ').length : 0; return `${n} branch${n === 1 ? '' : 'es'}`; };

/**
 * A part's two ends when it is one stroke whose lines across stay inside it; else why its ends
 * could not be found, or null when it has them but its lines across leave it.
 * @param {any} path @param {number} upm
 * @returns {{ caps: any } | { reason: string } | null}
 */
function singleStroke(path, upm) {
  const stroke = strokeOf(path);
  const caps = capsOf(stroke, upm / 100);
  if ('reason' in caps) return caps;
  return crossesOut(stroke, caps) ? null : { caps };
}

/** singleStroke's answer for each path of a first master, by its units per em, so a frame of another master does not read it again (#737). @type {WeakMap<any, Map<number, ReturnType<typeof singleStroke>>>} */
const refStrokes = new WeakMap();

/** singleStroke for a path of the first master, kept with the path, which no edit writes into. @param {any} path @param {number} upm */
function refStroke(path, upm) {
  let byUpm = refStrokes.get(path);
  if (!byUpm) { byUpm = new Map(); refStrokes.set(path, byUpm); }
  if (!byUpm.has(upm)) byUpm.set(upm, singleStroke(path, upm));
  return /** @type {ReturnType<typeof singleStroke>} */ (byUpm.get(upm));
}

/** The first master's skeleton signatures, per layer and paths, so other masters compare without reading it every frame. */
const refSignatures = new WeakMap();

/**
 * The signature of the first master's skeleton for these paths, or why it cannot be read,
 * cached on its layer.
 * @param {any} refLayer @param {any[]} ref @param {{ spacing: number, reach: number }} shape
 */
function refSignature(refLayer, ref, shape) {
  let byKey = refSignatures.get(refLayer.paths);
  if (!byKey) { byKey = new Map(); refSignatures.set(refLayer.paths, byKey); }
  const key = `${ref.map((p) => p.id).join(' ')} ${shape.spacing}`;
  if (!byKey.has(key)) { const sk = skeletonOf(ref, shape); byKey.set(key, 'reason' in sk ? { sig: '', reason: sk.reason } : { sig: signature(sk), reason: '' }); }
  return byKey.get(key);
}

/**
 * The line weight and inset a request asks for, resolved against the shape's stem.
 * @param {any} params @param {{ stem: number, unitsPerEm: number, master?: string }} scale
 * @returns {{ w: number, gap: number } | { reason: string }}
 */
function resolveWeightInset(params, scale) {
  /** @type {number | null} */
  let weight = null;
  /** @type {number | null} */
  let inset = null;
  try {
    weight = resolveLength(params.weight ?? '0.08stem', scale);
    inset = resolveLength(params.inset ?? 0, scale);
  } catch (err) {
    return { reason: /** @type {Error} */ (err).message };
  }
  if (weight == null || !(weight > 0)) return { reason: `weight must be a length more than 0, such as 6 or '0.08stem' (it is ${weight})` };
  if (inset == null || !(inset >= 0)) return { reason: `inset must be a length of 0 or more, such as 4 or '0.05stem' (it is ${inset})` };
  return { w: weight, gap: inset };
}

/**
 * The paths a shape covers, which the lines replace: every closed path for '*'; for an outer
 * path, that path and the counters directly inside it, so an o's outer path is filled round its
 * counter and the counter goes with it. A counter on its own is refused: it is not a shape.
 * @param {any} layer @param {string} shape a path id or '*'
 * @returns {{ paths: any[] } | { reason: string }}
 */
export function shapePaths(layer, shape) {
  /** @type {any[]} */
  const closed = layer.paths.filter((/** @type {any} */ p) => p.closed);
  if (shape === '*') return closed.length ? { paths: closed } : { reason: 'this layer has no closed path to fill' };
  const own = closed.find((p) => p.id === shape);
  if (!own) return { reason: `no closed path ${shape} on this layer` };
  const polys = new Map(closed.map((p) => [p.id, flattenPath(p, STEPS)]));
  const area = new Map(closed.map((p) => [p.id, polygonArea(/** @type {Vec[]} */ (polys.get(p.id)))]));
  const biggest = closed.reduce((a, b) => (Math.abs(/** @type {number} */ (area.get(b.id))) > Math.abs(/** @type {number} */ (area.get(a.id))) ? b : a));
  const sign = Math.sign(/** @type {number} */ (area.get(biggest.id)));
  const inside = (/** @type {any} */ p, /** @type {any} */ q) => pointInPolygon(/** @type {Vec[]} */ (polys.get(p.id))[0], /** @type {Vec[]} */ (polys.get(q.id)));
  // A path with a point that has no place runs neither way: the fills say so themselves.
  const way = Math.sign(/** @type {number} */ (area.get(shape)));
  if (!Number.isNaN(way) && way !== sign) return { reason: `${shape} is a counter (it runs the other way); fill the path round it, or the whole glyph with *` };
  // Counters inside this path and not inside a smaller outer path that is itself inside it.
  const outers = closed.filter((p) => p !== own && Math.sign(/** @type {number} */ (area.get(p.id))) === sign && inside(p, own));
  const counters = closed.filter((p) => Math.sign(/** @type {number} */ (area.get(p.id))) !== sign && inside(p, own) && !outers.some((o) => inside(p, o)));
  return { paths: [own, ...counters] };
}

/** @param {Vec} a @param {Vec} b @param {number} t */
const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/**
 * The shape's parts: each outer polygon with the counters directly inside it. Outer polygons run
 * the way the largest one does; a counter belongs to the smallest outer that holds it.
 * @param {Vec[][]} polys
 */
export function partsOfShape(polys) {
  const withArea = polys.map((poly) => ({ poly, area: polygonArea(poly) })).filter((p) => Math.abs(p.area) > 1e-6);
  if (!withArea.length) return [];
  const sign = Math.sign(withArea.reduce((a, b) => (Math.abs(b.area) > Math.abs(a.area) ? b : a)).area);
  const outers = withArea.filter((p) => Math.sign(p.area) === sign).sort((a, b) => Math.abs(a.area) - Math.abs(b.area));
  const parts = outers.map((o) => ({ outer: o.poly, counters: /** @type {Vec[][]} */ ([]), sign }));
  for (const c of withArea.filter((p) => Math.sign(p.area) !== sign)) {
    const k = outers.findIndex((o) => pointInPolygon(c.poly[0], o.poly));
    if (k >= 0) parts[k].counters.push(c.poly);
  }
  return parts;
}

/**
 * POINTS spokes across a part, each from a point on its outline to the matching point on its
 * counter, or to its deepest point when it has none; refused when a spoke leaves the part. Each
 * spoke carries the exact distances to the outline (a) and the counter (b) at SAMPLES even steps
 * along it, which is all the lines are placed from.
 * @param {{ outer: Vec[], counters: Vec[][] }} part
 * @returns {{ spokes: Spoke[], stem: number, depth: number } | { reason: string }}
 */
function spokesOf(part) {
  const outer = resample(part.outer, POINTS);
  const counter = part.counters[0];
  const deep = counter ? null : deepestPoint(part.outer);
  const inner = counter ? resample(counter, POINTS) : null;
  const walls = counter ? [part.outer, counter] : [part.outer];
  const toOuter = edgesOf(part.outer), toCounter = counter ? edgesOf(counter) : null;
  /** @type {Spoke[]} */
  const spokes = [];
  let stem = deep ? 2 * deep.depth : 0;
  for (const [i, o] of outer.entries()) {
    const c = inner ? inner[i] : /** @type {{ at: Vec }} */ (deep).at;
    // A spoke may touch the outline only at its own ends.
    if (walls.some((w) => crosses(lerp(o, c, 1e-3), lerp(o, c, counter ? 1 - 1e-3 : 1), w))) {
      return { reason: counter ? 'the counter is too far off centre for straight lines across the stroke' : 'the shape has a waist or a hollow, so rings cannot go round its deepest point' };
    }
    const a = new Float64Array(SAMPLES), b = new Float64Array(SAMPLES);
    for (let k = 0; k < SAMPLES; k++) {
      const p = lerp(o, c, k / (SAMPLES - 1));
      a[k] = k === 0 ? 0 : toOuter(p);
      b[k] = toCounter ? (k === SAMPLES - 1 ? 0 : toCounter(p)) : 0;
    }
    if (toCounter) stem = Math.max(stem, 2 * Math.min(a[SAMPLES >> 1], b[SAMPLES >> 1]));
    spokes.push({ o, c, a, b, counter: !!counter });
  }
  return { spokes, stem, depth: deep ? deep.depth : 0 };
}

/** Whether segment a-b crosses an edge of a closed polygon. @param {Vec} a @param {Vec} b @param {Vec[]} poly */
function crosses(a, b, poly) {
  for (let i = 0, n = poly.length; i < n; i++) if (segmentsCross(a, b, poly[i], poly[(i + 1) % n])) return true;
  return false;
}

/** @typedef {{ o: Vec, c: Vec, a: Float64Array, b: Float64Array, counter: boolean }} Spoke */

/**
 * The share of the way across the stroke at each sample of a spoke: 0 at the outline (or inset
 * from it), 1 at the counter or at the deepest point's depth. Never falls back along the spoke,
 * so each line crosses it once.
 * @param {Spoke} spoke @param {number} inset @param {number} depth
 */
function shares({ a, b, counter }, inset, depth) {
  const out = new Float64Array(a.length);
  let top = 0;
  for (let k = 0; k < a.length; k++) {
    const x = Math.max(0, a[k] - inset);
    let v;
    if (counter) { const y = Math.max(0, b[k] - inset); v = x + y > 0 ? x / (x + y) : 0.5; } else v = x / Math.max(1e-9, depth - inset);
    if (k === a.length - 1) v = Math.max(v, 1);
    top = Math.max(top, v);
    out[k] = top;
  }
  return out;
}

/**
 * Where along a spoke the share reaches v, between the samples either side (a cubic through
 * the four samples round the crossing, kept inside the bracket), as a fraction of the spoke.
 * @param {Float64Array} s @param {number} v
 */
function crossing(s, v) {
  const n = s.length;
  let k = 0;
  while (k < n - 2 && s[k + 1] < v) k++;
  const lo = s[k], hi = s[k + 1];
  let u = hi > lo ? (v - lo) / (hi - lo) : 0.5;
  // Refine with the Catmull-Rom curve through the neighbouring samples; the share bends gently.
  const p0 = s[Math.max(0, k - 1)], p3 = s[Math.min(n - 1, k + 2)];
  /** @param {number} t */
  const f = (t) => 0.5 * (2 * lo + (-p0 + hi) * t + (2 * p0 - 5 * lo + 4 * hi - p3) * t * t + (-p0 + 3 * lo - 3 * hi + p3) * t * t * t) - v;
  for (let it = 0; it < 4; it++) {
    const d = (f(u + 1e-4) - f(u - 1e-4)) / 2e-4;
    if (!(Math.abs(d) > 1e-9)) break;
    u = Math.min(1, Math.max(0, u - f(u) / d));
  }
  return (k + u) / (n - 1);
}

/**
 * The point inside a polygon farthest from its edges, and that distance: the best of a 24 by 24
 * grid, then climbed to within a hundredth of a unit.
 * @param {Vec[]} poly
 */
function deepestPoint(poly) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of poly) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y; }
  const n = 24;
  const distance = edgesOf(poly);
  let at = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, depth = -1;
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
    const p = { x: x0 + ((x1 - x0) * i) / n, y: y0 + ((y1 - y0) * j) / n };
    if (!pointInPolygon(p, poly)) continue;
    const d = distance(p);
    if (d > depth) { depth = d; at = p; }
  }
  let step = Math.max(x1 - x0, y1 - y0) / n;
  while (step > 0.01) {
    let moved = false;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const p = { x: at.x + dx * step, y: at.y + dy * step };
      if (!pointInPolygon(p, poly)) continue;
      const d = distance(p);
      if (d > depth) { depth = d; at = p; moved = true; }
    }
    if (!moved) step /= 2;
  }
  return { at, depth };
}

/**
 * Whether an edge of a line loops back over itself: an offset edge does that where the line bends
 * tighter than half its weight, in a small loop, so each edge is checked against its next
 * LOOP_REACH edges. (Lines heavier than their spacing overlap their neighbours instead, which
 * the nonzero fill draws as one band.)
 * @param {Vec[]} poly
 */
export function selfCrosses(poly) {
  const n = poly.length;
  // The points once into flat arrays, and each pair's boxes compared before its sides, since this runs on every strand
  // every frame (#737). Two edges whose boxes are apart cannot cross, though segmentsCross can read the rounding of two
  // on one line as a crossing: so they are passed over, and such a strand is no longer refused.
  const X = new Float64Array(n), Y = new Float64Array(n);
  for (let i = 0; i < n; i++) { X[i] = poly[i].x; Y[i] = poly[i].y; }
  // Where the points run on one way, all rising, say, no two edges of the run that share no point can meet: their boxes
  // are apart. So each edge starts its search at the first edge past the longest such run it lies in.
  const past = new Int32Array(n);
  for (const V of [X, Y]) for (let from = 0; from < n - 1;) {
    let to = from + 1;
    if (V[to] > V[from]) while (to < n - 1 && V[to + 1] > V[to]) to++;
    else if (V[to] < V[from]) while (to < n - 1 && V[to + 1] < V[to]) to++;
    for (let i = from; i < to; i++) if (to > past[i]) past[i] = to;
    from = to;
  }
  for (let i = 0; i < n; i++) {
    const i2 = (i + 1) % n, ax = X[i], ay = Y[i], bx = X[i2], by = Y[i2];
    const lx = Math.min(ax, bx), hx = Math.max(ax, bx), ly = Math.min(ay, by), hy = Math.max(ay, by);
    // The next edge shares a point with this one, so the search starts one further on.
    for (let k = Math.max(2, past[i] - i); k <= LOOP_REACH && k < n - 1; k++) {
      const j = (i + k) % n, j2 = (j + 1) % n, cx = X[j], cy = Y[j], dx = X[j2], dy = Y[j2];
      if ((cx < lx && dx < lx) || (cx > hx && dx > hx) || (cy < ly && dy < ly) || (cy > hy && dy > hy)) continue;
      if (sideOf(ax, ay, bx, by, cx, cy) * sideOf(ax, ay, bx, by, dx, dy) < 0 && sideOf(cx, cy, dx, dy, ax, ay) * sideOf(cx, cy, dx, dy, bx, by) < 0) return true;
    }
  }
  return false;
}

/** Whether a closed line turns back on itself anywhere (two steps more than 120° apart). @param {Vec[]} c */
function folds(c) {
  for (let i = 0, n = c.length; i < n; i++) {
    const a = c[i], b = c[(i + 1) % n], d = c[(i + 2) % n];
    const ux = b.x - a.x, uy = b.y - a.y, vx = d.x - b.x, vy = d.y - b.y;
    const l = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    if (l > 1e-12 && (ux * vx + uy * vy) / l < -0.5) return true;
  }
  return false;
}

/**
 * A closed polygon prepared for many distance queries, on a grid whose cells are an eighth of its longer side.
 * @param {Vec[]} poly
 */
function edgesOf(poly) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of poly) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y; }
  return distanceToEdges([poly], Math.max(x1 - x0, y1 - y0, 1e-6) / 8);
}

/**
 * Distance from a point to the nearest edge of any of the loops, from one grid over all their
 * edges (cells cell wide, each listing the edges its box meets), searched ring by ring outward.
 * Infinity when the loops have no edge.
 * @param {Vec[][]} loops @param {number} cell a cell's width, or more where the grid would have over MOST_CELLS
 * @returns {(p: Vec) => number}
 */
export function distanceToEdges(loops, cell) {
  /** @type {number[]} */
  const e = [];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const l of loops) for (let i = 0; i < l.length; i++) {
    const a = l[i], b = l[(i + 1) % l.length];
    e.push(a.x, a.y, b.x - a.x, b.y - a.y);
    x0 = Math.min(x0, a.x); x1 = Math.max(x1, a.x); y0 = Math.min(y0, a.y); y1 = Math.max(y1, a.y);
  }
  if (!e.length) return () => Infinity;
  // The answer is the same whatever the cells, but a long slanted stroke would have a grid as large as its square (#737).
  const wide = x1 - x0, tall = y1 - y0, size = Math.max(cell, Math.sqrt(wide / MOST_CELLS) * Math.sqrt(tall), Math.max(wide, tall) / MOST_CELLS);
  const m = e.length / 4, W = Math.floor((x1 - x0) / size) + 1, H = Math.floor((y1 - y0) / size) + 1;
  const cx = (/** @type {number} */ v) => Math.min(W - 1, Math.max(0, Math.floor((v - x0) / size)));
  const cy = (/** @type {number} */ v) => Math.min(H - 1, Math.max(0, Math.floor((v - y0) / size)));
  const start = new Int32Array(W * H + 1);
  const each = (/** @type {(c: number, i: number) => void} */ f) => {
    for (let i = 0; i < m; i++) {
      const k = i * 4, ax = e[k], ay = e[k + 1], bx = ax + e[k + 2], by = ay + e[k + 3];
      const a1 = cx(Math.max(ax, bx)), b0 = cy(Math.min(ay, by)), b1 = cy(Math.max(ay, by));
      for (let a = cx(Math.min(ax, bx)); a <= a1; a++) for (let b = b0; b <= b1; b++) f(b * W + a, i);
    }
  };
  each((c) => { start[c + 1]++; });
  for (let c = 0; c < W * H; c++) start[c + 1] += start[c];
  const list = new Int32Array(start[W * H]), fill = start.slice(0, W * H);
  each((c, i) => { list[fill[c]++] = i; });
  const seen = new Int32Array(m);
  let stamp = 0;
  return (p) => {
    stamp++;
    let best = Infinity;
    const gx = Math.floor((p.x - x0) / size), gy = Math.floor((p.y - y0) / size);
    // Cells r rings out are at least (r - 1) cells away; stop once nothing there can be nearer.
    // A point outside the grid starts from its nearest cell and searches until every cell is seen.
    // No ring nearer than that cell holds one, so the search starts there: a small counter's grid is far from a large outline (#737).
    const away = Math.max(0, -gx, -gy, gx - W + 1, gy - H + 1), reach = Math.max(W, H) + away;
    for (let r = away; r <= reach; r++) {
      if (r > 0 && best <= ((r - 1) * size) ** 2) break;
      for (let i = Math.max(0, gx - r); i <= Math.min(W - 1, gx + r); i++) for (let side = i === gx - r || i === gx + r, j = side ? Math.max(0, gy - r) : gy - r, last = side ? Math.min(H - 1, gy + r) : gy + r, step = side ? 1 : 2 * r; j <= last; j += step) {
        if (j < 0 || j >= H) continue;
        const c = j * W + i;
        for (let q = start[c]; q < start[c + 1]; q++) {
          const n = list[q];
          if (seen[n] === stamp) continue;
          seen[n] = stamp;
          const k = n * 4, dx = e[k + 2], dy = e[k + 3], l2 = dx * dx + dy * dy;
          const t = l2 ? Math.max(0, Math.min(1, ((p.x - e[k]) * dx + (p.y - e[k + 1]) * dy) / l2)) : 0;
          const d = (e[k] + dx * t - p.x) ** 2 + (e[k + 1] + dy * t - p.y) ** 2;
          if (d < best) best = d;
        }
      }
    }
    return Math.sqrt(best);
  };
}

/** Put the lines in place of the shape's paths, on a draft layer. */
function apply(/** @type {any} */ draft, /** @type {string} */ target, /** @type {any} */ r) {
  const gone = new Set(r.replace);
  // The lines take the place of the first path they replace, so every master, whose paths
  // match, has them at the same index; their ids come from newId, as every treatment's do.
  const at = draft.paths.findIndex((/** @type {any} */ p) => gone.has(p.id));
  const kept = draft.paths.filter((/** @type {any} */ p) => !gone.has(p.id));
  const before = draft.paths.slice(0, Math.max(0, at)).filter((/** @type {any} */ p) => !gone.has(p.id)).length;
  /** @type {any[]} */
  const made = [];
  let added = 0;
  for (const edges of r.lines) {
    for (const edge of edges) {
      // A hatch is cut to its own master's outline, so no blend may pair its lines with another's (#540).
      const path = { id: newId(draft, 'p'), closed: true, points: /** @type {any[]} */ ([]), ...(r.pattern === 'hatch' ? { perMaster: 'hatch' } : {}) };
      made.push(path);
      for (const p of edge) path.points.push({ id: newId(draft, 'n'), x: p.x, y: p.y, kind: 'node', nodeType: 'corner' });
      added += edge.length;
    }
  }
  draft.paths = [...kept.slice(0, before), ...made, ...kept.slice(before)];
  return { ok: true, added };
}

/**
 * n points evenly along a closed loop, counterclockwise, from the point straight below the
 * centre of its bounds (the lowest crossing of that vertical), so the start is the same place in
 * every master and does not jump along a flat bottom.
 * @param {Vec[]} loop @param {number} n
 */
function resample(loop, n) {
  const pts = polygonArea(loop) < 0 ? [...loop].reverse() : [...loop];
  let x0 = Infinity, x1 = -Infinity;
  for (const p of pts) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; }
  const cx = (x0 + x1) / 2;
  let at = null, k0 = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    if ((a.x - cx) * (b.x - cx) > 0 || a.x === b.x) continue;
    const y = a.y + ((cx - a.x) / (b.x - a.x)) * (b.y - a.y);
    if (!at || y < at.y) { at = { x: cx, y }; k0 = i; }
  }
  if (!at) { at = pts[0]; k0 = pts.length - 1; }
  const ring = [at, ...pts.slice(k0 + 1), ...pts.slice(0, k0 + 1), at];
  const cum = [0];
  for (let i = 1; i < ring.length; i++) cum.push(cum[i - 1] + Math.hypot(ring[i].x - ring[i - 1].x, ring[i].y - ring[i - 1].y));
  const total = cum[cum.length - 1];
  const out = [];
  let k = 0;
  for (let i = 0; i < n; i++) {
    const d = (i / n) * total;
    while (k < cum.length - 2 && cum[k + 1] < d) k++;
    const t = (d - cum[k]) / (cum[k + 1] - cum[k] || 1);
    out.push({ x: ring[k].x + (ring[k + 1].x - ring[k].x) * t, y: ring[k].y + (ring[k + 1].y - ring[k].y) * t });
  }
  return out;
}

/**
 * The two edges of a line weight 2·half wide around a counterclockwise centre line: the outer
 * edge runs the glyph's outer way (sign), the inner one the other way. Null when the inner
 * edge turns inside out (a ring smaller than its weight) or either edge runs backwards anywhere.
 * @param {Vec[]} c @param {number} half @param {number} sign
 */
function ribbon(c, half, sign) {
  const n = c.length;
  const outer = [], inner = [];
  // Each edge segment runs parallel to its centre segment, half the weight out: a vertex sits
  // where its two offset segments meet (a mitre), so a sharp corner, as in the rings of an I,
  // stays sharp on both edges instead of bulging or folding.
  /** Outward normal of the segment from c[i] to c[i + 1], for a counterclockwise loop. @param {number} i */
  const normal = (i) => {
    const a = c[i], b = c[(i + 1) % n], tx = b.x - a.x, ty = b.y - a.y, l = Math.hypot(tx, ty) || 1;
    return { x: ty / l, y: -tx / l };
  };
  for (let i = 0; i < n; i++) {
    const n1 = normal((i - 1 + n) % n), n2 = normal(i);
    const k = 1 + n1.x * n2.x + n1.y * n2.y;
    if (k < 0.1) return null; // a turn of more than about 150°: no mitre reaches it
    const mx = (n1.x + n2.x) / k, my = (n1.y + n2.y) / k;
    outer.push({ x: round(c[i].x + mx * half), y: round(c[i].y + my * half) });
    inner.push({ x: round(c[i].x - mx * half), y: round(c[i].y - my * half) });
  }
  const area = polygonArea(c), innerArea = polygonArea(inner);
  if (innerArea <= 0 || innerArea > area) return null;
  const a = trimmed(outer, c), b = trimmed(inner, c);
  if (!a || !b) return null;
  return sign > 0 ? [a, [...b].reverse()] : [[...a].reverse(), b];
}
