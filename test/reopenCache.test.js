// The reopen cache (src/store/reopenCache.js): a cache opens only as exactly the files its token stands
// for, whatever stopped part way, and an edit rewrites few parts.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createMemoryFS } from '../src/store/fs.js';
import { loadProject, saveProject, savedState, SAVE_TOKEN } from '../src/store/project.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { digestOf } from '../src/core/digest.js';
import { openReopenCache, reopenFS, reopenJob, removeReopenCache, reopenPrefixFits, REOPEN_DIR } from '../src/store/reopenCache.js';

const ROOT = 'F.stemma', PREFIX = 'F.stemma/sources', DIR = `${ROOT}/${REOPEN_DIR}`;
const bytesOf = (/** @type {string} */ s) => new TextEncoder().encode(s);

/** A seeded random number in [0, 1) (mulberry32). @param {number} seed */
const seeded = (seed) => () => {
  seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** A folder of `n` source files of 100 bytes, and what a store remembers of it at token t0; a part holds ten. @param {number} n */
function folder(n, partBytes = 1000) {
  const root = createMemoryFS();
  let ids = 0;
  const now = { token: 't0', prefix: PREFIX, listing: new Set(), disk: new Map(), record: { parts: /** @type {any[]} */ ([]) }, mint: () => `p${ids++}`, partBytes };
  const put = (/** @type {string} */ p, /** @type {Uint8Array} */ b) => { root.files.set(p, b); now.listing.add(p); now.disk.set(p, b); };
  const drop = (/** @type {string} */ p) => { root.files.delete(p); now.listing.delete(p); now.disk.delete(p); };
  for (let i = 0; i < n; i++) put(`${PREFIX}/g${String(i).padStart(3, '0')}.glif`, bytesOf(`${i}`.padEnd(100, '.')));
  root.files.set(`${ROOT}/stemma.json`, bytesOf('{}'));
  now.listing.add(`${ROOT}/stemma.json`);
  return { root, now, put, drop };
}

/** Run jobs until the cache is good; returns what each did. @param {any} fs @param {any} now */
async function round(fs, now) {
  const did = [];
  for (;;) {
    const r = await reopenJob(fs, ROOT, now);
    did.push(r);
    if (r === 'done' || r === 'gone') return did;
    assert.ok(did.length < 200, 'a round ends');
  }
}
const open = (/** @type {any} */ fs, /** @type {any} */ now) => openReopenCache(fs, ROOT, now);

/** What the cache opens as is the sources in the folder, byte for byte. @param {any} root @param {any} now */
async function isTheFolder(root, now) {
  const c = await open(root, now);
  assert.ok(c, 'the cache opens');
  const real = [...root.files.keys()].filter((p) => p.startsWith(`${PREFIX}/`)).sort();
  assert.deepEqual([...c.files.keys()].sort(), real);
  for (const p of real) assert.deepEqual([...c.files.get(p) ?? []], [...root.files.get(p)], p);
}

test('a round writes parts up to their size, then the index, and the cache opens as the folder', async () => {
  const { root, now } = folder(25);
  assert.deepEqual(await round(root, now), ['part', 'part', 'part', 'index', 'done']);
  assert.deepEqual(now.record.parts.map((p) => p.length), [1000, 1000, 500]);
  await isTheFolder(root, now);
  assert.deepEqual((await root.children(DIR)).length, 4, 'three parts and the index, no temp file');
  // What a stop part way left goes with the next index, and files listed in any order are kept in one.
  root.files.set(`${DIR}/orphan.part`, bytesOf('x'));
  root.files.set(`${DIR}/index.json.stemma-tmp`, bytesOf('{'));
  now.listing = new Set([...now.listing].reverse());
  now.record = { parts: [] };
  now.token = 't1';
  await round(root, now);
  assert.equal((await root.children(DIR)).length, 4);
  assert.deepEqual(now.record.parts.flatMap((p) => p.files.map((/** @type {any[]} */ f) => f[0])), [...now.listing].filter((p) => p.startsWith(`${PREFIX}/`)).reverse());
  // A file larger than a part has its own.
  const big = folder(2);
  big.put(`${PREFIX}/big.glif`, new Uint8Array(5000).fill(7));
  big.put(`${PREFIX}/empty.glif`, new Uint8Array(0));
  await round(big.root, big.now);
  await isTheFolder(big.root, big.now);
});

test('an edit rewrites one part; a deleted file leaves its part\'s list; a file not in memory is read', async () => {
  const { root, now, put, drop } = folder(60);
  await round(root, now);
  const before = new Set(now.record.parts.map((p) => p.id));
  put(`${PREFIX}/g015.glif`, bytesOf('edited'.padEnd(100, '!')));
  now.token = 't1';
  assert.equal(await open(root, now), null, 'another save\'s token: not used');
  assert.deepEqual(await round(root, now), ['part', 'index', 'done']);
  assert.equal(now.record.parts.filter((p) => !before.has(p.id)).length, 1);
  assert.equal((await root.children(DIR)).length, 7, 'six parts and the index: the part it replaced is gone');
  await isTheFolder(root, now);

  drop(`${PREFIX}/g030.glif`);
  now.token = 't2';
  await round(root, now);
  await isTheFolder(root, now);
  assert.ok(!new TextDecoder().decode(root.files.get(`${DIR}/index.json`)).includes('g030'));

  now.disk.delete(`${PREFIX}/g040.glif`);
  now.token = 't3';
  await round(root, now);
  await isTheFolder(root, now);
  assert.ok(now.disk.has(`${PREFIX}/g040.glif`));
  now.disk.delete(`${PREFIX}/g041.glif`);
  root.files.delete(`${PREFIX}/g041.glif`);
  now.token = 't4';
  assert.equal((await round(root, now)).at(-1), 'gone', 'a listed file that is not there: no index is written');
  assert.equal(await open(root, now), null);
});

test('parts under half full are joined, and a file off the listing is in no part though its bytes are remembered', async () => {
  const { root, now, put } = folder(3);
  await round(root, now);
  // 300 bytes and 300 join; 600 is over half of a part, so the next 300 stay beside it.
  for (const [t, name, parts] of /** @type {[string, string, number][]} */ ([['t1', 'h1', 1], ['t2', 'h2', 2]])) {
    put(`${PREFIX}/${name}.glif`, bytesOf(name.padEnd(300, '.')));
    now.token = t;
    await round(root, now);
    assert.equal(now.record.parts.length, parts, t);
    await isTheFolder(root, now);
  }
  root.files.delete(`${PREFIX}/h1.glif`);
  now.listing.delete(`${PREFIX}/h1.glif`);
  now.token = 't3';
  await round(root, now);
  await isTheFolder(root, now);
});

test('a save between two jobs is seen by the next: its edit, its deletion and its new file', async () => {
  for (let at = 1; at <= 4; at++) {
    const { root, now, put, drop } = folder(30);
    for (let i = 0; i < at; i++) await reopenJob(root, ROOT, now);
    put(`${PREFIX}/g003.glif`, bytesOf('edited'.padEnd(100, '!')));
    drop(`${PREFIX}/g012.glif`);
    put(`${PREFIX}/new.glif`, bytesOf('new'));
    now.token = 't1';
    await round(root, now);
    await isTheFolder(root, now);
  }
});

/** An index's own digest. @param {any} x */
const sealed = (x) => digestOf(bytesOf(JSON.stringify([x.token, x.prefix, x.parts])));

test('the cache is not used where anything about it is wrong', async () => {
  const good = folder(25);
  await round(good.root, good.now);
  const index = JSON.parse(new TextDecoder().decode(good.root.files.get(`${DIR}/index.json`)));
  const part = `${DIR}/${index.parts[1].id}.part`;
  /** @type {Record<string, (files: Map<string, Uint8Array>, x: any) => void>} */
  const harm = {
    'no index': (f) => f.delete(`${DIR}/index.json`),
    'two lengths that make up for each other': (f, x) => { x.parts[0].files[0][1]++; x.parts[0].files[1][1]--; x.sha256 = index.sha256; },
    'two paths the other way round': (f, x) => { const [a, b] = x.parts[0].files; [a[0], b[0]] = [b[0], a[0]]; x.sha256 = index.sha256; },
    'a torn index': (f) => f.set(`${DIR}/index.json`, /** @type {Uint8Array} */ (f.get(`${DIR}/index.json`)).slice(0, 80)),
    'another format': (f, x) => { x.format = 2; },
    'another token': (f, x) => { x.token = 't9'; },
    'another sources folder': (f, x) => { x.prefix = `${ROOT}/src`; for (const p of x.parts) for (const e of p.files) e[0] = e[0].replace('/sources/', '/src/'); },
    'a part gone': (f) => f.delete(part),
    'a short part': (f) => f.set(part, /** @type {Uint8Array} */ (f.get(part)).slice(0, 900)),
    'a changed part': (f) => { const b = /** @type {Uint8Array} */ (f.get(part)).slice(); b[5] ^= 1; f.set(part, b); },
    'lengths that do not add up': (f, x) => { x.parts[0].files[0][1]++; },
    'lengths that add up but not to the part': (f, x) => { x.parts[0].files[0][1]++; x.parts[0].length++; },
    'a file in two parts': (f, x) => { x.parts[1].files[0][0] = x.parts[0].files[0][0]; },
    'a file outside the sources': (f, x) => { x.parts[0].files[0][0] = `${ROOT}/stemma.json`; },
  };
  for (const [what, fn] of Object.entries(harm)) {
    const root = createMemoryFS([...good.root.files]);
    const x = structuredClone(index);
    delete x.sha256;
    fn(root.files, x);
    // Every other harm is to an index whose own digest is right, so it is the check of that harm that refuses it.
    x.sha256 ??= await sealed(x);
    if (JSON.stringify({ ...index, ...x }) !== JSON.stringify(index)) root.files.set(`${DIR}/index.json`, bytesOf(JSON.stringify(x)));
    assert.equal(await open(root, good.now), null, what);
  }
  assert.equal(await open(good.root, { ...good.now, token: null }), null, 'no token on disk');
  // A folder that cannot be cached is refused even by an index that names it.
  const inCache = createMemoryFS([...good.root.files]);
  const moved = JSON.parse(JSON.stringify(index).replaceAll(PREFIX, `${ROOT}/cache`));
  moved.sha256 = await sealed(moved);
  inCache.files.set(`${DIR}/index.json`, bytesOf(JSON.stringify(moved)));
  assert.equal(await open(inCache, { ...good.now, prefix: `${ROOT}/cache` }), null, 'sources in cache/');
  assert.equal(await reopenJob(good.root, ROOT, { ...good.now, prefix: ROOT }), 'gone');
  assert.equal(await reopenJob(good.root, ROOT, { ...good.now, token: '' }), 'gone');
  // A read that fails is a cache that is not used, never an open that fails.
  for (const bad of ['index.json', `${index.parts[1].id}.part`]) {
    const fs = createMemoryFS([...good.root.files]);
    assert.equal(await open({ ...fs, read: async (/** @type {string} */ p) => { if (p.endsWith(bad)) throw new Error('NotReadableError'); return fs.read(p); } }, good.now), null, bad);
  }
  assert.ok(await open(good.root, good.now));
  assert.deepEqual([['F', 'F/sources'], ['F', 'F'], ['F', 'src'], ['F', 'F/cache'], ['F', 'F/cache/x'], ['', 'sources'], ['', '']].map(([r, p]) => reopenPrefixFits(r, p)), [true, false, false, false, false, true, false]);
  await removeReopenCache(good.root, ROOT);
  assert.deepEqual(await good.root.list(`${ROOT}/cache`), []);
});

test('another store\'s good cache is kept; parts another store took away are written again', async () => {
  const { root, now } = folder(25);
  await round(root, now);
  const other = { ...now, record: { parts: [] } };
  assert.deepEqual(await round(root, other), ['done'], 'good for this token: nothing to do');
  root.files.delete(`${DIR}/${now.record.parts[0].id}.part`);
  assert.deepEqual(await round(root, now), ['part', 'index', 'done']);
  await isTheFolder(root, now);
});

test('bytes whose buffer was posted away are read again, before a part is written and after', async () => {
  const { root, now } = folder(25);
  const post = (/** @type {string} */ p) => { const b = now.disk.get(p); structuredClone(b.buffer, { transfer: [b.buffer] }); };
  for (const p of [...root.files.keys()].filter((x) => x.endsWith('g002.glif'))) now.disk.set(p, root.files.get(p)?.slice());
  post(`${PREFIX}/g002.glif`);
  await round(root, now);
  await isTheFolder(root, now);
  now.disk.set(`${PREFIX}/g012.glif`, root.files.get(`${PREFIX}/g012.glif`)?.slice());
  now.token = 't1';
  await round(root, now);
  post(`${PREFIX}/g012.glif`);
  now.token = 't2';
  assert.deepEqual(await round(root, now), ['part', 'index', 'done']);
  await isTheFolder(root, now);
});

test('a damaged part is built again by the next jobs, with no save between', async () => {
  const { root, now } = folder(25);
  await round(root, now);
  root.files.set(`${DIR}/${now.record.parts[1].id}.part`, new Uint8Array(1000));
  now.record = { parts: [] }; // the store that opens is another one
  assert.equal(await open(root, now), null);
  assert.equal((await round(root, now)).at(-1), 'done');
  await isTheFolder(root, now);
});

test('a job reads no more of the sources than its part needs', async () => {
  const { root, now } = folder(300);
  now.disk.clear();
  now.partBytes = 2000;
  let reads = 0;
  const fs = { ...root, read: async (/** @type {string} */ p) => { if (p.startsWith(PREFIX)) reads++; return root.read(p); } };
  assert.equal(await reopenJob(fs, ROOT, now), 'part');
  assert.ok(reads < 100, `${reads} of 300 files`);
  await round(fs, now);
  assert.equal(reads, 300, 'each file once');
  await isTheFolder(root, now);
});

test('an index that is no longer good frees its parts first, and a write that fails leaves no cache', async () => {
  const { root, now, put } = folder(30);
  await round(root, now);
  for (let i = 0; i < 30; i++) put(`${PREFIX}/g${String(i).padStart(3, '0')}.glif`, bytesOf(`new ${i}`.padEnd(100, '.')));
  now.token = 't1';
  assert.equal(await reopenJob(root, ROOT, now), 'part');
  assert.equal((await root.children(DIR)).length, 1, 'the new part alone: the three old ones are gone');
  for (const what of ['write', 'rename']) {
    await round(root, now);
    now.token = `t-${what}`;
    const full = { ...root, [what]: async () => { throw new Error('QuotaExceededError'); } };
    if (what === 'write') put(`${PREFIX}/g000.glif`, bytesOf('again'));
    await assert.rejects(reopenJob(full, ROOT, now), /QuotaExceededError/);
    assert.deepEqual(await root.list(`${ROOT}/cache`), [], what);
    now.record = { parts: [] };
  }
});

test('a record follows its sources folder, and a removal that stops part way leaves nothing to open', async () => {
  const { root, now } = folder(25);
  await round(root, now);
  const src = `${ROOT}/src`;
  for (const [p, b] of [...root.files]) if (p.startsWith(`${PREFIX}/`)) { const q = p.replace(PREFIX, src); root.files.set(q, b); now.listing.add(q); now.disk.set(q, b); }
  const moved = { ...now, prefix: src };
  assert.equal((await round(root, moved)).at(-1), 'done', 'the parts of the old folder are dropped from the record');
  assert.equal((await open(root, moved))?.files.size, 25);
  assert.equal(await open(root, now), null);
  assert.notDeepEqual(await round(root, now), ['done'], 'an index for another folder is not this one\'s');
  await isTheFolder(root, now);
  await assert.rejects(removeReopenCache({ ...root, removeTree: async () => { throw new Error('busy'); } }, ROOT), /busy/);
  assert.equal(await open(root, now), null);
});

test('edits, deaths and other stores in any order: the cache opens as the folder or not at all, and parts stay few', async () => {
  let opened = 0, refused = 0, deaths = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const random = seeded(seed);
    const { root, now, put, drop } = folder(40);
    let dieIn = Infinity;
    const fs = /** @type {any} */ ({ ...root });
    for (const m of ['write', 'remove', 'rename', 'read', 'children']) fs[m] = async (/** @type {any[]} */ ...a) => { if (--dieIn < 0) throw new Error('the tab was closed'); return /** @type {any} */ (root)[m](...a); };
    for (let step = 0; step < 40; step++) {
      const x = random();
      if (x < 0.12) {
        // A save: some files change, some go, some come, and the token with them.
        for (let k = 0; k < 1 + random() * 4; k++) {
          const p = `${PREFIX}/g${String(Math.floor(random() * 60)).padStart(3, '0')}.glif`;
          if (random() < 0.25) drop(p); else put(p, bytesOf('x'.repeat(1 + Math.floor(random() * 400))));
        }
        now.token = `t${seed}-${step}`;
      } else if (x < 0.16) now.record = { parts: [] }; // another store, or this one opened again
      else {
        dieIn = random() < 0.15 ? Math.floor(random() * 8) : Infinity;
        try { await reopenJob(fs, ROOT, now); } catch (err) { assert.match(/** @type {Error} */ (err).message, /tab was closed/); deaths++; now.record = { parts: [] }; }
        dieIn = Infinity;
      }
      if (await open(root, now)) { opened++; await isTheFolder(root, now); } else refused++;
    }
    await round(root, now);
    await isTheFolder(root, now);
    const total = [...now.disk.values()].reduce((n, b) => n + b.length, 0);
    const parts = JSON.parse(new TextDecoder().decode(root.files.get(`${DIR}/index.json`))).parts.length;
    assert.ok(parts <= 2 * Math.ceil(total / 1000) + 1, `${parts} parts for ${total} bytes`);
  }
  assert.ok(opened > 50 && refused > 50 && deaths > 50, JSON.stringify({ opened, refused, deaths }));
});

