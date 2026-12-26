// A glyph's stored skeleton: the skeleton `draw` built it from, kept so a change to the system spec
// can draw it again (docs/design/glyph-creation.md, decision of 15 December 2026).
//
//   glyph.skeleton = { skeleton, values, drawn, system, copied }   glif lib com.stemma.skeleton, in the default master's glif
//     skeleton   the skeleton as draw took it (src/draw/skeletons.js): { case, width, sides, strokes }
//     values     per master id, the case's values draw used ({ stem: 40, factor: 1.2, ... }), so a redraw
//                draws with them and only the system spec changes them: it never measures letters that
//                were themselves redrawn, which made redraws depend on their order and drift
//     drawn      per master id, a short hash of the outline the skeleton gave, so a later reader can
//                tell a glyph that is still as drawn from one edited by hand since; empty when the skeleton
//                was given without drawing the glyph from it (setSkeleton), which counts as edited
//     system     the font-wide values of the system spec the outline was drawn with, { curve, terminal }, each only where the spec
//                set it: {} is the defaults; none is a record from before 26 December 2026
//     copied     the ids of the masters added since as a copy of another: their values and hash are that master's, which are
//                true of the copy too. draw and a redraw write a record without it
//
// The hash reads paths (point kinds, node types and coordinates) and components (base and transform). Coordinates
// go on the font's rounding grid first, as a commit puts them, and x is read from the outline's left
// edge, so spacing the glyph again does not count as an edit of its drawing. A master that has a layer
// but no hash (one added since the glyph was drawn, blended or empty) counts as edited: nobody can say it is as drawn.

import { textHash } from './digest.js';
import { settingsOf, roundLayer } from './model.js';
/** @import { Font, Glyph, Layer } from './types.js' */

/**
 * Why a value cannot be stored as a skeleton, or null. Only the shape the store needs is checked here;
 * draw checks the rest (its expressions) when it compiles one.
 * @param {any} sk
 * @returns {string | null}
 */
export function skeletonShapeProblem(sk) {
  if (!sk || typeof sk !== 'object' || Array.isArray(sk)) return 'a skeleton is an object: { case, width, sides, strokes }';
  if (!['upper', 'lower'].includes(sk.case)) return 'skeleton.case must be "upper" or "lower"';
  if (!Array.isArray(sk.strokes) || !sk.strokes.length) return 'skeleton.strokes must list at least one stroke';
  if (!Array.isArray(sk.sides) || sk.sides.length !== 2) return 'skeleton.sides must be [left, right]';
  // A glif lib is a property list, which has no null.
  if (holdsNull(sk)) return 'a skeleton holds no null (a glyph lib cannot store one): leave the key out';
  return null;
}

/** @param {unknown} v @returns {boolean} */
function holdsNull(v) {
  if (v === null) return true;
  return typeof v === 'object' && Object.values(/** @type {object} */ (v)).some(holdsNull);
}

/**
 * The outline hash of one layer, as the skeleton record keeps it.
 * @param {Layer} layer
 * @param {Font} font
 * @returns {string}
 */
function outlineHash(layer, font) {
  const { rounding } = settingsOf(font).font;
  // setSkeleton reads the outline before the commit rounds it, and a commit also keeps a handle level or plumb with its node.
  if (rounding.enabled) layer = roundLayer(layer, rounding.grid);
  const xs = layer.paths.flatMap((p) => p.points.map((n) => n.x));
  /** @type {(v: number) => number} */
  let q;
  /** @type {number} */
  let left;
  if (rounding.enabled) {
    // A committed point and the left edge are both on the grid; their difference is read in grid steps,
    // whole numbers, since a grid such as 0.1 times a step is not exact in floating point.
    const g = rounding.grid;
    q = (v) => Math.round(v / g);
    left = xs.length ? q(Math.min(...xs)) : 0;
  } else {
    // Off the grid, the offset from the left edge is taken in full precision, so a translation cancels,
    // and then read to the whole unit, so the six decimals a glif keeps (formats/xml.js) cannot change
    // it. The cut sits 0.318 of a unit off the half, where drawn geometry rarely lands (a stem/2 often
    // ends in .5): reading to a thousandth flipped about one diagonal letter in ten on a fractional
    // respacing. The price: a point on a whole unit can move up to 0.82 down or left, or 0.18 up or right,
    // unseen.
    q = (v) => Math.round(v + 0.318);
    left = xs.length ? Math.min(...xs) : 0;
  }
  const paths = layer.paths.map((p) => [p.closed ? 1 : 0, ...p.points.map((n) => `${n.kind[0]}${n.nodeType ?? ''}:${rounding.enabled ? q(n.x) - left : q(n.x - left)},${q(n.y)}`)].join(' '));
  const comps = (layer.components ?? []).map((c) => `${c.base}:${c.transform.join(',')}`);
  return /** @type {string} */ (textHash([...paths, '|', ...comps].join('\n')));
}

