// A save that meets the journal of one that stopped part way (#886, docs/design/stemma-project-folder.md, decision
// of 22 December 2026): it finishes or undoes that batch before anything else, so two stops in a row lose nothing,
// and a save tried again puts no history line and no word count on disk twice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createDirectoryFS, createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { createStoreClient } from '../src/store/client.js';
import { dirHandle } from './fixtures/dirHandle.js';
import { page } from './fixtures/storePage.js';

const locks = /** @type {any} */ ({ request: async (/** @type {string} */ _n, /** @type {any} */ a, /** @type {any} */ b) => (b ?? a)({}) });
const text = (/** @type {any} */ data) => new TextDecoder().decode(data);
const left = (/** @type {any} */ fs) => [...fs.files.keys()].filter((p) => /\.stemma-tmp$|journal\.jsonl$/.test(p));
const drawings = (/** @type {any} */ font) => JSON.stringify(Object.entries(font.glyphs).map(([n, g]) => [n, Object.values(g.layers).map((l) => [l.width, l.paths.length])]).sort());
const wide = (/** @type {any} */ font, /** @type {number} */ width) => {
  const glyphs = structuredClone(font.glyphs);
  for (const l of Object.values(glyphs.n.layers)) l.width = width;
  return { ...font, glyphs };
};

/**
 * A memory file system whose stop.at is the number of steps left before every further one fails; a rename over a
 * file takes two steps, as in the browser (createDirectoryFS). stop.fail(what) may fail a single step instead.
 */
function stoppable(files = createMemoryFS().files) {
  const fs = createMemoryFS(files);
  const stop = { at: Infinity, steps: /** @type {string[]} */ ([]), fail: /** @type {(what: string) => boolean} */ (() => false) };
  const step = (/** @type {string} */ what) => {
    if (stop.at <= 0 || stop.fail(what)) throw new Error('stopped');
    stop.at--;
    stop.steps.push(what);
  };
  const { write, remove, rename } = fs;
  fs.write = async (p, d) => { step(`write ${p}`); return write(p, d); };
  fs.remove = async (p) => { step(`remove ${p}`); return remove(p); };
  fs.rename = async (a, b) => {
    if (!fs.files.has(a)) throw new Error(`rename: ${a} does not exist`);
    if (fs.files.has(b)) { step(`clear ${b}`); await remove(b); }
    step(`rename ${b}`);
    return rename(a, b);
  };
  return { fs, stop };
}

/** Runs fn with the file system stopping after `at` steps; whether it got to the end. @param {any} stop @param {number} at @param {() => Promise<any>} fn */
async function until(stop, at, fn) {
  stop.at = at;
  try { await fn(); return true; } catch (err) { assert.match(/** @type {Error} */ (err).message, /stopped/); return false; } finally { stop.at = Infinity; }
}

test('two saves of one tab, each stopped at any step: the project is listed and whole, and the next save is trusted', async () => {
  const seed = createMemoryFS();
  const { projectId } = await createProjectStore(seed, { locks }).save({ font: createSampleFont() });
  const { font } = await createProjectStore(seed, { locks }).load({ projectId });
  const { v, ...rest } = wide(font, 777).glyphs;
  // The first save changes n, adds w, deletes v and renames the project; the second is the same again, or its undo.
  const first = { ...font, familyName: 'Stemma Sans', glyphs: { ...rest, w: { ...structuredClone(v), name: 'w', id: '01ARZ3NDEKTSV4RRFFQ69G5FAV', unicodes: [] } } };
  first.project = { ...font.project, manifest: { ...font.project.manifest, name: 'Stemma Sans' } };
  const bad = [];
  let pairs = 0;
  for (const second of [first, font]) {
    for (let a = 0, more = true; more; a++) {
      // Every third step of the second save, starting one later each time: all of them are met, in a third of the time.
      for (let b = a % 3, again = true; again; b += 3) {
        const { fs, stop } = stoppable(seed.files);
        const store = createProjectStore(fs, { remember: true, locks });
        await store.load({ projectId });
        more = !(await until(stop, a, () => store.save({ font: first })));
        again = !(await until(stop, b, () => store.save({ font: second })));
        pairs++;
        try {
          const other = createMemoryFS(fs.files), opener = createProjectStore(other, { locks });
          assert.equal((await opener.list()).length, 1, 'listed');
          assert.deepEqual((await opener.storage()).unfinished, []);
          const opened = await opener.load({ projectId });
          assert.deepEqual(opened.report.problems, []);
          assert.ok([font, first, second].some((f) => drawings(f) === drawings(opened.font)), 'one save\'s drawings');
          await store.save({ font: second });
          const r = await store.save({ font: second });
          assert.deepEqual([r.listed, r.written], [false, []]);
          assert.deepEqual(left(fs), []);
          const back = await createProjectStore(createMemoryFS(fs.files), { locks }).load({ projectId });
          assert.deepEqual([drawings(back.font), back.report.problems], [drawings(second), []]);
          assert.ok(![...fs.files.keys()].some((p) => /[a-z]0+1\.glif$/.test(p)), 'no glyph file under a second name');
        } catch (err) { bad.push(`${second === first ? 'same' : 'undo'} ${a}, ${b}: ${/** @type {Error} */ (err).message.split('\n')[0]}`); }
      }
    }
  }
  assert.ok(pairs > 400, `${pairs} pairs`);
  assert.deepEqual([bad.length, bad.slice(0, 5)], [0, []]);
});

