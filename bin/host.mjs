// The Node host for the outside doors: a Stemma session on a .stemma folder on disk, for the stemma
// binary and the MCP server (docs/design/agent-tool-api.md, "Doors"). It reuses the browser's own path
// for a linked folder: the folder is read into a project store held in memory and opened linked, so a
// save writes only the files Stemma changed, and a file changed on disk since it was read is a conflict,
// never overwritten. Unlike the browser, a save with a conflict writes nothing at all.
//
//   const host = await openHost({ folder: 'Brisa.stemma', surface: 'claude-code', caller: 'shell' })
//   await host.run('apply inkTrap n --depth 0.5stem')   // one command line, as that caller
//   await host.files.save()
//
// Node only (node:fs), so it lives outside src/, whose code also runs in the page.

import { readFile, writeFile, mkdir, rm, rename, readdir, stat, lstat, realpath } from 'node:fs/promises';
import { join, resolve, basename, dirname, extname, sep } from 'node:path';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createFileService } from '../src/store/files.js';
import { createProjectStore } from '../src/store/store.js';
import { createMemoryFS } from '../src/store/fs.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { useSurface } from '../src/surfaces/index.js';

/**
 * The six-method file system adapter (src/store/fs.js) over a folder on disk. Every path stays inside
 * root: a path with "..", an absolute path, or one that resolves through a link to outside is refused.
 * @param {string} root
 */
export function createNodeFS(root) {
  const base = resolve(root);
  /** The absolute path of a '/'-separated path under root, or an error. @param {string} p */
  const at = (p) => {
    const parts = String(p).split('/').filter((x) => x && x !== '.');
    if (parts.some((x) => x === '..' || x.includes('\\'))) throw new Error(`${p}: a path in the project folder may not leave it`);
    return join(base, ...parts);
  };
  /**
   * Refuse a path that a link takes outside root. The leaf may be missing (a write makes it), so the
   * nearest folder that exists is checked; a link at the leaf must resolve, inside root.
   * @param {string} abs
   */
  const inside = async (abs) => {
    const top = await realpath(base).catch(() => base);
    const within = (/** @type {string} */ real) => real === top || real.startsWith(top + sep);
    let leaf = null;
    try { leaf = await lstat(abs); } catch (err) { if (/** @type {any} */ (err).code !== 'ENOENT') throw err; }
    if (leaf?.isSymbolicLink()) {
      const real = await realpath(abs).catch(() => null);
      if (!real || !within(real)) throw new Error(`${abs}: a link that leads outside the project folder ${base}; Stemma reads and writes only inside it`);
      return abs;
    }
    // The nearest folder that exists, followed through any link; above root (a folder not made yet), nothing to follow.
    let dir = leaf ? abs : dirname(abs);
    while (dir === base || dir.startsWith(base + sep)) {
      let real = null;
      try { real = await realpath(dir); } catch (err) { if (/** @type {any} */ (err).code !== 'ENOENT') throw err; }
      if (real) {
        if (!within(real)) throw new Error(`${abs}: links outside the project folder ${base}; Stemma reads and writes only inside it`);
        return abs;
      }
      dir = dirname(dir);
    }
    return abs;
  };
  /** Every file under a folder, as '/'-separated paths relative to root. @param {string} dir @param {string} rel */
  const walk = async (dir, rel) => {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch (err) { if (/** @type {any} */ (err).code === 'ENOENT') return []; throw err; }
    const out = [];
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) out.push(...await walk(join(dir, e.name), r));
      else if (e.isFile()) out.push(r);
    }
    return out;
  };
  return {
    root: base,
    name: basename(base),
    /** @param {string} [prefix] */
    // A prefix that a link takes outside the folder is refused, as a read would be; the walk itself skips
    // links (a Dirent for one is neither a folder nor a file), so nothing outside is listed.
    async list(prefix = '') { const p = prefix.split('/').filter((x) => x && x !== '.').join('/'); return (await walk(p ? await inside(at(p)) : base, p)).sort(); },
    /** @param {string} p @returns {Promise<Uint8Array | null>} */
    async read(p) {
      try { return new Uint8Array(await readFile(await inside(at(p)))); } catch (err) { if (/** @type {any} */ (err).code === 'ENOENT' || /** @type {any} */ (err).code === 'EISDIR') return null; throw err; }
    },
    /** @param {string} p @param {string | Uint8Array} data */
    async write(p, data) { const abs = await inside(at(p)); await mkdir(dirname(abs), { recursive: true }); await writeFile(abs, data); },
    /** @param {string} p */
    async remove(p) { await rm(await inside(at(p)), { force: true }); },
    /** @param {string} prefix */
    // Whatever prefix normalises to the folder itself ('', '.', './') is refused, so nothing removes the project.
    async removeTree(prefix) { const abs = at(prefix); if (abs === base) throw new Error('removeTree: name a folder inside the project, not the project itself'); await rm(await inside(abs), { recursive: true, force: true }); },
    /** @param {string} from @param {string} to */
    async rename(from, to) { const a = await inside(at(from)), b = await inside(at(to)); await mkdir(dirname(b), { recursive: true }); await rename(a, b); },
  };
}

