// Offline collection lifecycle (#794) through real session, save, open, label and extraction paths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { digestOf } from '../src/core/digest.js';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { createFileService } from '../src/store/files.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { registry } from '../src/kernel/index.js';
import { vocab } from '../src/vocab/index.js';
import { buildCollection, ingestSpecimen, decodeImage, extractNumerals } from '../src/reference/index.js';

const page = readFileSync('evals/images/specimen-page.png');
const hash = await digestOf(page);
const record = ingestSpecimen(await decodeImage(page), { id: 'page', hash,
  source: { url: null, note: 'synthetic', title: 'Fixture', captured: '2026-12-22', how: 'drawn', licence: 'test' } });
const glyph = 'panel-2/g1';
record.glyphs.find(g => g.id === glyph).character = '0';
const options = { images: [page], decode: decodeImage, vocab, sourceId: 'fixture', release: '1', at: '2026-12-22T00:00:00Z' };
const { observations, pins } = await extractNumerals(record, options);
const [row] = observations;
const rgba = Uint8Array.of(255, 128, 0, 255);
const rights = { process: true, store: true, display: true, redistribute: true };
const context = {
  pins, vocab, vocabularyVersion: 'terms-1',
  methods: new Map(['crop inspection', 'local normal sections', 'specimen glyph'].map(name => [name, new Set(['1'])])),
  sources: new Map([['fixture', { release: '1', assets: new Map([[hash, { ...rights }]]) }]]),
  previews: new Map([[row.id, { digest: await digestOf(rgba), width: 1, height: 1,
    evidenceDigest: row.locator.recordDigest, permissions: { ...rights } }]]),
};
const release = version => buildCollection({ id: 'fixture', version, observations, previews: new Map([[row.id, rgba]]) }, context);
const first = await release('1'), second = await release('2');
const folder = pkg => 'collections/' + pkg.pin.digest.slice(7);
const pinsPath = 'settings/collections.json';
const tools = createModelTools(registry);

function setup(root = createMemoryFS()) {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const store = createProjectStore(root);
  const files = createFileService({ store, session, collectionContext: pin =>
    [first, second].some(pkg => pkg.pin.digest === pin.digest) ? context : null });
  return { root, session, numerals: session.numerals, store, files };
}

test('interrupted, corrupt and missing releases cannot move a saved pin, even if a newer one exists', async () => {
  const { numerals, root, files, store } = setup();
  const pin = await numerals.install(first);
  assert.ok(files.dirty());
  const { projectId: project } = await files.save();
  assert.equal(files.dirty(), false);
  const write = root.write;
  root.write = async (path, data) => {
    if (path === folder(second) + '/manifest.json') throw new Error('interrupted');
    await write(path, data);
  };
  await assert.rejects(numerals.install(second), /interrupted/);
  root.write = write;
  const broken = structuredClone(second);
  broken.files.get('previews/0.rgba')[0] = 0;
  await assert.rejects(numerals.install(broken), /digest/);
  assert.deepEqual(numerals.pins, [pin]);
  assert.deepEqual(numerals.observations(pin), observations);
  const offline = setup(root);
  assert.deepEqual((await offline.files.open({ project })).problems, []);
  assert.deepEqual(offline.numerals.pins, [pin]);
  assert.deepEqual(offline.numerals.preview(pin, row.id).rgba, rgba);
  await numerals.install(second);
  assert.throws(() => numerals.preview(pin, row.id), /stale/);
  await root.removeTree(folder(first));
  const failed = await offline.files.open({ project });
  assert.ok(failed.problems.some(p => p.file === pinsPath && p.problem.includes(pin.digest) && p.problem.includes('Missing installation')));
  assert.throws(() => offline.numerals.observations(pin), /unavailable/);
  assert.throws(() => offline.numerals.preview(second.pin, row.id), /unavailable/);
  await offline.files.save();
  const [[, saved]] = await store.readFiles({ projectId: project, paths: [pinsPath] });
  assert.deepEqual(JSON.parse(saved), [pin]);
  assert.equal((await root.list('projects')).some(p => p.endsWith('.rgba')), false);
});

test('current original and derivative permissions bind every access, including after reopening offline', async () => {
  const { root, files, numerals } = setup();
  const pin = await numerals.install(first);
  const { projectId: project } = await files.save();
  const offline = setup(root);
  await offline.files.open({ project });
  const api = offline.numerals;
  api.preview(pin, row.id).rgba.fill(0);
  api.exportCollection(pin).get('previews/0.rgba').fill(0);
  assert.deepEqual(api.preview(pin, row.id).rgba, rgba);
  const derivative = context.previews.get(row.id);
  for (const grant of [context.sources.get('fixture').assets.get(hash), derivative.permissions]) {
    try {
      grant.display = false;
      assert.equal(api.preview(pin, row.id), null);
      assert.throws(() => api.exportCollection(pin), /denied/);
      grant.redistribute = false;
      assert.throws(() => api.exportCollection(pin), /denied/);
      grant.display = true;
      assert.throws(() => api.exportCollection(pin), /denied/);
      assert.deepEqual(api.preview(pin, row.id).rgba, rgba);
    } finally { Object.assign(grant, rights); }
  }
  const old = derivative.digest;
  try {
    derivative.digest = hash;
    assert.equal(api.preview(pin, row.id), null);
    assert.throws(() => api.exportCollection(pin), /denied/);
  } finally { derivative.digest = old; }
});

