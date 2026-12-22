// Observation contract (#789): real page and font pins, synthetic readings and corruptions.
// No screenshot of Fab Figures or private classification data is needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { digestOf } from '../src/core/digest.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { compileFonts } from '../src/export/compile.js';
import { readOpenTypeFont } from '../src/export/readFont.js';
import { vocab } from '../src/vocab/index.js';
import { checkRecord, decodeImage, ingestSpecimen, OBSERVATION_SCHEMA, specimenLocators,
  checkObservations, confirmedDetail } from '../src/reference/index.js';

const page = readFileSync('evals/images/specimen-page.png');
const record = ingestSpecimen(await decodeImage(page), { id: 'synthetic', hash: await digestOf(page),
  source: { url: null, title: 'Test page', how: 'drawn', licence: 'test fixture', captured: '2026-12-22', note: 'synthetic' } });
const locators = await specimenLocators(record);
const scope = { familyId: null, styleId: null, script: 'Latn', form: null, spacing: null, alternate: null, axes: null, features: null };
const pins = new Map();
for (const [id, glyphId] of [['first', 'panel-1/g1'], ['repeat', 'panel-1/g2']]) {
  pins.set(id, { sourceId: 'page', release: null, instance: scope, locator: locators.get(glyphId) });
}

// Give the round sample glyph a digit mapping, then read the actual compiled glyph order.
const sample = createSampleFont();
sample.glyphs.o.unicodes = [48];
const { bytes } = (await compileFonts(sample, { format: 'otf' })).fonts[0];
const face = readOpenTypeFont(bytes);
pins.set('zero', { sourceId: 'sample', release: 'test-1', glyphCount: face.glyphs.length,
  instance: { ...scope, familyId: face.familyName, styleId: face.styleName, form: 'lining', spacing: 'proportional', axes: {}, features: {} },
  locator: { kind: 'font', fileDigest: await digestOf(bytes), faceIndex: 0, box: [50, -10, 510, 510],
    glyphId: face.glyphs.findIndex(g => g.unicodes.includes(48)),
    render: { engine: 'test', version: '1', ppem: 96, hinting: false } } });

const ball = 'specimen:ball-terminal';
const curl = 'specimen:inward-curl';
function reading(id, partId, values) {
  const { locator } = pins.get(id);
  return { revision: 1, producer: 'fixture', basis: 'judged', method: 'inspection', methodVersion: '1',
    evidence: { occurrenceId: id, partId, digest: locator.recordDigest ?? locator.fileDigest },
    review: { status: 'accepted', disputed: false, by: 'tester', at: '2026-12-22T00:00:00Z', reason: 'test reading' }, ...values };
}
function example(id = 'first') {
  const { sourceId, release, instance, locator } = structuredClone(pins.get(id));
  const row = { schema: OBSERVATION_SCHEMA, id, sourceId, release, instance, locator,
    parts: [], identity: [reading(id, null, { character: id === 'zero' ? '0' : '2' })], claims: [] };
  if (id === 'first') {
    row.parts.push({ id: 'head', box: [180, 35, 270, 100] }, { id: 'foot', box: [180, 160, 300, 235] });
    const measurement = { diameter: 26, stroke: 13, diameterAt: [200, 50], strokeAt: [235, 70], unit: 'px', axis: 'y-down' };
    row.claims.push({ concept: ball, partId: 'head', history: [reading(id, 'head', { state: 'present', basis: 'measured', measurement })] },
      { concept: curl, partId: 'foot', history: [reading(id, 'foot', { state: 'present' })] });
  }
  return row;
}
const check = (...rows) => checkObservations(rows, { pins, vocab });
const reject = (field, edit, id = 'first') => {
  const row = example(id);
  edit(row);
  const errors = check(row);
  assert.ok(errors.some(error => error.includes(field)), `expected ${field} in ${errors.join('\n')}`);
};

