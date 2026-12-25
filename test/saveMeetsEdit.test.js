// A save of the binary that meets a file somebody saves while it runs (#994, item 1): it looks at every file it is about to
// replace before it writes the first, so what changed by then is compared like any other change, and nothing is half applied.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp, { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { openHost } from '../bin/host.mjs';
import { createMemoryFS } from '../src/store/fs.js';
import { syncToLinked } from '../src/store/storeLinked.js';

/** Every file of the folder but cache/, by path. @param {string} folder */
async function filesOf(folder) {
  const names = (await readdir(folder, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(folder.length + 1)).filter((p) => !p.startsWith('cache/')).sort();
  return new Map(await Promise.all(names.map(async (p) => /** @type {[string, string]} */ ([p, await readFile(join(folder, p), 'latin1')]))));
}

/** The files of the folder that were read so far, in order. @type {string[]} */
let readsSoFar = [];

/** Runs fn, and edit once just before the at-th read of a file in the folder. @param {string} folder @param {number} at @param {() => Promise<void>} edit @param {() => Promise<any>} fn */
async function editAtRead(folder, at, edit, fn) {
  const { readFile: read } = fsp;
  const roots = [folder, await fsp.realpath(folder)];
  readsSoFar = [];
  /** @type {any} */ (fsp).readFile = async (/** @type {any} */ p, /** @type {any} */ o) => {
    const base = roots.find((r) => String(p).startsWith(r));
    if (base && readsSoFar.push(String(p).slice(base.length + 1)) === at + 1) await edit();
    return read(p, o);
  };
  syncBuiltinESMExports();
  try { return { value: await fn(), error: null, reads: readsSoFar }; } catch (error) { return { value: null, error: /** @type {Error} */ (error), reads: readsSoFar }; } finally {
    Object.assign(fsp, { readFile: read });
    syncBuiltinESMExports();
  }
}

const UFO = 'sources/Meets-Regular.ufo/glyphs';
/** A project on disk whose session has changed a, given b another name and not saved. @param {import('node:test').TestContext} t @param {string} [to] @param {(folder: string) => Promise<void>} [before] what is done to the folder before the session opens it */
async function unsaved(t, to = 'b.alt', before) {
  const dir = await mkdtemp(join(tmpdir(), 'stemma-meets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const folder = join(dir, 'Meets.stemma');
  let host = await openHost({ folder, family: 'Meets', onStopped: () => {} });
  await host.run('edit [{"op":"createGlyph","args":{"glyph":"a"}},{"op":"createGlyph","args":{"glyph":"b"}}] --glyph a');
  await host.files.save();
  if (before) { await before(folder); host = await openHost({ folder, onStopped: () => {} }); }
  await host.run('edit [{"op":"setWidth","args":{"width":333}}] --glyph a');
  await host.run(`edit [{"op":"renameGlyph","args":{"glyph":"b","to":"${to}"}}] --glyph b`);
  return { folder, host };
}
/** Somebody else gives a glyph a new width on disk. @param {string} folder @param {string} file @param {number} width */
const widen = async (folder, file, width) => {
  const path = join(folder, UFO, file), was = await readFile(path, 'utf8');
  const now = was.replace(/<advance[^>]*>/, `<advance width="${width}"/>`);
  assert.notEqual(now, was);
  await writeFile(path, now);
};
const widthIn = (/** @type {string | undefined} */ glif) => /width="(\d+)"/.exec(glif ?? '')?.[1];

/**
 * What a save that nobody meets reads: names, each file in order; look, where the look before the first write begins. From there on a
 * save reads each file it writes twice: all of them, and then each right before it is written.
 * @param {import('node:test').TestContext} t @param {Parameters<typeof unsaved>[1]} [to] @param {Parameters<typeof unsaved>[2]} [before]
 */
async function dryRun(t, to, before) {
  const { folder, host } = await unsaved(t, to, before), { writeFile: write } = fsp;
  let first = 0;
  /** @type {any} */ (fsp).writeFile = async (/** @type {any} */ p, /** @type {any} */ ...rest) => { if (String(p).includes('Meets.stemma')) first ||= readsSoFar.length; return write(p, .../** @type {[any]} */ (rest)); };
  const { error, reads: names } = await editAtRead(folder, Infinity, async () => {}, () => host.files.save()).finally(() => { Object.assign(fsp, { writeFile: write }); syncBuiltinESMExports(); });
  assert.equal(error, null);
  const held = names.length - first + 1, look = first - 1 - held;
  assert.equal(names.filter((p) => p === `${UFO}/b.glif`).length, 5, 'three times before the look, in the look and right before it goes; one fewer means that the look is gone');
  if (!before) assert.deepEqual(names.slice(look, look + held), names.slice(look + held), 'the look, and then one file after the other');
  return { names, look, held, last: names.length - 1 };
}

test('a glyph this session changed too, saved by somebody else while a save runs: theirs stays and nothing is half applied', async (t) => {
  let refused = 0;
  const { look, held, last } = await dryRun(t);
  for (let at = look - held; at <= last; at++) {
    const { folder, host } = await unsaved(t);
    const before = await filesOf(folder);
    let edited = false;
    const { error } = await editAtRead(folder, at, async () => {
      if (widthIn((await filesOf(folder)).get(`${UFO}/a.glif`)) === '333') return; // the save has written its own already
      await widen(folder, 'a.glif', 777);
      edited = true;
    }, () => host.files.save());
    const after = await filesOf(folder);
    if (!edited) { assert.equal(error, null); assert.equal(widthIn(after.get(`${UFO}/a.glif`)), '333'); continue; }
    refused++;
    assert.match(String(error?.message), /a\.glif changed on disk since this session read the folder .* so nothing was written/, `read ${at}`);
    assert.match(String(error?.message), /are not in the folder and were dropped: .*renameGlyph/);
    // But for that glyph the folder is byte for byte as it was, so the rename is not half there.
    assert.equal(widthIn(after.get(`${UFO}/a.glif`)), '777');
    for (const p of new Set([...before.keys(), ...after.keys()])) if (p !== `${UFO}/a.glif`) assert.equal(after.get(p), before.get(p), `${p}, read ${at}`);
  }
  assert.ok(refused > 2 * held, `${refused} refused`);
});

test('a glyph this session did not touch, saved by somebody else while a save runs, is taken in with the save', async (t) => {
  const { look, held, last } = await dryRun(t);
  for (let at = look - held; at <= last; at += 4) {
    const { folder, host } = await unsaved(t);
    const { error } = await editAtRead(folder, at, () => widen(folder, 'C_.glif', 777), () => host.files.save());
    assert.equal(error, null, `read ${at}`);
    const after = await filesOf(folder);
    assert.deepEqual([widthIn(after.get(`${UFO}/C_.glif`)), widthIn(after.get(`${UFO}/a.glif`)), after.has(`${UFO}/b.alt.glif`), after.has(`${UFO}/b.glif`)], ['777', '333', true, false], `read ${at}`);
    await host.files.save();
    assert.equal(widthIn((await filesOf(folder)).get(`${UFO}/C_.glif`)), '777', 'the next save leaves it too');
  }
});

/** Counts the files written while fn runs. @param {() => Promise<any>} fn */
async function writesIn(fn) {
  const { writeFile: write } = fsp;
  let n = 0;
  /** @type {any} */ (fsp).writeFile = async (/** @type {any} */ p, /** @type {any} */ ...rest) => { if (String(p).endsWith('.stemma-tmp')) n++; return write(p, .../** @type {[any]} */ (rest)); };
  syncBuiltinESMExports();
  try { await fn(); return n; } finally { Object.assign(fsp, { writeFile: write }); syncBuiltinESMExports(); }
}

test('a file that changed since the save compared it is found before anything is written', async (t) => {
  const { folder, host } = await unsaved(t), { look } = await dryRun(t);
  // The last file the save would come to, at the first read after the comparing.
  const n = await writesIn(async () => {
    const { error } = await editAtRead(folder, look, () => widen(folder, 'b.glif', 777), () => host.files.save());
    assert.match(String(error?.message), /b\.glif changed on disk since this session read the folder .* so nothing was written/);
  });
  assert.equal(n, 0);
});

test('a save that had written all but its last file puts everything back: replaced, new and removed', async (t) => {
  for (const [what, more] of [['one rename', ''], ['two', 'edit [{"op":"renameGlyph","args":{"glyph":"a","to":"a.alt"}}] --glyph a']]) {
    const ready = async () => { const u = await unsaved(t); if (more) await u.host.run(more); return u; };
    const dry = await ready(), { reads } = await editAtRead(dry.folder, Infinity, async () => {}, () => dry.host.files.save());
    const { folder, host } = await ready(), before = await filesOf(folder);
    assert.equal(reads.at(-1), `${UFO}/b.glif`);
    let atEdit = new Map();
    const { error } = await editAtRead(folder, reads.length - 1, async () => { atEdit = await filesOf(folder); await widen(folder, 'b.glif', 777); }, () => host.files.save());
    assert.match(String(error?.message), /b\.glif changed on disk since this session read the folder .* so nothing was written/);
    assert.deepEqual([atEdit.has(`${UFO}/b.alt.glif`), atEdit.has(`${UFO}/a.glif`)], [true, !more], 'a new file was there, and with two renames one was gone');
    const after = await filesOf(folder);
    assert.equal(widthIn(after.get(`${UFO}/b.glif`)), '777');
    for (const p of new Set([...before.keys(), ...after.keys()])) if (p !== `${UFO}/b.glif`) assert.equal(after.get(p), before.get(p), `${p}, ${what}`);
  }
});

test('originals/ keeps what the save gave it, and what was gone there is said to be back', async (t) => {
  const mark = async (/** @type {string} */ folder) => {
    const path = join(folder, UFO, 'a.glif'), was = await readFile(path, 'utf8');
    assert.match(was, /<advance/);
    await writeFile(path, was.replace('<advance', '<!-- mine --><advance'));
  };
  const kept = (/** @type {Map<string, string>} */ files) => [...files].filter(([p]) => p.startsWith('originals/'));
  /** Somebody saves b right before the save comes to it. */
  const meet = async (/** @type {string} */ folder, /** @type {any} */ host, /** @type {number} */ at) => editAtRead(folder, at, () => widen(folder, 'b.glif', 777), () => host.files.save());
  const { last } = await dryRun(t, undefined, mark);
  const { folder, host } = await unsaved(t, undefined, mark), before = await filesOf(folder);
  const { error } = await meet(folder, host, last);
  assert.match(String(error?.message), /so nothing was written/);
  const after = await filesOf(folder);
  assert.equal(kept(after).length, 3, 'the .gitignore, the record and the text with the comment');
  for (const [p, text] of before) if (p !== `${UFO}/b.glif`) assert.equal(after.get(p), text, p);

  // A kept file that the folder lost comes back with the try that was put back, and the refusal says so.
  const again = async () => {
    const u = await unsaved(t, undefined, mark);
    await u.host.files.save();
    await u.host.run('edit [{"op":"setWidth","args":{"width":444}}] --glyph a');
    await u.host.run('edit [{"op":"setWidth","args":{"width":444}}] --glyph C');
    const [file] = kept(await filesOf(u.folder)).find(([p]) => p.endsWith('.glif')) ?? [''];
    await rm(join(u.folder, file));
    return { ...u, file };
  };
  const dry = await again(), { reads } = await editAtRead(dry.folder, Infinity, async () => {}, () => dry.host.files.save());
  const u = await again(), at = reads.lastIndexOf(`${UFO}/C_.glif`);
  const r = await editAtRead(u.folder, at, () => widen(u.folder, 'C_.glif', 777), () => u.host.files.save());
  assert.match(String(r.error?.message), /none of its changes were written\. What was gone from originals\/ there is back\./);
  assert.ok((await filesOf(u.folder)).has(u.file));
});

test('what somebody saved over a file the save had written stays, when the rest is put back', async (t) => {
  const { folder, host } = await unsaved(t);
  const { last } = await dryRun(t);
  const { error } = await editAtRead(folder, last, async () => { await widen(folder, 'a.glif', 555); await widen(folder, 'b.glif', 777); }, () => host.files.save());
  assert.match(String(error?.message), /changed on disk/);
  const after = await filesOf(folder);
  assert.deepEqual([widthIn(after.get(`${UFO}/a.glif`)), widthIn(after.get(`${UFO}/b.glif`))], ['555', '777']);
});

test('a save that the disk stops at any write to the font leaves no glyph list naming a file that is not there, and the next one finishes it (#994)', async (t) => {
  for (const to of ['b.alt', 'zz']) {
    let stopped = 0;
    for (let at = 0, done = false; !done; at++) {
      const { folder, host } = await unsaved(t, to), { writeFile: write } = fsp;
      let n = 0;
      /** @type {any} */ (fsp).writeFile = async (/** @type {any} */ p, /** @type {any} */ ...rest) => {
        if (/\.ufo\//.test(String(p)) && String(p).includes('Meets.stemma') && n++ >= at) throw Object.assign(new Error('no room'), { code: 'ENOSPC' });
        return write(p, .../** @type {[any]} */ (rest));
      };
      syncBuiltinESMExports();
      const error = await host.files.save().then(() => null, (/** @type {Error} */ e) => e).finally(() => { Object.assign(fsp, { writeFile: write }); syncBuiltinESMExports(); });
      done = !error;
      const what = `${to}, stopped at write ${at}`, after = await filesOf(folder);
      const named = [...(after.get(`${UFO}/contents.plist`) ?? '').matchAll(/<string>([^<]+)<\/string>/g)].map((m) => m[1]);
      assert.ok(named.length > 20, what);
      for (const file of named) assert.ok(after.has(`${UFO}/${file}`), `${what}: contents.plist names ${file}`);
      if (!error) continue;
      stopped++;
      await host.files.save();
      const again = await openHost({ folder, onStopped: () => {} });
      assert.deepEqual([!!again.session.font.glyphs[to], !!again.session.font.glyphs.b], [true, false], `${what}, saved again`);
    }
    assert.ok(stopped >= 3, `${stopped} stops with ${to}`);
  }
});

test('a sync writes a new file before the list that names it, one there after those, and a checkpoint last (#994)', async () => {
  const P = 'sources/P.designspace', Z = 'sources/Zed.ufo', N = 'sources/New.ufo';
  const master = (/** @type {string} */ ufo) => ({ [`${ufo}/layercontents.plist`]: '1', [`${ufo}/glyphs/contents.plist`]: '1', [`${ufo}/glyphs/z.glif`]: '1', [`${ufo}/zz/contents.plist`]: '1', [`${ufo}/zz/z.glif`]: '1' });
  /** What a list goes after. @param {string} ufo @returns {[string, string][]} */
  const orderIn = (ufo) => [...['glyphs', 'zz'].flatMap((layer) => /** @type {[string, string][]} */ ([[`${ufo}/${layer}/z.glif`, `${ufo}/${layer}/contents.plist`], [`${ufo}/${layer}/contents.plist`, `${ufo}/layercontents.plist`]])), [`${ufo}/layercontents.plist`, P]];
  const fs = createMemoryFS(), disk = createMemoryFS();
  const synced = async (/** @type {Record<string, string>} */ files, /** @type {[string, string][]} */ order) => {
    for (const [p, text] of Object.entries(files)) await fs.write(`P.stemma/${p}`, text);
    const { written } = await syncToLinked(fs, disk);
    assert.deepEqual([...written].sort(), Object.keys(files).sort());
    for (const [first, then] of order) assert.ok(written.indexOf(first) < written.indexOf(then), `${first} before ${then}`);
    assert.equal(written.at(-1), Object.keys(files).at(-1), 'the checkpoint is last');
  };
  // To an empty folder, with names that sort the wrong way round.
  await synced({ 'stemma.json': '1', [P]: '1', ...master(Z), 'history/objects/1': '1', 'history/checkpoints/1.json': '1' }, [...orderIn(Z), [P, 'stemma.json']]);
  // A new layer in the master that is there, a new master, and a glyph that takes the file of one that gets a new file.
  await synced({ 'stemma.json': '2', [P]: '2', [`${Z}/layercontents.plist`]: '2', [`${Z}/more/contents.plist`]: '1', [`${Z}/more/z.glif`]: '1', [`${Z}/glyphs/z.glif`]: '2', [`${Z}/glyphs/zz.glif`]: '1', [`${Z}/glyphs/contents.plist`]: '2', ...master(N), 'history/objects/2': '1', 'history/checkpoints/2.json': '1' },
    [...orderIn(N), [`${Z}/glyphs/zz.glif`, `${Z}/glyphs/z.glif`], [`${Z}/more/z.glif`, `${Z}/more/contents.plist`], [`${Z}/more/contents.plist`, `${Z}/layercontents.plist`]]);
});

test('a first save that the disk stops at any write leaves no project, or one that opens whole (#994)', async (t) => {
  const { writeFile: write } = fsp;
  let stopped = 0, opened = 0;
  for (let at = 0, done = false; !done; at++) {
    const dir = await mkdtemp(join(tmpdir(), 'stemma-first-')), folder = join(dir, 'First.stemma');
    t.after(() => rm(dir, { recursive: true, force: true }));
    let n = 0;
    /** @type {any} */ (fsp).writeFile = async (/** @type {any} */ p, /** @type {any} */ ...rest) => {
      if (String(p).includes('First.stemma') && n++ >= at) throw Object.assign(new Error('no room'), { code: 'ENOSPC' });
      return write(p, .../** @type {[any]} */ (rest));
    };
    syncBuiltinESMExports();
    done = await openHost({ folder, family: 'First', onStopped: () => {} }).then(() => true, () => false).finally(() => { Object.assign(fsp, { writeFile: write }); syncBuiltinESMExports(); });
    if (!done) stopped++;
    const there = await readFile(join(folder, 'stemma.json')).then(() => true, () => false);
    if (!there) { await assert.rejects(openHost({ folder, onStopped: () => {} }), `stopped at write ${at}`); continue; }
    opened++;
    const { session } = await openHost({ folder, onStopped: () => {} });
    assert.ok(Object.keys(session.font.glyphs).length > 20, `stopped at write ${at}`);
  }
  assert.ok(stopped > 20 && opened >= 1, `${stopped} stops, ${opened} opened`);
});

test('where a file cannot be put back, no glyph list names a file that is gone, and the error counts what stayed', async (t) => {
  // Somebody saves a file just before the save comes to it, and from then on nothing can be written, while files can still be removed.
  // b.alt sorts before the list that names it, and zz after.
  for (const to of ['b.alt', 'zz']) for (const clash of [`${UFO}/b.glif`, 'sources/Meets-Regular.ufo/lib.plist']) {
    const what = `${to}, ${clash}`, { names, look, held } = await dryRun(t, to), at = names.lastIndexOf(clash);
    assert.ok(at >= look + held, what);
    const { folder, host } = await unsaved(t, to), { writeFile: write } = fsp;
    const { error } = await editAtRead(folder, at, async () => {
      const path = join(folder, clash);
      await write(path, `${await readFile(path, 'utf8')}\n`);
      /** @type {any} */ (fsp).writeFile = async () => { throw Object.assign(new Error('no room'), { code: 'ENOSPC' }); };
      syncBuiltinESMExports();
    }, () => host.files.save()).finally(() => { Object.assign(fsp, { writeFile: write }); syncBuiltinESMExports(); });
    assert.match(String(error?.message), /changed on disk while this save ran, so it was left as it is, and \d+ other files were written before it\. Save again\.$/, what);
    const after = await filesOf(folder);
    const named = [...(after.get(`${UFO}/contents.plist`) ?? '').matchAll(/<string>([^<]+)<\/string>/g)].map((m) => m[1]);
    assert.ok(named.length > 20);
    for (const file of named) assert.ok(after.has(`${UFO}/${file}`), `${what}: contents.plist names ${file}`);
    // The next save meets their change like any other, and says that the edits are partly there. The glyph is still in the font.
    await host.files.save().catch((/** @type {Error} */ e) => assert.match(e.message, /changed on disk .* are only partly in the folder/, what));
    assert.ok(host.session.font.glyphs[to] || host.session.font.glyphs.b, what);
  }
});
