// The project store: every project's working copy, in one file system.
//
//   <root>/projects/<project id>/Atlas.stemma/...   byte-identical to the folder on disk
//   <root>/trash/<project id>-<time>/...             deleted projects
//
// In the app the root is OPFS and this runs in the store worker, the only
// writer in its tab. Tests run it on a memory fs. Every method takes and returns
// plain data, so the worker can pass it through postMessage unchanged.
//
// Tabs share the root, each with its own worker. A write that can leave a project folder without its
// stemma.json for a moment (an import, a copy, a save, a delete) holds that folder's Web Lock, so
// freeStorage() in another tab removes a folder with no manifest only when no worker is writing it.

import { subFS, createMemoryFS, eachFile } from './fs.js';
import { loadProject, saveProject, exportTree, findProjectRoot, findSources, ensureGlyphIds } from './project.js';
import { zipTree, unzipTree } from './zip.js';
import { join, dirname, basename, hashBytes, toText, safeName } from '../formats/filePaths.js';
import { ulid } from '../core/ids.js';
import { readGlyphsData } from './glyphsApp/readGlyphs.js';
import { drawOutSmart } from '../core/smart.js';
import { writeGlif } from './glif.js';
import { writeGlyphs } from './glyphsApp/writeGlyphs.js';
import { findPackage, readPackage, writePackage } from './glyphsApp/package.js';
import { parseOpenStep } from './glyphsApp/openstep.js';
import { compileFonts } from '../export/compile.js';
import { compileVariable } from '../export/variable.js';
import { variableFontPlan, compileVariableFonts } from '../export/variableFonts.js';
import { compareSample } from '../export/proof.js';
import { digestOf } from '../core/digest.js';
import { exportTargets } from '../export/sources.js';
import { derivedTargets } from '../export/derive.js';
import { defaultMasterOf } from '../core/model.js';

/** A receipt for each built font: its file name, the SHA-256 of its exact bytes and the target it came from. */
async function buildsOf(fonts, format) {
  return Promise.all(fonts.map(async (f) => ({ fileName: f.fileName, digest: await digestOf(f.bytes), targetId: f.target?.id ?? null, styleName: f.target?.styleName ?? null, format, bytes: f.bytes })));
}

/**
 * Requests the store worker runs while a failed import copy still fails to write (retryCopy): the
 * ones that only read the project list or free storage, so the person can make room from inside
 * Stemma. Every other request waits for the copy, so none reads or saves over half a project.
 */
export const RUNS_WHILE_COPY_FAILS = new Set(['list', 'storage', 'remove', 'freeStorage']);

/**
 * locks: a Web Locks manager (navigator.locks in a page or worker), shared by every tab of the origin;
 * null where there is none, and then freeStorage() leaves folders with no manifest alone.
 * lockPrefix keeps the lock names of stores on different roots (a preview's scope) apart.
 * estimate: navigator.storage.estimate, for the usage and quota storage() reports.
 */
