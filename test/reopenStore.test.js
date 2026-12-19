// The reopen cache wired into the store (src/store/reopenStore.js) and the worker's rounds
// (src/store/reopenRounds.js): an open reads the sources from it only when it is good, every other way of
// changing a project leaves it unused or gone, and writing it never keeps a request waiting for long.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createMemoryFS, eachFile } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { sourcesPrefix } from '../src/store/project.js';
import { reopenPrefixFits } from '../src/store/reopenCache.js';
import { createReopenRounds } from '../src/store/reopenRounds.js';
import { createSampleFont } from '../src/data/sampleFont.js';

/** Web Locks as the tabs of one origin share them, ifAvailable included; held names the ones taken now. */
function sharedLocks() {
  const tails = new Map();
  return {
    held: tails,
    request(/** @type {string} */ name, /** @type {any} */ opts, /** @type {any} */ cb) {
      if (typeof opts === 'function') { cb = opts; opts = {}; }
      if (opts.ifAvailable && tails.has(name)) return Promise.resolve().then(() => cb(null));
      const run = (tails.get(name) ?? Promise.resolve()).then(() => cb({ name }));
      const tail = run.catch(() => {}).then(() => { if (tails.get(name) === tail) tails.delete(name); });
      tails.set(name, tail);
      return run;
    },
  };
}

// Tests that take locks have a timeout: a lock asked for by its own holder would otherwise hang the run.
const CACHE = /\/cache\/reopen\//;
const SOURCE = /\/sources\//;
/** Every layer of one glyph wider by `by`. @param {any} font @param {string} name */
function wider(font, name, by = 10) {
  const g = font.glyphs[name];
  return { ...font, glyphs: { ...font.glyphs, [name]: { ...g, layers: Object.fromEntries(Object.entries(g.layers).map(([k, l]) => [k, { ...l, width: l.width + by }])) } } };
}
/** Write the cache to its end. @param {any} store */
async function bring(store) {
  const did = [];
  do did.push((await store.reopenWrite()).did); while (['part', 'index'].includes(did[did.length - 1]));
  return did;
}
/** How a store opens a project: what it answers, and the sources it read one by one. @param {any} root @param {any} locks @param {string} projectId @param {any} [opts] */
async function opened(root, locks, projectId, opts = {}) {
  /** @type {string[]} */
  const reads = [], lists = [];
  const fs = { ...root,
    read: (/** @type {string} */ p) => { if (SOURCE.test(p)) reads.push(p); return root.read(p); },
    list: (/** @type {string} */ p) => { lists.push(p); return root.list(p); },
    children: (/** @type {string} */ p) => { if (SOURCE.test(`${p}/`) && /\/sources(\/|$)/.test(p)) lists.push(p); return root.children(p); } };
  const store = createProjectStore(fs, { remember: true, locks, reopenFrom: 1, ...opts });
  const r = await store.load({ projectId });
  return { store, r, reads, lists };
}
/** The sources on disk are the font's: a full save of it writes and removes none. @param {any} root @param {any} font */
async function sourcesMatch(root, font) {
  const r = await createProjectStore(createMemoryFS([...root.files]), { locks: null }).save({ font });
  return [...r.written, ...r.removed].filter((f) => SOURCE.test(`/${f}`));
}
/** A saved project whose cache is written, the store that holds it, and the font. */
async function cached() {
  const root = createMemoryFS(), locks = sharedLocks();
  const store = createProjectStore(root, { remember: true, locks, reopenFrom: 1 });
  const { projectId, root: dir } = await store.save({ font: createSampleFont() });
  const { font } = await store.load({ projectId });
  const did = await bring(store);
  assert.deepEqual([did[0], did.slice(-2)], ['part', ['index', 'done']]);
  return { root, locks, store, projectId, dir, font, at: `projects/${projectId}/${dir}` };
}
const cacheFiles = (/** @type {any} */ root, at = 'projects/') => [...root.files.keys()].filter((p) => p.startsWith(at) && CACHE.test(p));