/**
 * The outline hash of every master's layer of a glyph, by master id.
 * @param {Glyph} glyph
 * @param {Font} font
 * @returns {Record<string, string>}
 */
export function drawnOutlines(glyph, font) {
  return Object.fromEntries(font.masters.filter((m) => glyph.layers[m.id]).map((m) => [m.id, outlineHash(glyph.layers[m.id], font)]));
}

/**
 * Why a value cannot be stored as the values a glyph was drawn with, or null: by master id, names to
 * finite numbers.
 * @param {unknown} values
 * @returns {string | null}
 */
export function heldValuesProblem(values) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) return 'values is an object by master id: { "m-light": { "stem": 40 } }';
  for (const [mid, v] of Object.entries(values)) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return `values.${mid} is an object of names to numbers, such as { "stem": 40 }`;
    for (const [k, x] of Object.entries(v)) if (!Number.isFinite(x)) return `values.${mid}.${k} is a number in font units; got ${JSON.stringify(x)}`;
  }
  return null;
}

/**
 * Why a value cannot be stored as the font-wide values a glyph was drawn with, or null.
 * @param {any} system
 * @returns {string | null}
 */
export function drawnSystemProblem(system) {
  if (!system || typeof system !== 'object' || Array.isArray(system)) return 'system is an object: { "curve": 0.6, "terminal": "round" }, or {} for the defaults';
  if (system.curve !== undefined && !Number.isFinite(system.curve)) return `system.curve is a number; got ${JSON.stringify(system.curve)}`;
  if (system.terminal !== undefined && typeof system.terminal !== 'string') return `system.terminal is a word; got ${JSON.stringify(system.terminal)}`;
  return null;
}

/** The masters of a record that are copies. @param {any} rec @returns {string[]} */
export const copiedMasters = (rec) => (Array.isArray(rec?.copied) ? rec.copied : []);

/**
 * A record without what it holds of one master.
 * @param {any} rec @param {string} id
 */
export function recordWithout(rec, id) {
  if (!rec.values?.[id] && !rec.drawn?.[id] && !copiedMasters(rec).includes(id)) return rec;
  const { copied: _c, ...rest } = rec, copied = copiedMasters(rec).filter((m) => m !== id);
  const cut = (/** @type {any} */ by) => { const { [id]: _gone, ...kept } = by ?? {}; return kept; };
  return { ...rest, ...(rec.values ? { values: cut(rec.values) } : {}), drawn: cut(rec.drawn), ...(copied.length ? { copied } : {}) };
}

/**
 * A record for a font with a master added as a copy of another's layers: what it holds of the donor is true of the copy.
 * @param {any} rec @param {string} from the donor's id @param {string} id the new master's
 */
export function recordWithCopy(rec, from, id) {
  const without = recordWithout(rec, id), values = rec.values?.[from], drawn = rec.drawn?.[from];
  if (!values || !drawn) return without;
  return { ...without, values: { ...without.values, [id]: structuredClone(values) }, drawn: { ...without.drawn, [id]: drawn }, copied: [...copiedMasters(without), id] };
}

/** A record as it was written before 26 December 2026, for a script saved before then: nothing of a copy, and no system. @param {any} rec */
export function olderRecord(rec) {
  const { system: _s, ...cut } = copiedMasters(rec).reduce(recordWithout, rec);
  return cut;
}

/**
 * The masters whose outline changed since the glyph was drawn from its stored skeleton, by name: []
 * when it is still as drawn, null when it has no stored skeleton. A master with a layer and no hash
 * (added since) counts as changed.
 * @param {Glyph | undefined} glyph
 * @param {Font} font
 * @returns {string[] | null}
 */
export function editedSinceDrawn(glyph, font) {
  const rec = glyph?.skeleton;
  if (!glyph || !rec?.skeleton) return null;
  const drawn = rec.drawn ?? {};
  return font.masters.filter((m) => glyph.layers[m.id] && outlineHash(glyph.layers[m.id], font) !== drawn[m.id]).map((m) => m.name);
}

/**
 * A copy of a skeleton without its null fields: draw reads a null as a field left out, and a glyph
 * lib (a property list) cannot store one.
 * @param {unknown} v
 * @returns {any}
 */
export function withoutNulls(v) {
  if (Array.isArray(v)) return v.map(withoutNulls);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, withoutNulls(x)]));
  return v;
}