test('a private derivation cannot outlive relabelling, replacement or a project switch with identical ids', async () => {
  const { session, files, root, numerals } = setup();
  const label = async character => {
    const result = await tools.dispatch(session, 'reference', { action: 'label', id: record.id, labels: { [glyph]: character } });
    assert.equal(result.isError, false, String(result.content));
  };
  const replace = () => assert.deepEqual(session.loadReferences([[record.id, structuredClone(record)]]), []);
  replace();
  await label('2');
  const { projectId: project } = await files.save();
  const other = await files.saveAs({ familyName: 'Other' });
  await label('3');
  await files.save();
  for (const change of [() => label('4'), replace, () => files.open({ project, discard: true })]) {
    const gate = Promise.withResolvers();
    const pending = numerals.derive(record.id, { ...options, decode: () => gate.promise });
    await change();
    gate.resolve(await decodeImage(page));
    await assert.rejects(pending, /Stale/);
  }
  assert.deepEqual(numerals.pins, []);
  assert.equal((await numerals.derive(record.id, options)).observations[0].identity[0].character, '2');
  await files.open({ project: other.projectId });
  assert.equal((await numerals.derive(record.id, options)).observations[0].identity[0].character, '3');
  assert.equal((await root.list()).some(path => path.includes(pinsPath) || path.startsWith('collections/') || path.endsWith('.rgba')), false);
});

test('opening the same project twice supersedes both pending store loads and late reference reads', async () => {
  const { store, files, session, numerals } = setup();
  const { projectId: project } = await files.save();
  for (const method of ['load', 'readFiles']) {
    const gate = Promise.withResolvers(), start = Promise.withResolvers();
    const original = store[method];
    store[method] = async args => {
      const result = await original.call(store, args);
      if (method === 'load' || args.prefix === 'references/') {
        store[method] = original;
        start.resolve();
        await gate.promise;
      }
      return result;
    };
    const pending = files.open({ project });
    await start.promise;
    await files.open({ project });
    session.loadReferences([[record.id, structuredClone(record)]]);
    gate.resolve();
    await assert.rejects(pending, /superseded/);
    assert.deepEqual((await numerals.derive(record.id, options)).observations, observations);
  }
});

test('an in-flight package load cannot restore the previous project when a new one opens', async () => {
  const { store, files, session, numerals } = setup();
  await numerals.install(first);
  const { projectId: project } = await files.save();
  const gate = Promise.withResolvers(), start = Promise.withResolvers();
  const read = store.readCollection;
  store.readCollection = async args => {
    const result = await read(args);
    start.resolve();
    await gate.promise;
    return result;
  };
  const pending = files.open({ project });
  await start.promise;
  await files.newFamily({ familyName: 'Other' });
  gate.resolve();
  await assert.rejects(pending, /superseded/);
  assert.deepEqual(numerals.pins, []);
  assert.equal(session.state.references.size, 0);
  assert.throws(() => numerals.preview(first.pin, row.id), /unavailable/);
});

test('a relabel during an outstanding reference read wins over the saved label', async () => {
  const { store, files, session, numerals } = setup();
  const { projectId: project } = await files.save();
  const gate = Promise.withResolvers(), start = Promise.withResolvers();
  const read = store.readFiles;
  store.readFiles = async args => {
    const result = await read(args);
    if (args.prefix === 'references/') {
      start.resolve();
      await gate.promise;
    }
    return result;
  };
  const pending = files.open({ project });
  await start.promise;
  session.loadReferences([[record.id, structuredClone(record)]]);
  await tools.dispatch(session, 'reference', { action: 'label', id: record.id, labels: { [glyph]: '7' } });
  gate.resolve();
  await pending;
  assert.equal((await numerals.derive(record.id, options)).observations[0].identity[0].character, '7');
});

test('the exact verified package can repair an empty manifest or missing preview', async () => {
  const { root, numerals } = setup();
  await root.write(folder(first) + '/manifest.json', new Uint8Array());
  await numerals.install(first);
  await root.remove(folder(first) + '/previews/0.rgba');
  await numerals.install(first);
  assert.deepEqual(numerals.preview(first.pin, row.id).rgba, rgba);
});

test('a failed second open cannot discard a completed Save As copy', async () => {
  const { files, store } = setup();
  await files.save();
  const gate = Promise.withResolvers(), start = Promise.withResolvers();
  const read = store.readFiles;
  store.readFiles = async args => {
    if (args.prefix === 'references/') {
      start.resolve();
      await gate.promise;
    }
    return read(args);
  };
  const pending = files.saveAs({ familyName: 'Other' });
  await start.promise;
  await assert.rejects(files.open({ project: 'Missing' }), /no project/);
  gate.resolve();
  const { projectId } = await pending;
  assert.equal(files.projectId, projectId);
  assert.ok((await files.list()).some(p => p.id === projectId));
});

test('a pending specimen decode cannot write or hand back crops in a different project', async () => {
  const { files, session } = setup();
  const attachment = { bytes: page };
  session.useImages({ get: () => attachment });
  const pending = tools.dispatch(session, 'reference', { action: 'specimen', image: hash, id: record.id });
  await files.newFamily({ familyName: 'Other' });
  session.loadReferences([[record.id, structuredClone(record)]]);
  const result = await pending;
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result.content), /Stale specimen/);
  assert.deepEqual(session.state.references.get(record.id), record);
});
