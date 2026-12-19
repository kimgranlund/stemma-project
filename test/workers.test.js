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

// W1: font-wide work goes to the pool when there is one, and says so.
test('font-wide find, apply, measure, check and metrics each run in the pool', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const runs = [];
  const real = createWorkerPool({ size: 2, factory: fakeWorkerFactory() });
  const pool = { size: real.size, run: (task, transfer) => { runs.push(task.type); return real.run(task, transfer); } };
  const s = createSession({ font: createSampleFont(), pool, glyph: 'n' });
  const found = await s.tools.find('glyphs(all) / masters(all) >> corner[concave][turnAngle>=80]');
  assert.equal(found.ranIn, 'workers');
  await s.tools.measure('turnAngle', found.handle);
  assert.equal((await s.tools.check('all')).ranIn, 'workers');
  assert.equal((await s.tools.metrics('all')).ranIn, 'workers');
  const applied = await s.tools.apply('inkTrap', 'glyphs(all) / masters(all) >> corner[concave][turnAngle>=80]', { depth: '0.5stem' });
  assert.equal(applied.ranIn, 'workers');
  assert.equal(applied.dryRunIn, 'workers');
  assert.deepEqual([...new Set(runs)].sort(), ['checkGlyphs', 'find', 'inkTargets', 'measureIds', 'outlineBounds', 'treatmentDryRun']);
});

// W2: workers send back ids, numbers, warnings and targets, never a model.
test('no worker task answers with paths, layers or glyphs', async () => {
  const { runOverLayers } = await import('../src/workers/jobs.js');
  const font = createSampleFont();
  const entries = Object.values(font.glyphs).flatMap((g) => Object.entries(g.layers).map(([master, layer]) => ({ glyph: g.name, master, layer })));
  const selector = { glyphs: { all: true }, masters: { all: true }, element: 'corner', preds: [], not: [] };
  const ids = Object.fromEntries(Object.values(font.glyphs).map((g) => [g.name, ['n1']]));
  const messages = [{ type: 'find', selector }, { type: 'inkTargets', selector }, { type: 'checkGlyphs' }, { type: 'measureIds', measure: 'turnAngle', ids }];
  const fresh = Object.fromEntries(Object.values(font.glyphs).map((g) => [g.name, [{ id: 't9', type: 'inkTrap', target: { node: 'n1' }, params: {} }]]));
  messages.push({ type: 'treatmentDryRun', fresh, existing: {}, envs: Object.fromEntries(font.masters.map((m) => [m.id, { unitsPerEm: 1000, master: { id: m.id, name: m.name }, defaults: {} }])) });
  const walk = (v, path) => {
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
      assert.ok(!['paths', 'layers', 'glyphs', 'points'].includes(k), `${path}.${k}`);
      walk(x, `${path}.${k}`);
    }
  };
  for (const m of messages) walk((await runOverLayers(null, font, entries, m)).results, m.type);
});

