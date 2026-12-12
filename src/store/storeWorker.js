// The store worker: the only code that writes to OPFS. The page and the
// agent's tool workers send it requests; it runs them one at a time, so a
// canvas save and an agent save can never interleave their writes.
//
// Request:  { id, method, args }      method is a createProjectStore method
// Reply:    { id, ok, result } or { id, ok: false, error: { message } }
// A FileSystemDirectoryHandle passed as args.handle (a linked folder) is
// wrapped as linkedFS here.

import { createDirectoryFS, opfsRoot } from './fs.js';
import { createProjectStore } from './store.js';

let storePromise = null;
// A static preview's storage scope comes in the worker URL (?scope=pr-12); see opfsRoot.
const scope = new URL(self.location.href).searchParams.get('scope');
const store = () => (storePromise ??= opfsRoot(scope).then((root) => createProjectStore(createDirectoryFS(root, { syncAccess: true }), { deferCopy: true })));

let queue = Promise.resolve();
self.onmessage = (event) => {
  const { id, method, args = {} } = event.data;
  queue = queue.then(async () => {
    try {
      const s = await store();
      // An import copy that failed (settle() below) is written again first; while it still fails,
      // every request fails with what to do, a save included, so nothing passes silently.
      await s.retryCopy();
      if (typeof s[method] !== 'function') throw new Error(`Unknown store method ${method}`);
      if (args.handle) args.linkedFS = createDirectoryFS(args.handle);
      delete args.handle;
      const result = await s[method](args);
      const transfer = result?.bytes instanceof Uint8Array ? [result.bytes.buffer] : [];
      self.postMessage({ id, ok: true, result }, transfer);
    } catch (err) {
      self.postMessage({ id, ok: false, error: { message: err.message, name: err.name } });
    }
    // Hold the queue until an import's files are in storage, after the font has gone to the page.
    // A copy that fails is kept and written again by retryCopy() before the next request.
    await store().then((s) => s.settle()).catch(() => {});
  });
};
