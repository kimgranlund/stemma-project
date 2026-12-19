// The reopen cache of a large project: the files under its sources folder, end to end in a few part
// files, so an open reads those instead of every .glif (docs/design/stemma-project-folder.md, decision
// of 19 December 2026). It is a cache: whatever is wrong with it, the open reads the folder as before.
//
//   cache/reopen/<id>.part     whole files end to end, up to PART_BYTES (a larger file has its own)
//   cache/reopen/index.json    { format, token, prefix, parts: [{ id, length, sha256, files: [[path, length]] }] }
//
// A part is written once and never changed. The index is written last and names the one save token it is
// good for, so a save by anyone leaves it unused. The caller holds the project's lock and has seen that
// token on disk, with no journal, before any of these run.
//
// Exports: openReopenCache, reopenFS, reopenJob, removeReopenCache, reopenPrefixFits, REOPEN_DIR.

import { eachFile } from './fs.js';
import { join, toText } from '../formats/filePaths.js';
import { digestOf } from '../core/digest.js';

export const REOPEN_DIR = 'cache/reopen';
const FORMAT = 1;
const PART_BYTES = 16 * 1024 * 1024;
const TMP = '.stemma-tmp';

/**
 * @typedef {{ id: string, length: number, sha256: string, files: [string, number][] }} ReopenPart
 * @typedef {{ format: number, token: string, prefix: string, parts: ReopenPart[] }} ReopenIndex
 * @typedef {ReopenPart & { held: Map<string, Uint8Array> }} HeldPart held: the bytes object each path had when the part was written or opened
 */

/** Whether a sources folder can be cached: inside the project's folder, not the folder itself, and apart from cache/. @param {string} root @param {string} prefix */
export function reopenPrefixFits(root, prefix) {
  const cache = join(root, 'cache');
  return prefix !== root && prefix.startsWith(root ? `${root}/` : '') && prefix !== cache && !prefix.startsWith(`${cache}/`);
}

/** The index as written, or null where it is missing, torn or another format's. @param {any} fs @param {string} dir @returns {Promise<ReopenIndex | null>} */
async function readIndex(fs, dir) {
  const text = toText(await fs.read(join(dir, 'index.json')));
  if (text == null) return null;
  let x;
  try { x = JSON.parse(text); } catch { return null; } // torn: the cache is not used
  if (x?.format !== FORMAT || typeof x.token !== 'string' || typeof x.prefix !== 'string' || !Array.isArray(x.parts)) return null;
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
 * @param {any} fs the project's folder @param {string} root @param {{ token: string | null, prefix: string }} want
 * @returns {Promise<{ files: Map<string, Uint8Array>, parts: HeldPart[] } | null>}
 */
export async function openReopenCache(fs, root, { token, prefix }) {
  if (!reopenPrefixFits(root, prefix)) return null;
  const dir = join(root, REOPEN_DIR);
  const index = await readIndex(fs, dir);
  if (!index || index.token !== token || index.prefix !== prefix) return null;
  const files = new Map();
  /** @type {HeldPart[]} */
  const parts = [];
  let whole = true;
  // Two at a time: each is held twice while its digest is taken.
  await eachFile(index.parts.entries(), async ([i, part]) => {
    if (!whole) return;
    const bytes = await fs.read(join(dir, `${part.id}.part`));
    if (!bytes || bytes.length !== part.length || await digestOf(bytes) !== part.sha256) { whole = false; return; }
    const held = new Map();
    let at = 0;
    for (const [p, n] of part.files) { held.set(p, bytes.subarray(at, at + n)); at += n; }
    parts[i] = { ...part, held };
  }, 2);
  if (!whole) return null;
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
      return at ? all.filter((p) => p.startsWith(`${at}/`)) : all;
    },
    read: async (/** @type {string} */ p) => (under(p) ? files.get(p) ?? null : fs.read(p)),
  };
}

