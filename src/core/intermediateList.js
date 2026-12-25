// Which glyphs draw at which intermediate layers, and what a restore was planned over (#1032, docs/design/stemma-project-folder.md).
// An id such as i1 is given again after its layer is deleted, so a restore that waits says which layers there were when it was made
// (over), and is refused when they are others by the time it lands.
//
//   sameLoc(axes, a, b)          two design locations are one place, an axis left out being at its default
//   intermediatesThere(font)     over: [{ id, name, master, location, glyphs: [glyph ids] }]
//   intermediatesChanged(font, over)  what is another than over says, in words, or null
//   restoreOverChanged(font, steps)   the same for a list of steps

import { designAxesOf } from './designspace.js';

/** @typedef {{ id: string, name?: string, master?: string, location?: Record<string, number>, glyphs: string[] }} IntermediateThere glyphs: by id */

const near = (/** @type {number} */ a, /** @type {number} */ b) => a === b || Math.abs(a - b) < 1e-6;
/** @param {any[]} axes @param {any} a @param {any} b */
export const sameLoc = (axes, a, b) => axes.every((x) => near(a?.[x.tag] ?? x.default, b?.[x.tag] ?? x.default));

/** Names for a sentence: three and a count. @param {string[]} names */
export const firstNames = (names) => (names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? '');

/** The intermediate layers of a font with the glyphs that draw there. One a glyph holds and the list lacks is there too, with no place. @param {any} font @returns {IntermediateThere[]} */
export function intermediatesThere(font) {
  /** @type {Map<string, IntermediateThere>} */
  const out = new Map((font.designspace?.intermediates ?? []).map((/** @type {any} */ { id, name, master, location }) => [id, { id, name, master, location, glyphs: [] }]));
  for (const [name, g] of /** @type {[string, any][]} */ (Object.entries(font.glyphs))) for (const [iid, l] of /** @type {[string, any][]} */ (Object.entries(g.intermediates ?? {}))) {
    if (!out.has(iid)) out.set(iid, { id: iid, master: l.masterId, glyphs: [] });
    out.get(iid)?.glyphs.push(g.id ?? name);
  }
  for (const im of out.values()) im.glyphs.sort();
  return [...out.values()];
}

/** @param {any} font @param {IntermediateThere[]} over @returns {string | null} */
export function intermediatesChanged(font, over) {
  const axes = designAxesOf(font), now = new Map(intermediatesThere(font).map((x) => [x.id, x])), was = new Map(over.map((x) => [x.id, x]));
  const changed = [...new Set([...was.keys(), ...now.keys()])].filter((id) => {
    const a = was.get(id), b = now.get(id);
    return !a || !b || a.master !== b.master || !a.location !== !b.location || !sameLoc(axes, a.location, b.location) || a.glyphs.join('\n') !== b.glyphs.join('\n');
  });
  if (!changed.length) return null;
  const say = (/** @type {string} */ id) => { const x = /** @type {IntermediateThere} */ (now.get(id) ?? was.get(id)); return `${font.masters.find((/** @type {any} */ m) => m.id === x.master)?.name ?? x.master} ${x.name ?? id}`; };
  return `the intermediate layers changed since this restore was made (${firstNames(changed.map(say))})`;
}

/** @param {any} font @param {readonly any[]} steps @returns {string | null} */
export function restoreOverChanged(font, steps) {
  const over = steps.find((st) => (st.op === 'restoreProject' || st.op === 'restoreGlyphs') && Array.isArray(st.args?.over))?.args.over;
  return over ? intermediatesChanged(font, over) : null;
}