test('an open reads the sources from the cache, and is the open without it', async () => {
  const { root, locks, projectId, font } = await cached();
  const a = await opened(root, locks, projectId), b = await opened(root, locks, projectId, { reopenFrom: 1, locks: null });
  assert.deepEqual([a.r.fromCache, a.reads, a.lists], [true, [], []], 'no source read or listed');
  assert.deepEqual([b.r.fromCache, b.reads.length > 5], [false, true], 'without Web Locks the files are read');
  const { base: _a, fromCache: _x, ...one } = a.r, { base: _b, fromCache: _y, ...two } = b.r;
  assert.deepEqual(one, two);
  // Nothing in the answer is a view into a part: posting one would copy or take the whole part.
  const views = (/** @type {any} */ x, /** @type {Set<any>} */ seen = new Set()) => {
    if (!x || typeof x !== 'object' || seen.has(x)) return 0;
    seen.add(x);
    if (ArrayBuffer.isView(x)) return x.byteLength < x.buffer.byteLength ? 1 : 0;
    return (x instanceof Map ? [...x.keys(), ...x.values()] : Object.values(x)).reduce((/** @type {number} */ n, /** @type {any} */ v) => n + views(v, seen), 0);
  };
  assert.equal(views(a.r), 0);
  assert.deepEqual(await sourcesMatch(root, font), []);
  // The next save trusts what the cache gave, and the one after it opens as saved.
  const edited = wider(a.r.font, 'n');
  const without = await opened(createMemoryFS([...root.files]), sharedLocks(), projectId, { reopenFrom: 2000, locks: null });
  const s = await a.store.save({ font: edited }), plain = await without.store.save({ font: edited });
  assert.deepEqual([s.compared, s.listed, s.written.filter((p) => SOURCE.test(`/${p}`)).length], [plain.compared, false, Object.keys(edited.glyphs.n.layers).length]);
  assert.equal((await opened(root, locks, projectId)).r.fromCache, false, 'the save made it old');
  const did = await bring(a.store);
  assert.ok(did.includes('index'), did.join());
  const c = await opened(root, locks, projectId);
  assert.deepEqual([c.r.fromCache, await sourcesMatch(root, c.r.font), c.r.font.glyphs.n.layers['m-light'].width], [true, [], edited.glyphs.n.layers['m-light'].width]);
});

test('a project opened through the cache keeps its parts: a save that changes no source writes only the index', async () => {
  const { root, locks, projectId } = await cached();
  const { store, r } = await opened(root, locks, projectId);
  await store.save({ font: r.font, history: [{ why: 'A note', glyphs: [] }] });
  assert.deepEqual(await bring(store), ['index', 'done']);
});

test('a project whose sources are its own folder, or not named, has no cache', () => {
  for (const manifest of [{}, { sources: { designspace: 'F.designspace' } }]) assert.equal(reopenPrefixFits('F.stemma', sourcesPrefix('F.stemma', manifest)), false);
  assert.equal(reopenPrefixFits('F.stemma', sourcesPrefix('F.stemma', { sources: { designspace: 'sources/F.designspace' } })), true);
});

test('the cache is written only for a project large enough, held by a store that remembers and knows its files', async () => {
  const make = async (/** @type {any} */ opts) => {
    const root = createMemoryFS();
    const store = createProjectStore(root, { remember: true, locks: sharedLocks(), reopenFrom: 1, ...opts });
    const { projectId } = await store.save({ font: createSampleFont() });
    return { root, store, projectId };
  };
  for (const opts of [{ reopenFrom: 2000 }, { locks: null }, { remember: false }]) {
    const { root, store } = await make(opts);
    assert.deepEqual([await bring(store), cacheFiles(root)], [['off'], []], JSON.stringify(opts));
  }
  assert.deepEqual(await bring(createProjectStore(createMemoryFS(), { remember: true, locks: sharedLocks() })), ['off'], 'nothing is open');
  const n = await make({});
  const sources = [...n.root.files.keys()].filter((p) => SOURCE.test(p)).length;
  assert.equal((await bring((await make({ reopenFrom: sources })).store))[0], 'part', 'as many as asked for');
  assert.equal((await bring((await make({ reopenFrom: sources + 1 })).store))[0], 'off', 'one too few');
});

