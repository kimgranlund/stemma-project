// What the store worker remembers between saves, and what the page posts to it (docs/design/stemma-project-folder.md, decision of 16 December 2026): a save with no edit reads and writes no .glif, a one-glyph edit posts and writes one glyph, the script's digest is taken in the store, and every case that may have changed the files on disk compares them all again.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { createStoreClient } from '../src/store/client.js';
import { createFileService } from '../src/store/files.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { modelDigest } from '../src/core/digest.js';

const GLIF = /\.glif(\.stemma-tmp)?$/;

/** A memory fs that counts .glif reads and writes. */
function countingFS(fs = createMemoryFS()) {
  const n = { reads: 0, writes: 0 };
  const read = fs.read.bind(fs), write = fs.write.bind(fs);
  fs.read = (p) => { if (GLIF.test(p)) n.reads++; return read(p); };
  fs.write = (p, d) => { if (GLIF.test(p)) n.writes++; return write(p, d); };
  return { fs, n, reset() { n.reads = 0; n.writes = 0; } };
}

/** A store worker in this thread: messages are cloned both ways, as postMessage does, and run one at a time. */
function fakeWorker(store, log = []) {
  let queue = Promise.resolve();
  const w = {
    onmessage: null, onerror: null,
    postMessage(msg) {
      const data = structuredClone(msg);
      log.push(data);
      queue = queue.then(async () => {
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
function page(root, { log = [], clock = 1765465200000 } = {}) {
  const store = createProjectStore(root, { remember: true, locks: null });
  let worker = null;
  const client = createStoreClient({ factory: () => (worker = fakeWorker(store, log)), local: () => createProjectStore(root, { locks: null }) });
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  let t = clock;
  const files = createFileService({ store: client, session, now: () => (t += 1000), newSessionId: () => 'test0001' });
  return { store, client, session, files, log, worker: () => worker, run: (line) => runCommand(session, line) };
}

const wider = (font, name, by = 10) => {
  const g = font.glyphs[name];
  return { ...font, glyphs: { ...font.glyphs, [name]: { ...g, layers: { ...g.layers, 'm-light': { ...g.layers['m-light'], width: g.layers['m-light'].width + by } } } } };
};

test('a save with no edit reads and writes no .glif; a one-glyph edit writes one and reads none', async () => {
  const c = countingFS();
  const store = createProjectStore(c.fs, { remember: true, locks: null });
  const first = await store.save({ font: createSampleFont() });
  const { font } = await store.load({ projectId: first.projectId });

  c.reset();
  const same = await store.save({ font });
  assert.equal(c.n.reads, 0, 'no .glif read back to compare');
  assert.equal(c.n.writes, 0);
  assert.deepEqual(same.written, []);
  assert.equal(same.full, false);

  c.reset();
  const edited = await store.save({ font: wider(font, 'n') });
  assert.equal(c.n.reads, 0);
  assert.equal(c.n.writes, 1, 'one layer of one glyph changed: one .glif');
  assert.deepEqual(edited.written.filter((p) => GLIF.test(p)).map((p) => p.split('/').pop()), ['n.glif']);
});

test('the page posts only the glyphs that changed; the rest stay on disk', async () => {
  const root = createMemoryFS();
  const p = page(root);
  await p.files.save();
  const id = p.session.font.project.manifest.id;
  await p.files.open({ project: id, discard: true });
  p.log.length = 0;
  p.session.tools.edit([{ op: 'nudge', args: { ids: ['n/Light/p1/n2'], dx: 25, dy: 0 } }], { why: 'Move n2' });
  await p.files.save();
  const posted = p.log.find((m) => m.method === 'save');
  assert.equal(posted.args.font.glyphs, null, 'no whole glyph map crosses to the worker');
  assert.deepEqual(Object.keys(posted.args.delta.changed), ['n']);
  assert.deepEqual(posted.args.delta.order, ['n', 'o', 'v']);
  const glifs = (await root.list(`projects/${id}`)).filter((f) => f.endsWith('.glif')).map((f) => f.split('/').pop());
  assert.deepEqual([...new Set(glifs)].sort(), ['n.glif', 'o.glif', 'v.glif'], 'the glyphs not posted are not removed');
  const back = await createProjectStore(root, { locks: null }).load({ projectId: id });
  assert.deepEqual(Object.keys(back.font.glyphs), ['n', 'o', 'v']);
  assert.deepEqual(back.font.glyphs.n.layers['m-light'], p.session.font.glyphs.n.layers['m-light']);
});

test('edit, save, undo, save puts the old bytes back on disk', async () => {
  const root = createMemoryFS();
  const p = page(root);
  await p.files.save();
  const id = p.session.font.project.manifest.id;
  await p.files.open({ project: id, discard: true });
  const glif = async () => {
    const path = (await root.list(`projects/${id}`)).find((f) => f.endsWith('glyphs/n.glif') && f.includes('Light'));
    return new TextDecoder().decode(await root.read(path));
  };
  const before = await glif();
  p.session.tools.edit([{ op: 'nudge', args: { ids: ['n/Light/p1/n2'], dx: 25, dy: 0 } }], { why: 'Move n2' });
  await p.files.save();
  assert.notEqual(await glif(), before);
  p.run('undo');
  await p.files.save();
  assert.equal(await glif(), before);
});

test('another tab\'s save makes the next save compare every file, and the model wins', async () => {
  const root = createMemoryFS();
  const a = createProjectStore(root, { remember: true, locks: null });
  const b = createProjectStore(root, { remember: true, locks: null });
  const { projectId } = await a.save({ font: createSampleFont() });
  const mine = (await a.load({ projectId })).font;
  const theirs = (await b.load({ projectId })).font;
  await b.save({ font: wider(theirs, 'n', 40) });
  const r = await a.save({ font: mine });
  assert.equal(r.full, true);
  assert.ok(r.compared > 0);
  assert.ok(r.written.some((f) => f.endsWith('glyphs/n.glif')), 'the other tab\'s n is written over with this tab\'s');
  const back = await createProjectStore(root, { locks: null }).load({ projectId });
  assert.equal(back.font.glyphs.n.layers['m-light'].width, mine.glyphs.n.layers['m-light'].width);
});

test('a save whose batch fails leaves nothing remembered: the next one compares every file', async () => {
  const root = createMemoryFS();
  const store = createProjectStore(root, { remember: true, locks: null });
  const { projectId } = await store.save({ font: createSampleFont() });
  const { font } = await store.load({ projectId });
  const rename = root.rename.bind(root);
  let fail = true;
  root.rename = async (from, to) => { if (fail && to.endsWith('n.glif')) throw new Error('disk full'); return rename(from, to); };
  await assert.rejects(store.save({ font: wider(font, 'n') }), /disk full/);
  fail = false;
  const r = await store.save({ font: wider(font, 'n') });
  assert.equal(r.full, true);
  assert.ok(r.written.some((f) => f.endsWith('glyphs/n.glif')));
});

test('a linked sync, a checkpoint restore, a retried import copy and a dead worker each make the next save compare every file', async () => {
  // A linked sync.
  const root = createMemoryFS();
  const store = createProjectStore(root, { remember: true, locks: null });
  const { projectId } = await store.save({ font: createSampleFont() });
  const { font } = await store.load({ projectId });
  assert.equal((await store.save({ font })).full, false);
  await store.syncLinked({ projectId, linkedFS: createMemoryFS() });
  assert.equal((await store.save({ font })).full, true);
  assert.equal((await store.save({ font })).full, false);

  // A checkpoint restore: the next save posts the whole font with full, the one after only what changed.
  const p = page(createMemoryFS());
  await p.files.save();
  await p.files.checkpoint({ name: 'start' });
  p.session.tools.edit([{ op: 'nudge', args: { ids: ['n/Light/p1/n2'], dx: 25, dy: 0 } }], { why: 'Move n2' });
  await p.files.save();
  await p.files.restore({ checkpoint: 'start', caller: 'person' });
  p.log.length = 0;
  await p.files.save();
  const saves = () => p.log.filter((m) => m.method === 'save');
  assert.equal(saves().length, 1);
  assert.equal(saves()[0].args.full, true);
  assert.equal(Object.keys(saves()[0].args.font.glyphs).length, 3);
  p.log.length = 0;
  await p.files.save();
  assert.equal(saves()[0].args.full, undefined);
  assert.ok(saves()[0].args.delta);

  // A failed import copy, written again whole: its first save compares every file.
  const broken = createMemoryFS();
  let failing = true, n = 0;
  const write = broken.write.bind(broken);
  broken.write = async (path, d) => { if (failing && ++n > 5) throw new Error('quota exceeded'); return write(path, d); };
  const s2 = createProjectStore(broken, { deferCopy: true, remember: true, locks: null });
  const zip = await store.exportZip({ projectId });
  const r2 = await s2.request('importZip', { bytes: zip.bytes });
  await assert.rejects(s2.settle());
  failing = false;
  const saved = await s2.request('save', { font: r2.font });
  assert.equal(saved.full, true);
  assert.equal((await s2.request('save', { font: r2.font })).full, false);

  // The worker dies: the page saves on its own store, posting the whole font.
  const q = page(createMemoryFS());
  await q.files.save();
  q.session.tools.edit([{ op: 'nudge', args: { ids: ['n/Light/p1/n2'], dx: 25, dy: 0 } }], { why: 'Move n2' });
  q.worker().onerror({ message: 'gone' });
  assert.equal(q.client.inWorker, false);
  q.log.length = 0;
  const out = await q.files.save();
  assert.equal(q.log.length, 0, 'nothing posted to the dead worker');
  assert.ok(out.filesChanged > 0);
});

test('the script\'s digest is taken in the store, on the font the page opened', async () => {
  const root = createMemoryFS();
  const p = page(root);
  await p.files.save();
  const id = p.session.font.project.manifest.id;
  p.log.length = 0;
  await p.files.open({ project: id, discard: true });
  const asked = p.log.find((m) => m.method === 'digest');
  assert.ok(asked, 'the page asks the store worker for the digest');
  const opened = p.log.find((m) => m.method === 'load');
  assert.ok(opened);
  const eager = await modelDigest({ ...p.session.font, project: null });
  const fromStore = (await p.store.digest(asked.args)).digest;
  assert.equal(fromStore, eager);
  await p.run('edit createGlyph glyph=K');
  const script = await p.session.scriptFile({ project: id });
  assert.match(script.text, new RegExp(`^# from ${eager}$`, 'm'));
  // A base the store no longer holds gets no digest, never one of another font.
  assert.deepEqual(await p.store.digest({ projectId: id, base: 'old' }), { digest: null });
});
