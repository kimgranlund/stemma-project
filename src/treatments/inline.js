// The inline: one channel of the paper colour cut along each stroke's centre line, through its
// junctions, as in an inline display face (GitHub #461, slice 2b). The letter keeps its outline;
// the channel's contours are added after it, wound as holes. With end through (#519) the channel
// runs out of each terminal, and inlineThrough.js joins its edges to the outline there.
//
//        ┌──────────────┐          The strokes come from the joined skeleton (skeleton.js): an
//        │ ┌──────────┐ │ ← stop   H's stems run foot to top, and its bar meets both. Each stroke
//        └─┤ ┌──────┐ ├─┘          gets a ribbon `width` wide on its centre line, shifted by
//          │ │      │ │            `offset`. A stopped end leaves an end wall as thick as the
//        ┌─┘ │      │ └─┐          side walls there. Where a stroke meets another, its two edges
//        │ ┌─┘      └─┐ │          are cut on the host's near edge and those two points go into
//        └─┘          └─┘          it; where two strokes cross, each one's edges cut the other's.
//                                  The outline is built by construction, with no general boolean,
// so its point count follows from the join forms: a host with meets, a crossing, and
// a ring with meets. Any other form is refused by name.
//
// Every master reads its own strokes and finds its own events along each (its ends, joins and
// corners), which must match the first master's in kind, order and side; only the number of
// points in each piece between events is taken from the first master. So every master gives the
// same contours with the same point counts in the same order, or says why not.
//
// Four checks guard what is drawn. Coverage: the ink deeper than 0.35 stem must lie within one
// cell of a stroke's ribbon, or a stroke was dropped or mis-split. A flat-ended arm too shallow for
// that check, and that no stroke runs into, is refused too. The wall check: the channel's
// centre keeps width / 2 plus one wall from the outline and stays in the ink along every segment,
// which a channel cut across a counter fails. And the channel's own outline must not fold. Between this
// layer and each source it blends from, the channel must still not fold, and keep half a wall (#722).

import { firstLayer, layerName, movedPaths } from './firstMaster.js';
import { clone, newId, unitsPerEmOf, flattenPath, splitTarget } from '../core/model.js';
import { polygonArea, pointInPolygon, lineIntersection, lineNearest, round2 as round, polygonsCross, reversedPoints, segmentsCross, sideOf } from '../core/geometry.js';
import { resolveLength } from './inkTrap.js';
import { shapePaths, partsOfShape, distanceToEdges, elsewhere, pairedElsewhere, pairedStart, startedElsewhere } from './fillLines.js';
import { skeletonOf, joinedSkeleton, signature, tooLarge } from './skeleton.js';
import { outlineOf, openEnds, openingsKey, wallsBeside, joinArcs } from './inlineThrough.js';

/** @import { Vec } from '../core/types.js' */

const STEPS = 12; // line pieces per curve when flattening the outline
const SKELETON_SPACING = 125; // the skeleton samples the outline every em / this many units
const SKELETON_REACH = 100; // and measures a corner's turn over em / this many
const BETWEEN = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.1, 0.9]; // the places between two masters where the channel is checked for tangles, then for its wall (nine, Kim, #734)
const POINT_SPACING = 62.5; // a piece between events gets a point every em / this many units of the first master's length
const CELL = 250; // em / this: deep ink farther than this from a ribbon is missed, and the wall check samples this often
const CAP = 1.25; // the usable width is a stroke's width capped at this many times its median
const DEEP = 0.35; // deep ink lies at least this many stems from the outline
/** A missed arm: corners past this many degrees, an end at least this many stems wide, sides at least this many long, of which this part is bare of any stroke. An arm this many times as long as it is thick has a stroke of its own where the arm across the stem from it has (own), and two that are both short need this (both). */
const ARM = { corner: 40, wide: 0.5, deep: 0.2, bare: 0.55, own: 0.6, both: 0.7 };
const CORNER = 30; // degrees: a centre line that turns more within CORNER_SPAN samples has a corner
const CORNER_SPAN = 3;
/** A dart: the centre line turns by more than this many degrees at one sample, narrower than both beside it; and one such sample in the stroke lies more than this many of the skeleton's steps off the line between those two. */
const DART = { turn: 60, off: 0.5 };
/** A jog: two corners within this many stems, that together turn under this many degrees, so one way and back; the stems either side it is straightened over; the part of its least width the straight piece keeps; and how many stems away the next corner, or the stroke's end, is at least. */
const JOG = { apart: 0.2, turn: 30, over: 0.5, keeps: 0.45, alone: 0.35 };
/** How a master is read again when its corners do not match the first master's: with every jog kept, then with jogs past the limits straightened too. The checks of what is drawn still apply. */
const FOLLOW = [null, { ...JOG, apart: 0.35, keeps: 0, alone: 0.1 }];
const SHIFT = 1; // stems that a corner may lie further along its stroke, as a part of its length, than the first master's, where one jog was straightened and another kept
const TOLERANCE = 0.5; // units the wall check forgives, for rounding
const GRID_EDGES = 128; // a blended wall check lists the outline's edges in a grid above this many, where a grid is faster than a scan (#734)
const BLENDED_WALL = 0.5; // the part of a wall the channel keeps between two masters, where curves blended point for point come nearer each other (#722)

export const inline = {
  id: 'inline',
  label: 'Inline',
  summary: 'Cut one channel of the paper colour along each stroke\'s centre line, through its junctions; the outline stays.',
  appliesTo: 'shapes (the whole glyph or one path)',
  targetKind: 'shape',
  params: {
    type: 'object',
    properties: {
      width: { description: "The channel's width: 12, '0.15stem', '1.2%em', or { Light: 6, Bold: 14 }" },
      end: { type: 'string', enum: ['stop', 'through'], description: 'stop short of a terminal (the default), or run through it' },
      offset: { description: 'Sideways from the centre line: left of a stroke read left to right or bottom to top, outward on a ring' },
      endWall: { description: 'Ink left at a stopped end; by default as thick as the side walls there' },
    },
    additionalProperties: false,
  },
  plan,
  apply,
  deps,
};

/**
 * What a glyph's inline depends on besides its own layer: events are matched against, and point
 * counts taken from, the glyph's first master, so an edit there redraws every master.
 * @param {any} params @param {any} env @param {any} layer
 */
function deps(params, env, layer) {
  const first = firstLayer(layer, env);
  if (!first) return [];
  const g = env.glyphs[layer.glyph];
  // The sources this layer blends from are drawn without their own neighbours, so none of theirs count here.
  return [first, ...towardFirst(layer, env).map((s) => layerAt(g, s)).filter((l) => l && l !== first)];
}

/** A glyph's layer at a target: a master's, or an intermediate layer's ('m1~i1'). @param {any} g @param {string} target */
const layerAt = (g, target) => { const [mid, sid] = splitTarget(target); return sid ? g?.intermediates?.[sid] ?? null : g?.layers?.[mid] ?? null; };

/** The sources each glyph's layer blends from, by env, then by glyph and the targets it has layers at. @type {WeakMap<any, Map<string, string[]>>} */
const towards = new WeakMap();

/**
 * The targets of the sources a layer blends from, toward the first master: for each axis on which it lies away from
 * the first, the nearest source on that axis between it and the first (the first included) that the glyph has a layer
 * at and that lies where this layer does on every other axis. On one axis, or along a grid's lines, that is the source
 * the font blends this layer with. None found, the first master; for the first master itself, none. Without the
 * env's layer and sources (an env built by hand), the first master.
 * @param {any} layer @param {any} env @returns {string[]}
 */
function towardFirst(layer, env) {
  const g = env?.glyphs?.[layer.glyph];
  const first = g ? Object.keys(g.layers)[0] : null;
  const me = env?.layer ?? layer.masterId;
  if (!first || me === first) return [];
  if (!env.sources) return [first];
  const sub = Object.keys(g.intermediates ?? {}).join(' ');
  const key = `${layer.glyph} ${Object.keys(g.layers).join(' ')} | ${sub} | ${me}`;
  let byGlyph = towards.get(env);
  if (!byGlyph) { byGlyph = new Map(); towards.set(env, byGlyph); }
  if (byGlyph.has(key)) return /** @type {string[]} */ (byGlyph.get(key));
  const find = (/** @type {string} */ target) => env.sources.find((/** @type {any} */ s) => s.target === target);
  const here = find(me)?.location, to = find(first)?.location;
  /** @type {string[]} */
  let out = [first];
  if (here && to) {
    const axes = Object.keys(here), have = env.sources.filter((/** @type {any} */ s) => s.target !== me && layerAt(g, s.target));
    const found = axes.filter((a) => here[a] !== to[a]).map((a) => {
      const on = have.filter((/** @type {any} */ s) => axes.every((b) => b === a || s.location[b] === here[b]) && (s.location[a] - here[a]) * (to[a] - here[a]) > 0 && Math.abs(s.location[a] - here[a]) <= Math.abs(to[a] - here[a]));
      on.sort((/** @type {any} */ x, /** @type {any} */ y) => Math.abs(x.location[a] - here[a]) - Math.abs(y.location[a] - here[a]));
      return on[0]?.target;
    }).filter(Boolean);
    if (found.length) out = [...new Set(found)];
  }
  return keep(byGlyph, key, out);
}

/** @typedef {{ x: number, y: number }} P */

/**
 * Read the glyph, check it, and build the channel; nothing is changed. A later layer whose paths come in another order than
 * the first master's, or start elsewhere, is refused for that, in the words of the flow strands, where putting it right
 * would draw another channel, or one at all: the layers would blend one part into another, or a channel into its far side (#727).
 * @param {any} layer @param {string} target @param {any} params @param {any} [env]
 * @param {any} [stored] the layer as it is stored, where layer is its ink outline
 */
function plan(layer, target, params, env = {}, stored = layer) {
  const now = channelOf(layer, target, params, env), ref = firstLayer(layer, env);
  const shape = target.startsWith('shape:') ? target.slice(6) : target, covered = ref ? shapePaths(layer, shape) : null;
  if (!covered || 'reason' in covered) return now;
  const right = putRight(layer, ref, covered.paths);
  if (!right) return now;
  const then = channelOf(right.layer, target, params, env);
  if (!then.ok || (now.ok && sameChannel(outlinesOf(now), outlinesOf(then), unitsPerEmOf(env) / SKELETON_REACH))) return now;
  const where = shape === '*' ? env.glyphs[layer.glyph].name ?? layer.glyph : shape;
  return (right.moved && elsewhere(layer, ref, env, covered.paths, stored, 'channel', undefined, true)) || (right.turned.some(Boolean) ? startedElsewhere(layer, env, covered.paths, right.turned, false, where, 'channel') : now);
}

/**
 * A later layer with its paths in the first master's order, by where they lie, and each from the start that pairs with the
 * first master's: null where they are so already, or no start pairs. With it, whether their order changed, and how each of
 * the shape's paths pairs as it is.
 * @param {any} layer @param {any} ref the first master's layer @param {any[]} covered the shape's paths
 */
function putRight(layer, ref, covered) {
  const byId = new Map(ref.paths.map((/** @type {any} */ p, /** @type {number} */ i) => [p.id, i]));
  const own = layer.paths.filter((/** @type {any} */ p) => p.closed && ref.paths[byId.get(p.id)]?.closed);
  if (covered.some((p) => !own.includes(p))) return null;
  const pairs = own.map((/** @type {any} */ p) => ref.paths[byId.get(p.id)]), lies = movedPaths(pairs, own);
  const to = new Map(own.map((/** @type {any} */ p, /** @type {number} */ k) => [p, pairs[lies.get(k) ?? k]]));
  const turned = covered.map((p) => pairedElsewhere(to.get(p), p, false));
  const inOrder = [...own].sort((a, b) => byId.get(to.get(a).id) - byId.get(to.get(b).id)), moved = lies.size > 0 || inOrder.some((p, k) => p !== own[k]);
  if (!moved && !turned.some(Boolean)) return null;
  const put = inOrder.map((p) => {
    const how = turned[covered.indexOf(p)], q = how === 'reversed' ? { ...p, points: reversedPoints(p.points, true) } : p;
    const from = how && (how === 'start' || pairedElsewhere(to.get(p), q, false)) ? pairedStart(to.get(p), q) : q;
    return from && { ...from, id: to.get(p).id };
  });
  if (put.some((p) => !p)) return null;
  let k = 0;
  return { layer: { ...layer, paths: layer.paths.map((/** @type {any} */ p) => (to.has(p) ? put[k++] : p)) }, moved, turned };
}

/** Whether two drawings have the same contours, point by point within reach. @param {P[][]} a @param {P[][]} b @param {number} reach */
const sameChannel = (a, b, reach) => sameCounts(a, b) && a.every((l, i) => l.every((p, k) => norm(p.x - b[i][k].x, p.y - b[i][k].y) <= reach));

/** The channel of a layer as its paths stand, or why there is none. @param {any} layer @param {string} target @param {any} params @param {any} env @returns {any} */
function channelOf(layer, target, params, env) {
  const shape = target.startsWith('shape:') ? target.slice(6) : target;
  const where = shape === '*' ? (env.glyphs?.[layer.glyph]?.name ?? layer.glyph ?? 'the glyph') : shape;
  const end = params.end ?? 'stop';
  if (end !== 'stop' && end !== 'through') return { ok: false, reason: `end is stop or through, not ${end}` };
  let read = readShape(layer, shape, where, env);
  if ('reason' in read) return { ok: false, reason: read.reason };
  const ref = firstLayer(layer, env);
  let want = null;
  if (ref) {
    const r = referenceOf(ref, read.ids, where, env);
    if ('reason' in r) return { ok: false, reason: `the first master's strokes of ${where} cannot be read (${r.reason}), so this master has nothing to match` };
    want = r;
    numberLike(read, r);
    const same = () => r.key === read.key && cornersAlike(read, r);
    // Each master judges its own jogs, so one near a limit can be straight here and not there: the first decides.
    for (const jog of same() ? [] : FOLLOW) {
      if (!jog && !read.parts.some((/** @type {any} */ part) => part.strokes.some((/** @type {Stroke} */ st) => st.jogged))) continue; // it kept them all
      const again = readShape(layer, shape, where, env, jog);
      if ('reason' in again) continue;
      numberLike(again, r);
      read = again;
      if (same()) break;
    }
    if (!same()) return { ok: false, reason: `the strokes of ${where} join differently in ${layerName(layer, env)} than in the first master; make them meet the same way in every master` };
  }
  /** @type {P[][]} */
  const loops = [];
  /** @type {{ source: any, contours: any[][] }[]} */
  const opened = [];
  /** @type {Ink[]} */
  const inks = [];
  const through = end === 'through';
  const facts = { width: 0, offset: 0, endWall: /** @type {number | null} */ (null), stem: 0 };
  // One stem for the whole glyph, its widest stroke's, so a length such as '0.15stem' is the same in every part.
  const stem = stemOf(read.parts);
  const firstKeys = through && want ? openingsOfFirst(want, ref, params, env, where) : { keys: [] };
  if ('reason' in firstKeys) return { ok: false, reason: `the first master's inline of ${where} cannot run through its ends (${firstKeys.reason}), so this master has nothing to match` };
  for (const [k, part] of read.parts.entries()) {
    const built = buildPart(part, params, { env, where, stem, upm: read.upm, counts: want ? want.parts[k].counts : part.counts, flips: want ? want.parts[k].flips : part.flips, through, openKey: firstKeys.keys[k] ?? null });
    if ('reason' in built) return { ok: false, reason: built.reason };
    loops.push(...built.loops);
    opened.push(...built.opened);
    inks.push(built.ink);
    Object.assign(facts, { width: round(built.w), offset: round(built.off), endWall: built.endWall == null ? null : round(built.endWall), stem: round(stem) });
  }
  // Each source this layer blends from is drawn without its own neighbours, so nothing chains (#700).
  if (want && !env.alone) {
    const mine = { outlines: outlinesOf({ loops, opened }), inks };
    for (const from of towardFirst(layer, env)) {
      const theirs = from === ref.masterId ? drawnOfFirst(want, ref, target, params, env) : drawnOfSource(want, layerAt(env.glyphs[layer.glyph], from), from, target, params, env);
      const between = betweenMasters(theirs, mine);
      if (!between) continue;
      const name = env.sources?.find((/** @type {any} */ s) => s.target === from)?.name ?? env.masters?.[from]?.name ?? (from === ref.masterId ? 'the first master' : from), mineName = layerName(layer, env);
      const how = `between ${name} and ${mineName}, ${between.t} of the way from ${name} to ${mineName}, near ${at(between.at)}`;
      if (between.wall) return { ok: false, reason: `the inline in ${where} would come closer to the outline than half a wall ${how}: the channel and the outline move differently between them; draw each corner in the same place in every master, or try a smaller width or offset` };
      return { ok: false, reason: `the inline in ${where} would cross itself ${how}: their strokes turn in different places; draw each corner in the same place, and as sharp, in every master` };
    }
  }
  // An end wall belongs to a stopped end; one left over from stop is kept on the treatment and said to do nothing.
  const ignored = through && params.endWall != null ? { ignored: ['endWall'] } : {};
  const result = { ok: true, end, ...facts, contours: loops.length + opened.reduce((n, o) => n + o.contours.length, 0), skippedParts: read.skipped, loops, ...(through ? { opened } : {}), ...ignored };
  // What the wall check read, for a master that blends with this one; not part of what a plan reports.
  return Object.defineProperty(result, 'inks', { value: inks });
}

