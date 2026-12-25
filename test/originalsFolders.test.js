// originals/ in a project's copies (src/store/originalsJoin.js, docs/design/originals.md, "The folder"): what a sync reads
// and gives each side, a folder that lost it, and a file that has its name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSampleFont } from '../src/data/sampleFont.js';
import { hashBytes } from '../src/formats/filePaths.js';
import { createMemoryFS } from '../src/store/fs.js';
import { joinOriginals, originalsIn } from '../src/store/originalsJoin.js';
import { saveProject } from '../src/store/project.js';
import { createProjectStore } from '../src/store/store.js';
import { syncToLinked } from '../src/store/storeLinked.js';
import { unzipTree, zipTree } from '../src/store/zip.js';
import { useSurface } from '../src/surfaces/index.js';
import { createNodeFS, openHost } from '../bin/host.mjs';
import { setup } from './support/files.js';

const ROOT = 'StemmaTest.stemma', GLYPHS = 'sources/StemmaTest-Light.ufo/glyphs/', N = `${GLYPHS}n.glif`, O = `${GLYPHS}o.glif`;
const enc = (/** @type {string} */ t) => new TextEncoder().encode(t), dec = (/** @type {any} */ d) => new TextDecoder().decode(d);
const sha = (/** @type {any} */ d) => createHash('sha256').update(d).digest('hex');
const isKept = (/** @type {string} */ p) => /originals\/[0-9a-f]{64}/.test(p);
/** @typedef {[string, Uint8Array][]} Tree */

/** The sample project as a folder on disk has it, with a comment in some glyph files, which a save loses. @returns {Promise<Tree>} */
async function folder(marked = ['n'], /** @type {Tree} */ more = []) {
  const fs = createMemoryFS();
  await saveProject(fs, createSampleFont());
  const own = [...fs.files].filter(([p]) => !p.includes('/cache/')).map(([p, d]) => /** @type {[string, Uint8Array]} */ ([p.slice(ROOT.length + 1), marked.some((g) => p.endsWith(`Light.ufo/glyphs/${g}.glif`)) ? enc(dec(d).replace('<outline>', '<!-- mine --><outline>')) : d]));
  return [...own, ...more];
}
/** What a tree has in originals/, by name. @param {Iterable<[string, Uint8Array]>} tree */
const originals = (tree, start = 'originals/') => new Map([...tree].filter(([p]) => p.startsWith(start)).map(([p, d]) => [p.slice(start.length), dec(d)]).sort(([a], [b]) => (a < b ? -1 : 1)));
const SOME = 3; // .gitignore, one record, one kept file

/** The app on a linked folder in memory. @param {Tree} files */
async function app(files, rootFS = createMemoryFS()) {
  const s = setup({ rootFS }), disk = createMemoryFS(files), { syncLinked } = s.store;
  s.store.syncLinked = (/** @type {any} */ a) => syncLinked({ projectId: a.projectId, linkedFS: disk });
  const open = () => s.files.openFiles({ files: [...disk.files], handle: { name: 'F' }, name: 'F', discard: true });
  const opened = await open(), id = opened.projectId;
  const width = async (/** @type {number} */ w) => { await s.run(`edit setWidth width=${w} -- Wider`); return s.run('save'); };
  return { ...s, disk, open, opened, width, stored: () => originals(rootFS.files, `projects/${id}/${ROOT}/originals/`) };
}
const empty = (/** @type {any} */ disk) => { for (const p of [...disk.files.keys()]) if (p.startsWith('originals/')) disk.files.delete(p); };

/** The binary on a folder on disk. @param {any} t @param {Tree} files */
async function binary(t, files) {
  const dir = await mkdtemp(join(tmpdir(), 'stemma-folders-')), at = join(dir, ROOT), to = createNodeFS(at);
  t.after(async () => { useSurface('node'); await rm(dir, { recursive: true, force: true }); });
  for (const [p, d] of files) await to.write(p, d);
  const host = await openHost({ folder: at, caller: 'shell' });
  const width = async (/** @type {number} */ w) => { await host.run(`edit setWidth width=${w} -- Wider`); return host.run('save'); };
  const there = async () => new Map((await Promise.all((await readdir(join(at, 'originals')).catch(() => [])).map(async (n) => /** @type {[string, string]} */ ([n, await readFile(join(at, 'originals', n), 'utf8')])))).sort(([a], [b]) => (a < b ? -1 : 1)));
  return { host, at, width, there, text: (/** @type {string} */ p) => readFile(join(at, p), 'utf8') };
}
/** Each kept file an fs is asked for. @param {any} fs */
function reads(fs) {
  /** @type {string[]} */
  const seen = [], { read } = fs;
  fs.read = async (/** @type {string} */ p) => { if (isKept(p)) seen.push(p); return read.call(fs, p); };
  return seen;
}

test('a sync reads no kept file twice, in the app and in the binary, until its stamp is another, a sync stopped or the folder is opened again', async (t) => {
  const s = await app(await folder(['n', 'o']));
  await s.width(640);
  const kept = [...s.disk.files.keys()].filter(isKept);
  assert.equal(kept.length, 2);
  const there = reads(s.disk), here = reads(s.rootFS);
  await s.width(641);
  assert.deepEqual([there, here], [[], []]);
  // The same bytes put there again, as git or a cloud folder does, and other bytes of the same length: one is read, the other is mended.
  const whole = /** @type {Uint8Array} */ (s.disk.files.get(kept[0]));
  s.disk.files.set(kept[0], whole.slice());
  await s.width(642);
  assert.deepEqual([there.splice(0), here], [[kept[0]], []]);
  s.disk.files.set(kept[0], whole.slice().fill(32));
  await s.width(643);
  assert.equal(sha(s.disk.files.get(kept[0])), sha(whole));
  here.length = there.length = 0;
  // A sync that stops notes nothing: what it had found is looked at again.
  s.disk.files.set(kept[1], /** @type {Uint8Array} */ (s.disk.files.get(kept[1])).slice());
  const { write } = s.disk;
  s.disk.write = async () => { throw new Error('stopped'); };
  await assert.rejects(s.width(644), /stopped/);
  s.disk.write = write;
  await s.run('save');
  assert.deepEqual(there.splice(0), [kept[1], kept[1]]);
  await s.open();
  there.length = 0;
  await s.width(645);
  assert.deepEqual([...there].sort(), kept.sort());

  const b = await binary(t, await folder(['n', 'o']));
  const seen = reads(/** @type {any} */ (b.host.files.linked).handle);
  await b.width(640);
  await b.width(641); // the first after the write reads each once
  assert.equal(seen.splice(0).length, 2);
  await b.width(642);
  assert.deepEqual(seen, []);
  const [name, text] = [...await b.there()].find(([n]) => isKept(`originals/${n}`)) ?? ['', ''];
  await writeFile(join(b.at, 'originals', name), text.replace(/./g, ' '));
  await b.width(643);
  assert.equal((await b.there()).get(name), text);
});