test('a piece is written only under the lock, at the token the store knows, with no batch left part way', { timeout: 60_000 }, async () => {
  const start = async () => {
    const h = await cached();
    const { font } = await h.store.load({ projectId: h.projectId });
    await h.store.save({ font: wider(font, 'n') });
    return h;
  };
  const busy = await start();
  let release = () => {};
  const other = busy.locks.request(`stemma-store:${busy.projectId}`, () => new Promise((r) => { release = () => r(null); }));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(await bring(busy.store), ['busy']);
  release(); await other; await new Promise((r) => setImmediate(r));
  assert.equal((await bring(busy.store)).at(-1), 'done');

  const saved = await start();
  const tab = createProjectStore(saved.root, { remember: true, locks: saved.locks, reopenFrom: 1 });
  await tab.save({ font: wider((await tab.load({ projectId: saved.projectId })).font, 'o') });
  assert.deepEqual(await bring(saved.store), ['off'], 'another tab saved');

  const part = await start();
  await part.root.write(`${part.at}/cache/journal.jsonl`, `${JSON.stringify({ begin: 1, files: [], remove: [] })}\n`);
  assert.deepEqual(await bring(part.store), ['off'], 'a batch was left part way');
  // And with that batch there, an open reads the files.
  const whole = await cached();
  await whole.root.write(`${whole.at}/cache/journal.jsonl`, `${JSON.stringify({ begin: 1, files: [], remove: [] })}\n`);
  assert.equal((await opened(whole.root, whole.locks, whole.projectId)).r.fromCache, false);
});

test('a write that fails takes the cache away and is not tried again until the next save', async () => {
  const { root, store, font, locks, projectId } = await cached();
  await store.save({ font: wider(font, 'n') });
  const write = root.write;
  let tries = 0;
  root.write = async (/** @type {string} */ p, /** @type {any} */ d) => { if (CACHE.test(p)) { tries++; throw new Error('no'); } return write.call(root, p, d); };
  assert.deepEqual([await bring(store), await bring(store), tries, cacheFiles(root)], [['failed'], ['off'], 1, []]);
  root.write = write;
  await store.save({ font: wider(font, 'o') });
  assert.equal((await bring(store)).at(-1), 'done');
  // A call that fails outside a write takes it away too.
  await store.save({ font: wider(font, 'v') });
  const remove = root.remove;
  root.remove = async (/** @type {string} */ p) => { if (CACHE.test(p)) { root.remove = remove; throw new Error('no'); } return remove.call(root, p); };
  assert.deepEqual([await bring(store), cacheFiles(root)], [['failed'], []]);
  await store.save({ font: wider(font, 'o') });
  assert.equal((await bring(store)).at(-1), 'done');
  assert.equal((await opened(root, locks, projectId)).r.fromCache, true);
});

test('deleting a project takes its cache first: stopped at any call, it opens from the files left or not at all', async () => {
  for (const permanently of [false, true]) {
    let ended = false;
    for (let dieAt = 1; !ended; dieAt++) {
      const { root, locks, projectId } = await cached();
      let calls = 0;
      const fs = { ...root };
      for (const m of /** @type {const} */ (['list', 'children', 'read', 'write', 'remove', 'removeTree', 'rename'])) fs[m] = async (/** @type {any[]} */ ...args) => { if (++calls >= dieAt) throw new Error('the tab was closed'); return /** @type {any} */ (root[m])(...args); };
      ended = await createProjectStore(fs, { remember: true, locks }).remove({ projectId, permanently }).then(() => true, () => false);
      const gone = [...root.files.keys()].filter((p) => p.startsWith(`projects/${projectId}/`));
      if (ended) assert.deepEqual(gone, []);
      assert.deepEqual([...root.files.keys()].filter((p) => p.startsWith('trash/') && CACHE.test(p)), [], 'the trash holds no cache');
      const sources = gone.filter((p) => SOURCE.test(p)).length, all = [...createMemoryFS([...(await cached()).root.files]).files.keys()].filter((p) => SOURCE.test(p)).length;
      if (sources < all) assert.deepEqual(cacheFiles(root).filter((p) => /index\.json$/.test(p)), [], `died at ${dieAt}: no index once a source has gone`);
      assert.ok(dieAt < 400);
    }
  }
});

