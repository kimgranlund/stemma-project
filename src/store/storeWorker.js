// The store worker: the only code that writes to OPFS. The page and the
// agent's tool workers send it requests; it runs them one at a time, so a
// canvas save and an agent save can never interleave their writes.
//
// Request:  { id, method, args }      method is a createProjectStore method
// Reply:    { id, ok, result } or { id, ok: false, error: { message, name?, stack? } }
// A FileSystemDirectoryHandle passed as args.handle (a linked folder) is
// wrapped as linkedFS here.

import { createDirectoryFS, opfsRoot } from './fs.js';
import { createProjectStore } from './store.js';
import { createReopenRounds } from './reopenRounds.js';

let storePromise = null;
// A static preview's storage scope comes in the worker URL (?scope=pr-12); see opfsRoot.
const scope = new URL(self.location.href).searchParams.get('scope');
// Folder locks are shared by every tab of the origin, so a preview's scope goes in their names too.
// remember: the store keeps the open project's font, so a save sends only changed glyphs and the
// script's digest is taken here, off the page's main thread (store.js).
const options = { deferCopy: true, remember: true, locks: navigator.locks ?? null, lockPrefix: `stemma-store${scope ? `:${scope}` : ''}`, estimate: navigator.storage?.estimate ? () => navigator.storage.estimate() : null };
const store = () => (storePromise ??= opfsRoot(scope).then((root) => createProjectStore(createDirectoryFS(root, { syncAccess: true }), options)));

let queue = Promise.resolve();
// The reopen cache is written between requests, a short job at a time.
const rounds = createReopenRounds({ step: async () => (await (await store()).request('reopenWrite')).did, enqueue: (job) => { queue = queue.then(job); } });
self.onmessage = (event) => {
  const { id, method, args = {} } = event.data;
  // The page was hidden: a whole round, not the one piece the store's method writes.
  if (method === 'reopenWrite') { rounds.begin(); self.postMessage({ id, ok: true, result: null }); return; }
  rounds.arrived();
  queue = queue.then(async () => {
    try {
      const s = await store();
      if (args.handle) args.linkedFS = createDirectoryFS(args.handle);
      delete args.handle;
      // An import copy that failed (settle() below) is written again first; while it still fails,
      // every request fails with what to do, a save included, so nothing passes silently. Listing,
      // deleting and freeing storage still run (RUNS_WHILE_COPY_FAILS), so the person can make room.
      const result = await s.request(method, args);
      const transfer = result?.bytes instanceof Uint8Array ? [result.bytes.buffer] : [];
      self.postMessage({ id, ok: true, result }, { transfer });
    } catch (err) {
      self.postMessage({ id, ok: false, error: { message: err.message, name: err.name, stack: err.stack } });
    }
    // Hold the queue until an import's files are in storage, after the font has gone to the page.
    // A copy that fails is kept and written again by retryCopy() before the next request.
    await store().then((s) => s.settle()).catch(() => {});
    rounds.answered(method);
  });
};
