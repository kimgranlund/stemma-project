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

import { subFS, eachFile } from './fs.js';
import { loadProject, saveProject, exportTree, findProjectRoot, ensureGlyphIds } from './project.js';
import { join, dirname, basename, toText, safeName } from '../formats/filePaths.js';
import { ulid } from '../core/ids.js';
import { createImporter } from './storeImport.js';
import { zipProject, buildExportFile, compareSavedSample } from './storeExport.js';
import { syncToLinked } from './storeLinked.js';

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


  async function exists(id) { return (await rootFS.list(`projects/${id}`)).length > 0; }

  const importer = createImporter({ rootFS, projectFS, deferCopy, holding, hold, exists, trash });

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
      out.push({ id, files, own: importer.unwrittenId() === id });
    }
    return out;
  }

  async function trashEntries() {
    const files = await rootFS.list('trash');
    return { entries: new Set(files.map((p) => p.split('/')[1])).size, files: files.length };
  }

  return {
    settle: importer.settle,
    retryCopy: importer.retryCopy,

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
      importer.dropUnwritten(projectId);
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
            // History, session scripts, checkpoint objects, saved proposals and build receipts stay with the original.
            if (rel != null && (/^(history|objects|proposals|vocab\/scripts)\//.test(rel) || rel === 'stemma.json' || rel === 'proof/builds.json')) continue;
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

    /** The project as a .stemma.zip (cache/ left out). @param {{ projectId: string }} req */
    async exportZip({ projectId }) { return zipProject(projectFS(projectId), projectId); },

    importZip: importer.importZip,
    importGlyphs: importer.importGlyphs,
    importFont: importer.importFont,

    /** A file to hand to the person, built from the saved project (storeExport.js, buildExportFile). */
    async exportFile({ projectId, format = 'zip', options = {} }) { return buildExportFile(projectFS(projectId), projectId, { format, options }); },

    /** A sample text in the saved source against the exact bytes of a build (storeExport.js, compareSavedSample). */
    async compareSample({ projectId, text, bytes, targetId = null, active = null }) { return compareSavedSample(projectFS(projectId), { text, bytes, targetId, active }); },

    importFiles: importer.importFiles,

    /** Sync the project to its linked folder on disk (storeLinked.js, syncToLinked). */
    async syncLinked({ projectId, linkedFS }) { return syncToLinked(projectFS(projectId), linkedFS); },

    ensureGlyphIds,
  };
}