test('a kept file is read, whatever is noted of it, when the bytes it is of are about to be replaced, and mended first', async () => {
  const files = await folder(), whole = /** @type {Uint8Array} */ (new Map(files).get(N)), name = `originals/${sha(whole)}.glif`;
  const s = await app(files);
  await s.width(640);
  const fs = createMemoryFS([...s.rootFS.files].filter(([p]) => p.startsWith('projects/')).map(([p, d]) => [p.split('/').slice(2).join('/'), d]));
  for (const inStore of [false, true]) {
    await syncToLinked(fs, s.disk);
    // The source is as it was, by a checkout say, and the kept file changed under the same stamp.
    s.disk.files.set(N, whole);
    const state = JSON.parse(dec(fs.files.get(`${ROOT}/cache/linked.json`)));
    fs.files.set(`${ROOT}/cache/linked.json`, enc(JSON.stringify({ ...state, [N]: hashBytes(whole) })));
    /** @type {Uint8Array} */ (s.disk.files.get(name)).fill(32);
    if (inStore) fs.files.set(`${ROOT}/${name}`, enc('a part'));
    const { written } = await syncToLinked(fs, s.disk);
    assert.ok(written.indexOf(name) >= 0 && written.indexOf(name) < written.indexOf(N));
    assert.equal(sha(s.disk.files.get(name)), sha(whole));
    assert.match(dec(s.disk.files.get(N)), /width="640"/);
  }
});

const ULID = (/** @type {number} */ n) => `01KC6YT7AG${String(n).padStart(16, '0')}`;
const bytesOf = (/** @type {string} */ t) => /** @type {[string, string]} */ ([`${sha(t)}.glif`, t]);
const record = (/** @type {number} */ n, /** @type {string[]} */ of, settled = /** @type {any[]} */ ([]), more = {}) => /** @type {[string, string]} */ ([`${ULID(n)}.json`, `${JSON.stringify({ version: 1, id: ULID(n), t: '2026-12-23T00:00:00Z', files: of.map((t) => ({ file: `${t}.glif`, sha256: sha(t), kept: true, lost: null })), places: [], settled, ...more }, null, 1)}\n`]);
const at = (/** @type {string} */ id, /** @type {number} */ day, settled = true) => ({ id, t: `2026-12-${day}T00:00:00Z`, settled });
const list = (/** @type {number[]} */ ...ids) => /** @type {[string, string]} */ (['emptied.json', `${JSON.stringify({ version: 1, ids: ids.map(ULID) })}\n`]);
const GIT = /** @type {[string, string]} */ (['.gitignore', '*\n']);

/** @type {[string, [string, string][], [string, string][], (o: Map<string, string>, other: Map<string, string>) => void][]} */
const PAIRS = [
  ['one side has nothing', [GIT, bytesOf('a'), record(1, ['a'])], [], (o) => assert.deepEqual([...o.keys()].sort(), [GIT[0], bytesOf('a')[0], record(1, [])[0]].sort())],
  ['each has a record and a file of its own', [GIT, bytesOf('a'), record(1, ['a'])], [GIT, bytesOf('b'), record(2, ['b'])], (o) => assert.equal(o.size, 5)],
  ['a settle on each side, and for one id the later one', [GIT, bytesOf('a'), record(1, ['a'], [at('x1', 20), at('x2', 22, false)])], [GIT, bytesOf('a'), record(1, ['a'], [at('x2', 21), at('x3', 21), at('x1', 23, false)])],
    (o) => assert.deepEqual(Object.fromEntries(JSON.parse(/** @type {string} */ (o.get(`${ULID(1)}.json`))).settled.map((/** @type {any} */ s) => [s.id, s.settled])), { x1: false, x2: false, x3: true })],
  ['two records of one name that say different things: both, and each keeps its settles', [GIT, bytesOf('a'), record(1, ['a'], [at('x1', 20)])], [GIT, bytesOf('b'), record(1, ['b'], [at('x2', 20)])], (o) => {
    const both = [...o].filter(([n]) => /^[0-9A-Z]{26}\.json$/.test(n)).map(([n, t]) => { const r = JSON.parse(t); assert.equal(n, `${r.id}.json`); return [r.files[0].file, r.settled[0].id]; });
    assert.deepEqual([both.sort(), o.size], [[['a.glif', 'x1'], ['b.glif', 'x2']], 5]);
  }],
  ['a record that a stop left in part', [GIT, bytesOf('a'), record(1, ['a'])], [GIT, bytesOf('a'), [record(1, [])[0], record(1, ['a'])[1].slice(0, 90)]], (o) => assert.equal(o.get(`${ULID(1)}.json`), record(1, ['a'])[1])],
  ['a kept file that is a part on one side', [GIT, bytesOf('abcdef'), record(1, ['abcdef'])], [GIT, [bytesOf('abcdef')[0], 'abc'], record(1, ['abcdef'])], (o) => assert.equal(o.get(bytesOf('abcdef')[0]), 'abcdef')],
  ['a kept file that no side has whole stays where it is, and goes nowhere', [GIT, [bytesOf('abcdef')[0], 'abc']], [GIT], (o, other) => assert.deepEqual([o.get(bytesOf('abcdef')[0]), other.has(bytesOf('abcdef')[0])], ['abc', false])],
  ['a kept file no record names', [GIT, bytesOf('a')], [], (o) => assert.equal(o.get(bytesOf('a')[0]), 'a')],
  ['what one side emptied is not brought back there, except a file that a record left still names', [GIT, bytesOf('a'), bytesOf('b'), record(1, ['a', 'b']), record(2, ['b'])], [GIT, list(1)],
    (o, other) => { assert.ok(!other.has(`${ULID(1)}.json`) && !other.has(bytesOf('a')[0]) && other.has(bytesOf('b')[0]) && other.has(`${ULID(2)}.json`)); assert.ok(o.has('emptied.json') && o.has(bytesOf('a')[0])); }],
  ['a record with words after it that somebody wrote: both', [GIT, bytesOf('a'), record(1, ['a'])], [GIT, bytesOf('a'), [record(1, [])[0], `${record(1, ['a'])[1]}mine`]], (o) => {
    assert.deepEqual([o.get(`${ULID(1)}.json`), o.size, [...o.values()].includes(`${record(1, ['a'])[1]}mine`)], [record(1, ['a'])[1], 4, true]);
  }],
  ['a list on each side', [GIT, list(1)], [GIT, list(2)], (o) => assert.deepEqual(JSON.parse(/** @type {string} */ (o.get('emptied.json'))).ids, [ULID(1), ULID(2)])],
];
const side = (/** @type {[string, string][]} */ files) => createMemoryFS(files.map(([n, t]) => [`originals/${n}`, t]));
const joined = async (/** @type {any} */ a, /** @type {any} */ b) => joinOriginals([await originalsIn(a, ''), await originalsIn(b, '')]);
const differ = (/** @type {[string, string][]} */ files) => files.some(([n, t]) => n === 'emptied.json' || (n === bytesOf('abcdef')[0] && t === 'abc' && files.length === 2));