/**
 * What one part's wall check read: its paths' ids, its outline, the channel's centre lines and width, and where its
 * ends open, as plain numbers that blend.
 * @typedef {{ paths: string, outline: P[][], centres: Centre[], w: number, cell: number, opens: Opens | null }} Ink
 * @typedef {{ outlines: { flat: P[] }[], openings: { k: number, arrive: { path: number, flat: number }, leave: { flat: number } }[], medians: number[] }} Opens
 */

/** @typedef {{ outlines: P[][], inks: Ink[] }} Drawn what a source draws, and what its wall check read */

/** Number each ring of a reading from the first master's origin; returns the reading's key after. @param {any} read @param {any} first @returns {string} */
function numberLike(read, first) {
  for (const [k, part] of read.parts.entries()) if (part.strokes.some((/** @type {Stroke} */ st) => st.closed)) {
    Object.assign(part, keyed(part, read.upm, first.parts[k]?.origins ?? null));
    read.keys[part.slot] = part.key;
  }
  return (read.key = read.keys.join(' || '));
}

/**
 * Whether the corners of each stroke with a straightened jog lie where the first master's do. With two jogs on a
 * stroke, each master can keep another one, and the key, which holds only their order and sides, is the same. An open
 * stroke can do that only with a step left on it; on any other, a wider bowl moves a corner and it is still the same one.
 * A ring can also be numbered from another corner, so there the places always count. Two steps can lie within that
 * allowance of each other, so a corner with another close by must also lie by the same node of the outline, or the next.
 * @param {any} read @param {any} first
 */
function cornersAlike(read, first) {
  return read.parts.every((/** @type {any} */ part, /** @type {number} */ k) => part.strokes.every((/** @type {Stroke} */ st, /** @type {number} */ i) => {
    const of = /** @type {Stroke} */ (first.parts[k].strokes[i]);
    const step = (/** @type {Stroke} */ s) => s.events.some((e, n) => e.kind === 'corner' && s.events[n + 1]?.kind === 'corner' && norm(e.at.x - s.events[n + 1].at.x, e.at.y - s.events[n + 1].at.y) < s.median);
    if ((!st.jogged && !of.jogged) || (!st.closed && !step(st) && !step(of))) return true;
    const along = (/** @type {Stroke} */ s, /** @type {Event} */ e) => (s.closed ? (e.s - s.origin + s.length) % s.length : e.s) / s.length;
    const far = SHIFT * Math.min(st.median / st.length, of.median / of.length);
    /** Whether the corner n has another corner beside it within a stem. @param {Stroke} s @param {number} n */
    const close = (s, n) => [n - 1, n + 1].some((m) => {
      const f = s.events[m] ?? (s.closed ? s.events.at(m < 0 ? -1 : 0) : undefined);
      return f && f !== s.events[n] && f.kind === 'corner' && norm(f.at.x - s.events[n].at.x, f.at.y - s.events[n].at.y) < s.median;
    });
    return st.events.every((e, n) => {
      if (e.kind !== 'corner') return true;
      const d = Math.abs(along(st, e) - along(of, of.events[n]));
      if (Math.min(d, st.closed ? 1 - d : d) > far) return false;
      // A lone corner of an even ring lies as near the counter's node as the outline's: only a step's corners are compared.
      if (!close(st, n) && !close(of, n)) return true;
      const [a, b] = [nodeNear(part.paths, e.at), nodeNear(first.parts[k].paths, of.events[n].at)];
      return a.path === b.path && Math.min((a.k - b.k + a.n) % a.n, (b.k - a.k + a.n) % a.n) <= 1;
    });
  }));
}

/** The outline node nearest a point: its path's place, its own, and how many its path has. @param {any[]} paths @param {P} at */
function nodeNear(paths, at) {
  let best = { path: 0, k: 0, n: 1 }, d = Infinity;
  paths.forEach((path, pi) => path.points.forEach((/** @type {P} */ q, /** @type {number} */ qi) => {
    const dq = norm(q.x - at.x, q.y - at.y);
    if (dq < d) { d = dq; best = { path: pi, k: qi, n: path.points.length }; }
  }));
  return best;
}

/** Every contour a plan draws, as polygons. @param {{ loops: P[][], opened?: { contours: any[][] }[] }} drawn */
const outlinesOf = ({ loops, opened = [] }) => [...loops, ...opened.flatMap((o) => o.contours.map(polylineOf))];

/**
 * What the first master draws, as polygons, or null where it draws nothing; kept on its cached reading by its
 * lengths, so a frame of another master does not build it again.
 * @param {any} first referenceOf's reading @param {any} refLayer @param {string} target @param {any} params @param {any} env
 * @returns {Drawn | null}
 */
function drawnOfFirst(first, refLayer, target, params, env) {
  const id = refLayer.masterId, master = env.masters?.[id] ?? { id, name: id };
  const lengths = lengthsOf(params, { stem: stemOf(first.parts), unitsPerEm: unitsPerEmOf(env), master });
  if ('reason' in lengths) return null;
  const key = `${params.end ?? 'stop'} ${lengths.w} ${lengths.off} ${lengths.endWall}`;
  first.drawn ??= new Map();
  if (!first.drawn.has(key)) {
    const r = /** @type {any} */ (plan(refLayer, target, params, { ...env, master, layer: id }));
    return keep(first.drawn, key, r.ok ? { outlines: outlinesOf(r), inks: r.inks } : null);
  }
  return keep(first.drawn, key, first.drawn.get(key));
}

/**
 * What another source than the first draws, as polygons, or null where it draws nothing: drawn alone, without its own
 * neighbours, and kept by its layer and the first master's reading it matched, so an edit to either draws it again.
 * @param {any} first referenceOf's reading @param {any} srcLayer @param {string} from its target @param {string} target @param {any} params @param {any} env
 * @returns {Drawn | null}
 */
function drawnOfSource(first, srcLayer, from, target, params, env) {
  if (!srcLayer) return null;
  let byFirst = sourceDrawings.get(srcLayer);
  if (!byFirst) { byFirst = new WeakMap(); sourceDrawings.set(srcLayer, byFirst); }
  let kept = byFirst.get(first);
  if (!kept) { kept = new Map(); byFirst.set(first, kept); }
  const key = `${from} ${target} ${JSON.stringify(params)}`;
  if (kept.has(key)) return keep(kept, key, /** @type {Drawn | null} */ (kept.get(key)));
  const [mid] = splitTarget(from), master = env.masters?.[mid] ?? { id: mid, name: mid };
  const r = /** @type {any} */ (plan(srcLayer, target, params, { ...env, master, layer: from, alone: true }));
  return keep(kept, key, r.ok ? { outlines: outlinesOf(r), inks: r.inks } : null);
}

/** Drawings of sources other than the first, by their layer, then the first master's reading. @type {WeakMap<any, WeakMap<any, Map<string, Drawn | null>>>} */
const sourceDrawings = new WeakMap();

/**
 * Where the drawing between two masters crosses itself, or comes closer to the outline than half a wall, and how far
 * along from the first, or null. Strokes are matched by the order and side of their corners, so two masters can match
 * with a corner in different places, and then only what lies between them is wrong (#722).
 * @param {Drawn | null} a @param {Drawn} b @returns {{ at: P, t: number, wall?: true } | null}
 */
export function betweenMasters(a, b) {
  if (!a || a.outlines.length !== b.outlines.length || a.outlines.some((l, i) => l.length !== b.outlines[i].length)) return null;
  // One order of segments carries from place to place: the next place's is nearly the same, and is sorted again quickly.
  const order = { last: /** @type {Uint32Array | null} */ (null), arrays: /** @type {Sweep | null} */ (null) };
  for (const t of BETWEEN) {
    const tangle = foldsBetween(a.outlines, b.outlines, t, order);
    if (tangle) return { at: tangle, t };
  }
  for (const t of BETWEEN) for (const [k, ink] of a.inks.entries()) {
    const close = wallsBetween(ink, b.inks[k], t);
    if (close) return { at: close, t, wall: true };
  }
  return null;
}

/** Point lists, t of the way from a to b. @param {P[][]} a @param {P[][]} b @param {number} t @returns {P[][]} */
const blend = (a, b, t) => a.map((l, i) => l.map((p, k) => ({ x: p.x + t * (b[i][k].x - p.x), y: p.y + t * (b[i][k].y - p.y) })));

/** Whether two lists of point lists have the same lengths. @param {{ length: number }[]} a @param {{ length: number }[]} b */
const sameCounts = (a, b) => a.length === b.length && a.every((l, i) => l.length === b[i].length);

/**
 * The wall check on one part, t of the way from one master's reading to another's: the outline, the channel's centre
 * lines, its width, the ink at its ends and where they open, each blended; half a wall must be left, since curves
 * blended point for point come a little nearer each other where both masters keep a whole one. Returns the first point too close, or null,
 * also where the two cannot be blended point for point (the fold check passes them too).
 * @param {Ink} a @param {Ink | undefined} b @param {number} t @returns {P | null}
 */
function wallsBetween(a, b, t) {
  if (!b || a.paths !== b.paths || !sameCounts(a.outline, b.outline) || !sameCounts(a.centres.map((c) => c.C), b.centres.map((c) => c.C)) || !a.opens !== !b.opens) return null;
  const mix = (/** @type {number} */ x, /** @type {number} */ y) => (x === Infinity || y === Infinity ? Infinity : x + t * (y - x));
  const outline = blend(a.outline, b.outline, t);
  const centres = a.centres.map((c, i) => ({ C: blend([c.C], [b.centres[i].C], t)[0], closed: c.closed, ends: c.ends.map((e, j) => mix(e, b.centres[i].ends[j])) }));
  let walls = outline;
  if (a.opens && b.opens) {
    const [p, q] = [a.opens, b.opens];
    if (!sameCounts(p.outlines.map((o) => o.flat), q.outlines.map((o) => o.flat)) || p.openings.length !== q.openings.length) return null;
    // A place along a flattened path, blended straight: an opening leaves every master by the same segment, or the
    // layer is refused first (inlineThrough.js), and no segment's places run past the path's start (#734).
    const along = (/** @type {number} */ x, /** @type {number} */ y) => x + t * (y - x);
    const outlines = blend(p.outlines.map((o) => o.flat), q.outlines.map((o) => o.flat), t).map((flat) => ({ flat }));
    const openings = p.openings.map((o, i) => {
      return { k: o.k, arrive: { path: o.arrive.path, flat: along(o.arrive.flat, q.openings[i].arrive.flat) }, leave: { flat: along(o.leave.flat, q.openings[i].leave.flat) } };
    });
    walls = wallsBeside(/** @type {any} */ (outlines), /** @type {any} */ (openings), /** @type {any} */ (p.medians.map((m, i) => ({ median: mix(m, q.medians[i]) }))));
  }
  return wallCheck(centres, outline, walls, { w: mix(a.w, b.w), cell: a.cell, keep: BLENDED_WALL });
}

/** How many edges the loops have, a loop of two points being one. @param {Vec[][]} loops */
const edgeCount = (loops) => loops.reduce((n, l) => n + (l.length === 2 ? 1 : l.length), 0);

/**
 * The distance from a point to the nearest edge of any of the loops, searched one by one. A loop of two points, as
 * wallsBeside gives the walls beside open ends, is one edge, not the same one twice (#734).
 * @param {Vec[][]} loops @returns {(p: Vec) => number}
 */
export function nearestEdge(loops) {
  const e = new Float64Array(4 * edgeCount(loops));
  let m = 0;
  for (const l of loops) for (let i = 0; i < (l.length === 2 ? 1 : l.length); i++) {
    const a = l[i], b = l[(i + 1) % l.length];
    e[m++] = a.x; e[m++] = a.y; e[m++] = b.x - a.x; e[m++] = b.y - a.y;
  }
  return (p) => {
    let best = Infinity;
    for (let k = 0; k < m; k += 4) {
      const dx = e[k + 2], dy = e[k + 3], l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, ((p.x - e[k]) * dx + (p.y - e[k + 1]) * dy) / l2)) : 0;
      const d = (e[k] + dx * t - p.x) ** 2 + (e[k + 1] + dy * t - p.y) ** 2;
      if (d < best) best = d;
    }
    return Math.sqrt(best);
  };
}

/**
 * Where a part's ends open, as wallsBeside reads them: each path flattened, and each opening's stroke and places.
 * @param {{ outlines: import('./inlineThrough.js').Outline[], openings: import('./inlineThrough.js').Opening[] }} open @param {Stroke[]} strokes
 * @returns {Opens}
 */
function opensOf(open, strokes) {
  return {
    outlines: open.outlines.map((o) => ({ flat: o.flat })),
    openings: open.openings.map((o) => ({ k: o.k, arrive: { path: o.arrive.path, flat: o.arrive.flat }, leave: { flat: o.leave.flat } })),
    medians: strokes.map((st) => st.median),
  };
}

/** The glyph's stem: its widest stroke's median width. @param {{ strokes: Stroke[] }[]} parts */
const stemOf = (parts) => Math.max(...parts.flatMap((part) => part.strokes.map((st) => st.median)));

/**
 * The first master's openings, one key a part, with its own width and offset; kept on its cached
 * reading by those lengths, so a frame of another master does not find them again.
 * @param {any} first referenceOf's reading @param {any} refLayer @param {any} params @param {any} env @param {string} where
 * @returns {{ keys: string[] } | { reason: string }}
 */
function openingsOfFirst(first, refLayer, params, env, where) {
  const id = refLayer.masterId, master = env.masters?.[id] ?? { id, name: id };
  const lengths = lengthsOf({ ...params, endWall: null }, { stem: stemOf(first.parts), unitsPerEm: unitsPerEmOf(env), master });
  if ('reason' in lengths) return lengths;
  const { w, off } = lengths, key = `${w} ${off}`;
  first.openings ??= new Map();
  if (!first.openings.has(key)) {
    const keys = [];
    /** @type {any} */
    let out = null;
    for (const part of first.parts) {
      const r = openPart(part, part.flips, { w, off, where });
      if ('reason' in r) { out = { reason: r.reason }; break; }
      keys.push(openingsKey(r.openings));
    }
    return keep(first.openings, key, out ?? { keys });
  }
  return keep(first.openings, key, first.openings.get(key));
}

