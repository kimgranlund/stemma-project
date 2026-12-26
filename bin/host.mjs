// The Node host for the outside doors: a Stemma session on a .stemma folder on disk, for the stemma
// binary and the MCP server (docs/design/agent-tool-api.md, "Doors"). It reuses the browser's own path
// for a linked folder: the folder is read into a project store held in memory and opened linked, so a
// save writes only the files Stemma changed, and a file changed on disk since it was read is never
// overwritten. Unlike the browser, a save that finds the folder changed on disk reads it again: when no
// file Stemma would write changed there it saves, and otherwise it writes none of its changes, only what
// the folder had in originals/ and lost; either way the
// session then holds the font as it is on disk, with its open proposals rebuilt on it (issue #364). A file that somebody
// saves while the save writes stays: what the save had written is put back, and it compares again with the folder as it is
// then (#994). A save that the disk stops leaves what it had written, and the next one does the rest.
//
//   const host = await openHost({ folder: 'Brisa.stemma', surface: 'claude-code', caller: 'shell' })
//   await host.run('apply inkTrap n --depth 0.5stem')   // one command line, as that caller
//   await host.files.save()
//
// Node only (node:fs), so it lives outside src/, whose code also runs in the page.

import { readFile, writeFile, mkdir, rm, rename, readdir, stat, lstat, realpath, access, chmod, constants } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, resolve, basename, dirname, extname, sep } from 'node:path';
import { nodeCollections } from './collections.mjs';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createFileService } from '../src/store/files.js';
import { createProjectStore } from '../src/store/store.js';
import { createMemoryFS } from '../src/store/fs.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { useSurface } from '../src/surfaces/index.js';
import { hashBytes } from '../src/formats/filePaths.js';
import { isJoined } from '../src/store/originalsJoin.js';
import { keptDigest } from '../src/store/originals.js';
import { findProjectRoot } from '../src/store/project.js';
import { oneLine } from './terminal.mjs';

/** A file replaceFile was writing, by its path: a dot, eight digits and the ending a save's own unfinished files have (src/store/project.js, TMP). */
const UNFINISHED = /(^|\/)\.[0-9a-f]{8}\.stemma-tmp$/;
/** Refusals of a new file or a rename beside a file that may itself be written: the folder's permissions, another program's lock, a mount, a path with no room for the new file's name. */
const NO_RENAME = new Set(['EACCES', 'EPERM', 'EBUSY', 'EXDEV', 'ENAMETOOLONG']);
/**
 * Where a project keeps the copy of a file that is written in place, for as long as that takes (#943): cache/, which git, a zip,
 * the app's sync and the reading of a folder all pass over. A copy is one line of JSON, { inPlace: 1, file, was, now }, then the old
 * bytes (as many as was says; null: there was no file) and the new ones (now). One of another length was never whole.
 */
const ASIDE = 'cache/in-place/';
/** @param {string} abs */
const isOld = async (abs) => { const s = await stat(abs).catch(() => null); return !!s && Date.now() - s.mtimeMs > 60_000; };
/** Take a copy away; where a folder lets nothing go it is emptied, so it says nothing any more. @param {string} abs */
const dropCopy = (abs) => rm(abs, { force: true }).catch(() => writeFile(abs, '')).catch(() => {}); // one that stays all the same changes nothing: it is only read against the file

/**
 * Write a file so that a stop at any point leaves the old one or the new one, never a part (#900): the bytes go to a new
 * file in the same folder, which then takes the name. A link stays a link, and the file it leads to is replaced; the
 * permissions stay, and a file that may not be written is refused as before. Where the folder takes no new file or
 * rename, the file is written in place, and put back as it was (a new one removed) when that fails; keep has then put both
 * aside first, for when the process ends, and answers how to take that away.
 * @param {string} path @param {string | Uint8Array} data @param {(old: Uint8Array | null, data: string | Uint8Array) => Promise<() => Promise<void>>} keep
 */
async function replaceFile(path, data, keep) {
  const abs = await realpath(path).catch(() => path);
  const was = await stat(abs).catch(() => null);
  if (was) await access(abs, constants.W_OK);
  // A short name of its own: a glyph's file name can be as long as a name may be.
  const tmp = join(dirname(abs), `.${randomUUID().slice(0, 8)}.stemma-tmp`);
  try {
    await writeFile(tmp, data, { flag: 'wx' });
    if (was) await chmod(tmp, was.mode & 0o777);
    await rename(tmp, abs);
  } catch (err) {
    const { code } = /** @type {any} */ (err);
    if (code !== 'EEXIST') await rm(tmp, { force: true }).catch(() => {}); // one that was there is not this write's; the write's own error is the one to report
    if (!NO_RENAME.has(code)) throw err;
    const old = was && await readFile(abs);
    const done = await keep(old, data);
    // What cannot be put back either stays aside, for the next save.
    try { await writeFile(abs, data); } catch (e) { await (old ? writeFile(abs, old) : rm(abs, { force: true })).then(done, () => {}); throw e; }
    await done();
  }
}

