// A save that meets the journal of one that stopped part way (#886, docs/design/stemma-project-folder.md, decision
// of 22 December 2026): it finishes or undoes that batch before anything else, so two stops in a row lose nothing,
// and a save tried again puts no history line and no word count on disk twice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNodeFS, openHost } from '../bin/host.mjs';
import { withStops } from './fixtures/folderStops.js';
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

/** The checkpoints in a store's files, each with its path's id, once its objects are seen to be there and no other object is. @param {Map<string, any>} files */
function checkpointsIn(files) {
  const found = [...files].filter(([f]) => /history\/checkpoints\/[^/]*\.json$/.test(f)).map(([f, d]) => ({ ...JSON.parse(text(d)), path: f }));
  for (const c of found) assert.ok(c.path.endsWith(`/${c.id}.json`), c.path);
  const named = found.flatMap((c) => [c.project, ...Object.values(c.glyphs).flatMap((/** @type {any} */ g) => Object.values(g.masters))]);
  assert.deepEqual([...new Set(named)].sort(), [...files.keys()].flatMap((f) => (/objects\/(..)\/([^./]*)\.(?:glif|json)$/.exec(f) ?? []).slice(1).join('') || []).sort(), 'the objects are the checkpoints\'');
  return found;
}

test('a checkpoint made again after its save stopped at any step is there once, with its own id and time, whoever finished the first', async () => {
  const between = {
    'at once': async () => {},
    'after words were used': async (/** @type {any} */ p) => { p.word(3); },
    'after an undo and a redo': async (/** @type {any} */ p) => { p.run('undo'); p.run('redo'); },
    'after a save': async (/** @type {any} */ p) => { await p.files.save(); },
    'after another tab opened the project': async (/** @type {any} */ p) => { await createProjectStore(p.fs, { locks: null }).load({ projectId: p.id }); },
    'after another tab saved': async (/** @type {any} */ p) => { const s = createProjectStore(p.fs, { locks: null }); await s.save({ font: (await s.load({ projectId: p.id })).font }); },
    'after a second stop': async (/** @type {any} */ p, /** @type {number} */ at) => { return !(await until(p.stop, (at * 7) % 40, () => p.files.checkpoint({ name: 'Mine', why: 'why' }))); },
    'after the store worker stopped': async (/** @type {any} */ p) => { p.worker().onerror({ message: 'gone' }); },
  };
  const bad = [];
  let late = 0;
  for (const [how, act] of Object.entries(between)) {
    for (let at = 0, more = true; more; at++) {
      const p = await edited();
      more = !(await until(p.stop, at, () => p.files.checkpoint({ name: 'Mine', why: 'why' })));
      if (!more) break;
      if (await act(p, at) === false) continue; // the second one went through, so a third is another
      try {
        // What is there, or will be once the project is next opened.
        const copy = createMemoryFS(p.fs.files);
        await createProjectStore(copy, { locks: null }).load({ projectId: p.id });
        const [first, ...rest] = checkpointsIn(copy.files);
        assert.deepEqual(rest, [], 'after the failure');
        if (first) late++;
        const again = await p.files.checkpoint({ name: 'Mine', why: 'why' });
        const [c, ...more] = checkpointsIn(p.fs.files);
        assert.deepEqual(more.length, 0, 'one checkpoint');
        assert.deepEqual([again.id, again.checkpoint], [c.id, 'Mine'], 'the answer');
        if (first) assert.deepEqual(c, first, 'the first one');
        // The first was undone: the same id, which holds the time of the first try, and the time of this one.
        else assert.ok(Date.parse(c.t) > [...c.id.slice(0, 10)].reduce((n, ch) => n * 32 + '0123456789ABCDEFGHJKMNPQRSTVWXYZ'.indexOf(ch), 0), 'its own time');
        assert.deepEqual((await p.files.checkpoints()).map((/** @type {any} */ x) => [x.id, x.t]), [[c.id, c.t]], 'the list');
        const { index, session } = p.onDisk();
        assert.deepEqual([index, session], [1, 1], 'the history');
        assert.deepEqual(left(p.fs), []);
      } catch (err) { bad.push(`${how}, ${at}: ${/** @type {Error} */ (err).message.split('\n')[0]}`); }
    }
  }
  assert.ok(late > 100, `${late} finished later`);
  assert.deepEqual([bad.length, bad.slice(0, 5)], [0, []]);
});