test('a project opened through the cache is the project opened from its files, and reads none of its sources', async () => {
  const root = createMemoryFS();
  const font = createSampleFont();
  const saved = await saveProject(root, font);
  const dir = saved.root, prefix = `${dir}/sources`;
  const all = await root.list();
  const now = { token: 't', prefix, listing: new Set(all), disk: new Map(), record: { parts: [] }, mint: () => `p${Math.random()}` };
  while (!['done', 'gone'].includes(await reopenJob(root, dir, now))) { /* to the end */ }
  const cache = await openReopenCache(root, dir, now);
  assert.ok(cache);
  /** @type {string[]} */
  const touched = [];
  const seenFS = /** @type {any} */ ({ ...root });
  for (const m of ['read', 'list', 'children']) seenFS[m] = async (/** @type {string} */ p = '') => { touched.push(`${m} ${p}`); return /** @type {any} */ (root)[m](p); };
  const through = reopenFS(seenFS, prefix, cache.files);
  const list = await through.list();
  assert.deepEqual(list, await root.list());
  for (const at of [prefix, dir, list.find((p) => p.endsWith('.glif')) ?? '', `${dir}/stemma.json`]) assert.deepEqual(await through.list(at), await root.list(at), at);
  touched.length = 0;
  assert.equal(await through.read(`${prefix}/not-there.glif`), null);
  assert.deepEqual(touched, [], 'a source the cache lacks is not there');
  const ids = () => { let i = 0; return () => `id${i++}`; };
  const a = await loadProject(through, { mint: ids() }), b = await loadProject(root, { mint: ids() });
  assert.deepEqual(a.font, b.font);
  assert.equal(JSON.stringify(a.font), JSON.stringify(b.font), 'in the same order');
  assert.deepEqual(touched.filter((t) => t.includes('/sources') || t.startsWith('list')), []);
});

