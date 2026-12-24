// The page's handle on the project store. Requests go to the store worker,
// which owns OPFS. Where module workers or OPFS are missing, the same store
// runs on the main thread (OPFS through createWritable) so saving still works.
//
//   const store = createStoreClient();
//   const { projectId } = await store.save({ font, history, sessionId });
//   const { font, report } = await store.load({ projectId });
//   const { bytes, fileName } = await store.exportZip({ projectId });
//
// The worker holds the font it last sent or was sent (store.js, remember), named by a base token. A
// save then posts only the glyph records that are not the ones of that font (the model's records are
// never changed in place, rule P4, apart from glyph-id fills, which are posted too), so a one-glyph
// edit posts one glyph, never the whole model. A worker that answers stale, a save with full, and
// every save after the worker died post the whole font. Saves are chained: one is posted only once the
// one before it has answered.
//
// A compiled font (importFont) is read on both sides at once: the worker builds and saves it, and the
// page builds the same font from its own copy of the bytes in slices of a few milliseconds
// (fontFile.js, fontFromBytes; src/core/slices.js), so the worker answers with ids and numbers only
// and no font is cloned across (docs/design/opening-compiled-fonts.md, decision of 17 December 2026).
// The page gives both sides the project id, the time and the first glyph id, so both build one font;
// each reading's fingerprint is compared, and on a mismatch the page drops the worker's base and saves
// its own font whole. A refusal on either side stops the other; one on the page after the worker saved
// the project removes that project.

import { createDirectoryFS, opfsRoot } from './fs.js';
import { createProjectStore } from './store.js';
import { fontFromBytes } from './fontFile.js';
import { inSlices } from '../core/slices.js';
import { ulid } from '../core/ids.js';

/** Two readings' fingerprints (readFontSteps) are the same numbers. */
const sameFingerprint = (a, b) => !!a && !!b && ['glyphs', 'points', 'operations', 'hash'].every((k) => typeof a[k] === 'number' && a[k] === b[k]);

/**
 * The error a store worker's refusal becomes on the page: its name and stack kept, and `side: 'worker'` so a
 * failed open or save says which side refused (fileFailureEntry in src/diag/capture.js, docs/design/problems-and-diagnostics.md, decision of 16
 * December 2026). A worker that crashed carries only its message. landed: a save that failed will still be
 * on disk (store.js save).
 * @param {{ message?: string, name?: string, stack?: string, landed?: boolean }} [info]
 */
function refusedByWorker({ message, name, stack, landed } = {}) {
  const err = /** @type {Error & { side?: string, landed?: boolean }} */ (new Error(message));
  if (name && name !== 'Error') err.name = name;
  if (stack) err.stack = stack;
  err.side = 'worker';
  if (landed) err.landed = true;
  return err;
}

/** The store worker's URL; a storage scope (see opfsRoot) rides along as ?scope=. */
export function storeWorkerUrl(scope = null, base = import.meta.url) {
  const url = new URL('./storeWorker.js', base);
  if (scope) url.searchParams.set('scope', scope);
  return url;
}

/**
 * factory: makes the store worker. local: the store used on the main thread where there is no worker,
 * or once it died (OPFS by default).
 */
