// File system adapters with one small async interface, so the project code
// runs the same on OPFS, a folder the person linked, and memory (tests):
//
//   list(prefix)        every file path under prefix, recursively, '/'-separated
//   children(prefix)    the names directly in the folder prefix, sorted, each folder's with a
//                       trailing '/' ([] for a folder that is not there): a project's manifest is
//                       found without listing its thousands of files (store.js list)
//   read(path)          Uint8Array, or null when the file does not exist
//   stamp(path)         a text that changes when the file is written again, found without reading it, or null
//   write(path, data)   creates folders as needed; data is text or bytes
//   remove(path)        a file; missing files are ignored
//   removeTree(prefix)  a folder and everything in it
//   rename(from, to)    replaces `to`

import { toBytes, normalize } from '../formats/filePaths.js';

/**
 * Run fn on every item, at most `limit` at a time, and wait for all. The store reads and writes
 * thousands of files on open and export; one at a time, each OPFS call waits on the last (issue #190).
 * After an error no more items are started, and the first error is thrown once those under way have
 * ended, so a caller that then gives up its lock leaves nothing still writing (#886).
 * @template T
 * @param {Iterable<T>} items
 * @param {(item: T) => Promise<unknown>} fn
 * @param {number} [limit]
 * @returns {Promise<void>}
 */
