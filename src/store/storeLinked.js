// A linked folder on disk kept in step with the project in the store (Chromium's File System
// Access): only changed files are written, and a file changed on disk since the last sync is never
// overwritten. Split from store.js.

import { exportTree, findProjectRoot } from './project.js';
import { join, hashBytes, toText } from '../formats/filePaths.js';

/**
 * Sync the project to a linked folder: the .stemma folder on disk, as an fs
 * over the FileSystemDirectoryHandle the person picked. Writes only changed
 * files. A file changed on disk since the last sync is not overwritten: it
 * comes back in `conflicts`. Sources linked from outside the folder are
 * left out, in `skipped`.
 * @param {any} fs the project's folder in the store
 * @param {any} linkedFS the linked folder, as an fs over its directory handle
 */
export async function syncToLinked(fs, linkedFS) {
  const tree = await exportTree(fs);
  const root = findProjectRoot([...tree.keys()]);
  const stateFile = join(root, 'cache/linked.json');
  const last = JSON.parse(toText(await fs.read(stateFile)) ?? '{}');
  const next = {}, written = [], conflicts = [], skipped = [];
  // A checkpoint goes after the objects it lists, so a sync that stops leaves none without them (#889).
  const isCheckpoint = (/** @type {string} */ p) => /(^|\/)history\/checkpoints\//.test(p);
  for (const [full, bytes] of [...tree].sort(([a], [b]) => Number(isCheckpoint(a)) - Number(isCheckpoint(b)))) {
    if (root && !full.startsWith(root + '/')) { skipped.push(full); continue; }
    const p = root ? full.slice(root.length + 1) : full;
    const h = hashBytes(bytes);
    const disk = await linkedFS.read(p);
    const dh = disk ? hashBytes(disk) : null;
    if (dh === h) { next[p] = h; continue; }
    if (dh === null || dh === last[p]) { await linkedFS.write(p, bytes); next[p] = h; written.push(p); continue; }
    conflicts.push(p);
    if (last[p]) next[p] = last[p];
  }
  // Files Stemma removed since the last sync (a closed proposal, a deleted glyph) go from disk too,
  // unless they changed there since.
  const removed = [];
  for (const [p, h] of Object.entries(last)) {
    if (p in next || tree.has(root ? join(root, p) : p)) continue;
    const disk = await linkedFS.read(p);
    if (disk == null) continue;
    if (hashBytes(disk) === h) { await linkedFS.remove(p); removed.push(p); } else { conflicts.push(p); next[p] = h; }
  }
  await fs.write(stateFile, JSON.stringify(next));
  return { written, conflicts, skipped, removed };
}