/** A page whose checkpoint, made with opts, failed once its journal was ready. @param {any} [opts] */
async function late(opts = { name: 'Mine' }) {
  const p = await edited();
  p.stop.fail = (s) => /^remove .*journal\.jsonl$/.test(s);
  await assert.rejects(p.files.checkpoint(opts), /stopped/);
  p.stop.fail = () => false;
  return p;
}

test('what is not the same checkpoint made again is another one', async () => {
  const names = (/** @type {any} */ p) => checkpointsIn(p.fs.files).map((c) => c.name).sort();
  const p = await late();
  p.session.tools.edit([{ op: 'nudge', args: { ids: ['n/Light/p1/n2'], dx: 5, dy: 0 } }], { why: 'Move it again' });
  await p.files.checkpoint({ name: 'Mine' });
  assert.deepEqual(names(p), ['Mine', 'Mine'], 'the font changed');
  p.run('undo');
  const held = await p.files.checkpoint({ name: 'Mine' });
  assert.equal(names(p).length, 2, 'and changed back: the one that failed');
  assert.equal(held.id, (await p.files.checkpoints())[0].id);
  await p.files.checkpoint({ name: 'Mine' });
  assert.equal(names(p).length, 3, 'one more by hand, now that it was answered');
  await p.files.checkpoint({ name: 'Mine' });
  assert.equal(names(p).length, 4);

  const f = await late();
  f.session.font.familyName = 'Renamed';
  await f.files.checkpoint({ name: 'Mine' });
  assert.equal(names(f).length, 2, 'a project field changed');

  const q = await late();
  await q.files.checkpoint({ name: 'Other' });
  await q.files.checkpoint({ name: 'Mine', why: 'another reason' });
  assert.deepEqual(names(q), ['Mine', 'Mine', 'Other']);
  await q.files.checkpoint({ name: 'Mine' });
  assert.equal(names(q).length, 3, 'the one that failed, others since or not');

  const r = await late(), fresh = page(r.fs);
  await fresh.files.open({ project: r.id });
  await fresh.files.checkpoint({ name: 'Mine' });
  assert.deepEqual(names(r), ['Mine', 'Mine'], 'on a page loaded since, which knows of no failure');
});

test('a checkpoint with no name keeps the name it was first given, and the project opened again on the page keeps one', async () => {
  const p = await late({});
  const [made] = checkpointsIn(p.fs.files), first = { ...made, name: 'Checkpoint 2025-12-11 14:59' };
  // Its name holds the minute it was made in; the second try comes in a later one.
  p.fs.files.set([...p.fs.files.keys()].find((f) => f.endsWith(`checkpoints/${made.id}.json`)), new TextEncoder().encode(JSON.stringify(first)));
  const again = await p.files.checkpoint({});
  assert.deepEqual([again.id, again.checkpoint], [first.id, first.name]);

  const q = await late();
  await q.files.open({ project: q.id, discard: true });
  await q.files.checkpoint({ name: 'Mine' });
  assert.equal(checkpointsIn(q.fs.files).length, 1);
});

test('a restore tried again after its own checkpoint failed late keeps one of those', async () => {
  const p = await edited();
  await p.files.checkpoint({ name: 'Mine' });
  p.session.tools.edit([{ op: 'nudge', args: { ids: ['n/Light/p1/n2'], dx: 5, dy: 0 } }], { why: 'Move it again' });
  p.stop.fail = (s) => /^remove .*journal\.jsonl$/.test(s);
  await assert.rejects(p.files.restore({ checkpoint: 'Mine', caller: 'person' }), /stopped/);
  p.stop.fail = () => false;
  assert.equal((await p.files.restore({ checkpoint: 'Mine', caller: 'person' })).safety, 'Before restore Mine');
  assert.deepEqual(checkpointsIn(p.fs.files).map((c) => c.name).sort(), ['Before restore Mine', 'Mine']);
});

test('a checkpoint saved in the browser, whose linked folder could not be written, is there once when it is made again', async () => {
  const p = await edited();
  const folder = dirHandle();
  p.worker().onerror({ message: 'gone' }); // a handle of this kind cannot be posted to a worker
  await p.files.link(folder, 'folder');
  const { getDirectoryHandle } = folder;
  folder.getDirectoryHandle = async () => { throw new Error('no folder'); };
  await assert.rejects(p.files.checkpoint({ name: 'Mine' }), /no folder/);
  folder.getDirectoryHandle = getDirectoryHandle;
  await p.files.checkpoint({ name: 'Mine' });
  assert.equal(checkpointsIn(p.fs.files).length, 1);
});

