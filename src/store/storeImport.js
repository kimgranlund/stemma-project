// Importing into the project store: picked folders, zips and .glyphs files become projects. With
// deferCopy (the store worker) an import answers once the font is read from memory and is written to
// storage afterwards (settle, retryCopy). Split from store.js.

import { createMemoryFS, eachFile } from './fs.js';
import { placesInProject, settlePlaces } from './places.js';
import { loadProject, saveProject, findProjectRoot, findSources, savedState } from './project.js';
import { unzipTree } from './zip.js';
import { takesName, freeName, countOriginals } from './originals.js';
import { joinOriginals, originalsIn } from './originalsJoin.js';
import { join, dirname, basename, hashBytes, toBytes, toText, safeName } from '../formats/filePaths.js';
import { ulid } from '../core/ids.js';
import { readGlyphsData } from './glyphsApp/readGlyphs.js';
import { findPackage, readPackage } from './glyphsApp/package.js';
import { parseOpenStep } from './glyphsApp/openstep.js';
import { fontFromBytes } from './fontFile.js';
import { readOf } from './fileFaults.js';

/** The folder or zip a project in this browser was opened from. In cache/, so no zip, linked folder or save has it. */
const OPENED_FROM = 'cache/opened-from.json';
const isOpenedFrom = (/** @type {string} */ p) => p === OPENED_FROM || p.endsWith(`/${OPENED_FROM}`);

/**
 * Imports into a project store: a tree of files (a picked folder, a zip, a converted .glyphs file)
 * becomes a project, written under its folder's lock. The store passes in its file system, locks,
 * exists and trash.
 * @param {{ rootFS: any, projectFS: (id: string) => any, deferCopy: boolean, holding: (id: string, fn: () => any) => Promise<any>, hold: (id: string) => Promise<() => void>, exists: (id: string) => Promise<boolean>, trash: (id: string, then?: () => Promise<void>) => Promise<void> }} parts
 */
/** A save token, or one a save left part way was still writing. */
const isToken = (/** @type {string} */ p) => /(^|\/)cache\/saved\.json(\.stemma-tmp)?$/.test(p);

