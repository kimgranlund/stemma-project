// What an accept that ran its steps again warns of (#1040): what the proposal did not show, glyph by glyph.

import { checkCompatibility } from '../core/checks.js';
import { glyphIdOf } from '../core/ids.js';
import { nameList } from './unseen.js';

const text = (/** @type {any} */ w) => `${w.code}: ${w.message}`;

/**
 * Each warning with the glyph it is of, since two glyphs can have one text: by the glyph's id, and none for one the edit makes, as that gets another each time.
 * @param {any} font the font the steps ran on @param {any[]} warnings @returns {string[]}
 */
export const warningKeys = (font, warnings) => warnings.map((w) => `${(w.glyph && glyphIdOf(font, w.glyph)) ?? ''}|${text(w)}`);

/**
 * The warnings an accept gives, as edit gives its own: masters that do not match are looked for in the result, not between the steps.
 * One whose text does not begin with its glyph's name says the glyph, since the proposal may have shown the same text for another.
 * @param {(warnings: any[]) => any[]} summarize @param {any} p @param {any} font the font the steps ran on
 * @param {any[]} said what the steps warned of @param {Record<string, any>} changes the glyphs that landed @param {(name: string) => boolean} takes whether a glyph is part of what was accepted
 * @returns {string[]}
 */
export function acceptWarnings(summarize, p, font, said, changes, takes) {
  const all = [
    ...said.filter((w) => w.code !== 'incompatible' && (!w.glyph || takes(w.glyph))),
    ...Object.entries(changes).flatMap(([glyph, g]) => (g ? checkCompatibility(g.layers).filter((w) => w.code === 'incompatible').map((w) => ({ ...w, glyph })) : [])),
  ];
  const shown = new Set(p.warned), keys = warningKeys(font, all), fresh = all.filter((_, i) => !shown.has(keys[i]));
  return summarize(fresh).map((w) => {
    const of = [...new Set(fresh.filter((x) => x.glyph && text(x) === text(w) && !x.message.startsWith(`${x.glyph} `)).map((x) => x.glyph))];
    return `${text(w)}${of.length ? ` (${nameList(of, 3)})` : ''}`;
  });
}

/** The sentence that tells the agent of them; empty when there are none. @param {{ warnings?: string[] } | null | undefined} result */
export const warnedText = (result) => (result?.warnings?.length ? ` New warnings, as it ran again on the font as it is now: ${result.warnings.join('; ')}` : '');
