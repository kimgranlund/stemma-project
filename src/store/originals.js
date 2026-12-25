// What a save would lose of the files on disk, kept in the project's originals/ folder (docs/design/originals.md).
//
//   originals/.gitignore        one line, *: git leaves the folder out
//   originals/<sha-256>.glif    a file as it was, with its own ending
//   originals/<ulid>.json       one record for each save that lost something, and one for an import
//   originals/emptied.json      { version, ids }: the records that were emptied
//
// saveProject (project.js) asks keepOriginals before it writes, and puts what it answers in the save's own batch.
// It reads the font again or writes it with no edit (asRead); this file only compares, names and records.
// An import keeps no copy, since the person has the file: the store asks importRecord for its record once the font is open.
//
// Exports: openedState (what a store knows of one open), keepOriginals, importRecord, writeImportRecord, addKept, isOriginals, keptDigest, countOriginals, originalsNotes, ORIGINALS, isRecord, emptiedIds, withEmptied,
// takesName, freeName, nameTakenText.
// originalsJoin.js makes the originals/ of two copies of a project one.

import { join, basename, dirname, sha256Hex, toText } from '../formats/filePaths.js';
import { problemIds } from '../core/problemIds.js';
import { ulid } from '../core/ids.js';
import { mergeQueues } from '../vocab/queue.js';
import { lostItems, itemsNoPlaceExplains } from './lostItems.js';
import { isText } from './plistTypes.js';
import { createSampleBook, SAMPLES_FILE, BUILDS_FILE } from './samples.js';

/** @typedef {import('../core/problemIds.js').ProblemPlace} ProblemPlace */
/** @typedef {import('./lostItems.js').LostItem} LostItem */
/** How many files saves kept; checked is false when what one lost could not be told; renamed: files of the project that had the folder's name, each with its new one. @typedef {{ files: number, checked: boolean, renamed?: [string, string][] }} Kept */
/** What a save would write of the font as read, with no edit. places: what changed something when the font was read again for this. deleted: whether a glyph file is of glyphs that an edit deleted. @typedef {{ files: Map<string, Uint8Array | string>, removed: Set<string>, places: ProblemPlace[] | null, deleted: (path: string) => boolean }} AsRead */
/** When a problem was settled, or reopened. @typedef {{ id: string, t: string, settled: boolean }} Settled */

export const ORIGINALS = 'originals';
const DIR = ORIGINALS;
/** A record holds no more places: a font can have 131,070. */
const MOST_PLACES = 5000;
/** Of each file, how many of the things it lost a record names. */
const NAMED = 3;
const SLOW_MS = 1000;
/** Call what this gives now and then: slow is called once, when a second has passed. @param {() => void} slow */
function sayWhenSlow(slow) {
  const start = Date.now();
  let told = false;
  return () => { if (!told && Date.now() - start > SLOW_MS) { told = true; slow(); } };
}

const RECORD = /(^|\/)originals\/[0-9A-Z]{26}\.json$/;
const KEPT_FILE = /(^|\/)originals\/[0-9a-f]{64}(\.[^/]*)?$/;
const IGNORE = /(^|\/)originals\/\.gitignore$/;

/** Whether a path is one this file writes. A folder a person calls originals can hold their own sources. @param {string} path */
export const isOriginals = (path) => KEPT_FILE.test(path) || RECORD.test(path) || IGNORE.test(path) || /(^|\/)originals\/emptied\.json$/.test(path);

/** The SHA-256 a kept file is named after, or null for any other file. @param {string} path */
export const keptDigest = (path) => (KEPT_FILE.test(path) ? basename(path).slice(0, 64) : null);

/**
 * What a zip says of its originals/: the files kept there, and a record that no kept file goes with, as an import's, when it
 * quotes old text or names the file the font came from. One that cannot be read counts as quoting.
 * @param {Map<string, Uint8Array>} tree the files of the zip @returns {string[]}
 */
