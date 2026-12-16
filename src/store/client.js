// The page's handle on the project store. Requests go to the store worker,
// which owns OPFS. Where module workers or OPFS are missing, the same store
// runs on the main thread (OPFS through createWritable) so saving still works.
//
//   const store = createStoreClient();
//   const { projectId } = await store.save({ font, history, sessionId });
//   const { font, report } = await store.load({ projectId });
//   const { bytes, fileName } = await store.exportZip({ projectId });

import { createDirectoryFS, opfsRoot } from './fs.js';
import { createProjectStore } from './store.js';

/** The store worker's URL; a storage scope (see opfsRoot) rides along as ?scope=. */
export function storeWorkerUrl(scope = null, base = import.meta.url) {
  const url = new URL('./storeWorker.js', base);
  if (scope) url.searchParams.set('scope', scope);
  return url;
}

export function createStoreClient({ scope = null, factory = () => new Worker(storeWorkerUrl(scope), { type: 'module' }) } = {}) {
  let worker = null;
  try { worker = factory(); } catch { worker = null; }
  const pending = new Map();
  let nextId = 1;
  let local = null;

  if (worker) {
    worker.onmessage = ({ data }) => {
      const job = pending.get(data.id);
      pending.delete(data.id);
      if (!job) return;
      if (data.ok) job.resolve(data.result);
      else job.reject(new Error(data.error.message));
    };
    worker.onerror = (e) => { for (const job of pending.values()) job.reject(new Error(e.message ?? 'store worker failed')); pending.clear(); worker = null; };
  }

  async function call(method, args = {}) {
    if (method === 'save') askPersist();
    if (worker) {
      return new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        worker.postMessage({ id, method, args });
      });
    }
    local ??= opfsRoot(scope).then((root) => createProjectStore(createDirectoryFS(root), { lockPrefix: `stemma-store${scope ? `:${scope}` : ''}`, estimate: navigator.storage?.estimate ? () => navigator.storage.estimate() : null }));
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

  return {
    list: () => call('list'),
    save: (args) => call('save', args),
    load: (args) => call('load', args),
    remove: (args) => call('remove', args),
    storage: () => call('storage'),
    freeStorage: () => call('freeStorage'),
    copy: (args) => call('copy', args),
    exportZip: (args) => call('exportZip', args),
    exportFile: (args) => call('exportFile', args),
    compareSample: (args) => call('compareSample', args),
    readFiles: (args) => call('readFiles', args),
    importZip: (args) => call('importZip', args),
    importGlyphs: (args) => call('importGlyphs', args),
    importFont: (args) => call('importFont', args),
    importFiles: (args) => call('importFiles', args),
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