// #669: an inline and flow lines match every master to the first one, in a worker as on the main thread.
test('a dry run in the pool refuses the master that does not match the first one, as on the main thread', async () => {
  const { dryRunInPool } = await import('../src/workers/jobs.js');
  const { makeLayer } = await import('../src/core/model.js');
  const font = createSampleFont(), base = font.glyphs.n;
  // A bar whose flat top has a node: right of the channel in Bold, left of it in Light.
  const bar = (/** @type {string} */ id, /** @type {number} */ x) => makeLayer('n', id, 700, [{ closed: true, points: [[0, 0], [100, 0], [100, 700], [x, 700], [0, 700]] }]);
  const fresh = { n: [{ id: 't1', type: 'inline', target: { shape: '*' }, params: { end: 'through', width: 15 } }] };
  const pool = createWorkerPool({ size: 2, factory: fakeWorkerFactory() });
  for (const [order, fails] of /** @type {[string[], string][]} */ ([[['m-light', 'm-bold'], 'm-bold'], [['m-bold', 'm-light'], 'm-light']])) {
    const layers = Object.fromEntries(order.map((id) => [id, bar(id, id === 'm-bold' ? 80 : 20)]));
    const f = { ...font, glyphs: { ...font.glyphs, n: { ...base, layers } } };
    const here = await dryRunInPool(null, f, fresh, { inline: true }), there = await dryRunInPool(pool, f, fresh);
    assert.equal(here.results[0].fails[0]?.[1], fails);
    assert.match(here.results[0].fails[0][2], /by other segments than the first master's/);
    assert.deepEqual(there.results, here.results);
  }
  // Flow lines went wrong both ways: a Bold cut steeply was passed, and one with an arm was refused.
  const flow = { n: [{ id: 't1', type: 'fillLines', target: { shape: '*' }, params: { pattern: 'flow' } }] };
  for (const [top, refused] of /** @type {[number[][], boolean][]} */ ([[[[100, 450], [50, 600]], true], [[[100, 600], [400, 600]], false]])) {
    const bold = makeLayer('n', 'm-bold', 700, [{ closed: true, points: [[0, 0], [100, 0], ...top, [0, 700]] }]);
    const f = { ...font, glyphs: { ...font.glyphs, n: { ...base, layers: { 'm-light': bar('m-light', 50), 'm-bold': bold } } } };
    const here = await dryRunInPool(null, f, flow, { inline: true });
    assert.equal(here.results[0].fails.length > 0, refused);
    assert.deepEqual((await dryRunInPool(pool, f, flow)).results, here.results);
  }
});

// P6: an edit that lands while a job runs makes the job run again on the new font.
test('a find that a commit overtakes runs again on the new font', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const real = createWorkerPool({ size: 1, factory: fakeWorkerFactory() });
  let s, first = true, finds = 0;
  const pool = {
    size: 1,
    run: async (task, transfer) => {
      if (task.type === 'find') finds++;
      const r = real.run(task, transfer);
      if (first) { first = false; s.tools.edit([{ op: 'nudgeNodes', args: { ids: ['n2'], dx: -40, dy: 0 } }], { why: 'during the job' }); }
      return r;
    },
  };
  s = createSession({ font: createSampleFont(), pool, glyph: 'n' });
  const sel = 'glyphs(all) / masters(all) >> corner[concave][turnAngle>=80]';
  const found = await s.tools.find(sel);
  assert.equal(finds, 2, 'the first answer was for the font before the edit, so the job ran again');
  assert.equal(found.count, find(s.font, sel).count);
});

// W3: the pool and the main thread give the same answer, in the same order, whatever the pool size.
test('pooled check, measure and ink targets equal the inline ones, in entry order', async () => {
  const { runOverLayers } = await import('../src/workers/jobs.js');
  const font = createSampleFont();
  const entries = Object.values(font.glyphs).flatMap((g) => Object.entries(g.layers).map(([master, layer]) => ({ glyph: g.name, master, layer })));
  const selector = { glyphs: { all: true }, masters: { all: true }, element: 'corner', preds: [], not: [] };
  const ids = Object.fromEntries(Object.values(font.glyphs).map((g) => [g.name, ['n1', 'n2']]));
  for (const m of [{ type: 'inkTargets', selector }, { type: 'checkGlyphs' }, { type: 'measureIds', measure: 'turnAngle', ids }]) {
    const inline = (await runOverLayers(null, font, entries, m)).results;
    for (const size of [2, 3]) {
      const pool = createWorkerPool({ size, factory: fakeWorkerFactory() });
      assert.deepEqual((await runOverLayers(pool, font, entries, m)).results, inline, `${m.type} with ${size} workers`);
    }
  }
});

test('check in the pool sees components, as the main-thread check does', async () => {
  const { checkInPool } = await import('../src/workers/jobs.js');
  const { checkGlyph } = await import('../src/core/checks.js');
  const font = createSampleFont();
  const g = font.glyphs.n;
  const [first] = Object.keys(g.layers);
  g.layers[first] = { ...g.layers[first], components: [{ id: 'c1', base: 'o', transform: [1, 0, 0, 1, 0, 0] }] };
  const main = checkGlyph(g).filter((w) => w.code === 'incompatible');
  assert.ok(main.length, 'the fixture is incompatible');
  const { results } = await checkInPool(createWorkerPool({ size: 2, factory: fakeWorkerFactory() }), font, ['n']);
  assert.equal(results[0].warnings.filter((w) => w.code === 'incompatible').length, main.length);
});