export function originalsNotes(tree) {
  const n = countOriginals(tree.keys()), kept = new Set([...tree.keys()].map(keptDigest));
  const notes = n ? [`This zip holds ${n} file${n === 1 ? '' : 's'} in originals/, as ${n === 1 ? 'it was' : 'they were'} before Stemma saved over ${n === 1 ? 'it' : 'them'}. Whoever gets the zip can read ${n === 1 ? 'it' : 'them'}.`] : [];
  let quotes = false;
  /** @type {Set<string>} */
  const names = new Set();
  for (const [path, bytes] of tree) {
    if (!RECORD.test(path)) continue;
    try {
      const { from, files, places } = JSON.parse(toText(bytes));
      if (files.some((/** @type {any} */ f) => f.kept && kept.has(f.sha256))) continue;
      if (from?.name) names.add(from.name);
      // The old text of a dropped place is a digest.
      quotes ||= places.some((/** @type {any} */ p) => p.was !== undefined && p.kind !== 'dropped') || files.some((/** @type {any} */ f) => f.lost?.items.some((/** @type {any} */ i) => i.was !== undefined));
    } catch { quotes = true; }
  }
  const says = [...(quotes ? ['quotes text that Stemma left out of the font'] : []), ...(names.size ? [`names the file it came from, ${[...names].join(', ')}`] : [])];
  if (says.length) notes.push(`This zip ${n ? 'also ' : ''}holds a record in originals/ that ${says.join(' and ')}. Whoever gets the zip can read that.`);
  return notes;
}

/** Whether a file directly in the project's folder stands where originals/ goes. Without case, as many disks have it. @param {string} name */
export const takesName = (name) => name.toLowerCase() === DIR;

/** A name for such a file that nothing there has. @param {Iterable<string>} names what is directly in the project's folder */
export function freeName(names) {
  const taken = new Set([...names].map((n) => n.toLowerCase()));
  let n = 1;
  while (taken.has(`${DIR}-${n}`)) n++;
  return `${DIR}-${n}`;
}

/** What a sync says when a file has the name of the folder it needs. @param {string} name that file's @param {string} file one it would lose part of @param {string} where */
export const nameTakenText = (name, file, where) => `Nothing was written to ${where}: a file called ${name} is there, and Stemma needs a folder of that name, to keep ${file} as it was before this save loses part of it. Rename or move the file called ${name} and save again. Your edits are still in the open session.`;

/** How many kept files are among these. @param {Iterable<string>} paths */
export const countOriginals = (paths) => [...paths].filter((p) => KEPT_FILE.test(p)).length;

/**
 * What a store knows of one open of a project, for its saves; saveProject changes it when a save lands.
 *   font: as the open read it, until a save lands; null when it is to be read again
 *   token: the save token on disk when that font was read, or when the last save landed. Another one says that somebody else saved
 *   settled: the paths a save of this open has written, found as it would write them, or removed: they lose nothing more
 *   layersRead: the folders of the intermediate layers it read, from the sources folder: the font may have them again (#935)
 *   kerning: the kerning and group files of its masters that it read or a save of it wrote, from the sources folder, until a save takes them away (#1051)
 *   untold: what saves kept that no answer has said
 *   renamed: files that a save has given another name to make room for the folder, until a save lands
 * @param {any} font @param {string | null} token
 * @returns {{ font: any, token: string | null, settled: Set<string>, layersRead: Set<string>, kerning: Set<string>, untold: Kept | null, renamed: [string, string][] }}
 */
export function openedState(font, token) {
  const dirs = new Map(font?.masters?.map((/** @type {any} */ m) => [m.id, m.ufo?.dir])), read = new Set();
  for (const { master, layer } of font?.designspace?.intermediates ?? []) if (layer != null && dirs.get(master) != null) read.add(join(dirs.get(master), layer));
  const kerning = new Set(font?.masters?.flatMap((/** @type {any} */ m) => [...(m.groups ? ['groups.plist'] : []), ...(m.kerning ? ['kerning.plist'] : [])].map((name) => join(m.ufo?.dir ?? '', name))));
  return { font, token, settled: new Set(), layersRead: read, kerning, untold: null, renamed: [] };
}