test('two copies joined, either way round: each has all that both had, once more writes nothing, and a stop at any write loses nothing', async () => {
  for (const [what, one, two, check] of PAIRS) for (const [x, y] of [[one, two], [two, one]]) {
    const a = side(x), b = side(y);
    await joined(a, b);
    const [oa, ob] = [originals(a.files), originals(b.files)];
    if (x === one) check(oa, ob); else check(ob, oa);
    if (!differ(one) && !differ(two)) assert.deepEqual(oa, ob, what);
    // What was there and is not a part of what is there now is there still, under its name or another.
    for (const [n, t] of [...x, ...y]) if (/^[0-9a-f]{64}/.test(n) && sha(t) === n.slice(0, 64)) assert.ok(oa.get(n) === t || ob.get(n) === t, `${what}: ${n}`);
    const again = await joined(a, b);
    assert.deepEqual([...again.written, ...again.wrote], [], `${what}: a second time`);

    for (let stop = 0, done = false; !done; stop++) {
      const c = side(x), d = side(y);
      let left = stop;
      for (const fs of [c, d]) { const { write } = fs; fs.write = async (p, data) => { if (left-- <= 0) throw new Error('stopped'); return write(p, data); }; }
      done = await joined(c, d).then(() => true, () => false);
      for (const [fs, was] of /** @type {const} */ ([[c, x], [d, y]])) {
        const now = originals(fs.files);
        for (const [n] of was) assert.ok(now.has(n), `${what}: ${n} after ${stop} writes`);
        for (const [n, t] of now) if (/^[0-9A-Z]{26}\.json$/.test(n) && t !== new Map(was).get(n) && !t.endsWith('mine')) for (const f of JSON.parse(t).files) assert.equal(sha(now.get(`${f.sha256}.glif`) ?? ''), f.sha256, `${what}: ${n} without its file after ${stop} writes`);
      }
      left = Infinity;
      await joined(c, d);
      assert.deepEqual([originals(c.files), originals(d.files)], [oa, ob], `${what}: the next one after ${stop} writes`);
    }
  }
});

test('a list of emptied records: the ids that can be read count, and what else it says stays', async () => {
  const A = [GIT, bytesOf('a'), record(1, ['a']), bytesOf('b'), record(2, ['b'])], other = [GIT, list(2)];
  const text = (/** @type {any} */ v) => (typeof v === 'string' ? v : JSON.stringify(v));
  /** @type {[string, any, string[], string | null][]} what, the list, the records not brought back beside it, and the text after a join with a side that emptied record 2, or null for as it was */
  const LISTS = [
    ['an id that is no text', { version: 1, ids: [ULID(1), 5] }, [ULID(1)], `{"version":1,"ids":["${ULID(1)}","${ULID(2)}",5]}\n`],
    ['words of somebody', { version: 1, why: 'mine', ids: [ULID(1)] }, [ULID(1)], `{"version":1,"why":"mine","ids":["${ULID(1)}","${ULID(2)}"]}\n`],
    ['a later version', { version: 2, ids: [ULID(1)], by: 'x' }, [ULID(1)], null],
    ['another shape', { ids: 'x' }, [], null],
    ['no JSON', 'my words', [], null],
    ['a part', list(1, 3)[1].slice(0, 40), [], list(2)[1]],
  ];
  for (const [what, value, gone, after] of LISTS) {
    const L = /** @type {[string, string]} */ (['emptied.json', text(value)]);
    for (const swap of [false, true]) {
      const a = side(A), b = side([GIT, L]);
      await (swap ? joined(b, a) : joined(a, b));
      const o = originals(b.files);
      assert.deepEqual([1, 2].filter((n) => !o.has(`${ULID(n)}.json`)).map(ULID), gone, what);
      assert.equal(o.get('emptied.json'), L[1], what);
      if (gone.length) assert.equal(originals(a.files).get('emptied.json'), what === 'a later version' ? L[1] : list(1)[1], what);
      const again = await joined(a, b);
      assert.deepEqual([...again.written, ...again.wrote], [], what);
      const c = side([GIT, L]), d = side(other);
      await (swap ? joined(d, c) : joined(c, d));
      assert.equal(originals(c.files).get('emptied.json'), after ?? L[1], what);
      const twice = await joined(c, d);
      assert.deepEqual([...twice.written, ...twice.wrote], [], what);
    }
  }
  // One that cannot be read is not taken for one that is not there.
  const a = side([GIT, list(1)]), b = side(other), { read } = b;
  b.read = async (p) => { if (p.endsWith('emptied.json')) throw new Error('EACCES'); return read(p); };
  await joined(a, b);
  assert.equal(originals(b.files).get('emptied.json'), list(2)[1]);
});

test('a save honours the same ids of a list as a join does', async () => {
  const s = await app(await folder());
  await s.width(640);
  const start = [...s.rootFS.files.keys()].find((p) => /originals\/[0-9A-Z]{26}\.json$/.test(p)) ?? '', id = start.slice(-31, -5);
  for (const fs of [s.disk, s.rootFS]) { const dir = fs === s.disk ? 'originals/' : start.slice(0, -31); fs.files.set(`${dir}emptied.json`, enc(JSON.stringify({ version: 1, ids: [id, 5] }))); }
  s.disk.files.delete(`originals/${id}.json`);
  await s.width(641);
  assert.equal(s.disk.files.has(`originals/${id}.json`), false);
});

test('a copy whose name is taken by a file is not written to, and a kept file that is whole nowhere is noted by none', async () => {
  const [name, text] = bytesOf('a');
  for (const taken of ['originals', 'Originals']) {
    const a = side([GIT, [name, text], record(1, ['a'])]), b = createMemoryFS([[taken, 'mine']]);
    await joined(a, b);
    assert.deepEqual([...b.files.keys()], [taken]);
    await joinOriginals([await originalsIn(b, ''), await originalsIn(a, '')]);
    assert.deepEqual([...b.files.keys()], [taken]);
  }
  const fs = createMemoryFS([['stemma.json', '{}']]), disk = side([GIT, [name, 'other']]);
  for (let i = 0; i < 2; i++) {
    const seen = reads(disk);
    assert.deepEqual((await syncToLinked(fs, disk)).spoiled, [`originals/${name}`]);
    assert.ok(seen.length, 'looked at by each sync');
    assert.equal(JSON.parse(dec(fs.files.get('cache/linked.json')))[`originals/${name}`], '');
  }
});

