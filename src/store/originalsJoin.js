// Two or more copies of a project's originals/ folder made one (docs/design/originals.md, "The folder"): the store's and
// the linked folder's at each sync (storeLinked.js), and an opened project's and those that opening it put in the trash
// (storeImport.js). Nothing here removes a file: what a list says was emptied is only not brought back.

import { join, basename, sha256Hex, toText } from '../formats/filePaths.js';
import { eachFile } from './fs.js';
import { ORIGINALS, isOriginals, isRecord, keptDigest, nameTakenText, takesName, emptiedIds, withEmptied } from './originals.js';

const UNFINISHED = '.stemma-tmp';
const IGNORE = '.gitignore', LIST = 'emptied.json';

/** Whether a path, from the project's folder, is one that a join sees to: a file of originals/, or a file that stands where that folder goes. @param {string} path */
export const isJoined = (path) => takesName(path) || (path.startsWith(`${ORIGINALS}/`) && path.split('/').length === 2 && isOriginals(path));

/**
 * One copy. taken: the file that stands where the folder goes. notes: kept file -> the stamp (fs.js) it had when its bytes were last found whole, so a join looks at the stamp
 * and not at the bytes; one with another stamp, or with none, is read. trusted: written whole or not at all, so not read.
 * @typedef {{ fs: any, root: string, names: Set<string>, taken: string | null, into: boolean, trusted: boolean, notes: Map<string, string>, put: (path: string, data: string | Uint8Array) => Promise<void> }} Copy
 */

/**
 * @param {any} fs @param {string | null} root the project's folder in it
 * @param {{ paths?: string[] | null, into?: boolean, trusted?: boolean, notes?: Record<string, string>, whole?: boolean }} [opts]
 *   paths: its files, when they are listed already; into: whether it gets what it lacks; whole: a write to it that stops
 *   can leave a part, so a file is written under another name first
 * @returns {Promise<Copy>}
 */
export async function originalsIn(fs, root, { paths = null, into = true, trusted = false, notes = {}, whole = false } = {}) {
  const at = join(root ?? '', ORIGINALS), start = `${at}/`;
  const top = root ? `${root}/` : '';
  const taken = (paths ? paths.filter((p) => p.startsWith(top)).map((p) => p.slice(top.length)) : await fs.children(root ?? '')).find(takesName) ?? null;
  const all = taken ? [] : paths ?? await fs.list(at);
  const names = new Set(all.filter((/** @type {string} */ p) => p.startsWith(start) && !p.endsWith(UNFINISHED) && isJoined(`${ORIGINALS}/${p.slice(start.length)}`)).map((/** @type {string} */ p) => p.slice(start.length)));
  const put = whole
    ? async (/** @type {string} */ p, /** @type {string | Uint8Array} */ d) => { await fs.write(p + UNFINISHED, d); await fs.rename(p + UNFINISHED, p); }
    : (/** @type {string} */ p, /** @type {string | Uint8Array} */ d) => fs.write(p, d);
  return { fs, root: root ?? '', names, taken, into, trusted, notes: new Map(Object.entries(notes)), put };
}

const parsed = (/** @type {string} */ text) => { try { return JSON.parse(text); } catch { return null; } };
const isPart = (/** @type {string} */ text, /** @type {string} */ of) => text !== of && of.startsWith(text) && parsed(text) === null;
const canonical = (/** @type {any[]} */ settled) => JSON.stringify([...settled].sort((a, b) => (a.id < b.id ? -1 : 1)).map((s) => [s.id, s.t, s.settled]));
const time = (/** @type {string} */ t) => Date.parse(t) || 0;

/** The settles of one record in several copies: for one id the later one. @param {any[]} records */
function settledIn(records) {
  const by = new Map();
  for (const s of records.flatMap((r) => r.settled)) {
    const was = by.get(s.id), later = was && (time(s.t) - time(was.t) || (s.t === was.t ? Number(s.settled) - Number(was.settled) : s.t < was.t ? -1 : 1));
    if (!was || later > 0) by.set(s.id, s);
  }
  return [...by.values()];
}

/**
 * The texts that copies have under one record's name, as one text under that name and one under a name of its own for each
 * that says something else. A text that is no JSON and that another one starts with is a part of it, left by a write that stopped.
 * @param {string} name @param {string[]} texts @returns {Promise<[string, string][]>}
 */
