// The places of a problem an open found or of what a save drops, and the id of each (docs/design/triage.md, "How a problem is named").
// An open makes places and no ids: hashing 131,070 of them has no place in it. An id is made when a
// problem is listed or recorded.
//
//   problemIds(places)       the id of each place, whole: x and 64 hexadecimal digits
//   shownProblemIds(ids)     each as a person sees it: x and the shortest beginning no other one has
//   findProblemIds(text, ids) the ids a person's text is the beginning of

import { digestOf } from './digest.js';

/**
 * What is wrong at a place. unread: a number, code point or lib entry that cannot be read; missing: a listed file is
 * not there; unlisted: a file no contents.plist lists; shared-file: one file listed for two glyphs; format: a format
 * Stemma does not read; units-differ: a master's units per em are not the font's; no-glyph-id; repeated-glyph-id;
 * masters-differ: a glyph's drawing does not match between masters; export-name: files that would share a name, or
 * a name no disk can hold; listed-twice: a setting under two keys; not-json; refused: a skill, proposal, reference or
 * pin the app would not take; left-out: what a Glyphs file, a compiled font or a designspace's source has and Stemma does not read; changed:
 * what it read another way; read-twice: the page and the store worker read a font differently; dropped: something of a
 * file that a save loses and none of the others explains (docs/design/originals.md), made by the save and not the open.
 * @typedef {'unread' | 'missing' | 'unlisted' | 'shared-file' | 'format' | 'units-differ' | 'no-glyph-id' | 'repeated-glyph-id' | 'masters-differ' | 'export-name' | 'listed-twice' | 'not-json' | 'refused' | 'left-out' | 'changed' | 'read-twice' | 'dropped'} ProblemKind
 */

/**
 * One place of a problem. The first four fields make its id; the ids of things in the font do not, since an open
 * can mint them.
 * @typedef {object} ProblemPlace
 * @property {ProblemKind} kind
 * @property {string} file from the project's root; for a font brought in from one file, that file's name
 * @property {string[]} at where in the file as it was read, part by part; empty when the whole file is meant
 * @property {string} [was] the text that was there; not set when there was none
 * @property {string | number} [used] what the font has instead; not set when it was left out
 * @property {string} [glyph] a stable id, as the rest are; a reader gives the name, and settlePlaces (src/store/places.js) puts the id
 * @property {string} [master]
 * @property {string} [point]
 * @property {string} [anchor]
 * @property {string} [component]
 */

/** One at a time, 131,070 digests took over a minute; all at once, they would all be in memory. */
const BATCH = 2000;

/**
 * The JSON of the four parts, so a separator inside a part cannot make two places one. The file's name in one Unicode
 * form, since one disk can list a name composed and another decomposed. @param {ProblemPlace} place
 */
const problemId = async ({ kind, file, at, was }) => `x${(await digestOf(new TextEncoder().encode(JSON.stringify([kind, file.normalize('NFC'), at, was ?? null])))).slice('sha256:'.length)}`;

/** The id of each place, in order. @param {ProblemPlace[]} places @returns {Promise<string[]>} */
export async function problemIds(places) {
  /** @type {string[]} */
  const ids = [];
  for (let i = 0; i < places.length; i += BATCH) for (const id of await Promise.all(places.slice(i, i + BATCH).map(problemId))) ids.push(id);
  return ids;
}

/** Fewest digits shown, so an id seldom grows when the list does. */
const SHOWN = 8;

/** Each id as it is shown in a list of these. @param {string[]} ids @returns {string[]} */
export function shownProblemIds(ids) {
  const sorted = [...new Set(ids)].sort();
  /** @param {string} a @param {string | undefined} b how many characters the two open with alike */
  const alike = (a, b) => { let n = 0; while (b !== undefined && n < a.length && a[n] === b[n]) n++; return n; };
  const shown = new Map(sorted.map((id, i) => [id, id.slice(0, Math.max(1 + SHOWN, 1 + alike(id, sorted[i - 1]), 1 + alike(id, sorted[i + 1])))]));
  return ids.map((id) => shown.get(id) ?? id);
}

/**
 * The ids that text is the beginning of: one when it names a problem, none when it is no problem id or names none,
 * more when it is too short to tell.
 * @param {string} text @param {string[]} ids @returns {string[]}
 */
export function findProblemIds(text, ids) {
  const start = text.trim().toLowerCase();
  return /^x[0-9a-f]{1,64}$/.test(start) ? [...new Set(ids)].filter((id) => id.startsWith(start)) : [];
}
