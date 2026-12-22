// Exercise the production worker, in-memory project store and compact answer service.
import { Worker } from 'node:worker_threads';
import { createEvidencePages } from '../../src/agent/evidencePages.js';
import { createNumeralRegistry } from '../../src/agent/numeralRegistry.js';
import { buildCollection } from '../../src/reference/index.js';
import { createMemoryFS } from '../../src/store/fs.js';
import { createProjectStore } from '../../src/store/store.js';
import { searchPredicates } from '../../src/workers/jobs.js';
import { createWorkerPool } from '../../src/workers/pool.js';
import { fixtureContext } from './phrases-v1/fixture.mjs';

// Adapt only the browser message transport to a Node thread.
function factory() {
  const entry = new URL('../../src/workers/worker.js', import.meta.url);
  const source = `import { parentPort } from 'node:worker_threads';
    globalThis.self = { postMessage: message => parentPort.postMessage(message) };
    await import('${entry.href}');
    parentPort.on('message', data => self.onmessage({ data }));`;
  const worker = new Worker(new URL('data:text/javascript,' + encodeURIComponent(source)));
  worker.on('message', data => worker.onmessage({ data }));
  worker.on('error', err => worker.onerror(err));
  return worker;
}

export async function withWorker(pins, run) {
  const pool = createWorkerPool({ size: 1, factory });
  const versions = { project: 'synthetic', projectRevision: '1', grammar: pins.grammar, vocabulary: pins.vocabulary,
    review: pins.observations, permissions: '1', method: 'inspection-1', index: '1' };

  async function open(observations, context = fixtureContext(), previews = new Map(), previous = null) {
    const store = previous?.store ?? createProjectStore(createMemoryFS());
    const reg = createNumeralRegistry({}, () => {});
    reg.connect(store, () => context);
    const pin = previous?.pin ?? await reg.install(await buildCollection({
      id: 'phrase-suite', version: '1', observations, previews,
    }, context));
    if (previous) await reg.restore([pin]);
    const produce = searchPredicates.bind(null, pool);
    const view = createEvidencePages(reg, pin, { revisions: () => versions, produce });
    return { reg, pin, store, view, snapshot: { ...versions, collection: pin }, ranked: produce.bind(null, reg, pin) };
  }

  try { return await run(open); }
  finally { pool.terminate(); }
}
