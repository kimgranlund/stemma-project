// A linked folder on disk kept in step with the project in the store (Chromium's File System
// Access): only changed files are written, and a file changed on disk since the last sync is never
// overwritten. Split from store.js.

import { exportTree, findProjectRoot } from './project.js';
import { keptDigest, originalsRank } from './originals.js';
import { join, hashBytes, sha256Hex, toText } from '../formats/filePaths.js';

/**
 * Sync the project to a linked folder: the .stemma folder on disk, as an fs
 * over the FileSystemDirectoryHandle the person picked. Writes only changed
 * files. A file changed on disk since the last sync is not overwritten: it
 * comes back in `conflicts`. Sources linked from outside the folder are
 * left out, in `skipped`. `restored`: kept originals somebody had changed there,
 * which are written again as they were.
 * @param {any} fs the project's folder in the store
 * @param {any} linkedFS the linked folder, as an fs over its directory handle
 */
export async function syncToLinked(fs, linkedFS) {
  const tree = await exportTree(fs);
  const root = findProjectRoot([...tree.keys()]);
  const stateFile = join(root, 'cache/linked.json');
  const last = JSON.parse(toText(await fs.read(stateFile)) ?? '{}');
  const next = {}, written = [], conflicts = [], skipped = [], restored = [];
  // The folder has no journal, so what a save would lose goes to originals/ before anything is written over, and the record
  // after the files it names (originals.js). A checkpoint goes after the objects it lists (#889). A sync that stops leaves neither without them.
  const rank = (/** @type {string} */ p) => (/(^|\/)history\/checkpoints\//.test(p) ? 4 : originalsRank(p));
  for (const [full, bytes] of [...tree].sort(([a], [b]) => rank(a) - rank(b))) {
    if (root && !full.startsWith(root + '/')) { skipped.push(full); continue; }
    const p = root ? full.slice(root.length + 1) : full;
    const h = hashBytes(bytes);
    const disk = await linkedFS.read(p);
    const dh = disk ? hashBytes(disk) : null;
    if (dh === h) { next[p] = h; continue; }
    // A kept file is named after its bytes, so it is no conflict: a part of one there is written again, before the file it
    // is of is written over, and a whole one stays.
    const digest = disk && keptDigest(p);
    if (digest && await sha256Hex(disk) === digest) { next[p] = hashBytes(disk); continue; }
    const original = !!digest && await sha256Hex(bytes) === digest;
    if (dh === null || dh === last[p] || original) {
      await linkedFS.write(p, bytes);
      if (original && !disk.every((b, i) => b === bytes[i])) restored.push(p); // not a part of it, so somebody changed it
      next[p] = h; written.push(p); continue;
    }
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
  return { written, conflicts, skipped, removed, restored };
}
