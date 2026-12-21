// A page and its store worker in one thread, for the store tests (test/storeSaves.test.js,
// test/storeSavesFuzz.test.js): a session and a files service on a store client whose worker runs a
// remembering store, with every message cloned both ways as postMessage does.
import { createProjectStore } from '../../src/store/store.js';
import { createStoreClient } from '../../src/store/client.js';
import { createFileService } from '../../src/store/files.js';
import { createSampleFont } from '../../src/data/sampleFont.js';
import { createSession } from '../../src/agent/session.js';
import { runCommand } from '../../src/agent/cli.js';

/**
 * A store worker in this thread: messages are cloned both ways, as postMessage does, and run one at a
 * time. delay: milliseconds each message waits before it runs, so later posts can queue behind it.
 */
export function fakeWorker(store, log = [], { delay = 0 } = {}) {
  let queue = Promise.resolve();
  const w = {
    onmessage: null, onerror: null,
    postMessage(msg) {
      const data = structuredClone(msg);
      log.push(data);
      queue = queue.then(async () => {
        if (delay) await new Promise((r) => setTimeout(r, delay));
        try {
          const result = await store.request(data.method, data.args);
          w.onmessage({ data: structuredClone({ id: data.id, ok: true, result }) });
        } catch (err) {
          w.onmessage({ data: { id: data.id, ok: false, error: { message: err.message } } });
        }
      });
    },
  };
  return w;
}

/** A session and a files service on a store client whose worker runs a remembering store over root. */
export function page(root, { log = [], clock = 1765465200000, locks = null, reopenFrom = undefined } = {}) {
  const store = createProjectStore(root, { remember: true, locks, reopenFrom });
  let worker = null;
  const client = createStoreClient({ factory: () => (worker = fakeWorker(store, log)), local: () => createProjectStore(root, { locks: null }) });
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  let t = clock;
  const files = createFileService({ store: client, session, now: () => (t += 1000), newSessionId: () => 'test0001' });
  return { store, client, session, files, log, worker: () => worker, run: (line) => runCommand(session, line) };
}

