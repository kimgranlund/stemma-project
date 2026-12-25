// What of a font's files cannot be read, in words, and what a CI run refuses to export. Mostly numbers that a font cannot hold: 1e999 (JavaScript reads it as Infinity), "nan" or any text that is no number.
// The readers put the value a missing one has in its place, or leave the entry out, and say so with these words, so
// none gets into the font and one bad number does not keep the rest of the font shut (docs/design/stemma-project-folder.md).
//
// Exports: soundEntries, textOfNumber, hexCodePoint, unreadableText, unreadableProblem, refuseDamage.

import { UnreadNumber } from '../formats/plist.js';
import { DESIGNSPACE_LIB_KEY } from '../core/designspace.js';
import { problemLine } from './openingReport.js';

/** @typedef {import('./openingReport.js').OpeningProblem} OpeningProblem */

/**
 * A number that could not be read: what it is and its value in words, what the reader put there (undefined: nothing, it was
 * left out), and its place: where in the file, the text there, and the kind and id of the element it is on.
 * @typedef {{ what: string, value: string, used?: number, at: string[], was?: string, on?: 'point' | 'anchor' | 'component', id?: string }} Unreadable
 */

/**
 * A record without the entries that hold a number that is not finite, at any depth; the same record when there are none.
 * @template {Record<string, any>} T
 * @param {T} record @param {(key: string, value: string, was: string) => void} leftOut told each key left out, the number it held in words, and its text in the file, when it was read with keepText
 * @returns {T}
 */
export function soundEntries(record, leftOut) {
  if (firstNotFinite(record) === undefined) return record;
  return /** @type {T} */ (Object.fromEntries(Object.entries(record).filter(([k, v]) => {
    const bad = firstNotFinite(v);
    if (bad !== undefined) leftOut(k, String(bad), textOfNumber(bad));
    return bad === undefined;
  })));
}

/** A number's text as the file has it, where the reader kept it. @param {number | UnreadNumber} v */
export const textOfNumber = (v) => (v instanceof UnreadNumber ? v.text : String(v));

/** The first number in a value that is not finite, or undefined when every one is. @param {any} v @returns {number | UnreadNumber | undefined} */
function firstNotFinite(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? undefined : v;
  if (v instanceof UnreadNumber) return v;
  return v && typeof v === 'object' ? Object.values(v).map(firstNotFinite).find((x) => x !== undefined) : undefined;
}

/**
 * A code point written in hexadecimal, or null when the text is not one: 00G1, or past U+10FFFF, which no text can hold.
 * A prefix is no part of the .glif format, but 0x0041 was always read, so it still is.
 * @param {string | undefined} text
 */
export function hexCodePoint(text) {
  const m = /^\+?(?:0x)?([0-9a-f]+)$/i.exec(text?.trim() ?? '');
  const cp = m ? parseInt(m[1], 16) : NaN;
  return cp <= 0x10ffff ? cp : null;
}

/** @param {Unreadable[]} list */
export function unreadableText(list) {
  const some = list.slice(0, 3).map(({ what, value }) => `${what} (${value === '' ? 'empty' : value})`).join(', ');
  return list.length > 3 ? `${some} and ${list.length - 3} more` : some;
}

/**
 * The opening report's entry for a glyph's unreadable numbers in one layer.
 * @param {string} glyph @param {string} where the layer, such as its master's name @param {Unreadable[]} list
 * @param {string} file the .glif @param {string} [master] its id
 * @returns {import('./openingReport.js').OpeningProblem}
 */
export function unreadableProblem(glyph, where, list, file, master) {
  const each = list.map(({ what, value, used }) => `${what} was ${value === '' ? 'empty' : value} and ${used === undefined ? 'was left out' : `is now ${used}`}`), some = each.slice(0, 3).join('; ');
  return {
    ...(list.length > 3 ? { more: each.slice(3).join('; ') } : {}), glyph, problem: `in ${where} had ${list.length === 1 ? 'a number' : 'numbers'} that cannot be read: ${some}${list.length > 3 ? `; and ${list.length - 3} more` : ''}. Set ${list.length === 1 ? 'it' : 'them'} again in ${glyph}`,
    fix: `Look at ${glyph} in ${where} and set the values named; the next save writes them.`, altered: true,
    places: list.map(({ at, was, used, on, id }) => {
      /** @type {import('../core/problemIds.js').ProblemPlace} */
      const place = { kind: 'unread', file, at, was, used, glyph, master };
      if (on) place[on] = id;
      return place;
    }),
  };
}

/** How many lines a refusal gives before it only counts the rest. */
const NAMED = 5;

/** Problems of an open that make an export of the font another one than its files describe. @type {import('../core/problemIds.js').ProblemKind[]} */
const DAMAGE = ['unread', 'missing', 'units-differ'];

/** Whether a problem of an open is damage to the font's files. One about the default master a save named is about a name, whatever it did to the axes. @param {OpeningProblem} p */
const isDamage = ({ places = [] }) => places.some((x) => DAMAGE.includes(x.kind)) && !places.some(({ at }) => at[0] === 'lib' && at[1] === DESIGNSPACE_LIB_KEY && at[2] === 'defaultMaster');

/**
 * Refuse a CI run's export of a font whose files are damaged: a number that is none, a value or a plist of the wrong type, a listed glyph file that is missing, masters
 * of different units per em. Whatever became of it (docs/design/cli-ideas.md, 23 and 25 December 2026, #937, #1006). some: the export was asked for some fonts by name, so an instance whose place is kept as written is none of them.
 * @param {string} format @param {OpeningProblem[]} problems what the open of the files it is built from says @param {{ some?: boolean }} [opts]
 */
export function refuseDamage(format, problems, { some = false } = {}) {
  const lines = problems.filter((p) => isDamage(p) && !(some && !p.altered && p.places?.[0].at[0] === 'instances')).map((p) => (p.more ? `${problemLine(p)}. The others: ${p.more}` : problemLine(p)));
  if (!lines.length) return;
  const rest = lines.length - NAMED;
  throw new Error(`export ${format}: the font's files are damaged, and CI fails an export of such a font, so nothing was written. ${lines.slice(0, NAMED).join('. ')}.${rest > 0 ? ` And ${rest} more, which opening the font lists.` : ''} Mend ${lines.length === 1 ? 'it' : 'them'} in the file, in Stemma, or with the stemma binary without --ci, and commit the result.`);
}