test('page repeats and a compiled face round-trip without changing the JSON', () => {
  const bytes = JSON.stringify([example(), example('repeat'), example('zero')]);
  const rows = JSON.parse(bytes);
  assert.deepEqual(check(...rows), []);
  assert.equal(JSON.stringify(rows), bytes);
  assert.equal(confirmedDetail(rows[2], '0'), true);
  assert.notDeepEqual(rows[0].locator.box, rows[1].locator.box);
  reject('locator.glyphId', r => { r.locator = locators.get('panel-1/g2'); });
  reject('locator.imageHash', r => { r.locator.imageHash = pins.get('zero').locator.fileDigest; });
  reject('locator.fileDigest', r => { r.locator.fileDigest = record.images[0].hash; }, 'zero');
  reject('locator.render', r => { r.locator.render.ppem++; }, 'zero');
  reject('locator.faceIndex', r => { r.locator.faceIndex++; }, 'zero');
  reject('locator.glyphId', r => { r.locator.glyphId = face.glyphs.length; }, 'zero');
  reject('locator.glyphId', r => { r.locator.glyphId = 0; }, 'zero');
  reject('locator.page', r => { r.locator.page = 1; }, 'zero');
  reject('instance.styleId', r => { r.instance.styleId = 'other'; });
  reject('instance.form', r => { r.instance.form = 'oldstyle'; });
  reject('instance.axes', r => { r.instance.axes = { wght: NaN }; });
  reject('instance.features', r => { r.instance.features = { salt: -1 }; });
  reject('release', r => { r.release = 'v2'; });
});

test('a recapture or relabel invalidates the original citation even with the same glyph id', async () => {
  const changed = structuredClone(record);
  changed.glyphs[0].character = '3';
  const fresh = new Map(pins);
  const locator = (await specimenLocators(changed)).get(changed.glyphs[0].id);
  fresh.set('first', { ...pins.get('first'), locator });
  const row = example();
  assert.match(checkObservations([row], { pins: fresh, vocab }).join(), /locator.recordDigest/);
  row.locator = locator;
  assert.match(checkObservations([row], { pins: fresh, vocab }).join(), /evidence.digest/);
  changed.images[0].hash = pins.get('zero').locator.fileDigest;
  fresh.get('first').locator = (await specimenLocators(changed)).get(changed.glyphs[0].id);
  assert.match(checkObservations([example()], { pins: fresh, vocab }).join(), /locator.imageHash/);
  changed.glyphs[0].box[0] = -1;
  await assert.rejects(specimenLocators(changed), /box/);
});

test('Fab Figures stays readable, unmodified and unpinned without a screenshot', async () => {
  const file = 'evals/references/fab-figures.json';
  const original = readFileSync(file);
  const fab = JSON.parse(original);
  assert.deepEqual(checkRecord(fab), []);
  await assert.rejects(specimenLocators(fab), /hash/);
  assert.deepEqual(fab, JSON.parse(original));
  assert.deepEqual(readFileSync(file), original);
});

test('two ends of a 2 cannot confirm a curled ball across parts', () => {
  const row = example();
  assert.deepEqual(check(row), []);
  assert.ok(confirmedDetail(row, '2', 'head', [ball]));
  assert.ok(confirmedDetail(row, '2', 'foot', [curl]));
  assert.ok(!confirmedDetail(row, '2', 'head', [ball, curl]));
  assert.ok(!confirmedDetail(row, '2', null, [ball, curl]));
  row.claims[1].partId = row.claims[1].history[0].evidence.partId = 'head';
  assert.deepEqual(check(row), []);
  assert.ok(confirmedDetail(row, '2', 'head', [ball, curl]));
});

test('only the current undisputed accepted reading confirms, including after correction', () => {
  const row = example();
  row.identity[0].character = null;
  assert.deepEqual(check(row), []);
  assert.ok(!confirmedDetail(row, '2') && !confirmedDetail(row, null));
  row.identity.push(reading('first', null, { character: '2', revision: 2 }));
  assert.deepEqual(check(row), []);
  assert.equal(row.identity[0].character, null);
  assert.ok(confirmedDetail(row, '2'));
  const history = row.claims[1].history;
  history.push(reading('first', 'foot', { state: 'present', revision: 2 }));
  for (const patch of [{ status: 'pending' }, { status: 'rejected' }, { disputed: true }]) {
    for (const h of [row.identity, history]) {
      const original = h[1].review;
      h[1].review = { ...original, ...patch };
      assert.deepEqual(check(row), []);
      assert.ok(!confirmedDetail(row, '2', 'foot', [curl]));
      h[1].review = original;
    }
  }
  for (const state of ['unknown', 'absent', 'inapplicable']) {
    history[1].state = state;
    assert.deepEqual(check(row), []);
    assert.ok(!confirmedDetail(row, '2', 'foot', [curl]));
  }
  assert.equal(history[0].state, 'present');
});