/** Each stroke's offset to its own left: left of its reference direction, or outward on a ring (to the right of one that crosses itself, which has no outside). @param {Stroke[]} strokes @param {boolean[]} flips @param {number} off */
const shiftsOf = (strokes, flips, off) => strokes.map((st, k) => (st.closed ? (st.eight || polygonArea(st.points) > 0 ? -off : off) : flips[k] ? -off : off));

/**
 * One part's open ends, or why one cannot open, in words.
 * @param {{ strokes: Stroke[], paths: any[] }} part @param {boolean[]} flips @param {{ w: number, off: number, where: string }} o
 * @returns {{ openings: import('./inlineThrough.js').Opening[], outlines: import('./inlineThrough.js').Outline[] } | { reason: string }}
 */
function openPart(part, flips, { w, off, where }) {
  const outlines = part.paths.map((p) => outlineOf(p, STEPS));
  const r = openEnds(part.strokes, outlines, { w, off, need: 2 * w + 2 * Math.abs(off), shift: shiftsOf(part.strokes, flips, off) });
  if ('openings' in r) return { ...r, outlines };
  const near = `near ${at(r.at)}`;
  const reasons = {
    room: `the stroke ${near} in ${where} has no room near its end for an inline ${round(w)} wide; give a smaller width or offset`,
    thin: `the stroke ${near} in ${where} is too thin or too pointed at its end for an inline to run through; use end stop`,
    bent: `the stroke ${near} in ${where} bends or comes to a point at its end, so an inline cannot run straight through it; use end stop`,
    split: `the end ${near} in ${where} opens onto two paths at once; use end stop`,
    direction: `the path ${near} in ${where} runs the wrong way round, so its end cannot open; correct its direction first`,
    node: `the inline in ${where} would cross the outline on its node ${near}; change its width or offset a little`,
    loose: `the end ${near} in ${where} has ink beside the inline that would come loose; use end stop`,
  };
  return { reason: reasons[r.refused] };
}

/** Put the channel's contours after the letter's own paths, on a draft layer, and an opened path's pieces in its place. */
function apply(/** @type {any} */ draft, /** @type {string} */ target, /** @type {any} */ r) {
  let added = 0;
  // The pieces hold the outline the plan read, so another treatment's change to it would be lost.
  const same = (/** @type {any} */ p, /** @type {any} */ q) => p?.points.length === q.points.length && q.points.every((/** @type {any} */ a, /** @type {number} */ i) => a.id === p.points[i].id && a.x === p.points[i].x && a.y === p.points[i].y);
  const moved = (r.opened ?? []).find((/** @type {any} */ o) => !same(draft.paths.find((/** @type {any} */ p) => p.id === o.source.id), o.source));
  if (moved) return { ok: false, reason: `another treatment has changed ${moved.source.id}, which this inline runs through; detach or bake it first` };
  for (const { source, contours } of r.opened ?? []) {
    const i = draft.paths.findIndex((/** @type {any} */ p) => p.id === source.id);
    const pieces = contours.map((/** @type {any[]} */ spots, /** @type {number} */ c) => ({
      ...draft.paths[i],
      id: c ? newId(draft, 'p') : source.id,
      points: spots.map((s) => {
        if (s.keep) return { ...s.keep };
        added++;
        return { id: s.id ?? newId(draft, 'n'), x: s.x, y: s.y, kind: s.kind, ...(s.kind === 'node' ? { nodeType: 'corner' } : {}) };
      }),
    }));
    draft.paths.splice(i, 1, ...pieces);
  }
  for (const loop of r.loops) {
    const path = { id: newId(draft, 'p'), closed: true, points: /** @type {any[]} */ ([]) };
    for (const p of loop) path.points.push({ id: newId(draft, 'n'), x: p.x, y: p.y, kind: 'node', nodeType: 'corner' });
    draft.paths.push(path);
    added += loop.length;
  }
  return { ok: true, added };
}

/** A point as a reason names it. */
const at = (/** @type {Vec} */ p) => `${Math.round(p.x)}, ${Math.round(p.y)}`;
/** A vector's length (Math.hypot is several times slower, and these run on every frame). */
const norm = (/** @type {number} */ x, /** @type {number} */ y) => Math.sqrt(x * x + y * y);

// ------------------------------------------------------------------ reading

/** The readings of the last few outlines, the latest last. @type {Map<string, any>} */
const readings = new Map();
/**
 * What every reading of one outline shares, whatever limits it is read with: its own copy of the paths, flattened, its
 * parts (null where its paths overlap), and its skeletons by part. A layer read again for the first master's jogs reads
 * these once (#737).
 * @typedef {{ paths: any[], flat: P[][], parts: { outer: P[], counters: P[][] }[] | null, sks: Map<string, any> }} Shape
 * @type {Map<string, Shape>}
 */
const shapes = new Map();
const KEPT = 12; // readings kept, and drawings kept on a reading of the first master: a glyph in a few masters, and the widths just tried

/** Keep a value as the latest of a map, and drop the oldest past KEPT. @template T @param {Map<string, T>} map @param {string} key @param {T} value @returns {T} */
function keep(map, key, value) {
  map.delete(key);
  map.set(key, value);
  for (const old of map.keys()) { if (map.size <= KEPT) break; map.delete(old); }
  return value;
}

/**
 * The glyph's parts as readOutlines reads them. Reading is most of a plan's cost and only the outline decides
 * it, so a scrub of the width, or a frame of another master, takes the kept one. An edit copies the layer, so
 * the paths are known by what they hold, and the reading keeps its own copy. Each caller gets its own strokes, since numbering a ring changes them.
 * @param {any} layer @param {string} shape @param {string} where @param {any} env @param {typeof JOG | null} [jog] the jogs to straighten
 */
function readShape(layer, shape, where, env, jog = JOG) {
  const covered = shapePaths(layer, shape);
  if ('reason' in covered) return { reason: covered.reason };
  const upm = unitsPerEmOf(env), beyond = tooLarge(covered.paths, upm / SKELETON_SPACING, where);
  if (beyond) return { reason: beyond };
  const outline = JSON.stringify([where, upm, covered.paths]), key = `${JSON.stringify(jog)} ${outline}`;
  // A master read again with other limits shares the skeletons, which take most of a reading.
  const read = keep(readings, key, readings.get(key) ?? readOutlines(keep(shapes, outline, shapes.get(outline) ?? shapeOf(clone(covered.paths))), where, upm, jog));
  if ('reason' in read) return read;
  return { ...read, keys: [...read.keys], parts: read.parts.map((/** @type {any} */ part) => ({ ...part, strokes: part.strokes.map((/** @type {Stroke} */ st) => ({ ...st, events: [...st.events] })) })) };
}

/** An outline's paths flattened and split into parts, with no skeleton read yet. @param {any[]} paths @returns {Shape} */
function shapeOf(paths) {
  const flat = paths.map((/** @type {any} */ p) => flattenPath(p, STEPS));
  if (flat.some((a, i) => flat.some((b, j) => j > i && polygonsCross(a, b)))) return { paths, flat, parts: null, sks: new Map() };
  // Parts in the order of their outer paths, which is the same in every master.
  return { paths, flat, parts: partsOfShape(flat).sort((a, b) => flat.indexOf(a.outer) - flat.indexOf(b.outer)), sks: new Map() };
}

/**
 * The parts of an outline, each read as joined strokes with their events, and the key every master must
 * share. A part with no two walls (a dot) is skipped and named.
 * @param {Shape} shape @param {string} where @param {number} upm @param {typeof JOG | null} jog
 */
function readOutlines({ paths, flat, parts: parts0, sks }, where, upm, jog) {
  if (!parts0) return { reason: `the paths of ${where} overlap; run removeOverlap first` };
  if (!parts0.length) return { reason: `${where} draws nothing` };
  const parts = [], skipped = [], keys = [], ids = [];
  for (const part of parts0) {
    const own = [part.outer, ...part.counters].map((poly) => paths[flat.indexOf(poly)]);
    const r = readPart(own, upm, where, jog, sks);
    if ('skip' in r) { skipped.push(own[0].id); keys.push('skip'); ids.push(own.map((p) => p.id)); continue; }
    if ('reason' in r) return { reason: r.reason };
    parts.push({ ...r, outerSign: Math.sign(polygonArea(part.outer)), loops: [part.outer, ...part.counters], paths: own, slot: keys.length });
    keys.push(r.key);
    ids.push(own.map((p) => p.id));
  }
  if (!parts.length) return { reason: `${where} has no stroke for an inline: ${skipped.length === 1 ? 'its one part has' : 'none of its parts has'} two walls` };
  return { parts, skipped, keys, key: keys.join(' || '), ids, upm };
}

/** The first master's reading, cached on its layer: the key to match, and its point counts and offset sides. */
const references = new WeakMap();

/** @param {any} refLayer @param {string[][]} ids @param {string} where @param {any} env */
function referenceOf(refLayer, ids, where, env) {
  let byKey = references.get(refLayer);
  if (!byKey) { byKey = new Map(); references.set(refLayer, byKey); }
  const key = `${ids.map((x) => x.join(' ')).join(' | ')} ${unitsPerEmOf(env)}`;
  if (!byKey.has(key)) {
    const paths = ids.map((part) => part.map((id) => refLayer.paths.find((/** @type {any} */ p) => p.id === id)));
    /** @type {any} */
    let out;
    // All its paths together, since each part is read by itself below (#737).
    const missing = paths.some((part) => part.some((p) => !p)), beyond = missing ? null : tooLarge(paths.flat(), unitsPerEmOf(env) / SKELETON_SPACING);
    if (missing) out = { reason: 'its paths are not the same as this master\'s; make the masters compatible first' };
    else if (beyond) out = { reason: beyond };
    else {
      const parts = [], keys = [];
      for (const part of paths) {
        const r = readPart(part, unitsPerEmOf(env), where);
        if ('skip' in r) { keys.push('skip'); continue; }
        if ('reason' in r) { out = { reason: r.reason }; break; }
        parts.push({ counts: r.counts, flips: r.flips, origins: r.origins, strokes: r.strokes, paths: part });
        keys.push(r.key);
      }
      out ??= { key: keys.join(' || '), parts };
    }
    byKey.set(key, out);
  }
  return byKey.get(key);
}

/**
 * @typedef {{ s: number, kind: 'corner' | 'meet' | 'cross', other: number, side: number, at: P, join?: number, turn?: number, twin?: number }} Event (turn: a corner's, in radians; twin: where a stroke that crosses itself passes again)
 * @typedef {{ points: P[], widths: number[], closed: boolean, ends: string[], branches: number[], cum: number[], length: number, median: number, usable: number[], events: Event[], origin: number, meets: { join: number, end: 0 | 1, host: number, side: number }[], eight?: boolean, jogged?: boolean }} Stroke (eight: a ring that crosses itself; jogged: a jog on it was straightened)
 */

/**
 * One part read as joined strokes, its join forms checked, and each stroke's events found.
 * @param {any[]} paths the outer path, then its counters
 * @param {number} upm @param {string} where @param {typeof JOG | null} [jog] the jogs to straighten @param {Map<string, any>} [sks] skeletons already read, by part, which no reading changes
 * @returns {{ skip: true } | { reason: string } | { sk: any, strokes: Stroke[], joins: any[], key: string, counts: number[][], flips: boolean[], origins: (Vec | null)[] }}
 */
function readPart(paths, upm, where, jog = JOG, sks = new Map()) {
  const id = paths.map((p) => p.id).join(' ');
  if (!sks.has(id)) {
    const sk = skeletonOf(paths, { spacing: upm / SKELETON_SPACING, reach: upm / SKELETON_REACH, blunt: true });
    sks.set(id, 'reason' in sk ? { sk } : { sk, j: joinedSkeleton(sk, paths) });
  }
  const kept = /** @type {{ sk: ReturnType<typeof skeletonOf>, j: ReturnType<typeof joinedSkeleton>, strokes?: { st: Stroke, sharp: Sharp }[] }} */ (sks.get(id));
  const { sk, j } = kept;
  if ('reason' in sk) return /no two walls/.test(sk.reason) ? { skip: true } : { reason: `${sk.reason} in ${where}` };
  if ('reason' in j) return { reason: `${j.reason} in ${where}` };
  // Each stroke as joined, and with its corners made sharp, is the same whatever the jogs: kept with the skeleton, so a
  // reading for the first master's jogs starts from them (#737). No reading writes into them; each takes its own copy.
  kept.strokes ??= j.strokes.map((read, k) => {
    const twice = read.closed ? j.joins.filter((J, ji) => passesTwice(sk.junctions[ji], J) && J.through[0] === k) : [];
    const even = withoutStrays(read, upm / SKELETON_SPACING), ring = twice.length ? upward(even, twice) : even;
    const cum = cumulative(ring.points, ring.closed), sorted = [...read.widths].sort((a, b) => a - b), median = sorted[sorted.length >> 1];
    /** @type {Stroke} */
    const st = { ...ring, cum, length: cum[cum.length - 1], median, usable: ring.widths.map((w) => Math.min(w, CAP * median)), events: [], origin: 0, meets: [] };
    const sharp = { ...st, events: [] }, events = cornersOf(sharp);
    return { st, sharp: { events, points: sharp.points, widths: sharp.widths, usable: sharp.usable, cum: sharp.cum, length: sharp.length } };
  });
  /** @type {Stroke[]} */
  const strokes = kept.strokes.map(({ st }) => ({ ...st, events: [], meets: [] }));
  for (const [k, st] of strokes.entries()) {
    const { sharp } = kept.strokes[k];
    st.events.push(...(jog ? cornersPastJogs(st, paths, jog, sharp) : sharpened(st, sharp)));
  }
  const form = (/** @type {string} */ what, /** @type {Vec} */ at) => ({ reason: `the strokes of ${where} join in a way the inline cannot draw yet (${what}) near ${Math.round(at.x)}, ${Math.round(at.y)}` });
  for (const [ji, J] of j.joins.entries()) {
    const paired = sk.junctions[ji].ends.length - J.meet.length;
    if (!J.through.length) return form('nothing runs through the join', J.at);
    if (J.through.length > 2) return form('more than two strokes run through one join', J.at);
    if (passesTwice(sk.junctions[ji], J)) {
      const k = J.through[0], st = strokes[k], hits = selfCrossings(st, J);
      if (hits.length !== 1) return form(`a stroke crosses itself ${hits.length} times in one join`, J.at);
      const h = hits[0], side = Math.sign(h.turn);
      st.events.push({ s: h.sa, kind: 'cross', other: k, side, at: h.p, join: ji, twin: h.sb }, { s: h.sb, kind: 'cross', other: k, side: -side, at: h.p, join: ji, twin: h.sa });
      continue;
    }
    if (paired > 2 * J.through.length) return form('a stroke runs through one join twice', J.at);
    if (J.through.length === 2) {
      const [a, b] = J.through.map((k) => strokes[k]);
      // Where strokes also end here the two need not cross: a K's arm ends on its stem, close to where its leg ends on
      // the arm. A touch within half a stroke's width of either one's end is that end, not a crossing.
      const inside = (/** @type {Stroke} */ st, /** @type {number} */ s) => st.closed || (s > st.median / 2 && s < st.length - st.median / 2);
      const hits = J.meet.length ? crossings(a, b).filter((h) => norm(h.p.x - J.at.x, h.p.y - J.at.y) < 3 * J.r && inside(a, h.sa) && inside(b, h.sb)) : crossings(a, b);
      if (hits.length > 1 || (!hits.length && !J.meet.length)) return form(`two strokes through one join cross ${hits.length} times`, J.at);
      for (const h of hits) {
        a.events.push({ s: h.sa, kind: 'cross', other: J.through[1], side: Math.sign(h.turn), at: h.p, join: ji });
        b.events.push({ s: h.sb, kind: 'cross', other: J.through[0], side: -Math.sign(h.turn), at: h.p, join: ji });
      }
    }
    if (new Set(J.meet).size !== J.meet.length) return form('a stroke meets one join twice', J.at);
    for (const mk of J.meet) {
      const m = strokes[mk], first = m.points[0], last = m.points[m.points.length - 1];
      const end = norm(first.x - J.at.x, first.y - J.at.y) <= norm(last.x - J.at.x, last.y - J.at.y) ? 0 : 1;
      const tip = end ? last : first;
      // The stroke its end lies on is its host, of the one or two that run through.
      const on = J.through.map((k) => {
        const host = strokes[k], s = projectFrom(host, tip, m === host ? end : null, 2 * J.r), q = pointAt(host, s);
        return { hk: k, host, s, off: norm(q.x - tip.x, q.y - tip.y) };
      });
      const { hk, host, s } = on.length > 1 && on[1].off < on[0].off ? on[1] : on[0];
      // Which side of the host the meeting stroke comes from: a point of it some way back from its end.
      const back = pointAt(m, end ? Math.max(0, m.length - 2 * J.r) : Math.min(m.length, 2 * J.r));
      const t = tangentAt(host, s);
      const side = Math.sign(t.x * (back.y - tip.y) - t.y * (back.x - tip.x)) || 1;
      host.events.push({ s, kind: 'meet', other: mk, side, at: tip, join: ji });
      m.meets.push({ join: ji, end, host: hk, side });
    }
  }
  return keyed({ sk, strokes, joins: j.joins }, upm, null);
}