test('a permanent deletion that stops after some files leaves no cache to open', async () => {
  const { root, locks, projectId } = await cached();
  const removeTree = root.removeTree;
  root.removeTree = async (/** @type {string} */ p) => {
    if (p !== `projects/${projectId}`) return removeTree.call(root, p);
    root.files.delete([...root.files.keys()].find((f) => /n\.glif$/.test(f)) ?? '');
    throw new Error('the tab was closed');
  };
  await assert.rejects(createProjectStore(root, { remember: true, locks }).remove({ projectId, permanently: true }), /closed/);
  root.removeTree = removeTree;
  assert.deepEqual([cacheFiles(root), [...root.files.keys()].filter((p) => p.endsWith('/cache/saved.json'))], [[], []], 'nor a token by which a tab would trust what it remembers');
  assert.equal((await opened(root, locks, projectId)).r.fromCache, false);
});

test('the cache stays out of everything that leaves the project, and an import never brings one in', async () => {
  const { root, locks, store, projectId, dir } = await cached();
  const { unzipTree } = await import('../src/store/zip.js');
  const zip = (await store.exportZip({ projectId })).bytes;
  assert.deepEqual([...(await unzipTree(zip)).keys()].filter((p) => CACHE.test(`/${p}`)), [], 'zip');
  const copy = await store.copy({ projectId, familyName: 'Copy' });
  assert.deepEqual(cacheFiles(root, `projects/${copy.projectId}/`), [], 'copy');
  const linkedFS = createMemoryFS();
  await store.syncLinked({ projectId, linkedFS });
  assert.ok(linkedFS.files.size > 5);
  assert.deepEqual([...linkedFS.files.keys()].filter((p) => CACHE.test(`/${p}`)), [], 'linked folder');
  const files = (await store.readFiles({ projectId, prefix: '', bytes: true })).map((/** @type {any[]} */ [p, d]) => [`${dir}/${p}`, d]);
  files.push([`${dir}/cache/reopen/index.json.stemma-tmp`, new Uint8Array(3)]);
  assert.ok(files.some(([p]) => CACHE.test(`/${p}`)));
  const there = createMemoryFS();
  const r = await createProjectStore(there, { remember: true, locks: sharedLocks() }).importFiles({ files });
  assert.deepEqual([cacheFiles(there), [...there.files.keys()].some((p) => p.startsWith(`projects/${r.projectId}/`))], [[], true], 'import');
  assert.equal((await opened(root, locks, projectId)).r.fromCache, true, 'and the project keeps its own');
});

/** An error as a full disk gives. */
const full = () => Object.assign(new Error('no room'), { name: 'QuotaExceededError' });

/** The project's cache written by a tab of its own: a store that ran out of room writes none. @param {any} h */
async function refill(h) {
  const w = createProjectStore(h.root, { remember: true, locks: h.locks, reopenFrom: 1 });
  await w.load({ projectId: h.projectId });
  assert.equal((await bring(w)).at(-1), 'done');
}