test('a kept file somebody changed there is said to be written again, and a part of one is not', async () => {
  for (const [there, said] of [['other words', 1], ['abc', 0], ['', 0]]) {
    const [name, text] = bytesOf('abcdef'), a = side([GIT, [name, text]]), b = side([GIT, [name, /** @type {string} */ (there)]]);
    const { restored } = await joined(a, b);
    assert.deepEqual([restored.length, dec(b.files.get(`originals/${name}`))], [said, text]);
  }
});

test('a kept file changed there and put back by a quiet save is said by the next one; one that is whole nowhere is said once by each run', async (t) => {
  const b = await binary(t, await folder());
  await b.width(640);
  const [name, text] = [...await b.there()].find(([n]) => isKept(`originals/${n}`)) ?? ['', ''], at = join(b.at, 'originals', name);
  await writeFile(at, 'my words');
  await b.host.run('edit setWidth width=641 -- Wider');
  assert.doesNotMatch(JSON.stringify(await b.host.run('checkpoint save "A"')), /had been changed/);
  assert.equal(await readFile(at, 'utf8'), text);
  assert.match((await b.host.run('save')).notice, /^1 file in originals\/ had been changed in the folder and is there again as before\.$/);
  assert.equal((await b.host.run('save')).notice, undefined);

  await writeFile(at, 'my words');
  for (const said of [true, true]) {
    const next = await openHost({ folder: b.at, caller: 'shell' });
    assert.equal(/^1 file in originals\/ is not as kept there, and no whole copy is left to put back\.$/.test((await next.run('save')).notice), said);
    assert.equal((await next.run('save')).notice, undefined);
    assert.equal(await readFile(at, 'utf8'), 'my words');
  }
});

test('a file that somebody saves while a sync compares the others is not written over or removed', async () => {
  const fs = createMemoryFS([['stemma.json', '{}'], ['a.txt', '1'], ['b.txt', '1']]), disk = createMemoryFS();
  await syncToLinked(fs, disk);
  fs.files.set('a.txt', enc('2'));
  fs.files.delete('b.txt');
  const { list } = disk, noted = () => JSON.parse(dec(fs.files.get('cache/linked.json')));
  const before = noted();
  let looks = 0;
  disk.list = async (p) => { if (p === 'originals') for (const f of ['a.txt', 'b.txt']) { looks++; disk.files.set(f, enc('theirs')); } return list(p); };
  const r = await syncToLinked(fs, disk);
  disk.list = list;
  assert.equal(looks, 2);
  assert.deepEqual([noted()['a.txt'], noted()['b.txt']], [before['a.txt'], before['b.txt']], 'the next sync still knows what it had left there');
  assert.deepEqual([r.conflicts, r.written, r.removed], [['a.txt', 'b.txt'], [], []]);
  assert.deepEqual([dec(disk.files.get('a.txt')), dec(disk.files.get('b.txt'))], ['theirs', 'theirs']);
});

test('a second tab that has not seen what a sync took into the store still saves, and nothing of either is lost', async () => {
  const root = createMemoryFS(), files = await folder(['n']), one = createProjectStore(root, { locks: null }), two = createProjectStore(root, { locks: null, remember: true });
  const { projectId } = await one.importFiles({ files, linked: true }), start = `projects/${projectId}/${ROOT}/originals/`;
  const wide = (/** @type {any} */ f, /** @type {number} */ width) => ({ ...f, glyphs: { ...f.glyphs, v: { ...f.glyphs.v, layers: Object.fromEntries(Object.entries(f.glyphs.v.layers).map(([m, l]) => [m, { .../** @type {any} */ (l), width }])) } } });
  const { font } = await two.load({ projectId });
  await two.save({ font: wide(font, 500) }); // it lists the project here, and trusts that after
  const whole = /** @type {Uint8Array} */ (new Map(files).get(N)), mine = originals(root.files, start);
  assert.ok(mine.has(`${sha(whole)}.glif`));
  const disk = createMemoryFS([...files, ...[bytesOf('b'), record(1, ['b'])].map(([n, t]) => /** @type {[string, Uint8Array]} */ ([`originals/${n}`, enc(t)]))]);
  await one.syncLinked({ projectId, linkedFS: disk });
  const all = originals(root.files, start);
  assert.equal(all.size, mine.size + 2);
  const r = await two.save({ font: wide(font, 501), extraFiles: { 'settings/collections.json': '[{"id":"new"}]' } });
  assert.ok(r.written.length);
  await two.save({ font: wide(font, 502), extraFiles: { 'settings/collections.json': '[]' }, refused: ['settings/collections.json'] });
  const now = originals(root.files, start);
  for (const [n, t] of all) assert.equal(now.get(n), t);
});

test('a write into the store that stops leaves no part under a kept file\'s name', async () => {
  const [name, text] = bytesOf('abcdef'), fs = createMemoryFS([['stemma.json', '{}']]), disk = side([GIT, [name, text]]), { write } = fs;
  fs.write = async (p, d) => { if (!isKept(p)) return write(p, d); await write(p, enc('abc')); throw new Error('stopped'); };
  await assert.rejects(syncToLinked(fs, disk), /stopped/);
  assert.equal(fs.files.has(`originals/${name}`), false);
  fs.write = write;
  await syncToLinked(fs, disk);
  assert.equal(dec(fs.files.get(`originals/${name}`)), text);
});

test('the app: what only the folder has is taken in, nothing there is a conflict, and a folder that lost originals/ gets it back', async () => {
  const s = await app(await folder());
  await s.width(640);
  const mine = originals(s.disk.files);
  assert.equal(mine.size, SOME);
  for (const [n, t] of [bytesOf('b'), record(1, ['b'])]) s.disk.files.set(`originals/${n}`, enc(t));
  const r = await s.width(641);
  assert.equal(r.conflicts, undefined);
  assert.deepEqual([s.stored().size, s.stored()], [SOME + 2, originals(s.disk.files)]);
  const all = s.stored();
  empty(s.disk);
  await s.width(642);
  assert.deepEqual(originals(s.disk.files), all, 'by the next save');
  empty(s.disk);
  await s.open();
  assert.deepEqual(s.stored(), all, 'the copy made by opening the folder again');
  await s.width(643);
  assert.deepEqual(originals(s.disk.files), all, 'and by the save after that');
});