/** Two counts as one. @param {Kept | null} a @param {Kept | null} b @returns {Kept | null} */
export const addKept = (a, b) => (a && b ? { files: a.files + b.files, checked: a.checked && b.checked, ...(a.renamed || b.renamed ? { renamed: [...a.renamed ?? [], ...b.renamed ?? []] } : {}) } : a ?? b);

/** Files that are replaced only when the person or the session asks for it, or that are named by what they hold. */
const ASKED = /^(proposals|skills|objects|attachments|cache|history\/(checkpoints|scripts)|vocab\/scripts)\//;
/** Files a save only adds lines to. */
const ADDED_TO = /^(\.gitignore|history\/.*\.jsonl)$/;
/** Files with a reader and a writer of their own, which the font has no part in. */
const NOT_OF_THE_FONT = /^(vocab\/unknown|proof\/(samples|builds)|settings\/collections|references\/[^/]+)\.json$/;

/**
 * Such a file as its own reader and writer give it back, or null when the open could take nothing from it: no JSON, or
 * refused. The session holds a reference record and the collection pins whole, as JSON gives them.
 * @param {string} path @param {Uint8Array} before @param {Set<string>} refused
 */
function writtenBack(path, before, refused) {
  if (refused.has(path)) return null;
  try {
    const read = JSON.parse(toText(before) ?? '');
    if (path === SAMPLES_FILE) return JSON.stringify({ samples: createSampleBook({ samples: read.samples ?? [] }).toJSON().samples });
    if (path === BUILDS_FILE) return JSON.stringify({ builds: read.builds ?? [] });
    if (path === 'vocab/unknown.json') return JSON.stringify(mergeQueues(read, null));
    return JSON.stringify(read);
  } catch { return null; } // the open reported it, and holds nothing of it
}

/**
 * Compare each file that a save is the first of its open to replace or remove, and say what is to be kept.
 * @param {object} save
 * @param {{ read: (path: string) => Promise<Uint8Array | null> }} save.fs
 * @param {string} save.root the project's folder
 * @param {Set<string>} save.existing every path there now
 * @param {Map<string, Uint8Array>} save.replaced path -> what is there now, of each file this save writes over
 * @param {Map<string, Uint8Array>} save.writes what it writes
 * @param {string[]} save.unused the files it removes because the font has no use for them: glyphs', and a master's kerning and groups
 * @param {Set<string>} save.ofFont the paths it writes from the font
 * @param {() => Promise<AsRead>} save.asRead
 * @param {ReturnType<typeof openedState>} save.opened
 * @param {ProblemPlace[]} save.places of the open's problems that changed or left out something
 * @param {string[]} save.refused files of which the open could take nothing
 * @param {number} save.now
 * @param {() => void} [save.slow] called once when the comparison takes longer than a second
 * @returns {Promise<{ files: Map<string, Uint8Array>, kept: Kept } | null>} the files to write with the save, and what to say; null when nothing is lost
 */