export function createProjectStore(rootFS, { deferCopy = false, locks = globalThis.navigator?.locks ?? null, lockPrefix = 'stemma-store', estimate = null } = {}) {
  const projectFS = (id) => subFS(rootFS, `projects/${id}`);
  const lockName = (id) => `${lockPrefix}:${id}`;

  /** Run fn holding the lock on a project folder (or on 'trash'). The locks are not re-entrant: never nest the same name. */
  function holding(id, fn) {
    return locks ? locks.request(lockName(id), fn) : fn();
  }

  /** Take a folder's lock and keep it until release() is called; resolves once it is held. */
  async function hold(id) {
    if (!locks) return () => {};
    /** @type {() => void} */
    let release;
    const held = /** @type {Promise<void>} */ (new Promise((r) => { release = r; }));
    await /** @type {Promise<void>} */ (new Promise((acquired) => { locks.request(lockName(id), () => { acquired(); return held; }); }));
    return release;
  }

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

  async function exists(id) { return (await rootFS.list(`projects/${id}`)).length > 0; }

  /** Write a tree (Map of path -> bytes) as a new project, or as a copy when it was a plain UFO folder. */
  async function importTree(tree) {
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
      if (await exists(id)) await trash(id);
      // Read from the bytes in memory, not back from the file system, unless a save was cut short
      // and the journal must be finished there (issue #190).
      const journal = [...tree.keys()].some((p) => p.endsWith('cache/journal.jsonl'));
      if (journal) await holding(id, () => eachFile(tree, ([p, d]) => projectFS(id).write(p, d)));
      else await writeProject(id, [...tree]);
      const { font, report, unknownWords, skills } = await loadProject(journal ? projectFS(id) : createMemoryFS([...tree]));
      return { projectId: id, font, report, unknownWords, skills };
    }
    if (!findSources(paths)) {
      const pkg = findPackage(paths);
      if (pkg != null) return importGlyphsData(readPackage(tree, pkg), basename(pkg) || 'Font.glyphspackage');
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
    const mem = createMemoryFS([...tree].filter(([p]) => !srcDir || p.startsWith(srcDir + '/')).map(([p, d]) => [join(dir, 'sources', srcDir ? p.slice(srcDir.length + 1) : p), d]));
    font.project = { dir: null, manifest: { id } };
    await saveProject(mem, font);
    await writeProject(id, (await mem.list()).map((p) => [p, () => mem.read(p)]));
    const loaded = await loadProject(mem);
    loaded.report.problems.unshift(...report.problems);
    loaded.report.imported = true;
    loaded.report.assignedIds = report.assignedIds;
    return { projectId: id, ...loaded };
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

  /** Move a project to trash/. The trash is kept until freeStorage() empties it. */
  async function trash(id) {
    const files = await rootFS.list(`projects/${id}`);
    const dest = `trash/${id}-${Date.now()}`;
    await holding('trash', () => eachFile(files, (p) => rootFS.rename(p, dest + p.slice(`projects/${id}`.length))));
    await rootFS.removeTree(`projects/${id}`);
  }

  /** Project folders with no stemma.json: an import cut short (a closed tab), or one being written now. */
  async function unfinished() {
    const all = await rootFS.list('projects');
    const byId = new Map();
    for (const p of all) { const id = p.split('/')[1]; byId.set(id, (byId.get(id) ?? 0) + 1); }
    const out = [];
    for (const [id, files] of byId) {
      if (findProjectRoot(all.filter((p) => p.startsWith(`projects/${id}/`)).map((p) => p.slice(`projects/${id}/`.length))) != null) continue;
      out.push({ id, files, own: unwritten?.id === id });
    }
    return out;
  }

  async function trashEntries() {
    const files = await rootFS.list('trash');
    return { entries: new Set(files.map((p) => p.split('/')[1])).size, files: files.length };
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

    /**
     * Run one request as the store worker does: a failed import copy is written again first, and
     * while it still fails every request fails saying so, except those in RUNS_WHILE_COPY_FAILS.
     */
    async request(method, args = {}) {
      if (!Object.hasOwn(this, method) || typeof this[method] !== 'function' || method === 'request' || method === 'settle' || method === 'retryCopy') throw new Error(`Unknown store method ${method}`);
      if (!RUNS_WHILE_COPY_FAILS.has(method)) await this.retryCopy();
      return this[method](args);
    },

    /**
     * What takes room in browser storage: { projects, trash: { entries, files }, unfinished: [{ id,
     * files, own }], usage, quota }. Unfinished folders have no stemma.json; own marks the opened font
     * whose copy this store is still trying to write. usage and quota are the browser's estimate for the
     * whole origin, in bytes, or null where it gives none.
     */
    async storage() {
      const est = estimate ? await estimate().catch(() => null) : null;
      return { projects: (await this.list()).length, trash: await trashEntries(), unfinished: await unfinished(), usage: est?.usage ?? null, quota: est?.quota ?? null };
    },

    /**
     * Free storage: empty trash/ and remove project folders with no stemma.json that no tab is writing.
     * A folder whose lock another tab holds is kept (inUse), as is the opened font whose copy this
     * store is still trying to write (own). Without Web Locks no tab can tell, so every unfinished
     * folder is kept. Returns { trashEmptied, removed, kept: [{ id, why }] }.
     */
    async freeStorage() {
      const { entries: trashEmptied } = await trashEntries();
      await holding('trash', () => rootFS.removeTree('trash'));
      const removed = [], kept = [];
      for (const u of await unfinished()) {
        if (u.own) { kept.push({ id: u.id, why: 'the font open here, still to be written' }); continue; }
        if (!locks) { kept.push({ id: u.id, why: 'this browser cannot tell whether another tab is writing it' }); continue; }
        const done = await locks.request(lockName(u.id), { ifAvailable: true }, async (lock) => {
          if (!lock) return false;
          // Looked at again under the lock: a writer may have finished it since the list was read.
          if (findProjectRoot(await projectFS(u.id).list()) != null) return false;
          await rootFS.removeTree(`projects/${u.id}`);
          return true;
        });
        if (done) removed.push(u.id); else kept.push({ id: u.id, why: 'another tab is writing it, or it was finished meanwhile' });
      }
      return { trashEmptied, removed, kept };
    },

    /** Projects in the store: [{ id, name, root }]. */
    async list() {
      const ids = [...new Set((await rootFS.list('projects')).map((p) => p.split('/')[1]))];
      const out = [];
      for (const id of ids) {
        const fs = projectFS(id);
        const root = findProjectRoot(await fs.list());
        // No stemma.json: an import copy cut short or still being written (perhaps by another tab's
        // worker, so it is not removed here), not a project.
        if (root == null) continue;
        let name = id;
        try { name = JSON.parse(toText(await fs.read(join(root, 'stemma.json')))).name ?? id; } catch { /* unreadable manifest */ }
        out.push({ id, name, root });
      }
      return out;
    },

    /** Save a font. A font with no project id becomes a new project. */
    async save({ font, history = [], sessionId = null, now = Date.now(), extraFiles, removeFiles, unknownWords = null, unknownWordsBase = null }) {
      let id = font.project?.manifest?.id;
      if (!id) {
        id = ulid();
        font = { ...font, project: { ...(font.project ?? {}), dir: null, manifest: { ...(font.project?.manifest ?? {}), id } } };
      }
      // Held while saving: a safe write replaces stemma.json by a rename, so for a moment it is not there.
      const r = await holding(id, () => saveProject(projectFS(id), font, { history, sessionId, now, extraFiles, removeFiles, unknownWords, unknownWordsBase }));
      return { projectId: id, root: r.root, written: r.written, removed: r.removed, unchanged: r.unchanged, manifest: r.manifest, glyphIds: r.glyphIds, unknownWords: r.unknownWords };
    },

    async load({ projectId }) {
      if (!(await exists(projectId))) throw new Error(`No project ${projectId} in this browser.`);
      return { projectId, ...(await loadProject(projectFS(projectId))) };
    },

    /**
     * Text files of a saved project, by folder or by path, relative to the project
     * folder: readFiles({ projectId, prefix: 'history/checkpoints/' }) or
     * readFiles({ projectId, paths: ['objects/ab/cd….glif'] }). Returns [[path, text]], or
     * [[path, bytes]] with bytes: true (the chat's images in attachments/). A path that is not
     * there is left out.
     */
    async readFiles({ projectId, prefix = null, paths = null, bytes = false }) {
      const fs = projectFS(projectId);
      const all = await fs.list();
      const root = findProjectRoot(all);
      const strip = (p) => (root ? p.slice(root.length + 1) : p);
      const wanted = paths ? paths.map((p) => join(root, p)) : all.filter((p) => strip(p).startsWith(prefix ?? ''));
      const out = [];
      for (const p of wanted) {
        const data = await fs.read(p);
        if (data == null) continue;
        out.push([strip(p), bytes ? (typeof data === 'string' ? new TextEncoder().encode(data) : data) : toText(data)]);
      }
      return out;
    },

    /**
     * Delete a project: to trash/ (kept until freeStorage), or permanently, which frees its room now.
     * Deleting the opened font whose copy is still failing stops the retries: its files go with it.
     */
    async remove({ projectId, permanently = false }) {
      if (!/^[0-9A-Z]{26}$/.test(String(projectId))) throw new Error(`remove: ${projectId} is not a project id`);
      if (unwritten?.id === projectId) { unwritten.release(); unwritten = null; }
      if (permanently) {
        await holding(projectId, () => rootFS.removeTree(`projects/${projectId}`));
        return { removed: projectId };
      }
      await holding(projectId, () => trash(projectId));
      return { trashed: projectId };
    },

    /**
     * A copy of a saved project as a new project with its own id, name and folder (#88: a Height
     * experiment made from a Width family). Sources, settings, skills and samples come along; history,
     * checkpoint objects and open proposals stay with the original. The original is only read: a
     * copy that fails part way is removed again and the original is untouched.
     * Returns { projectId, root, manifest }.
     */
    async copy({ projectId, familyName, now = Date.now() }) {
      const name = String(familyName ?? '').trim();
      if (!name) throw new Error('copy: give the copy a family name');
      const tree = await exportTree(projectFS(projectId));
      const root = findProjectRoot([...tree.keys()]);
      if (root == null) throw new Error(`copy: ${projectId} has no stemma.json`);
      const manifest = JSON.parse(toText(tree.get(join(root, 'stemma.json'))));
      const id = ulid(now);
      const newRoot = `${safeName(name, 'Untitled')}.stemma`;
      const iso = new Date(now).toISOString().replace(/\.\d+Z$/, 'Z');
      const next = { ...manifest, id, name, created: iso, copiedFrom: { id: manifest.id ?? projectId, name: manifest.name ?? null, at: iso } };
      const fs = projectFS(id);
      try {
        await holding(id, async () => {
          // The tree is re-based on the folder that holds the .stemma folder, so sources kept beside it
          // (sources.designspace "../src/…") land beside the copy's folder in the same place.
          const parent = dirname(root);
          for (const [p, d] of tree) {
            const q = parent && parent !== '.' ? (p.startsWith(parent + '/') ? p.slice(parent.length + 1) : p) : p;
            const inRoot = q.startsWith(basename(root) + '/');
            const rel = inRoot ? q.slice(basename(root).length + 1) : null;
            // History, checkpoint objects, saved proposals and build receipts stay with the original.
            if (rel != null && (/^(history|objects|proposals)\//.test(rel) || rel === 'stemma.json' || rel === 'proof/builds.json')) continue;
            await fs.write(rel != null ? join(newRoot, rel) : q, d);
          }
          await fs.write(join(newRoot, 'stemma.json'), new TextEncoder().encode(JSON.stringify(next, null, 2) + '\n'));
        });
      } catch (err) {
        await trash(id).catch(() => {});
        throw err;
      }
      return { projectId: id, root: newRoot, manifest: next };
    },

    /** The project as a .stemma.zip (cache/ left out). */
    async exportZip({ projectId }) {
      const tree = await exportTree(projectFS(projectId));
      const root = findProjectRoot([...tree.keys()]);
      return { bytes: await zipTree(tree), fileName: `${root ?? projectId}.zip` };
    },

    async importZip({ bytes }) { return importTree(await unzipTree(bytes)); },

    /**
     * A Glyphs 2 or 3 .glyphs file becomes a new project: converted to UFOs, then opened
     * like a UFO folder. A .glyphspackage comes in through importFiles or importZip.
     */
    async importGlyphs({ bytes, fileName = 'Font.glyphs' }) {
      return importGlyphsData(parseOpenStep(toText(bytes)), fileName);
    },

    /**
     * A file to hand to the person, built from the saved project:
     *   zip     the .stemma folder as a .stemma.zip (cache/ left out)
     *   ufo     the designspace and its UFOs only, as Family-ufo.zip, for fontmake and other UFO tools
     *   glyphs         a Glyphs 3 .glyphs file (src/store/glyphsApp/writeGlyphs.js)
     *   glyphspackage  the same as a Glyphs 3 package folder, Name.glyphspackage, in a zip
     * Returns { bytes, fileName, files }.
     * @param {{ projectId: string, format?: string, options?: { only?: string, masters?: boolean, keepOverlaps?: boolean, omitSkipped?: boolean } }} req
     */
    async exportFile({ projectId, format = 'zip', options = {} }) {
      if (format === 'zip') { const r = await this.exportZip({ projectId }); return { ...r, files: null }; }
      const fs = projectFS(projectId);
      const tree = await exportTree(fs);
      // The model is read from the same bytes, not from the file system a second time (issue #190).
      const saved = createMemoryFS([...tree]);
      const root = findProjectRoot([...tree.keys()]);
      const manifest = JSON.parse(toText(tree.get(join(root, 'stemma.json'))));
      const dsPath = join(root, manifest.sources.designspace);
      const srcDir = dirname(dsPath);
      const name = (root ?? projectId).replace(/\.stemma$/, '');
      if (format === 'ufo') {
        const out = new Map();
        for (const [p, d] of tree) if (p.startsWith(srcDir + '/')) out.set(join(`${name}-ufo`, p.slice(srcDir.length + 1)), d);
        // Smart placements are drawn out, as glyphsLib does, because no other UFO tool reads Stemma's smart keys.
        const { font } = await loadProject(saved);
        let drawnOut = 0;
        for (const m of font.masters) for (const g of Object.values(font.glyphs)) {
          const layer = g.layers[m.id];
          const flat = layer && drawOutSmart(font, layer);
          if (!flat || flat === layer) continue;
          out.set(join(`${name}-ufo`, m.ufo.dir, 'glyphs', m.ufo.contents[g.name]), writeGlif(g, flat, { isDefault: m.id === font.defaultMaster }));
          drawnOut++;
        }
        const notes = drawnOut ? [`${drawnOut} glyph layer${drawnOut === 1 ? ' has' : 's have'} smart components drawn out into outlines, so fontmake and other UFO tools draw what Stemma shows.`] : [];
        return { bytes: await zipTree(out), fileName: `${name}-ufo.zip`, files: out.size, notes };
      }
      if (format === 'glyphs' || format === 'glyphspackage') {
        const { font } = await loadProject(saved);
        const { text, doc, notes } = writeGlyphs(font, tree, srcDir, { omitSkipped: !!options.omitSkipped, label: `export ${format}` });
        if (format === 'glyphs') return { bytes: new TextEncoder().encode(text), fileName: `${name}.glyphs`, files: null, notes };
        const out = new Map([...writePackage(doc)].map(([p, t]) => [join(`${name}.glyphspackage`, p), t]));
        return { bytes: await zipTree(out), fileName: `${name}.glyphspackage.zip`, files: out.size, notes };
      }
      if (format === 'otf' || format === 'ttf') {
        const { font } = await loadProject(saved);
        const r = await compileFonts(font, { format, tree, srcDir, only: options.only ?? null, masters: !!options.masters, keepOverlaps: !!options.keepOverlaps, omitSkipped: !!options.omitSkipped });
        if (!r.fonts.length) throw new Error(`export: no font was built. ${r.failed.map((f) => `${f.font}: ${f.reason}`).join(' ')}`);
        const notes = [...r.failed.map((f) => `Not built: ${f.font}: ${f.reason}`), ...r.notes];
        const fonts = r.fonts.map((f) => f.fileName);
        const builds = await buildsOf(r.fonts, format);
        if (r.fonts.length === 1) return { bytes: r.fonts[0].bytes, fileName: r.fonts[0].fileName, files: null, fonts, builds, failed: r.failed, notes };
        const out = new Map(r.fonts.map((f) => [join(`${name}-${format}`, f.fileName), f.bytes]));
        return { bytes: await zipTree(out), fileName: `${name}-${format}.zip`, files: out.size, fonts, builds, failed: r.failed, notes };
      }
      if (format === 'variable') {
        const { font } = await loadProject(saved);
        const plan = variableFontPlan(font);
        if (!plan.single) {
          // The designspace describes its variable fonts (<variable-fonts>, or one per discrete value): each is built (issue #236).
          const r = await compileVariableFonts(font, { tree, srcDir, omitSkipped: !!options.omitSkipped, only: options.only ?? null, plan });
          if (!r.fonts.length) throw new Error(`export variable: no font was built. ${r.failed.map((f) => `${f.font}: ${f.reason}`).join(' ')}`);
          const notes = [...r.failed.map((f) => `Not built: ${f.font}: ${f.reason}`), ...r.notes];
          const built = r.fonts.map((f) => {
            const m = font.masters.find((x) => x.id === f.defaultMaster);
            return { ...f, target: { kind: 'master', id: f.defaultMaster, styleName: m?.name ?? f.styleName } };
          });
          const builds = await buildsOf(built, 'variable');
          const fonts = built.map((f) => f.fileName);
          if (built.length === 1) return { bytes: built[0].bytes, fileName: built[0].fileName, files: null, fonts, builds, failed: r.failed, notes };
          const out = new Map(built.map((f) => [join(`${name}-variable`, f.fileName), f.bytes]));
          return { bytes: await zipTree(out), fileName: `${name}-variable.zip`, files: out.size, fonts, builds, failed: r.failed, notes };
        }
        const def = defaultMasterOf(font);
        // The variable italic, when the default master has a derived italic recipe (issue #85). It never
        // takes the upright down with it: a failure is a note, as a static font that is not built.
        let it = null, failed = [];
        try { it = await compileVariable(font, { tree, srcDir, omitSkipped: !!options.omitSkipped, italic: true }); }
        catch (err) { failed = [{ font: 'the variable italic', reason: err.message }]; }
        // Built after the italic, so its STAT links to an italic only when one was built.
        const r = await compileVariable(font, { tree, srcDir, omitSkipped: !!options.omitSkipped, linkItalic: !!it });
        // The upright last, so "the last build" (a bare sample compare) is the upright.
        const built = [
          ...(it ? [{ ...it.font, target: { kind: 'derived', id: `derived:${def.id}`, styleName: it.font.styleName } }] : []),
          { ...r.font, target: { kind: 'master', id: def.id, styleName: def.name } },
        ];
        const builds = await buildsOf(built, 'variable');
        const notes = [...failed.map((f) => `Not built: ${f.font}: ${f.reason}`), ...r.notes, ...(it ? it.notes.filter((n) => !r.notes.includes(n)).map((n) => `${it.font.fileName}: ${n}`) : [])];
        if (!it) return { bytes: r.font.bytes, fileName: r.font.fileName, files: null, fonts: [r.font.fileName], builds, failed, notes };
        const out = new Map(built.map((f) => [join(`${name}-variable`, f.fileName), f.bytes]));
        return { bytes: await zipTree(out), fileName: `${name}-variable.zip`, files: out.size, fonts: built.map((f) => f.fileName), builds, failed, notes };
      }
      throw new Error(`export: unknown format ${format}. Formats: zip, ufo, glyphs, glyphspackage, otf, ttf, variable`);
    },

    /**
     * A sample text in the saved source against the exact bytes of a built font
     * (src/export/proof.js). targetId is the master, instance or derived italic the build came
     * from; the default master when it is not given.
     */
    async compareSample({ projectId, text, bytes, targetId = null, active = null }) {
      const fs = projectFS(projectId);
      const tree = await exportTree(fs);
      // The model is read from the same bytes, not from the file system a second time (issue #190).
      const saved = createMemoryFS([...tree]);
      const root = findProjectRoot([...tree.keys()]);
      const manifest = JSON.parse(toText(tree.get(join(root, 'stemma.json'))));
      const srcDir = dirname(join(root, manifest.sources.designspace));
      const { font } = await loadProject(saved);
      const { targets: own } = exportTargets(font);
      const targets = [...own, ...derivedTargets(font, own).targets];
      let target = targets.find((t) => t.id === (targetId ?? defaultMasterOf(font).id));
      let note = null;
      // A build of a derived italic whose recipe was cleared or turned off since: its upright is the nearest source.
      const upright = !target && targetId?.startsWith('derived:') ? targets.find((t) => t.id === targetId.slice(8)) : null;
      if (upright) {
        target = upright;
        note = `This is a build of ${upright.styleName}'s derived italic, whose recipe is cleared or off now; the source side is ${upright.styleName} upright, without the recipe's swaps.`;
      }
      if (!target) throw new Error(`compare: no master or instance with the id ${targetId}. Fonts: ${targets.map((t) => `${t.styleName} (${t.id})`).join(', ')}`);
      const r = await compareSample({ font, tree, srcDir, target, text, bytes, active });
      return note ? { ...r, targetNote: note } : r;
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
        await projectFS(r.projectId).write(join(r.font.project.dir, 'cache/linked.json'), JSON.stringify(baseline));
      }
      return r;
    },

    /**
     * Sync the project to a linked folder: the .stemma folder on disk, as an fs
     * over the FileSystemDirectoryHandle the person picked. Writes only changed
     * files. A file changed on disk since the last sync is not overwritten: it
     * comes back in `conflicts`. Sources linked from outside the folder are
     * left out, in `skipped`.
     */
    async syncLinked({ projectId, linkedFS }) {
      const fs = projectFS(projectId);
      const tree = await exportTree(fs);
      const root = findProjectRoot([...tree.keys()]);
      const stateFile = join(root, 'cache/linked.json');
      const last = JSON.parse(toText(await fs.read(stateFile)) ?? '{}');
      const next = {}, written = [], conflicts = [], skipped = [];
      for (const [full, bytes] of tree) {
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
    },

    ensureGlyphIds,
  };
}