test('the app: an open that stops after the copy before went to the trash loses no original, whenever it stops', async () => {
  const s = await app(await folder());
  await s.width(640);
  const all = originals(s.disk.files), before = [...s.rootFS.files], disk = [...s.disk.files].filter(([p]) => !p.startsWith('originals/'));
  let stops = 0;
  for (let stop = 0, done = false; !done; stop++) {
    const fs = createMemoryFS(before);
    let left = stop;
    for (const what of /** @type {const} */ (['write', 'rename', 'removeTree'])) { const own = /** @type {any} */ (fs)[what]; /** @type {any} */ (fs)[what] = async (/** @type {any[]} */ ...a) => { if (left-- <= 0) throw new Error('stopped'); return own(...a); }; }
    done = await createProjectStore(fs, { locks: null }).importFiles({ files: disk, linked: true }).then(() => true, () => { stops++; return false; });
    left = Infinity;
    const { projectId } = await createProjectStore(fs, { locks: null }).importFiles({ files: disk, linked: true }); // the page again, and the folder opened again
    assert.deepEqual(originals(fs.files, `projects/${projectId}/${ROOT}/originals/`), all, `after ${stop} steps`);
  }
  assert.ok(stops > disk.length, 'also between the trash and the first file of the new copy');
});

test('the app: a project under any folder name takes its originals over from the trash, and says so when it had been deleted', async () => {
  const files = await folder(), whole = /** @type {Uint8Array} */ (new Map(files).get(N)), name = `${sha(whole)}.glif`;
  const kept = (/** @type {any} */ s, /** @type {string} */ id) => [...s.rootFS.files.keys()].filter((/** @type {string} */ p) => p.startsWith(`projects/${id}/`) && p.endsWith(name)).length;
  for (const dir of ['MyFont', 'My.Stemma', 'repo-branch', 'repo-branch/fonts/MyFont', ROOT, '']) for (const as of ['zip', 'files']) for (const how of ['again', 'deleted']) {
    const s = setup(), tree = /** @type {Tree} */ (files.map(([p, d]) => [dir ? `${dir}/${p}` : p, d]));
    const open = async () => (as === 'zip' ? s.files.openZip({ bytes: await zipTree(new Map(tree)), name: 'F.zip', discard: true }) : s.files.openFiles({ files: tree, name: 'F', discard: true }));
    const { projectId } = await open(), what = `${dir} ${as} ${how}`;
    await s.run('edit setWidth width=640 -- Wider');
    await s.run('save');
    assert.equal(kept(s, projectId), 1, what);
    if (how === 'deleted') await s.store.remove({ projectId });
    const inTrash = () => JSON.stringify([...s.rootFS.files].filter(([p]) => p.startsWith('trash/') && p.includes('/originals/')).map(([p, d]) => [p.slice(p.indexOf('/originals/')), dec(d)]).sort());
    const before = inTrash(), opened = await open();
    assert.equal(kept(s, projectId), 1, what);
    if (how === 'deleted') { assert.equal(inTrash(), before, 'nothing is written there'); assert.ok(before.length > 9); }
    assert.deepEqual(opened.notes.filter((/** @type {string} */ n) => /originals/.test(n)), how === 'deleted' ? ['1 file in originals/ came back from the trash, with a copy of this project that had been deleted']
      : [`1 file in originals/ came from the copy of this project that this browser had, opened from "${[as === 'zip' ? 'F.zip' : 'F', dir].filter(Boolean).join('/')}"`], what);
    await s.files.freeStorage();
    assert.equal(kept(s, projectId), 1, what);
  }
});

test('the app: of two folders with one project id, an open says how many originals came over and from which folder', async () => {
  const s = setup(), said = (/** @type {any} */ o) => o.notes.filter((/** @type {string} */ n) => /originals/.test(n));
  const files = await folder(['n']); // the copy, as the Finder makes one, has a comment of its own in o
  const disks = { 'Brisa.stemma': createMemoryFS(files), 'Brisa copy.stemma': createMemoryFS(files.map(([p, d]) => (p === O ? [p, enc(dec(d).replace('<outline>', '<!-- the copy\'s --><outline>'))] : [p, d]))) };
  /** @type {any} */
  let disk = null;
  const { syncLinked } = s.store;
  s.store.syncLinked = (/** @type {any} */ a) => syncLinked({ projectId: a.projectId, linkedFS: disk });
  const open = async (/** @type {keyof typeof disks} */ name) => { disk = disks[name]; return s.files.openFiles({ files: [...disk.files], handle: { name }, name, discard: true }); };
  const save = async (/** @type {number} */ w) => { await s.run(`edit setWidth width=${w} -- Wider`); await s.run('save'); };
  const opened = await open('Brisa.stemma');
  assert.deepEqual(said(opened), []);
  await save(640);
  assert.deepEqual(said(await open('Brisa.stemma')), [], 'the same folder again has them already');
  assert.deepEqual(said(await open('Brisa copy.stemma')), ['1 file in originals/ came from the copy of this project that this browser had, opened from "Brisa.stemma"; the next save puts it in this folder too']);
  await save(650);
  assert.deepEqual(said(await open('Brisa copy.stemma')), []);
  const back = said(await open('Brisa.stemma'));
  assert.deepEqual(back, ['1 file in originals/ came from the copy of this project that this browser had, opened from "Brisa copy.stemma"; the next save puts it in this folder too']);
  // Where it was opened from stays in this browser: not in either folder, nor in a zip.
  const { bytes } = await s.store.exportZip({ projectId: opened.projectId });
  for (const paths of [...Object.values(disks).map((d) => [...d.files.keys()]), [...(await unzipTree(bytes)).keys()]]) { assert.ok(paths.length > 9); assert.deepEqual(paths.filter((f) => /opened-from/.test(f)), []); }
  assert.equal([...s.rootFS.files.keys()].filter((f) => f.startsWith('projects/') && /opened-from/.test(f)).length, 1);
});