export function createImporter({ rootFS, projectFS, deferCopy, holding, hold, exists, trash }) {
  // With deferCopy (the store worker), an import answers as soon as the font is read from memory and
  // its files are written to storage afterwards; the worker awaits settle() before its next request,
  // so nothing reads a half-written project. stemma.json goes last: until it is written the folder is
  // not a project, and an interrupted copy leaves nothing that list() or load() would open (issue #190).
  // A copy that fails keeps its files in memory: save writes only what the model holds, and an import
  // carries more (features.fea, background layers, images, data), so retryCopy() writes them all again
  // before the worker's next request, and that request fails, saying so, until it works.
  // The folder's lock is held from the first file of a deferred copy until it is written, or until the
  // person deletes the project, so another tab's freeStorage() never takes a copy that is still coming.
  let copying = null;
  let unwritten = null; // { id, copy, release } of a copy that failed
  async function writeProject(id, entries) {
    const fs = projectFS(id);
    const isManifest = (p) => basename(p) === 'stemma.json';
    const put = async ([p, d]) => fs.write(p, typeof d === 'function' ? await d() : d);
    const copy = async () => {
      await eachFile(entries.filter(([p]) => !isManifest(p)), put);
      await eachFile(entries.filter(([p]) => isManifest(p)), put);
    };
    if (!deferCopy) return holding(id, copy);
    const release = await hold(id);
    copying = copy().then(release, (err) => {
      unwritten = { id, copy, release };
      throw new Error(`Writing the opened font to browser storage failed (${err.message}). The font is still open; Stemma writes it again before its next request. If that fails too, delete projects you no longer need or free storage (the storage command, or Free storage in the Stemma menu), then save.`);
    });
  }

  /**
   * A project with a file that has the name of the folder originals/: its tree with that name free, and what to say, or null.
   * A linked folder's file stays there and out of the copy, so that the person can rename it there and save; a copy takes it under another name.
   * @param {Map<string, any>} tree @param {string} root @param {boolean} linked
   * @returns {{ tree: Map<string, any>, note: import('./openingReport.js').OpeningProblem } | null}
   */
  function freeOriginals(tree, root, linked) {
    const own = [...tree.keys()].filter((p) => p.startsWith(`${root}/`)).map((p) => p.slice(root.length + 1)), file = own.find(takesName);
    if (!file) return null;
    const path = join(root, file), bytes = tree.get(path), to = freeName(own.map((p) => p.split('/')[0])), out = new Map([...tree].filter(([p]) => p !== path));
    if (!linked) out.set(join(root, to), bytes);
    const name = 'is a file with the name of a folder Stemma keeps files in, so';
    /** @type {import('./openingReport.js').OpeningProblem} */
    const leftOut = { file, problem: `${name} it was left out of this copy; it is still in your folder`, fix: `Rename or move the file called ${file} in the folder. Until then, a save there that would lose part of a file is refused.`, places: [{ kind: 'refused', file, at: [] }] };
    /** @type {import('./openingReport.js').OpeningProblem} */
    const renamed = { file, problem: `${name} this project has it as ${to}`, fix: 'Nothing to do.', places: [{ kind: 'changed', file, at: [] }] };
    return { tree: out, note: linked ? leftOut : renamed };
  }

  /**
   * The folders in the trash that hold an originals/ and are not another project's. A project's folder can have any name, and
   * one that went there only in part has no manifest.
   * @param {string} dir @param {string} id the project @returns {Promise<string[]>}
   */
  async function copiesIn(dir, id) {
    const names = await rootFS.children(dir), out = [];
    let its = null;
    if (names.includes('stemma.json')) try { its = JSON.parse(toText(await rootFS.read(`${dir}/stemma.json`))).id; } catch { /* its own, as far as is known */ }
    if (typeof its === 'string' && its !== id) return [];
    if (names.includes('originals/')) out.push(dir);
    if (names.includes('stemma.json')) return out; // the project's own folder: nothing below it is another copy
    for (const n of names) if (n.endsWith('/') && !n.endsWith('.ufo/') && n !== 'originals/') out.push(...await copiesIn(`${dir}/${n.slice(0, -1)}`, id));
    return out;
  }

  /**
   * A tree with what copies of the project in the trash have in originals/ and it does not. cameBack: how many kept files came only
   * from copies that were there before this import; cameOver: how many the copy this browser had until now gave, and the name of the
   * folder or zip that one was opened from, when it is known. The caller holds the trash.
   * @param {Map<string, any>} tree @param {string} root @param {string} id @param {Set<string>} before the trash's entries then
   */
  async function withOriginals(tree, root, id, before) {
    const copies = [], here = new Set();
    /** @type {string | null} */
    let from = null;
    for (const entry of await rootFS.children('trash')) {
      if (!entry.startsWith(`${id}-`)) continue;
      for (const dir of await copiesIn(`trash/${entry.slice(0, -1)}`, id)) {
        const copy = await originalsIn(rootFS, dir, { into: false });
        if (copy.names.size) copies.push(copy);
        if (before.has(entry)) continue;
        for (const n of copy.names) here.add(n);
        try { from = JSON.parse(toText(await rootFS.read(`${dir}/${OPENED_FROM}`))).name ?? null; } catch { /* opened before this was noted, or begun here */ }
      }
    }
    if (!copies.length) return { tree, cameBack: 0, cameOver: null };
    const mem = createMemoryFS(tree, { copies: false });
    const { written } = await joinOriginals([...copies, await originalsIn(mem, root)]);
    const cameBack = countOriginals(written.filter((p) => !here.has(basename(p)))), files = countOriginals(written) - cameBack;
    return { tree: mem.files, cameBack, cameOver: files ? { files, from } : null };
  }

  /** What a record is made of for a font from one file. @param {any} report @returns {import('./originals.js').Brought} */
  const withNoFiles = (report, now = Date.now()) => ({ from: null, replaced: new Map(), written: async () => null, report, now });

  /**
   * Write a tree (Map of path -> bytes) as a new project, or as a copy when it was a plain UFO folder.
   * linked: it stays with the folder it came from. name: that of the folder the person picked, when it is known.
   * brought in the answer is what an import's record is made of (originals.js); a project that is opened has none.
   * openedFrom: the name of the folder or zip that holds the tree.
   * @param {Map<string, any>} tree @param {{ linked?: boolean, name?: string | null, openedFrom?: string | null }} [opts]
   */
  async function importTree(tree, { linked = false, name = null, openedFrom = name } = {}) {
    // A save token names one store's save of one folder (project.js, SAVE_TOKEN): a copied one would let
    // a tab that holds this project trust its memory of a folder this import replaces.
    // Where a tree says it was opened from is another browser's word, at any depth.
    if ([...tree.keys()].some((p) => isToken(p) || isOpenedFrom(p))) tree = new Map([...tree].filter(([p]) => !isToken(p) && !isOpenedFrom(p)));
    let paths = [...tree.keys()];
    let root = findProjectRoot(paths);
    if (root != null) {
      let manifest = null;
      try { manifest = JSON.parse(toText(tree.get(join(root, 'stemma.json')))); } catch { /* checked on load */ }
      const place = openedFrom && root !== openedFrom && !root.startsWith(`${openedFrom}/`) ? join(openedFrom, root) : root || null; // where it was, as the person picked it
      if (root === '') {
        // The person picked the .stemma folder itself: keep it as a folder inside the project, as on disk.
        const dir = `${safeName(manifest?.name, 'Untitled')}.stemma`;
        tree = new Map([...tree].map(([p, d]) => [join(dir, p), d]));
        root = dir;
      }
      let id = manifest?.id && /^[0-9A-Z]{26}$/.test(manifest.id) ? manifest.id : ulid();
      const nameTaken = freeOriginals(tree, root, linked);
      if (nameTaken) tree = nameTaken.tree;
      // The copy here before goes to the trash, and what it kept in originals/ comes along (docs/design/originals.md): the
      // folder may have lost its own. An import that stopped after that left them there, so every copy of this project in the trash is asked.
      const before = new Set(await rootFS.children('trash'));
      let cameBack = 0;
      /** @type {{ files: number, from: string | null } | null} */
      let cameOver = null;
      const takeOver = async () => { ({ tree, cameBack, cameOver } = await withOriginals(tree, root, id, before)); };
      await (await exists(id) ? holding(id, () => trash(id, takeOver)) : holding('trash', takeOver));
      // Two folders with one project id share what they kept, and the next open says whose it was (#993).
      if (place) tree.set(join(root, OPENED_FROM), toBytes(JSON.stringify({ name: place })));
      // Read from the bytes in memory, not back from the file system, unless a save was cut short
      // and the journal must be finished there (issue #190): then written and opened under one hold
      // of the folder's lock, so no other tab saves between the files and their recovery.
      const journal = [...tree.keys()].some((p) => p.endsWith('cache/journal.jsonl'));
      const read = journal
        ? await holding(id, async () => { await eachFile(tree, ([p, d]) => projectFS(id).write(p, d)); return loadProject(projectFS(id)); })
        : (await writeProject(id, [...tree]), await loadProject(createMemoryFS([...tree])));
      const { font, report, unknownWords, skills } = read;
      if (nameTaken) report.problems.push(nameTaken.note);
      if (cameBack) report.cameBack = cameBack;
      if (cameOver) report.cameOver = { ...cameOver, goesThere: linked && !nameTaken && !report.readOnly };
      return { projectId: id, font, report, unknownWords, skills };
    }
    if (!findSources(paths)) {
      const pkg = findPackage(paths);
      if (pkg != null) return importGlyphsData(readPackage(tree, pkg), basename(pkg) || 'Font.glyphspackage', { name: basename(pkg) || (name && basename(name)), bytes: null });
      throw new Error('No stemma.json, designspace, UFO or .glyphspackage found.');
    }
    // Plain UFO sources: copy the sources folder into Name.stemma/sources/ as it is (so
    // background layers and other files come along), then save the project around it.
    const { font, report } = await loadProject(createMemoryFS(tree));
    const id = ulid();
    const found = findSources(paths);
    const srcDir = dirname(found.designspace ?? found.ufos[0]);
    const dir = `${safeName(font.familyName, 'Untitled')}.stemma`;
    // The project is put together in memory, then written once, in parallel: saving onto the copied
    // sources would read every file back to compare and write most of them again (issue #190).
    // No copies in memory: nothing changes these bytes in place before they are written to storage.
    const mine = (/** @type {string} */ p) => join(srcDir, p.slice(join(dir, 'sources').length + 1)); // its path in the tree
    const mem = createMemoryFS([...tree].filter(([p]) => !srcDir || p.startsWith(srcDir + '/')).map(([p, d]) => [join(dir, 'sources', srcDir ? p.slice(srcDir.length + 1) : p), d]), { copies: false });
    font.project = { dir: null, manifest: { id } };
    const { written, removed } = await saveProject(mem, font);
    await writeProject(id, (await mem.list()).map((p) => [p, () => mem.read(p)]));
    const loaded = await loadProject(mem);
    placesInProject(report.problems, srcDir, loaded.font.designspace.file);
    // What the copy still has is said once, with the copy's path.
    const said = (/** @type {import('./openingReport.js').OpeningProblem} */ p) => JSON.stringify([p.glyph, p.file && basename(p.file), p.problem]);
    const again = new Set(loaded.report.problems.map(said));
    loaded.report.problems = [...report.problems.filter((p) => !again.has(said(p))), ...loaded.report.problems]; // not unshift(...): a spread of one argument per problem overflows a worker's stack (issue #481)
    loaded.report.imported = true;
    loaded.report.assignedIds = report.assignedIds;
    /** @type {import('./originals.js').Brought} */
    const brought = { from: null, replaced: new Map([...written, ...removed].filter((p) => p.startsWith(`${dir}/sources/`) && tree.has(mine(p))).map((p) => [p.slice(dir.length + 1), tree.get(mine(p))])), written: (p) => mem.read(join(dir, p)), report: loaded.report, now: Date.now() };
    return { projectId: id, ...loaded, brought };
  }

  /**
   * Parsed .glyphs data (a file, or a package put together) -> a new project, with what was not imported in the report.
   * @param {any} doc @param {string} fileName @param {{ name: string | null, bytes: Uint8Array | null }} from
   */
  async function importGlyphsData(doc, fileName, from) {
    const { tree, report, formatVersion } = readOf(fileName, () => readGlyphsData(doc, { fileName }));
    const r = await importTree(new Map([...tree].map(([p, t]) => [join('sources', p), t])));
    const skipped = Object.entries(report.notImported);
    if (skipped.length) r.report.problems.push({ file: fileName, problem: `not imported from Glyphs: ${skipped.map(([k, n]) => `${k}${n > 1 ? ` (${n})` : ''}`).join(', ')}`, fix: 'Keep the Glyphs file for these; Stemma does not read them yet.', altered: true, places: skipped.map(([k]) => ({ kind: 'left-out', file: fileName, at: [k] })) });
    settlePlaces(report.unreadable, r.font);
    for (const p of report.unreadable) r.report.problems.push(p);
    r.report.notImported = report.notImported;
    r.report.glyphsFormat = formatVersion;
    // The UFOs it was converted to are nobody's files, so nothing is compared: the report says what was not read.
    return { ...r, brought: { ...withNoFiles(r.report), from } };
  }


  return {
    /** Resolves when a deferred import copy is written; rejects once, with what to do, if it failed. */
    async settle() {
      const c = copying;
      copying = null;
      await c;
    },

    /** Write a failed import copy again, every file of it; throws, with what to do, while it still fails. */
    async retryCopy() {
      if (!unwritten) return;
      try { await unwritten.copy(); } catch (err) {
        throw new Error(`The opened font is still not in browser storage (${err.message}), so nothing can be saved or read from it there. Make room first: delete projects you no longer need (delete NAME --permanently) or free storage (storage free; both are in the Stemma menu too), then try again.`);
      }
      unwritten.release();
      unwritten = null;
    },

    /** @param {{ bytes: Uint8Array, name?: string | null }} req */
    async importZip({ bytes, name = null }) { return importTree(await unzipTree(bytes), { openedFrom: name }); },

    /**
     * A Glyphs 2 or 3 .glyphs file becomes a new project: converted to UFOs, then opened
     * like a UFO folder. A .glyphspackage comes in through importFiles or importZip.
     */
    async importGlyphs({ bytes, fileName = 'Font.glyphs' }) {
      const name = basename(fileName); // no folder of this computer goes into the project
      return importGlyphsData(readOf(name, () => parseOpenStep(toText(bytes))), name, { name, bytes });
    },

    /**
     * A compiled font (.otf) becomes a new project: built from its bytes as a project's font
     * (fontFile.js, fontFromBytes), then saved, with what was not read in the report. The page gives
     * projectId, now and idSeed (src/store/client.js), so the font it builds from its own copy of the
     * bytes is this one; without them the store mints its own. The save remembers what it wrote
     * (known), and the font it saved is the one opened, so the first save after the open writes,
     * reads and lists nothing.
     * @param {{ bytes: Uint8Array, fileName?: string, projectId?: string, now?: number, idSeed?: string }} req
     */
    async importFont({ bytes, fileName: given = 'Font.otf', projectId = ulid(), now = Date.now(), idSeed = ulid(now) }) {
      const fileName = basename(given);
      const { font, report, fingerprint } = await fontFromBytes(bytes, { fileName, projectId, now, idSeed });
      if (await exists(projectId)) throw new Error(`importFont: a project ${projectId} is already in this browser; open the font again for a new id.`);
      const mem = createMemoryFS([], { copies: false });
      const known = savedState();
      await saveProject(mem, font, { known, now });
      await writeProject(projectId, (await mem.list()).map((p) => [p, () => mem.read(p)]));
      return { projectId, font, report, known, fingerprint, brought: { ...withNoFiles(report, now), from: { name: fileName, bytes } } };
    },

    /**
     * Files from a folder the person picked (webkitdirectory or a directory handle read on the main thread).
     * With linked: true the folder stays linked, so the files as read become the sync baseline:
     * the next syncLinked writes what Stemma changed and only reports files changed on disk since.
     */
    async importFiles({ files, linked = false, name = null }) {
      const r = await importTree(new Map(files), { linked, name });
      if (linked) {
        const pickedRoot = findProjectRoot(files.map(([p]) => p)) ?? '';
        const baseline = {};
        for (const [p, d] of files) {
          if (pickedRoot && !p.startsWith(pickedRoot + '/')) continue;
          if (/(^|\/)cache\//.test(p)) continue;
          baseline[pickedRoot ? p.slice(pickedRoot.length + 1) : p] = hashBytes(d); // for a file in originals/ no stamp, so the first sync reads it
        }
        const write = () => projectFS(r.projectId).write(join(r.font.project.dir, 'cache/linked.json'), JSON.stringify(baseline));
        // Deferred, the copy holds the lock until it is written and keeps it while it fails, so waiting
        // for it here could wait for ever; cache/linked.json is read only by syncLinked, under the lock.
        await (deferCopy ? write() : holding(r.projectId, write));
      }
      return r;
    },

    /** The project whose import copy failed and is retried, or null. */
    unwrittenId: () => unwritten?.id ?? null,

    /** The person deleted that project: stop retrying, and let its lock go. @param {string} id */
    dropUnwritten(id) { if (unwritten?.id === id) { unwritten.release(); unwritten = null; } },
  };
}