/**
 * A read part with each ring's origin chosen, its events in order from there, and the key, point
 * counts and offset sides that follow. With hints (the first master's origins, as places in each
 * ring's bounds), a ring starts at its candidate nearest the hint, so every master numbers a ring
 * from the same corner or join even where the lowest one differs.
 * @param {{ sk: any, strokes: Stroke[], joins: any[] }} part @param {number} upm @param {(Vec | null)[] | null} hints
 */
function keyed({ sk, strokes, joins }, upm, hints) {
  for (const [k, st] of strokes.entries()) {
    if (st.closed) st.origin = originOf(st, hints?.[k] ?? null);
    const o = st.origin, L = st.length;
    st.events.sort((a, b) => ((a.s - o + L) % L) - ((b.s - o + L) % L));
  }
  // The key: the skeleton's signature, each stroke's branches, and its events in order with their sides.
  // A cut and a round terminal are drawn alike, and one soft cap can read as either at two stem widths.
  const kind = (/** @type {string} */ e) => (e === 'cut' || e === 'round' ? 'open' : e);
  const key = `${signature(sk, kind)} :: ${strokes.map((st, k) => {
    const ends = st.closed ? 'ring' : st.ends.map((e, i) => (e === 'meet' ? `meet ${st.meets.find((x) => x.end === i)?.host}${sideName(st.meets.find((x) => x.end === i)?.side ?? 0)}` : kind(e))).join('-');
    return `${k}(${st.branches.join('.')}) ${ends}: ${st.events.map((e) => `${e.kind}${e.kind === 'corner' ? '' : ` ${e.other}`}${sideName(e.side)}`).join(', ')}`;
  }).join('; ')}`;
  // Point counts per piece between the events, from this reading's lengths (only the first master's are used).
  const spacing = upm / POINT_SPACING;
  const counts = strokes.map((st) => piecesOf(st).map(([a, b]) => Math.max(2, Math.ceil((b - a) / spacing))));
  // Offset sides: positive is left of the chord read rightward, or upward within 45° of vertical.
  const flips = strokes.map((st) => {
    if (st.closed) return false;
    const a = st.points[0], b = st.points[st.points.length - 1], dx = b.x - a.x, dy = b.y - a.y;
    return Math.abs(dy) >= Math.abs(dx) ? dy < 0 : dx < 0;
  });
  // Each ring's origin as a place in its bounds, for the other masters to start from.
  const origins = strokes.map((st) => (st.closed ? placeIn(st, pointAt(st, st.origin)) : null));
  return { sk, strokes, joins, key, counts, flips, origins };
}

/** A point as fractions of a stroke's bounds (0 to 1 across, 0 to 1 up). @param {Stroke} st @param {Vec} p @returns {Vec} */
function placeIn(st, p) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const q of st.points) { x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y); }
  return { x: (p.x - x0) / (x1 - x0 || 1), y: (p.y - y0) / (y1 - y0 || 1) };
}

const sideName = (/** @type {number} */ s) => (s > 0 ? ' left' : s < 0 ? ' right' : '');

/**
 * A stroke's pieces between its events, as arc positions: from its start (or a ring's origin) to its
 * end (or once round). Each join is one position here; the build widens it to the span it covers.
 * @param {Stroke} st
 */
function piecesOf(st) {
  const L = st.length, o = st.origin;
  const at = st.events.map((e) => (st.closed ? o + ((e.s - o + L) % L) : e.s));
  const stops = st.closed ? (at.length && Math.abs(at[0] - o) < 1e-9 ? [...at, o + L] : [o, ...at, o + L]) : [0, ...at, L];
  /** @type {[number, number][]} */
  const out = [];
  for (let i = 0; i + 1 < stops.length; i++) out.push([stops[i], stops[i + 1]]);
  return out;
}

/** Whether a junction holds one stroke, passing twice, and nothing else. @param {{ ends: any[] }} junction @param {{ through: number[], meet: number[] }} join */
const passesTwice = (junction, join) => junction.ends.length === 4 && join.through.length === 1 && !join.meet.length;

/**
 * A ring that crosses itself, like an 8, has no inside to say which way it runs, so two masters could run it
 * opposite ways. It runs up the pass it starts from: at its lowest crossing, the one crossed from its right.
 * @template {{ points: Vec[], widths: number[], closed: boolean, branches: number[] }} T @param {T} ring @param {{ at: Vec, r: number }[]} joins the junctions it passes twice @returns {T & { eight?: boolean }}
 */
function upward(ring, joins) {
  const st = { ...ring, cum: cumulative(ring.points, true) }, hits = joins.flatMap((J) => selfCrossings(st, J));
  if (!hits.length) return ring;
  const h = hits.reduce((a, b) => (b.p.y < a.p.y ? b : a)), t = h.turn > 0 ? h.ta : h.tb;
  if (t.y > 0 || (t.y === 0 && t.x > 0)) return { ...ring, eight: true };
  return { ...ring, eight: true, points: [...ring.points].reverse(), widths: [...ring.widths].reverse(), branches: [...ring.branches].reverse() };
}

/**
 * A joined stroke without its stray samples. Where a stroke turns a corner that is sharp outside and round inside, as
 * where a serif leaves an arm, the skeleton takes samples from both walls, and now and then one lies off the line of the
 * rest: the line darts to it and back. It is narrower than the samples either side; a true corner is wider (#683). A
 * stroke whose strays all lie near its line, as in a ball terminal, only wobbles and is left as it is: taking them out
 * could move a weak corner past CORNER in one master and not in another.
 * @template {{ points: P[], widths: number[], branches: any[], closed: boolean }} T @param {T} read @param {number} step how far apart the skeleton's samples are @returns {T}
 */
export function withoutStrays(read, step) {
  const { points: P, widths: w, closed } = read, n = P.length;
  let darts = false;
  const stray = P.map((p, i) => {
    if (!closed && (i === 0 || i === n - 1)) return false;
    const j = (i - 1 + n) % n, k = (i + 1) % n, a = P[j], b = P[k];
    if (w[i] >= w[j] || w[i] >= w[k] || Math.abs(turnAt(a, p, b)) <= DART.turn) return false;
    const off = Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / norm(b.x - a.x, b.y - a.y);
    if (off > DART.off * step) darts = true;
    return true;
  });
  if (!darts) return read;
  return { ...read, points: P.filter((_, i) => !stray[i]), widths: w.filter((_, i) => !stray[i]) };
}

/**
 * Where a ring is read from: a join with the lowest other stroke's index, else a corner; of those,
 * the one nearest the hint (the first master's origin as a place in the ring's bounds), else the
 * lowest-leftmost. A ring that crosses itself passes one point twice: the pass crossed from its right is taken. With neither, the point straight below the middle of its bounds.
 * @param {Stroke} st @param {Vec | null} hint
 */
function originOf(st, hint) {
  const low = (/** @type {Event} */ e) => e.at.y + e.at.x * 1e-3;
  const joins = st.events.filter((e) => e.kind !== 'corner');
  const first = joins.length ? Math.min(...joins.map((e) => e.other)) : -1;
  const candidates = joins.length ? joins.filter((e) => e.other === first) : st.events;
  if (candidates.length) {
    const near = (/** @type {Event} */ e) => { const q = placeIn(st, e.at); return hint ? norm(q.x - hint.x, q.y - hint.y) : low(e); };
    return [...candidates].sort((a, b) => near(a) - near(b) || b.side - a.side)[0].s;
  }
  let x0 = Infinity, x1 = -Infinity;
  for (const p of st.points) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); }
  const cx = (x0 + x1) / 2, P = st.points, n = P.length;
  let best = Infinity, s = 0;
  for (let i = 0; i < n; i++) {
    const a = P[i], b = P[(i + 1) % n];
    if ((a.x - cx) * (b.x - cx) > 0 || a.x === b.x) continue;
    const t = (cx - a.x) / (b.x - a.x), y = a.y + t * (b.y - a.y);
    if (y < best) { best = y; s = st.cum[i] + t * (st.cum[i + 1] - st.cum[i]); }
  }
  return s;
}

/**
 * A stroke's corners, once each jog is straightened. Where an outline steps aside, as at the notch between a b's foot
 * and its bowl, the centre line steps with it: two sharp corners one way and back, close together. The samples round
 * such a pair move onto one straight piece, and their widths are read again from the outline (#683).
 * @param {Stroke} st @param {any[]} paths the part's paths @param {typeof JOG} jog the limits
 * @param {Sharp} sharp the stroke with its corners made sharp, as cornersOf leaves it @returns {Event[]}
 */
function cornersPastJogs(st, paths, jog, sharp) {
  const { points: P, widths } = st, s = st.cum, events = sharp.events;
  const where = events.map((e) => P.indexOf(e.at)); // a corner that was sharpened has a new point: -1
  /** @type {{ points: P[], widths: number[] } | null} */ let moved = null;
  /** @type {((p: P) => number) | null} */ let dist = null;
  for (let i = 0; i + 1 < events.length; i++) {
    const [a, b] = [where[i], where[i + 1]];
    if (a < CORNER_SPAN || b < a || b > P.length - 1 - CORNER_SPAN || s[b] - s[a] > jog.apart * st.median) continue;
    // The turns are read from the runs either side: neighbouring samples at a corner can lie on one spot.
    const u = turnAt(P[a - CORNER_SPAN], P[a], P[b]), v = turnAt(P[a], P[b], P[b + CORNER_SPAN]);
    if (Math.abs(u + v) > jog.turn) continue;
    const clear = (/** @type {Event | undefined} */ e, /** @type {number} */ k) => (e ? norm(e.at.x - P[k].x, e.at.y - P[k].y) / st.median : Infinity);
    // On a ring the first corner follows the last.
    const next = (/** @type {number} */ k) => events[k] ?? (st.closed && events.length > 2 ? events.at(k < 0 ? -1 : 0) : undefined);
    const toStart = st.closed ? Infinity : s[a] / st.median, toEnd = st.closed ? Infinity : (s[P.length - 1] - s[b]) / st.median;
    const before = Math.min(toStart, clear(next(i - 1), a)), after = Math.min(toEnd, clear(next(i + 2), b));
    // A third corner beside the pair makes a jagged tip, and a pair at the stroke's end a hook: neither is a jog.
    if (Math.min(before, after) < jog.alone) continue;
    // Half way to the next corner at most, so that corner keeps a straight run.
    let lo = a, hi = b;
    while (lo > 0 && s[a] - s[lo] < Math.min(jog.over, before / 2) * st.median) lo--;
    while (hi < P.length - 1 && s[hi] - s[b] < Math.min(jog.over, after / 2) * st.median) hi++;
    const line = P.slice(lo, hi + 1).map((p) => lineNearest(P[lo], P[hi], p));
    dist ??= distanceToEdges(paths.map((p) => flattenPath(p, STEPS)), st.median);
    const across = line.map((q) => 2 * /** @type {(p: P) => number} */ (dist)(q.point));
    // In a deep notch the straight piece would run into the notch's wall.
    if (Math.min(...across) < jog.keeps * Math.min(...widths.slice(lo, hi + 1))) continue;
    moved ??= { points: [...P], widths: [...widths] };
    for (const [k, q] of line.entries()) { moved.points[lo + k] = q.point; moved.widths[lo + k] = across[k]; }
  }
  if (!moved) return sharpened(st, sharp);
  const cum = cumulative(moved.points, st.closed);
  Object.assign(st, { jogged: true, ...moved, usable: moved.widths.map((w) => Math.min(w, CAP * st.median)), cum, length: cum[cum.length - 1] });
  return cornersOf(st);
}

/**
 * A stroke as cornersOf leaves it, its corners made sharp, and the corner events it returned.
 * @typedef {Pick<Stroke, 'points' | 'widths' | 'usable' | 'cum' | 'length'> & { events: Event[] }} Sharp
 */

/** The stroke given the sharp corners cornersOf found on it, as cornersOf itself would leave it; returns their events. @param {Stroke} st @param {Sharp} sharp */
function sharpened(st, { events, ...fields }) {
  Object.assign(st, fields);
  return events;
}

/** The turn at b on the way from a to c, in degrees. @param {P} a @param {P} b @param {P} c */
function turnAt(a, b, c) {
  const ux = b.x - a.x, uy = b.y - a.y, vx = c.x - b.x, vy = c.y - b.y;
  return (Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy) * 180) / Math.PI;
}

/**
 * The corners inside a stroke: where its centre line turns more than CORNER° within CORNER_SPAN
 * samples either side, one per run of such samples. The skeleton rounds a corner off over a few
 * samples (and cuts a ring's corner where its path starts), so each corner is made sharp: the
 * samples round it give way to the point where the straight runs either side of it meet, unless
 * another corner is too close for a straight run, or they meet past where the run after it starts. The stroke's points change in place; its
 * corner events are returned.
 * @param {Stroke} st @returns {Event[]}
 */
