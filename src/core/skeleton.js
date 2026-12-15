// A glyph's stored skeleton: the skeleton `draw` built it from, kept so a change to the system spec
// can draw it again (docs/design/glyph-creation.md, decision of 15 December 2026).
//
//   glyph.skeleton = { skeleton, drawn }   glif lib com.stemma.skeleton, in the default master's glif
//     skeleton   the skeleton as draw took it (src/draw/skeletons.js): { case, width, sides, strokes }
//     drawn      per master id, a short hash of the outline the skeleton gave, so a later reader can
//                tell a glyph that is still as drawn from one edited by hand since
//
// The hash reads paths (point kinds, node types and coordinates) and components (base and transform). Coordinates
// go on the font's rounding grid first, as a commit puts them, and x is read from the outline's left
// edge, so spacing the glyph again does not count as an edit of its drawing.

import { textHash } from './digest.js';
import { settingsOf } from './model.js';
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
  const snap = (/** @type {number} */ v) => (rounding.enabled ? Math.round(v / rounding.grid) * rounding.grid : Math.round(v * 1000) / 1000);
  const xs = layer.paths.flatMap((p) => p.points.map((n) => snap(n.x)));
  const left = xs.length ? Math.min(...xs) : 0;
  const paths = layer.paths.map((p) => [p.closed ? 1 : 0, ...p.points.map((n) => `${n.kind[0]}${n.nodeType ?? ''}:${snap(n.x) - left},${snap(n.y)}`)].join(' '));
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