test('the app: originals that came over are promised to the folder only where the next save can put them', async () => {
  const files = await folder(), kept = record(1, ['a']), file = bytesOf('a');
  const later = files.map(([p, d]) => /** @type {[string, Uint8Array]} */ (p === 'stemma.json' ? [p, enc(JSON.stringify({ ...JSON.parse(dec(d)), formatVersion: '99.0' }))] : [p, d]));
  const blocked = /** @type {Tree} */ ([...files, ['originals', enc('mine')]]);
  for (const place of ['Old', 'Old/fonts/Brisa']) for (const [what, tree, linked, end] of /** @type {[string, Tree, boolean, string][]} */ ([
    ['a folder', files, true, '; the next save puts it in this folder too'], ['a copy', files, false, ''],
    ['read-only', later, true, ''], ['a file has the name', blocked, true, ''],
  ])) {
    const s = setup();
    // The folder picked is in the paths too, as a folder input gives them.
    await s.files.openFiles({ files: [...files, .../** @type {Tree} */ ([kept, file].map(([n, x]) => [`originals/${n}`, enc(x)]))].map(([p, d]) => [`${place}/${p}`, d]), name: 'Old' });
    const out = await s.files.openFiles({ files: tree, handle: linked ? { name: 'New' } : null, name: 'New', discard: true });
    assert.deepEqual(out.notes.filter((/** @type {string} */ n) => /originals/.test(n)), [`1 file in originals/ came from the copy of this project that this browser had, opened from "${place}"${end}`], what);
  }
});

test('the app: the line about originals that came over counts them, and leaves out a name it does not have or was given by a zip', async () => {
  const files = await folder(), id = JSON.parse(dec(new Map(files).get('stemma.json'))).id;
  const at = (/** @type {string} */ place, /** @type {[string, string][]} */ own) => /** @type {Tree} */ ([...files.map(([p, d]) => [`${place}${p}`, d]), ...own.map(([n, x]) => [`${place}originals/${n}`, enc(x)])]);
  const zip = async (/** @type {Tree} */ tree) => zipTree(new Map(tree));
  const said = (/** @type {any} */ o) => o.notes.filter((/** @type {string} */ n) => /originals/.test(n));
  const two = [record(1, ['a', 'b']), bytesOf('a'), bytesOf('b')], came = 'in originals/ came from the copy of this project that this browser had';
  const planted = /** @type {[string, Uint8Array]} */ (['side/cache/opened-from.json', enc('{"name":"PLANTED"}')]);

  // Two files, and one that comes back from a project deleted before: each is counted apart, and the older name is not taken for it.
  const mixed = setup();
  await mixed.files.openZip({ bytes: await zip(at('Old/', two)), name: 'F.zip' });
  mixed.rootFS.files.set(`trash/${id}-1/MyFont/originals/${bytesOf('c')[0]}`, enc('c'));
  mixed.rootFS.files.set(`trash/${id}-1/MyFont/cache/opened-from.json`, enc('{"name":"Long ago"}'));
  assert.deepEqual(said(await mixed.files.openFiles({ files, handle: { name: 'New' }, name: 'New', discard: true })), ['1 file in originals/ came back from the trash, with a copy of this project that had been deleted', `2 files ${came}, opened from "F.zip/Old"; the next save puts them in this folder too`]);

  // No name was given; a zip brings one of its own; and a folder whose name only starts like the one picked.
  for (const [what, open, from] of /** @type {[string, (f: any) => Promise<any>, string][]} */ ([
    ['no name', async (f) => f.openZip({ bytes: await zip(at('', two)) }), ''],
    ['planted', async (f) => f.openZip({ bytes: await zip([...at('X.stemma/', []), ...two.map(([n, x]) => /** @type {[string, Uint8Array]} */ ([`side/originals/${n}`, enc(x)])), planted]), name: 'F.zip' }), ''],
    ['Older', async (f) => f.openFiles({ files: at('Older/', two), name: 'Old' }), ', opened from "Old/Older"'],
  ])) {
    const o = setup();
    await open(o.files);
    assert.deepEqual(said(await o.files.openFiles({ files, name: 'New', discard: true })), [`2 files ${came}${from}`], what);
  }
});

test('the app: copies in the trash are only read, whatever each lacks of the others', async () => {
  const files = await folder([]), id = JSON.parse(dec(new Map(files).get('stemma.json'))).id, root = createMemoryFS();
  for (const [when, own] of /** @type {const} */ ([[1, [bytesOf('a'), record(1, ['a'])]], [2, [bytesOf('b'), record(2, ['b'])]]])) for (const [n, t] of own) root.files.set(`trash/${id}-${when}/MyFont/originals/${n}`, enc(t));
  const before = [...root.files];
  const { projectId, report } = await createProjectStore(root, { locks: null }).importFiles({ files: [...files, ...[bytesOf('c'), record(3, ['c'])].map(([n, t]) => /** @type {[string, Uint8Array]} */ ([`originals/${n}`, enc(t)]))] });
  assert.deepEqual([...root.files].filter(([p]) => p.startsWith('trash/')), before);
  assert.deepEqual([projectId, originals(root.files, `projects/${id}/${ROOT}/originals/`).size, report.cameBack], [id, 7, 2]);
});

test('the app: what another project in the same folder kept is not taken over', async () => {
  const files = await folder(), other = [...record(1, ['b'])], id = '7'.repeat(26);
  const s = setup(), tree = /** @type {Tree} */ ([...files.map(([p, d]) => /** @type {[string, Uint8Array]} */ ([`repo/${p}`, d])), ['repo/old/stemma.json', enc(JSON.stringify({ id }))], [`repo/old/originals/${other[0]}`, enc(other[1])]]);
  const { projectId } = await s.files.openFiles({ files: tree, name: 'F' });
  await s.files.openFiles({ files: tree, name: 'F', discard: true });
  assert.deepEqual([...s.rootFS.files.keys()].filter((p) => p.startsWith(`projects/${projectId}/repo/originals/`)), []);
});

test('the binary: a folder that lost originals/ gets it back from a save that lands, one that reads the folder again and one that is refused', async (t) => {
  for (const how of ['lands', 'reads again', 'is refused', 'is refused at once', 'cannot be read']) {
    const b = await binary(t, await folder());
    let all;
    if (how === 'is refused at once') { // lost before this process saved anything
      await b.width(640); all = await b.there();
      const two = await openHost({ folder: b.at, caller: 'shell' });
      Object.assign(b, { width: async (/** @type {number} */ w) => { await two.run(`edit setWidth width=${w} -- Wider`); return two.run('save'); } });
    } else { await b.width(640); all = await b.there(); }
    assert.equal(all.size, SOME);
    await rm(join(b.at, 'originals'), { recursive: true });
    if (how === 'reads again') await writeFile(join(b.at, O), (await b.text(O)).replace('<outline>', '<!-- theirs --><outline>'));
    if (how.startsWith('is refused')) await writeFile(join(b.at, N), (await b.text(N)).replace(/<advance[^>]*>/, '<advance width="999"/>'));
    if (how === 'cannot be read') await writeFile(join(b.at, 'stemma.json'), '{');
    const err = await b.width(641).then(() => null, (e) => e);
    assert.equal(!!err, how.startsWith('is refused') || how === 'cannot be read', how);
    if (how.startsWith('is refused')) { assert.match(err.message, /none of its changes were written\. What was gone from originals\/ there is back\. The session/); assert.match(await b.text(N), /width="999"/); }
    const now = await b.there();
    for (const [n, text] of all) assert.equal(now.get(n), text, how);
  }
});