/** Whether a path exists. @param {string} p */
async function exists(p) {
  try { await stat(p); return true; } catch { return false; }
}

/**
 * The linked folder's writes held until the sync has run, so a save with a conflict writes nothing:
 * syncToLinked (src/store/storeLinked.js) writes file by file and only reports what it could not.
 * @param {ReturnType<typeof createNodeFS>} disk
 */
function bufferedFS(disk) {
  /** @type {Map<string, string | Uint8Array | null>} */
  const pending = new Map();
  return {
    list: disk.list, rename: disk.rename, removeTree: disk.removeTree,
    /** @param {string} p */
    async read(p) { if (pending.has(p)) { const d = pending.get(p); return d == null ? null : typeof d === 'string' ? new TextEncoder().encode(d) : d; } return disk.read(p); },
    /** @param {string} p @param {string | Uint8Array} d */
    async write(p, d) { pending.set(p, d); },
    /** @param {string} p */
    async remove(p) { pending.set(p, null); },
    async flush() { for (const [p, d] of pending) await (d == null ? disk.remove(p) : disk.write(p, d)); pending.clear(); },
  };
}

/** A store whose linked folder is a Node fs, as the store worker wraps a browser handle. @param {any} store */
function linkingStore(store) {
  let broken = false;
  return {
    ...store,
    /** @param {{ projectId: string, handle: ReturnType<typeof createNodeFS> }} args */
    async syncLinked({ projectId, handle }) {
      if (broken) throw new Error(`${handle.root} changed on disk while this session had it open, and nothing was written to it. Open the folder again and redo the change; this session's work is not in the folder.`);
      const buffer = bufferedFS(handle);
      const r = await store.syncLinked({ projectId, linkedFS: buffer });
      if (r.conflicts.length) {
        broken = true;
        throw new Error(`Not saved to ${handle.root}: ${r.conflicts.join(', ')} changed on disk since this session read the folder (the app or git, say), so nothing was written. Open the folder again and redo the change.`);
      }
      await buffer.flush();
      return r;
    },
  };
}

/** The files of a folder as [path, bytes] pairs, relative to it, cache/ left out. @param {ReturnType<typeof createNodeFS>} fs @param {string} [prefix] */
async function readFolder(fs, prefix = '') {
  const out = [];
  for (const p of await fs.list()) if (!/(^|\/)(cache\/|\.DS_Store$)/.test(p)) out.push([prefix ? `${prefix}/${p}` : p, /** @type {Uint8Array} */ (await fs.read(p))]);
  return out;
}

