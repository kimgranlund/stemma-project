// Numeral collections (#790): build from a synthetic specimen and a compiled test face,
// verify independent pins, then attack the byte budgets, approvals and computed counts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canonicalJSON, digestOf } from '../src/core/digest.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { compileFonts } from '../src/export/compile.js';
import { readOpenTypeFont } from '../src/export/readFont.js';
import { vocab } from '../src/vocab/index.js';
import { ingestSpecimen, decodeImage, specimenLocators, OBSERVATION_SCHEMA,
  buildCollection, validateCollection, COLLECTION_LIMITS } from '../src/reference/index.js';

const page = readFileSync('evals/images/specimen-page.png');
const record = ingestSpecimen(await decodeImage(page), { id: 'test-page', hash: await digestOf(page),
  source: { url: null, note: 'synthetic', title: 'Fixture', captured: '2026-12-22', how: 'drawn', licence: 'test' } });
const image = (await specimenLocators(record)).get('panel-1/g1');
const sample = createSampleFont();
sample.glyphs.o.unicodes = [48];
const { bytes } = (await compileFonts(sample, { format: 'otf' })).fonts[0];
const face = readOpenTypeFont(bytes);
const font = { kind: 'font', fileDigest: await digestOf(bytes), faceIndex: 0,
  glyphId: face.glyphs.findIndex(g => g.unicodes.includes(48)), box: [50, -10, 510, 510],
  render: { engine: 'test', version: '1', hinting: false, ppem: null } };
const instance = { familyId: null, styleId: null, script: 'Latn', form: null, spacing: null,
  alternate: null, axes: null, features: null };
const pins = new Map([
  ['a/2', { sourceId: 'page', release: null, instance, locator: image }],
  ['b/0', { sourceId: 'sample', release: '1', instance, locator: font, glyphCount: face.glyphs.length }],
]);
const crop = Uint8Array.of(255, 0, 0, 255);
const approved = { width: 1, height: 1, digest: await digestOf(crop), evidenceDigest: image.recordDigest,
  permissions: { store: true, process: true, display: false, redistribute: true } };
const privateAsset = { store: false, process: false, display: false, redistribute: false };
const concept = 'specimen:ball-terminal';
const read = bytes => JSON.parse(new TextDecoder().decode(bytes));
const write = obj => new TextEncoder().encode(canonicalJSON(obj));
const manifest = pkg => read(pkg.files.get('manifest.json'));

function context() {
  return {
    pins, vocab, vocabularyVersion: 'terms-1', methods: new Map([['inspect', new Set(['1', '2'])]]),
    sources: new Map([
      ['page', { release: null, assets: new Map([[image.imageHash, privateAsset]]) }],
      ['sample', { release: '1', assets: new Map([[font.fileDigest, privateAsset]]) }],
    ]),
    previews: new Map([['a/2', structuredClone(approved)]]),
  };
}
function observation(id, character) {
  const { sourceId, release, locator } = structuredClone(pins.get(id));
  const reading = partId => ({ revision: 1, basis: 'judged', producer: 'tester', method: 'inspect', methodVersion: '1',
    evidence: { occurrenceId: id, partId, digest: locator.recordDigest ?? locator.fileDigest },
    review: { status: 'accepted', disputed: false, by: 'tester', at: '2026-12-22T00:00:00Z', reason: 'test' } });
  const parts = id === 'a/2' ? [{ id: 'head', box: [180, 35, 270, 100] }, { id: 'foot', box: [180, 160, 300, 235] }] : [];
  const claims = parts.map(({ id: partId }) => ({ concept, partId, history: [{ ...reading(partId), state: 'present' }] }));
  return { schema: OBSERVATION_SCHEMA, id, sourceId, release, locator, instance, parts, claims,
    identity: [{ ...reading(null), character }] };
}
function input() {
  return { id: 'numerals', version: '2026-12', observations: [observation('b/0', '0'), observation('a/2', '2')] };
}