export async function keepOriginals({ fs, root, existing, replaced, writes, unused, ofFont, asRead, opened, places, refused, now, slow = () => {} }) {
  const checkTime = sayWhenSlow(slow), inRoot = root ? `${root}/` : '';
  const rel = (/** @type {string} */ p) => (p.startsWith(inRoot) ? p.slice(inRoot.length) : p);
  const first = [...replaced.keys()].filter((p) => !opened.settled.has(p) && (ofFont.has(p) || !ASKED.test(rel(p))));
  const gone = unused.filter((p) => !opened.settled.has(p));
  if (!first.length && !gone.length) return null;
  const refusedFiles = new Set(refused);
  /** @type {AsRead | null} */
  let read = null;
  /** @type {{ path: string, before: Uint8Array, lost: LostItem[] | null }[]} */
  let lost = [];
  const bytesOf = async (/** @type {string} */ p) => replaced.get(p) ?? await fs.read(p);
  let checked = true;
  try {
    for (const p of [...first, ...gone]) {
      const file = rel(p), writtenNow = replaced.has(p);
      /** @type {Uint8Array | string | null} */
      let after;
      const before = await bytesOf(p);
      if (!before) continue;
      if (writtenNow && !ofFont.has(p) && ADDED_TO.test(file)) after = writes.get(p) ?? null;
      else if (writtenNow && !ofFont.has(p) && NOT_OF_THE_FONT.test(file)) after = writtenBack(file, before, refusedFiles);
      else {
        read ??= await asRead();
        after = read.files.get(p) ?? null;
        // A deleted glyph goes with all that is in its files; any other edit that removes one, such as a new name, does not mean to.
        if (!writtenNow && !read.removed.has(p) && read.deleted(p)) continue;
      }
      const items = lostItems(file, before, after);
      if (items.length) lost.push({ path: p, before, lost: items });
      checkTime();
    }
  } catch { // what is lost is not known, so every file goes to the folder; the save itself goes on
    checked = false;
    lost = [];
    for (const p of [...first, ...gone]) { const before = await bytesOf(p); if (before?.length) lost.push({ path: p, before, lost: null }); }
  }
  if (!lost.length) return null;

  // After somebody else's save the open's own list is of files that are gone; what is not of the font it alone knows.
  const altered = read?.places ? [...read.places, ...places.filter((p) => NOT_OF_THE_FONT.test(p.file))] : places;
  /** @type {Map<string, Uint8Array>} */
  const files = new Map();
  const { entries, dropped } = await entriesOf(lost.map((l) => ({ ...l, file: rel(l.path) })), altered, true, async ({ path, before }, sha256) => {
    const kept = join(root, DIR, sha256 + (/\.[^.]+$/.exec(basename(path))?.[0] ?? ''));
    // One that is there may be a part of it: a folder that refuses a rename has it written in place (bin/host.mjs).
    if (!existing.has(kept) || (await sha256Hex(await readable(fs, kept) ?? '')) !== sha256) files.set(kept, before);
    checkTime();
  });
  const { settled, list, more } = await placesToRecord({ fs, root, existing, altered, dropped });
  const { name, text } = recordFile({ now, from: null, files: entries, places: list, morePlaces: more, settled });
  files.set(join(root, DIR, name), new TextEncoder().encode(text));
  const ignore = join(root, DIR, '.gitignore');
  if (!existing.has(ignore) || toText(await readable(fs, ignore))?.trim() !== '*') files.set(ignore, new TextEncoder().encode('*\n'));
  return { files, kept: { files: lost.length, checked } };
}

/**
 * What a record says of each file that lost something, and a place for each with a loss that none of the open's explains.
 * @template {{ file: string, before: Uint8Array, lost: LostItem[] | null }} Lost
 * @param {Lost[]} lost @param {ProblemPlace[]} altered @param {boolean} kept
 * @param {(file: Lost, sha256: string) => unknown} [each]
 */
async function entriesOf(lost, altered, kept, each = () => {}) {
  /** @type {Map<string, ProblemPlace[]>} */
  const byFile = new Map();
  for (const p of altered) for (const file of p.kind === 'missing' ? [p.file, join(dirname(p.file), 'contents.plist')] : [p.file]) (byFile.get(file) ?? byFile.set(file, []).get(file))?.push(p);
  /** @type {ProblemPlace[]} */
  const dropped = [];
  const entries = [];
  for (const l of lost) {
    const { file, before, lost: items } = l, sha256 = await sha256Hex(before);
    await each(l, sha256);
    entries.push({ file, sha256, kept, lost: items && { items: items.slice(0, NAMED), more: Math.max(0, items.length - NAMED) } });
    if (items && itemsNoPlaceExplains(file, items, byFile.get(file) ?? []).length) dropped.push({ kind: 'dropped', file, at: [], was: sha256 });
  }
  return { entries, dropped };
}

/** A record's file in originals/. @param {{ now: number, from: { name: string | null, sha256: string | null } | null, files: object[], places: ProblemPlace[], morePlaces: number, settled: Settled[] }} says */
function recordFile({ now, ...says }) {
  const id = ulid(now);
  return { name: `${id}.json`, text: `${JSON.stringify({ version: 1, id, t: new Date(now).toISOString().replace(/\.\d+Z$/, 'Z'), ...says }, null, 1)}\n` };
}