// W3: apply's dry run gives the same placements and skips in the pool as inline.
test("apply's dry run skips the same targets in the pool as on the main thread", async () => {
  const { createSession } = await import('../src/agent/session.js');
  const sel = 'glyphs(all) / masters(all) >> corner';
  const inline = createSession({ font: createSampleFont(), glyph: 'n' });
  const a = await inline.tools.apply('inkTrap', sel, { depth: '0.5stem' });
  const pooled = createSession({ font: createSampleFont(), pool: createWorkerPool({ size: 3, factory: fakeWorkerFactory() }), glyph: 'n' });
  const b = await pooled.tools.apply('inkTrap', sel, { depth: '0.5stem' });
  assert.equal(a.dryRunIn, 'main thread');
  assert.equal(b.dryRunIn, 'workers');
  assert.ok(a.skippedCount > 0, 'some corners are skipped, so the comparison means something');
  assert.equal(b.traps, a.traps);
  assert.equal(b.skippedCount, a.skippedCount);
  assert.deepEqual(b.skipped, a.skipped);
  // Again with the traps already on: existing treatments go into the dry run too.
  const a2 = await inline.tools.apply('inkTrap', sel, { depth: '0.3stem' });
  const b2 = await pooled.tools.apply('inkTrap', sel, { depth: '0.3stem' });
  assert.ok(a2.replaced > 0);
  assert.deepEqual([b2.traps, b2.replaced, b2.skippedCount], [a2.traps, a2.replaced, a2.skippedCount]);
  assert.deepEqual(b2.skipped, a2.skipped);
});

// An edit that lands during the dry run: the rerun reads the font again, so ids don't clash,
// and a glyph deleted meanwhile gets no steps.
test("apply's dry run reruns on the new font when an edit lands while it runs", async () => {
  const { createSession } = await import('../src/agent/session.js');
  const real = createWorkerPool({ size: 1, factory: fakeWorkerFactory() });
  let s, once = true;
  const pool = { size: 1, run: async (task, transfer) => {
    if (task.type === 'treatmentDryRun' && once) {
      once = false;
      s.tools.edit([{ op: 'attachTreatment', args: { id: 't1', type: 'inkTrap', target: { node: 'n19' }, params: {} }, allMasters: true }], { why: 'Trap meanwhile', glyph: 'n' });
      s.tools.edit([{ op: 'deleteGlyph', args: { glyph: 'o' } }], { why: 'Delete o meanwhile' });
    }
    return real.run(task, transfer);
  } };
  s = createSession({ font: createSampleFont(), pool, glyph: 'n' });
  const r = await s.tools.apply('inkTrap', 'glyphs(all) / masters(all) >> corner[concave]', { depth: '0.5stem' });
  assert.ok(r.applied, JSON.stringify(r.note ?? r.warnings));
  assert.ok(!r.glyphs.includes('o'));
  const ids = s.font.glyphs.n.layers[s.font.masters[0].id].treatments.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length, 'no id is used twice');
});

// P6: a worker answer for an older font revision is never used. With an edit landing during every
// job, each pooled tool gives up after three runs and says so, and apply changes nothing.
test('every pooled tool drops an answer an edit has overtaken', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const sel = 'glyphs(all) / masters(all) >> corner[concave][turnAngle>=80]';
  const calls = {
    find: (s) => s.tools.find(sel),
    'find components': (s) => s.tools.find('glyphs(all) / masters(all) >> component:not([smart])'),
    measure: (s) => s.tools.measure('turnAngle', ['o/Bold/p1/n2', 'n/Bold/p1/n2']),
    check: (s) => s.tools.check('all'),
    apply: (s) => s.tools.apply('inkTrap', sel, { depth: '0.5stem' }),
    interpolate: (s) => s.tools.interpolate('n'),
  };
  for (const [name, call] of Object.entries(calls)) {
    const real = createWorkerPool({ size: 2, factory: fakeWorkerFactory() });
    let s, jobs = 0;
    const pool = {
      size: real.size,
      run: (task, transfer) => {
        jobs++;
        const r = real.run(task, transfer);
        s.tools.edit([{ op: 'nudgeNodes', args: { ids: ['n2'], dx: -1, dy: 0 } }], { why: 'during the job' });
        return r;
      },
    };
    s = createSession({ font: createSampleFont(), pool, glyph: 'n' });
    const edits = s.state.undoStack.length;
    await assert.rejects(Promise.resolve().then(() => call(s)), /changed three times/, `${name} refuses a stale answer`);
    assert.ok(jobs >= 3, `${name} ran its job again after each edit (${jobs} jobs)`);
    const treatments = Object.values(s.font.glyphs).flatMap((g) => Object.values(g.layers).flatMap((l) => l.treatments ?? []));
    assert.equal(treatments.length, 0, `${name} applied nothing from a stale answer`);
    assert.equal(s.state.undoStack.length, edits + jobs, `${name}: the only edits are the ones made during its jobs`);
    real.terminate?.();
  }
});