export async function eachFile(items, fn, limit = 32) {
  const list = [...items];
  let next = 0;
  /** @type {unknown[]} */
  const errors = [];
  const run = async () => {
    while (next < list.length && !errors.length) {
      try { await fn(list[next++]); } catch (err) { errors.push(err); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, run));
  if (errors.length) throw errors[0];
}

/** Whether a folder holds a file at any depth: the first one found ends the look, so a large folder is not listed. @param {any} fs @param {string} dir @returns {Promise<boolean>} */
export async function holdsFile(fs, dir) {
  const names = await fs.children(dir);
  if (names.some((/** @type {string} */ n) => !n.endsWith('/'))) return true;
  for (const n of names) if (await holdsFile(fs, `${dir}/${n.slice(0, -1)}`)) return true;
  return false;
}

/** A number for each bytes object in memory, so a file that is set again has another stamp. @type {WeakMap<Uint8Array, number>} */
const stamps = new WeakMap();
let stamped = 0;

/**
 * Files in memory. copies: false keeps the bytes written and hands out the same bytes on read, with no
 * copy either way, for a tree no caller changes in place (an import's project, put together before it
 * is written to storage: storeImport.js).
 * @param {Iterable<[string, string | Uint8Array]>} [initial] @param {{ copies?: boolean }} [opts]
 */
export function createMemoryFS(initial = [], { copies = true } = {}) {
  const files = new Map();
  const own = copies ? (/** @type {Uint8Array} */ d) => d.slice() : (/** @type {Uint8Array} */ d) => d;
  for (const [p, d] of initial) files.set(normalize(p), toBytes(d));
  const under = (prefix) => { const p = normalize(prefix); return (k) => !p || k === p || k.startsWith(p + '/'); };
  return {
    files,
    async list(prefix = '') { return [...files.keys()].filter(under(prefix)).sort(); },
    async children(prefix = '') {
      const p = normalize(prefix);
      const names = new Set();
      for (const k of files.keys()) {
        if (p && !k.startsWith(p + '/')) continue;
        const rest = p ? k.slice(p.length + 1) : k;
        const slash = rest.indexOf('/');
        names.add(slash < 0 ? rest : rest.slice(0, slash + 1));
      }
      return [...names].sort();
    },
    async read(path) { const d = files.get(normalize(path)); return d ? own(d) : null; },
    async stamp(path) { const d = files.get(normalize(path)); if (d && !stamps.has(d)) stamps.set(d, ++stamped); return d ? `${d.length}:${stamps.get(d)}` : null; },
    async write(path, data) { files.set(normalize(path), own(toBytes(data))); },
    async remove(path) { files.delete(normalize(path)); },
    async removeTree(prefix) { for (const k of [...files.keys()].filter(under(prefix))) files.delete(k); },
    async rename(from, to) { const d = files.get(normalize(from)); if (!d) throw new Error(`rename: ${from} does not exist`); files.set(normalize(to), d); files.delete(normalize(from)); },
  };
}

/**
 * An adapter over a FileSystemDirectoryHandle: the OPFS root from
 * navigator.storage.getDirectory(), or a folder from showDirectoryPicker().
 * Writes go through createWritable(). In a worker on OPFS, { syncAccess: true }
 * lets a browser without createWritable() fall back to createSyncAccessHandle(),
 * which only exists in workers. Per small file the sync handle measured slower
 * under concurrency in Chromium (#190), so it is no longer the first choice.
 */
export function createDirectoryFS(root, { syncAccess = false } = {}) {
  const split = (path) => normalize(path).split('/').filter(Boolean);

  // Folder handles by path, so a write does not walk every folder from the root again (issue #190).
  // Only folders that exist are kept; removeTree forgets the ones it takes away, and fresh() below
  // drops the ones another tab took away.
  const dirs = new Map();
  const forget = (prefix) => { for (const k of [...dirs.keys()]) if (!prefix || k === prefix || k.startsWith(prefix + '/')) dirs.delete(k); };
  async function dirAt(parts, create) {
    let d = root;
    for (let i = 0; i < parts.length; i++) {
      const key = parts.slice(0, i + 1).join('/');
      const known = dirs.get(key);
      if (known) { d = await known; continue; }
      const parent = d;
      const pending = parent.getDirectoryHandle(parts[i], { create });
      dirs.set(key, pending);
      try { d = await pending; } catch (e) {
        dirs.delete(key);
        if (!create && (e.name === 'NotFoundError' || e.name === 'TypeMismatchError')) return null;
        throw e;
      }
    }
    return d;
  }
  async function fileAt(path, create) {
    const parts = split(path);
    const dir = await dirAt(parts.slice(0, -1), create);
    if (!dir) return null;
    try { return { dir, name: parts[parts.length - 1], handle: await dir.getFileHandle(parts[parts.length - 1], { create }) }; } catch (e) {
      if (!create && (e.name === 'NotFoundError' || e.name === 'TypeMismatchError')) return null;
      throw e;
    }
  }
  // Another tab can remove a folder this cache holds a handle to. The old handle then answers
  // "not found" for everything under it, even after the folder is made again, so a miss or a
  // NotFoundError that came through a cached folder drops the path's cached folders and runs the
  // lookup once more from the root (issue #214). missed(r) says whether a result was a miss.
  async function fresh(parts, op, missed = (r) => r == null) {
    const used = parts.some((_, i) => dirs.has(parts.slice(0, i + 1).join('/')));
    try {
      const r = await op();
      if (!used || !missed(r)) return r;
    } catch (e) {
      if (!used || e?.name !== 'NotFoundError') throw e;
    }
    for (let i = 1; i <= parts.length; i++) dirs.delete(parts.slice(0, i).join('/'));
    return op();
  }
  const dirOf = (path) => split(path).slice(0, -1);
  async function walk(dir, base, out) {
    for await (const [name, h] of dir.entries()) {
      const p = base ? `${base}/${name}` : name;
      if (h.kind === 'file') out.push(p);
      else await walk(h, p, out);
    }
  }

  const fs = {
    async list(prefix = '') {
      const parts = split(prefix);
      const found = await fresh(parts, async () => {
        const dir = await dirAt(parts, false);
        if (!dir) return null;
        const out = [];
        await walk(dir, parts.join('/'), out);
        return out;
      });
      return (found ?? []).sort();
    },
    async children(prefix = '') {
      const parts = split(prefix);
      const found = await fresh(parts, async () => {
        const dir = await dirAt(parts, false);
        if (!dir) return null;
        const out = [];
        for await (const [name, h] of dir.entries()) out.push(h.kind === 'file' ? name : `${name}/`);
        return out;
      });
      return (found ?? []).sort();
    },
    async read(path) {
      return fresh(dirOf(path), async () => {
        const f = await fileAt(path, false);
        if (!f) return null;
        return new Uint8Array(await (await f.handle.getFile()).arrayBuffer());
      });
    },
    async stamp(path) {
      return fresh(dirOf(path), async () => {
        const f = await fileAt(path, false);
        if (!f) return null;
        const { size, lastModified } = await f.handle.getFile();
        return `${size}:${lastModified}`;
      });
    },
    async write(path, data) {
      await fresh(dirOf(path), () => writeFile(path, data), () => false);
    },
    async remove(path) {
      const parts = split(path);
      await fresh(parts.slice(0, -1), async () => {
        const dir = await dirAt(parts.slice(0, -1), false);
        if (!dir) return null;
        try { await dir.removeEntry(parts[parts.length - 1]); } catch (e) { if (e.name !== 'NotFoundError') throw e; return null; }
        return true;
      });
    },
    async removeTree(prefix) {
      const parts = split(prefix);
      if (!parts.length) { forget(''); for await (const [name] of root.entries()) await root.removeEntry(name, { recursive: true }); return; }
      await fresh(parts.slice(0, -1), async () => {
        forget(parts.join('/'));
        const dir = await dirAt(parts.slice(0, -1), false);
        if (!dir) return null;
        try { await dir.removeEntry(parts[parts.length - 1], { recursive: true }); } catch (e) { if (e.name !== 'NotFoundError') throw e; return null; }
        return true;
      });
    },
    async rename(from, to) {
      const src = await fresh(dirOf(from), () => fileAt(from, false));
      if (!src) throw new Error(`rename: ${from} does not exist`);
      const toParts = split(to);
      const destDir = await fresh(toParts.slice(0, -1), () => dirAt(toParts.slice(0, -1), true), () => false);
      await fs.remove(to);
      if (typeof src.handle.move === 'function') {
        try { await src.handle.move(destDir, toParts[toParts.length - 1]); return; } catch { /* fall back to copy */ }
      }
      await fs.write(to, await fs.read(from));
      await fs.remove(from);
    },
  };

  /** Write one file through the cached folders (fs.write retries it once when a folder went stale). */
  async function writeFile(path, data) {
    const given = toBytes(data);
    // Safari's createWritable() writes the whole buffer behind a view, not the view (WebKit 27.2, checked 25 December 2026), and
    // the glif writer gives views on one block of 16 MB: every glyph's file then held most of the font. So only whole buffers go.
    const bytes = given.byteLength === given.buffer.byteLength ? given : given.slice();
    const { handle } = await fileAt(path, true);
    // createWritable() first: with many writes in flight it measured about
    // twice as fast as a sync access handle per file in Chromium (#190).
    if (typeof handle.createWritable !== 'function' && syncAccess) {
      const h = await handle.createSyncAccessHandle();
      try { h.truncate(0); h.write(bytes, { at: 0 }); h.flush(); } finally { h.close(); }
      return;
    }
    const w = await handle.createWritable();
    await w.write(bytes);
    await w.close();
  }
  return fs;
}

/** A view of an fs rooted at a sub-folder. */
export function subFS(fs, base) {
  const b = normalize(base);
  const at = (p) => normalize(`${b}/${p}`);
  const strip = (p) => p.slice(b.length + 1);
  return {
    async list(prefix = '') { return (await fs.list(at(prefix))).map(strip); },
    children: (p = '') => fs.children(at(p)),
    read: (p) => fs.read(at(p)),
    stamp: (p) => fs.stamp(at(p)),
    write: (p, d) => fs.write(at(p), d),
    remove: (p) => fs.remove(at(p)),
    removeTree: (p) => fs.removeTree(at(p)),
    rename: (a, c) => fs.rename(at(a), at(c)),
  };
}

/**
 * The OPFS folder a store keeps its projects in. With no scope it is the OPFS
 * root, as always. A static preview passes its own scope (such as pr-12), so
 * previews that share one web origin never read or write each other's projects:
 * they live under previews/<scope>/.
 */
export async function opfsRoot(scope = null, storage = navigator.storage) {
  const root = await storage.getDirectory();
  if (!scope) return root;
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(scope)) throw new Error(`Bad storage scope ${JSON.stringify(scope)}: use lower-case letters, digits and hyphens.`);
  const previews = await root.getDirectoryHandle('previews', { create: true });
  return previews.getDirectoryHandle(scope, { create: true });
}