export function createStoreClient({ scope = null, factory = () => new Worker(storeWorkerUrl(scope), { type: 'module' }), local: makeLocal = null } = {}) {
  let worker = null;
  try { worker = factory(); } catch { worker = null; }
  const pending = new Map();
  let nextId = 1;
  let local = null;
  /** @type {{ id: string, base: string, font: any, noIds: Set<string> } | null} the font the worker holds, as the page holds it */
  let sent = null;
  const missingIds = (font) => new Set(Object.entries(font?.glyphs ?? {}).filter(([, g]) => !g?.id).map(([n]) => n));
  /** A result that carries a base: the worker now holds that font. */
  const holds = (r, font = r?.font) => { sent = worker && r?.base && font ? { id: r.projectId, base: r.base, font, noIds: missingIds(font) } : null; return r; };

  if (worker) {
    worker.onmessage = ({ data }) => {
      const job = pending.get(data.id);
      pending.delete(data.id);
      if (!job) return;
      if (data.ok) job.resolve(data.result);
      else job.reject(refusedByWorker(data.error));
    };
    worker.onerror = (e) => { for (const job of pending.values()) job.reject(refusedByWorker({ message: e.message ?? 'store worker failed' })); pending.clear(); worker = null; sent = null; };
  }

  /** Runs before every save is posted, one sent again included: the save gives the worker another base. @type {() => void} */
  let beforeSave = () => {};

  async function call(method, args = {}) {
    if (method === 'save') { askPersist(); beforeSave(); }
    if (worker) {
      return new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        worker.postMessage({ id, method, args });
      });
    }
    local ??= makeLocal ? Promise.resolve(makeLocal()) : opfsRoot(scope).then((root) => createProjectStore(createDirectoryFS(root), { lockPrefix: `stemma-store${scope ? `:${scope}` : ''}`, estimate: navigator.storage?.estimate ? () => navigator.storage.estimate() : null }));
    const s = await local;
    if (args.handle) args = { ...args, linkedFS: createDirectoryFS(args.handle) };
    return s.request(method, args);
  }

  // Ask once for persistent storage: unpersisted OPFS data can be evicted under storage pressure.
  let persistAsked = null;
  function askPersist() {
    persistAsked ??= (navigator.storage?.persist?.() ?? Promise.resolve(false)).catch(() => false);
    return persistAsked;
  }

  // Saves run one after another: each waits for the one before it, its stale retry included, so a
  // retry never lands after a later save and leaves an older font on disk.
  let saving = Promise.resolve();
  function save(args) {
    const run = saving.then(() => saveNow(args));
    saving = run.catch(() => {});
    return run;
  }

  /** Save: the changed glyphs only, when the worker holds the font this one was edited from. */
  async function saveNow(args) {
    const font = args.font;
    const id = font?.project?.manifest?.id;
    let r = null;
    if (worker && sent && !args.full && id && id === sent.id) {
      const changed = {};
      for (const [name, g] of Object.entries(font.glyphs)) if (g !== sent.font.glyphs[name] || sent.noIds.has(name)) changed[name] = g;
      r = await call('save', { ...args, font: { ...font, glyphs: null }, delta: { base: sent.base, order: Object.keys(font.glyphs), changed } });
      if (r?.stale) r = null;
    }
    r ??= await call('save', args);
    return holds(r, font);
  }

  /**
   * A compiled font, read on both sides (see the header). Without a worker the store reads it here,
   * at once, and answers with the font.
   * @param {{ bytes: Uint8Array, fileName?: string }} args
   */
  async function importFont({ bytes, fileName = 'Font.otf' }) {
    if (!worker) return holds(await call('importFont', { bytes, fileName }));
    const now = Date.now(), projectId = ulid(now), idSeed = ulid(now);
    const stop = new AbortController();
    const there = call('importFont', { bytes, fileName, projectId, now, idSeed, lean: true });
    there.catch((err) => stop.abort(err)); // the worker refused: the page stops reading at its next slice
    let here;
    try {
      here = await fontFromBytes(bytes, { fileName, projectId, now, idSeed, drive: (steps) => inSlices(steps, { signal: stop.signal }) });
    } catch (err) {
      if (stop.signal.aborted) throw stop.signal.reason;
      // The page refused: the worker reads the same bytes under the same budgets and refuses alike, but
      // a project it saved anyway is removed, so nothing is left that the person never saw open.
      const saved = await there.catch(() => null);
      if (saved) await call('remove', { projectId, permanently: true }).catch((e) => { err.message += ` (the project ${projectId} the store saved could not be removed: ${e.message}; delete it from the project list)`; });
      throw err;
    }
    const r = await there;
    const { font, report } = here;
    if (sameFingerprint(r.fingerprint, here.fingerprint)) return holds({ projectId, base: r.base, font, report }, font);
    // The two readings differ: the font shown is the page's, so it is saved whole, compared file by
    // file, and becomes the base the next save is read against.
    report.problems.push({ problem: 'the page and the store worker read this font differently, so the page\'s reading was saved again whole', fix: 'Nothing to do; if it happens again with this font, report it with the font attached.', places: [{ kind: 'read-twice', file: fileName, at: [] }] });
    sent = null;
    const s = await save({ font, full: true });
    return { projectId, font, report, base: s.base };
  }

  return {
    list: () => call('list'),
    save,
    load: async (args) => holds(await call('load', args)),
    /** The digest of the font the worker holds as base (store.js digest), or { digest: null }. */
    digest: (args) => (worker ? call('digest', args) : Promise.resolve({ digest: null })),
    /** What to ask of the font the worker holds before a save replaces it; one function, the last given. @param {() => void} fn */
    onSave: (fn) => { beforeSave = fn; },
    remove: (args) => call('remove', args),
    storage: () => call('storage'),
    freeStorage: () => call('freeStorage'),
    copy: (args) => call('copy', args),
    exportZip: (args) => call('exportZip', args),
    exportFile: (args) => call('exportFile', args),
    compareSample: (args) => call('compareSample', args),
    removeCollection: (args) => call('removeCollection', args),
    readCollection: (args) => call('readCollection', args),
    writeCollection: (args) => call('writeCollection', args),
    readFiles: (args) => call('readFiles', args),
    importZip: async (args) => holds(await call('importZip', args)),
    importGlyphs: async (args) => holds(await call('importGlyphs', args)),
    importFont,
    importFiles: async (args) => holds(await call('importFiles', args)),
    recordImport: (args) => call('recordImport', args),
    syncLinked: (args) => call('syncLinked', args),
    /** true once the browser agreed to keep the data; false means it may be evicted. */
    persisted: () => askPersist(),
    get inWorker() { return !!worker; },
  };
}

/** Read every file under a picked directory handle into [path, bytes] pairs (main thread). */
export async function readDirectoryHandle(handle) {
  const fs = createDirectoryFS(handle);
  const out = [];
  for (const p of await fs.list()) if (!/(^|\/)cache\//.test(p)) out.push([p, await fs.read(p)]);
  return out;
}

/** Read the files of an <input type=file webkitdirectory> selection into [path, bytes] pairs. */
export async function readFileList(fileList) {
  const out = [];
  for (const f of fileList) {
    const p = f.webkitRelativePath || f.name;
    if (/(^|\/)(cache\/|\.DS_Store$)/.test(p)) continue;
    out.push([p, new Uint8Array(await f.arrayBuffer())]);
  }
  return out;
}