/**
 * Open a .stemma folder, or make one, as a session with a file service.
 *   folder: the .stemma folder. If it does not exist, from (a UFO, a designspace's folder, a .glyphs file,
 *   a .glyphspackage or a .stemma.zip) or family (a new family's name) makes it.
 *   surface: the surface this door is (src/surfaces/manifests/); caller: who its lines run as.
 *   out: where an export writes its files (default the current folder).
 * @param {{ folder: string, from?: string | null, family?: string | null, surface?: string, caller?: import('../src/core/policy.js').CallerKind, out?: string }} options
 */
export async function openHost({ folder, from = null, family = null, surface = 'claude-code', caller = 'shell', out = process.cwd() }) {
  useSurface(surface);
  const target = resolve(folder);
  if (!target.endsWith('.stemma')) throw new Error(`${folder}: give a .stemma folder, such as Brisa.stemma; to bring in a UFO or a .glyphs file, give it with --from`);
  const store = linkingStore(createProjectStore(createMemoryFS(), { locks: null }));
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  /** @type {string[]} */
  const exported = [];
  const files = createFileService({
    store, session,
    download: async (/** @type {Uint8Array} */ bytes, /** @type {string} */ fileName) => {
      const path = join(resolve(out), basename(fileName));
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes);
      exported.push(path);
    },
  });
  files.markSaved();
  const disk = createNodeFS(target);
  let opened;
  if (await exists(target) && !(await stat(target)).isDirectory()) throw new Error(`${folder} is a file; give a .stemma folder`);
  if (await exists(join(target, 'stemma.json'))) {
    if (from || family) throw new Error(`${folder} already holds a project; leave out --from and --new to open it`);
    opened = await files.openFiles({ files: await readFolder(disk), handle: disk, name: disk.name });
  } else if (await exists(target) && (await disk.list()).length) {
    throw new Error(`${folder} exists but holds no stemma.json; give an empty or new folder, or the .stemma folder of a project`);
  } else {
    if (from) opened = await openSource(files, resolve(from));
    else if (family) opened = await files.newFamily({ familyName: family });
    else throw new Error(`${folder} does not exist. Make it with --new "Family Name", or bring a font in with --from Font.ufo (a UFO, a designspace's folder, a .glyphs file, a .glyphspackage or a .stemma.zip)`);
    await mkdir(target, { recursive: true });
    await files.link(disk, disk.name);
    opened = { ...opened, created: target };
  }
  // The folder is this session's one project: a line that opens, starts, copies or deletes one would move
  // the session to a project in memory that no save writes to disk, so those are refused here.
  for (const [method, say] of /** @type {const} */ ([['open', 'open another project'], ['openFiles', 'open another folder'], ['openGlyphs', 'open a .glyphs file'], ['openZip', 'open a zip'], ['newFamily', 'start a new family'], ['saveAs', 'save a copy'], ['remove', 'delete a project'], ['freeStorage', 'free storage']])) {
    /** @type {any} */ (files)[method] = async () => { throw new Error(`The stemma binary works on one folder, ${target}; to ${say}, run stemma on that folder instead (--new "Family" or --from FONT makes one).`); };
  }
  return {
    session, files, opened, exported, folder: target,
    /**
     * Run one command line as this host's caller, until it settles.
     * @param {string} line
     */
    run(line) { return session.asCaller(caller, () => runCommand(session, line), { untilSettled: true }); },
  };
}

/** Bring a font in from a file or folder that is not a .stemma project. @param {any} files @param {string} path */
async function openSource(files, path) {
  if (!(await exists(path))) throw new Error(`--from ${path}: no such file or folder`);
  const name = basename(path);
  if ((await stat(path)).isDirectory()) return files.openFiles({ files: await readFolder(createNodeFS(path), name), name });
  const bytes = new Uint8Array(await readFile(path));
  if (extname(path) === '.glyphs') return files.openGlyphs({ bytes, name });
  if (extname(path) === '.zip') return files.openZip({ bytes, name });
  throw new Error(`--from ${name}: give a UFO or a folder with a designspace, a .glyphspackage, a .glyphs file or a .stemma.zip`);
}
