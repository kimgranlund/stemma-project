// #795, checked synthetic observations, two hosts and an independent scan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { createNumeralRegistry } from '../src/agent/numeralRegistry.js';
import { buildCollection, checkObservations, checkRecord, OBSERVATION_SCHEMA, searchBoundObservations, searchObservations } from '../src/reference/index.js';
import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { vocab } from '../src/vocab/index.js';
import { searchPredicates, searchReferences } from '../src/workers/jobs.js';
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

function storedSearch() {
  const context = { pins, vocab, vocabularyVersion: '1', methods: new Map([['inspection', new Set(['1'])]]),
    sources: new Map([['test', { release: '1', assets: new Map([[digest, { store: true, process: true, display: false, redistribute: false }]]) }]]) };
  const store = createProjectStore(createMemoryFS());
  function open() {
    const registry = createNumeralRegistry({}, () => {});
    registry.connect(store, () => context);
    return registry;
  }
  return { open, context, store };
}

test('worker and Node match the scan across shuffle, revision change and offline reopen, dropping superseded replies', async t => {
  const pool = createWorkerPool({ size: 1, factory: worker });
  t.after(() => pool.terminate());
  const rows = [occurrence('k'), occurrence('i'), occurrence('j'), occurrence('m'), occurrence('l', '2', 'l', [[ball, 'b']])];
  const { open, context, store } = storedSearch();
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

// #821. Synthetic examples from the grammar and variants that distinguish
// sorting the first two results from finding an actual, complete witness.
const parent = 'specimen:terminal-curl';
const positive = (concept, position) => ({ concept, state: 'present', ...(position ? { position } : {}) });
const negative = concept => ({ concept, state: 'absent' });
const requestFor = (scope, ...predicates) => ({ schema: 'numeral-request/1', intent: 'find', digits: ['2'], scope, predicates });
const upper = positive(ball, 'upper'), lower = positive(ball, 'lower'), inward = positive(curl);
const attached = requestFor('samePart', upper, inward);
const separate = requestFor('differentParts', upper, inward);
const anywhere = requestFor('sameOccurrence', positive(ball), inward);
const without = requestFor('samePart', lower, negative(curl));
const optIn = 'includeProposals';
const comparison = { ...attached, intent: 'compare', digits: ['2', '3', '5'] };
const tuples = groups => groups.map(group => group.map(hit => [hit.occurrenceId, ...hit.witnesses.map(w => w.partId)]));
const bound = (rows, request, mode = 'confirmed') => {
  assert.deepEqual(checkObservations(rows, { pins, vocab }), []);
  return searchBoundObservations(rows, request, vocab, mode);
};

test('the opening pair changes answer with scope and only reviewed lower absence proves without', () => {
  const a = occurrence('A', '2', 'A', [[ball], [curl], [ball, 'b']]);
  const b = occurrence('B', '2', 'B', [[ball], [curl, 'b']]);
  const rows = [b, a];
  assert.deepEqual(tuples(bound(rows, attached).confirmed), [[['A', 'a', 'a']]]);
  assert.deepEqual(tuples(bound(rows, separate).confirmed), [[['B', 'a', 'b']]]);
  assert.deepEqual(tuples(bound(rows, anywhere).confirmed), [[['A', 'a', 'a']], [['B', 'a', 'b']]]);
  assert.deepEqual(bound(rows, without).confirmed, []);
  a.claims.push({ concept: curl, partId: 'b', history: [reading('A', 'b', { state: 'absent' })] });
  assert.deepEqual(tuples(bound(rows, without).confirmed), [[['A', 'b', 'b']]]);
  const reverse = bound([b], requestFor('differentParts', positive(parent, 'lower'), upper));
  assert.deepEqual(reverse.confirmed[0][0].witnesses, [
    { requested: parent, concept: curl, state: 'present', partId: 'b', revision: 1, position: 'lower' },
    { requested: ball, concept: ball, state: 'present', partId: 'a', revision: 1, position: 'upper' },
  ]);
  const many = occurrence('choices', '2', 'mixed', [[curl, 'b'], [ball, 'b'], [curl], [ball]]);
  const both = requestFor('differentParts', positive(ball), inward);
  assert.deepEqual(tuples(bound([many], both).confirmed), [[['choices', 'a', 'b']]]);
  many.claims.reverse();
  assert.deepEqual(tuples(bound([many], both).confirmed), [[['choices', 'a', 'b']]]);
  many.claims = many.claims.filter(c => c.concept !== curl || c.partId === 'a');
  assert.deepEqual(tuples(bound([many], both).confirmed), [[['choices', 'b', 'a']]]);
  const whole = occurrence('whole-glyph', '2', 'one', [[ball, null], [curl, null]]);
  for (const scope of ['samePart', 'differentParts']) assert.deepEqual(bound([whole], { ...anywhere, scope }).confirmed, []);
  assert.deepEqual(tuples(bound([whole], anywhere).confirmed), [[['whole-glyph', null, null]]]);
  assert.deepEqual(bound([whole], requestFor('sameOccurrence', upper, inward)).confirmed, []);
});

test('geometric position accepts a touching inner edge, rejects a crossing and ignores part names on both axes', () => {
  for (const down of [false, true]) {
    const id = down ? 'pixels' : 'font';
    const row = occurrence(id, '2', id, [[ball, 'lower-foot']]);
    const box = [10, 40, 70, 140];
    if (down) row.locator = { kind: 'image', recordId: 'page', recordDigest: digest, imageHash: digest, page: 0, panelId: 'panel', glyphId: 'g1', box };
    else row.locator.box = box;
    pins.get(id).locator = structuredClone(row.locator);
    for (const [y, y2, pos] of [[90, 100, 'upper'], [80, 90, 'lower'], [89, 100, null], [80, 91, null]]) {
      row.parts = [{ id: 'lower-foot', box: [10, down ? 180 - y2 : y, 70, down ? 180 - y : y2] }];
      for (const position of ['upper', 'lower']) {
        const result = bound([row], requestFor('samePart', positive(ball, position)));
        assert.equal(result.confirmed.length, Number(position === pos));
      }
    }
  }
});

test('latest review, conflicting ancestors, explicit pending positives and identity, never pending absence', () => {
  const mix = (x, claims) => occurrence('review-' + x, '2', x, [[ball], ...claims]);
  const pos = requestFor('samePart', positive(ball), inward);
  const neg = requestFor('samePart', positive(ball), negative(parent));
  const conflict = mix('conflict', [[parent, 'a', 'absent'], [curl]]);
  assert.deepEqual(bound([conflict], pos, optIn).confirmed, []);
  assert.deepEqual(bound([conflict], neg, optIn).confirmed, []);
  assert.deepEqual(bound([mix('child', [[curl, 'a', 'absent']])], neg).confirmed, []);
  const row = mix('later', [[parent, 'a', 'absent'], [curl, 'a', 'unknown']]);
  const last = row.claims[2].history[0];
  assert.equal(bound([row], neg).confirmed.length, 1);
  last.review.disputed = true;
  assert.deepEqual(bound([row], neg).confirmed, []);
  last.review.disputed = false;
  last.state = 'present';
  last.review.status = 'pending';
  assert.deepEqual(bound([row], neg).confirmed, []);
  assert.deepEqual(bound([row], pos, optIn).proposals, []);
  last.review.status = 'rejected';
  assert.equal(bound([row], neg).confirmed.length, 1);
  row.claims.pop();
  row.claims[1].history[0].review.status = 'pending';
  assert.deepEqual(bound([row], neg, optIn).proposals, []);

  for (const field of ['identity', 'trait']) {
    const pending = mix(field, [[curl]]);
    const history = field === 'identity' ? pending.identity : pending.claims[1].history;
    const next = structuredClone(history[0]);
    history.push(next);
    next.revision++;
    next.review.status = 'pending';
    const closed = bound([pending], pos);
    assert.deepEqual([closed.confirmed, closed.proposals], [[], []]);
    const open = bound([pending], pos, optIn);
    assert.deepEqual(open.missing, [scalar('2')]);
    assert.deepEqual(open.confirmed, []);
    assert.deepEqual(tuples(open.proposals), [[[pending.id, 'a', 'a']]]);
    next.review.disputed = true;
    assert.deepEqual(bound([pending], pos, optIn).proposals, []);
    next.review.status = 'accepted';
    assert.deepEqual(bound([pending], pos, optIn).confirmed, []);
    next.review.disputed = false;
    next.basis = 'stated';
    assert.deepEqual(bound([pending], pos, optIn).confirmed, []);
    next.review.status = 'pending';
    assert.deepEqual(bound([pending], pos, optIn).proposals, []);
  }
});

test('join before limiting, require all known variants and separate proposed comparisons', () => {
  const two = (digit, family, fields) => occurrence(family + digit, digit, family, [[ball], [curl]], fields);
  const rows = [...'ijkm'].map(name => two('2', name));
  rows.push(two('3', 'm'), two('5', 'm'));
  for (const [key, value] of Object.entries({ alternate: 'alt', axes: { wght: 500 }, features: { salt: 1 }, form: 'oldstyle', styleId: 'bold', spacing: null })) {
    for (const d of '235') rows.push(two(d, 'z' + key, d === '3' || value === null ? { [key]: value } : {}));
  }
  const one = [[['m2', 'a', 'a'], ['m3', 'a', 'a'], ['m5', 'a', 'a']]];
  assert.deepEqual(tuples(bound(rows, comparison).confirmed), one);
  assert.ok(bound(rows, attached).confirmed.length > 3);
  rows[5].identity[0].review.status = 'pending';
  const only = rows.slice(0, 6);
  assert.deepEqual(bound(only, comparison).missing, [scalar('5')]);
  const answer = bound(only, comparison, optIn);
  assert.deepEqual([answer.confirmed, answer.missing, answer.diagnostics], [[], [scalar('5')], ['no-shared-instance']]);
  assert.deepEqual(tuples(answer.proposals), one);
  assert.deepEqual(bound(rows, comparison).confirmed, []);
});

test('character requests retain scoped identity and cannot repeat an occurrence or confirm inventory', () => {
  const a = occurrence('aliasA', '2', 'alias'), b = occurrence('aliasB', '2', 'alias');
  const glyph = { kind: 'glyph', fileDigest: digest, faceIndex: 0, axes: {}, glyphId: a.locator.glyphId };
  const fields = { schema: 'character-request/2', predicates: [positive(ball)], scope: 'sameOccurrence' };
  const query = { ...fields, intent: 'compare', subjects: [scalar('2'), glyph] };
  assert.deepEqual(bound([a], query).confirmed, []);
  assert.deepEqual(tuples(bound([a, b], query).confirmed), [[['aliasB', 'a'], ['aliasA', 'a']]]);
  for (const subject of [scalar('A'), scalar('𝟚'), { kind: 'sequence', value: '2\ufe0f' }]) {
    const r = bound([a], { ...fields, intent: 'find', subjects: [subject] });
    assert.deepEqual([r.missing, r.unresolved], [[subject], ['unsupported-subject']]);
  }
});

test('non-search outcomes and invalid predicates never load observations or dispatch to a worker', async () => {
  let calls = 0;
  const pool = { run() { calls++; } }, pin = { id: 'abc', digest, version: '1' };
  const registry = { pins: [pin], observations() { calls++; return []; } };
  const schema = attached.schema;
  for (const request of [
    { schema, intent: 'define', concept: ball },
    { schema, intent: 'edit', digit: '2', treatment: 'treatment:inline', executed: false },
    { schema, intent: 'clarify', span: [0, 1], reason: 'uncertain', choices: [] },
    { schema, intent: 'unsupported', constraint: 'angle' },
    { schema: 'character-request/2', intent: 'coverage', subjects: [scalar('2')] },
  ]) await assert.rejects(searchPredicates(pool, registry, pin, request), { code: 'unsupported-intent' });
  for (const p of [positive('treatment:inline'), positive(ball, 'head'), { ...inward, role: 'foot' }]) {
    await assert.rejects(searchPredicates(pool, registry, pin, requestFor('samePart', p)), { code: p.role ? 'unknown-field' : 'invalid-field' });
  }
  await assert.rejects(searchPredicates(pool, registry, pin, attached, 'all'), { field: 'mode' });
  assert.equal(calls, 0);
});

// Independent scan of the upper attached pair over checked font rows with
// distinct families and exact claims. Do not use the worker's proof helpers.
function attachedScan(rows) {
  const confirmed = [], proposals = [];
  for (const row of [...rows].sort((a, b) => a.id.localeCompare(b.id))) {
    const identity = row.identity.at(-1);
    if (identity.character !== '2') continue;
    for (const part of row.parts) {
      if (part.box[1] * 2 < row.locator.box[1] + row.locator.box[3]) continue;
      const readings = [ball, curl].map(concept => row.claims.find(c => c.partId === part.id && c.concept === concept)?.history.at(-1));
      if (readings.some(v => v?.state !== 'present' || v.review.disputed || v.review.status === 'rejected')) continue;
      const pending = readings.some(v => v.review.status === 'pending');
      const witnesses = attached.predicates.map((p, j) => ({
        requested: p.concept, concept: p.concept, partId: part.id, revision: readings[j].revision,
        state: 'present', ...(j ? {} : { position: 'upper' }),
      }));
      (pending ? proposals : confirmed).push([{ occurrenceId: row.id, sourceId: row.sourceId, identityRevision: identity.revision,
        subject: scalar('2'), witnesses }]);
      break;
    }
  }
  return { confirmed, proposals, missing: [], unresolved: [], diagnostics: [] };
}

test('worker and direct ordered proofs match the scan across shuffling, changed reviews and offline reopen', async t => {
  const pool = createWorkerPool({ size: 1, factory: worker });
  t.after(() => pool.terminate());
  const rows = Array.from({ length: 15 }, (_, i) => occurrence('scan-' + i, '2', 'family-' + i, [[ball], [curl]]));
  rows.push(occurrence('decoy', '2', 'other', [[ball], [curl, 'b']]));
  rows[2].claims[0].history[0].review.disputed = true;
  rows[1].claims[1].history[0].review.status = 'pending';
  const { open, context } = storedSearch();
  const registry = open();
  const install = async version => registry.install(await buildCollection({ id: 'binding', version, observations: rows }, context));
  let pin = await install('1');
  async function parity(api) {
    const expected = attachedScan(rows);
    assert.ok(expected.confirmed.length > 10);
    for (const host of [null, pool]) for (const reverse of [false, true]) {
      const shuffled = { project: api.project, revision: api.revision, pins: api.pins, observations: p => api.observations(p).reverse() };
      const result = await searchPredicates(host, reverse ? shuffled : api, pin, attached, optIn);
      assert.deepEqual(result, { ...expected, pin, project: api.project, revision: api.revision, ranIn: host ? 'workers' : 'main thread' });
    }
  }
  await parity(registry);
  const history = rows[1].claims[1].history;
  history.push({ ...history[0], revision: 2, review: { ...history[0].review, status: 'accepted' } });
  pin = await install('2');
  await parity(registry);
  const offline = open();
  await offline.restore([pin]);
  await parity(offline);
  let release;
  const queued = { run: task => new Promise(resolve => { release = () => resolve(pool.run(task)); }) };
  const input = structuredClone(attached);
  const snapshot = searchPredicates(queued, offline, pin, input);
  input.scope = 'differentParts';
  release();
  assert.deepEqual((await snapshot).confirmed, attachedScan(rows).confirmed);
  const pending = searchPredicates(pool, offline, pin, attached);
  offline.reset();
  await assert.rejects(pending, /Stale/);
});