test('canonical order, pinned versions and separate image and font collections without originals', async () => {
  const source = input();
  const first = await buildCollection(source, context());
  const page = source.observations[1];
  page.parts.reverse();
  page.claims.reverse();
  source.observations.reverse();
  const second = await buildCollection(source, context());
  assert.deepEqual(first, second);
  const m = manifest(first);
  assert.equal(m.schema, 'numeral-collection/1');
  assert.equal(m.indexFormat, 'numeral-index/1');
  assert.equal(m.observationSchema, OBSERVATION_SCHEMA);
  assert.equal(m.vocabularyVersion, 'terms-1');
  assert.deepEqual(m.methods, [['inspect', '1']]);
  assert.deepEqual(m.coverage['2'], { count: 1, traits: { [concept]: 1 }, facets: { ending: 1 } });
  assert.equal(m.coverage['0'].count, 1);
  assert.deepEqual(m.sources.map(s => s.digest).sort(), [font.fileDigest, image.imageHash].sort());
  assert.deepEqual([...first.files.keys()], ['observations/0.json', 'observations/1.json', 'manifest.json']);
  for (const row of source.observations) {
    const pkg = await buildCollection({ ...source, observations: [row] }, context());
    assert.deepEqual(await validateCollection(pkg.files, pkg.pin, context()), pkg);
    assert.equal(manifest(pkg).observations[0].preview, null);
    assert.deepEqual([...pkg.files.keys()], ['observations/0.json', 'manifest.json']);
  }
});

test('coverage excludes unknown digits and superseded, pending, disputed and absent traits', async () => {
  const source = input();
  const [zero, two] = source.observations;
  zero.identity[0].character = null;
  const [a, b] = two.claims;
  const correction = { ...structuredClone(a.history[0]), revision: 2, methodVersion: '2', state: 'absent' };
  a.history.push(correction);
  b.history[0].review.disputed = true;
  const m = manifest(await buildCollection(source, context()));
  assert.equal(m.coverage['0'].count, 0);
  assert.deepEqual(m.coverage['2'], { count: 1, traits: {}, facets: {} });
  assert.deepEqual(m.methods, [['inspect', '1'], ['inspect', '2']]);
  two.identity[0].review.status = 'pending';
  assert.equal(manifest(await buildCollection(source, context())).coverage['2'].count, 0);
  a.history[0].methodVersion = 'missing';
  await assert.rejects(buildCollection(source, context()), /method inspect/);
});

test('a one-byte edit, forged manifest, missing source, duplicate or wrong pin rejects the whole revision', async () => {
  const original = await buildCollection(input(), context());
  const bad = structuredClone(original);
  const bytes = bad.files.get('observations/1.json');
  // The edited review note is still valid JSON and does not affect the external pins.
  const offset = new TextDecoder().decode(bytes).indexOf('"reason":"test"');
  assert.ok(offset > 0);
  bytes[offset + '"reason":"'.length]++;
  await assert.rejects(validateCollection(bad.files, bad.pin, context()), /digest|differs/);
  for (const edit of [m => m.coverage['2'].count++, m => m.sources.pop(), m => m.observations.pop(),
    m => m.indexFormat = 'unknown', m => m.schema = 'unknown', m => m.observationSchema = 'unknown',
    m => m.sources[0].permissions.redistribute = true]) {
    const m = manifest(original);
    edit(m);
    const files = new Map(original.files).set('manifest.json', write(m));
    await assert.rejects(validateCollection(files, original.pin, context()), /manifest.json/);
  }
  const ctx = context();
  ctx.sources.delete('page');
  await assert.rejects(validateCollection(original.files, original.pin, ctx), /source page/);
  for (const key of ['id', 'version', 'digest']) {
    await assert.rejects(validateCollection(original.files, { ...original.pin, [key]: 'wrong' }, context()), /digest/);
  }
  await assert.rejects(validateCollection(original.files, original.pin, { ...context(), vocabularyVersion: 'unknown' }), /digest/);
  const source = input();
  source.observations.push(source.observations[0]);
  await assert.rejects(buildCollection(source, context()), /duplicates occurrence/);
  assert.deepEqual(await validateCollection(original.files, original.pin, context()), original);
});