function cornersOf(st) {
  const P = st.points, n = P.length, K = CORNER_SPAN;
  if (n < 2 * K + 1) return [];
  const wrap = (/** @type {number} */ i) => ((i % n) + n) % n;
  const lo = st.closed ? 0 : K, hi = st.closed ? n : n - K;
  const t = new Float64Array(n);
  for (let i = lo; i < hi; i++) t[i] = turnAt(P[wrap(i - K)], P[i], P[wrap(i + K)]);
  const sharp = (/** @type {number} */ i) => i >= lo && i < hi && Math.abs(t[i]) > CORNER;
  // Runs of sharp samples turning one way; a ring's run may wrap past its first sample.
  let start = lo;
  if (st.closed) { start = -1; for (let i = 0; i < n; i++) if (!sharp(i)) { start = i; break; } if (start < 0) return []; }
  /** @type {{ i0: number, i1: number, best: number }[]} */
  const runs = [];
  for (let c = 0; c < hi - lo; c++) {
    const i = st.closed ? (start + c) % n : lo + c;
    if (!sharp(i)) continue;
    const last = runs[runs.length - 1];
    if (last && wrap(last.i1 + 1) === i && Math.sign(t[last.best]) === Math.sign(t[i])) { last.i1 = i; if (Math.abs(t[i]) > Math.abs(t[last.best])) last.best = i; continue; }
    runs.push({ i0: i, i1: i, best: i });
  }
  // Sharpen each run whose straight runs either side are clear of the neighbouring corners.
  /** @type {(P | null)[]} */
  const put = P.map(() => null);
  const gone = new Uint8Array(n);
  const span = (/** @type {number} */ a, /** @type {number} */ b) => wrap(b - a);
  for (const [r, run] of runs.entries()) {
    const A = run.i0 - K, A2 = run.i0 - 2 * K, B = run.i1 + K, B2 = run.i1 + 2 * K;
    if (!st.closed && (A2 < 0 || B2 > n - 1)) continue;
    const prev = runs[r - 1] ?? (st.closed && runs.length > 1 ? runs[runs.length - 1] : null), next = runs[r + 1] ?? (st.closed && runs.length > 1 ? runs[0] : null);
    if (prev && span(prev.i1, run.i0) < 4 * K) continue;
    if (next && span(run.i1, next.i0) < 4 * K) continue;
    const pa = P[wrap(A)], pa2 = P[wrap(A2)], pb = P[wrap(B)], pb2 = P[wrap(B2)];
    const x = lineIntersection(pa, { x: pa.x - pa2.x, y: pa.y - pa2.y }, pb, { x: pb2.x - pb.x, y: pb2.y - pb.y });
    if (!x || x.s < 0 || x.u > 0 || norm(x.point.x - pa.x, x.point.y - pa.y) > 2 * norm(pb.x - pa.x, pb.y - pa.y)) continue;
    for (let i = A + 1; i < B; i++) gone[wrap(i)] = 1;
    gone[run.best] = 0;
    put[run.best] = x.point;
  }
  /** @type {P[]} */ const points = [];
  /** @type {number[]} */ const widths = [], usable = [];
  /** @type {number[]} */ const index = [];
  for (let i = 0; i < n; i++) {
    if (gone[i]) continue;
    index[i] = points.length;
    points.push(put[i] ?? P[i]); widths.push(st.widths[i]); usable.push(st.usable[i]);
  }
  Object.assign(st, { points, widths, usable });
  st.cum = cumulative(points, st.closed);
  st.length = st.cum[st.cum.length - 1];
  const N = points.length;
  return runs.map((run) => {
    const i = index[run.best], a = points[(i - 1 + N) % N], p = points[i], b = points[(i + 1) % N];
    const ux = p.x - a.x, uy = p.y - a.y, vx = b.x - p.x, vy = b.y - p.y;
    const turn = Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy));
    return { s: st.cum[i], kind: /** @type {const} */ ('corner'), other: -1, side: Math.sign(t[run.best]), at: p, turn };
  });
}

/**
 * Where two strokes' centre lines cross: each crossing's position along both and which way the
 * second crosses the first.
 * @param {Pick<Stroke, 'points' | 'closed' | 'cum'>} a @param {Pick<Stroke, 'points' | 'closed' | 'cum'>} b
 */
function crossings(a, b) {
  const out = [];
  const na = a.closed ? a.points.length : a.points.length - 1, nb = b.closed ? b.points.length : b.points.length - 1;
  for (let i = 0; i < na; i++) {
    const p = a.points[i], q = a.points[(i + 1) % a.points.length];
    for (let k = 0; k < nb; k++) {
      const r = b.points[k], s = b.points[(k + 1) % b.points.length];
      const x = lineIntersection(p, { x: q.x - p.x, y: q.y - p.y }, r, { x: s.x - r.x, y: s.y - r.y });
      if (!x || x.s < 0 || x.s >= 1 || x.u < 0 || x.u >= 1) continue;
      const da = { x: q.x - p.x, y: q.y - p.y }, db = { x: s.x - r.x, y: s.y - r.y };
      out.push({ p: x.point, sa: a.cum[i] + x.s * (a.cum[i + 1] - a.cum[i]), sb: b.cum[k] + x.u * (b.cum[k + 1] - b.cum[k]), turn: da.x * db.y - da.y * db.x });
    }
  }
  return out;
}

/**
 * Where a stroke crosses itself at a junction: as crossings, each place once. Only segments that come within twice the
 * junction's radius of it are compared, since comparing every two would not fit in a frame.
 * @param {Pick<Stroke, 'points' | 'closed' | 'cum'>} st @param {{ at: Vec, r: number }} J
 */
function selfCrossings(st, J) {
  const P = st.points, n = P.length, reach = 2 * J.r, out = [], near = [];
  for (let i = 0; i < (st.closed ? n : n - 1); i++) if (lineNearest(P[i], P[(i + 1) % n], J.at).distance < reach) near.push(i);
  for (const [m, i] of near.entries()) for (const k of near.slice(m + 1)) {
    if (k === i + 1 || (st.closed && i === 0 && k === n - 1)) continue; // neighbours touch
    const p = P[i], r = P[k], q = P[(i + 1) % n], s = P[(k + 1) % n], ta = { x: q.x - p.x, y: q.y - p.y }, tb = { x: s.x - r.x, y: s.y - r.y };
    const x = lineIntersection(p, ta, r, tb);
    if (!x || x.s < 0 || x.s >= 1 || x.u < 0 || x.u >= 1 || norm(x.point.x - J.at.x, x.point.y - J.at.y) >= reach) continue;
    out.push({ p: x.point, sa: st.cum[i] + x.s * norm(ta.x, ta.y), sb: st.cum[k] + x.u * norm(tb.x, tb.y), turn: ta.x * tb.y - ta.y * tb.x, ta, tb });
  }
  return out;
}

// ------------------------------------------------------------------ building

/**
 * One part's channel: stops, meets and crossings placed, the centre lines resampled with the
 * first master's counts, the edges cut and spliced, then traced, wound and checked.
 * @param {any} part readPart's result plus outerSign and loops
 * @param {any} params
 * @param {{ env: any, where: string, stem: number, upm: number, counts: number[][], flips: boolean[], through: boolean, openKey: string | null }} o stem: the glyph's widest stroke's median width; openKey: the first master's openings, to match
 */
function buildPart(part, params, { env, where, stem, upm, counts, flips, through, openKey }) {
  // A source drawn only to blend with (#700) skips the checks that refuse a drawing without changing it: its own plan makes them.
  const lean = !!env.alone;
  /** @type {Stroke[]} */
  const strokes = part.strokes;
  const lengths = lengthsOf(through ? { ...params, endWall: null } : params, { stem, unitsPerEm: upm, master: env.master });
  if ('reason' in lengths) return lengths;
  const { w, off, endWall } = lengths, need = 2 * w + 2 * Math.abs(off);
  const shift = shiftsOf(strokes, flips, off);
  const stopped = stopEnds(strokes, { w, off, endWall, need });
  if ('thin' in stopped) return { reason: `the stroke near ${at(stopped.thin)} in ${where} is too thin for an inline ${round(w)} wide: it needs ${round(need)}, but is at most ${round(stopped.most)}` };
  const { span, ends } = stopped;
  const open = through ? openPart(part, flips, { w, off, where }) : { openings: [], outlines: [] };
  if ('reason' in open) return open;
  if (openKey != null && openingsKey(open.openings) !== openKey) return { reason: `the inline in ${where} leaves ${env.master?.name ?? 'this master'}'s outline by other segments than the first master's; make the ends match, or change the width or offset` };
  for (const o of open.openings) { span[o.k][o.e] = o.at; ends[o.k][o.e] = Infinity; }

  const met = cutMeets(strokes, span, { shift, w, off });
  if ('miss' in met) return { reason: `the inline in ${where} misses the edge of the stroke it meets near ${at(met.miss)}; try a smaller offset` };
  const crossed = cutCrossings(strokes, { shift, w });
  if ('fold' in crossed) return { reason: `the inline in ${where} folds near ${at(crossed.fold)}; try a smaller width or offset` };
  const { hostSpans, meetEnds } = met, crossSpans = crossed.spans;

  // Resample every stroke: the first master's count in each piece, one segment across each join's span.
  /** @type {{ k: number, st: Stroke, C: P[], vertexOf: number[], marks: { at: number, stop: any }[], cuts: number[], L: P[], R: P[], drop: Set<string> }[]} */
  const built = [];
  for (const [k, st] of strokes.entries()) {
    const b = resampleStroke(k, st, { counts: counts[k], span: span[k], hostSpans, crossSpans, w, off, need, where, masterName: env.master?.name ?? 'this master' });
    if ('reason' in b) return b;
    built.push(b);
  }

  const cell = upm / CELL;
  const centres = centresOf(built, shift, ends);
  const tooClose = !lean && wallCheck(centres, part.loops, open.openings.length ? wallsBeside(open.outlines, open.openings, strokes) : part.loops, { w, cell });
  if (tooClose) return { reason: `the inline in ${where} comes closer to the outline than one wall near ${at(tooClose)}; try a smaller width or offset` };
  // An open end's edges end on the outline, as a meeting end's do on its host.
  for (const o of open.openings) meetEnds.set(`${o.k} ${o.e}`, o.e ? [o.leave.pt, o.arrive.pt] : [o.arrive.pt, o.leave.pt]);
  const bent = cutEdges(built, part.sk, { shift, meetEnds, w });
  if (bent) return { reason: `the inline in ${where} folds near ${at(bent)}; try a smaller width or offset` };
  const traced = traceLoops(built, open.openings.map((o) => o.leave.pt));
  if ('fold' in traced) return { reason: `the inline in ${where} folds near ${at(traced.fold)}; try a smaller width or offset` };
  // The channel is a hole in the ink: wound against the letter's outline, and an island inside a ring with it.
  const loops = traced.loops.map((t) => (part.outerSign > 0 ? [t[0], ...t.slice(1).reverse()] : t));
  const joined = open.openings.length ? joinArcs(open.outlines, open.openings, traced.chains) : { opened: [] };
  if ('fold' in joined) return { reason: `two ends of ${where} open onto the same stretch of outline near ${at(joined.fold)}; use end stop` };
  const folded = foldsAt([...loops, ...joined.opened.flatMap((o) => o.contours.map(polylineOf))]);
  if (folded) return { reason: `the inline in ${where} folds near ${at(folded)}; try a smaller width or offset` };

  // What the wall check read, kept so the channel between two masters can be checked the same way (#722).
  const ink = { paths: part.paths.map((/** @type {any} */ p) => p.id).join(' '), outline: part.loops, centres, w, cell, opens: open.openings.length ? opensOf(open, strokes) : null };
  // Deep ink is judged against this part's own strokes, so a light part beside a heavy one is still checked.
  if (lean) return { loops, opened: joined.opened, w, off, endWall, ink };
  const missed = uncovered(part.sk.balls, strokes, DEEP * Math.max(...strokes.map((st) => st.median)), cell);
  if (missed) return { reason: `part of ${where} near ${at(missed)} has no stroke; the inline would miss it. Apply it to the other paths only, or draw that part as a stroke` };
  const arm = missedArm(part.loops, strokes, part.outerSign);
  if (arm) {
    const { end, across, long } = arm, short = 'is too short to have a stroke of its own', miss = 'so the inline would miss it';
    // Its own length is not at fault where it is long already and there is no short arm across from it: then it mostly stands near the end of its stem.
    return { reason: `the arm of ${where} near ${at(end)} ${across
      ? `${long ? 'has no stroke of its own' : short}, ${miss}; the arm across from it, near ${at(across)}, is ${long ? 'too short' : 'short too'}: make both at least ${ARM.both} times as long as they are thick`
      : long ? `has no stroke of its own, ${miss}; a longer arm may not help, but one farther from the end of its stem may` : `${short}, ${miss}; make the arm at least ${ARM.own} times as long as it is thick`}` };
  }
  return { loops, opened: joined.opened, w, off, endWall, ink };
}

/** An opened contour as a polyline, for the fold check. @param {import('./inlineThrough.js').Spot[]} spots @returns {P[]} */
const polylineOf = (spots) => flattenPath(/** @type {any} */ ({ closed: true, points: spots.map((s, i) => ('keep' in s ? s.keep : { id: `x${i}`, ...s })) }), STEPS);

/**
 * The channel's width, offset and end wall, resolved against the glyph's stem and master.
 * @param {any} params @param {{ stem: number, unitsPerEm: number, master: any }} scale
 * @returns {{ w: number, off: number, endWall: number | null } | { reason: string }}
 */
function lengthsOf(params, scale) {
  let w, off, endWall;
  try {
    w = resolveLength(params.width ?? '0.15stem', scale);
    off = resolveLength(params.offset ?? 0, scale) ?? 0;
    endWall = params.endWall == null ? null : resolveLength(params.endWall, scale);
  } catch (err) {
    return { reason: /** @type {Error} */ (err).message };
  }
  if (w == null || !(w > 0)) return { reason: `width must be a length more than 0, such as 12 or '0.15stem' (it is ${w})` };
  // An end wall of 0 (or one that rounds to 0) would lay the channel's cap on the terminal's own outline.
  if (endWall != null && !(round(endWall) > 0)) return { reason: `endWall must be a length more than 0, such as 8 or '0.1stem' (it is ${endWall}${endWall > 0 ? ', which rounds to 0' : ''})` };
  return { w, off, endWall };
}

/**
 * Stopped ends: from each end inward to the first sample whose usable width holds the channel and
 * its walls (need), then one end wall more. Returns each stroke's span along its centre line and
 * the ink left at each end (Infinity at a meet or on a ring), or an end too thin all the way.
 * @param {Stroke[]} strokes @param {{ w: number, off: number, endWall: number | null, need: number }} o
 * @returns {{ span: number[][], ends: number[][] } | { thin: P, most: number }}
 */
function stopEnds(strokes, { w, off, endWall, need }) {
  const span = strokes.map((st) => [0, st.length]);
  const ends = strokes.map(() => [Infinity, Infinity]);
  for (const [k, st] of strokes.entries()) {
    if (st.closed) continue;
    for (const e of /** @type {const} */ ([0, 1])) {
      if (st.ends[e] === 'meet') continue;
      const n = st.points.length;
      let i = e ? n - 1 : 0;
      while (i >= 0 && i < n && st.usable[i] < need) i += e ? -1 : 1;
      if (i < 0 || i >= n) return { thin: st.points[e ? n - 1 : 0], most: Math.max(...st.usable) };
      const ew = endWall ?? (st.usable[i] - w) / 2 - Math.abs(off);
      span[k][e] = e ? st.cum[i] - ew : st.cum[i] + ew;
      ends[k][e] = ew;
    }
  }
  return { span, ends };
}

/**
 * Meets: each meeting stroke's shifted centre line and edges, cut where they cross its host's near
 * edge. Sets the meeting end's span, and returns the host's spans and each meeting end's two cut
 * points (left edge, right edge), or the end that misses its host.
 * @param {Stroke[]} strokes @param {number[][]} span @param {{ shift: number[], w: number, off: number }} o
 * @returns {{ hostSpans: Map<number, { lo: number, hi: number, near: number, pts: [P, P], other: number, join: number }[]>, meetEnds: Map<string, [P, P]> } | { miss: P }}
 */
function cutMeets(strokes, span, { shift, w, off }) {
  /** @type {Map<number, { lo: number, hi: number, near: number, pts: [P, P], other: number, join: number }[]>} */
  const hostSpans = new Map();
  /** @type {Map<string, [P, P]>} */
  const meetEnds = new Map();
  for (const [mk, m] of strokes.entries()) {
    for (const mt of m.meets) {
      const host = strokes[mt.host];
      const near = offsetLine(host, shift[mt.host] + mt.side * w / 2);
      const centre = offsetLine(m, shift[mk]);
      const hit = crossingFromEnd(centre, m.closed, mt.end, near, host.closed, w + 2 * Math.abs(off));
      if (!hit) return { miss: m.points[mt.end ? m.points.length - 1 : 0] };
      span[mk][mt.end] = m.cum[hit.i] + hit.t * (m.cum[hit.i + 1] - m.cum[hit.i]);
      const cuts = /** @type {[P, P]} */ ([shift[mk] + w / 2, shift[mk] - w / 2].map((d) => {
        const c = pointAt(m, span[mk][mt.end]), t = tangentAt(m, span[mk][mt.end]), nl = { x: -t.y, y: t.x };
        const from = { x: c.x + nl.x * d, y: c.y + nl.y * d };
        return rayHit(from, t, near, host.closed);
      }));
      if (!cuts[0] || !cuts[1]) return { miss: m.points[mt.end ? m.points.length - 1 : 0] };
      const pts = /** @type {[P, P]} */ (cuts.map((p) => ({ x: round(/** @type {P} */ (p).x), y: round(/** @type {P} */ (p).y) })));
      meetEnds.set(`${mk} ${mt.end}`, pts);
      const s = pts.map((p) => unwrap(host, projectFrom(host, p, m === host ? mt.end : null, 2 * w), host.events.find((e) => e.join === mt.join && e.other === mk)?.s ?? 0));
      const list = hostSpans.get(mt.host) ?? [];
      list.push({ lo: Math.min(s[0], s[1]), hi: Math.max(s[0], s[1]), near: mt.side, pts: s[0] <= s[1] ? pts : [pts[1], pts[0]], other: mk, join: mt.join });
      hostSpans.set(mt.host, list);
    }
  }
  return { hostSpans, meetEnds };
}