test('the binary: a refused save says what it put back in originals/, keeps what a person wrote there, and leaves none of its own', async (t) => {
  const theirs = async (/** @type {any} */ b) => writeFile(join(b.at, N), (await b.text(N)).replace(/<advance[^>]*>/, '<advance width="999"/>'));
  for (const how of ['changed', 'both', 'a record', 'a record, its time']) {
    const b = await binary(t, await folder(['n', 'o']));
    await b.width(640);
    const all = await b.there(), kept = [...all.keys()].filter((n) => isKept(`originals/${n}`)), rec = [...all.keys()].find((n) => /^[0-9A-Z]{26}\.json$/.test(n)) ?? '';
    const at = (/** @type {string} */ n) => join(b.at, 'originals', n), mine = `${JSON.stringify({ ...JSON.parse(all.get(rec) ?? ''), ...(how === 'a record' ? { note: 'mine' } : { t: 'mine' }) })}\n`;
    if (how.startsWith('a record')) await writeFile(at(rec), mine); else await writeFile(at(kept[0]), 'my words');
    if (how === 'both') await rm(at(kept[1]));
    await theirs(b);
    const err = await b.width(641).then(() => null, (/** @type {any} */ e) => e), now = await b.there();
    assert.match(err?.message, { changed: /none of its changes were written\. 1 file in originals\/ there had been changed and is again as before\. The session/, both: /written\. What was gone from originals\/ there is back\. 1 file in originals\/ there had been changed and is again as before\. The/, }[how] ?? /so nothing was written\. The session/);
    if (how.startsWith('a record')) assert.equal(now.get(rec), mine); else assert.deepEqual(now, all);
  }
  const b = await binary(t, await folder());
  await theirs(b);
  await assert.rejects(b.width(641), /so nothing was written\./);
  assert.equal((await b.there()).size, 0);
});

test('the binary: a file saved at any moment of a save is never written over without a copy or a word', async (t) => {
  const mine = '<advance width="999"/>', count = { all: 0, lost: 0 };
  for (let moment = 0, done = false; !done; moment++) {
    const b = await binary(t, await folder([])), disk = /** @type {any} */ (b.host.files.linked).handle, now = await b.text(N);
    let left = moment, put = false;
    // Before each step on the folder but the last look at the file itself, the person saves.
    for (const what of ['read', 'write', 'stamp', 'children', 'list']) {
      const own = disk[what];
      disk[what] = async (/** @type {any[]} */ ...a) => { if (!put && left-- <= 0 && !(what === 'write' && a[0] === N)) { put = true; await writeFile(join(b.at, N), now.replace(/<advance[^>]*>/, mine)); } return own(...a); };
    }
    const err = await b.width(640).then(() => null, (/** @type {any} */ e) => e);
    done = !put;
    if (!put) break;
    count.all++;
    const text = await b.text(N);
    if (!text.includes(mine) && !err) count.lost++;
    if (!err) continue;
    assert.ok(text.includes(mine), `${moment}: ${err.message}`);
    await b.host.run('save').catch(() => {}); // as the message says
    assert.ok((await b.text(N)).includes(mine), `${moment}, saved again`);
  }
  assert.ok(count.all > 20);
  assert.equal(count.lost, 0, `of ${count.all}`);
});

const TAKEN = /a file called originals is there.*to keep sources\/StemmaTest-Light\.ufo\/glyphs\/n\.glif as it was before this save loses part of it\. Rename or move the file called originals and save again/;
const MINE = /** @type {[string, Uint8Array]} */ (['originals', enc('my notes')]);

test('a file called originals in a project of this browser: a save that must keep something gives it a free name and says so, and one that need not leaves it', async () => {
  for (const name of ['originals', 'Originals']) for (const marked of [['n'], []]) for (const stop of [false, true]) {
    const files = [...await folder(marked), [name, MINE[1]], ['Originals-1', enc('x')]].map(([p, d]) => /** @type {[string, Uint8Array]} */ ([`${ROOT}/${p}`, d])), id = JSON.parse(dec(new Map(files).get(`${ROOT}/stemma.json`))).id;
    const root = createMemoryFS(files.map(([p, d]) => [`projects/${id}/${p}`, d])), s = setup({ rootFS: root }), path = `projects/${id}/${ROOT}/`;
    await s.run(`open ${id} --discard`);
    await s.run('edit setWidth width=640 -- Wider');
    if (stop) { // the save fails after the file has its new name
      const { write } = root;
      root.write = async () => { throw new Error('stopped'); };
      await assert.rejects(s.run('save'), /stopped/);
      root.write = write;
    }
    const { notice } = await s.run('save');
    if (marked.length) assert.match(notice, new RegExp(`^This save left out .*1 file is kept as it was in originals/.* The project's own file called ${name} is now called originals-2, since that name is needed for the folder\\.$`)); else assert.equal(notice, undefined);
    assert.match(dec(root.files.get(path + N)), /width="640"/);
    assert.equal(dec(root.files.get(`${path}${marked.length ? 'originals-2' : name}`)), 'my notes');
    assert.equal(dec(root.files.get(`${path}Originals-1`)), 'x');
    assert.equal(root.files.has(path + name), !marked.length);
    assert.equal(originals(root.files, `${path}originals/`).size, marked.length ? SOME : 0);
    await s.run('edit setWidth width=641 -- Wider');
    assert.equal((await s.run('save')).notice, undefined);
  }
});

test('a file called originals that was given a free name: the saves after it, in a store that remembers the files, know that and say nothing more of it', async () => {
  const files = [...await folder(['n', 'v']), MINE, /** @type {[string, Uint8Array]} */ (['settings/collections.json', enc('[1,')])], id = JSON.parse(dec(new Map(files).get('stemma.json'))).id, root = createMemoryFS(files.map(([p, d]) => [`projects/${id}/${ROOT}/${p}`, d]));
  const store = createProjectStore(root, { locks: null, remember: true });
  let { font } = await store.load({ projectId: id });
  // Three saves that each are the first to replace a file: one letter's, the pins', which could not be read, and nothing's.
  const said = [];
  for (const [g, more] of /** @type {const} */ ([['n', {}], ['n', { extraFiles: { 'settings/collections.json': '[]' }, refused: ['settings/collections.json'] }], ['n', {}]])) {
    font = { ...font, glyphs: { ...font.glyphs, [g]: { ...font.glyphs[g], layers: Object.fromEntries(Object.entries(font.glyphs[g].layers).map(([m, l]) => [m, { .../** @type {any} */ (l), width: 777 + said.length }])) } } };
    const r = await store.save({ font, ...more });
    said.push(r.originals && [!!r.originals.files, r.originals.renamed ?? null]);
  }
  assert.deepEqual(said, [[true, [['originals', 'originals-1']]], [true, null], null]);
  assert.deepEqual([...root.files.keys()].filter((p) => p.includes('originals-')), [`projects/${id}/${ROOT}/originals-1`]);
});

