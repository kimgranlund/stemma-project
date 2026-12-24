// What the store worker remembers between saves, and what the page posts to it (docs/design/stemma-project-folder.md, decision of 16 December 2026): a save with no edit reads and writes no .glif, a one-glyph edit posts and writes one glyph, the script's digest is taken in the store, and every case that may have changed the files on disk compares them all again.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { saveProject, loadProject, savedState, SAVE_TOKEN } from '../src/store/project.js';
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

test('a file a save did not change keeps the bytes object remembered for it, and the glyph memory holds the same one (#498)', async () => {
  const fs = createMemoryFS();
  await saveProject(fs, createSampleFont(), { known: savedState() });
  // As an open fills it: the bytes read, and no .glif written yet by this store.
  const known = savedState(), seen = new Map();
  let { font } = await loadProject(fs, { seen });
  known.disk = new Map([...seen].map(([p, b]) => [p, b.slice()]));
  known.token = new TextDecoder().decode((await fs.read([...await fs.list()].find((p) => p.endsWith(SAVE_TOKEN)) ?? '')) ?? undefined);
  for (const round of ['first', 'second']) {
    const before = new Map(known.disk);
    font = wider(font, 'n');
    const r = await saveProject(fs, font, { known });
    assert.equal(r.full, false, round);
    const disk = /** @type {Map<string, Uint8Array>} */ (/** @type {unknown} */ (known.disk));
    const other = [...disk].filter(([p, b]) => before.has(p) && before.get(p) !== b).map(([p]) => p);
    assert.deepEqual(other.filter((p) => !r.written.includes(p)), [], `${round}: every new object is of a file that was written`);
    assert.equal(other.filter((p) => p.endsWith('.glif')).length, 1, round);
    for (const p of disk.keys()) assert.deepEqual(disk.get(p), await fs.read(p), p);
    const held = new Set(disk.values());
    for (const g of Object.values(font.glyphs)) for (const l of Object.values(g.layers)) {
      const made = known.glifs.get(l);
      if (made) assert.ok(held.has(made.bytes), `${round}: ${g.name} is in memory once`);
    }
  }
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
  // The save finished the failed batch first, so n.glif is there already, and nothing of the batch is left.
  assert.deepEqual(r.written.filter((f) => f.endsWith('.glif')), []);
  assert.deepEqual((await root.list()).filter((f) => /journal\.jsonl$|\.stemma-tmp$/.test(f)), []);
  assert.equal((await onDisk(root, projectId)).glyphs.n.layers['m-light'].width, font.glyphs.n.layers['m-light'].width + 10);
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

test('a save of the project before, sent again while another opens, does not cost the new font its digest', async () => {
  const p = page(createMemoryFS());
  await p.files.save();
  const id = p.session.font.project.manifest.id;
  const other = (await p.store.save({ font: { ...createSampleFont(), familyName: 'Other' } })).projectId;
  await p.files.open({ project: id, discard: true });
  const before = wider(p.session.font, 'n'), load = p.client.load;
  /** @type {Promise<any> | null} */
  let late = null;
  p.log.length = 0;
  // Posted behind the load, so its delta finds another base and the client sends it whole.
  p.client.load = (args) => { const r = load(args); late = p.client.save({ font: before }); return r; };
  p.files.hooks.afterOpen.unshift(async () => { await late; });
  await p.files.open({ project: other, discard: true });
  assert.equal(p.log.filter((m) => m.method === 'save').length, 2, 'the save was sent again');
  const digests = p.log.filter((m) => m.method === 'digest' && m.args.projectId === other);
  assert.equal(digests.length, 1);
  const eager = await modelDigest({ ...p.session.font, project: null });
  let onPage = 0;
  const subtle = globalThis.crypto.subtle, real = subtle.digest;
  const answer = p.log.indexOf(digests[0]), again = p.log.findLastIndex((m) => m.method === 'save');
  assert.ok(answer < again, 'the digest is asked for before the save that replaces the font it is of');
  subtle.digest = function (...a) { onPage++; return real.apply(this, a); };
  try {
    await p.run('edit createGlyph glyph=K');
    const script = await p.session.scriptFile({ project: other });
    assert.match(script.text, new RegExp(`^# from ${eager}$`, 'm'));
  } finally { subtle.digest = real; }
  assert.ok(onPage <= 1, `the font is not hashed again on the page (${onPage})`);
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

test('a save with no edit finishes a dead tab\'s batch, then writes its own font over it', async () => {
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
  // A saves with no edit: B's batch is finished, every file compared, and B's n and o written over.
  const r1 = await a.save({ font: mine });
  assert.equal(r1.full, true);
  assert.deepEqual(r1.written.map((f) => f.split('/').pop()), ['n.glif', 'o.glif']);
  // B's tab reloads: nothing is left to finish.
  const reopened = await createProjectStore(root, { locks: null }).load({ projectId });
  assert.equal(reopened.report.recovered, null);
  // No batch was left when A saved, so A may trust what it remembers.
  const r2 = await a.save({ font: wider(mine, 'v', 5) });
  assert.equal(r2.full, false);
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
  assert.equal(r.listed, true, 'a full save lists the folder, whatever listing the store holds');
  assert.ok(r.compared > 0);
  assert.equal((await store.save({ font })).full, false);
});

test('a full save finds a file put in the folder by hand, which a save that trusts its listing does not', async () => {
  const fs = createMemoryFS();
  const store = createProjectStore(fs, { remember: true, locks: null });
  const { projectId, root: dir } = await store.save({ font: createSampleFont() });
  const { font } = await store.load({ projectId });
  const glifDir = (await fs.list()).find((p) => p.startsWith(`projects/${projectId}/${dir}/`) && p.endsWith('/n.glif'))?.replace(/n\.glif$/, '');
  assert.ok(glifDir, 'a glyphs folder');
  const stray = `${glifDir}stray.glif`;
  await fs.write(stray, new TextEncoder().encode('<?xml version="1.0"?>\n<glyph name="stray" format="2"/>\n'));
  const trusting = await store.save({ font });
  assert.equal(trusting.listed, false);
  const full = await store.save({ font, full: true });
  assert.equal(full.listed, true);
  assert.deepEqual(full.removed, [], 'no contents.plist lists it, so it is not Stemma\'s to remove (#872)');
  // Found: a glyph that would take its name gets another once the folder is listed.
  await store.save({ font: { ...font, glyphs: { ...font.glyphs, stray: { ...structuredClone(font.glyphs.n), name: 'stray', id: undefined, unicodes: [] } } } });
  assert.ok(await fs.read(`${glifDir}stray000000000000001.glif`));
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
const LOCKED = ['save', 'load', 'readFiles', 'remove', 'copy', 'exportZip', 'syncLinked', 'importZip', 'importFiles', 'recordImport'];
const UNLOCKED = {
  removeCollection: 'holds the package digest lock outside projects/',
  readCollection: 'holds the package digest lock outside projects/',
  writeCollection: 'holds the same digest lock outside projects/',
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
    recordImport: async () => {
      const ufo = files.filter(([p]) => p.includes('/sources/')).map(([p, d]) => [p, LIGHT_N.test(p) ? new TextEncoder().encode(new TextDecoder().decode(d).replace('<outline>', '<!-- mine --><outline>')) : d]);
      const r = await store.importFiles({ files: ufo });
      locks.names.length = 0;
      await store.recordImport({ projectId: r.projectId });
      assert.ok((await root.list(`projects/${r.projectId}`)).some((p) => /originals\/[0-9A-Z]{26}\.json$/.test(p)));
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

// ---------------------------------------------------------------- listing (PR B, Fable's conditions on PR #466, round 2)

/** Count root.list and root.children calls, and the paths read, from now on. */
function watch(root) {
  const n = { lists: 0, children: 0, reads: [] };
  const list = root.list.bind(root), children = root.children.bind(root), read = root.read.bind(root);
  root.list = (...a) => { n.lists++; return list(...a); };
  root.children = (...a) => { n.children++; return children(...a); };
  root.read = (p) => { n.reads.push(p); return read(p); };
  return { n, reset() { n.lists = 0; n.children = 0; n.reads.length = 0; } };
}

test('a save that trusts what it remembers lists nothing: it reads the token and the journal by path', async () => {
  const root = createMemoryFS();
  const store = createProjectStore(root, { remember: true, locks: null });
  const { projectId } = await store.save({ font: createSampleFont() });
  const { font } = await store.load({ projectId });
  const w = watch(root);
  const r1 = await store.save({ font: wider(font, 'n') });
  const r2 = await store.save({ font: wider(font, 'n', 20) });
  assert.equal(w.n.lists, 0, 'no fs.list call');
  assert.deepEqual([r1.listed, r2.listed], [false, false]);
  assert.ok(w.n.reads.some((p) => p.endsWith('cache/saved.json')) && w.n.reads.some((p) => p.endsWith('cache/journal.jsonl')), 'the token and the journal are read by path');
  assert.ok(r2.written.some((f) => f.endsWith('glyphs/n.glif')));
  assert.equal(width(await onDisk(root, projectId)), width(font) + 20);
});

test('an open lists the project folder once, and a project that is not there is refused without listing any', async () => {
  const root = createMemoryFS();
  const { projectId } = await createProjectStore(root, { remember: true, locks: null }).save({ font: createSampleFont() });
  for (const remember of [true, false]) {
    const w = watch(root);
    const r = await createProjectStore(root, { remember, locks: null }).load({ projectId });
    assert.equal(width(r.font), width(createSampleFont()));
    assert.equal(w.n.lists, 1, `remember ${remember}: loadProject's own listing and no other`);
  }
  const w = watch(root);
  await assert.rejects(createProjectStore(root, { locks: null }).load({ projectId: '01ZZZZZZZZZZZZZZZZZZZZZZZZ' }), /No project 01Z/);
  assert.equal(w.n.lists, 0);
});

test('a null token never counts as one the store saw: the folder is listed, and the save writes a token so the next one need not', async () => {
  const root = createMemoryFS();
  const store = createProjectStore(root, { remember: true, locks: null });
  const { projectId } = await store.save({ font: createSampleFont() });
  // As a Stemma from before the token, or a folder copied in without its cache/, leaves it.
  const token = (await root.list()).find((p) => p.endsWith('cache/saved.json'));
  await root.remove(token);
  const { font } = await store.load({ projectId });
  const w = watch(root);
  const r1 = await store.save({ font });
  assert.equal(r1.listed, true, 'listed: no token to trust');
  assert.ok(await root.read(token), 'a token is written');
  const r2 = await store.save({ font });
  assert.equal(r2.listed, false);
  assert.equal(w.n.lists, 1);
});

test('a save journal means finish the batch, list and compare every file; the next save trusts what this one wrote', async () => {
  const root = createMemoryFS();
  const store = createProjectStore(root, { remember: true, locks: null });
  const { projectId, root: dir } = await store.save({ font: createSampleFont() });
  const { font } = await store.load({ projectId });
  // Another tab's batch, left part way before any rename: the token on disk is still the one this store saw.
  const other = createProjectStore(root, { remember: true, locks: null });
  const theirs = (await other.load({ projectId })).font;
  const rename = root.rename.bind(root);
  root.rename = () => new Promise(() => {}); // it dies at its first rename, the token's
  other.save({ font: wider(theirs, 'n', 300) });
  await new Promise((r) => setTimeout(r, 20));
  root.rename = rename;
  assert.ok(await root.read(`projects/${projectId}/${dir}/cache/journal.jsonl`), 'a journal is left');
  const w = watch(root);
  const r1 = await store.save({ font });
  assert.deepEqual([r1.listed, r1.full], [true, true]);
  const r2 = await store.save({ font });
  assert.deepEqual([r2.listed, r2.full], [false, false], 'the journal is gone, so there is nothing to distrust');
  assert.equal(w.n.lists, 2, 'listed when the journal was found, and again after the batch was finished');
});

test('readFiles by path lists nothing only for the project the store holds, while its token is the one it saw, and reads what a listing reads', async () => {
  const root = createMemoryFS();
  const store = createProjectStore(root, { remember: true, locks: null });
  const a = await store.save({ font: createSampleFont() });
  const b = await createProjectStore(root, { locks: null }).save({ font: createSampleFont() });
  await store.load({ projectId: a.projectId });
  const paths = ['settings/font.json', 'stemma.json', 'no/such.json'];
  const want = await createProjectStore(root, { locks: null }).readFiles({ projectId: a.projectId, paths });
  const w = watch(root);
  assert.deepEqual(await store.readFiles({ projectId: a.projectId, paths }), want);
  assert.equal(w.n.lists, 0, 'the held project: no listing');
  await store.readFiles({ projectId: b.projectId, paths });
  assert.equal(w.n.lists, 1, 'another project is listed');
  w.reset();
  await createProjectStore(root, { locks: null }).save({ font: wider((await onDisk(root, a.projectId)), 'n') });
  w.reset();
  assert.deepEqual(await store.readFiles({ projectId: a.projectId, paths }), want);
  assert.equal(w.n.lists, 1, 'after another tab\'s save the held project is listed again');
});

test('the project list looks into each folder level by level and finds what findProjectRoot finds in a full listing', async () => {
  const { findProjectRoot } = await import('../src/store/project.js');
  const root = createMemoryFS();
  const m = (id, name) => JSON.stringify({ format: 'stemma-project', id, name });
  const layouts = {
    '01AAAAAAAAAAAAAAAAAAAAAAAA': [['A.stemma/stemma.json', m('a', 'Alpha')], ['A.stemma/sources/A.ufo/glyphs/a.glif', 'x']],
    '01BBBBBBBBBBBBBBBBBBBBBBBB': [['stemma.json', m('b', 'At the top')], ['deeper/stemma.json', m('b2', 'Deeper')]],
    '01CCCCCCCCCCCCCCCCCCCCCCCC': [['z.stemma/stemma.json', m('c', 'Zed')], ['a-b.stemma/stemma.json', m('c2', 'Dash')], ['a/stemma.json', m('c3', 'Slash')]],
    '01DDDDDDDDDDDDDDDDDDDDDDDD': [['half/sources/x.glif', 'x']],
    '01EEEEEEEEEEEEEEEEEEEEEEEE': [['one/two/three/stemma.json', m('e', 'Deep')], ['one/four.txt', 'x']],
  };
  for (const [id, files] of Object.entries(layouts)) for (const [p, d] of files) await root.write(`projects/${id}/${p}`, d);
  const want = [];
  for (const id of Object.keys(layouts)) {
    const all = (await root.list(`projects/${id}`)).map((p) => p.slice(`projects/${id}/`.length));
    const dir = findProjectRoot(all);
    if (dir == null) continue;
    want.push({ id, name: JSON.parse(new TextDecoder().decode(await root.read(`projects/${id}/${dir ? `${dir}/` : ''}stemma.json`))).name, root: dir });
  }
  const w = watch(root);
  assert.deepEqual(await createProjectStore(root, { locks: null }).list(), want);
  assert.equal(w.n.lists, 0, 'no folder listed whole');
});

test('children() on every file system names what list() finds directly in a folder', async () => {
  const { subFS, createDirectoryFS } = await import('../src/store/fs.js');
  const { createNodeFS } = await import('../bin/host.mjs');
  const { join } = await import('node:path');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const files = ['a.txt', 'b/c.txt', 'b/d/e.txt', 'b/d/f.txt', 'g/h.txt', 'zz'];
  /** What list() implies: the first part of each path under prefix, a folder's with '/'. */
  const implied = async (fs, prefix) => [...new Set((await fs.list(prefix)).map((p) => (prefix ? p.slice(prefix.length + 1) : p)).map((r) => (r.includes('/') ? r.slice(0, r.indexOf('/') + 1) : r)))].sort();
  const mem = createMemoryFS(files.map((p) => [`top/${p}`, 'x']));
  const dir = await mkdtemp(join(tmpdir(), 'stemma-children-'));
  try {
    const disk = createNodeFS(dir);
    for (const p of files) await disk.write(p, 'x');
    const opfs = createDirectoryFS(fakeHandle(files));
    for (const [what, fs] of [['memory', mem], ['sub', subFS(mem, 'top')], ['directory', opfs], ['host folder', disk]]) {
      for (const prefix of ['', 'b', 'b/d', 'g', 'nothing']) {
        const base = what === 'memory' ? (prefix ? `top/${prefix}` : 'top') : prefix;
        assert.deepEqual(await fs.children(base), await implied(fs, base), `${what}: ${base || '(root)'}`);
      }
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

/** A FileSystemDirectoryHandle holding files (paths), enough for createDirectoryFS to list and read it. */
function fakeHandle(paths) {
  const notFound = () => Object.assign(new Error('not found'), { name: 'NotFoundError' });
  const dir = () => {
    const kids = new Map();
    return {
      kind: 'directory', kids,
      async getDirectoryHandle(name) { const h = kids.get(name); if (h?.kind !== 'directory') throw notFound(); return h; },
      async getFileHandle(name) { const h = kids.get(name); if (h?.kind !== 'file') throw notFound(); return h; },
      async *entries() { yield* kids.entries(); },
    };
  };
  const top = dir();
  for (const p of paths) {
    const parts = p.split('/');
    let d = top;
    for (const part of parts.slice(0, -1)) { if (!d.kids.has(part)) d.kids.set(part, dir()); d = d.kids.get(part); }
    d.kids.set(parts[parts.length - 1], { kind: 'file', async getFile() { return { arrayBuffer: async () => new ArrayBuffer(1) }; } });
  }
  return top;
}

/**
 * Every store method, by what it does to a project folder another store may hold in memory (Fable's
 * conditions on PR #466, round 2). TOKEN: it changes the folder only in ways that change or remove its
 * save token, so a store holding it lists the folder at its next save. FORGETS: what it writes leaves
 * the token alone, and the store that ran it forgets the folder, so its own next save lists it. The rest
 * write no project folder that a store can hold.
 */
const TOKEN = {
  save: 'renews the token in its own batch, renamed before any other file',
  load: 'finishes a batch left part way, whose token is in it, or rolls back one that replaced nothing',
  remove: 'the folder goes, and its token with it',
  importZip: 'a new folder, or one put in place of a folder with the same project id, never with a token copied in',
  importFiles: 'the same',
  importGlyphs: 'a new folder, with a token of its own',
  importFont: 'the same',
  copy: 'a new folder under a new id, with no token',
};
const FORGETS = {
  syncLinked: 'writes cache/linked.json, which no save reads or lists for, and what only the folder had in originals/: a tab that does not see those keeps the same bytes under the same name',
  retryCopy: 'writes a failed import copy again; request forgets that project',
  settle: 'awaits the import copy, whose files are the ones the import saved and remembers',
};
/** It writes to the folder, leaves the token alone and forgets nothing. */
const ADDS = {
  recordImport: 'writes only an import\'s record in originals/, which the store that ran it adds to its listing (test/originalsImport.test.js); another tab that does not see it loses nothing',
};
const WRITES_NONE = {
  removeCollection: 'removes only a package under collections/',
  readCollection: 'reads outside projects/', writeCollection: 'writes only to collections/',
  freeStorage: 'removes only folders with no stemma.json, which no store holds',
  list: 'reads', storage: 'reads', digest: 'memory', readFiles: 'reads', exportZip: 'reads', exportFile: 'reads',
  compareSample: 'reads', ensureGlyphIds: 'memory', request: 'runs the others',
};

test('every store method that writes a project folder changes its token, makes the store forget it, or adds what it wrote to the listing', async () => {
  const methods = Object.keys(createProjectStore(createMemoryFS(), { locks: null })).filter((k) => typeof createProjectStore(createMemoryFS(), { locks: null })[k] === 'function');
  assert.deepEqual(methods.filter((m) => !(m in TOKEN) && !(m in FORGETS) && !(m in ADDS) && !(m in WRITES_NONE)), [], 'each method is classified');
  /** A store holding a saved project, whose next save would trust its memory; and that save. */
  const holder = async () => {
    const root = createMemoryFS();
    const a = createProjectStore(root, { remember: true, locks: null });
    const { projectId, root: dir } = await a.save({ font: createSampleFont() });
    const { font } = await a.load({ projectId });
    return { root, a, projectId, dir, font, next: () => a.save({ font }) };
  };
  // TOKEN, run by another store on the folder the first one holds.
  const other = (h) => createProjectStore(h.root, { remember: true, locks: null });
  const token = {
    save: async (h) => { await other(h).save({ font: wider((await other(h).load({ projectId: h.projectId })).font, 'n') }); },
    load: async (h) => {
      const b = other(h);
      const { font } = await b.load({ projectId: h.projectId });
      const rename = h.root.rename.bind(h.root);
      h.root.rename = () => new Promise(() => {}); // dies at its first rename, its journal ready
      b.save({ font: wider(font, 'n', 70) });
      await new Promise((r) => setTimeout(r, 20));
      h.root.rename = rename;
      assert.equal((await other(h).load({ projectId: h.projectId })).report.recovered, 'finished');
    },
    remove: async (h) => { await other(h).remove({ projectId: h.projectId }); },
    importFiles: async (h) => {
      // The folder picked again, cache/ and its token included, as a script could pass it.
      const files = (await other(h).readFiles({ projectId: h.projectId, prefix: '', bytes: true })).map(([p, d]) => [`${h.dir}/${p}`, d]);
      assert.ok(files.some(([p]) => p.endsWith('cache/saved.json')));
      await other(h).importFiles({ files });
    },
  };
  for (const [m, run] of Object.entries(token)) {
    const h = await holder();
    await run(h);
    const r = await h.next();
    assert.equal(r.listed, true, `${m}: the holder lists the folder`);
    assert.equal(width(await onDisk(h.root, h.projectId)), width(h.font), `${m}: and its model is what is on disk`);
  }
  // FORGETS, run by the store that holds the folder.
  const h = await holder();
  await h.a.syncLinked({ projectId: h.projectId, linkedFS: createMemoryFS() });
  assert.equal((await h.next()).listed, true, 'syncLinked: the store that ran it lists the folder');
});

test('a load that finished a batch left part way, or saw the token move while it read, remembers nothing (store.js load)', async () => {
  const root = createMemoryFS();
  const a = createProjectStore(root, { remember: true, locks: null });
  const { projectId } = await a.save({ font: createSampleFont() });
  const b = createProjectStore(root, { remember: true, locks: null });
  const { font } = await b.load({ projectId });
  const rename = root.rename.bind(root);
  // It dies after renaming its token, so the token this load reads before and after is the same one.
  let k = 0;
  root.rename = (x, y) => (k++ < 1 ? rename(x, y) : new Promise(() => {}));
  b.save({ font: wider(font, 'n', 70) });
  await new Promise((r) => setTimeout(r, 20));
  root.rename = rename;
  const opened = await a.load({ projectId });
  assert.equal(opened.report.recovered, 'finished');
  const r = await a.save({ font: opened.font });
  assert.deepEqual([r.full, r.listed], [true, true], 'a recovering load remembers nothing');
  // With no Web Locks, another save lands between the load's reads: the token moved, so nothing is remembered.
  const c = createProjectStore(root, { remember: true, locks: null });
  const theirs = (await c.load({ projectId })).font;
  const moving = hookedFS(root, LIGHT_N, () => c.save({ font: wider(theirs, 'o', 5) }));
  const d = createProjectStore(moving, { remember: true, locks: null });
  const mine = await d.load({ projectId });
  const r2 = await d.save({ font: mine.font });
  assert.deepEqual([r2.full, r2.listed], [true, true], 'a load that saw the token move remembers nothing');
});

test('a copy that fails part way is taken away under its own folder\'s lock (store.js copy)', async () => {
  const locks = sharedLocks();
  const root = createMemoryFS();
  const store = createProjectStore(root, { remember: true, locks });
  const { projectId } = await store.save({ font: createSampleFont() });
  const unheld = [];
  for (const m of ['rename', 'remove', 'removeTree']) {
    const f = root[m].bind(root);
    root[m] = (path, ...rest) => {
      const id = /^projects\/([^/]+)/.exec(path)?.[1];
      if (id && !locks.held.has(`stemma-store:${id}`)) unheld.push(`${m} ${path}`);
      return f(path, ...rest);
    };
  }
  const write = root.write.bind(root);
  let n = 0;
  root.write = (p, d) => (!p.includes(projectId) && p.startsWith('projects/') && ++n === 3 ? Promise.reject(new Error('disk full')) : write(p, d));
  await assert.rejects(store.copy({ projectId, familyName: 'Copy' }), /disk full/);
  root.write = write;
  assert.deepEqual((await root.list('projects')).filter((p) => !p.includes(projectId)), [], 'the half-made copy is gone');
  assert.deepEqual(unheld, [], 'and it was taken away under its lock');
});

test('a folder where two glyphs have one glyph id opens with two, says so, and keeps them from the next save on (#731)', async () => {
  const root = createMemoryFS();
  const font = createSampleFont();
  for (const g of Object.values(font.glyphs)) g.id = `01MADJC70GSD1TRYG0AA8X000${Object.keys(font.glyphs).indexOf(g.name)}`;
  // As a .glif copied in another editor: zz has n's lib, id and all.
  font.glyphs.zz = { ...structuredClone(font.glyphs.n), name: 'zz', unicodes: [] };
  const { projectId } = await createProjectStore(root, { locks: null }).save({ font });
  const ids = (/** @type {any} */ f) => Object.fromEntries(Object.values(f.glyphs).map((/** @type {any} */ g) => [g.name, g.id]));
  const p = page(root);
  const opened = await p.client.load({ projectId });
  const first = ids(opened.font);
  assert.equal(first.n, font.glyphs.n.id, 'the first in glyph order keeps it');
  assert.equal(new Set(Object.values(first)).size, 4);
  assert.match(opened.report.problems.map((/** @type {any} */ q) => q.problem).join('\n'), /^1 glyph had the Stemma glyph id of another glyph: zz had n's$/m);
  // An edit of another glyph: the save writes the new id too, though zz itself did not change.
  await p.client.save({ font: wider(opened.font, 'o') });
  const back = await createProjectStore(root, { locks: null }).load({ projectId });
  assert.deepEqual(ids(back.font), first, 'the folder holds the ids the page has');
  assert.deepEqual(back.report.problems.filter((/** @type {any} */ q) => /glyph id/.test(q.problem)), []);
});