// The placements are read on the main thread after the pool answers, so they must be the new font's (#384).
test('check all reads broken placements from the font an edit left during its job', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const { runCommand } = await import('../src/agent/cli.js');
  for (const ends of ['mended', 'broken']) {
    const font = /** @type {any} */ (createSampleFont());
    const light = font.glyphs.v.layers['m-light'];
    font.glyphs.v = { ...font.glyphs.v, layers: { ...font.glyphs.v.layers, 'm-light': { ...light, components: [{ id: 'c1', base: 'ghost', transform: [1, 0, 0, 1, 0, 0] }] } } };
    const real = createWorkerPool({ size: 2, factory: fakeWorkerFactory() });
    let s = /** @type {any} */ (null), jobs = 0;
    const add = () => s.tools.edit([{ op: 'createGlyph', args: { glyph: 'ghost' } }], { why: 'Ghost' });
    /** The edit lands during the first job: it adds the glyph, or undoes the edit that added it. */
    const run = async (/** @type {any} */ task, /** @type {any} */ transfer) => {
      if (++jobs === 1) await (ends === 'mended' ? add() : runCommand(s, 'undo'));
      return real.run(task, transfer);
    };
    const pool = { size: real.size, run };
    s = createSession({ font, pool: /** @type {any} */ (pool), glyph: 'v' });
    if (ends === 'broken') add();
    const r = await s.tools.check('all');
    assert.ok(jobs >= 2, 'the job ran again');
    assert.equal(!!s.font.glyphs.ghost, ends === 'mended');
    assert.equal(r.warnings.filter((/** @type {any} */ w) => w.code === 'brokenComponent').length, ends === 'mended' ? 0 : 1, ends);
    real.terminate?.();
  }
});

// W1: metrics in the pool adds components on the main thread, so a composite reads the same as in view.
test('metrics of a composite glyph is the same in the pool and in view', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const { runCommand } = await import('../src/agent/cli.js');
  const pool = createWorkerPool({ size: 2, factory: fakeWorkerFactory() });
  const s = createSession({ font: createSampleFont(), pool, glyph: 'n' });
  await runCommand(s, `edit ${JSON.stringify([
    { op: 'createGlyph', args: { glyph: 'o.shift' } },
    { op: 'addComponent', args: { base: 'o', x: 30 } },
  ])} -- Shift o`);
  const pooled = await s.tools.metrics(['o.shift', 'n']);
  assert.equal(pooled.ranIn, 'workers');
  assert.equal(pooled.glyphs['o.shift'].Light.bounds.xMin, (await s.tools.metrics(['o'])).glyphs.o.Light.bounds.xMin + 30);
  const inView = createSession({ font: s.font, glyph: 'o.shift' }).tools.metrics();
  assert.deepEqual(pooled.glyphs['o.shift'], inView.glyphs['o.shift']);
});

// W5: every node type the vocabulary names survives a snapshot, so the encoding cannot fall behind it.
test('a snapshot keeps every node type in the nodeType scheme', async () => {
  const { readFileSync } = await import('node:fs');
  const scheme = JSON.parse(readFileSync(new URL('../src/vocab/schemes/nodeType.json', import.meta.url), 'utf8'));
  const types = scheme.concepts.map((c) => c.notation);
  assert.ok(types.length >= 4);
  const points = types.map((t, i) => ({ id: `n${i + 1}`, kind: 'node', nodeType: t, x: i * 10, y: 0 }));
  const layer = { width: 500, paths: [{ id: 'p1', closed: true, points }], components: [] };
  const { data } = encodeLayers([{ glyph: 'x', master: 'm', layer }]);
  assert.deepEqual(decodeLayer(data[0]).paths[0].points.map((p) => p.nodeType), types);
});
