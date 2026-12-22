// #795, checked synthetic observations, two hosts and an independent scan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { createNumeralRegistry } from '../src/agent/numeralRegistry.js';
import { buildCollection, checkObservations, checkRecord, OBSERVATION_SCHEMA, searchObservations } from '../src/reference/index.js';
import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { vocab } from '../src/vocab/index.js';
import { searchReferences } from '../src/workers/jobs.js';
import { createWorkerPool } from '../src/workers/pool.js';

const digest = 'sha256:' + 'a'.repeat(64);
const ball = 'specimen:ball-terminal', curl = 'specimen:inward-curl', fill = 'specimen:line-fill';
const ending = 'specimen:terminal-shape';
const scalar = value => ({ kind: 'scalar', value });
const query = { intent: 'find', subjects: [scalar('2')], all: [ball] };
const pins = new Map();

function reading(id, partId, values) {
  return { revision: 1, producer: 'fixture', basis: 'judged', method: 'inspection', methodVersion: '1',
    evidence: { occurrenceId: id, partId, digest },
    review: { status: 'accepted', disputed: false, by: 'tester', at: '2026-12-22T00:00:00Z', reason: 'fixture' }, ...values };
}
function occurrence(id, character = '2', familyId = id, traits = [[ball]], instanceFields = {}, faceIndex = 0) {
  const locator = { kind: 'font', fileDigest: digest, faceIndex, glyphId: pins.size + 1, box: [0, 0, 60, 100],
    render: { engine: 'test', version: '1', ppem: 100, hinting: false } };
  const instance = { familyId, styleId: 'regular', script: 'Latn', form: 'lining', spacing: 'tabular',
    alternate: 'default', axes: {}, features: {}, ...instanceFields };
  const source = { locator, sourceId: 'test', release: '1', instance };
  pins.set(id, { ...structuredClone(source), glyphCount: 1000 });
  return { schema: OBSERVATION_SCHEMA, id, ...source, identity: [reading(id, null, { character })],
    parts: [{ id: 'a', box: [0, 50, 60, 100] }, { id: 'b', box: [0, 0, 60, 50] }],
    claims: traits.map(([concept, partId = 'a', state = 'present', values]) => ({
      concept, partId, history: [reading(id, partId, { state, ...values })],
    })) };
}
function search(rows, fields = {}) {
  assert.deepEqual(checkObservations(rows, { pins, vocab }), []);
  return searchObservations(rows, { ...query, ...fields }, vocab);
}
const ids = result => result.matches.flat().map(c => c.occurrenceId);

test('a detection on an unlabelled Fab Figures glyph cannot prove any digit', () => {
  const page = JSON.parse(readFileSync('evals/references/fab-figures.json'));
  assert.deepEqual(checkRecord(page), []);
  const detections = concept => new Set(page.traits.filter(t => t.concept === concept).flatMap(t => t.evidence));
  const balls = detections(ball), lines = detections(fill);
  assert.deepEqual([balls.size, lines.size, balls.intersection(lines).size], [7, 11, 0]);
  // The page has no image pin. Transfer just its detection memberships to synthetic
  // checked rows, even granting confirmed claims. Never install or cite this page.
  const rows = page.glyphs.map(g => occurrence(g.id, g.character ?? null, 'synthetic',
    [...(balls.has(g.id) ? [[ball]] : []), ...(lines.has(g.id) ? [[fill]] : [])]));
  assert.equal(rows.length, 456);
  assert.equal(rows.filter(row => row.claims.length).length, 18);
  assert.ok(rows.every(row => row.identity[0].character === null));
  const result = search(rows, { subjects: [...'0123456789'].map(scalar), all: [] });
  assert.deepEqual(result.matches, []);
  assert.equal(result.missing.length, 10);
});

test('proofs distinguish a shared occurrence from a shared part and require current, exact reviewed absence', () => {
  const rows = [occurrence('both', '2', 'one', [[ball], [curl], [fill]]),
    occurrence('opposite', '2', 'two', [[ball], [curl, 'b']]),
    occurrence('unknown', '2', 'three', [[ball], [curl, 'a', 'unknown']]),
    occurrence('absent', '2', 'four', [[ball], [curl, 'a', 'absent']]),
    occurrence('whole', '2', 'five', [[ball, null], [curl, null]]),
    occurrence('conflict', '2', 'six', [[ball], [ending, 'a', 'absent']]),
    occurrence('superseded'), occurrence('stated'), occurrence('disputed')];
  const pending = rows.at(-3).claims[0].history;
  pending.push({ ...pending[0], revision: 2, review: { ...pending[0].review, status: 'pending' } });
  rows.at(-2).identity[0].basis = 'stated';
  rows.at(-1).identity[0].review.disputed = true;
  assert.deepEqual(ids(search(rows)), ['absent', 'both', 'opposite']);
  assert.deepEqual(ids(search(rows, { limit: 10 })), ['absent', 'both', 'opposite', 'unknown', 'whole']);
  assert.deepEqual(ids(search(rows, { all: [ball, fill] })), ['both']);
  assert.deepEqual(ids(search(rows, { all: [ball, curl] })), ['both', 'opposite', 'whole']);
  assert.deepEqual(ids(search(rows, { all: [ball, curl], samePart: true })), ['both']);
  assert.deepEqual(ids(search(rows, { all: [], facets: ['ending', 'curl'], samePart: true })), ['both']);
  assert.deepEqual(ids(search(rows, { exclude: [curl], samePart: true })), ['absent']);
  assert.deepEqual(ids(search(rows, { exclude: [ending], all: [] })), []);
  assert.deepEqual(ids(search(rows, { all: [curl], partId: 'b' })), ['opposite']);
  assert.throws(() => search(rows, { all: ['treatment:inline'] }), /canonical/);
});