test('a save or an import that runs out of room takes the caches away and goes through; without one it fails as before', { timeout: 60_000 }, async () => {
  const h = await cached();
  // A second project in the same storage, with a cache of its own.
  const b = createProjectStore(h.root, { remember: true, locks: h.locks, reopenFrom: 1 });
  const second = await b.save({ font: createSampleFont() });
  await b.load({ projectId: second.projectId });
  await bring(b);
  const write = h.root.write;
  const limited = async (/** @type {string} */ p, /** @type {any} */ d) => { if (cacheFiles(h.root).length) throw full(); return write.call(h.root, p, d); };
  h.root.write = limited;
  const saved = wider(h.font, 'n');
  await h.store.save({ font: saved, history: [{ why: 'Wider', glyphs: ['n'] }] });
  assert.deepEqual([cacheFiles(h.root), await sourcesMatch(h.root, saved)], [[], []], 'both caches went');
  h.root.write = write;
  const lines = (/** @type {any} */ root) => new TextDecoder().decode(root.files.get(`${h.at}/history/index.jsonl`)).trim().split('\n').filter((/** @type {string} */ l) => l.includes('"Wider"')).length;
  assert.equal(lines(h.root), 1);

  // A batch that was ready when the room ran out holds its history lines: they are not added twice.
  await refill(h);
  const rename = h.root.rename;
  h.root.rename = async (/** @type {string} */ x, /** @type {string} */ y) => { if (cacheFiles(h.root).length && /n\.glif$/.test(y)) throw full(); return rename.call(h.root, x, y); };
  const twice = wider(saved, 'n');
  const words = { version: 1, words: [{ term: 'spur', count: 1, firstSeen: '2026-12-19', lastSeen: '2026-12-19' }] };
  await h.store.save({ font: twice, history: [{ why: 'Wider', glyphs: ['n'] }], unknownWords: words });
  h.root.rename = rename;
  assert.deepEqual([lines(h.root), await sourcesMatch(h.root, twice)], [2, []]);
  const queue = JSON.parse(new TextDecoder().decode(h.root.files.get(`${h.at}/vocab/unknown.json`)));
  assert.equal(queue.words.find((/** @type {any} */ w) => w.term === 'spur')?.count, 1, 'nor the words it counted');

  // An import, with the first project's cache in the way.
  await refill(h);
  h.root.write = limited;
  const apart = createProjectStore(createMemoryFS(), { locks: null });
  const zip = (await apart.exportZip({ projectId: (await apart.save({ font: createSampleFont() })).projectId })).bytes;
  const other = createProjectStore(h.root, { remember: true, locks: h.locks, deferCopy: true });
  await other.importZip({ bytes: zip.slice() });
  await other.settle();
  assert.deepEqual(cacheFiles(h.root), []);
  // No cache to take away: the error is the disk's.
  h.root.write = async () => { throw full(); };
  await assert.rejects(h.store.save({ font: wider(twice, 'o') }), /no room/);
  // And any other failure is not tried again.
  h.root.write = write;
  await h.store.save({ font: wider(twice, 'o') });
  await refill(h);
  let tries = 0;
  h.root.write = async (/** @type {string} */ p, /** @type {any} */ d) => { if (/journal/.test(p)) { tries++; throw new Error('broken'); } return write.call(h.root, p, d); };
  await assert.rejects(h.store.save({ font: wider(twice, 'v') }), /broken/);
  assert.deepEqual([tries, cacheFiles(h.root).length > 0], [1, true]);
});

test('a save out of room behind a batch another tab left ready finishes that batch and still writes its own history', { timeout: 60_000 }, async () => {
  const h = await cached();
  const other = createProjectStore(h.root, { remember: true, locks: h.locks });
  const { font } = await other.load({ projectId: h.projectId });
  const rename = h.root.rename;
  h.root.rename = async () => { throw new Error('the tab died'); };
  await assert.rejects(other.save({ font: wider(font, 'o'), history: [{ why: 'Theirs', glyphs: ['o'] }] }), /died/);
  h.root.rename = rename;
  const write = h.root.write;
  h.root.write = async (/** @type {string} */ p, /** @type {any} */ d) => { if (cacheFiles(h.root).length) throw full(); return write.call(h.root, p, d); };
  const mine = wider(h.font, 'n');
  await h.store.save({ font: mine, history: [{ why: 'Mine', glyphs: ['n'] }] });
  const log = new TextDecoder().decode(h.root.files.get(`${h.at}/history/index.jsonl`));
  assert.deepEqual([log.split('"Theirs"').length, log.split('"Mine"').length, await sourcesMatch(h.root, mine)], [2, 2, []]);
});

test('a write that fails ends every write under way before it is tried again (eachFile)', async () => {
  /** @type {number[]} */
  const started = [];
  let under = 0;
  const run = eachFile(Array.from({ length: 50 }, (_, i) => i), async (i) => {
    started.push(i); under++;
    await new Promise((r) => setTimeout(r, i === 1 ? 0 : 5));
    under--;
    if (i < 3) throw new Error(`item ${i}`);
  }, 4);
  await assert.rejects(run, /item 1/, 'the first failure is the one thrown');
  assert.deepEqual([started, under], [[0, 1, 2, 3], 0]);
  await new Promise((r) => setTimeout(r, 12));
  assert.equal(started.length, 4, 'nothing starts later');
});