/**
 * The file system adapter (src/store/fs.js) over a folder on disk. Every path stays inside
 * root: a path with "..", an absolute path, or one that resolves through a link to outside is refused.
 * aside: root is a project's folder, so what is written in place there is first kept in its cache/.
 * @param {string} root @param {{ aside?: boolean }} [opts]
 */
export function createNodeFS(root, { aside = false } = {}) {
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
  /** Keep the bytes of a file about to be written in place. Where cache/ refuses too, nothing is kept; a full disk stops the write. @param {string} p @returns {Parameters<typeof replaceFile>[2]} */
  const keepAside = (p) => async (old, data) => {
    if (!aside) return async () => {};
    const now = Buffer.from(data), file = at(p).slice(base.length + 1).split(sep).join('/');
    let copy = '';
    try {
      copy = await inside(at(`${ASIDE}${randomUUID().slice(0, 8)}`));
      await mkdir(dirname(copy), { recursive: true });
      await writeFile(copy, Buffer.concat([Buffer.from(`${JSON.stringify({ inPlace: 1, file, was: old && old.length, now: now.length })}\n`), old ?? Buffer.alloc(0), now]), { flag: 'wx', mode: 0o600 });
      return () => dropCopy(copy);
    } catch (err) {
      const { code } = /** @type {any} */ (err);
      if (copy && code !== 'EEXIST') await dropCopy(copy);
      if (!code || NO_RENAME.has(code) || code === 'ENOTDIR' || code === 'EEXIST') return async () => {}; // no code: cache/ is a link that leads outside
      throw err;
    }
  };
  /** Every file under a folder, as '/'-separated paths relative to root. @param {string} dir @param {string} rel */
  const walk = async (dir, rel) => {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch (err) { if (/** @type {any} */ (err).code === 'ENOENT') return []; throw err; }
    const out = [];
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) for (const f of await walk(join(dir, e.name), r)) out.push(f); // not a spread: a font can have more files than a call takes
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
    /** The names directly in a folder, each folder's with a trailing '/', as fs.js children. @param {string} [prefix] */
    async children(prefix = '') {
      const p = prefix.split('/').filter((x) => x && x !== '.').join('/');
      let entries;
      try { entries = await readdir(p ? await inside(at(p)) : base, { withFileTypes: true }); } catch (err) { if (/** @type {any} */ (err).code === 'ENOENT' || /** @type {any} */ (err).code === 'ENOTDIR') return []; throw err; }
      return entries.filter((e) => e.isFile() || e.isDirectory()).map((e) => (e.isDirectory() ? `${e.name}/` : e.name)).sort();
    },
    /** @param {string} p @returns {Promise<Uint8Array | null>} */
    async read(p) {
      try { return new Uint8Array(await readFile(await inside(at(p)))); } catch (err) { if (/** @type {any} */ (err).code === 'ENOENT' || /** @type {any} */ (err).code === 'EISDIR') return null; throw err; }
    },
    /** Its size, and when it was last changed in any way, a new name or a new date included. @param {string} p @returns {Promise<string | null>} */
    async stamp(p) { const s = await stat(await inside(at(p))).catch(() => null); return s && `${s.size}:${s.ino}:${s.ctimeMs}`; },
    /** @param {string} p @param {string | Uint8Array} data */
    async write(p, data) { const abs = await inside(at(p)); await mkdir(dirname(abs), { recursive: true }); await replaceFile(abs, data, keepAside(p)); },
    /** Remove a file a stopped process left unfinished. One younger than a minute may be another process's, still at work. @param {string} p */
    async sweep(p) { const abs = await inside(at(p)); if (await isOld(abs)) await rm(abs, { force: true }); },
    /**
     * What a write in place that stopped left of its file, by the copy it kept (#943): null when the file is whole or not begun, or
     * the copy is not whole; its bytes, the new ones or those that were being put back, when the file is a part of them; and
     * bytes null when it is anything else, which is somebody's change and stays. mend: the file gets its bytes, and the copy
     * goes. A copy that mends nothing goes when it is older than a minute, since its write may only be starting; a later version's stays, for that version.
     * @param {string} p @param {boolean} mend @returns {Promise<{ file: string, bytes: Uint8Array | null } | null>}
     */
    async stopped(p, mend) {
      const copy = await inside(at(p)), raw = await readFile(copy).catch(() => Buffer.alloc(0)), end = raw.indexOf(10) + 1;
      let found = null, later = false;
      try {
        const { inPlace, file, was, now } = JSON.parse(raw.toString('utf8', 0, end));
        later = inPlace > 1;
        if (inPlace === 1 && end + was + now === raw.length) found = { file, abs: await inside(at(file)), old: was === null ? null : raw.subarray(end, end + was), next: raw.subarray(end + was) };
      } catch { /* not whole, no copy at all, or of a file outside the project: passed over */ }
      const is = found && await readFile(found.abs).catch(() => null);
      const begun = !!found && !(is ? is.equals(found.next) || (found.old && is.equals(found.old)) : !found.old);
      const bytes = begun && is ? [found?.next, found?.old].find((b) => b && is.equals(b.subarray(0, is.length))) : null;
      // Not cut to nothing first: beside a process that still writes the same bytes, or when this one is killed, the file only grows.
      if (mend && found && bytes) await writeFile(found.abs, bytes, { flag: 'r+' });
      if (mend && !later && (bytes || await isOld(copy))) await dropCopy(copy);
      return found && begun ? { file: found.file, bytes: bytes ? new Uint8Array(bytes) : null } : null;
    },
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
 * The linked folder's writes held until the sync has run, so a save with a conflict writes none of its changes:
 * syncToLinked (src/store/storeLinked.js) writes file by file and only reports what it could not.
 * @param {ReturnType<typeof createNodeFS>} disk
 */
function bufferedFS(disk) {
  /** @type {Map<string, string | Uint8Array | null>} */
  const pending = new Map();
  /** @type {Map<string, string | null>} */
  const seen = new Map();
  /** @type {Array<[string, string | null]>} */
  const done = [];
  const bytesOf = (/** @type {string | Uint8Array} */ d) => (typeof d === 'string' ? new TextEncoder().encode(d) : d);
  return {
    list: disk.list, children: disk.children, rename: disk.rename, removeTree: disk.removeTree,
    /** Each file the sync read from disk, with its hash as read then (null: not there). */
    seen,
    /** Each path flush has written or removed, also when it then failed, with the hash of what was written (null: removed). */
    done,
    /** @param {string} p */
    async read(p) {
      if (pending.has(p)) { const d = pending.get(p); return d == null ? null : bytesOf(d); }
      const d = await disk.read(p);
      seen.set(p, d ? hashBytes(d) : null);
      return d;
    },
    /** Null for a file that is still held, so the next sync reads it once. @param {string} p */
    async stamp(p) { return pending.has(p) ? null : disk.stamp(p); },
    /** @param {string} p @param {string | Uint8Array} d */
    async write(p, d) { pending.set(p, d); },
    /** @param {string} p */
    async remove(p) { pending.set(p, null); },
    /**
     * Write what was held, except the paths skip names; returns done. Each file that was read is looked at again before the
     * first is written, and once more right before it is replaced. One that somebody saved meanwhile stays: what was written
     * before it is put back, and the error says moved, so the caller can compare again (#994). A kept file is what its name
     * says, so it is written whatever is there, and stays.
     * @param {(p: string) => boolean} [skip]
     * @returns {Promise<Array<[string, string | null]>>}
     */
    async flush(skip = () => false) {
      const held = [...pending].filter(([p]) => !skip(p));
      /** The bytes there now, or an error when they are not the ones the sync read; a kept file is not read. @param {string} p */
      const asRead = async (p) => {
        if (isJoined(p) && keptDigest(p)) return null;
        const now = await disk.read(p);
        if (seen.has(p) && (now && hashBytes(now)) !== seen.get(p)) throw Object.assign(new Error(p), { moved: p });
        return now;
      };
      /** @type {Map<string, Uint8Array | null>} */
      const old = new Map();
      try {
        for (const [p] of held) await asRead(p);
        for (const [p, d] of held) {
          old.set(p, await asRead(p));
          await (d == null ? disk.remove(p) : disk.write(p, d));
          done.push([p, d == null ? null : hashBytes(bytesOf(d))]);
        }
      } catch (err) {
        const { moved } = /** @type {any} */ (err);
        if (!moved) throw err;
        // Last written, first put back, up to one that somebody saved over since or that the disk refuses; the ones written before
        // that stay. What this save made new goes last, and only when all of those are back: a glyph list that stayed can name it,
        // and one that is back does not, so no list names a file that is gone.
        const mine = done.splice(0), stay = new Set();
        let stuck = false;
        const isNew = (/** @type {[string, string | null]} */ [p]) => old.get(p) == null;
        for (const e of [...mine.filter((x) => !isNew(x)).reverse(), ...mine.filter(isNew).reverse()]) {
          const [p, h] = e, was = old.get(p) ?? null;
          if (!stuck && !isJoined(p)) {
            const now = await disk.read(p).catch(() => null);
            stuck = (now && hashBytes(now)) !== h || !await (was ? disk.write(p, was) : disk.remove(p)).then(() => true, () => false);
          }
          if (stuck || isJoined(p)) stay.add(e);
        }
        done.push(...mine.filter((e) => stay.has(e)));
        const left = done.filter(([p]) => !isJoined(p)).length;
        throw Object.assign(new Error(`Not saved to ${disk.root}: ${moved} changed on disk while this save ran, so it was left as it is${left ? `, and ${left} other file${left === 1 ? ' was' : 's were'} written before it` : ' and none of its changes were written'}. Save again.`), { moved });
      }
      pending.clear();
      return done;
    },
  };
}

/**
 * What a save found when the folder had changed on disk since this session read it, and what the reload
 * made of the session: sent with the save's result, or as the refusal's text.
 * @typedef {{ changed: string[], proposals: { proposal: string, was?: string, why: string, changedSince?: string[], note?: string, again?: boolean }[], closed: { was: string, why: string }[], dropped: { was: string, why: string, problem: string }[], edits: string[], note?: string }} Reloaded
 */

/**
 * A store whose linked folder is a Node fs, as the store worker wraps a browser handle. Before a sync it
 * compares the folder with the baseline (the files as this session last read or wrote them). When the
 * folder changed (the designer saved in the app or the shell, git checked out), each changed file is one
 * of three things: changed there only, changed the same way by both, or changed differently by both. Only
 * the last is a conflict. With none, the files Stemma changed are written; with any, only what was gone or spoiled in originals/. Then
 * link.reload reads the folder again, so the session, the store's copy and the baseline are the folder as
 * it is: a later save can never write this session's older copy of a file over a newer one.
 * A save that is refused, that stops part way in the folder, or whose reload fails, leaves the baseline saying what is in the folder: as it
 * was, plus the files this save did write. The store's sync alone would record every file it meant to write.
 * @param {any} store
 * @param {{ list: (prefix?: string) => Promise<string[]>, write: (path: string, data: string) => Promise<void> }} mem the file system the store keeps its projects in
 * @param {{ reload: null | ((found: { changed: string[], conflicts: string[], baseline: Record<string, string> }) => Promise<Reloaded>), synced: () => void, stopped: boolean, partly: boolean, wrote: boolean, onStopped: (text: string) => void }} link set by openHost once the session exists; stopped: the last sync
 *   did not finish, so the folder may lack changes the session counts as saved; partly: some of its files
 *   were written; wrote: a sync has written to the folder; onStopped: as openHost's
 */
function linkingStore(store, mem, link) {
  /** Write the baseline of a project in the store. @param {string} projectId @param {Record<string, string>} state */
  const setBaseline = async (projectId, state) => {
    const root = findProjectRoot(await mem.list(`projects/${projectId}/`));
    if (root != null) await mem.write(`${root}/cache/linked.json`, JSON.stringify(state));
  };
  /** @param {{ projectId: string, handle: ReturnType<typeof createNodeFS> }} args */
  const syncOnce = async ({ projectId, handle }, /** @type {boolean[]} */ earlier = []) => {
    /** @type {Record<string, string>} */
    const baseline = JSON.parse((await store.readFiles({ projectId, paths: ['cache/linked.json'] }))[0]?.[1] ?? '{}');
    link.stopped = true; // until this sync ends well, or the session holds what the folder holds
    const partly = link.partly;
    const onDisk = new Map((await readFolder(handle, '', { sweep: true, joined: false, onStopped: link.onStopped })).map(([p, d]) => [p, hashBytes(d)]));
    const buffer = bufferedFS(handle);
    const r = await store.syncLinked({ projectId, linkedFS: buffer });
    const wasThere = (/** @type {string} */ p) => buffer.seen.get(p) != null;
    /** The baseline with what this save has written to the folder. */
    const written = () => {
      const state = { ...baseline };
      for (const [p, h] of buffer.done) { if (h == null) delete state[p]; else state[p] = h; }
      return state;
    };
    // A write that fails leaves the rest of the files for the next save, which would else take them for deleted there (#889).
    const flush = (/** @type {((p: string) => boolean) | undefined} */ skip) => buffer.flush(skip)
      .catch(async (err) => { if (err.moved) err.back = buffer.done.filter(([p]) => isJoined(p) && p in baseline).map(([p]) => wasThere(p)); link.partly ||= buffer.done.some(([p]) => !isJoined(p)); await setBaseline(projectId, written()); throw err; })
      .finally(() => { link.wrote ||= buffer.done.length > 0; });
    // The sync read each file it compares after the folder was read above. Where one changed in that
    // moment, the later reading is the one that counts, so such a file is compared like any other.
    for (const [p, h] of buffer.seen) { if (h == null) onDisk.delete(p); else onDisk.set(p, h); }
    // originals/ is nobody's change: the sync joined it, and what is gone there is written again.
    const changed = [...new Set([...Object.keys(baseline), ...onDisk.keys()])].filter((p) => !isJoined(p) && (onDisk.get(p) ?? null) !== (baseline[p] ?? null)).sort();
    if (!link.reload) { await flush(); link.synced(); link.stopped = link.partly = false; return r; } // the folder as openHost just made it
    // A folder without its manifest is not a project: reading it again would open it as a font to copy,
    // unlinked, so it is refused before anything is written, and the baseline stays as it was.
    if (!onDisk.has('stemma.json')) { await setBaseline(projectId, baseline); throw new Error(noProjectText(handle.root)); }
    if (!changed.length) {
      // The folder is as this session left it; a sync conflict then cannot be, and is refused all the same.
      if (r.conflicts.length) { await setBaseline(projectId, baseline); throw Object.assign(new Error(`Not saved to ${handle.root}: ${r.conflicts.join(', ')} changed on disk while this save ran, so nothing was written. Save again.`), { moved: r.conflicts[0] }); }
      await flush();
      link.synced();
      link.stopped = link.partly = false;
      return r;
    }
    // The store's copy of each changed file, as this save left it: the same as the baseline when Stemma did not touch it.
    const ours = new Map((await store.readFiles({ projectId, paths: changed, bytes: true })).map((/** @type {[string, Uint8Array]} */ [p, d]) => [p, hashBytes(d)]));
    const differs = changed.filter((p) => { const mine = ours.get(p) ?? null; return mine !== (onDisk.get(p) ?? null) && mine !== (baseline[p] ?? null); });
    // A file the sync would not write that is not among the changed ones cannot be; it counts as a conflict too.
    const conflicts = [...new Set([...differs, ...r.conflicts.filter((/** @type {string} */ p) => !changed.includes(p))])].sort();
    // With no conflict, Stemma's own changes are written; a file changed on disk alone is left as it is there
    // (the sync would write the store's older copy back where the designer deleted a file).
    // A save that is refused still gives the folder back what it had in originals/ and lost: no other copy outlives this process.
    // Of what is there still, only a kept file goes back to what its name says; a record that somebody changed stays.
    const flushed = await flush(conflicts.length ? (p) => !(isJoined(p) && p in baseline && (keptDigest(p) || !wasThere(p))) : (p) => changed.includes(p));
    const back = backText([...earlier, ...flushed.map(([p]) => wasThere(p))]);
    const state = written();
    await setBaseline(projectId, state);
    if (!conflicts.length) link.synced();
    let reloaded;
    try {
      reloaded = await link.reload({ changed, conflicts, baseline });
    } catch (err) {
      // The store took the folder's files before one failed to parse, and lost its baseline with them.
      await setBaseline(projectId, state);
      await store.freeStorage().catch(() => {});
      throw new Error(unreadText(handle.root, { changed, conflicts, written: flushed.map(([p]) => p), back }, /** @type {Error} */ (err)));
    }
    link.stopped = link.partly = false;
    // Reading the folder again moved the store's older copy of the project to its trash (importFiles):
    // empty it, so a server that runs for days does not keep one copy per reload.
    await store.freeStorage().catch(() => {});
    if (conflicts.length) throw new Error(conflictText(handle.root, conflicts, reloaded, partly, back));
    return { ...r, written: flushed.map(([p]) => p), conflicts: [], reloaded };
  };
  return {
    ...store,
    /**
     * A file somebody saved while the sync ran is compared again with the folder as it is now, so it is a change on disk like
     * any other, and the save is refused as for one made before it. When a file goes on changing, the error stands.
     * @param {Parameters<typeof syncOnce>[0]} args
     */
    async syncLinked(args) {
      try { return await syncOnce(args); } catch (err) {
        if (!(/** @type {any} */ (err).moved) || link.partly) throw err;
        return syncOnce(args, /** @type {any} */ (err).back); // what the first try gave originals/ back is said too
      }
    },
  };
}

/** A short list for a message: the first few, then how many more. @param {string[]} items @param {number} [most] */
const some = (items, most = 8) => (items.length > most ? `${items.slice(0, most).join(', ')} and ${items.length - most} more` : items.join(', '));

/** The lines that say what a reload made of the open proposals. @param {Reloaded} r */
function proposalLines(r) {
  const out = [];
  const moved = r.proposals.filter((p) => p.was);
  if (moved.length) out.push(`Open proposals, opened again beside the font as it is on disk: ${moved.map((p) => `${p.was} is now ${p.proposal} (${p.why})`).join('; ')}.`);
  const added = r.proposals.filter((p) => !p.was && !p.again);
  if (added.length) out.push(`Proposals saved in the folder meanwhile: ${added.map((p) => `${p.proposal} (${p.why})`).join('; ')}.`);
  const again = r.proposals.filter((p) => !p.was && p.again);
  if (again.length) out.push(`Still open in the folder, so open here again (an accept here that was not saved is undone with the session's edits): ${again.map((p) => `${p.proposal} (${p.why})`).join('; ')}.`);
  if (r.closed.length) out.push(`Accepted or rejected elsewhere, so closed here: ${r.closed.map((p) => `${p.was} (${p.why})`).join('; ')}.`);
  if (r.dropped.length) out.push(`No longer apply and were dropped: ${r.dropped.map((p) => `${p.was} (${p.why}): ${p.problem}`).join('; ')}.`);
  return out;
}

/** What a refused save wrote, all of it in originals/, or ''. @param {boolean[]} back for each file, whether something else was there under its name */
function backText(back) {
  const changed = back.filter(Boolean).length;
  if (!back.length) return '';
  return `none of its changes were written.${changed < back.length ? ' What was gone from originals/ there is back.' : ''}${changed ? ` ${changed === 1 ? '1 file in originals/ there had been changed and is' : `${changed} files in originals/ there had been changed and are`} again as before.` : ''}`;
}

/** Why a save with a conflict wrote nothing, and where the session stands now. @param {string} root @param {string[]} conflicts @param {Reloaded} r @param {boolean} partly an earlier save had stopped part way @param {string} back what it put back in originals/, or '' */
function conflictText(root, conflicts, r, partly, back) {
  return [
    `Not saved to ${root}: ${some(conflicts)} changed on disk since this session read the folder (the app, the shell or git, say) and this session changed ${conflicts.length === 1 ? 'it' : 'them'} too, so ${back || 'nothing was written.'}`,
    'The session now holds the font as it is on disk.',
    r.edits.length ? `Its edits since the last save ${partly ? 'are only partly in the folder, since a save before this one stopped part way,' : 'are not in the folder'} and were dropped: ${some(r.edits)}. ${partly ? 'Look at the font as it is now, and redo what is missing.' : 'Redo them on the font as it is now.'}` : '',
    ...proposalLines(r),
    'Handles from before ($c sets, $q questions) are gone. Save again to write the open proposals.',
  ].filter(Boolean).join(' ');
}

/** Why a folder that lost its manifest is not saved to or read again. @param {string} root */
function noProjectText(root) {
  return `Not saved: ${root} no longer holds a stemma.json (the folder was emptied, moved or checked out without it), so it is not a Stemma project and nothing was written. The session keeps its font, its edits and its open proposals. Put the folder back as it was (git checkout, say) and save again.`;
}

/**
 * A save whose reload failed: what was and was not written, the file that could not be read, and where the session stands.
 * @param {string} root @param {{ changed: string[], conflicts: string[], written: string[], back: string }} found @param {Error} err
 */
function unreadText(root, { changed, conflicts, written, back }, err) {
  const wrote = conflicts.length
    ? `Not saved to ${root}: ${some(conflicts)} changed on disk since this session read the folder and this session changed ${conflicts.length === 1 ? 'it' : 'them'} too, so ${back || 'nothing was written.'}`
    : written.length
      ? `${written.length} file${written.length === 1 ? ' was' : 's were'} written to ${root} (${some(written)}), and nothing else.`
      : `Nothing needed writing to ${root}.`;
  return `${wrote} The folder had changed on disk (${some(changed)}) and could not be read again: ${err.message}. The session still holds the font as it was before the save, with its edits and open proposals, and not what changed on disk. Fix that file and save again.`;
}

/** The files of a folder as [path, bytes] pairs, relative to it, cache/ and unfinished files left out, and a file that a stopped write in place left half written read from its copy; sweep: those are removed and mended; joined: with the files of originals/; onStopped: told of each such file. @param {ReturnType<typeof createNodeFS>} fs @param {string} [prefix] @param {{ sweep?: boolean, joined?: boolean, onStopped?: (text: string) => void }} [opts] */
async function readFolder(fs, prefix = '', { sweep = false, joined = true, onStopped = () => {} } = {}) {
  const out = [], paths = await fs.list(), whole = new Map();
  for (const p of paths) if (p.startsWith(ASIDE)) {
    const left = await fs.stopped(p, sweep);
    if (left?.bytes) whole.set(left.file, left.bytes);
    if (left) onStopped(!left.bytes ? `A save that stopped may have left ${left.file} half written. It has changed since, so it was left as it is.`
      : `${left.file} was left half written by a save that stopped. ${sweep ? `It is whole again, from the copy in ${ASIDE}.` : `It was read whole from the copy in ${ASIDE}, and the next save writes it whole.`}`);
  }
  for (const p of paths) if (UNFINISHED.test(p)) { if (sweep) await fs.sweep(p); } else if (!/(^|\/)(cache\/|\.DS_Store$)/.test(p) && (joined || !isJoined(p))) out.push([prefix ? `${prefix}/${p}` : p, /** @type {Uint8Array} */ (whole.get(p) ?? await fs.read(p))]);
  return out;
}

/**
 * Open a .stemma folder, or make one, as a session with a file service.
 *   folder: the .stemma folder. If it does not exist, from (a UFO, a designspace's folder, a .glyphs file,
 *   a .glyphspackage or a .stemma.zip) or family (a new family's name) makes it.
 *   surface: the surface this door is (src/surfaces/manifests/); caller: who its lines run as.
 *   A CI run (caller 'ci') keeps the shell's surface: it is the same host with the same capabilities, and
 *   only the caller differs, whose row of the caller policy refuses what would change the font.
 *   out: where an export writes its files (default the current folder).
 *   onReread: given the problems found each time a save reads the folder again; the first open's are in opened.problems.
 *   onSlowKeep: called when a save has looked for a second for what it would lose of the files on disk.
 *   onStopped: told, once each, what was done with a file that a killed save may have left half written (#943); by default on stderr.
 * @param {{ folder: string, from?: string | null, family?: string | null, surface?: string, caller?: import('../src/core/policy.js').CallerKind, out?: string, onReread?: (problems: import('../src/store/openingReport.js').OpeningProblem[]) => void, onSlowKeep?: () => void, onStopped?: (text: string) => void }} options
 */
export async function openHost({ folder, from = null, family = null, surface = 'claude-code', caller = 'shell', out = process.cwd(), onReread = () => {}, onSlowKeep = () => {}, onStopped = (text) => console.warn(`stemma: ${oneLine(text)}`) }) {
  useSurface(surface);
  const target = resolve(folder);
  /** @type {Set<string>} */
  const said = new Set();
  if (!target.endsWith('.stemma')) throw new Error(`${folder}: give a .stemma folder, such as Brisa.stemma; to bring in a UFO or a .glyphs file, give it with --from`);
  /** @type {Parameters<typeof linkingStore>[1]} */
  const link = { reload: null, synced: () => {}, stopped: false, partly: false, wrote: false, onStopped: (text) => { if (!said.has(text)) onStopped(text); said.add(text); } };
  const mem = createMemoryFS();
  const store = linkingStore(createProjectStore(mem, { locks: null, onSlowKeep }), mem, link);
  const { collectionContext, readCollection } = nodeCollections(target);
  store.readCollection = readCollection;
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  /** @type {string[]} */
  const exported = [];
  const files = createFileService({
    store, session, collectionContext,
    download: async (/** @type {Uint8Array} */ bytes, /** @type {string} */ fileName) => {
      const path = join(resolve(out), basename(fileName));
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes);
      exported.push(path);
    },
  });
  files.markSaved();
  const disk = createNodeFS(target, { aside: true });
  // The file service's own open, kept before the lines that open another project are refused below.
  const openFolder = files.openFiles;
  let opened;
  if (await exists(target) && !(await stat(target)).isDirectory()) throw new Error(`${folder} is a file; give a .stemma folder`);
  if (await exists(join(target, 'stemma.json'))) {
    if (from || family) throw new Error(`${folder} already holds a project; leave out --from and --new to open it`);
    opened = await files.openFiles({ files: await readFolder(disk, '', { onStopped: link.onStopped }), handle: disk, name: disk.name });
  } else if (await exists(target) && (await disk.list()).length) {
    throw new Error(`${folder} exists but holds no stemma.json; give an empty or new folder, or the .stemma folder of a project`);
  } else {
    if (from) opened = await openSource(files, resolve(from));
    else if (family) opened = await files.newFamily({ familyName: family });
    else throw new Error(`${folder} does not exist. Make it with --new "Family Name", or bring a font in with --from Font.ufo (a UFO, a designspace's folder, a .glyphs file, a .glyphspackage, a .stemma.zip or an .otf font)`);
    await mkdir(target, { recursive: true });
    await files.link(disk, disk.name, { quiet: true }); // nobody reads this save's result, so the first save line says what it saved
    opened = { ...opened, created: target };
  }
  // The folder is this session's one project: a line that opens, starts, copies or deletes one would move
  // the session to a project in memory that no save writes to disk, so those are refused here.
  for (const [method, say] of /** @type {const} */ ([['open', 'open another project'], ['openFiles', 'open another folder'], ['openGlyphs', 'open a .glyphs file'], ['openFont', 'open a font file'], ['openZip', 'open a zip'], ['newFamily', 'start a new family'], ['saveAs', 'save a copy'], ['remove', 'delete a project'], ['freeStorage', 'free storage']])) {
    /** @type {any} */ (files)[method] = async () => { throw new Error(`The stemma binary works on one folder, ${target}; to ${say}, run stemma on that folder instead (--new "Family" or --from FONT makes one).`); };
  }
  // The undo steps a save has written to the folder, so a refused save can name the ones that were not.
  const inFolder = new WeakSet();
  // The file each proposal was saved in, by handle, kept after the proposal closes: a rejected one is found by it.
  /** @type {Map<string, string>} */
  const fileOf = new Map();
  const noteFiles = () => { for (const p of [...session.state.proposals.values(), ...session.state.exports.values()]) if (/** @type {any} */ (p).fileId) fileOf.set(p.id, /** @type {any} */ (p).fileId); };
  link.synced = () => { for (const e of session.state.undoStack) inFolder.add(e); noteFiles(); };
  link.synced();
  /**
   * The folder changed on disk: read it again into the session (issue #364). The open proposals come back
   * from their files, each as its caller's, under new handles (old ones never name another proposal); one
   * this session had not yet written to the folder is rebuilt from the record the save made of it; one whose
   * file is gone from the folder was accepted or rejected there, and is closed here too. One this session
   * rejected whose file a refused save left in the folder stays rejected: it is not rebuilt, and the next
   * save removes its file.
   */
  link.reload = async ({ changed, conflicts, baseline }) => {
    const state = session.state;
    const before = [...state.proposals.values(), ...state.exports.values()].map((/** @type {any} */ p) => ({ was: p.id, why: p.why, file: p.fileId ?? null, skill: p.kind === 'skill', settling: !!p.settling }));
    const edits = state.undoStack.filter((/** @type {any} */ e) => !inFolder.has(e)).map((/** @type {any} */ e) => e.label);
    /** @type {Array<[string, string]>} */
    const records = files.projectId ? await store.readFiles({ projectId: files.projectId, prefix: 'proposals/' }) : [];
    const folderFiles = await readFolder(disk, '', { onStopped: link.onStopped });
    const there = new Set(folderFiles.map(([p]) => p));
    if (!there.has('stemma.json')) throw new Error(`${target} no longer holds a stemma.json`);
    noteFiles();
    const rejected = state.log.filter((/** @type {any} */ e) => e.tool === 'commit' && e.rejected && fileOf.has(e.proposal)).map((/** @type {any} */ e) => `proposals/${fileOf.get(e.proposal)}.json`);
    const again = await openFolder({ files: folderFiles, handle: disk, name: disk.name, discard: true, keepHandles: true, closedProposals: rejected.filter((p) => there.has(p)) });
    onReread(again.problems);
    // Proposals this session had not written to the folder: lost with a refused save, so rebuilt here.
    const unsaved = await files.reopenProposals(records.filter(([p]) => !there.has(p) && !(p in baseline)));
    const now = new Map([...state.proposals.values(), ...state.exports.values()].map((/** @type {any} */ p) => [p.fileId, p]));
    const notes = new Map([...(again.proposals ?? []), ...unsaved.proposals].map((/** @type {any} */ p) => [p.proposal, p]));
    const problems = [...again.problems, ...unsaved.problems];
    /** @type {Reloaded} */
    const out = { changed, proposals: [], closed: [], dropped: [], edits: conflicts.length ? edits : [] };
    const carried = new Set();
    for (const b of before) {
      if (b.settling && !conflicts.length) continue; // the skill this very save wrote (fileExport.js, acceptSkill): accepted, not dropped
      const p = b.file ? now.get(b.file) : null;
      const path = `proposals/${b.file}.json`;
      if (p) { carried.add(p.id); out.proposals.push({ proposal: p.id, was: b.was, why: p.why, ...(notes.get(p.id)?.changedSince ? { changedSince: notes.get(p.id).changedSince } : {}), ...(notes.get(p.id)?.note ? { note: notes.get(p.id).note } : {}) }); }
      else if (b.skill) out.dropped.push({ was: b.was, why: b.why, problem: 'a skill proposal is not kept when the folder is read again; propose it again' });
      else if (path in baseline && !there.has(path)) out.closed.push({ was: b.was, why: b.why });
      else out.dropped.push({ was: b.was, why: b.why, problem: problems.find((x) => x.file === path)?.problem ?? 'it could not be opened again' });
    }
    // One open in the folder that was not open here: saved there meanwhile, or in the folder all along (accepted here, and the accept not saved).
    for (const p of now.values()) if (!carried.has(p.id)) out.proposals.push({ proposal: p.id, why: p.why, ...(`proposals/${p.fileId}.json` in baseline ? { again: true } : {}) });
    noteFiles();
    if (!conflicts.length) out.note = [`${target} had changed on disk since this session read it (${some(changed)}), in no file this save writes, so the save went ahead and the session now holds the font as it is on disk; undo starts again from here, and handles from before ($c sets, $q questions) are gone.`, ...proposalLines(out)].join(' ');
    return out;
  };
  return {
    session, files, opened, exported, folder: target,
    /** What the folder lacks: unsaved, the session has changes that are not all in it; stopped, since a save did not finish; wrote, a save has written to it. */
    folderState: () => ({ unsaved: files.dirty() || link.stopped, stopped: link.stopped, wrote: link.wrote }),
    /**
     * Run one command line as this host's caller, until it settles.
     * @param {string} line @param {{ replay?: boolean }} [opts] replay: a line of a saved script (runCommand)
     */
    run(line, { replay = false } = {}) { return session.asCaller(caller, () => runCommand(session, line, { replay }), { untilSettled: true }); },
  };
}

