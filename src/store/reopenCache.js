// The reopen cache of a large project: the files under its sources folder, end to end in a few part
// files, so an open reads those instead of every .glif (docs/design/stemma-project-folder.md, decision
// of 19 December 2026). It is a cache: whatever is wrong with it, the open reads the folder as before.
//
//   cache/reopen/<id>.part     whole files end to end, up to PART_BYTES (a larger file has its own)
//   cache/reopen/index.json    { format, sha256, token, prefix, parts: [{ id, length, sha256, files: [[path, length]] }] }
//
// A part is written once and never changed. The index is written last and names the one save token it is
// good for, so a save by anyone leaves it unused.
//
// What the caller must see to:
//   - it holds the project's lock and has seen the token on disk, with no journal, before any of these run
//   - the listing and the bytes it passes are the folder's at that token, and no bytes object is changed in place
//   - an id from mint is never given twice, by any store
//   - it drops its record when a job throws, and tries again only after another save
//   - reopenFS is used on a cache it has just opened, still under the lock
//
// Exports: openReopenCache, reopenFS, reopenJob, removeReopenCache, reopenCacheBytes, reopenPrefixFits, REOPEN_DIR.

import { eachFile } from './fs.js';
import { join, toText } from '../formats/filePaths.js';
import { digestOf } from '../core/digest.js';

export const REOPEN_DIR = 'cache/reopen';
const FORMAT = 1;
const PART_BYTES = 16 * 1024 * 1024;
const READ_AT_ONCE = 64;
const TMP = '.stemma-tmp';

/**
 * @typedef {{ id: string, length: number, sha256: string, files: [string, number][] }} ReopenPart
 * @typedef {{ format: number, sha256: string, token: string, prefix: string, parts: ReopenPart[] }} ReopenIndex sha256: of the rest, since a part's own covers its bytes and not which file each belongs to
 * @typedef {ReopenPart & { held: Map<string, Uint8Array> }} HeldPart held: the bytes object each path had when the part was written or opened
 */

/** Whether a sources folder can be cached: inside the project's folder, not the folder itself, and apart from cache/. @param {string} root @param {string} prefix */
export function reopenPrefixFits(root, prefix) {
  const cache = join(root, 'cache');
  return prefix !== root && prefix.startsWith(root ? `${root}/` : '') && prefix !== cache && !prefix.startsWith(`${cache}/`);
}

/** The digest of what an index says. @param {{ token: string, prefix: string, parts: ReopenPart[] }} x */
const indexDigest = ({ token, prefix, parts }) => digestOf(new TextEncoder().encode(JSON.stringify([token, prefix, parts])));

/** The index as written, or null where it is missing, torn, changed or another format's. @param {any} fs @param {string} dir @returns {Promise<ReopenIndex | null>} */
async function readIndex(fs, dir) {
  const text = toText(await fs.read(join(dir, 'index.json')));
  if (text == null) return null;
  let x;
  try { x = JSON.parse(text); } catch { return null; } // torn: the cache is not used
  if (x?.format !== FORMAT || typeof x.token !== 'string' || typeof x.prefix !== 'string' || !Array.isArray(x.parts) || x.sha256 !== await indexDigest(x)) return null;
  const seen = new Set();
  for (const p of x.parts) {
    if (typeof p?.id !== 'string' || typeof p.sha256 !== 'string' || !Array.isArray(p.files)) return null;
    let sum = 0;
    for (const f of p.files) {
      if (!Array.isArray(f) || typeof f[0] !== 'string' || !Number.isInteger(f[1]) || f[1] < 0 || !f[0].startsWith(`${x.prefix}/`) || seen.has(f[0])) return null;
      seen.add(f[0]);
      sum += f[1];
    }
    if (sum !== p.length) return null;
  }
  return x;
}

/**
 * The cached files, if the cache is good for this token and folder and every part is whole; else null.
 * The bytes are views into the parts: never post one, which would copy or take its whole part.
 * An index whose parts are not whole is taken away, so the next job builds the cache again.
 * @param {any} fs the project's folder @param {string} root @param {{ token: string | null, prefix: string }} want
 * @returns {Promise<{ files: Map<string, Uint8Array>, parts: HeldPart[] } | null>}
 */