test('a copy, and an import whose save was cut short, take the caches away when room runs out', { timeout: 60_000 }, async () => {
  const h = await cached();
  const write = h.root.write;
  const limited = async (/** @type {string} */ p, /** @type {any} */ d) => { if (cacheFiles(h.root).length) throw full(); return write.call(h.root, p, d); };
  h.root.write = limited;
  const copy = await h.store.copy({ projectId: h.projectId, familyName: 'Copy' });
  h.root.write = write;
  assert.deepEqual([cacheFiles(h.root), (await h.store.load({ projectId: copy.projectId })).font.familyName.length > 0], [[], true]);

  await refill(h);
  const apart = createMemoryFS(), there = createProjectStore(apart, { locks: null });
  const { projectId, root } = await there.save({ font: createSampleFont() });
  const rename = apart.rename;
  apart.rename = async () => { throw new Error('the tab died'); };
  await assert.rejects(there.save({ font: wider(createSampleFont(), 'n') }), /died/);
  apart.rename = rename;
  const at = `projects/${projectId}/`;
  const files = [...apart.files].map(([p, d]) => [p.slice(at.length), d]);
  assert.ok(files.some(([p]) => p === `${root}/cache/journal.jsonl`));
  h.root.write = limited;
  const r = await createProjectStore(h.root, { remember: true, locks: h.locks }).importFiles({ files });
  assert.deepEqual([r.report.recovered, cacheFiles(h.root)], ['finished', []]);
});

test('a store that ran out of room writes no cache until storage is freed', { timeout: 60_000 }, async () => {
  const h = await cached();
  const write = h.root.write;
  h.root.write = async (/** @type {string} */ p, /** @type {any} */ d) => { if (cacheFiles(h.root).length) throw full(); return write.call(h.root, p, d); };
  await h.store.save({ font: wider(h.font, 'n') });
  h.root.write = write;
  assert.deepEqual(await bring(h.store), ['off']);
  await h.store.save({ font: wider(h.font, 'o') });
  assert.deepEqual(await bring(h.store), ['off'], 'nor after a later save');
  await h.store.freeStorage();
  await h.store.save({ font: wider(h.font, 'v') });
  assert.equal((await bring(h.store)).at(-1), 'done');
  // The cache's own write filled the disk.
  await h.store.save({ font: wider(h.font, 'n') });
  h.root.write = async (/** @type {string} */ p, /** @type {any} */ d) => { if (CACHE.test(p)) throw full(); return write.call(h.root, p, d); };
  assert.deepEqual(await bring(h.store), ['failed']);
  h.root.write = write;
  await h.store.save({ font: wider(h.font, 'o') });
  assert.deepEqual(await bring(h.store), ['off']);
});

test('a save followed by a linked sync still gets its cache, and the next save compares every file', async () => {
  const { root, locks, store, font, projectId } = await cached();
  await store.save({ font: wider(font, 'n') });
  await store.syncLinked({ projectId, linkedFS: createMemoryFS() });
  assert.equal((await bring(store)).at(-1), 'done');
  assert.equal((await opened(root, locks, projectId)).r.fromCache, true);
  const saves = [await store.save({ font: wider(font, 'n') }), await store.save({ font: wider(font, 'n') })];
  assert.deepEqual(saves.map((s) => s.full), [true, false]);
});

test('a cache that cannot be read or removed stops no deletion, no freeing and no storage report', async () => {
  const h = await cached();
  const b = createProjectStore(h.root, { remember: true, locks: h.locks, reopenFrom: 1 });
  const second = await b.save({ font: createSampleFont() });
  await b.load({ projectId: second.projectId });
  await bring(b);
  const { read, remove } = h.root;
  const broken = (/** @type {string} */ p) => CACHE.test(p) && p.startsWith(h.at);
  h.root.read = async (/** @type {string} */ p) => { if (broken(p)) throw new Error('NotReadable'); return read.call(h.root, p); };
  h.root.remove = async (/** @type {string} */ p) => { if (broken(p)) throw new Error('in use'); return remove.call(h.root, p); };
  assert.ok((await h.store.storage()).reopenCaches > 1);
  assert.equal((await h.store.freeStorage()).reopenCaches, 1, 'the other project gives up its cache');
  await h.store.remove({ projectId: h.projectId, permanently: true });
  assert.deepEqual([...h.root.files.keys()].filter((p) => p.startsWith(`projects/${h.projectId}/`)), []);
});

