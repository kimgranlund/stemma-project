// What an accept that ran its steps again warns of (#1040): what the proposal did not show, glyph by glyph.

import { checkCompatibility } from '../core/checks.js';
import { glyphIdOf, glyphNameOf } from '../core/ids.js';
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
 * The warnings an accept gives, as edit gives its own: masters that do not match are looked for in the result, not between the steps.
 * One whose text does not begin with its glyph's name says the glyph, since the proposal may have shown the same text for another.
 * @param {(warnings: any[]) => any[]} summarize @param {any} p @param {any} font the font the steps ran on
 * @param {any[]} said what the steps warned of @param {Record<string, any>} changes the glyphs that landed @param {(name: string) => boolean} takes whether a glyph is part of what was accepted
 * @param {{ renamed: Record<string, string> }[]} moves the names the steps gave, in order
 * @returns {string[]}
 */
export function acceptWarnings(summarize, p, font, said, changes, takes, moves) {
  const all = [
    ...said.filter((w) => w.code !== 'incompatible' && (!w.glyph || takes(w.glyph))),
    ...Object.entries(changes).flatMap(([glyph, g]) => (g ? checkCompatibility(g.layers).filter((w) => w.code === 'incompatible').map((w) => ({ ...w, glyph })) : [])),
  ];
  const shown = new Set(p.warned), keys = warningKeys(font, changes, all), fresh = all.filter((_, i) => !shown.has(keys[i]));
  // The name each glyph has now. None for a name the edit used on the way, or took from one glyph and gave to another: it could be either's.
  const given = new Set(moves.flatMap(({ renamed }) => Object.values(renamed))), reused = new Set(moves.flatMap(({ renamed }) => Object.keys(renamed)).filter((n) => given.has(n)));
  const landed = new Map(Object.entries(changes).flatMap(([name, g]) => (g ? [[g.id, name]] : [])));
  /** @type {Map<string, Set<string>>} */
  const of = new Map();
  for (const w of fresh) {
    const was = w.glyph && glyphIdOf(font, w.glyph), now = changes[w.glyph]?.id;
    const name = w.code === 'incompatible' ? w.glyph : reused.has(w.glyph) || (now && was && was !== now) ? null : now ? w.glyph : landed.get(was);
    if (name && !w.message.startsWith(`${w.glyph} `)) of.set(text(w), (of.get(text(w)) ?? new Set()).add(name));
  }
  return summarize(fresh).map((w) => { const names = of.get(text(w)); return `${text(w)}${names ? ` (${nameList([...names], 3)})` : ''}`; });
}

/** The sentence that tells the agent of them; empty when there are none. @param {{ warnings?: string[] } | null | undefined} result */
export const warnedText = (result) => (result?.warnings?.length ? ` New warnings, as it ran again on the font as it is now: ${result.warnings.join('; ')}` : '');
