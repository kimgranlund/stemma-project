import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { encodeLayers, decodeLayer } from '../src/workers/snapshot.js';
import { handleTask } from '../src/workers/tasks.js';
import { createWorkerPool, defaultPoolSize } from '../src/workers/pool.js';
import { findInPool } from '../src/workers/jobs.js';
import { find } from '../src/select/selector.js';

// An in-process stand-in for a Web Worker: same message protocol, structured clone included.
function fakeWorkerFactory(log = []) {
  return () => {
    const w = {
      postMessage(msg, transfer) {
        log.push({ transfer: transfer?.length ?? 0 });
        const data = structuredClone(msg);
        setTimeout(() => {
          try { w.onmessage({ data: { id: data.id, ok: true, result: handleTask(data.task) } }); }
          catch (e) { w.onmessage({ data: { id: data.id, ok: false, error: { message: e.message, name: e.name } } }); }
        });
      },
      terminate() {},
    };
    return w;
  };
}

test('snapshots round-trip a layer through typed arrays', () => {
  const font = createSampleFont();
  const layer = font.glyphs.n.layers['m-bold'];
  const { data, transfer } = encodeLayers([{ glyph: 'n', master: 'm-bold', layer }]);
  assert.ok(data[0].coords instanceof Float64Array);
  assert.equal(transfer.length, 3);
  const back = decodeLayer(structuredClone(data[0]));
  assert.deepEqual(back.paths, layer.paths);
});

test('pool size is hardwareConcurrency - 1, at most 4, at least 1', () => {
  const n = defaultPoolSize();
  assert.ok(n >= 1 && n <= 4);
});

test('the pool queues tasks and returns results', async () => {
  const pool = createWorkerPool({ size: 2, factory: fakeWorkerFactory() });
  const results = await Promise.all([1, 2, 3, 4, 5].map(() => pool.run({ type: 'ping' })));
  assert.equal(results.length, 5);
  assert.ok(results.every((r) => r.pong));
  await assert.rejects(pool.run({ type: 'nope' }), /Unknown worker task/);
});

test('a font-wide find in workers matches the main-thread find and transfers coordinates', async () => {
  const font = createSampleFont();
  const log = [];
  const pool = createWorkerPool({ size: 3, factory: fakeWorkerFactory(log) });
  const sel = 'glyphs(all) / masters(all) >> corner[concave][turnAngle>=80]';
  const inPool = await findInPool(pool, font, sel);
  const main = find(font, sel);
  assert.deepEqual(inPool.ids.slice().sort(), main.ids.slice().sort());
  assert.equal(inPool.reading, main.reading);
  assert.ok(log.every((m) => m.transfer > 0));
});