/** A saved project open on a page, with one word counted five times on disk, twice more since, and one edit to save. */
async function edited() {
  const { fs, stop } = stoppable();
  const p = page(fs);
  const word = (/** @type {number} */ times) => { for (let i = 0; i < times; i++) p.session.words.add('zorp', { source: 'test' }); };
  word(5);
  await p.files.save();
  const id = p.session.font.project.manifest.id;
  await p.files.open({ project: id, discard: true });
  p.session.tools.edit([{ op: 'nudge', args: { ids: ['n/Light/p1/n2'], dx: 25, dy: 0 } }], { why: 'Move n2' });
  word(2);
  const onDisk = () => {
    const at = (/** @type {RegExp} */ re) => [...fs.files].filter(([path]) => re.test(path)).map(([, d]) => text(d));
    const lines = (/** @type {RegExp} */ re) => at(re).join('').split('"why":"Move n2"').length - 1;
    return { index: lines(/history\/index\.jsonl$/), session: lines(/history\/sessions\//), count: JSON.parse(at(/vocab\/unknown\.json$/)[0]).words.find((/** @type {any} */ w) => w.term === 'zorp').count };
  };
  stop.steps.length = 0;
  return { ...p, fs, stop, id, word, onDisk };
}

test('a save tried again after a stop at any step adds each history line and each word once, whoever finished the first', async () => {
  const between = {
    'at once': async () => {},
    'after another tab opened the project': async (/** @type {any} */ p) => { await createProjectStore(p.fs, { locks: null }).load({ projectId: p.id }); },
    'after an undo and a redo': async (/** @type {any} */ p) => { p.run('undo'); p.run('redo'); },
    'after an undo, a save that stopped too, and a redo': async (/** @type {any} */ p, /** @type {number} */ at) => { p.run('undo'); await until(p.stop, at, () => p.files.save()); p.run('redo'); },
    'after a second stop': async (/** @type {any} */ p, /** @type {number} */ at) => { await until(p.stop, (at * 7) % 40, () => p.files.save()); },
  };
  const bad = [];
  for (const [how, act] of Object.entries(between)) {
    for (let at = 0, more = true; more; at++) {
      const p = await edited();
      more = !(await until(p.stop, at, () => p.files.save()));
      await act(p, at);
      p.word(1);
      await p.files.save();
      const got = p.onDisk();
      if (JSON.stringify(got) !== '{"index":1,"session":1,"count":8}') bad.push(`${how}, ${at}: ${JSON.stringify(got)}`);
    }
  }
  assert.deepEqual([bad.length, bad.slice(0, 5)], [0, []]);
});

test('a word used while a save that fails late is under way is still to be counted', async () => {
  const p = await edited();
  p.stop.fail = (s) => { if (!/^remove .*journal\.jsonl$/.test(s)) return false; p.word(1); return true; };
  await assert.rejects(p.files.save(), /stopped/);
  p.stop.fail = () => false;
  await p.files.save();
  assert.equal(p.onDisk().count, 8);
});

test('a save whose recovery fails writes nothing of its own and keeps the first journal; the one after it puts all right', async () => {
  const p = await edited();
  assert.ok(await until(p.stop, Infinity, () => p.files.save()));
  const ready = p.stop.steps.findLastIndex((s) => /^write .*journal\.jsonl$/.test(s)) + 1;
  for (const at of [ready - 1, ready + 1, ready + 4]) {
    const q = await edited();
    await until(q.stop, at, () => q.files.save());
    const journal = () => text(q.fs.files.get(left(q.fs).find((f) => f.endsWith('journal.jsonl')) ?? ''));
    const was = journal(), steps = q.stop.steps.length;
    q.stop.at = 1; // one step of the recovery, then no more
    await assert.rejects(q.files.save(), /^Error: an earlier save that was cut short could not be finished \(stopped\), so nothing of this one was written\. Your changes are still open here\. Save again; if it fails again, make room where the project is kept first \(in the browser, Browser storage in the Stemma menu\)$/);
    q.stop.at = Infinity;
    assert.equal(journal(), was);
    assert.ok(!q.stop.steps.slice(steps).some((s) => s.startsWith('write')), 'nothing written');
    assert.ok(q.files.dirty(), 'still unsaved');
    await q.files.save();
    assert.deepEqual([q.onDisk(), left(q.fs)], [{ index: 1, session: 1, count: 7 }, []]);
  }
});

test('landed: an error says whether what the save sent will be on disk', async () => {
  /** @param {(q: { fs: any, stop: any, font: any }) => void} arrange */
  const failing = async (arrange) => {
    const { fs, stop } = stoppable();
    const store = createProjectStore(fs, { remember: true, locks });
    const { projectId } = await store.save({ font: createSampleFont() });
    const font = wide((await store.load({ projectId })).font, 777);
    arrange({ fs, stop, font });
    const err = await store.save({ font }).then(() => null, (e) => e);
    assert.ok(err instanceof Error);
    return /** @type {any} */ (err).landed;
  };
  const readyWrite = (/** @type {any} */ fs, /** @type {(p: string, d: any, write: any) => Promise<void>} */ then) => {
    const { write } = fs;
    fs.write = (/** @type {string} */ p, /** @type {any} */ d) => (/journal\.jsonl$/.test(p) && /"ready"/.test(typeof d === 'string' ? d : text(d)) ? then(p, d, write) : write(p, d));
  };
  assert.equal(await failing(({ stop }) => { stop.fail = (/** @type {string} */ s) => /stemma-tmp$/.test(s); }), undefined, 'before the journal is ready');
  assert.equal(await failing(({ stop }) => { stop.fail = (/** @type {string} */ s) => /^rename .*n\.glif$/.test(s); }), true, 'after it');
  assert.equal(await failing(({ stop }) => { stop.fail = (/** @type {string} */ s) => /^remove .*journal\.jsonl$/.test(s); }), true, 'after the last file');
  assert.equal(await failing(({ fs, font }) => {
    // Something else throws once the whole batch is on disk.
    const { id } = font.glyphs.n, { remove } = fs;
    let done = false;
    fs.remove = async (/** @type {string} */ p) => { await remove(p); if (/journal\.jsonl$/.test(p)) done = true; };
    Object.defineProperty(font.glyphs.n, 'id', { enumerable: true, get() { if (done) throw new Error('late'); return id; } });
  }), true, 'after the batch');
  assert.equal(await failing(({ fs }) => readyWrite(fs, async (p, d, write) => { await write(p, d); throw new Error('disk'); })), true, 'the ready line is there though its write threw');
  assert.equal(await failing(({ fs }) => readyWrite(fs, async () => { throw new Error('disk'); })), undefined, 'the ready line is not there');
  assert.equal(await failing(({ fs }) => readyWrite(fs, async (p, d, write) => {
    await write(p, d);
    fs.read = async () => { throw new Error('disk'); };
    throw new Error('disk');
  })), undefined, 'the journal cannot be read back: words may count twice, and none is lost');
});

test('landed crosses the real store worker to the page', async () => {
  const root = dirHandle(), scope = /** @type {any} */ (globalThis);
  /** @type {any} */
  const worker = { onmessage: null, onerror: null };
  const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { storage: { getDirectory: async () => root } } });
  scope.self = { location: { href: 'https://stemma.test/src/store/storeWorker.js' }, onmessage: null, postMessage: (/** @type {any} */ data) => worker.onmessage({ data: structuredClone(data) }) };
  try {
    await import('../src/store/storeWorker.js');
    worker.postMessage = (/** @type {any} */ data) => scope.self.onmessage({ data: structuredClone(data) });
    const client = createStoreClient({ factory: () => worker });
    const { projectId } = await client.save({ font: createSampleFont() });
    const { font } = await client.load({ projectId });
    // A folder's removeEntry is what a rename calls first: it fails for n.glif, once the journal is ready.
    const fs = createDirectoryFS(root);
    const path = (await fs.list()).find((p) => p.endsWith('glyphs/n.glif')) ?? '';
    let dir = root;
    for (const part of path.split('/').slice(0, -1)) dir = await dir.getDirectoryHandle(part);
    const { removeEntry } = dir;
    dir.removeEntry = async (/** @type {string} */ name) => { if (name === 'n.glif') throw new Error('disk'); return removeEntry(name); };
    const err = await client.save({ font: wide(font, 777) }).then(() => null, (/** @type {any} */ e) => e);
    assert.deepEqual([err?.message, err?.side, err?.landed], ['disk', 'worker', true]);
    dir.removeEntry = removeEntry;
    const no = await client.save({ font: { ...font, project: { ...font.project, readOnly: true } } }).then(() => null, (/** @type {any} */ e) => e);
    assert.deepEqual([no?.side, no?.landed], ['worker', undefined]);
  } finally {
    delete scope.self;
    if (before) Object.defineProperty(globalThis, 'navigator', before);
  }
});