test('compatible numeric ranges, exact concepts, family diversification, ties and the ten group ceiling', () => {
  const measured = (id, diameter, family, methodVersion = '1') => occurrence(id, '2', family, [[ball, 'a', 'present',
    { basis: 'measured', methodVersion, measurement: { unit: 'fontUnit', axis: 'y-up', diameter, stroke: 10, diameterAt: [5, 60], strokeAt: [5, 70] } }]]);
  const rows = [measured('a', 18, 'one'), measured('b', 17, 'two'), measured('c', 20, 'one'), measured('d', 20, 'three'),
    measured('e', 25, 'four'), measured('f', 20, 'five', '2'), occurrence('g', '2', 'six', [[ending]])];
  const range = { quantity: 'ballRatio', unit: 'fontUnit', method: 'inspection', methodVersion: '1', min: 1.7, max: 2, target: 2 };
  assert.deepEqual(ids(search(rows, { range, limit: 10 })), ['c', 'd', 'b', 'a']);
  assert.deepEqual(ids(search(rows, { range: { ...range, unit: 'px' } })), []);
  assert.deepEqual(ids(search(rows, { all: [ending] })), ['g', 'a', 'b']);
  assert.equal(search(rows, { all: [ending] }).matches[1][0].witnesses[0].concept, ball);
  const many = search(Array.from({ length: 12 }, (_, i) => occurrence('many' + i)), { limit: 99 });
  assert.equal(many.matches.length, 10);
  assert.equal(many.omitted, 2);
});

test('raw line pitch also requires a shared source scale', () => {
  const line = [[fill, 'a', 'present', {
    basis: 'measured', measurement: { unit: 'fontUnit', axis: 'y-up', pitch: 5, pitchAt: [6, 60] },
  }]];
  const rows = [occurrence('pitch', '2', 'lines', line), occurrence('other', '2', 'lines', line, {}, 1)];
  const range = { quantity: 'pitch', method: 'inspection', methodVersion: '1', unit: 'fontUnit', min: 4, max: 6 };
  assert.throws(() => search(rows, { all: [], range }), /comparable/);
  assert.throws(() => search(rows, { all: [], range: { ...range, digest } }), /comparable/);
  assert.deepEqual(ids(search(rows, { all: [], range: { ...range, digest, faceIndex: 0 } })), ['pitch']);
  assert.deepEqual(ids(search(rows, { all: [], range: { ...range, digest, faceIndex: 1 } })), ['other']);
  assert.deepEqual(ids(search(rows, { all: [], range: { ...range, faceIndex: 0, digest: 'sha256:' + 'b'.repeat(64) } })), []);
});

test('intersect before limiting and refuse unknown defaults and split variants', () => {
  const rows = [occurrence('a'), occurrence('b'), occurrence('c'), occurrence('d2', '2', 'd'),
    occurrence('d3', '3', 'd'), occurrence('d5', '5', 'd')];
  for (const [key, change] of Object.entries({ alternate: 'alt', axes: { wght: 300 }, features: { salt: 1 }, styleId: 'bold', spacing: null })) {
    for (const digit of '235') rows.push(occurrence('z-' + key + digit, digit, key, [[ball]], digit === '5' || change === null ? { [key]: change } : {}));
  }
  const set = { subjects: [...'235'].map(scalar), intent: 'compare', limit: 3 };
  assert.deepEqual(ids(search(rows, { limit: 4 })), ['a', 'b', 'c', 'd2']);
  assert.deepEqual(ids(search(rows.reverse(), set)), ['d2', 'd3', 'd5']);
  assert.deepEqual(ids(search(rows, { ...set, instance: { alternate: 'alt' } })), []);
  assert.deepEqual(ids(search(rows, { ...set, intent: 'find' })), ['a', 'd3', 'd5']);
  assert.deepEqual(search(rows.filter(row => row.id !== 'd3'), set).diagnostics, ['no-shared-instance']);
});

