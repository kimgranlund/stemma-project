// Numbers a file holds that a font cannot: 1e999 (JavaScript reads it as Infinity), "nan" or any text that is no number.
// The readers put the value a missing one has in its place, or leave the entry out, and say so with these words, so
// none gets into the font and one bad number does not keep the rest of the font shut (docs/design/stemma-project-folder.md).
//
// Exports: soundEntries, unreadableText, unreadableProblem.

import { validate } from '../core/schema.js';

/**
 * A number that could not be read: what it is, as the file has it, and what the reader put there (undefined: nothing, it was left out).
 * @typedef {{ what: string, value: string, used?: number }} Unreadable
 */

/**
 * A record without the entries that hold a number that is not finite, at any depth; the same record when there are none.
 * @template {Record<string, any>} T
 * @param {T} record @param {(key: string, value: string) => void} leftOut told each key left out and the number it held
 * @returns {T}
 */
export function soundEntries(record, leftOut) {
  if (!validate(null, record).length) return record;
  return /** @type {T} */ (Object.fromEntries(Object.entries(record).filter(([k, v]) => {
    const bad = firstNotFinite(v);
    if (bad !== undefined) leftOut(k, String(bad));
    return bad === undefined;
  })));
}

/** The first number in a value that is not finite, or undefined when every one is. @param {any} v @returns {number | undefined} */
function firstNotFinite(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? undefined : v;
  return v && typeof v === 'object' ? Object.values(v).map(firstNotFinite).find((x) => x !== undefined) : undefined;
}

/** @param {Unreadable[]} list */
export function unreadableText(list) {
  const some = list.slice(0, 3).map(({ what, value }) => `${what} (${value === '' ? 'empty' : value})`).join(', ');
  return list.length > 3 ? `${some} and ${list.length - 3} more` : some;
}

/**
 * The opening report's entry for a glyph's unreadable numbers in one layer.
 * @param {string} glyph @param {string} where the layer, such as its master's name @param {Unreadable[]} list
 */
export function unreadableProblem(glyph, where, list) {
  const some = list.slice(0, 3).map(({ what, value, used }) => `${what} was ${value === '' ? 'empty' : value} and ${used === undefined ? 'was left out' : `is now ${used}`}`).join('; ');
  return {
    glyph, problem: `in ${where} had ${list.length === 1 ? 'a number' : 'numbers'} that cannot be read: ${some}${list.length > 3 ? `; and ${list.length - 3} more` : ''}. Set ${list.length === 1 ? 'it' : 'them'} again in ${glyph}`,
    fix: `Look at ${glyph} in ${where} and set the values named; the next save writes them.`, altered: true,
  };
}
