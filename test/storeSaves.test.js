// What the store worker remembers between saves, and what the page posts to it (docs/design/stemma-project-folder.md, decision of 16 December 2026): a save with no edit reads and writes no .glif, a one-glyph edit posts and writes one glyph, the script's digest is taken in the store, and every case that may have changed the files on disk compares them all again.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { createStoreClient } from '../src/store/client.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { modelDigest } from '../src/core/digest.js';
import { fakeWorker, page } from './fixtures/storePage.js';

const GLIF = /\.glif(\.stemma-tmp)?$/;

/** A memory fs that counts .glif reads and writes. */
function countingFS(fs = createMemoryFS()) {
  const n = { reads: 0, writes: 0 };
  const read = fs.read.bind(fs), write = fs.write.bind(fs);
  fs.read = (p) => { if (GLIF.test(p)) n.reads++; return read(p); };
  fs.write = (p, d) => { if (GLIF.test(p)) n.writes++; return write(p, d); };
  return { fs, n, reset() { n.reads = 0; n.writes = 0; } };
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

test('a save renames the token before any other file, so one that dies part way has always changed it', async () => {
  const root = createMemoryFS();
  const a = createProjectStore(root, { remember: true, locks: null });
  const b = createProjectStore(root, { remember: true, locks: null });
  const { projectId } = await a.save({ font: createSampleFont() });
  const mine = (await a.load({ projectId })).font;
  const theirs = (await b.load({ projectId })).font;
  // Tab B dies once its n.glif is in place: every rename asked for after that never happens.
  const rename = root.rename.bind(root);
  const renamed = [];
  let dead = false;
  root.rename = (from, to) => {
    if (dead) return new Promise(() => {});
    renamed.push(to.split('/').pop());
    if (to.endsWith('glyphs/n.glif')) dead = true;
    return rename(from, to);
  };
  void b.save({ font: wider(wider(theirs, 'n', 40), 'o', 40) });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(renamed[0], 'saved.json', 'the token goes first');
  assert.ok(renamed.includes('n.glif'));
  root.rename = rename;
  // Leave B's journal out of it: only the token tells A that B wrote here.
  for (const f of await root.list(`projects/${projectId}`)) if (f.endsWith('cache/journal.jsonl')) await root.remove(f);
  const r = await a.save({ font: mine });
  assert.equal(r.full, true);
  const back = await createProjectStore(root, { locks: null }).load({ projectId });
  assert.equal(back.font.glyphs.n.layers['m-light'].width, mine.glyphs.n.layers['m-light'].width, 'tab B\'s n is written over');
  assert.equal(back.font.glyphs.o.layers['m-light'].width, mine.glyphs.o.layers['m-light'].width);
});

test('a folder with an unfinished batch is compared whole, whatever order its writer renamed in', async () => {
  const root = createMemoryFS();
  const a = createProjectStore(root, { remember: true, locks: null });
  const { projectId } = await a.save({ font: createSampleFont() });
  const mine = (await a.load({ projectId })).font;
  // Another writer left a journal after putting its n.glif in place and before its token.
  const all = await root.list(`projects/${projectId}`);
  const n = all.find((f) => f.endsWith('glyphs/n.glif') && f.includes('Light'));
  const text = new TextDecoder().decode(await root.read(n)).replace(/<advance width="[^"]*"/, '<advance width="999"');
  await root.write(n, new TextEncoder().encode(text));
  await root.write(all.find((f) => f.endsWith('stemma.json')).replace(/stemma\.json$/, 'cache/journal.jsonl'), new TextEncoder().encode(JSON.stringify({ begin: 1, files: [], remove: [] }) + '\n'));
  const r = await a.save({ font: mine });
  assert.equal(r.full, true);
  assert.ok(r.written.some((f) => n.endsWith('/' + f)), 'n.glif is read, found changed and written back');
  assert.doesNotMatch(new TextDecoder().decode(await root.read(n)), /width="999"/);
});

test('a delta on a base the store no longer holds is answered stale and changes nothing', async () => {
  const root = createMemoryFS();
  const store = createProjectStore(root, { remember: true, locks: null });
  const first = await store.save({ font: createSampleFont() });
  const { font, base } = await store.load({ projectId: first.projectId });
  const delta = (changed) => ({ font: { ...font, glyphs: null }, delta: { base, order: Object.keys(font.glyphs), changed } });
  // An edit, then its undo, both posted against the base of the open: the undo must not be built on
  // the edited font the store now holds, or the edit would stay on disk.
  const edited = wider(font, 'n', 40);
  const r1 = await store.save(delta({ n: edited.glyphs.n }));
  assert.ok(!r1.stale);
  assert.notEqual(r1.base, base);
  const r2 = await store.save(delta({}));
  assert.deepEqual(r2, { stale: true });
  const back = await createProjectStore(root, { locks: null }).load({ projectId: first.projectId });
  assert.equal(back.font.glyphs.n.layers['m-light'].width, edited.glyphs.n.layers['m-light'].width, 'nothing written by the stale save');
});

test('saves run one after another: a later save is never followed by an earlier one sent again', async () => {
  const root = createMemoryFS();
  const log = [];
  const store = createProjectStore(root, { remember: true, locks: null });
  const client = createStoreClient({ factory: () => fakeWorker(store, log, { delay: 20 }), local: () => createProjectStore(root, { locks: null }) });
  const first = await client.save({ font: createSampleFont() });
  const { font } = await client.load({ projectId: first.projectId });
  log.length = 0;
  const f1 = wider(font, 'n', 10), f2 = wider(f1, 'n', 10), f3 = wider(f2, 'n', 10);
  // s1 and s2 asked for together, s3 once s1 has answered (Fable's review of PR #466, round 2).
  const s1 = client.save({ font: f1 });
  const s2 = client.save({ font: f2 });
  await s1;
  const s3 = client.save({ font: f3 });
  const answers = await Promise.all([s2, s3]);
  const saves = log.filter((m) => m.method === 'save');
  assert.equal(saves.length, 3, 'one post per save, none answered stale');
  assert.ok(saves.every((m) => m.args.delta));
  assert.ok(answers.every((r) => !r.stale));
  const back = await createProjectStore(root, { locks: null }).load({ projectId: first.projectId });
  assert.equal(back.font.glyphs.n.layers['m-light'].width, f3.glyphs.n.layers['m-light'].width, 'the last save is what is on disk');
});

test('a save that writes nothing while another writer\'s batch is unfinished remembers nothing', async () => {
  const root = createMemoryFS();
  const a = createProjectStore(root, { remember: true, locks: null });
  const b = createProjectStore(root, { remember: true, locks: null });
  const { projectId } = await a.save({ font: createSampleFont() });
  const mine = (await a.load({ projectId })).font;
  const theirs = (await b.load({ projectId })).font;
  // Tab B dies once its token is renamed: its n and o wait as temp files, its journal says ready.
  const rename = root.rename.bind(root);
  let n = 0;
  root.rename = (from, to) => (n++ >= 1 ? new Promise(() => {}) : rename(from, to));
  void b.save({ font: wider(wider(theirs, 'n', 40), 'o', 40) });
  await new Promise((r) => setTimeout(r, 20));
  root.rename = rename;
  assert.ok((await root.list(`projects/${projectId}`)).some((f) => f.endsWith('cache/journal.jsonl')));
  // A saves with no edit: every file compared, nothing to write, so B's journal stays.
  const r1 = await a.save({ font: mine });
  assert.equal(r1.full, true);
  assert.deepEqual(r1.written, []);
  // B's tab reloads: opening finishes B's batch, which puts B's n and o in place under B's token.
  const reopened = await createProjectStore(root, { locks: null }).load({ projectId });
  assert.equal(reopened.report.recovered, 'finished');
  // A's next save must not trust what it remembered before the recovery.
  const r2 = await a.save({ font: wider(mine, 'v', 5) });
  assert.equal(r2.full, true);
  const back = await createProjectStore(root, { locks: null }).load({ projectId });
  assert.equal(back.font.glyphs.n.layers['m-light'].width, mine.glyphs.n.layers['m-light'].width, 'disk holds A\'s n after A saved');
  assert.equal(back.font.glyphs.o.layers['m-light'].width, mine.glyphs.o.layers['m-light'].width);
});

test('a glyph whose record changed but whose layers did not gets its .glif written again', async () => {
  const root = createMemoryFS();
  const store = createProjectStore(root, { remember: true, locks: null });
  const { projectId } = await store.save({ font: { ...createSampleFont(), glyphs: { ...createSampleFont().glyphs } } });
  let { font } = await store.load({ projectId });
  font = { ...font, glyphs: { ...font.glyphs, n: { ...font.glyphs.n, note: 'keep me' } } };
  await store.save({ font });
  const glif = async (master) => {
    const path = (await root.list(`projects/${projectId}`)).find((f) => f.endsWith('glyphs/n.glif') && f.includes(master));
    return new TextDecoder().decode(await root.read(path));
  };
  // New unicodes on the same layer objects.
  font = { ...font, glyphs: { ...font.glyphs, n: { ...font.glyphs.n, unicodes: [0x6e, 0x14b] } } };
  await store.save({ font });
  assert.match(await glif('Light'), /<unicode hex="014B"\/>/);
  assert.match(await glif('Bold'), /<unicode hex="014B"\/>/);
  // Another default master, the glyph record itself unchanged: the note moves to the new source glif.
  assert.match(await glif('Light'), /<note>keep me<\/note>/);
  font = { ...font, defaultMaster: 'm-bold' };
  await store.save({ font });
  assert.match(await glif('Bold'), /<note>keep me<\/note>/);
  assert.doesNotMatch(await glif('Light'), /<note>/);
});

test('a glyph that had no id when it was posted is posted again once the page fills it', async () => {
  const root = createMemoryFS();
  const log = [];
  const store = createProjectStore(root, { remember: true, locks: null });
  const client = createStoreClient({ factory: () => fakeWorker(store, log), local: () => createProjectStore(root, { locks: null }) });
  const first = await client.save({ font: createSampleFont() });
  const { font } = await client.load({ projectId: first.projectId });
  const bare = { ...font, glyphs: { ...font.glyphs, n: { ...font.glyphs.n, id: undefined } } };
  await client.save({ font: bare });
  // The page fills the id in place (ensureGlyphIds), so the record is the one the worker holds.
  const id = font.glyphs.n.id;
  bare.glyphs.n.id = id;
  log.length = 0;
  await client.save({ font: bare });
  assert.deepEqual(Object.keys(log.find((m) => m.method === 'save').args.delta.changed), ['n']);
  const back = await createProjectStore(root, { locks: null }).load({ projectId: first.projectId });
  assert.equal(back.font.glyphs.n.id, id);
});

test('a save asked for full compares every file, whatever the store remembers', async () => {
  const store = createProjectStore(createMemoryFS(), { remember: true, locks: null });
  const { projectId } = await store.save({ font: createSampleFont() });
  const { font } = await store.load({ projectId });
  const r = await store.save({ font, full: true });
  assert.equal(r.full, true);
  assert.ok(r.compared > 0);
  assert.equal((await store.save({ font })).full, false);
});

test('a font with an id filled on opening takes its digest on the page; a store that has none falls back to the page', async () => {
  for (const how of ['filled', 'none']) {
    const root = createMemoryFS();
    const p = page(root);
    await p.files.save();
    const id = p.session.font.project.manifest.id;
    const load = p.store.load.bind(p.store), digest = p.store.digest.bind(p.store);
    // filled: the store hands over a font with one glyph without an id, which the page then fills.
    let base = null;
    if (how === 'filled') p.store.load = async (a) => { const r = await load(a); delete r.font.glyphs.n.id; base = r.base; return r; };
    else p.store.digest = async () => ({ digest: null });
    p.log.length = 0;
    await p.files.open({ project: id, discard: true });
    if (how === 'none') assert.ok(p.log.some((m) => m.method === 'digest'));
    const eager = await modelDigest({ ...p.session.font, project: null });
    if (how === 'filled') assert.notEqual((await digest({ projectId: id, base })).digest, eager, 'the font the store holds differs by the id');
    await p.run('edit createGlyph glyph=K');
    const script = await p.session.scriptFile({ project: id });
    assert.match(script.text, new RegExp(`^# from ${eager}$`, 'm'), how);
  }
});

/** Web Locks as the tabs of one origin share them; names records every lock asked for. */
function sharedLocks() {
  const tails = new Map();
  const names = [];
  const held = new Set();
  return {
    names,
    held,
    request(name, a, b) {
      const fn = b ?? a;
      names.push(name);
      const run = (tails.get(name) ?? Promise.resolve()).then(async () => {
        held.add(name);
        try { return await fn({ name }); } finally { held.delete(name); }
      });
      tails.set(name, run.catch(() => {}));
      return run;
    },
  };
}

/** An fs over root whose reads call hook(path) once a read of a path matching re returns. */
function hookedFS(root, re, hook) {
  const fs = Object.create(root);
  let fired = false;
  fs.read = async (p) => {
    const d = await root.read(p);
    if (!fired && re.test(p)) { fired = true; await hook(); }
    return d;
  };
  return fs;
}

const LIGHT_N = /Light\.ufo\/glyphs\/n\.glif$/;
const width = (font, name = 'n') => font.glyphs[name].layers['m-light'].width;
const onDisk = async (root, projectId) => (await createProjectStore(root, { locks: null }).load({ projectId })).font;

test('another tab saves while this one is opening: what it remembers is one moment of the folder (Fable, PR #466 round 3)', async () => {
  // With Web Locks the other save waits for the open; without, the token read before and after the files differs.
  for (const shared of [true, false]) {
    const root = createMemoryFS();
    const locks = shared ? sharedLocks() : null;
    const { projectId } = await createProjectStore(root, { locks: null }).save({ font: createSampleFont() });
    const b = createProjectStore(root, { remember: true, locks });
    const theirs = (await b.load({ projectId })).font;
    let saved = null;
    // Once tab A has read its n.glif, tab B saves n wider. With locks it cannot start until A's open is done.
    const fs = hookedFS(root, LIGHT_N, async () => {
      saved = b.save({ font: wider(theirs, 'n', 40) });
      if (!shared) await saved;
      else await new Promise((r) => setTimeout(r, 10));
    });
    const a = createProjectStore(fs, { remember: true, locks });
    const mine = (await a.load({ projectId })).font;
    await saved;
    await a.save({ font: mine });
    assert.equal(width(await onDisk(root, projectId)), width(mine), `disk holds tab A's n after A saved (locks: ${shared})`);
  }
});

test('an opener finishing a dead tab\'s batch while this tab saves an edit: the next save compares every file', async () => {
  for (const shared of [true, false]) {
    const root = createMemoryFS();
    const locks = shared ? sharedLocks() : null;
    const { projectId } = await createProjectStore(root, { locks: null }).save({ font: createSampleFont() });
    let hook = null;
    const fs = Object.create(root);
    fs.read = async (p) => { const d = await root.read(p); if (hook && LIGHT_N.test(p)) { const h = hook; hook = null; await h(); } return d; };
    const a = createProjectStore(fs, { remember: true, locks });
    const b = createProjectStore(root, { remember: true, locks: null });
    const mine = (await a.load({ projectId })).font;
    const theirs = (await b.load({ projectId })).font;
    // Tab B dies once its token is renamed: its n and o wait as temp files, its journal says ready.
    const rename = root.rename.bind(root);
    let n = 0;
    root.rename = (from, to) => (n++ >= 1 ? new Promise(() => {}) : rename(from, to));
    void b.save({ font: wider(wider(theirs, 'n', 40), 'o', 40) });
    await new Promise((r) => setTimeout(r, 20));
    root.rename = rename;
    // While A compares its n, B's tab reloads and finishes B's batch (with locks, once A's save is done).
    let reopened = null;
    hook = async () => {
      reopened = createProjectStore(root, { locks }).load({ projectId });
      if (!shared) await reopened;
    };
    const edited = wider(mine, 'v', 5);
    await a.save({ font: edited });
    await reopened;
    await a.save({ font: edited });
    const back = await onDisk(root, projectId);
    assert.deepEqual([width(back), width(back, 'o'), width(back, 'v')], [width(edited), width(edited, 'o'), width(edited, 'v')], `locks: ${shared}`);
  }
});

test('a save that fails does not stop or fail the saves queued behind it', async () => {
  const root = createMemoryFS();
  const store = createProjectStore(root, { remember: true, locks: null });
  const client = createStoreClient({ factory: () => fakeWorker(store, [], { delay: 5 }), local: () => createProjectStore(root, { locks: null }) });
  const first = await client.save({ font: createSampleFont() });
  const { font } = await client.load({ projectId: first.projectId });
  const f1 = wider(font, 'n'), f2 = wider(f1, 'o'), f3 = wider(f2, 'v');
  const rename = root.rename.bind(root);
  let fail = true;
  root.rename = (a, b) => { if (fail && /n\.glif$/.test(b)) { fail = false; return Promise.reject(new Error('disk full')); } return rename(a, b); };
  const rs = await Promise.allSettled([client.save({ font: f1 }), client.save({ font: f2 }), client.save({ font: f3 })]);
  assert.deepEqual(rs.map((r) => r.status), ['rejected', 'fulfilled', 'fulfilled']);
  const back = await onDisk(root, first.projectId);
  assert.deepEqual([width(back), width(back, 'o'), width(back, 'v')], [width(f3), width(f3, 'o'), width(f3, 'v')]);
  const f4 = wider(f3, 'n', -10);
  await client.save({ font: f4 });
  assert.equal(width(await onDisk(root, first.projectId)), width(f4), 'later saves keep going');
});

/**
 * Every store method, by whether it runs under its project folder's lock. A method that reads or
 * writes a project folder, the remembered state or the token is LOCKED; the rest say why not.
 */
const LOCKED = ['save', 'load', 'readFiles', 'remove', 'copy', 'exportZip', 'syncLinked', 'importZip', 'importFiles'];
const UNLOCKED = {
  list: 'reads each stemma.json only; remembers nothing',
  storage: 'counts files; remembers nothing',
  freeStorage: 'takes each unfinished folder\'s lock itself, ifAvailable',
  digest: 'memory only',
  exportFile: 'reads only and remembers nothing; a build would hold the lock for its whole compile',
  compareSample: 'reads only and remembers nothing; the same',
  importGlyphs: 'writes through importTree, as importZip, which is checked',
  importFont: 'writes through importTree, as importZip, which is checked',
  ensureGlyphIds: 'no file system',
  request: 'runs the others',
  settle: 'awaits a copy that holds the lock since it began (hold)',
  retryCopy: 'writes under the lock the failed copy still holds (hold)',
};

test('every store method that reads or writes a project folder or what the store remembers holds that folder\'s lock', async () => {
  const locks = sharedLocks();
  const root = createMemoryFS();
  // Every change to a project folder must happen while its lock is held.
  const unheld = [];
  for (const m of ['write', 'rename', 'remove', 'removeTree']) {
    const f = root[m].bind(root);
    root[m] = (path, ...rest) => {
      const id = /^projects\/([^/]+)/.exec(path)?.[1];
      if (id && !locks.held.has(`stemma-store:${id}`)) unheld.push(`${m} ${path.split('/').slice(2).join('/')}`);
      return f(path, ...rest);
    };
  }
  const store = createProjectStore(root, { remember: true, locks });
  const methods = Object.keys(store).filter((k) => typeof store[k] === 'function');
  assert.deepEqual(methods.filter((m) => !LOCKED.includes(m) && !(m in UNLOCKED)), [], 'each method is classified');
  const { projectId } = await store.save({ font: createSampleFont() });
  const zip = (await store.exportZip({ projectId })).bytes;
  const files = (await store.readFiles({ projectId, prefix: '', bytes: true })).map(([p, d]) => [`X.stemma/${p}`, d]);
  // A folder picked with a save left part way: imported by writing it and finishing the batch there.
  const n = files.find(([p]) => LIGHT_N.test(p));
  const journal = JSON.stringify({ begin: 1, files: [n[0]], remove: [] }) + '\n' + JSON.stringify({ ready: true }) + '\n';
  files.push([`${n[0]}.stemma-tmp`, n[1]], ['X.stemma/cache/journal.jsonl', new TextEncoder().encode(journal)]);
  const calls = {
    save: async () => store.save({ font: (await store.load({ projectId })).font }),
    load: () => store.load({ projectId }),
    readFiles: () => store.readFiles({ projectId, prefix: 'settings/' }),
    remove: async () => { const c = await store.copy({ projectId, familyName: 'Gone' }); locks.names.length = 0; await store.remove({ projectId: c.projectId }); return c.projectId; },
    copy: async () => { await store.copy({ projectId, familyName: 'Copy' }); },
    exportZip: () => store.exportZip({ projectId }),
    syncLinked: () => store.syncLinked({ projectId, linkedFS: createMemoryFS() }),
    importZip: async () => (await store.importZip({ bytes: zip })).projectId,
    importFiles: async () => {
      const r = await store.importFiles({ files, linked: true });
      assert.equal(r.report.recovered, 'finished');
      return r.projectId;
    },
  };
  for (const m of LOCKED) {
    locks.names.length = 0;
    const id = await calls[m]();
    const want = typeof id === 'string' ? id : projectId;
    assert.ok(locks.names.includes(`stemma-store:${want}`), `${m} holds the lock on ${want} (asked for ${JSON.stringify(locks.names)})`);
  }
  assert.deepEqual(unheld, [], 'no project folder changed without its lock');
});