test('the binary: a checkpoint whose write to the folder stopped inside any file, twice, is there once and whole when it is made again', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'stemma-checkpoint-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bad = [];
  let stops = 0;
  // Every stop in a folder nobody else changed; in the others one in six, each from its own first.
  const ways = /** @type {const} */ ([['claude-code', false, 0, 1], ['claude-code', true, 1, 6], ['mcp', false, 3, 6], ['mcp', true, 5, 6]]);
  for (const [surface, elsewhere, from, step] of ways) for (let at = from, more = true; more; at += step) {
    const folder = join(dir, `${surface}-${elsewhere}-${at}.stemma`);
    await (await openHost({ folder, family: 'T' })).files.save();
    const host = await openHost({ folder, surface, caller: surface === 'mcp' ? 'mcp' : 'shell' });
    host.session.tools.edit([{ op: 'setWidth', args: { width: 640 } }], { glyph: 'A', why: 'Widen' });
    const make = () => host.run('checkpoint Mine');
    /** The folder's files, once every checkpoint in it is whole and has its objects. */
    const whole = async () => {
      const disk = createNodeFS(folder), files = new Map();
      for (const f of await disk.list()) files.set(f, await disk.read(f));
      // Objects with no checkpoint yet are no harm; a checkpoint without one of its objects is.
      for (const [f, d] of files) if (f.startsWith('history/checkpoints/')) {
        const c = JSON.parse(new TextDecoder().decode(d));
        const hashes = [c.project, ...Object.values(c.glyphs).flatMap((/** @type {any} */ g) => Object.values(g.masters))];
        for (const h of hashes) assert.ok(files.has(`objects/${h.slice(0, 2)}/${h.slice(2)}.${h === c.project ? 'json' : 'glif'}`), 'an object the checkpoint lists');
      }
      return files;
    };
    const first = await withStops(folder, { at }, make);
    more = !!first.error;
    if (more) stops++;
    try {
      await whole();
      if (elsewhere) await writeFile(join(folder, 'NOTES.txt'), 'theirs');
      let again = first.value;
      if (more) {
        const second = await withStops(folder, { at: at % 4 }, make);
        await whole();
        again = second.error ? await make() : second.value;
      }
      const files = await whole();
      const [c, ...others] = checkpointsIn(files);
      assert.deepEqual([again.id, others], [c.id, []]);
      assert.equal(files.has('NOTES.txt'), elsewhere);
      if (!elsewhere) assert.equal(host.session.state.undoStack.length, 1, 'the folder is not taken for changed by somebody else, and read again');
      assert.match(new TextDecoder().decode(files.get('sources/T-Regular.ufo/glyphs/A_.glif')), /width="640"/, 'the edit');
      assert.equal(new TextDecoder().decode(files.get('history/index.jsonl')).split('"why":"Widen"').length, 2, 'the history');
    } catch (err) { bad.push(`${surface}, ${elsewhere}, ${at}: ${/** @type {Error} */ (err).message.split('\n')[0]}`); }
  }
  assert.ok(stops > 40, `${stops} stops`);
  assert.deepEqual([bad.length, bad.slice(0, 6)], [0, []]);
});

test('a checkpoint file that is not whole is named, stops no other one, and is written again by the checkpoint it was for', async () => {
  const p = await late();
  const path = [...p.fs.files.keys()].find((f) => /history\/checkpoints\//.test(f)) ?? '';
  assert.ok(path);
  const file = path.slice(path.indexOf('history/'));
  for (const half of ['{ "id": "01', '{}', 'null', '']) {
    p.fs.files.set(path, new TextEncoder().encode(half));
    assert.deepEqual((await p.files.checkpoints()).map((/** @type {any} */ c) => [c.file, /not whole/.test(c.problem)]), [[file, true]], half);
    await assert.rejects(p.files.restore({ checkpoint: 'Mine', caller: 'person' }), (/** @type {Error} */ err) => /no checkpoint "Mine"/.test(err.message) && err.message.includes(`Not whole, so not restorable: ${file}`));
  }
  const { id } = await p.files.checkpoint({ name: 'Mine' });
  assert.deepEqual((await p.files.checkpoints()).map((/** @type {any} */ c) => [c.id, c.name]), [[id, 'Mine']]);
  assert.ok(path.includes(id));
  p.fs.files.set(path.replace(id, 'broken'), new TextEncoder().encode('{'));
  assert.equal((await p.files.checkpoints()).length, 2);
  assert.equal((await p.files.restore({ checkpoint: 'Mine', caller: 'person' })).restored, 'Mine');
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
