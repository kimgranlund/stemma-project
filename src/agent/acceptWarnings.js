// What an accept that ran its steps again warns of (#1040): what the proposal did not show, glyph by glyph.

import { checkCompatibility } from '../core/checks.js';
import { glyphNameOf } from '../core/ids.js';
import { nameList } from './unseen.js';

const text = (/** @type {any} */ w) => `${w.code}: ${w.message}`;

/**
 * Each warning with the glyph it is of, since two glyphs can have one text: by the glyph's id, or by its name where the edit makes it, as that gets
 * another id each time, and by a name it leaves.
 * @param {any} font the font the steps ran on @param {Record<string, any>} after the glyphs they left @param {any[]} warnings @returns {string[]}
 */
export const warningKeys = (font, after, warnings) => warnings.map((w) => {
  const id = after[w.glyph]?.id;
  return `${glyphNameOf(font, id) ? id : w.glyph ?? ''}|${text(w)}`;
});

/**
 * The warnings once each, and one whose text does not begin with its glyph's name says the glyphs, since two can have one text.
 * A step on the font can make, rename, delete or replace a glyph, so in an edit with one a step's warning could name what is another glyph by now:
 * it names none. A mismatch is read from the result.
 * @param {(warnings: any[]) => any[]} summarize @param {any[]} warnings @param {boolean} hasFontOps @returns {any[]}
 */
export function namedWarnings(summarize, warnings, hasFontOps) {
  /** @type {Map<string, Set<string>>} */
  const of = new Map();
  for (const w of warnings) if (w.glyph && (w.code === 'incompatible' || !hasFontOps) && !w.message.startsWith(`${w.glyph} `)) of.set(text(w), (of.get(text(w)) ?? new Set()).add(w.glyph));
  return summarize(warnings).map((w) => { const names = of.get(text(w)); return names ? { ...w, message: `${w.message} (${nameList([...names], 3)})` } : w; });
}

/**
 * The warnings an accept gives, as edit gives its own: masters that do not match are looked for in the result, not between the steps.
 * @param {(warnings: any[]) => any[]} summarize @param {any} p @param {any} font the font the steps ran on
 * @param {any[]} said what the steps warned of @param {Record<string, any>} changes the glyphs that landed @param {(name: string) => boolean} takes whether a glyph is part of what was accepted
 * @returns {string[]}
 */
export function acceptWarnings(summarize, p, font, said, changes, takes) {
  const all = [
    ...said.filter((w) => w.code !== 'incompatible' && (!w.glyph || takes(w.glyph))),
    ...Object.entries(changes).flatMap(([glyph, g]) => (g ? checkCompatibility(g.layers).filter((w) => w.code === 'incompatible').map((w) => ({ ...w, glyph })) : [])),
  ];
  const shown = new Set(p.warned), keys = warningKeys(font, changes, all), fresh = all.filter((_, i) => !shown.has(keys[i]));
  return namedWarnings(summarize, fresh, p.hasFontOps).map(text);
}

/** The sentence that tells the agent of them; empty when there are none. @param {{ warnings?: string[] } | null | undefined} result */
export const warnedText = (result) => (result?.warnings?.length ? ` New warnings, as it ran again on the font as it is now: ${result.warnings.join('; ')}` : '');
