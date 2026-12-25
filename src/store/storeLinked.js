// A linked folder on disk kept in step with the project in the store (Chromium's File System
// Access): only changed files are written, and a file changed on disk since the last sync is never
// overwritten. Split from store.js.

import { exportTree, findProjectRoot } from './project.js';
import { ORIGINALS, takesName } from './originals.js';
import { isJoined, joinOriginals, originalsIn } from './originalsJoin.js';
import { join, hashBytes, toText } from '../formats/filePaths.js';

/** The note of a file that the folder had under another name, before its hash: it is not written there, also when that one is gone. */
const ELSEWHERE = 'elsewhere:';

/**
 * Sync the project to a linked folder: the .stemma folder on disk, as an fs
 * over the FileSystemDirectoryHandle the person picked. Writes only changed
 * files. A file changed on disk since the last sync is not overwritten: it
 * comes back in `conflicts`. Sources linked from outside the folder are
 * left out, in `skipped`. originals/ is joined, not compared: each side gets what
 * it lacks of the other's (originalsJoin.js), and no kept file is read again while
 * its stamp in cache/linked.json is the one on disk. `restored`: kept files
 * somebody had changed there, which are written again as they were. `spoiled`:
 * those that no copy has whole any more.
 * @param {any} fs the project's folder in the store
 * @param {any} linkedFS the linked folder, as an fs over its directory handle
 */
export async function syncToLinked(fs, linkedFS) {
  const paths = (/** @type {string[]} */ (await fs.list())).filter((p) => !p.endsWith('.stemma-tmp'));
  const root = findProjectRoot(paths);
  const own = (/** @type {string} */ full) => (root ? full.slice(root.length + 1) : full), inRoot = (/** @type {string} */ full) => !root || full.startsWith(`${root}/`);
  const joined = paths.filter((p) => inRoot(p) && isJoined(own(p)));
  const tree = await exportTree(fs, new Set(joined));
  const stateFile = join(root, 'cache/linked.json');
  const last = JSON.parse(toText(await fs.read(stateFile)) ?? '{}');
  const next = {}, written = [], conflicts = [], skipped = [];
  /** @type {[string, Uint8Array, string][]} */
  const toWrite = [];
  /** @type {Map<string, Uint8Array>} what those writes and the removals below take away */
  const replacing = new Map();
  for (const [full, bytes] of tree) {
    if (!inRoot(full)) { skipped.push(full); continue; }
    const p = own(full), h = hashBytes(bytes);
    const disk = await linkedFS.read(p);
    const dh = disk ? hashBytes(disk) : null;
    if (dh === h) { next[p] = h; continue; }
    if (dh === null && last[p] === ELSEWHERE + h) { next[p] = last[p]; continue; }
    if (dh === null || dh === last[p]) { toWrite.push([p, bytes, h]); if (disk) replacing.set(p, disk); continue; }
    conflicts.push(p);
    if (last[p]) next[p] = last[p];
  }
  // Files Stemma removed since the last sync (a closed proposal, a deleted glyph) go from disk too, unless they changed there
  // since. One in originals/ never does.
  const gone = [];
  for (const [p, h] of Object.entries(last)) {
    if (isJoined(p) || tree.has(root ? join(root, p) : p)) continue;
    const disk = await linkedFS.read(p);
    if (disk == null) continue;
    if (hashBytes(disk) === h) { gone.push(p); replacing.set(p, disk); } else { conflicts.push(p); next[p] = h; }
  }
  // The folder has no journal, so originals/ goes first, before anything is written over. A checkpoint goes after the objects
  // it lists (#889). A sync that stops leaves neither without them.
  const notes = Object.fromEntries(Object.entries(last).filter(([p]) => p.startsWith(`${ORIGINALS}/`)).map(([p, note]) => [p.slice(ORIGINALS.length + 1), note]));
  const folder = await originalsIn(linkedFS, '', { notes });
  const { written: kept, restored, spoiled } = await joinOriginals([await originalsIn(fs, root, { paths: joined, trusted: true, whole: true }), folder], { replacing });
  written.push(...kept);
  // The project's own file of that name, which a save gave another (originals.js, freeName), is there already under its own.
  const same = folder.taken ? await linkedFS.read(folder.taken) : null;
  const isThere = (/** @type {string} */ p, /** @type {Uint8Array} */ bytes) => !!same && !replacing.has(p) && takesName(p.replace(/-\d+$/, '')) && hashBytes(same) === hashBytes(bytes);
  // Each file that is there now, with the stamp its bytes were found whole under, or none.
  for (const p of new Set([...[...folder.names].map((name) => `${ORIGINALS}/${name}`), ...written])) next[p] = folder.notes.get(p.slice(ORIGINALS.length + 1)) ?? '';
  // A file that is new in the folder goes before what names it: glyph files, each layer's contents.plist, a UFO's other lists, the
  // designspace, stemma.json, and then what was there already. Else a sync that stops between two of them leaves a list that
  // names a file that is not there, and the glyph is lost when the folder is read again, or the project does not open. And where a
  // glyph takes the file name of another, that one's drawing is in its new file before the old one is written over (#994).
  const LISTS = [/(^|\/)contents\.plist$/, /\.plist$/, /\.designspace$/, /^stemma\.json$/];
  const turn = (/** @type {string} */ p) => (/(^|\/)history\/checkpoints\//.test(p) ? 6 : replacing.has(p) ? 5 : LISTS.findIndex((list) => list.test(p)) + 1);
  // Looked at once more just before it goes: comparing the whole folder first takes a while, and somebody may have saved meanwhile.
  const changedSince = async (/** @type {string} */ p) => {
    const was = replacing.get(p), now = await linkedFS.read(p);
    if ((now && hashBytes(now)) === (was ? hashBytes(was) : null)) return false;
    conflicts.push(p);
    if (last[p]) next[p] = last[p];
    return true;
  };
  for (const [p, bytes, h] of toWrite.sort(([a], [b]) => turn(a) - turn(b))) if (isThere(p, bytes)) next[p] = ELSEWHERE + h; else if (!await changedSince(p)) { await linkedFS.write(p, bytes); next[p] = h; written.push(p); }
  const removed = [];
  for (const p of gone) if (!await changedSince(p)) { await linkedFS.remove(p); removed.push(p); }
  await fs.write(stateFile, JSON.stringify(next));
  return { written, conflicts, skipped, removed, restored, spoiled };
}
