// What a UFO's plists hold where the format has another type: a list for a dictionary, a text for a number. Read by index
// or letter by letter, such a value became entries nobody wrote, and a save wrote them down (#935). The readers leave it
// out and the open says so with the words here (docs/design/stemma-project-folder.md, 23 December 2026).
//
// Exports: isDict, isList, isText, isNumber, isFileName (what a value is), kindOf (that in words), rightTypes,
// dictAtTop, filesListed (contents.plist), layersListed (layercontents.plist), textOfValue, saidOfWrong, placeOfWrong, wrongTypeProblem.

import { UnreadNumber, markOf, num, toPlistLines } from '../formats/plist.js';
import { textOfNumber } from './unreadable.js';

/** A value of the wrong type. at: where in the file, empty for all of it; called: that place in the line, when its steps do not say it; wanted: what belongs there. @typedef {{ at: string[], called?: string, value: any, wanted: string }} WrongType */

/** Whether a plist value is a dictionary, and not the object a date, data or a real is read as. @param {any} v */
export const isDict = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof UnreadNumber) && !markOf(v);
export const isList = Array.isArray;
export const isText = (/** @type {any} */ v) => typeof v === 'string';
export const isNumber = (/** @type {any} */ v) => typeof num(v) === 'number' || v instanceof UnreadNumber;
/** With no text at all a path would be the folder's own. @param {any} v */
export const isFileName = (v) => isText(v) && v.trim() !== '';

/** What a plist value is, in words. @param {any} v @returns {string} */
export function kindOf(v) {
  if (v == null) return 'nothing';
  if (isText(v)) return v.trim() ? 'a text' : 'an empty text';
  if (isList(v)) return v.length ? 'a list' : 'an empty list';
  if (isDict(v)) return 'a dictionary';
  if (isNumber(v)) return 'a number';
  if (typeof v === 'boolean') return String(v);
  return markOf(v) === '$date' ? 'a date' : 'data';
}

/** A plist value of the wrong type as a place keeps it: the file's text, or a list's or dictionary's XML as Stemma writes it. @param {any} v @returns {string} */
export const textOfValue = (v) => (isText(v) ? v : isList(v) || isDict(v) ? toPlistLines(v).join('\n') : v?.$date ?? v?.$data ?? textOfNumber(num(v)));

/**
 * A record without the entries of the wrong type; the same record when there are none.
 * @param {Record<string, any>} record @param {(key: string) => { is: (v: any) => boolean, wanted: string } | undefined} typeOf undefined for a key of any type
 * @param {WrongType[]} wrong gets each entry left out @param {string[]} [at] what the keys are under
 * @returns {Record<string, any>}
 */
export function rightTypes(record, typeOf, wrong, at = []) {
  const before = wrong.length;
  for (const [key, value] of Object.entries(record)) {
    const type = typeOf(key);
    if (type && !type.is(value)) wrong.push({ at: [...at, key], value, wanted: type.wanted });
  }
  if (wrong.length === before) return record;
  const out = new Set(wrong.slice(before).map((w) => w.at[at.length]));
  return Object.fromEntries(Object.entries(record).filter(([key]) => !out.has(key)));
}

/** The dictionary at the top of a plist, empty when something else is there. @param {any} value @param {WrongType[]} wrong @returns {Record<string, any>} */
export function dictAtTop(value, wrong) {
  if (isDict(value)) return value;
  wrong.push({ at: [], value, wanted: 'a dictionary' });
  return {};
}

const FILE = { is: isFileName, wanted: 'a file name' };

/** What a contents.plist lists: glyph name -> file name. @param {any} value @param {WrongType[]} [wrong] @returns {Record<string, string>} */
export const filesListed = (value, wrong = []) => rightTypes(dictAtTop(value, wrong), () => FILE, wrong);

/**
 * The layers a layercontents.plist lists, [name, folder] each. One that cannot be read lists the default layer alone, as
 * a UFO without the file has it. A row that cannot be read is left out: which layer is the drawing is settled after (ufoLayers.js).
 * @param {any} value @param {WrongType[]} [wrong] @returns {string[][]}
 */
export function layersListed(value, wrong = []) {
  if (!isList(value) || !value.length) { wrong.push({ at: [], value, wanted: 'a list of layers' }); return [['public.default', 'glyphs']]; }
  return value.filter((row, i) => {
    const right = isList(row) && isText(row[0]) && isFileName(row[1]);
    if (!right) wrong.push({ at: ['place', String(i + 1)], called: `place ${i + 1}`, value: row, wanted: 'a name and a folder' });
    return right;
  });
}

/**
 * Whether a value's place can keep its text: the first save compares that with the file's (itemsNoPlaceExplains), where an
 * empty list or dictionary has none and data has line breaks that reading takes out. All of a file has none either: originals/ keeps it.
 * @param {any} v
 */
const hasOwnText = (v) => (isList(v) || isDict(v) ? Object.keys(v).length > 0 : !v?.$data);

/** How many entries a line names. */
const NAMED = 5;

/** What is of the wrong type, in words. more: those that the text only counts, for a reader with nowhere else to look them up. @param {WrongType[]} wrong @returns {{ text: string, more?: string }} */
export function saidOfWrong(wrong) {
  const each = wrong.map(({ at, called = at.length ? at.join(' with ') : 'it', value, wanted }) => `${called} is ${value instanceof UnreadNumber ? value : kindOf(value)}, not ${wanted}`);
  return wrong.length > NAMED ? { text: `${each.slice(0, NAMED).join('; ')}; and ${wrong.length - NAMED} more`, more: each.slice(NAMED).join('; ') } : { text: each.join('; ') };
}

/** Where a value of the wrong type is, for the record of an open. @param {string} file @param {WrongType} wrong @param {string[]} [under] the way to what at starts from @returns {import('../core/problemIds.js').ProblemPlace} */
export const placeOfWrong = (file, { at, value }, under = []) => ({ kind: 'unread', file, at: [...under, ...at], ...(at.length && hasOwnText(value) ? { was: textOfValue(value) } : {}) });

/**
 * The opening report's line for one plist: all of it, or its entries, of the wrong type.
 * @param {string} file @param {WrongType[]} wrong at least one @param {string} [master] its id
 * @returns {import('./openingReport.js').OpeningProblem}
 */
export function wrongTypeProblem(file, wrong, master) {
  const whole = wrong.find((w) => !w.at.length), one = wrong.length === 1, { text, more } = saidOfWrong(wrong);
  return {
    file,
    problem: whole
      ? `holds ${kindOf(whole.value)}, not ${whole.wanted}, so it was taken as empty. Mend the file and open the font again`
      : `has ${one ? 'an entry' : `${wrong.length} entries`} that cannot be read, so ${one ? 'it was' : 'they were'} left out: ${text}. Mend the file and open the font again`, ...(more && !whole ? { more } : {}),
    fix: `The next save writes the file without ${whole ? 'what is in it' : one ? 'that value' : 'those values'}.`, altered: true,
    places: wrong.map((w) => ({ ...placeOfWrong(file, w), master })),
  };
}