test('dangling claims, duplicates, malformed provenance and unsupported versions name the field', () => {
  assert.match(check(example(), example()).join(), /duplicates occurrence/);
  reject('schema', r => { r.schema = 'glyph-observation/2'; });
  reject('id', r => { r.id = 'missing'; });
  reject('parts[2].id', r => r.parts.push(r.parts[0]));
  reject('parts[0].box', r => { r.parts[0].box[2] = 400; });
  reject('claims[2]', r => r.claims.push(r.claims[0]));
  reject('partId', r => { r.claims[0].partId = 'gone'; });
  reject('concept', r => { r.claims[0].concept = 'specimen:missing'; });
  reject('history', r => { r.claims[0].history = []; });
  reject('state', r => { r.claims[0].history[0].state = 'maybe'; });
  reject('revision', r => { r.identity[0].revision = 2; });
  reject('producer', r => { r.identity[0].producer = ' '; });
  reject('basis', r => { r.identity[0].basis = 'inferred'; });
  reject('review.at', r => { r.identity[0].review.at = '2026-02-30T00:00:00Z'; });
  reject('review.status', r => { r.identity[0].review.status = 'yes'; });
  reject('evidence.occurrenceId', r => { r.claims[0].history[0].evidence.occurrenceId = 'repeat'; });
  reject('evidence.partId', r => { r.claims[0].history[0].evidence.partId = 'foot'; });
});

test('quantities need local samples in the units and coordinates of the locator', () => {
  for (const [key, value] of Object.entries({ stroke: -1, diameter: Infinity, unit: 'fontUnit', axis: 'y-up',
    strokeAt: [270, 80], diameterAt: [200], median: 2 })) {
    reject('measurement.' + key, r => { r.claims[0].history[0].measurement[key] = value; });
  }
  reject('measurement', r => { r.claims[0].partId = r.claims[0].history[0].evidence.partId = null; });
  reject('measurement', r => { r.claims[0].history[0].basis = 'judged'; });
  const row = example('zero');
  row.parts.push({ id: 'stem', box: [50, 0, 150, 450] });
  const measurement = { pitch: 15, pitchAt: [100, 200], axis: 'y-up', unit: 'fontUnit' };
  row.claims.push({ concept: 'specimen:line-fill', partId: 'stem',
    history: [reading('zero', 'stem', { basis: 'measured', state: 'present', measurement })] });
  assert.deepEqual(check(row), []);
  measurement.pitch = 0;
  assert.match(check(row).join(), /measurement.pitch/);
});

test('page membership is unambiguous and pins reflect a single snapshot', async () => {
  const copy = structuredClone(record);
  const snapshot = specimenLocators(copy);
  copy.glyphs[0].box[0]++;
  assert.deepEqual(await snapshot, locators);
  copy.panels[1].glyphs.push(copy.glyphs[0].id);
  await assert.rejects(specimenLocators(copy), /repeats/);
  copy.panels[1].glyphs.pop();
  copy.panels[1].glyphs.push('gone');
  await assert.rejects(specimenLocators(copy), /missing glyph/);
});

test('a source statement alone cannot confirm a detail or digit', () => {
  const row = example();
  row.claims[1].history[0].basis = 'stated';
  assert.deepEqual(check(row), []);
  assert.ok(!confirmedDetail(row, '2', 'foot', [curl]));
  row.identity[0].basis = 'stated';
  assert.deepEqual(check(row), []);
  assert.ok(!confirmedDetail(row, '2'));
});

test('unhinted outlines have no pixel size, hinted renders require one', () => {
  const row = example('zero');
  row.locator.render.ppem = null;
  const sources = new Map(pins);
  sources.set('zero', { ...pins.get('zero'), locator: structuredClone(row.locator) });
  assert.deepEqual(checkObservations([row], { pins: sources, vocab }), []);
  row.locator.render.hinting = true;
  assert.match(checkObservations([row], { pins: sources, vocab }).join(), /render.ppem/);
});

test('observed inline is accepted and drawing operations and panel kinds are rejected', () => {
  const row = example();
  row.claims[1].concept = 'specimen:observed-inline';
  assert.deepEqual(check(row), []);
  assert.ok(confirmedDetail(row, '2', 'foot', ['specimen:observed-inline']));
  for (const id of ['treatment:inline', 'specimen:detail-panel', 'specimen:family-structure', 'observedInline']) {
    reject('concept', r => { r.claims[1].concept = id; });
  }
});