test('full character requests preserve exact scalar, sequence and face-scoped glyph identity', () => {
  const row = occurrence('scope');
  const glyph = { kind: 'glyph', axes: {}, faceIndex: 0, fileDigest: digest, glyphId: row.locator.glyphId };
  const others = [scalar('２'), scalar('𝟚'), scalar('é'), { kind: 'sequence', value: 'e\u0301' }, { kind: 'sequence', value: '2\ufe0f' },
    { ...glyph, axes: { wght: 400 } }, { ...glyph, faceIndex: 1 }, { ...glyph, fileDigest: 'sha256:' + 'b'.repeat(64) }];
  const result = search([row], { subjects: [glyph, ...others] });
  assert.deepEqual(ids(result), ['scope']);
  assert.deepEqual(result.missing, others);
  assert.deepEqual(result.matches[0][0].subject, glyph);
  row.claims = [];
  assert.deepEqual(ids(search([row], { subjects: [glyph] })), []);
});

// Adapt just the transport. Load the production Web Worker entry on a second thread.
function worker() {
  const entry = new URL('../src/workers/worker.js', import.meta.url);
  const source = `import { parentPort } from 'node:worker_threads';
    globalThis.self = { postMessage: message => parentPort.postMessage(message) };
    await import('${entry.href}');
    parentPort.on('message', data => self.onmessage({ data }));`;
  const thread = new Worker(new URL('data:text/javascript,' + encodeURIComponent(source)));
  thread.on('message', data => thread.onmessage({ data }));
  thread.on('error', err => thread.onerror(err));
  return thread;
}

// Independent scan of the exact ball-on-a query on fully reviewed rows with
// distinct families. No search helpers, precomputed coverage or fixture order.
function scan(rows, value) {
  const hits = [];
  for (const row of rows) {
    if (row.identity[0].character !== value) continue;
    const claim = row.claims.find(c => c.concept === ball && c.partId === 'a' && c.history[0].state === 'present');
    if (!claim) continue;
    hits.push([{ occurrenceId: row.id, subject: scalar(value), identityRevision: 1, sourceId: row.sourceId,
      witnesses: [{ partId: 'a', state: 'present', requested: ball, concept: ball, revision: 1 }] }]);
  }
  hits.sort(([a], [b]) => a.occurrenceId < b.occurrenceId ? -1 : 1);
  return { matches: hits.slice(0, 3), missing: hits.length ? [] : [scalar(value)], omitted: Math.max(0, hits.length - 3),
    diagnostics: hits.length ? [] : ['no-confirmed-match'] };
}

test('worker and Node match the scan across shuffle, revision change and offline reopen, dropping superseded replies', async t => {
  const pool = createWorkerPool({ size: 1, factory: worker });
  t.after(() => pool.terminate());
  const rows = [occurrence('k'), occurrence('i'), occurrence('j'), occurrence('m'), occurrence('l', '2', 'l', [[ball, 'b']])];
  const context = { pins, vocab, vocabularyVersion: '1', methods: new Map([['inspection', new Set(['1'])]]),
    sources: new Map([['test', { release: '1', assets: new Map([[digest, { store: true, process: true, display: false, redistribute: false }]]) }]]) };
  const store = createProjectStore(createMemoryFS());
  function open() {
    const registry = createNumeralRegistry({}, () => {});
    registry.connect(store, () => context);
    return registry;
  }
  const registry = open();
  const release = version => buildCollection({ id: 'search', version, observations: rows }, context);
  let pin = await registry.install(await release('1'));
  async function parity(api) {
    for (const value of ['2', '7']) {
      const request = { ...query, partId: 'a', subjects: [scalar(value)] };
      const expected = scan(rows, value);
      for (const host of [null, pool]) {
        for (const shuffled of [false, true]) {
          const snapshot = { project: api.project, revision: api.revision, pins: api.pins,
            observations: key => shuffled ? api.observations(key).reverse() : api.observations(key) };
          const result = await searchReferences(host, shuffled ? snapshot : api, pin, request);
          assert.deepEqual(result, { ...expected, pin, revision: api.revision, project: api.project, ranIn: host ? 'workers' : 'main thread' });
          for (const id of ids(result)) assert.ok(api.observations(result.pin).some(row => row.id === id));
        }
      }
    }
  }
  await parity(registry);
  rows.pop();
  rows.shift();
  const previous = pin;
  pin = await registry.install(await release('2'));
  await assert.rejects(searchReferences(null, registry, previous, query), /stale/);
  await parity(registry);
  const offline = open();
  await offline.restore([pin]);
  await parity(offline);
  const pending = searchReferences(pool, offline, pin, query);
  offline.reset();
  await assert.rejects(pending, /Stale/);

  let finish;
  const delayed = { run: task => new Promise(resolve => { finish = () => resolve(pool.run(task)); }) };
  const duplicate = searchReferences(delayed, registry, pin, query);
  await assert.rejects(registry.restore([pin, pin]), /Duplicate/);
  assert.throws(() => registry.observations(pin), /unavailable/);
  finish();
  await assert.rejects(duplicate, /unavailable/);
  await registry.restore([pin]);
  const late = searchReferences(delayed, registry, pin, query);
  registry.connect(store, () => null);
  await assert.rejects(registry.restore([pin]), /trusted approval/);
  finish();
  await assert.rejects(late, /Stale/);
});
