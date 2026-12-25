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
// Opening one (which may finish a batch left part way, and is what a remembering store's memory is
// read from) and reading it whole (readFiles, copy, exportZip, syncLinked) hold it too, so none sees
// half of another tab's batch. The locks are not re-entrant: no method nests one name.
//
// With remember (the store worker), the store keeps the project it last opened, imported or saved:
// the font as the page holds it, a base token that names that font, and what it knows of the files
// on disk (project.js, savedState). A save may then send only the glyphs that changed since that
// base (delta), and the digest of that font is taken here, off the page's main thread. A save that
// cannot be read against the base answers { stale: true } and the page sends the whole font.

import { collectionFiles } from './collectionFiles.js';
import { subFS, eachFile, holdsFile } from './fs.js';
import { loadProject, saveProject, exportTree, findProjectRoot, cutSaveRoot, manifestText, ensureGlyphIds, savedState, SAVE_TOKEN } from './project.js';
import { modelDigest } from '../core/digest.js';
import { join, dirname, basename, toText, safeName } from '../formats/filePaths.js';
import { ulid } from '../core/ids.js';
import { createImporter } from './storeImport.js';
import { zipProject, buildExportFile, compareSavedSample } from './storeExport.js';
import { syncToLinked } from './storeLinked.js';
import { importRecord, isOriginals, openedState, writeImportRecord } from './originals.js';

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
 * remember: keep the last opened, imported or saved project (its font, a base token and its
 * savedState), so a save can send only changed glyphs (save's delta) and digest() can run here.
 * onSlowKeep: called when a save has compared what it would lose (originals.js) for a second.
 */
export function createProjectStore(rootFS, { deferCopy = false, locks = globalThis.navigator?.locks ?? null, lockPrefix = 'stemma-store', estimate = null, remember = false, onSlowKeep = undefined } = {}) {
  const projectFS = (id) => subFS(rootFS, `projects/${id}`);

  /** @type {{ id: string, base: string, font: any, known: ReturnType<typeof savedState> } | null} the project this store holds (remember) */
  let held = null;
  /**
   * Each project's font.project.ufoDirs as last saved here, and the opening it belongs to: each load and import marks
   * the font it answers with (font.project.opening), and a record is used only for saves of the font it was made for,
   * whatever has been opened, imported or deleted under that id since (#883). A new family has no mark.
   * @type {Map<string, { opening: string | undefined, dirs: Record<string, Record<string, string>> }>}
   */
  const ufoDirs = new Map();
  /**
   * What is known of each project's files since the last open of it here, for keeping what a save would lose (originals.js,
   * openedState): the font as read until a save lands, with or without remember. A save of a project this store did not
   * open (Save as, a worker started again) reads the font again from the files.
   * @type {Map<string, ReturnType<typeof openedState>>}
   */
  const opens = new Map();
  /** @param {string} id @param {any} font @param {string | null} [token] the one on disk when it was read */
  const markOpening = (id, font, token = null) => {
    font.project.opening = ulid();
    for (const o of opens.values()) o.font = null; // one font as read is enough in memory; a late save of another project reads its own again
    opens.set(id, openedState(font, token));
  };
  /** Hold a project's font as the page now holds it; returns the new base token, or undefined without remember. */
  function keep(id, font, known) {
    if (!remember) return undefined;
    held = { id, base: ulid(), font, known };
    return held.base;
  }
  /** What the store knows of a project's files on disk is no longer to be trusted: its next save lists and reads them all. */
  function forget(id) { if (held?.id === id) { held.known.disk = null; held.known.listing = null; } }
  /**
   * An import answered: hold its font, with what its import save wrote when it says (a compiled font's,
   * storeImport.js), else with nothing known of its files until its first save. The worker writes no
   * other request until the import's files are in storage (settle), and a copy that failed is written
   * again whole and forgotten (request), so what the import save wrote is what is on disk.
   */
  /** @param {any} r */
  const imported = ({ known = null, brought = null, ...r }) => {
    markOpening(r.projectId, r.font);
    if (brought) toRecord.set(r.projectId, { brought, root: r.font.project.dir, writing: null });
    return { ...r, base: keep(r.projectId, r.font, known ?? savedState()) };
  };
  /**
   * What an import has read, until its record is written (originals.js, importRecord): the open does not wait for it.
   * @type {Map<string, { brought: import('./originals.js').Brought, root: string, record?: { name: string, text: string } | null, writing: Promise<void> | null }>}
   */
  const toRecord = new Map();
  /** Write a project's import record, when it is still to be written; one that fails is tried again by the next save. @param {string} id @returns {Promise<void>} */
  async function recordImport(id) {
    const waiting = toRecord.get(id);
    if (!waiting) return;
    waiting.writing ??= (async () => {
      // Made once: a write that fails is tried again with the same file, so it leaves no second one behind.
      if (waiting.record === undefined) waiting.record = await importRecord(waiting.brought);
      const record = waiting.record;
      const paths = record ? await holding(id, () => (toRecord.has(id) ? writeImportRecord(projectFS(id), waiting.root, record) : [])) : [];
      if (held?.id === id) for (const p of paths) held.known.listing?.add(p); // no other save has made these, so the listing stays true
      toRecord.delete(id);
    })().finally(() => { waiting.writing = null; });
    return waiting.writing;
  }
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


  const exists = (/** @type {string} */ id) => holdsFile(rootFS, `projects/${id}`);

  const importer = createImporter({ rootFS, projectFS, deferCopy, holding, hold, exists, trash });

  /** Move a project to trash/, its stemma.json last, so one that fails part way stays in the list to be deleted again. The trash is kept until freeStorage() empties it. then runs before another tab can. @param {string} id @param {() => Promise<void>} [then] */
  async function trash(id, then = async () => {}) {
    const files = await rootFS.list(`projects/${id}`);
    const move = (/** @type {string} */ dest, /** @type {boolean} */ manifest) => eachFile(files.filter((p) => (basename(p) === 'stemma.json') === manifest), (p) => rootFS.rename(p, dest + p.slice(`projects/${id}`.length)));
    await holding('trash', async () => {
      // Each copy has a folder of its own there, also where two go in one millisecond (#1048).
      const there = new Set(await rootFS.children('trash'));
      let at = Date.now();
      while (there.has(`${id}-${at}/`)) at++;
      const dest = `trash/${id}-${at}`;
      await move(dest, false); await move(dest, true); await then();
    });
    await rootFS.removeTree(`projects/${id}`);
  }

  /** Whether a project folder has no stemma.json, not even one that a save cut short was putting in place. @param {string} id @param {string[]} paths its files */
  const noProject = async (id, paths) => findProjectRoot(paths) == null && (await cutSaveRoot(projectFS(id), paths)) == null;

  /** Project folders with no stemma.json: an import cut short (a closed tab), or one being written now. */
  async function unfinished() {
    const all = await rootFS.list('projects');
    const byId = new Map();
    for (const p of all) { const id = p.split('/')[1]; byId.set(id, (byId.get(id) ?? 0) + 1); }
    const out = [];
    for (const [id, files] of byId) {
      if (!(await noProject(id, all.filter((p) => p.startsWith(`projects/${id}/`)).map((p) => p.slice(`projects/${id}/`.length))))) continue;
      out.push({ id, files, own: importer.unwrittenId() === id });
    }
    return out;
  }

  async function trashEntries() {
    const files = await rootFS.list('trash');
    return { entries: new Set(files.map((p) => p.split('/')[1])).size, files: files.length };
  }

  return {
    ...collectionFiles(rootFS, holding),
    settle: importer.settle,
    retryCopy: importer.retryCopy,

    /**
     * Run one request as the store worker does: a failed import copy is written again first, and
     * while it still fails every request fails saying so, except those in RUNS_WHILE_COPY_FAILS.
     */
    async request(method, args = {}) {
      if (!Object.hasOwn(this, method) || typeof this[method] !== 'function' || method === 'request' || method === 'settle' || method === 'retryCopy') throw new Error(`Unknown store method ${method}`);
      if (!RUNS_WHILE_COPY_FAILS.has(method)) {
        const retried = importer.unwrittenId();
        await this.retryCopy();
        if (retried) forget(retried); // written again whole: the next save compares every file
      }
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
          if (!(await noProject(u.id, await projectFS(u.id).list()))) return false;
          await rootFS.removeTree(`projects/${u.id}`);
          return true;
        });
        if (done) removed.push(u.id); else kept.push({ id: u.id, why: 'another tab is writing it, or it was finished meanwhile' });
      }
      return { trashEmptied, removed, kept };
    },

    /** Projects in the store: [{ id, name, root }]. Each project folder is looked into level by level (shallowRoot), never listed whole. */
    async list() {
      const ids = (await rootFS.children('projects')).filter((n) => n.endsWith('/')).map((n) => n.slice(0, -1));
      const out = [];
      for (const id of ids) {
        const fs = projectFS(id);
        const root = await shallowRoot(fs);
        // No stemma.json: an import copy cut short or still being written (perhaps by another tab's
        // worker, so it is not removed here), not a project.
        if (root == null) continue;
        let name = id;
        try { name = JSON.parse(await manifestText(fs, root)).name ?? id; } catch { /* unreadable manifest */ }
        out.push({ id, name, root });
      }
      return out;
    },

    /**
     * Save a font. A font with no project id becomes a new project.
     * delta: { base, order, changed } in place of font.glyphs: the glyph names in order, and the glyph
     * records that are not the ones of the font held as base (by object, on the page); every other
     * glyph is the held one. Answers { stale: true } when this store does not hold that base.
     * full: compare every file on disk, whatever this store remembers of them.
     * places, refused: of what the open found, for the originals a save keeps (saveProject, opts.originals).
     * Returns { projectId, root, written, removed, unchanged, manifest, glyphIds, unknownWords,
     * compared, full, listed, ufoDirs, base, originals }: compared, full, listed and ufoDirs as saveProject says; base names the font as saved;
     * originals counts the files kept in originals/ by this save, or by one before it that landed and then failed, or is null.
     * An error carries landed: true when what this save was writing is on disk, or will be once the project is
     * next opened or saved: it stopped after its journal was ready, or after the last file (#886).
     */
    async save({ font, delta = null, full = false, history = [], sessionId = null, now = Date.now(), extraFiles, removeFiles, unknownWords = null, unknownWordsBase = null, places = [], refused = [] }) {
      if (delta) {
        const id = font.project?.manifest?.id;
        if (!held || held.id !== id || held.base !== delta.base) return { stale: true };
        const glyphs = {};
        for (const name of delta.order) {
          const g = Object.hasOwn(delta.changed, name) ? delta.changed[name] : held.font.glyphs[name];
          if (!g) return { stale: true };
          glyphs[name] = g;
        }
        font = { ...font, glyphs };
      }
      let id = font.project?.manifest?.id;
      if (!id) {
        id = ulid();
        font = { ...font, project: { ...(font.project ?? {}), dir: null, manifest: { ...(font.project?.manifest ?? {}), id } } };
      }
      // An import's record comes before its first save, so that a linked folder gets it with that one. A save does not fail for it.
      await recordImport(id).catch(() => {});
      const known = remember ? (held?.id === id ? held.known : savedState()) : null;
      if (full && known) { known.disk = null; known.listing = null; }
      // The masters' folders by the saves this store has made of the project, one that failed late or has not been
      // answered yet included: the page's font may not say them (#883).
      const opening = font.project?.opening, kept = ufoDirs.get(id);
      if (kept && kept.opening === opening) {
        const said = font.project?.ufoDirs ?? {};
        font = { ...font, project: { ...font.project, ufoDirs: { ...said, ...Object.fromEntries(Object.entries(kept.dirs).map(([m, dirs]) => [m, { ...said[m], ...dirs }])) } } };
      }
      let opened = opens.get(id);
      if (!opened) opens.set(id, opened = openedState(null, null));
      /** @type {{ landed: boolean, ufoDirs?: Record<string, Record<string, string>> }} */
      const batch = { landed: false };
      let r, base;
      try {
        // Held while saving: a safe write replaces stemma.json by a rename, so for a moment it is not there.
        r = await holding(id, () => saveProject(projectFS(id), font, { history, sessionId, now, extraFiles, removeFiles, unknownWords, unknownWordsBase, known, batch, originals: { opened, places, refused, slow: onSlowKeep } }));
        ufoDirs.set(id, { opening, dirs: r.ufoDirs });
        base = keep(id, font, known);
      } catch (err) {
        if (batch.landed && batch.ufoDirs) ufoDirs.set(id, { opening, dirs: batch.ufoDirs });
        if (batch.landed) throw Object.assign(err instanceof Error ? err : new Error(String(err)), { landed: true });
        throw err;
      }
      const originals = opened.untold;
      opened.untold = null;
      return { projectId: id, root: r.root, written: r.written, removed: r.removed, unchanged: r.unchanged, manifest: r.manifest, glyphIds: r.glyphIds, unknownWords: r.unknownWords, compared: r.compared, full: r.full, listed: r.listed, ufoDirs: r.ufoDirs, base, originals };
    },

    /**
     * Open a project. Held under its folder's lock: opening may finish or roll back a batch left part
     * way (recoverJournal), and what a remembering store keeps of the files must be one moment of the
     * folder, so no other tab's save or recovery may run between its reads and the token it keeps.
     */
    async load({ projectId }) {
      if (!(await exists(projectId))) throw new Error(`No project ${projectId} in this browser.`);
      const fs = projectFS(projectId);
      const known = savedState();
      const r = await holding(projectId, async () => {
        // The token is read before the files and again after: where there are no Web Locks, a save
        // that ran in between changed it, and then nothing read is remembered.
        const tokenAt = async (dir) => (dir == null ? null : toText(await fs.read(join(dir, SAVE_TOKEN))));
        const before = await tokenAt(await shallowRoot(fs));
        if (!remember) { known.token = before; return loadProject(fs); }
        const seen = new Map(), listed = new Set();
        const loaded = await loadProject(fs, { seen, listed });
        const after = await tokenAt(loaded.font.project.dir);
        // The files read are what is on disk: a save with no edit then reads none of them again, and
        // lists the folder only if another save has written it since.
        if (before === after && loaded.report.recovered == null) { known.disk = seen; known.listing = listed; }
        known.token = after;
        return loaded;
      });
      markOpening(projectId, r.font, known.token);
      return { projectId, ...r, base: keep(projectId, r.font, known) };
    },

    /**
     * The digest of the font held as base (core/digest.js modelDigest, without its project record, as
     * the session's script takes it), computed here so a font-wide pass never runs on the page's main
     * thread. { digest: null } when this store does not hold that base.
     * @param {{ projectId: string, base: string }} req
     */
    async digest({ projectId, base }) {
      if (!held || held.id !== projectId || held.base !== base) return { digest: null };
      return { digest: await modelDigest({ ...held.font, project: null }).catch(() => null) };
    },

    /**
     * Text files of a saved project, by folder or by path, relative to the project
     * folder: readFiles({ projectId, prefix: 'history/checkpoints/' }) or
     * readFiles({ projectId, paths: ['objects/ab/cd….glif'] }). Returns [[path, text]], or
     * [[path, bytes]] with bytes: true (the chat's images in attachments/). A path that is not
     * there is left out. Read under the folder's lock, so never half of another tab's batch (a
     * checkpoint without its objects).
     */
    async readFiles({ projectId, prefix = null, paths = null, bytes = false }) {
      return holding(projectId, async () => {
        const fs = projectFS(projectId);
        // Paths in the project this store holds are read under its folder, with no listing, while the
        // token on disk says no other save has written the folder since this store last did.
        const root = paths && held?.id === projectId && held.known.token != null ? held.font.project?.dir : null;
        if (root != null && toText(await fs.read(join(root, SAVE_TOKEN))) === held.known.token) return readPaths(fs, root, paths, bytes);
        return readFilesNow(fs, { prefix, paths, bytes });
      });
    },

    /**
     * Delete a project: to trash/ (kept until freeStorage), or permanently, which frees its room now.
     * Deleting the opened font whose copy is still failing stops the retries: its files go with it.
     */
    async remove({ projectId, permanently = false }) {
      if (!/^[0-9A-Z]{26}$/.test(String(projectId))) throw new Error(`remove: ${projectId} is not a project id`);
      importer.dropUnwritten(projectId);
      if (held?.id === projectId) held = null;
      opens.delete(projectId);
      toRecord.delete(projectId);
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
     * checkpoint objects, open proposals and the originals a save kept stay with the original. The original is only read: a
     * copy that fails part way is removed again and the original is untouched.
     * Returns { projectId, root, manifest }.
     */
    async copy({ projectId, familyName, now = Date.now() }) {
      const name = String(familyName ?? '').trim();
      if (!name) throw new Error('copy: give the copy a family name');
      // Read under the original's lock, so never half of a batch another tab is writing there.
      const tree = await holding(projectId, () => exportTree(projectFS(projectId)));
      const root = findProjectRoot([...tree.keys()]);
      if (root == null) throw new Error(`copy: ${projectId} has no stemma.json`);
      const manifest = JSON.parse(toText(tree.get(join(root, 'stemma.json'))));
      const id = ulid(now);
      const newRoot = `${safeName(name, 'Untitled')}.stemma`;
      const iso = new Date(now).toISOString().replace(/\.\d+Z$/, 'Z');
      const next = { ...manifest, id, name, created: iso, copiedFrom: { id: manifest.id ?? projectId, name: manifest.name ?? null, at: iso } };
      const fs = projectFS(id), opened = openedState(null, null);
      // The font to be saved in it may have none of the kerning that is in the files of this open any more (#1051).
      opened.kerning = new Set(opens.get(projectId)?.kerning);
      try {
        await holding(id, async () => {
          // The tree is re-based on the folder that holds the .stemma folder, so sources kept beside it
          // (sources.designspace "../src/…") land beside the copy's folder in the same place.
          const parent = dirname(root);
          for (const [p, d] of tree) {
            const q = parent && parent !== '.' ? (p.startsWith(parent + '/') ? p.slice(parent.length + 1) : p) : p;
            const inRoot = q.startsWith(basename(root) + '/');
            const rel = inRoot ? q.slice(basename(root).length + 1) : null;
            // History, session scripts, checkpoint objects, saved proposals, build receipts and kept originals stay with the original.
            if (rel != null && (isOriginals(rel) || /^(history|objects|proposals|vocab\/scripts)\//.test(rel) || rel === 'stemma.json' || rel === 'proof/builds.json')) continue;
            await fs.write(rel != null ? join(newRoot, rel) : q, d);
          }
          await fs.write(join(newRoot, 'stemma.json'), new TextEncoder().encode(JSON.stringify(next, null, 2) + '\n'));
        });
      } catch (err) {
        await holding(id, () => trash(id)).catch(() => {}); // the copy's own error is the one to report
        throw err;
      }
      opens.set(id, opened);
      return { projectId: id, root: newRoot, manifest: next };
    },

    /** The project as a .stemma.zip (cache/ left out). @param {{ projectId: string }} req */
    async exportZip({ projectId }) { return holding(projectId, () => zipProject(projectFS(projectId), projectId)); },

    async importZip(req) { return imported(await importer.importZip(req)); },
    async importGlyphs(req) { return imported(await importer.importGlyphs(req)); },
    /**
     * A compiled font (storeImport.js). lean: the page builds the same font from its own copy of the
     * bytes (client.js), so the answer carries no font or report, only { projectId, base, fingerprint }:
     * a reply of a few hundred bytes, where the font itself takes seconds to clone at 2 million points.
     * @param {{ bytes: Uint8Array, fileName?: string, projectId?: string, now?: number, idSeed?: string, lean?: boolean }} req
     */
    async importFont({ lean = false, ...req }) {
      const r = imported(await importer.importFont(req));
      return lean ? { projectId: r.projectId, base: r.base, fingerprint: r.fingerprint } : r;
    },

    /** A file to hand to the person, built from the saved project (storeExport.js, buildExportFile). */
    async exportFile({ projectId, format = 'zip', options = {}, strict = false }) { return buildExportFile(projectFS(projectId), projectId, { format, options, strict }); },

    /** A sample text in the saved source against the exact bytes of a build (storeExport.js, compareSavedSample). */
    async compareSample({ projectId, text, bytes, targetId = null, active = null }) { return compareSavedSample(projectFS(projectId), { text, bytes, targetId, active }); },

    async importFiles(req) { return imported(await importer.importFiles(req)); },

    /** Write the record of an import into its originals/ (originals.js), asked once its font is open; nothing for any other open. @param {{ projectId: string }} req */
    async recordImport({ projectId }) { await recordImport(projectId); },

    /** Sync the project to its linked folder on disk (storeLinked.js, syncToLinked); the next save then compares every file. */
    async syncLinked({ projectId, linkedFS }) {
      forget(projectId);
      return holding(projectId, () => syncToLinked(projectFS(projectId), linkedFS));
    },

    ensureGlyphIds,
  };
}

/** readFiles' reads, on a project folder: [[path relative to the project folder, text or bytes]]. */
async function readFilesNow(fs, { prefix, paths, bytes }) {
  const all = await fs.list();
  const root = findProjectRoot(all);
  if (paths) return readPaths(fs, root, paths, bytes);
  const strip = (p) => (root ? p.slice(root.length + 1) : p);
  return readEach(fs, all.filter((p) => strip(p).startsWith(prefix ?? '')).map((p) => [strip(p), p]), bytes);
}

/** Paths relative to the project folder `root`, read: [[path, text or bytes]], a missing one left out. */
const readPaths = (fs, root, paths, bytes) => readEach(fs, paths.map((p) => join(root, p)).map((p) => [root ? p.slice(root.length + 1) : p, p]), bytes);

/** @param {any} fs @param {Array<[string, string]>} pairs [path to report, path to read] @param {boolean} bytes */
async function readEach(fs, pairs, bytes) {
  const out = [];
  for (const [name, p] of pairs) {
    const data = await fs.read(p);
    if (data == null) continue;
    out.push([name, bytes ? (typeof data === 'string' ? new TextEncoder().encode(data) : data) : toText(data)]);
  }
  return out;
}

/**
 * findProjectRoot of a project folder, found level by level with fs.children, so the thousands of
 * .glif files below the manifest are never listed: the shallowest stemma.json, and of several at that
 * depth the one whose path sorts first, as findProjectRoot picks from a sorted list. With none, the folder
 * of a save cut short while it put stemma.json in place (cutSaveRoot).
 * @param {any} fs @returns {Promise<string | null>}
 */
async function shallowRoot(fs) {
  let level = [''];
  const cut = [];
  while (level.length) {
    const hits = [], next = [];
    for (const dir of level) {
      for (const name of await fs.children(dir)) {
        if (name === 'stemma.json') hits.push(join(dir, name));
        else if (name.startsWith('stemma.json.')) cut.push(join(dir, name));
        else if (name.endsWith('/')) next.push(join(dir, name.slice(0, -1)));
      }
    }
    if (hits.length) return dirname(hits.sort()[0]);
    level = next;
  }
  return cutSaveRoot(fs, cut);
}