async function recordsOf(name, texts) {
  const whole = [...new Set(texts)].filter((t, _, all) => !all.some((o) => isPart(t, o))).sort();
  /** @type {Map<string, { text: string, record: any }[]>} what they say apart from what is settled -> those that say it */
  const groups = new Map();
  for (const text of whole) {
    const record = parsed(text), key = isRecord(record) ? `0${JSON.stringify({ ...record, settled: [] })}` : `1${text}`;
    (groups.get(key) ?? groups.set(key, []).get(key))?.push({ text, record });
  }
  /** @type {[string, string][]} */
  const out = [];
  for (const [key, same] of [...groups].sort(([a], [b]) => (a < b ? -1 : 1))) {
    let { text } = same[0];
    if (same.length > 1) {
      const settled = settledIn(same.map((s) => s.record)), all = canonical(settled);
      text = same.find((s) => canonical(s.record.settled) === all)?.text ?? recordText({ ...same[0].record, settled });
    }
    if (!out.length) { out.push([name, text]); continue; }
    // The time stays in the name, and the rest is from what it says, so that every copy and every join gives the same one.
    const id = name.slice(0, 10) + (await sha256Hex(key)).slice(0, 16).toUpperCase();
    out.push([`${id}.json`, key[0] === '0' ? recordText({ ...parsed(text), id }) : text]);
  }
  return out;
}
const recordText = (/** @type {any} */ record) => `${JSON.stringify(record, null, 1)}\n`;

/**
 * Give each copy what it lacks of the others, except the records that a list names and the files that only those name.
 * Into each copy the .gitignore goes first, then the kept files, the records that name them, and the list, so one that
 * stops leaves no record without its files; the next join does the rest. A file that cannot be read is left as it is.
 * replacing: files about to be replaced or removed in the last copy, with their bytes. Where a record names those bytes,
 * the kept file is read and made whole whatever its note says; when that copy has no room for it, this throws before any write.
 * @param {Copy[]} copies @param {{ replacing?: Map<string, Uint8Array>, where?: string }} [opts]
 * @returns {Promise<{ written: string[], wrote: string[], restored: string[], spoiled: string[] }>} written: the paths written in the last copy, from the project's folder; wrote: those in the others;
 *   restored: the kept files of the last copy that were no part of the original but something else, and are the original again; spoiled: those that are not whole there or anywhere
 */