/**
 * One short piece of bringing the cache up to date, so other work can run between two: it writes one
 * part, or the index, and says what it did. 'done': the cache on disk is good for this token. 'gone':
 * a listed file is not there, so nothing can be written. What is left to do is worked out again from
 * disk and listing each time, so a save between two jobs is never missed.
 *
 * A part is kept only while it is still there and every file in it is listed with the same bytes object,
 * so a part never holds a file that changed. Two parts under half full are joined.
 * @param {any} fs the project's folder @param {string} root
 * @param {{ token: string, prefix: string, listing: Set<string>, disk: Map<string, Uint8Array>, record: { parts: HeldPart[] }, mint: () => string, partBytes?: number }} now
 *   disk: the bytes of the files at that token; a listed file it lacks is read and added. record: what this store knows of its parts, kept between jobs
 * @returns {Promise<'part' | 'index' | 'done' | 'gone'>}
 */
export async function reopenJob(fs, root, { token, prefix, listing, disk, record, mint, partBytes = PART_BYTES }) {
  if (!reopenPrefixFits(root, prefix)) return 'gone';
  const dir = join(root, REOPEN_DIR);
  const there = new Set(await fs.children(dir));
  const onDisk = await readIndex(fs, dir);
  if (onDisk?.token === token && onDisk.prefix === prefix && onDisk.parts.every((p) => there.has(`${p.id}.part`))) return 'done';

  const paths = [...listing].filter((p) => p.startsWith(`${prefix}/`)).sort();
  let gone = false;
  await eachFile(paths.filter((p) => !disk.has(p)), async (p) => {
    const b = await fs.read(p);
    if (b) disk.set(p, b); else gone = true;
  });
  if (gone) return 'gone';

  record.parts = record.parts.filter((part) => there.has(`${part.id}.part`)
    && part.files.every(([p, n]) => listing.has(p) && disk.get(p) === part.held.get(p) && disk.get(p)?.length === n));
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
    record.parts.push(await writePart(fs, dir, todo, disk, mint(), partBytes));
    return 'part';
  }

  // Every listed file must be in exactly one part, or an open would show a project that is not there.
  const named = record.parts.flatMap((part) => part.files.map(([p]) => p));
  if (named.length !== paths.length || new Set(named).size !== paths.length) throw new Error(`reopen cache: ${named.length} files in its parts for ${paths.length} in the folder`);
  const index = { format: FORMAT, token, prefix, parts: record.parts.map(({ held: _held, ...part }) => part) };
  await fs.write(join(dir, `index.json${TMP}`), JSON.stringify(index));
  await fs.rename(join(dir, `index.json${TMP}`), join(dir, 'index.json'));
  const current = new Set(['index.json', ...record.parts.map((part) => `${part.id}.part`)]);
  for (const name of there) if (!current.has(name) && !name.endsWith('/')) await fs.remove(join(dir, name));
  return 'index';
}

/** Write one part from the first files of todo that fit. @param {any} fs @param {string} dir @param {string[]} todo @param {Map<string, Uint8Array>} disk @param {string} id @param {number} partBytes @returns {Promise<HeldPart>} */
async function writePart(fs, dir, todo, disk, id, partBytes) {
  /** @type {[string, number][]} */
  const files = [];
  const held = new Map();
  let length = 0;
  for (const p of todo) {
    const b = /** @type {Uint8Array} */ (disk.get(p));
    // Bytes whose buffer was posted away read as empty: a part of them would look whole and hold nothing.
    if (/** @type {any} */ (b.buffer).detached) throw new Error(`reopen cache: the bytes of ${p} are gone`);
    if (files.length && length + b.length > partBytes) break;
    files.push([p, b.length]);
    held.set(p, b);
    length += b.length;
  }
  const body = new Uint8Array(length);
  let at = 0;
  for (const b of held.values()) { body.set(b, at); at += b.length; }
  const sha256 = await digestOf(body);
  await fs.write(join(dir, `${id}.part`), body);
  return { id, length, sha256, files, held };
}

/** Take the cache away, its index first, so a stop part way leaves nothing an open would use. @param {any} fs @param {string} root */
export async function removeReopenCache(fs, root) {
  const dir = join(root, REOPEN_DIR);
  await fs.remove(join(dir, 'index.json'));
  await fs.removeTree(dir);
}