test('a file called originals in a linked folder: the open says it is left out, the browser\'s save lands, the folder keeps every file, and renamed it gets both', async () => {
  for (const [when, name] of [['before the open', 'originals'], ['after it', 'originals'], ['before the open', 'Originals']]) {
    const files = await folder(), own = /** @type {[string, Uint8Array]} */ ([name, MINE[1]]), s = await app(when === 'after it' ? files : [...files, own]);
    s.disk.files.set(...own);
    assert.deepEqual(s.opened.problems.filter((/** @type {any} */ p) => p.file === name).map((/** @type {any} */ p) => /left out of this copy; it is still in your folder/.test(p.problem)), when === 'after it' ? [] : [true]);
    const before = new Map(s.disk.files);
    for (const width of [640, 641]) {
      const err = await s.width(width).then(() => null, (e) => e);
      assert.match(err.message, new RegExp(TAKEN.source.replaceAll('called originals', `called ${name}`)));
      assert.equal(err.stage, 'sync');
      assert.deepEqual(s.disk.files, before);
      assert.equal(s.stored().size, SOME, 'in the browser');
    }
    s.disk.files.delete(name);
    s.disk.files.set('notes', MINE[1]);
    assert.match((await s.run('save')).notice, /1 file is kept as it was/);
    assert.match(dec(s.disk.files.get(N)), /width="641"/);
    assert.deepEqual(originals(s.disk.files), s.stored());
    assert.equal(dec(s.disk.files.get('notes')), 'my notes');
    assert.ok(![...s.disk.files.keys(), ...s.rootFS.files.keys()].some((p) => p.includes('originals-')), 'under no other name');
  }
  // A copy made before an open left the file out: the browser gives its own another name, and the folder, which has it, gets no second.
  const old = await app(await folder());
  const at = `projects/${old.opened.projectId}/${ROOT}/`;
  for (const [fs, dir] of /** @type {const} */ ([[old.disk, ''], [old.rootFS, at]])) fs.files.set(`${dir}originals`, MINE[1]);
  await assert.rejects(old.width(640), TAKEN);
  const was = /** @type {Uint8Array} */ (old.disk.files.get(N));
  old.disk.files.set(N, enc(dec(was).replace('<!-- mine -->', ''))); // a conflict, so nothing with a copy to keep is replaced and the sync goes on
  await old.width(641).catch(() => {});
  assert.deepEqual([dec(old.rootFS.files.get(`${at}originals-1`)), old.disk.files.has('originals-1'), dec(old.disk.files.get('originals'))], ['my notes', false, 'my notes']);
  // Nor once the person has renamed it there, as the message says, or taken it away.
  old.disk.files.set(N, was);
  old.disk.files.delete('originals');
  old.disk.files.set('notes', MINE[1]);
  for (const width of [642, 643]) { await old.width(width); assert.equal(old.disk.files.has('originals-1'), false); assert.match(dec(old.disk.files.get(N)), new RegExp(`width="${width}"`)); }
  const plain = await app([...await folder([]), MINE]);
  await plain.width(640);
  assert.match(dec(plain.disk.files.get(N)), /width="640"/);
  assert.equal(dec(plain.disk.files.get('originals')), 'my notes', 'a save with nothing to keep');
});

test('a file called originals on a real disk: the binary writes nothing until it is renamed, then the edit and the original', async (t) => {
  const b = await binary(t, await folder(['n'], [MINE]));
  assert.ok(b.host.opened.problems.some((/** @type {any} */ p) => p.file === 'originals'));
  const was = await b.text(N);
  await assert.rejects(b.width(640), TAKEN);
  assert.deepEqual([await b.text(N), await b.text('originals')], [was, 'my notes']);
  await rename(join(b.at, 'originals'), join(b.at, 'notes'));
  assert.match((await b.host.run('save')).notice, /1 file is kept as it was/);
  assert.match(await b.text(N), /width="640"/);
  assert.equal((await b.there()).get(`${sha(was)}.glif`), was);
  assert.equal(await b.text('notes'), 'my notes');
  const plain = await binary(t, await folder([], [MINE]));
  await plain.width(640);
  assert.match(await plain.text(N), /width="640"/);
  assert.equal(await plain.text('originals'), 'my notes');
});

test('a file called originals in a zip: the project has it under a free name, says so, and a zip made later holds it', async () => {
  const s = setup(), zip = await zipTree(new Map([...await folder(['n'], [MINE, ['Originals-1', enc('x')]])].map(([p, d]) => [`${ROOT}/${p}`, d])));
  const opened = await s.files.openZip({ bytes: zip, name: 'F.zip' });
  assert.deepEqual(opened.problems.filter((/** @type {any} */ p) => p.file === 'originals').map((/** @type {any} */ p) => p.problem.endsWith('so this project has it as originals-2')), [true]);
  await s.run('edit setWidth width=640 -- Wider');
  assert.match((await s.run('save')).notice, /1 file is kept as it was/);
  const { bytes } = await s.store.exportZip({ projectId: opened.projectId }), tree = await unzipTree(bytes);
  assert.deepEqual([dec(tree.get(`${ROOT}/originals-2`)), dec(tree.get(`${ROOT}/Originals-1`)), tree.has(`${ROOT}/originals`)], ['my notes', 'x', false]);
});

test('two copies of a project that go to the trash in one millisecond have a folder each there (#1048)', async (t) => {
  const at = Date.now();
  t.mock.method(Date, 'now', () => at);
  const s = setup(), files = await folder(['n']);
  const open = () => s.files.openFiles({ files, name: 'Brisa.stemma', discard: true });
  const { projectId } = await open(), size = (await s.rootFS.list(`projects/${projectId}`)).length;
  await open();
  await open();
  const inTrash = (await s.rootFS.list('trash')).map((/** @type {string} */ p) => p.split('/')[1]);
  assert.deepEqual([...new Set(inTrash)].sort(), [0, 1].map((n) => `${projectId}-${at + n}`));
  for (const dir of new Set(inTrash)) assert.ok(inTrash.filter((/** @type {string} */ d) => d === dir).length >= size, 'whole');
});