test('a Save as that fails late leaves the words to be counted by the project they came from', async () => {
  const p = await edited();
  p.stop.fail = (s) => /^remove .*journal\.jsonl$/.test(s);
  await assert.rejects(p.files.saveAs({ familyName: 'Other' }), /stopped/);
  p.stop.fail = () => false;
  await p.files.save();
  const own = [...p.fs.files].find(([f]) => f.startsWith(`projects/${p.id}/`) && f.endsWith('vocab/unknown.json'));
  assert.equal(JSON.parse(text(own?.[1])).words[0].count, 7);
});

test('a save that meets no journal reads the journal and lists the folder no more often than before', async () => {
  const { fs } = stoppable();
  const store = createProjectStore(fs, { remember: true, locks }), plain = createProjectStore(fs, { locks });
  const { projectId } = await store.save({ font: createSampleFont() });
  const { font } = await store.load({ projectId });
  const n = { journal: 0, lists: 0 };
  const { read, list } = fs;
  fs.read = async (p) => { if (/journal\.jsonl$/.test(p)) n.journal++; return read(p); };
  fs.list = async (...a) => { n.lists++; return list(...a); };
  const cost = async (/** @type {any} */ s, /** @type {any} */ f) => { n.journal = n.lists = 0; await s.save({ font: f }); return [n.journal, n.lists]; };
  assert.deepEqual(await cost(store, font), [1, 0], 'trusted');
  assert.deepEqual(await cost(plain, wide(font, 500)), [0, 1], 'a store that remembers nothing');
  assert.deepEqual(await cost(store, font), [0, 1], 'after another tab\'s save');
});

test('a journal that names no files is no obstacle to listing, opening or saving', async () => {
  const { fs } = stoppable();
  const store = createProjectStore(fs, { locks });
  const { projectId, root } = await store.save({ font: createSampleFont() });
  const { font } = await store.load({ projectId });
  const at = `projects/${projectId}/${root}`;
  const put = () => fs.write(`${at}/cache/journal.jsonl`, '{"begin":1}\n{"ready":true}\n');
  await put();
  await store.save({ font });
  assert.deepEqual(left(fs), []);
  await put();
  assert.deepEqual((await store.load({ projectId })).report.problems, []);
  await put();
  await fs.rename(`${at}/stemma.json`, `${at}/stemma.json.stemma-tmp`);
  assert.deepEqual(await store.list(), []);
});