test('a save after an open through the cache leaves every part but the one that held the edit', async () => {
  const root = createMemoryFS();
  const { root: dir } = await saveProject(root, createSampleFont(), { known: savedState() });
  const prefix = `${dir}/sources`;
  const token = async () => new TextDecoder().decode((await root.read(`${dir}/${SAVE_TOKEN}`)) ?? undefined);
  let ids = 0;
  const now = { token: await token(), prefix, listing: new Set(await root.list()), disk: new Map(), record: { parts: /** @type {any[]} */ ([]) }, mint: () => `p${ids++}`, partBytes: 1500 };
  const bring = async () => { const did = []; do did.push(await reopenJob(root, dir, now)); while (!['done', 'gone'].includes(did.at(-1) ?? '')); return did; };
  await bring();

  // Another tab opens the project through the cache, and saves one glyph wider.
  const cache = await openReopenCache(root, dir, now);
  assert.ok(cache && cache.parts.length > 4, `${cache?.parts.length} parts`);
  const known = savedState(), seen = new Map();
  const { font } = await loadProject(reopenFS(root, prefix, cache.files), { seen });
  Object.assign(known, { disk: seen, token: now.token });
  const g = font.glyphs.n, l = g.layers['m-light'];
  await saveProject(root, { ...font, glyphs: { ...font.glyphs, n: { ...g, layers: { ...g.layers, 'm-light': { ...l, width: l.width + 10 } } } } }, { known });
  Object.assign(now, { token: await token(), listing: known.listing, disk: known.disk, record: { parts: cache.parts } });
  assert.equal(await openReopenCache(root, dir, now), null, 'the save changed the token');
  const did = await bring();
  assert.ok(did.filter((x) => x === 'part').length <= 2, did.join());
  assert.ok(now.record.parts.filter((p) => cache.parts.includes(p)).length >= cache.parts.length - 2);
  const again = await openReopenCache(root, dir, now);
  for (const p of (await root.list()).filter((x) => x.startsWith(`${prefix}/`))) assert.deepEqual([...again?.files.get(p) ?? []], [...await root.read(p) ?? []], p);
});