/** Bring a font in from a file or folder that is not a .stemma project. @param {any} files @param {string} path */
export async function openSource(files, path) {
  if (!(await exists(path))) throw new Error(`--from ${path}: no such file or folder`);
  const name = basename(path);
  if ((await stat(path)).isDirectory()) return files.openFiles({ files: await readFolder(createNodeFS(path), name), name });
  const bytes = new Uint8Array(await readFile(path));
  if (extname(path) === '.glyphs') return files.openGlyphs({ bytes, name });
  if (extname(path) === '.zip') return files.openZip({ bytes, name });
  if (extname(path).toLowerCase() === '.otf') return files.openFont({ bytes, name });
  throw Object.assign(new Error(`--from ${name}: give a UFO or a folder with a designspace, a .glyphspackage, a .glyphs file, a .stemma.zip or an .otf font`), { notAFont: true });
}

/**
 * readFolder for stemma triage: it goes on past what the disk refuses, where an open stops. faults has each file or folder
 * that could not be read, with its error; notRead has each entry that an open leaves out without a word, since it is neither a
 * file nor a folder: the links, with where they lead when that is something.
 * @param {string} path the folder @param {string} [prefix] as in readFolder
 */
export async function readPastFaults(path, prefix = '') {
  const disk = createNodeFS(path), named = (/** @type {string} */ p) => [prefix, p].filter(Boolean).join('/') || '.';
  /** @type {Map<string, Error>} */
  const faults = new Map();
  /** @type {Map<string, 'link' | 'broken link' | 'other'>} */
  const notRead = new Map();
  /** @param {string} dir @returns {Promise<string[]>} */
  const walk = async (dir) => {
    const out = [];
    let entries;
    try { entries = await readdir(join(path, dir), { withFileTypes: true }); } catch (err) { faults.set(named(dir), /** @type {Error} */ (err)); return []; }
    for (const e of entries) {
      const p = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) for (const f of await walk(p)) out.push(f);
      else if (e.isFile()) out.push(p);
      else if (!/(^|\/)cache\//.test(p)) notRead.set(named(p), !e.isSymbolicLink() ? 'other' : await exists(join(path, p)) ? 'link' : 'broken link');
    }
    return out;
  };
  const files = await readFolder({
    ...disk, list: async () => (await walk('')).sort(),
    read: async (/** @type {string} */ p) => { try { return await disk.read(p); } catch (err) { faults.set(named(p), /** @type {Error} */ (err)); return null; } },
  }, prefix);
  return { files: files.filter(([, data]) => data != null), faults, notRead };
}