/**
 * Crossings: each stroke's two edges cut the other's two edges, four points shared by both.
 * A stroke that crosses itself is read only near each pass, or an edge would be cut by its own other end.
 * Returns each stroke's span across each crossing, or a crossing whose edges do not meet.
 * @param {Stroke[]} strokes @param {{ shift: number[], w: number }} o
 * @returns {{ spans: Map<string, { lo: number, hi: number, left: [P, P], right: [P, P] }> } | { fold: P }}
 */
function cutCrossings(strokes, { shift, w }) {
  /** @type {Map<string, { lo: number, hi: number, left: [P, P], right: [P, P] }>} */
  const crossSpans = new Map();
  for (const [ak, a] of strokes.entries()) for (const e of a.events) {
    if (e.kind !== 'cross' || e.other < ak || (e.twin != null && e.twin < e.s)) continue;
    const bk = e.other, b = strokes[bk], s2 = e.twin ?? b.events.find((x) => x.kind === 'cross' && x.other === ak && x.join === e.join)?.s ?? 0;
    const apart = Math.abs(s2 - e.s), reach = e.twin == null ? null : (a.closed ? Math.min(apart, a.length - apart) : apart) / 2;
    const near = /** @type {const} */ ([[a, ak, e.s], [b, bk, s2]]).map(([st, k, s]) => {
      const idx = reach == null ? null : stretch(st, s, reach), line = (/** @type {number} */ d) => { const l = offsetLine(st, shift[k] + d); return idx ? idx.map(({ i }) => l[i]) : l; };
      const part = idx ? /** @type {Stroke} */ ({ ...st, closed: false, points: idx.map(({ i }) => st.points[i]), cum: idx.map((x) => x.s) }) : st;
      return { closed: part.closed, left: line(w / 2), right: line(-w / 2), at: (/** @type {P} */ p) => unwrap(part, project(part, p), s) };
    });
    const [A, B] = near;
    /** @type {P[]} a's left edge on b's left and right, then a's right edge */
    const X = [];
    for (const ea of [A.left, A.right]) for (const eb of [B.left, B.right]) {
      const hit = nearestCrossing(ea, A.closed, eb, B.closed, e.at);
      if (!hit) return { fold: e.at };
      X.push({ x: round(hit.x), y: round(hit.y) });
    }
    const [LL, LR, RL, RR] = X;
    for (const [M, key, left, right] of /** @type {[typeof A, string, [P, P], [P, P]][]} */ ([[A, `${ak} ${e.join} ${e.s}`, [LL, LR], [RL, RR]], [B, `${bk} ${e.join} ${s2}`, [LL, RL], [LR, RR]]])) {
      const s = X.map(M.at), sorted = (/** @type {[P, P]} */ [p, q]) => /** @type {[P, P]} */ (M.at(p) <= M.at(q) ? [p, q] : [q, p]);
      crossSpans.set(key, { lo: Math.min(...s), hi: Math.max(...s), left: sorted(left), right: sorted(right) });
    }
  }
  return { spans: crossSpans };
}

/**
 * One stroke resampled: its stops (corners, and each join's span), cut positions in order, the
 * first master's point count in each piece and one segment across each join's span, each sample
 * kept clear of its corners; with the fit and spacing checks on the way.
 * @param {number} k @param {Stroke} st
 * @param {{ counts: number[], span: number[], hostSpans: Map<number, any[]>, crossSpans: Map<string, any>, w: number, off: number, need: number, where: string, masterName: string }} o
 * @returns {{ k: number, st: Stroke, C: P[], vertexOf: number[], marks: { at: number, stop: any }[], cuts: number[], L: P[], R: P[], drop: Set<string> } | { reason: string }}
 */
function resampleStroke(k, st, { counts, span, hostSpans, crossSpans, w, off, need, where, masterName }) {
  const wall = w / 2;
  const pieces = piecesOf(st);
  if (pieces.length !== counts.length) return { reason: `the strokes of ${where} join differently in ${masterName} than in the first master; make them meet the same way in every master` };
  /** @type {{ lo: number, hi: number, kind: string, ref: any }[]} */
  const stops = [];
  for (const e of st.events) {
    if (e.kind === 'corner') { stops.push({ lo: unwrapS(st, e.s), hi: unwrapS(st, e.s), kind: 'corner', ref: e }); continue; }
    const sp = e.kind === 'meet' ? hostSpans.get(k)?.find((x) => x.join === e.join && x.other === e.other) : crossSpans.get(`${k} ${e.join} ${e.s}`);
    if (!sp) return { reason: `the inline in ${where} folds near ${at(e.at)}; try a smaller width or offset` };
    const mid = unwrapS(st, e.s);
    stops.push({ lo: unwrap(st, sp.lo, mid), hi: unwrap(st, sp.hi, mid), kind: e.kind, ref: sp });
  }
  const L = st.length, o = st.origin;
  // The positions the centre line is cut at, in order: [start, lo1, hi1, ..., end].
  const a0 = st.closed ? (stops.length ? stops[0].hi : o) : span[0];
  const a1 = st.closed ? (stops.length ? stops[0].lo + L : o + L) : span[1];
  const inner = st.closed ? stops.slice(1) : stops;
  // A ring read from a join: its first piece starts after that join's span and the last ends at its start.
  const cuts = [a0];
  /** @type {number[]} */
  const segs = [];
  /** @type {{ at: number, stop: any }[]} */
  const marks = [];
  for (const [i, sp] of inner.entries()) {
    segs.push(counts[i]);
    cuts.push(sp.lo);
    if (sp.kind !== 'corner') { marks.push({ at: cuts.length - 1, stop: sp }); segs.push(1); cuts.push(sp.hi); }
    else marks.push({ at: cuts.length - 1, stop: sp });
  }
  segs.push(counts[inner.length]);
  cuts.push(a1);
  if (st.closed && stops.length && stops[0].kind !== 'corner') marks.push({ at: cuts.length - 1, stop: stops[0] });
  if (st.closed && stops.length && stops[0].kind === 'corner') marks.push({ at: 0, stop: stops[0] });
  // At a stopped end a narrower channel alone gets thicker default end walls, and a thinner wall alone cannot help a
  // channel too wide to turn a corner, so the advice is both.
  const room = st.ends.every((x) => x === 'meet') ? 'give a smaller width' : 'give a smaller width together with a smaller endWall, which is otherwise as thick as the side walls';
  for (let i = 0; i + 1 < cuts.length; i++) {
    if (!(cuts[i + 1] > cuts[i] + 1e-6)) {
      const p = pointAt(st, cuts[i]);
      if (!st.closed && (i === 0 || i + 1 === cuts.length - 1)) return { reason: `the stroke near ${at(p)} in ${where} is too short for an inline ${round(w)} wide with its end walls (a meet or corner lands in an end wall); ${room}` };
      return { reason: `two joins or corners on the stroke near ${at(p)} in ${where} are too close for an inline ${round(w)} wide; give a smaller width` };
    }
  }
  if (!st.closed && cuts[cuts.length - 1] - cuts[0] < 2 * w) return { reason: `the stroke near ${at(pointAt(st, cuts[0]))} in ${where} is shorter than twice the inline's width; ${room}` };
  // Fit: the usable width along the channel's span.
  for (let i = 0; i < st.points.length; i++) {
    const s = unwrapS(st, st.cum[i]);
    if (!st.closed && (s < cuts[0] || s > cuts[cuts.length - 1])) continue;
    if (st.ends.includes('meet') && !st.closed && (s > span[1] - 1e-9 || s < span[0] + 1e-9)) continue;
    if (st.usable[i] < need) return { reason: `the stroke near ${at(st.points[i])} in ${where} is too thin for an inline ${round(w)} wide: it needs ${round(need)}, but is ${round(st.usable[i])}` };
  }
  // Meets must be far enough apart on their host.
  const joinsOn = stops.filter((x) => x.kind !== 'corner');
  // On a ring the last join and the first are neighbours too, across its origin.
  const pairs = joinsOn.slice(1).map((x, i) => [joinsOn[i], x]);
  if (st.closed && joinsOn.length > 1) pairs.push([joinsOn[joinsOn.length - 1], { ...joinsOn[0], lo: joinsOn[0].lo + L }]);
  for (const [p, q] of pairs) if (q.lo - p.hi < 2 * wall) return { reason: `two strokes meet the stroke near ${at(pointAt(st, p.hi))} in ${where} too close together for an inline ${round(w)} wide; give a smaller width` };
  /** @type {P[]} */
  const C = [];
  /** @type {number[]} */
  const vertexOf = [0];
  // Beside a corner the inner edge's mitre reaches (half the width plus the offset) times the
  // tangent of half the turn along each side; the first sample either side sits beyond it, or the
  // inner edge would run backwards there.
  /** @type {Map<number, number>} */
  const keep = new Map();
  for (const { at: c, stop } of marks) if (stop.kind === 'corner') keep.set(c, (w / 2 + Math.abs(off)) * Math.tan(Math.min(1.4, (stop.ref.turn ?? 0) / 2)) + 1);
  if (st.closed && keep.has(0)) keep.set(cuts.length - 1, /** @type {number} */ (keep.get(0)));
  for (let i = 0; i + 1 < cuts.length; i++) {
    const n = segs[i], a = cuts[i], b = cuts[i + 1];
    // A piece too short to keep clear of its corners is spaced evenly; the fold check then judges it.
    const room = (keep.get(i) ?? 0) + (keep.get(i + 1) ?? 0) < b - a, ka = room ? keep.get(i) ?? 0 : 0, kb = room ? keep.get(i + 1) ?? 0 : 0;
    // Evenly between the first and last samples, each kept clear of its corner.
    const step = (b - a) / n;
    let lo = n > 1 ? a + Math.max(step, ka) : a, hi = n > 1 ? b - Math.max(step, kb) : b;
    // A piece barely longer than its keep-outs: the inner samples go evenly between them, so none runs backwards.
    if (n > 2 && lo > hi) { const inner = (b - a - ka - kb) / n; lo = a + ka + inner; hi = b - kb - inner; }
    C.push(pointAt(st, a));
    for (let q = 1; q < n; q++) C.push(pointAt(st, n === 2 ? (lo + hi) / 2 : lo + ((hi - lo) * (q - 1)) / (n - 2)));
    vertexOf.push(C.length);
  }
  // An open line ends on its last cut; a ring read from a join ends where that join's span starts,
  // and its closing segment crosses the span. A ring read from a corner or its origin closes on its first point.
  const joinOrigin = st.closed && stops.length > 0 && stops[0].kind !== 'corner';
  if (!st.closed || joinOrigin) C.push(pointAt(st, cuts[cuts.length - 1]));
  vertexOf[vertexOf.length - 1] = !st.closed || joinOrigin ? C.length - 1 : 0;
  return { k, st, C, vertexOf, marks, cuts, L: [], R: [], drop: new Set() };
}

/**
 * Each built stroke's channel centre: its centre line moved by its shift, mitred, with the ink left at its two ends
 * (Infinity at a meet, on a ring and at an open end).
 * @param {{ k: number, st: Stroke, C: P[] }[]} built @param {number[]} shift @param {number[][]} ends
 * @returns {Centre[]}
 */
function centresOf(built, shift, ends) {
  return built.map(({ k, st, C }) => {
    const nrm = mitres(C, st.closed) ?? C.map(() => ({ x: 0, y: 0 })), d = shift[k];
    return { C: C.map((p, i) => ({ x: p.x + nrm[i].x * d, y: p.y + nrm[i].y * d })), closed: st.closed, ends: ends[k] };
  });
}

/** @typedef {{ C: P[], closed: boolean, ends: number[] }} Centre a channel's centre line and the ink left at its ends */

/**
 * The wall check, before any edge is cut: the channel's centre keeps half its width and one wall
 * (width / 2, so width in all) from the part's own outline and stays in the ink along every
 * segment. Near a stopped end the nearest ink is the terminal, an end wall beyond the channel's
 * cap. Returns the first point too close, or null.
 * @param {Centre[]} centres @param {Vec[][]} outline the ink @param {Vec[][]} walls the outline that counts as wall: all of it, or what open ends leave
 * @param {{ w: number, cell: number, keep?: number }} o keep: the part of a wall that must be left, all of it in a master
 * @returns {P | null}
 */
export function wallCheck(centres, outline, walls, { w, cell, keep = 1 }) {
  // A master's walk asks many places, so its edges are listed in a grid first. A blend's asks few (#722): there a grid pays
  // only on a long outline, as a heavy letter's is, and a short one is searched edge by edge (#734).
  const dist = keep === 1 || edgeCount(walls) > GRID_EDGES ? distanceToEdges(walls, 4 * cell) : nearestEdge(walls);
  const inInk = (/** @type {P} */ p) => outline.filter((/** @type {Vec[]} */ l) => pointInPolygon(p, l)).length % 2 === 1;
  for (const { C: centre, closed, ends } of centres) {
    const n = centre.length;
    // The line is walked in steps as long as the clearance to spare (at least a quarter cell),
    // so nothing between two samples comes nearer the outline unseen by more than that; and a walk that never touches the outline stays
    // on the side it started, so being in the ink is tested once per stroke.
    // Near a stopped end the nearest ink is the terminal, an end wall beyond the channel's cap.
    const needed = w / 2 + (keep * w) / 2 - TOLERANCE, total = cumulative(centre, false).at(-1) ?? 0;
    const want = (/** @type {number} */ along) => Math.min(needed, along + keep * ends[0] - TOLERANCE, total - along + keep * ends[1] - TOLERANCE);
    if (!inInk(centre[0])) return centre[0];
    // The steps run on across the centre line's points, so a long stroke with room to spare is read in a few.
    let along = 0, next = 0;
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      const p = centre[i], q = centre[(i + 1) % n], len = norm(q.x - p.x, q.y - p.y);
      for (; next <= along + len; ) {
        const u = next - along, x = { x: p.x + ((q.x - p.x) * u) / (len || 1), y: p.y + ((q.y - p.y) * u) / (len || 1) }, c = dist(x), wanted = want(next);
        if (c < wanted) return x;
        next += Math.max(cell / 4, c - wanted);
      }
      along += len;
    }
    // And the line's last point, where a stopped end's cap is.
    const last = centre[closed ? 0 : n - 1];
    if (dist(last) < want(along)) return last;
  }
  return null;
}

/**
 * The edges: a mitred ribbon on each centre line, shifted; caps cut on the stroke's own line
 * across; the cut points of meets and crossings spliced in, and the pieces inside another channel
 * marked to drop. Returns a point where an edge piece runs backwards along its stroke, or null.
 * @param {{ k: number, st: Stroke, C: P[], vertexOf: number[], marks: { at: number, stop: any }[], L: P[], R: P[], drop: Set<string> }[]} built
 * @param {any} sk @param {{ shift: number[], meetEnds: Map<string, [P, P]>, w: number }} o
 * @returns {P | null}
 */
