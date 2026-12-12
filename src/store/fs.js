// File system adapters with one small async interface, so the project code
// runs the same on OPFS, a folder the person linked, and memory (tests):
//
//   list(prefix)        every file path under prefix, recursively, '/'-separated
//   read(path)          Uint8Array, or null when the file does not exist
//   write(path, data)   creates folders as needed; data is text or bytes
//   remove(path)        a file; missing files are ignored
//   removeTree(prefix)  a folder and everything in it
//   rename(from, to)    replaces `to`

import { toBytes, normalize } from '../formats/filePaths.js';

export function createMemoryFS(initial = []) {
  const files = new Map();
  for (const [p, d] of initial) files.set(normalize(p), toBytes(d));
  const under = (prefix) => { const p = normalize(prefix); return (k) => !p || k === p || k.startsWith(p + '/'); };
  return {
    files,
    async list(prefix = '') { return [...files.keys()].filter(under(prefix)).sort(); },
    async read(path) { const d = files.get(normalize(path)); return d ? d.slice() : null; },
    async write(path, data) { files.set(normalize(path), toBytes(data).slice()); },
    async remove(path) { files.delete(normalize(path)); },
    async removeTree(prefix) { for (const k of [...files.keys()].filter(under(prefix))) files.delete(k); },
    async rename(from, to) { const d = files.get(normalize(from)); if (!d) throw new Error(`rename: ${from} does not exist`); files.set(normalize(to), d); files.delete(normalize(from)); },
  };
}

/**
 * An adapter over a FileSystemDirectoryHandle: the OPFS root from
 * navigator.storage.getDirectory(), or a folder from showDirectoryPicker().
 * In a worker on OPFS, pass { syncAccess: true } to write through
 * createSyncAccessHandle(), the fast path OPFS only offers in workers.
 */
export function createDirectoryFS(root, { syncAccess = false } = {}) {
  const split = (path) => normalize(path).split('/').filter(Boolean);

  async function dirAt(parts, create) {
    let d = root;
    for (const part of parts) {
      try { d = await d.getDirectoryHandle(part, { create }); } catch (e) { if (!create && (e.name === 'NotFoundError' || e.name === 'TypeMismatchError')) return null; throw e; }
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
      const dir = await dirAt(parts, false);
      if (!dir) return [];
      const out = [];
      await walk(dir, parts.join('/'), out);
      return out.sort();
    },
    async read(path) {
      const f = await fileAt(path, false);
      if (!f) return null;
      return new Uint8Array(await (await f.handle.getFile()).arrayBuffer());
    },
    async write(path, data) {
      const bytes = toBytes(data);
      const { handle } = await fileAt(path, true);
      if (syncAccess && typeof handle.createSyncAccessHandle === 'function') {
        const h = await handle.createSyncAccessHandle();
        try { h.truncate(0); h.write(bytes, { at: 0 }); h.flush(); } finally { h.close(); }
        return;
      }
      const w = await handle.createWritable();
      await w.write(bytes);
      await w.close();
    },
    async remove(path) {
      const parts = split(path);
      const dir = await dirAt(parts.slice(0, -1), false);
      if (!dir) return;
      try { await dir.removeEntry(parts[parts.length - 1]); } catch (e) { if (e.name !== 'NotFoundError') throw e; }
    },
    async removeTree(prefix) {
      const parts = split(prefix);
      if (!parts.length) { for await (const [name] of root.entries()) await root.removeEntry(name, { recursive: true }); return; }
      const dir = await dirAt(parts.slice(0, -1), false);
      if (!dir) return;
      try { await dir.removeEntry(parts[parts.length - 1], { recursive: true }); } catch (e) { if (e.name !== 'NotFoundError') throw e; }
    },
    async rename(from, to) {
      const src = await fileAt(from, false);
      if (!src) throw new Error(`rename: ${from} does not exist`);
      const toParts = split(to);
      const destDir = await dirAt(toParts.slice(0, -1), true);
      await fs.remove(to);
      if (typeof src.handle.move === 'function') {
        try { await src.handle.move(destDir, toParts[toParts.length - 1]); return; } catch { /* fall back to copy */ }
      }
      await fs.write(to, await fs.read(from));
      await fs.remove(from);
    },
  };
  return fs;
}

/** A view of an fs rooted at a sub-folder. */
export function subFS(fs, base) {
  const b = normalize(base);
  const at = (p) => normalize(`${b}/${p}`);
  const strip = (p) => p.slice(b.length + 1);
  return {
    async list(prefix = '') { return (await fs.list(at(prefix))).map(strip); },
    read: (p) => fs.read(at(p)),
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