test('a derivative needs its own revision, digest and redistribution approval even with a new manifest', async () => {
  const source = { ...input(), previews: new Map([['a/2', crop]]) };
  const pkg = await buildCollection(source, context());
  assert.deepEqual(await validateCollection(pkg.files, pkg.pin, context()), pkg);
  const m = manifest(pkg);
  const preview = m.observations[0].preview;
  assert.deepEqual(preview.permissions, approved.permissions);
  assert.deepEqual(pkg.files.get(preview.path), crop);
  for (const action of ['store', 'process', 'redistribute']) {
    const ctx = context();
    ctx.previews.get('a/2').permissions[action] = false;
    await assert.rejects(validateCollection(pkg.files, pkg.pin, ctx), /permission/);
  }
  const ctx = context();
  ctx.previews.get('a/2').evidenceDigest = font.fileDigest;
  await assert.rejects(buildCollection(source, ctx), /approval/);
  await assert.rejects(buildCollection(source, { ...ctx, previews: undefined }), /approval/);
  const changed = pkg.files.get(preview.path);
  changed[0]++;
  preview.digest = await digestOf(changed);
  pkg.files.set('manifest.json', write(m));
  pkg.pin.digest = await digestOf(write(m));
  await assert.rejects(validateCollection(pkg.files, pkg.pin, context()), /preview.*digest/);
});

test('reject malformed paths, gaps, extra files and malformed RGBA bytes', async () => {
  const pkg = await buildCollection(input(), context());
  for (const path of ['../x', 'observations/../1.json', '/observations/1.json', 'observations/01.json',
    'observations/2.json\n', 'images/picture.png', 'observations/3.json', 'previews/2.rgba']) {
    const files = new Map(pkg.files).set(path, crop);
    await assert.rejects(validateCollection(files, pkg.pin, context()), /path|missing/);
  }
  pkg.files.set('previews/0.rgba', crop.subarray(0, 3));
  await assert.rejects(validateCollection(pkg.files, pkg.pin, context()), /RGBA/);
});

test('count, per-row bytes, total bytes, nesting and decoded pixel limits fail at one over', async () => {
  const limits = COLLECTION_LIMITS;
  const { pin, files } = await buildCollection(input(), context());
  const empty = new Uint8Array();
  const rows = new Map([['manifest.json', empty]]);
  for (let i = 0; i <= limits.observations; i++) rows.set(`observations/${i}.json`, empty);
  await assert.rejects(validateCollection(rows, pin, context()), /observations must not exceed/);
  const large = new Map(files).set('observations/0.json', new Uint8Array(limits.observationBytes + 1));
  await assert.rejects(validateCollection(large, pin, context()), /observationBytes/);
  await assert.rejects(validateCollection(new Map([['manifest.json', new Uint8Array(limits.bytes + 1)]]), pin, context()), /bytes/);
  let nested = 1;
  for (let i = 0; i <= limits.depth; i++) nested = [nested];
  await assert.rejects(validateCollection(new Map(files).set('observations/0.json', write(nested)), pin, context()), /depth/);
  const ctx = context();
  ctx.previews.get('a/2').width = limits.pixels + 1;
  await assert.rejects(validateCollection(new Map(files).set('previews/0.rgba', crop), pin, ctx), /pixels/);
});

test('one terminal can supply two facets without double counting the ending', async () => {
  const source = input();
  source.observations[1].claims[0].concept = 'specimen:swash-terminal';
  const m = manifest(await buildCollection(source, context()));
  assert.deepEqual(m.coverage['2'].facets, { ending: 1, extension: 1 });
});