function cutEdges(built, sk, { shift, meetEnds, w }) {
  for (const b of built) {
    const { st, C } = b, n = C.length, closed = st.closed, d = shift[b.k];
    const nrm = mitres(C, closed);
    if (!nrm) return C[0];
    b.L = C.map((p, i) => ({ x: round(p.x + nrm[i].x * (d + w / 2)), y: round(p.y + nrm[i].y * (d + w / 2)) }));
    b.R = C.map((p, i) => ({ x: round(p.x + nrm[i].x * (d - w / 2)), y: round(p.y + nrm[i].y * (d - w / 2)) }));
    if (!closed) for (const e of /** @type {const} */ ([0, 1])) {
      const i = e ? n - 1 : 0, j = e ? n - 2 : 1;
      const cut = meetEnds.get(`${b.k} ${e}`);
      if (cut) { b.L[i] = cut[0]; b.R[i] = cut[1]; b.drop.add(e ? 'capEnd' : 'capStart'); continue; }
      // A stopped end is cut along the stroke's own line across there, so a slanted terminal keeps an even wall.
      const across = acrossNear(sk, st.branches, C[i]);
      if (!across) continue;
      const c = { x: C[i].x + nrm[i].x * d, y: C[i].y + nrm[i].y * d };
      for (const E of [b.L, b.R]) {
        const dir = { x: E[i].x - E[j].x, y: E[i].y - E[j].y };
        const hit = lineIntersection(E[j], dir, c, across);
        if (hit && hit.s > 0.2 && hit.s < 5) E[i] = { x: round(hit.point.x), y: round(hit.point.y) };
      }
    }
    for (const { at: v0, stop } of b.marks) {
      if (stop.kind === 'corner') continue;
      const lo = b.vertexOf[v0] % n, hi = (lo + 1) % n;
      const sp = stop.ref;
      if (stop.kind === 'meet') {
        const E = sp.near > 0 ? b.L : b.R;
        E[lo] = sp.pts[0]; E[hi] = sp.pts[1];
        b.drop.add(`${sp.near > 0 ? 'L' : 'R'} ${lo}`);
      } else {
        b.L[lo] = sp.left[0]; b.L[hi] = sp.left[1]; b.R[lo] = sp.right[0]; b.R[hi] = sp.right[1];
        b.drop.add(`L ${lo}`); b.drop.add(`R ${lo}`);
      }
    }
    // Every edge piece runs forward along its stroke.
    for (const [name, E] of /** @type {[string, P[]][]} */ ([['L', b.L], ['R', b.R]])) {
      for (let i = 0; i < (closed ? n : n - 1); i++) {
        if (b.drop.has(`${name} ${i}`)) continue;
        const p = E[i], q = E[(i + 1) % n], c0 = C[i], c1 = C[(i + 1) % n];
        if ((q.x - p.x) * (c1.x - c0.x) + (q.y - p.y) * (c1.y - c0.y) <= 0) return p;
      }
    }
  }
  return null;
}

/**
 * The channel's contours, traced: each channel's boundary runs with the channel on its left, the
 * pieces inside another channel dropped. Each loop starts at the first point of its lowest
 * stroke's left edge (else its right edge). A point that starts two pieces, or a piece with no
 * next, is a fold. With open ends, the boundary from each point in opens runs to where it meets the
 * outline again, and is returned as a chain.
 * @param {{ k: number, st: Stroke, C: P[], L: P[], R: P[], drop: Set<string> }[]} built @param {P[]} opens
 * @returns {{ loops: P[][], chains: P[][] } | { fold: P }}
 */
function traceLoops(built, opens) {
  /** @type {{ a: P, b: P, k: number, edge: string, i: number }[]} */
  const segsAll = [];
  for (const b of built) {
    const n = b.C.length;
    if (b.st.closed) {
      for (let i = 0; i < n; i++) {
        if (!b.drop.has(`R ${i}`)) segsAll.push({ a: b.R[i], b: b.R[(i + 1) % n], k: b.k, edge: 'R', i });
        if (!b.drop.has(`L ${i}`)) segsAll.push({ a: b.L[(i + 1) % n], b: b.L[i], k: b.k, edge: 'L', i });
      }
    } else {
      for (let i = 0; i + 1 < n; i++) {
        if (!b.drop.has(`R ${i}`)) segsAll.push({ a: b.R[i], b: b.R[i + 1], k: b.k, edge: 'R', i });
        if (!b.drop.has(`L ${i}`)) segsAll.push({ a: b.L[i + 1], b: b.L[i], k: b.k, edge: 'L', i });
      }
      if (!b.drop.has('capEnd')) segsAll.push({ a: b.R[n - 1], b: b.L[n - 1], k: b.k, edge: 'cap', i: n - 1 });
      if (!b.drop.has('capStart')) segsAll.push({ a: b.L[0], b: b.R[0], k: b.k, edge: 'cap', i: -1 });
    }
  }
  /** @type {Map<P, number>} */
  const from = new Map();
  for (const [i, s] of segsAll.entries()) {
    if (from.has(s.a)) return { fold: s.a };
    from.set(s.a, i);
  }
  const used = new Uint8Array(segsAll.length);
  const chains = opens.map((p) => {
    const pts = [p];
    for (let i = from.get(p); i != null && !used[i]; i = from.get(segsAll[i].b)) { used[i] = 1; pts.push(segsAll[i].b); }
    return pts;
  });
  /** @type {{ pts: P[], k: number, start: number }[]} */
  const traced = [];
  for (let i0 = 0; i0 < segsAll.length; i0++) {
    if (used[i0]) continue;
    /** @type {P[]} */
    const pts = [];
    let i = i0, k = Infinity, start = 0, bestEdge = Infinity;
    for (;;) {
      if (used[i]) return { fold: segsAll[i].a };
      used[i] = 1;
      const s = segsAll[i];
      // The loop starts at the first point of its lowest stroke's left edge (else its right edge).
      const rank = s.edge === 'L' ? s.i + 1 : s.edge === 'R' ? 1e6 + s.i : 2e6;
      if (s.k < k || (s.k === k && rank < bestEdge)) { k = s.k; bestEdge = rank; start = pts.length; }
      pts.push(s.a);
      const next = from.get(s.b);
      if (next == null) return { fold: s.b };
      if (next === i0) break;
      i = next;
    }
    traced.push({ pts: [...pts.slice(start), ...pts.slice(0, start)], k, start });
  }
  // By lowest stroke, then in the order traced, which follows the segments' order and so is the
  // same in every master (an order by area would swap two islands whose sizes trade places).
  traced.sort((a, b) => a.k - b.k);
  return { loops: traced.map((t) => t.pts), chains };
}

/**
 * The first deep point of the ink that no stroke's ribbon reaches, or null. Deep ink (at least
 * margin from the outline) is the union of the skeleton's inscribed balls, each shrunk by margin;
 * each ribbon is its stroke's centre line with half its usable width either side. A shrunk ball
 * passes when one ribbon disc holds it, else when its centre and eight points round it each lie
 * within one cell of a ribbon.
 * @param {{ cx: Float64Array, cy: Float64Array, r: Float64Array }} balls @param {Stroke[]} strokes @param {number} margin @param {number} cell
 * @returns {P | null}
 */
function uncovered(balls, strokes, margin, cell) {
  let m = 0;
  for (const st of strokes) m += st.closed ? st.points.length : Math.max(0, st.points.length - 1);
  if (!m) return null;
  // Each segment's ends and the half width at each, six numbers a segment, in typed arrays (#737).
  const seg = new Float64Array(6 * m);
  let o = 0;
  for (const st of strokes) {
    const P = st.points, n = P.length;
    for (let i = 0; i < (st.closed ? n : n - 1); i++) { const j = (i + 1) % n; seg[o] = P[i].x; seg[o + 1] = P[i].y; seg[o + 2] = P[j].x; seg[o + 3] = P[j].y; seg[o + 4] = st.usable[i] / 2; seg[o + 5] = st.usable[j] / 2; o += 6; }
  }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, hmax = 0;
  for (let i = 0; i < m; i++) {
    const k = i * 6;
    x0 = Math.min(x0, seg[k], seg[k + 2]); x1 = Math.max(x1, seg[k], seg[k + 2]); y0 = Math.min(y0, seg[k + 1], seg[k + 3]); y1 = Math.max(y1, seg[k + 1], seg[k + 3]);
    hmax = Math.max(hmax, seg[k + 4], seg[k + 5]);
  }
  const pad = hmax + cell, G = 32;
  x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
  const size = Math.max(x1 - x0, y1 - y0, 1e-6) / G;
  const cx = (/** @type {number} */ v) => Math.min(G - 1, Math.max(0, Math.floor((v - x0) / size)));
  const cy = (/** @type {number} */ v) => Math.min(G - 1, Math.max(0, Math.floor((v - y0) / size)));
  // Each segment sits in the cells its box, grown by its half width and a cell, covers: counted,
  // then filled into one flat list (start offsets per cell), so a query reads one cell's run.
  const lo = new Int32Array(4 * m);
  for (let i = 0; i < m; i++) {
    const k = i * 6, h = Math.max(seg[k + 4], seg[k + 5]) + cell;
    lo[4 * i] = cx(Math.min(seg[k], seg[k + 2]) - h); lo[4 * i + 1] = cx(Math.max(seg[k], seg[k + 2]) + h);
    lo[4 * i + 2] = cy(Math.min(seg[k + 1], seg[k + 3]) - h); lo[4 * i + 3] = cy(Math.max(seg[k + 1], seg[k + 3]) + h);
  }
  const start = new Int32Array(G * G + 1);
  for (let i = 0; i < m; i++) for (let a = lo[4 * i]; a <= lo[4 * i + 1]; a++) for (let b = lo[4 * i + 2]; b <= lo[4 * i + 3]; b++) start[b * G + a + 1]++;
  for (let c = 0; c < G * G; c++) start[c + 1] += start[c];
  const list = new Int32Array(start[G * G]), fill = start.slice(0, G * G);
  for (let i = 0; i < m; i++) for (let a = lo[4 * i]; a <= lo[4 * i + 1]; a++) for (let b = lo[4 * i + 2]; b <= lo[4 * i + 3]; b++) list[fill[b * G + a]++] = i;
  /** Whether segment i's ribbon disc holds a disc of radius rho at (x, y), within cell. */
  const holds = (/** @type {number} */ i, /** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ rho) => {
    const k = i * 6, dx = seg[k + 2] - seg[k], dy = seg[k + 3] - seg[k + 1], l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((x - seg[k]) * dx + (y - seg[k + 1]) * dy) / l2)) : 0;
    return norm(x - seg[k] - t * dx, y - seg[k + 1] - t * dy) + rho - (seg[k + 4] + (seg[k + 5] - seg[k + 4]) * t) <= cell;
  };
  // The segment that last held a point, tried first: the next ball lies beside the last. Any segment that holds a point
  // lies in its cell's list (its box, grown by its widest half width and a cell, reaches the point), so which one is
  // found first changes nothing.
  let last = -1;
  /** Whether a disc of radius rho at (x, y) lies within cell of one ribbon's disc. */
  const held = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ rho) => {
    if (last >= 0 && holds(last, x, y, rho)) return true;
    const c = cy(y) * G + cx(x);
    for (let q = start[c]; q < start[c + 1]; q++) if (holds(list[q], x, y, rho)) { last = list[q]; return true; }
    return false;
  };
  for (let i = 0; i < balls.r.length; i++) {
    const rho = balls.r[i] - margin;
    if (!(rho > 0)) continue;
    const x = balls.cx[i], y = balls.cy[i];
    if (held(x, y, rho)) continue;
    if (!held(x, y, 0)) return { x, y };
    for (let a = 0; a < 8; a++) {
      const px = x + rho * Math.cos((a * Math.PI) / 4), py = y + rho * Math.sin((a * Math.PI) / 4);
      if (!held(px, py, 0)) return { x: px, y: py };
    }
  }
  return null;
}

/**
 * The middle of the first flat arm end that no stroke runs toward, or null: the outline leaves a stroke at an inside
 * corner, goes round an end at least half a stem wide, and comes back at another. Most serifs are thinner, a slab
 * has no inside corner on its flat side, and a tip that a stroke runs to has its ribbon in it, so none is one (#683).
 * With it the middle of the arm across the stem from it, where that one is short too, a bump included: with only the first
 * made longer, the crossbar mostly still has no stroke (#727). And whether the first is as long as an arm need be (long).
 * @param {P[][]} loops @param {Stroke[]} strokes @param {number} sign the outer contour's winding
 * @returns {{ end: P, across: P | null, long: boolean } | null}
 */
function missedArm(loops, strokes, sign) {
  const stem = Math.max(...strokes.map((st) => st.median));
  for (const loop of loops) {
    const L = loop.filter((p, i) => { const q = loop[(i + 1) % loop.length]; return norm(q.x - p.x, q.y - p.y) > TOLERANCE; }), n = L.length;
    const corners = L.flatMap((p, i) => {
      const turn = sign * turnAt(L[(i + n - 1) % n], p, L[(i + 1) % n]);
      return Math.abs(turn) > ARM.corner ? [{ p, out: turn > 0 }] : [];
    });
    if (corners.length < 4) continue;
    const arms = corners.flatMap((_, i) => {
      const [a, b, c, d] = [0, 1, 2, 3].map((k) => corners[(i + k) % corners.length]), thick = norm(c.p.x - b.p.x, c.p.y - b.p.y);
      if (a.out || !b.out || !c.out || d.out || thick < ARM.wide * stem) return [];
      const deep = Math.min(norm(b.p.x - a.p.x, b.p.y - a.p.y), norm(d.p.x - c.p.x, d.p.y - c.p.y));
      return [{ mid: { x: (b.p.x + c.p.x) / 2, y: (b.p.y + c.p.y) / 2 }, a: a.p, b: b.p, c: c.p, thick, deep }];
    });
    const missed = arms.find((arm) => arm.deep >= ARM.deep * stem && beyond(arm.mid, strokes) >= ARM.bare * arm.deep);
    if (!missed) continue;
    // Across the stem from it: behind its end and pointing the other way, on the far side of ink about a stem wide, and level with it.
    const { mid, a, b, c, thick, deep } = missed, along = (/** @type {number} */ x, /** @type {number} */ y) => (x * (c.x - b.x) + y * (c.y - b.y)) / thick;
    const out = (/** @type {number} */ x, /** @type {number} */ y) => x * (b.x - a.x) + y * (b.y - a.y);
    const across = arms.find((arm) => {
      const x = arm.mid.x - mid.x, y = arm.mid.y - mid.y;
      return arm.deep < ARM.own * arm.thick && out(x, y) < 0 && out(arm.b.x - arm.a.x, arm.b.y - arm.a.y) < 0 && Math.abs(along(x, y)) < thick / 2 && norm(x, y) - deep - arm.deep < CAP * stem;
    });
    return { end: missed.mid, across: across?.mid ?? null, long: deep >= ARM.own * thick };
  }
  return null;
}

/** How far a point lies outside every stroke's ribbon. @param {P} p @param {Stroke[]} strokes */
function beyond(p, strokes) {
  let least = Infinity;
  for (const st of strokes) {
    const n = st.points.length;
    for (let i = 0; i < (st.closed ? n : n - 1); i++) {
      const j = (i + 1) % n, { distance, t } = lineNearest(st.points[i], st.points[j], p);
      least = Math.min(least, distance - (st.usable[i] + (st.usable[j] - st.usable[i]) * t) / 2);
    }
  }
  return least;
}

// ------------------------------------------------------------------ polyline geometry