/**
 * What an import has read, for its record. from: the Glyphs file or compiled font, with its bytes, or null for one of a package,
 * which has no digest of its own; from itself is null for UFOs. replaced: of UFOs, each of the person's files that is not in the
 * project as it was, by its path there, and written gives what the project has for it, or null. now: when it was brought in.
 * @typedef {{ from: { name: string | null, bytes: Uint8Array | null } | null, replaced: Map<string, Uint8Array>, written: (path: string) => Promise<Uint8Array | null>, report: { problems: import('./openingReport.js').OpeningProblem[] }, now: number }} Brought
 */

/**
 * The record of an import, which keeps no copy: null for UFOs of which all was read as it is and nothing was lost.
 * @param {Brought} brought
 * @returns {Promise<{ name: string, text: string } | null>}
 */
export async function importRecord({ from, replaced, written, report, now }) {
  /** @type {{ file: string, before: Uint8Array, lost: LostItem[] | null }[]} */
  let lost = [];
  try {
    for (const [file, before] of replaced) {
      const items = lostItems(file, before, await written(file));
      if (items.length) lost.push({ file, before, lost: items });
    }
  } catch { // what is lost is not known, so the record names every file that was replaced
    lost = [...replaced].map(([file, before]) => ({ file, before, lost: null }));
  }
  const altered = report.problems.flatMap((p) => (p.altered ? p.places ?? [] : []));
  if (!from && !lost.length && !altered.length) return null;
  const { entries, dropped } = await entriesOf(lost, altered, false);
  const all = inOrder(altered, dropped);
  return recordFile({ now, from: from && { name: from.name, sha256: from.bytes && await sha256Hex(from.bytes) }, files: entries, places: all.slice(0, MOST_PLACES), morePlaces: Math.max(0, all.length - MOST_PLACES), settled: [] });
}

/** @param {ProblemPlace[]} altered @param {ProblemPlace[]} dropped */
const inOrder = (altered, dropped) => [...altered.filter((p) => p.was !== undefined), ...altered.filter((p) => p.was === undefined), ...dropped];

/**
 * Write an import's record beside the project it is of, .gitignore first: the paths written, or none when the project is gone.
 * No save has to know of it, so the save token stays as it is. The caller holds the project.
 * @param {any} fs @param {string} root @param {{ name: string, text: string }} record @returns {Promise<string[]>}
 */
export async function writeImportRecord(fs, root, { name, text }) {
  if ((await fs.read(join(root, 'stemma.json'))) == null) return [];
  const ignore = join(root, DIR, '.gitignore'), path = join(root, DIR, name), out = [];
  if (toText(await readable(fs, ignore))?.trim() !== '*') { await fs.write(ignore, '*\n'); out.push(ignore); }
  // Under another name first, so a stop leaves no part of a record.
  await fs.write(`${path}.stemma-tmp`, text);
  await fs.rename(`${path}.stemma-tmp`, path);
  return [...out, path];
}

/**
 * The places of a new record: the settled ones first, then those with an old text, the others and the dropped ones, each in
 * the report's order. A settle goes over from the record before, with its place, when the place has an old text and the
 * value used instead is still the same. One with no old text keeps its id when the fault changes, so its settle stays behind.
 * @param {{ fs: { read: (path: string) => Promise<Uint8Array | null> }, root: string, existing: Set<string>, altered: ProblemPlace[], dropped: ProblemPlace[] }} parts
 * @returns {Promise<{ settled: Settled[], list: ProblemPlace[], more: number }>}
 */