export async function openReopenCache(fs, root, { token, prefix }) {
  if (!reopenPrefixFits(root, prefix)) return null;
  const dir = join(root, REOPEN_DIR);
  // A read that fails says nothing about the sources, which the open then reads one by one.
  const index = await readIndex(fs, dir).catch(() => null);
  if (!index || index.token !== token || index.prefix !== prefix) return null;
  const files = new Map();
  /** @type {HeldPart[]} */
  const parts = [];
  let whole = true;
  // Two at a time: each is held twice while its digest is taken.
  await eachFile(index.parts.entries(), async ([i, part]) => {
    if (!whole) return;
    const bytes = await fs.read(join(dir, `${part.id}.part`)).catch(() => null);
    if (!bytes || bytes.length !== part.length || await digestOf(bytes) !== part.sha256) { whole = false; return; }
    const held = new Map();
    let at = 0;
    for (const [p, n] of part.files) { held.set(p, bytes.subarray(at, at + n)); at += n; }
    parts[i] = { ...part, held };
  }, 2);
  if (!whole) {
    await fs.remove(join(dir, 'index.json')).catch(() => {}); // left there, it is refused again next time
    return null;
  }
  for (const part of parts) for (const [p, b] of part.held) files.set(p, b);
  return { files, parts };
}

/**
 * The project's folder with the cached files in place of its sources: reads under the prefix come from
 * the cache, and the listing walks everything else without entering it.
 * @param {any} fs @param {string} prefix @param {Map<string, Uint8Array>} files
 */
export function reopenFS(fs, prefix, files) {
  const under = (/** @type {string} */ p) => p.startsWith(`${prefix}/`);
  async function walk(/** @type {string} */ dir, /** @type {string[]} */ out) {
    for (const name of await fs.children(dir)) {
      const p = join(dir, name.replace(/\/$/, ''));
      if (!name.endsWith('/')) out.push(p);
      else if (p !== prefix) await walk(p, out);
    }
    return out;
  }
  return {
    ...fs,
    async list(at = '') {
      const all = [...await walk('', []), ...files.keys()].sort();
      return at ? all.filter((p) => p === at || p.startsWith(`${at}/`)) : all;
    },
    read: async (/** @type {string} */ p) => (under(p) ? files.get(p) ?? null : fs.read(p)),
  };
}

/**
 * One short piece of bringing the cache up to date, so other work can run between two: it writes one
 * part, reading no more of the sources than that part needs, or the index, and says what it did. 'done': the cache on disk is good for this token. 'gone':
 * a listed file is not there, so nothing can be written. What is left to do is worked out again from
 * disk and listing each time, so a save between two jobs is never missed.
 *
 * A part is kept only while it is still there and every file in it is listed with the same bytes object,
 * so a part never holds a file that changed. Two parts under half full are joined. The parts of an index
 * that is no longer good go before new ones are written, and a write that fails takes the whole cache
 * with it, so a cache never leaves a full disk to the next save.
 * @param {any} fs the project's folder @param {string} root
 * @param {{ token: string, prefix: string, listing: Set<string>, disk: Map<string, Uint8Array>, record: { parts: HeldPart[] }, mint: () => string, partBytes?: number }} now
 *   disk: the bytes of the files at that token; a listed file it lacks, or whose bytes were posted away, is read and set. record: what this store knows of its parts, kept between jobs
 * @returns {Promise<'part' | 'index' | 'done' | 'gone'>}
 */
