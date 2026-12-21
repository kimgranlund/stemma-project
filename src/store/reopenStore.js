// The store's side of the reopen cache (reopenCache.js): when an open may use it, when a piece of it may
// be written, and when it goes. Used only by a store that remembers, where there are Web Locks: the cache
// is good for one save token, and only a lock keeps a save from running between the token and the files.
//
// Nothing here waits for a lock. open and drop run inside the project's lock, which the caller holds;
// step and dropAll ask for one with ifAvailable and pass over a project that is in use.
//
// Exports: createReopener.

import { sourcesPrefix, SAVE_TOKEN, JOURNAL } from './project.js';
import { openReopenCache, reopenFS, reopenJob, removeReopenCache, reopenCacheBytes, REOPEN_DIR } from './reopenCache.js';
import { join, toText } from '../formats/filePaths.js';
import { ulid } from '../core/ids.js';

/** Whether a write failed for lack of room. @param {any} err */
const storageFull = (err) => err?.name === 'QuotaExceededError';

/**
 * @typedef {import('./project.js').SavedState} SavedState
 * @typedef {{ id: string, root: string | null, manifest: any, known: SavedState }} Held the project a store holds, its folder and manifest as last opened or saved
 * @param {{ rootFS: any, projectFS: (id: string) => any, rootOf: (fs: any) => Promise<string | null>, locks: any, lockName: (id: string) => string, remember: boolean, from: number }} parts
 *   rootOf: the folder holding stemma.json. from: the fewest source files worth a cache
 */
export function createReopener({ rootFS, projectFS, rootOf, locks, lockName, remember, from }) {
  const on = remember && !!locks;
  /** The disk filled up while this store wrote: a cache written again would take the room the next save needs, so none is until room() says there is some. */
  let noRoom = false;

  /** The project's folder with its sources read from the cache, and the cache's parts; null where there is none to use. @param {any} fs @param {string | null} root @param {string | null} token */
  async function open(fs, root, token) {
    if (!on || root == null || token == null || await fs.read(join(root, JOURNAL)) != null) return null;
    let prefix;
    try { prefix = sourcesPrefix(root, JSON.parse(toText(await fs.read(join(root, 'stemma.json'))))); } catch { return null; } // the open itself says what is wrong with it
    const cache = await openReopenCache(fs, root, { token, prefix });
    return cache && { fs: reopenFS(fs, prefix, cache.files), parts: cache.parts };
  }

  /**
   * One short piece of writing the held project's cache (reopenJob), or why there is none to do: 'off', or
   * 'busy' while another tab holds the folder. After a failure nothing is tried until the next save or open.
   * @param {Held} held @returns {Promise<'part' | 'index' | 'done' | 'gone' | 'off' | 'busy' | 'failed'>}
   */
  async function step({ id, root, manifest, known }) {
    const { token, disk, listing } = known;
    if (!on || noRoom || root == null || token == null || !disk || !listing || known.reopenOff === token) return 'off';
    const prefix = sourcesPrefix(root, manifest);
    let n = 0;
    for (const p of listing) if (p.startsWith(`${prefix}/`) && ++n >= from) break;
    if (n < from) return 'off';
    return locks.request(lockName(id), { ifAvailable: true }, async (/** @type {any} */ lock) => {
      if (!lock) return 'busy';
      const fs = projectFS(id);
      if (toText(await fs.read(join(root, SAVE_TOKEN))) !== token || await fs.read(join(root, JOURNAL)) != null) return 'off';
      try {
        return await reopenJob(fs, root, { token, prefix, listing, disk, record: known.reopen, mint: () => ulid() });
      } catch (err) {
        if (storageFull(err)) noRoom = true;
        // The cache is only a faster open: without it the project opens as before.
        known.reopen.parts = [];
        known.reopenOff = token;
        await removeReopenCache(fs, root).catch(() => {}); // what is left has no index, or one for this token and whole
        return 'failed';
      }
    });
  }

  /** Take a project's cache away, inside its lock; whether there was one. @param {any} fs @param {string | null} root */
  async function drop(fs, root) {
    if (root == null || !(await fs.children(join(root, REOPEN_DIR))).length) return false;
    await removeReopenCache(fs, root);
    return true;
  }

  /** Project ids with a folder here. */
  const ids = async () => (await rootFS.children('projects')).filter((/** @type {string} */ n) => n.endsWith('/')).map((/** @type {string} */ n) => n.slice(0, -1));

  /** Take every project's cache away, passing over a project in use, the caller's own included while it holds that lock, and one whose cache cannot be removed; how many went. */
  async function dropAll() {
    if (!locks) return 0; // no store has written one
    let n = 0;
    for (const id of await ids()) {
      await locks.request(lockName(id), { ifAvailable: true }, async (/** @type {any} */ lock) => {
        // One project's cache that cannot be removed must not keep the others', or stop the save or the freeing this is for.
        if (lock && await (async () => drop(projectFS(id), await rootOf(projectFS(id))))().catch(() => false)) n++;
      });
    }
    return n;
  }

  /** The bytes all caches take, by what their folders hold. */
  async function bytes() {
    let n = 0;
    for (const id of await ids()) {
      const fs = projectFS(id), root = await rootOf(fs);
      if (root != null) n += await reopenCacheBytes(fs, root);
    }
    return n;
  }

  /**
   * Run a write that may run out of room, inside project id's lock; where it does, take the caches away
   * and run it once more, again being told the error.
   * @template T @param {string} id @param {() => Promise<T>} write @param {(err: any) => Promise<T>} [again] @returns {Promise<T>}
   */
  async function withRoom(id, write, again = write) {
    try { return await write(); } catch (err) {
      if (!storageFull(err)) throw err;
      const own = await (async () => drop(projectFS(id), await rootOf(projectFS(id))))().catch(() => false); // the write's own error is the one to report
      if (!(await dropAll()) && !own) throw err;
      noRoom = true;
      return again(err);
    }
  }

  /** The person freed storage: caches may be written again. */
  const room = () => { noRoom = false; };

  return { open, step, drop, dropAll, bytes, withRoom, room };
}