export async function joinOriginals(copies, { replacing = new Map(), where = 'the folder' } = {}) {
  const at = (/** @type {Copy} */ c, /** @type {string} */ name) => join(c.root, ORIGINALS, name);
  const digestOf = (/** @type {string} */ name) => keptDigest(`${ORIGINALS}/${name}`);
  const last = copies[copies.length - 1];

  /** @type {Map<string, Map<Copy, string>>} each small file's texts */
  const texts = new Map();
  const unread = new Set();
  await eachFile(copies.flatMap((c) => [...c.names].filter((n) => !digestOf(n)).map((n) => /** @type {[Copy, string]} */ ([c, n]))), async ([c, n]) => {
    const text = await c.fs.read(at(c, n)).then(toText, () => null);
    if (text == null) unread.add(n);
    else (texts.get(n) ?? texts.set(n, new Map()).get(n))?.set(c, text);
  });

  const lists = [...new Set(texts.get(LIST)?.values() ?? [])].sort(), emptied = new Set(lists.flatMap((t) => emptiedIds(t)?.ids ?? []));
  /** @type {Map<string, string>} */
  const records = new Map(), listed = new Map();
  const names = [...texts.keys()].filter((n) => n !== LIST && n !== IGNORE);
  const made = (await Promise.all(names.map((n) => recordsOf(n, [...texts.get(n)?.values() ?? []])))).flat();
  // A name made here can be there from a join before this one, with a settle since.
  const others = new Map();
  for (const [n, text] of made) (others.get(n) ?? others.set(n, []).get(n)).push(text);
  for (const [n, all] of others) (emptied.has(n.slice(0, -'.json'.length)) ? listed : records).set(n, all.length > 1 ? (await recordsOf(n, all))[0][1] : all[0]);

  // An import's record names the person's own files, of which there is no copy here.
  const filesOf = (/** @type {Map<string, string>} */ of) => [...of.values()].flatMap((t) => { const r = parsed(t); return isRecord(r) && Array.isArray(r.files) ? r.files.filter((/** @type {any} */ f) => typeof f?.sha256 === 'string' && typeof f.file === 'string' && f.kept !== false) : []; });
  const named = filesOf(records), inUse = new Set(named.map((f) => f.sha256));
  const gone = new Set(filesOf(listed).map((f) => f.sha256).filter((d) => !inUse.has(d)));

  /** @type {Map<string, Uint8Array>} the kept files whose source is about to be replaced */
  const needed = new Map();
  for (const f of named) {
    const bytes = replacing.get(f.file);
    if (!bytes || f.kept !== true || await sha256Hex(bytes) !== f.sha256) continue;
    if (last.taken) throw new Error(nameTakenText(last.taken, f.file, where));
    needed.set(f.sha256 + (/\.[^.]+$/.exec(basename(f.file))?.[0] ?? ''), bytes);
  }

  const kept = new Set([...copies.flatMap((c) => [...c.names]).filter((n) => digestOf(n) && !gone.has(digestOf(n))), ...needed.keys()]);
  const isWhole = async (/** @type {Uint8Array | null} */ d, /** @type {string} */ name) => !!d && await sha256Hex(d) === digestOf(name);
  const readFrom = (/** @type {Copy} */ c, /** @type {string} */ name) => (c.names.has(name) ? c.fs.read(at(c, name)).catch(() => null) : null);
  const stamp = async (/** @type {Copy} */ c, /** @type {string} */ name) => (await c.fs.stamp?.(at(c, name)).catch(() => null)) ?? null;

  /** @type {string[]} */
  const restored = [];
  /** @type {string[]} */
  const spoiled = [];
  /** @type {Map<Copy, string[]>} */
  const written = new Map(copies.map((c) => [c, []]));
  for (const c of copies) {
    if (!c.into || c.taken) continue;
    const put = async (/** @type {string} */ name, /** @type {string | Uint8Array} */ data) => { await c.put(at(c, name), data); written.get(c)?.push(`${ORIGINALS}/${name}`); };
    const has = (/** @type {string} */ n) => texts.get(n)?.get(c);
    if ((kept.size || records.size) && !unread.has(IGNORE) && has(IGNORE)?.trim() !== '*') await put(IGNORE, '*\n');
    await eachFile(kept, async (name) => {
      const must = needed.get(name);
      const now = c.names.has(name) && !c.trusted ? await stamp(c, name) : null; // before the bytes, so a change in between shows
      if (c.names.has(name) && (c.trusted || (!must && now != null && c.notes.get(name) === now))) return;
      const there = await readFrom(c, name);
      if (await isWhole(there, name)) { if (now != null) c.notes.set(name, now); else c.notes.delete(name); return; }
      c.notes.delete(name);
      let bytes = must ?? null;
      for (const o of copies) { if (bytes) break; if (o !== c) { const d = await readFrom(o, name); if (await isWhole(d, name)) bytes = d; } }
      if (!bytes) { if (c === last && there) spoiled.push(`${ORIGINALS}/${name}`); return; } // no copy has it whole, so what is there stays
      await put(name, bytes);
      const whole = bytes;
      if (c === last && there && !there.every((/** @type {number} */ b, /** @type {number} */ i) => b === whole[i])) restored.push(`${ORIGINALS}/${name}`);
      const then = await stamp(c, name);
      if (then != null) c.notes.set(name, then);
    });
    // A name made here goes before the record it was under, which is written over.
    for (const [name, text] of [...records].sort(([a], [b]) => Number(names.includes(a)) - Number(names.includes(b)))) if (!unread.has(name) && has(name) !== text) await put(name, text);
    if (!emptied.size || unread.has(LIST)) continue;
    // A copy without a list gets one of a later version as it is, when that names them all.
    const later = has(LIST) == null ? lists.find((t) => { const l = emptiedIds(t); return l?.later && [...emptied].every((id) => l.ids.includes(id)); }) : null;
    const list = later ?? withEmptied(has(LIST) ?? null, [...emptied]);
    if (has(LIST) !== list) await put(LIST, list);
  }
  return { restored, spoiled, written: written.get(last) ?? [], wrote: copies.slice(0, -1).flatMap((c) => written.get(c) ?? []) };
}