test('storage says what the caches take, and freeing it clears them until the next save or open', { timeout: 60_000 }, async () => {
  const { root, locks, store, font, projectId } = await cached();
  const parts = cacheFiles(root).filter((p) => /\.part$/.test(p)).reduce((n, p) => n + root.files.get(p).length, 0);
  assert.equal((await store.storage()).reopenCaches, parts);
  // In use by another tab: kept.
  let release = () => {};
  const other = locks.request(`stemma-store:${projectId}`, () => new Promise((r) => { release = () => r(null); }));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([(await store.freeStorage()).reopenCaches, cacheFiles(root).length > 0], [0, true]);
  release(); await other; await new Promise((r) => setImmediate(r));
  assert.deepEqual([(await store.freeStorage()).reopenCaches, cacheFiles(root), (await store.storage()).reopenCaches], [1, [], 0]);
  assert.deepEqual(await bring(store), ['off'], 'the room stays free');
  // A part with no index, left by a tab that was closed, counts too.
  const at = [...root.files.keys()].find((p) => p.endsWith('/stemma.json'))?.replace('stemma.json', 'cache/reopen/x.part') ?? '';
  await root.write(at, 'part');
  assert.deepEqual([(await store.freeStorage()).reopenCaches, cacheFiles(root)], [1, []]);
  await store.save({ font: wider(font, 'n') });
  assert.equal((await bring(store)).at(-1), 'done');
});

test('while a failed import copy is unwritten, no cache is written and the copy is not tried again for it', async () => {
  const root = createMemoryFS(), locks = sharedLocks();
  const zip = await (async () => { const s = createProjectStore(createMemoryFS(), { locks: null }); const { projectId } = await s.save({ font: createSampleFont() }); return (await s.exportZip({ projectId })).bytes; })();
  const store = createProjectStore(root, { remember: true, locks, deferCopy: true, reopenFrom: 1 });
  const write = root.write;
  let tries = 0;
  root.write = async () => { tries++; throw new Error('no'); };
  await store.importZip({ bytes: zip });
  await store.settle().catch(() => {});
  const before = tries;
  assert.deepEqual([await store.request('reopenWrite'), tries], [{ did: 'off' }, before]);
  root.write = write;
});

/** Two tabs, caches written in turn, deaths at any file call: an open through the cache is the folder. */
test('saves, opens, cache writes and deaths in any order: what opens is what was saved', async () => {
  const seeded = (/** @type {number} */ seed) => () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let fromCache = 0, deaths = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const random = seeded(seed);
    const root = createMemoryFS(), locks = sharedLocks();
    const { projectId } = await createProjectStore(root, { locks: null }).save({ font: createSampleFont() });
    const tab = () => {
      const me = { left: Infinity };
      const fs = { ...root };
      for (const m of /** @type {const} */ (['list', 'children', 'read', 'write', 'remove', 'removeTree', 'rename'])) fs[m] = async (/** @type {any[]} */ ...args) => { if (--me.left < 0) throw new Error('the tab was closed'); return /** @type {any} */ (root[m])(...args); };
      return { me, store: createProjectStore(fs, { remember: true, locks, reopenFrom: 1 }), font: /** @type {any} */ (null) };
    };
    const tabs = [tab(), tab()];
    for (let i = 0; i < 40; i++) {
      const k = random() < 0.5 ? 0 : 1, t = tabs[k], x = random();
      if (random() < 0.12) t.me.left = Math.floor(random() * 40);
      try {
        if (!t.font || x < 0.25) {
          const r = await t.store.load({ projectId });
          t.font = r.font;
          if (r.fromCache) fromCache++;
          assert.deepEqual(await sourcesMatch(root, r.font), [], `seed ${seed}, step ${i}: the open is the folder`);
        } else if (x < 0.5) { t.font = wider(t.font, ['n', 'o', 'v'][Math.floor(random() * 3)]); await t.store.save({ font: t.font }); }
        else if (x < 0.95) await t.store.reopenWrite();
        else await t.store.freeStorage();
      } catch (err) {
        if (!/the tab was closed/.test(/** @type {Error} */ (err).message)) throw err;
        deaths++;
        tabs[k] = tab();
      }
      if (t.me.left < 0 && tabs[k] === t) { deaths++; tabs[k] = tab(); }
    }
  }
  assert.ok(fromCache > 10 && deaths > 10, `${fromCache} opens through the cache, ${deaths} deaths`);
});