export async function reopenJob(fs, root, { token, prefix, listing, disk, record, mint, partBytes = PART_BYTES }) {
  if (!token || !reopenPrefixFits(root, prefix)) return 'gone';
  const dir = join(root, REOPEN_DIR);
  const there = new Set(await fs.children(dir));
  const onDisk = await readIndex(fs, dir);
  if (onDisk?.token === token && onDisk.prefix === prefix && onDisk.parts.every((p) => there.has(`${p.id}.part`))) return 'done';

  const paths = [...listing].filter((p) => p.startsWith(`${prefix}/`)).sort();

  record.parts = record.parts.filter((part) => there.has(`${part.id}.part`)
    && part.files.every(([p, n]) => p.startsWith(`${prefix}/`) && listing.has(p) && disk.get(p) === part.held.get(p) && disk.get(p)?.length === n));
  if (onDisk) {
    await fs.remove(join(dir, 'index.json'));
    const mine = new Set(record.parts.map((part) => part.id));
    for (const { id } of onDisk.parts) if (!mine.has(id) && there.has(`${id}.part`)) await fs.remove(join(dir, `${id}.part`));
  }
  const kept = new Set(record.parts.flatMap((part) => part.files.map(([p]) => p)));
  let todo = paths.filter((p) => !kept.has(p));
  if (!todo.length) {
    const small = record.parts.filter((part) => part.length < partBytes / 2).sort((a, b) => a.length - b.length).slice(0, 2);
    if (small.length === 2) {
      todo = small.flatMap((part) => part.files.map(([p]) => p)).sort();
      record.parts = record.parts.filter((part) => !small.includes(part));
    }
  }
  if (todo.length) {
    const part = await fill(fs, todo, disk, partBytes);
    if (!part) return 'gone';
    const id = mint(), sha256 = await digestOf(part.body);
    await orNothing(fs, root, () => fs.write(join(dir, `${id}.part`), part.body));
    record.parts.push({ id, length: part.body.length, sha256, files: part.files, held: part.held });
    return 'part';
  }

  // Every listed file must be in exactly one part, or an open would show a project that is not there.
  const named = record.parts.flatMap((part) => part.files.map(([p]) => p));
  if (named.length !== paths.length || new Set(named).size !== paths.length) throw new Error(`reopen cache: ${named.length} files in its parts for ${paths.length} in the folder`);
  const says = { token, prefix, parts: record.parts.map(({ held: _held, ...part }) => part) };
  const text = JSON.stringify({ format: FORMAT, sha256: await indexDigest(says), ...says });
  await orNothing(fs, root, async () => {
    await fs.write(join(dir, `index.json${TMP}`), text);
    await fs.rename(join(dir, `index.json${TMP}`), join(dir, 'index.json'));
  });
  const current = new Set(['index.json', ...record.parts.map((part) => `${part.id}.part`)]);
  for (const name of there) if (!current.has(name) && !name.endsWith('/')) await fs.remove(join(dir, name));
  return 'index';
}

/** A write of the cache, which takes the cache away where it fails: most likely the disk is full. @param {any} fs @param {string} root @param {() => Promise<any>} write */
async function orNothing(fs, root, write) {
  try { await write(); } catch (err) {
    await removeReopenCache(fs, root).catch(() => {}); // the write's own error is the one to report
    throw err;
  }
}

/**
 * The first files of todo that fit in a part, end to end, or null where one is not in the folder.
 * @param {any} fs @param {string[]} todo @param {Map<string, Uint8Array>} disk @param {number} partBytes
 * @returns {Promise<{ body: Uint8Array<ArrayBuffer>, files: [string, number][], held: Map<string, Uint8Array> } | null>}
 */
async function fill(fs, todo, disk, partBytes) {
  /** @type {[string, number][]} */
  const files = [];
  const held = new Map();
  let length = 0, full = false;
  for (let i = 0; i < todo.length && !full; i += READ_AT_ONCE) {
    const some = todo.slice(i, i + READ_AT_ONCE);
    let gone = false;
    // Bytes whose buffer was posted away look like an empty file, so an empty one is read to be sure.
    await eachFile(some.filter((p) => !disk.get(p)?.length), async (p) => {
      const b = await fs.read(p);
      if (!b) gone = true; else if (b.length || !disk.has(p)) disk.set(p, b);
    });
    if (gone) return null;
    for (const p of some) {
      const b = /** @type {Uint8Array} */ (disk.get(p));
      if (files.length && length + b.length > partBytes) { full = true; break; }
      files.push([p, b.length]);
      held.set(p, b);
      length += b.length;
    }
  }
  const body = new Uint8Array(length);
  let at = 0;
  for (const b of held.values()) { body.set(b, at); at += b.length; }
  return { body, files, held };
}

/** The bytes a cache's parts take by its index, read without them; 1 where files are there with no index to say. @param {any} fs @param {string} root @returns {Promise<number>} */
export async function reopenCacheBytes(fs, root) {
  const dir = join(root, REOPEN_DIR);
  if (!(await fs.children(dir)).length) return 0;
  const index = await readIndex(fs, dir).catch(() => null); // an index that cannot be read counts as none
  return Math.max(1, (index?.parts ?? []).reduce((n, p) => n + p.length, 0));
}

/** Take the cache away, its index first, so a stop part way leaves nothing an open would use. @param {any} fs @param {string} root */
export async function removeReopenCache(fs, root) {
  const dir = join(root, REOPEN_DIR);
  await fs.remove(join(dir, 'index.json'));
  await fs.removeTree(dir);
}
