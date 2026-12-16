// Importing into the project store: picked folders, zips and .glyphs files become projects. With
// deferCopy (the store worker) an import answers once the font is read from memory and is written to
// storage afterwards (settle, retryCopy). Split from store.js.

import { createMemoryFS, eachFile } from './fs.js';
import { loadProject, saveProject, findProjectRoot, findSources, savedState, savedGlifs } from './project.js';
import { unzipTree } from './zip.js';
import { join, dirname, basename, hashBytes, toText, safeName } from '../formats/filePaths.js';
import { ulid } from '../core/ids.js';
import { readGlyphsData } from './glyphsApp/readGlyphs.js';
import { findPackage, readPackage } from './glyphsApp/package.js';
import { parseOpenStep } from './glyphsApp/openstep.js';
import { readFontGlifs } from './fontFile.js';

/**
 * Imports into a project store: a tree of files (a picked folder, a zip, a converted .glyphs file)
 * becomes a project, written under its folder's lock. The store passes in its file system, locks,
 * exists and trash.
 * @param {{ rootFS: any, projectFS: (id: string) => any, deferCopy: boolean, holding: (id: string, fn: () => any) => Promise<any>, hold: (id: string) => Promise<() => void>, exists: (id: string) => Promise<boolean>, trash: (id: string) => Promise<void> }} parts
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
   * Write a tree (Map of path -> bytes) as a new project, or as a copy when it was a plain UFO folder.
   * parsed: its .glif files as readGlif would read them, by path, in place of their text (a compiled
   * font, readFontGlifs). The project is then saved with a savedState and opened again from the model
   * it saved (savedGlifs), so no .glif is parsed; the result carries that savedState as known, for a
   * remembering store, since the files it wrote are what the import's copy puts on disk.
   * @param {Map<string, any>} tree @param {{ parsed?: Map<string, any> | null }} [opts]
   */
  async function importTree(tree, { parsed = null } = {}) {
    // A save token names one store's save of one folder (project.js, SAVE_TOKEN): a copied one would let
    // a tab that holds this project trust its memory of a folder this import replaces.
    if ([...tree.keys()].some(isToken)) tree = new Map([...tree].filter(([p]) => !isToken(p)));
    let paths = [...tree.keys()];
    let root = findProjectRoot(paths);
    if (root != null) {
      let manifest = null;
      try { manifest = JSON.parse(toText(tree.get(join(root, 'stemma.json')))); } catch { /* checked on load */ }
      if (root === '') {
        // The person picked the .stemma folder itself: keep it as a folder inside the project, as on disk.
        const dir = `${safeName(manifest?.name, 'Untitled')}.stemma`;
        tree = new Map([...tree].map(([p, d]) => [join(dir, p), d]));
        root = dir;
      }
      let id = manifest?.id && /^[0-9A-Z]{26}$/.test(manifest.id) ? manifest.id : ulid();
      if (await exists(id)) await holding(id, () => trash(id));
      // Read from the bytes in memory, not back from the file system, unless a save was cut short
      // and the journal must be finished there (issue #190): then written and opened under one hold
      // of the folder's lock, so no other tab saves between the files and their recovery.
      const journal = [...tree.keys()].some((p) => p.endsWith('cache/journal.jsonl'));
      const read = journal
        ? await holding(id, async () => { await eachFile(tree, ([p, d]) => projectFS(id).write(p, d)); return loadProject(projectFS(id)); })
        : (await writeProject(id, [...tree]), await loadProject(createMemoryFS([...tree])));
      const { font, report, unknownWords, skills } = read;
      return { projectId: id, font, report, unknownWords, skills };
    }
    if (!findSources(paths)) {
      const pkg = findPackage(paths);
      if (pkg != null) return importGlyphsData(readPackage(tree, pkg), basename(pkg) || 'Font.glyphspackage');
      throw new Error('No stemma.json, designspace, UFO or .glyphspackage found.');
    }
    // Plain UFO sources: copy the sources folder into Name.stemma/sources/ as it is (so
    // background layers and other files come along), then save the project around it.
    const { font, report } = await loadProject(createMemoryFS(tree), { parsed });
    const id = ulid();
    const found = findSources(paths);
    const srcDir = dirname(found.designspace ?? found.ufos[0]);
    const dir = `${safeName(font.familyName, 'Untitled')}.stemma`;
    // The project is put together in memory, then written once, in parallel: saving onto the copied
    // sources would read every file back to compare and write most of them again (issue #190).
    // No copies in memory: nothing changes these bytes in place before they are written to storage.
    const mem = createMemoryFS([...tree].filter(([p]) => !srcDir || p.startsWith(srcDir + '/')).map(([p, d]) => [join(dir, 'sources', srcDir ? p.slice(srcDir.length + 1) : p), d]), { copies: false });
    font.project = { dir: null, manifest: { id } };
    const known = parsed ? savedState() : null;
    const saved = await saveProject(mem, font, { known });
    await writeProject(id, (await mem.list()).map((p) => [p, () => mem.read(p)]));
    const loaded = await loadProject(mem, parsed ? { parsed: savedGlifs(font, saved.root) } : {});
    loaded.report.problems.unshift(...report.problems);
    loaded.report.imported = true;
    loaded.report.assignedIds = report.assignedIds;
    if (known) rekey(known, font, loaded.font);
    return { projectId: id, ...loaded, known };
  }

  /**
   * The .glif bytes a save wrote for each layer, kept for the same layers in the font opened from that
   * save: its glyph records are new, its layers the saved ones (savedGlifs), and a hit needs both.
   */
  function rekey(known, savedFont, opened) {
    for (const [name, g] of Object.entries(opened.glyphs)) {
      for (const [mid, layer] of Object.entries(g.layers)) {
        const hit = known.glifs.get(layer);
        if (hit && hit.glyph === savedFont.glyphs[name] && savedFont.glyphs[name].layers[mid] === layer) known.glifs.set(layer, { ...hit, glyph: g });
      }
    }
  }

  /** Parsed .glyphs data (a file, or a package put together) -> a new project, with what was not imported in the report. */
  async function importGlyphsData(doc, fileName) {
    const { tree, report, formatVersion } = readGlyphsData(doc, { fileName });
    const r = await importTree(new Map([...tree].map(([p, t]) => [join('sources', p), t])));
    const skipped = Object.entries(report.notImported);
    if (skipped.length) r.report.problems.push({ file: fileName, problem: `not imported from Glyphs: ${skipped.map(([k, n]) => `${k}${n > 1 ? ` (${n})` : ''}`).join(', ')}`, fix: 'Keep the Glyphs file for these; Stemma does not read them yet.' });
    r.report.notImported = report.notImported;
    r.report.glyphsFormat = formatVersion;
    return r;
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

    /** @param {{ bytes: Uint8Array }} req */
    async importZip({ bytes }) { return importTree(await unzipTree(bytes)); },

    /**
     * A Glyphs 2 or 3 .glyphs file becomes a new project: converted to UFOs, then opened
     * like a UFO folder. A .glyphspackage comes in through importFiles or importZip.
     */
    async importGlyphs({ bytes, fileName = 'Font.glyphs' }) {
      return importGlyphsData(parseOpenStep(toText(bytes)), fileName);
    },

    /**
     * A compiled font (.otf) becomes a new project: read into one UFO (fontFile.js), then opened like a
     * UFO folder, with what was not read in the report.
     */
    async importFont({ bytes, fileName = 'Font.otf' }) {
      const { tree, parsed, report } = readFontGlifs(bytes, { fileName });
      const r = await importTree(tree, { parsed });
      for (const p of report.problems) r.report.problems.push(p); // a loop: a font of 65,535 glyphs can name 131,070 problems, past what a spread passes
      r.report.fontFile = { flavor: report.flavor, names: report.names, notRead: report.notRead, glyphs: report.glyphs };
      return r;
    },

    /**
     * Files from a folder the person picked (webkitdirectory or a directory handle read on the main thread).
     * With linked: true the folder stays linked, so the files as read become the sync baseline:
     * the next syncLinked writes what Stemma changed and only reports files changed on disk since.
     */
    async importFiles({ files, linked = false }) {
      const r = await importTree(new Map(files));
      if (linked) {
        const pickedRoot = findProjectRoot(files.map(([p]) => p)) ?? '';
        const baseline = {};
        for (const [p, d] of files) {
          if (pickedRoot && !p.startsWith(pickedRoot + '/')) continue;
          if (/(^|\/)cache\//.test(p)) continue;
          baseline[pickedRoot ? p.slice(pickedRoot.length + 1) : p] = hashBytes(d);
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