/** The rounds on a clock of their own; jobs and requests run one at a time, as on the worker's queue. @param {(n: number, c: any) => string} says what each job did */
function clockwork(says) {
  let t = 0, n = 0;
  /** @type {{ at: number, fn: () => void }[]} */
  let timers = [];
  let queue = Promise.resolve();
  /** @type {string[]} what ran, and when */
  const ran = [];
  const enqueue = (/** @type {() => Promise<void> | void} */ job) => { queue = queue.then(job); };
  const rounds = createReopenRounds({
    step: async () => { ran.push(`job ${t}`); assert.ok(n < 100, 'the round goes on for ever'); return says(n++, c); },
    enqueue,
    now: () => t,
    later: (fn, ms) => { const x = { at: t + ms, fn }; timers.push(x); return x; },
    cancel: (x) => { timers = timers.filter((y) => y !== x); },
  });
  const settle = async () => { for (let q = null; q !== queue;) { q = queue; await q; } };
  const c = {
    ran, rounds,
    async to(/** @type {number} */ until) {
      for (;;) {
        await settle();
        const next = timers.filter((x) => x.at <= until).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        timers = timers.filter((x) => x !== next);
        t = next.at;
        next.fn();
      }
      t = until;
    },
    /** A request, as the worker runs it. @param {string} method */
    ask(method) { rounds.arrived(); enqueue(() => { ran.push(`${method} ${t}`); rounds.answered(method); }); },
  };
  return c;
}
const jobs = (/** @type {string[]} */ ran) => ran.filter((x) => x.startsWith('job')).map((x) => Number(x.slice(4)));

test('rounds: after a save and two quiet seconds, all of it; nothing after a request that changes nothing', async () => {
  const c = clockwork((n) => (n < 3 ? 'part' : n === 3 ? 'index' : 'done'));
  c.ask('list');
  await c.to(60000);
  assert.deepEqual(jobs(c.ran), []);
  c.ask('save');
  await c.to(200000);
  assert.deepEqual(jobs(c.ran), [62000, 62000, 62000, 62000, 62000], 'one round, and then it rests');
});

test('rounds: requests every second do not put it off past half a minute', async () => {
  const c = clockwork((n) => (n < 2 ? 'part' : 'done'));
  for (let s = 0; s < 40; s++) { c.ask('save'); await c.to((s + 1) * 1000); }
  assert.equal(jobs(c.ran)[0], 30000);
});

test('rounds: a request that comes during a round runs after the job at hand, and the round goes on once it is quiet', async () => {
  const c = clockwork((n, at) => { if (n === 1) at.ask('list'); return n < 4 ? 'part' : 'done'; });
  c.ask('load');
  await c.to(60000);
  assert.deepEqual(c.ran, ['load 0', 'job 2000', 'job 2000', 'list 2000', 'job 4000', 'job 4000', 'job 4000']);
});

test('rounds: a hidden page has it written at once, behind what was asked before', async () => {
  const c = clockwork(() => 'done');
  c.rounds.begin();
  await c.to(1);
  assert.deepEqual(c.ran, [], 'nothing to write yet');
  c.ask('save');
  await c.to(100);
  c.ask('list');
  c.rounds.begin();
  c.rounds.begin();
  await c.to(60000);
  assert.deepEqual(c.ran, ['save 1', 'list 100', 'job 100']);
});

test('rounds: a folder in use is asked for again, and a step that throws ends the round', async () => {
  const c = clockwork((n) => (n === 0 ? 'busy' : 'done'));
  c.ask('save');
  await c.to(60000);
  assert.deepEqual(jobs(c.ran), [2000, 4000]);
  const d = clockwork(() => { throw new Error('x'); });
  d.ask('save');
  await d.to(100000);
  assert.deepEqual(jobs(d.ran), [2000]);
});
