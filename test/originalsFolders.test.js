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
        for (const [n, t] of now) if (/^[0-9A-Z]{26}\.json$/.test(n) && t !== new Map(was).get(n)) for (const f of JSON.parse(t).files) assert.equal(sha(now.get(`${f.sha256}.glif`) ?? ''), f.sha256, `${what}: ${n} without its file after ${stop} writes`);
      }
      left = Infinity;
      await joined(c, d);
      assert.deepEqual([originals(c.files), originals(d.files)], [oa, ob], `${what}: the next one after ${stop} writes`);
    }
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
  const { read } = disk;
  let looks = 0;
  disk.read = async (p) => { const d = await read(p); if (p === 'originals') for (const f of ['a.txt', 'b.txt']) { looks++; disk.files.set(f, enc('theirs')); } return d; };
  const r = await syncToLinked(fs, disk);
  assert.equal(looks, 2);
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
    if (how.startsWith('is refused')) { assert.match(err.message, /none of its changes were written\. What was gone from originals\/ there is back\./); assert.match(await b.text(N), /width="999"/); }
    const now = await b.there();
    for (const [n, text] of all) assert.equal(now.get(n), text, how);
  }
});

const TAKEN = /a file called originals is there.*to keep sources\/StemmaTest-Light\.ufo\/glyphs\/n\.glif as it was before this save loses part of it\. Rename or move the file called originals and save again/;
const MINE = /** @type {[string, Uint8Array]} */ (['originals', enc('my notes')]);

test('a file called originals: a save that must keep something stops before it writes, and one that need not goes ahead', async () => {
  for (const marked of [['n'], []]) {
    const fs = createMemoryFS([...await folder(marked), MINE].map(([p, d]) => [`${ROOT}/${p}`, d])), id = JSON.parse(dec(fs.files.get(`${ROOT}/stemma.json`))).id, root = createMemoryFS([...fs.files].map(([p, d]) => [`projects/${id}/${p}`, d]));
    const store = createProjectStore(root, { locks: null, remember: true }), { font, base } = await store.load({ projectId: id });
    const wide = { ...font, glyphs: { ...font.glyphs, n: { ...font.glyphs.n, layers: Object.fromEntries(Object.entries(font.glyphs.n.layers).map(([m, l]) => [m, { ...l, width: 777 }])) } } };
    const before = [...root.files], path = `projects/${id}/${ROOT}/`;
    if (marked.length) {
      await assert.rejects(store.save({ font: wide }), TAKEN);
      assert.deepEqual([...root.files], before);
      await root.rename(`${path}originals`, `${path}notes`);
    }
    assert.ok(base);
    assert.equal((await store.save({ font: wide })).originals?.files, marked.length || undefined);
    assert.match(dec(root.files.get(path + N)), /width="777"/);
    assert.equal(dec(root.files.get(`${path}${marked.length ? 'notes' : 'originals'}`)), 'my notes');
  }
});

test('a file called originals in a linked folder: the open says it is left out, the browser\'s save lands, the folder keeps every file, and renamed it gets both', async () => {
  for (const when of ['before the open', 'after it']) {
    const files = await folder(), s = await app(when === 'after it' ? files : [...files, MINE]);
    s.disk.files.set(...MINE);
    assert.deepEqual(s.opened.problems.filter((/** @type {any} */ p) => p.file === 'originals').map((/** @type {any} */ p) => /left out of this copy; it is still in your folder/.test(p.problem)), when === 'after it' ? [] : [true]);
    const before = new Map(s.disk.files);
    for (const width of [640, 641]) {
      const err = await s.width(width).then(() => null, (e) => e);
      assert.match(err.message, TAKEN);
      assert.equal(err.stage, 'sync');
      assert.deepEqual(s.disk.files, before);
      assert.equal(s.stored().size, SOME, 'in the browser');
    }
    s.disk.files.delete('originals');
    s.disk.files.set('notes', MINE[1]);
    assert.match((await s.run('save')).notice, /1 file is kept as it was/);
    assert.match(dec(s.disk.files.get(N)), /width="641"/);
    assert.deepEqual(originals(s.disk.files), s.stored());
    assert.equal(dec(s.disk.files.get('notes')), 'my notes');
  }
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