async function placesToRecord({ fs, root, existing, altered, dropped }) {
  const all = inOrder(altered, dropped);
  const last = await newestRecord(fs, root, existing);
  const settled = (last?.settled ?? []).filter((s) => s.settled);
  if (!last || !settled.length) return { settled: [], list: all.slice(0, MOST_PLACES), more: Math.max(0, all.length - MOST_PLACES) };
  const [ids, lastIds] = [await problemIds(all), await problemIds(last.places)];
  const now = new Map(ids.map((id, i) => [id, all[i]])), then = new Map(lastIds.map((id, i) => [id, /** @type {ProblemPlace} */ (last.places[i])]));
  const over = settled.filter(({ id }) => then.get(id)?.was !== undefined && (!now.has(id) || now.get(id)?.used === then.get(id)?.used));
  const carried = new Set(over.map((s) => s.id));
  const list = [...over.map(({ id }) => /** @type {ProblemPlace} */ (now.get(id) ?? then.get(id))), ...all.filter((_, i) => !carried.has(ids[i]))];
  return { settled: over, list: list.slice(0, MOST_PLACES), more: Math.max(0, list.length - MOST_PLACES) };
}

/** A file in originals/, or null when it cannot be read: a save goes on whatever is there. @param {{ read: (path: string) => Promise<Uint8Array | null> }} fs @param {string} path */
const readable = (fs, path) => fs.read(path).catch(() => null);

const isPlace = (/** @type {any} */ p) => isText(p?.kind) && isText(p.file) && Array.isArray(p.at) && p.at.every((/** @type {any} */ x) => isText(x) || Number.isFinite(x)) && (p.was === undefined || isText(p.was));
const isSettled = (/** @type {any} */ s) => isText(s?.id) && isText(s.t) && typeof s.settled === 'boolean';
/** Whether a file is a record as this one writes it, as far as a save reads one. @param {any} r */
export const isRecord = (r) => Array.isArray(r?.places) && r.places.every(isPlace) && Array.isArray(r.settled) && r.settled.every(isSettled);

const parsed = (/** @type {string | null} */ text) => { try { return JSON.parse(text ?? 'null'); } catch { return undefined; } };
const LIST_START = '{"version":1,"ids":[';

/** The records that an emptied.json names, as far as it can be read: null when it is no such list. later: made by a version after this one. @param {string | null} text @returns {{ ids: string[], later: boolean } | null} */
export function emptiedIds(text) {
  const list = parsed(text);
  return Array.isArray(list?.ids) ? { ids: list.ids.filter(isText), later: list.version !== undefined && list.version !== 1 } : null;
}

/** An emptied.json that names these records too. All else it says stays, and one of a later version or of another shape stays as it is; a part of one, left by a write that stopped, does not. @param {string | null} text null: there is none @param {string[]} ids */
export function withEmptied(text, ids) {
  if (text == null || (parsed(text) === undefined && (LIST_START.startsWith(text) || text.startsWith(LIST_START)))) return `${JSON.stringify({ version: 1, ids: [...ids].sort() })}\n`;
  const read = emptiedIds(text);
  if (!read || read.later || ids.every((id) => read.ids.includes(id))) return text;
  const list = parsed(text);
  return `${JSON.stringify({ ...list, ids: [...[...new Set([...read.ids, ...ids])].sort(), ...list.ids.filter((/** @type {any} */ id) => !isText(id))] })}\n`;
}

/** The newest record that was not emptied, or null. A part of one, left by a write that stopped, is passed over. One of another shape is not: it may undo a settle that an older one has. @param {{ read: (path: string) => Promise<Uint8Array | null> }} fs @param {string} root @param {Set<string>} existing @returns {Promise<{ places: ProblemPlace[], settled: Settled[] } | null>} */
async function newestRecord(fs, root, existing) {
  const start = `${join(root, DIR)}/`;
  const names = [...existing].filter((p) => p.startsWith(start) && RECORD.test(p)).map((p) => p.slice(start.length)).sort().reverse();
  const emptied = new Set(names.length && existing.has(`${start}emptied.json`) ? emptiedIds(toText(await readable(fs, `${start}emptied.json`)))?.ids : []);
  for (const name of names) {
    if (emptied.has(name.slice(0, -'.json'.length))) continue;
    const text = toText(await readable(fs, join(root, DIR, name)));
    if (text == null) return null;
    const record = parsed(text);
    if (record !== undefined) return isRecord(record) ? record : null; // else a part
  }
  return null;
}