/** Arc lengths at each point (a closed line also gets its length round). @param {Vec[]} P @param {boolean} closed */
function cumulative(P, closed) {
  const out = [0];
  for (let i = 1; i < P.length; i++) out.push(out[i - 1] + norm(P[i].x - P[i - 1].x, P[i].y - P[i - 1].y));
  if (closed) out.push(out[out.length - 1] + norm(P[0].x - P[P.length - 1].x, P[0].y - P[P.length - 1].y));
  return out;
}

/** The segment holding arc position s, and how far along it. @param {Stroke} st @param {number} s */
function locate(st, s) {
  const L = st.length, n = st.points.length;
  // An open line runs on straight past its ends, as a meeting end shifted by the offset may need.
  if (st.closed) s = ((s % L) + L) % L;
  let lo = 0, hi = st.cum.length - 2;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (st.cum[mid] <= s) lo = mid; else hi = mid - 1; }
  const len = st.cum[lo + 1] - st.cum[lo];
  return { i: lo, j: (lo + 1) % n, t: len > 0 ? (s - st.cum[lo]) / len : 0 };
}

/** @param {Stroke} st @param {number} s @returns {P} */
function pointAt(st, s) {
  const { i, j, t } = locate(st, s), a = st.points[i], b = st.points[j];
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** The unit direction of the segment at s. @param {Stroke} st @param {number} s @returns {Vec} */
function tangentAt(st, s) {
  const { i, j } = locate(st, s), a = st.points[i], b = st.points[j], l = norm(b.x - a.x, b.y - a.y) || 1;
  return { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
}

/** The arc position of the centre line's point nearest p, among its segments from one to another (all of them). @param {Stroke} st @param {Vec} p @param {number} [from] @param {number} [to] */
function project(st, p, from = 0, to = st.closed ? st.points.length : st.points.length - 1) {
  const P = st.points, n = P.length;
  let best = Infinity, s = 0;
  for (let i = from; i < to; i++) {
    const a = P[i], b = P[(i + 1) % n], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
    const d2 = (a.x + dx * t - p.x) ** 2 + (a.y + dy * t - p.y) ** 2;
    if (d2 < best) { best = d2; s = st.cum[i] + t * Math.sqrt(l2); }
  }
  return s;
}

/**
 * The place on a stroke nearest a point. A stroke that meets itself is its own host: the stretch beside its
 * meeting end (gap long) is left out, or the end would be nearest to itself.
 * @param {Stroke} st @param {P} p @param {number | null} end @param {number} gap
 */
function projectFrom(st, p, end, gap) {
  if (end == null) return project(st, p);
  // Lengths only grow along a stroke, so what is left is one stretch of it, read in place (#737). It is for open strokes,
  // the only ones with an end to meet at: it never reads the closing segment of a ring.
  let from = 0, to = st.points.length - 1;
  if (end) while (to >= 0 && !(st.length - st.cum[to] > gap)) to--;
  else while (from <= to && !(st.cum[from] > gap)) from++;
  return to - from < 1 ? project(st, p) : project(st, p, from, to);
}

/**
 * The centre line's points within reach of s either way, each with its place; on a ring they run across its origin.
 * @param {Stroke} st @param {number} s @param {number} reach @returns {{ i: number, s: number }[]}
 */
function stretch(st, s, reach) {
  const out = [];
  for (const lap of st.closed ? [-1, 0, 1] : [0]) for (let i = 0; i < st.points.length; i++) {
    const at = st.cum[i] + lap * st.length;
    if (Math.abs(at - s) <= reach) out.push({ i, s: at });
  }
  return out;
}

/** On a ring, the copy of s (plus or minus a length) nearest near; elsewhere s. @param {Stroke} st @param {number} s @param {number} near */
function unwrap(st, s, near) {
  if (!st.closed) return s;
  const L = st.length;
  return s + L * Math.round((near - s) / L);
}

/** On a ring, s carried into [origin, origin + length); elsewhere s. @param {Stroke} st @param {number} s */
function unwrapS(st, s) {
  if (!st.closed) return s;
  const L = st.length, o = st.origin;
  return o + (((s - o) % L) + L) % L;
}

/**
 * The direction of the skeleton's line across nearest a point, wall a to wall b, or null when no
 * line's middle in the stroke's own branches lies within one line's width of it.
 * @param {{ branches: { a: Vec[], b: Vec[] }[] }} sk @param {number[]} ks the stroke's branches @param {Vec} p
 * @returns {Vec | null}
 */
function acrossNear(sk, ks, p) {
  let best = Infinity, out = null;
  for (const br of ks.map((k) => sk.branches[k])) for (let i = 0; i < br.a.length; i++) {
    const a = br.a[i], b = br.b[i], dx = b.x - a.x, dy = b.y - a.y, l = norm(dx, dy);
    const d = norm((a.x + b.x) / 2 - p.x, (a.y + b.y) / 2 - p.y);
    if (d < best && d < l && l > 0) { best = d; out = { x: dx / l, y: dy / l }; }
  }
  return out;
}

/**
 * Mitred left normals at each point: the vertex of two offset segments sits where they meet, so
 * a corner keeps its shape. Null when a turn is too sharp for a mitre, or, if blunt, the normal of the segment before there.
 * @param {P[]} C @param {boolean} closed @param {boolean} [blunt]
 * @returns {Vec[] | null}
 */
function mitres(C, closed, blunt = false) {
  const n = C.length;
  const segN = (/** @type {number} */ i) => { const a = C[i], b = C[(i + 1) % n], l = norm(b.x - a.x, b.y - a.y) || 1; return { x: -(b.y - a.y) / l, y: (b.x - a.x) / l }; };
  const out = [];
  for (let i = 0; i < n; i++) {
    if (!closed && (i === 0 || i === n - 1)) { out.push(segN(i === 0 ? 0 : n - 2)); continue; }
    const n1 = segN((i - 1 + n) % n), n2 = segN(i), k = 1 + n1.x * n2.x + n1.y * n2.y;
    if (k < 0.1) { if (!blunt) return null; out.push(n1); continue; }
    out.push({ x: (n1.x + n2.x) / k, y: (n1.y + n2.y) / k });
  }
  return out;
}

/** Each stroke's offset lines, by distance: a host that several strokes meet is offset once. */
const offsets = new WeakMap();

/** A stroke's centre line moved d to its left, mitred, point for point. @param {Stroke} st @param {number} d @returns {P[]} */
function offsetLine(st, d) {
  let byD = offsets.get(st);
  if (!byD) { byD = new Map(); offsets.set(st, byD); }
  let line = byD.get(d);
  if (!line) {
    const nrm = /** @type {Vec[]} */ (mitres(st.points, st.closed, true));
    line = st.points.map((p, i) => ({ x: p.x + nrm[i].x * d, y: p.y + nrm[i].y * d }));
    byD.set(d, line);
  }
  return line;
}

/**
 * Walking a line in from one end, the first place it crosses another: its segment and fraction.
 * @param {P[]} line @param {boolean} closed @param {0 | 1} end which end to walk in from @param {P[]} other @param {boolean} otherClosed
 * @param {number} reach how far past its end the line is carried on straight
 */
function crossingFromEnd(line, closed, end, other, otherClosed, reach) {
  const n = line.length, m = other.length;
  for (let c = 0; c < n - 1; c++) {
    const i = end ? n - 2 - c : c;
    const a = line[i], b = line[i + 1], len = norm(b.x - a.x, b.y - a.y) || 1;
    // The end segment may be carried on past the end by reach.
    const s0 = !c && !end ? -reach / len : 0, s1 = !c && end ? 1 + reach / len : 1;
    let best = null;
    const dx = b.x - a.x, dy = b.y - a.y;
    for (let k = 0; k < (otherClosed ? m : m - 1); k++) {
      const p = other[k], q = other[(k + 1) % m];
      // A segment wholly on one side of the line cannot cross it.
      if ((dx * (p.y - a.y) - dy * (p.x - a.x)) * (dx * (q.y - a.y) - dy * (q.x - a.x)) > 0) continue;
      const x = lineIntersection(a, { x: dx, y: dy }, p, { x: q.x - p.x, y: q.y - p.y });
      if (!x || x.s < s0 || x.s > s1 || x.u < 0 || x.u > 1) continue;
      if (!best || (end ? x.s > best.t : x.s < best.t)) best = { i, t: x.s };
    }
    if (best) return best;
  }
  return null;
}

/** Where a line through p along dir first crosses a polyline, nearest p either way. @param {P} p @param {Vec} dir @param {P[]} line @param {boolean} closed */
function rayHit(p, dir, line, closed) {
  const m = line.length;
  let best = null, bs = Infinity;
  for (let k = 0; k < (closed ? m : m - 1); k++) {
    const a = line[k], b = line[(k + 1) % m];
    if ((dir.x * (a.y - p.y) - dir.y * (a.x - p.x)) * (dir.x * (b.y - p.y) - dir.y * (b.x - p.x)) > 0) continue;
    const x = lineIntersection(p, dir, a, { x: b.x - a.x, y: b.y - a.y });
    if (x && x.u >= 0 && x.u <= 1 && Math.abs(x.s) < bs) { bs = Math.abs(x.s); best = x.point; }
  }
  return best;
}

/**
 * The crossing of two polylines nearest a point. It is searched from the first line's part nearest the point outward,
 * and a segment farther off than the best crossing so far is passed over, so a long line costs little more than a short one.
 * @param {P[]} a @param {boolean} ac @param {P[]} b @param {boolean} bc @param {P} near
 */
function nearestCrossing(a, ac, b, bc, near) {
  const na = ac ? a.length : a.length - 1, nb = bc ? b.length : b.length - 1;
  let best = null, bd = Infinity, from = 0, fd = Infinity;
  for (let i = 0; i < na; i++) { const d = norm(a[i].x - near.x, a[i].y - near.y); if (d < fd) { fd = d; from = i; } }
  for (let m = 0; m < na; m++) {
    const i = (from + (m % 2 ? na - (m + 1) / 2 : m / 2)) % na, p = a[i], q = a[(i + 1) % a.length];
    const x0 = Math.min(p.x, q.x), x1 = Math.max(p.x, q.x), y0 = Math.min(p.y, q.y), y1 = Math.max(p.y, q.y);
    if (x0 - near.x > bd || near.x - x1 > bd || y0 - near.y > bd || near.y - y1 > bd) continue;
    for (let k = 0; k < nb; k++) {
      const r = b[k], s = b[(k + 1) % b.length];
      if ((r.x < x0 && s.x < x0) || (r.x > x1 && s.x > x1) || (r.y < y0 && s.y < y0) || (r.y > y1 && s.y > y1)) continue; // their boxes are apart
      const x = lineIntersection(p, { x: q.x - p.x, y: q.y - p.y }, r, { x: s.x - r.x, y: s.y - r.y });
      if (!x || x.s < 0 || x.s > 1 || x.u < 0 || x.u > 1) continue;
      const d = norm(x.point.x - near.x, x.point.y - near.y);
      if (d < bd) { bd = d; best = x.point; }
    }
  }
  return best;
}

/**
 * Where the drawings t of the way from a to b cross themselves or each other, or null. They are blended into flat arrays,
 * since nine places a frame are asked of it (#734), and swept along x: only segments whose x ranges overlap are compared,
 * in the order of their least x, so the first crossing found is the same however the arrays are built.
 * The order can be handed on between calls on the same loops (`was`): it starts from the last one and is mended by
 * insertion, which is quick where little has moved, and gives the same order as a sort.
 * @param {P[][]} a @param {P[][]} b @param {number} t @param {{ last: Uint32Array | null, arrays?: Sweep | null }} [was] @returns {P | null}
 */
function foldsBetween(a, b, t, was) {
  const n = a.reduce((s, l) => s + l.length, 0);
  // The arrays are kept between the places of one pair of masters (`was`), since only the blend changes (#737).
  let s = was?.arrays;
  if (!s || s.n !== n) {
    const f = () => new Float64Array(n), k = () => new Int32Array(n);
    s = { n, x0: f(), y0: f(), x1: f(), y1: f(), lox: f(), hix: f(), loy: f(), hiy: f(), box: new Float64Array(4 * n), loop: k(), at: k(), size: k(), filled: false };
    if (was) was.arrays = s;
  }
  const { x0, y0, x1, y1, lox, hix, loy, hiy, box, loop, at, size } = s;
  let m = 0;
  for (let li = 0; li < a.length; li++) {
    const p = a[li], q = b[li], len = p.length;
    for (let i = 0; i < len; i++) {
      const j = (i + 1) % len;
      x0[m] = p[i].x + t * (q[i].x - p[i].x); y0[m] = p[i].y + t * (q[i].y - p[i].y);
      x1[m] = p[j].x + t * (q[j].x - p[j].x); y1[m] = p[j].y + t * (q[j].y - p[j].y);
      m++;
    }
  }
  if (!s.filled) {
    m = 0;
    for (let li = 0; li < a.length; li++) for (let i = 0, len = a[li].length; i < len; i++) { loop[m] = li; at[m] = i; size[m] = len; m++; }
    s.filled = true;
  }
  for (let i = 0; i < n; i++) { lox[i] = Math.min(x0[i], x1[i]); hix[i] = Math.max(x0[i], x1[i]); loy[i] = Math.min(y0[i], y1[i]); hiy[i] = Math.max(y0[i], y1[i]); }
  const before = (/** @type {number} */ i, /** @type {number} */ j) => lox[i] < lox[j] || (lox[i] === lox[j] && i < j);
  let order;
  if (was?.last && was.last.length === n) {
    order = was.last;
    for (let k = 1; k < n; k++) {
      const v = order[k];
      let h = k - 1;
      for (; h >= 0 && before(v, order[h]); h--) order[h + 1] = order[h];
      order[h + 1] = v;
    }
  } else {
    order = new Uint32Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    order.sort((i, j) => lox[i] - lox[j] || i - j);
  }
  if (was) was.last = order;
  // The boxes again in sweep order, side by side, so the inner loop reads them in turn; the pairs are the same, in the
  // same order, so the same crossing is found first (#737).
  for (let o = 0; o < n; o++) { const i = order[o]; box[4 * o] = lox[i]; box[4 * o + 1] = hix[i]; box[4 * o + 2] = loy[i]; box[4 * o + 3] = hiy[i]; }
  for (let oi = 0; oi < n; oi++) {
    const hx = box[4 * oi + 1], ly = box[4 * oi + 2], hy = box[4 * oi + 3];
    for (let oj = oi + 1; oj < n; oj++) {
      if (box[4 * oj] > hx) break;
      if (hy < box[4 * oj + 2] || box[4 * oj + 3] < ly) continue;
      const i = order[oi], j = order[oj];
      if (loop[i] === loop[j] && (at[j] === (at[i] + 1) % size[i] || at[i] === (at[j] + 1) % size[i])) continue;
      if (sideOf(x0[i], y0[i], x1[i], y1[i], x0[j], y0[j]) * sideOf(x0[i], y0[i], x1[i], y1[i], x1[j], y1[j]) < 0 && sideOf(x0[j], y0[j], x1[j], y1[j], x0[i], y0[i]) * sideOf(x0[j], y0[j], x1[j], y1[j], x1[i], y1[i]) < 0) return { x: x0[i], y: y0[i] };
    }
  }
  return null;
}

/**
 * A point where a contour crosses itself or another, or null: the blend's sweep at no way along, which gives each point
 * exactly. A shared end is never a crossing (segmentsCross asks for a strict change of side), so skipping the
 * segments that follow each other in a loop is only quicker.
 * @param {P[][]} loops
 */
const foldsAt = (/** @type {P[][]} */ loops) => foldsBetween(loops, loops, 0);

/**
 * The fold sweep's arrays for one count of segments, kept from place to place between one pair of masters (#737).
 * @typedef {{ n: number, x0: Float64Array, y0: Float64Array, x1: Float64Array, y1: Float64Array, lox: Float64Array, hix: Float64Array, loy: Float64Array, hiy: Float64Array, box: Float64Array, loop: Int32Array, at: Int32Array, size: Int32Array, filled: boolean }} Sweep
 */
