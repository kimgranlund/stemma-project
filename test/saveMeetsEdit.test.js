// A save of the binary that meets a file somebody saves while it runs (#994, item 1): it looks at every file it is about to
// replace before it writes the first, so what changed by then is compared like any other change, and nothing is half applied.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { openHost } from '../bin/host.mjs';

/** Every file of the folder but cache/, by path. @param {string} folder */
async function filesOf(folder) {
  const names = (await readdir(folder, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(folder.length + 1)).filter((p) => !p.startsWith('cache/')).sort();
  return new Map(await Promise.all(names.map(async (p) => /** @type {[string, string]} */ ([p, await readFile(join(folder, p), 'latin1')]))));
}

/** The file read last, by its path in the folder. */
let lastRead = '';
/** How many files of the folder were read so far. */
let readsSoFar = 0;

/** Runs fn, and edit once just before the at-th read of a file in the folder. @param {string} folder @param {number} at @param {() => Promise<void>} edit @param {() => Promise<any>} fn */
async function editAtRead(folder, at, edit, fn) {
  const { readFile: read } = fsp;
  const roots = [folder, await fsp.realpath(folder)];
  readsSoFar = 0;
  lastRead = '';
  /** @type {any} */ (fsp).readFile = async (/** @type {any} */ p, /** @type {any} */ o) => {
    const base = roots.find((r) => String(p).startsWith(r));
    if (base) lastRead = String(p).slice(base.length + 1);
    if (base && readsSoFar++ === at) await edit();
    return read(p, o);
  };
  syncBuiltinESMExports();
  try { return { value: await fn(), error: null, reads: readsSoFar }; } catch (error) { return { value: null, error: /** @type {Error} */ (error), reads: readsSoFar }; } finally {
    Object.assign(fsp, { readFile: read });
    syncBuiltinESMExports();
  }
}

const UFO = 'sources/Meets-Regular.ufo/glyphs';
/** A project on disk whose session has changed a, renamed b to b.alt and not saved. @param {import('node:test').TestContext} t */
async function unsaved(t) {
  const dir = await mkdtemp(join(tmpdir(), 'stemma-meets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const folder = join(dir, 'Meets.stemma');
  const host = await openHost({ folder, family: 'Meets', onStopped: () => {} });
  await host.run('edit [{"op":"createGlyph","args":{"glyph":"a"}},{"op":"createGlyph","args":{"glyph":"b"}}] --glyph a');
  await host.files.save();
  await host.run('edit [{"op":"setWidth","args":{"width":333}}] --glyph a');
  await host.run('edit [{"op":"renameGlyph","args":{"glyph":"b","to":"b.alt"}}] --glyph b');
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

/** The reads of a save from the end of the comparing on: the look before the first write, and the one before each. @param {import('node:test').TestContext} t */
async function lastReads(t) {
  const { folder, host } = await unsaved(t);
  const { reads } = await editAtRead(folder, Infinity, async () => {}, () => host.files.save());
  return Array.from({ length: 26 }, (_, i) => reads - 26 + i);
}

test('a glyph this session changed too, saved by somebody else while a save runs: theirs stays and nothing is half applied', async (t) => {
  let refused = 0;
  for (const at of await lastReads(t)) {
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
  assert.ok(refused >= 10, `${refused} refused`);
});

test('a glyph this session did not touch, saved by somebody else while a save runs, is taken in with the save', async (t) => {
  for (const at of (await lastReads(t)).filter((_, i) => i % 4 === 0)) {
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
  const { folder, host } = await unsaved(t);
  const { readFile: read } = fsp;
  let times = 0;
  // Read with the folder, by the comparing and once more after it; somebody saves it right then. It is the last file the save would come to.
  /** @type {any} */ (fsp).readFile = async (/** @type {any} */ p, /** @type {any} */ o) => {
    const bytes = await read(p, o);
    if (String(p).endsWith('/b.glif') && ++times === 3) await widen(folder, 'b.glif', 777);
    return bytes;
  };
  syncBuiltinESMExports();
  try {
    const n = await writesIn(() => assert.rejects(host.files.save(), /b\.glif changed on disk since this session read the folder .* so nothing was written/));
    assert.equal(n, 0);
  } finally { Object.assign(fsp, { readFile: read }); syncBuiltinESMExports(); }
});

test('what somebody saved over a file the save had written stays, when the rest is put back', async (t) => {
  const { folder, host } = await unsaved(t);
  const at = /** @type {number} */ ((await lastReads(t)).at(-1));
  const { error } = await editAtRead(folder, at, async () => { await widen(folder, 'a.glif', 555); await widen(folder, 'b.glif', 777); }, () => host.files.save());
  assert.match(String(error?.message), /changed on disk/);
  const after = await filesOf(folder);
  assert.deepEqual([widthIn(after.get(`${UFO}/a.glif`)), widthIn(after.get(`${UFO}/b.glif`))], ['555', '777']);
});

test('where a file cannot be put back, those written before it stay too, and the error counts them', async (t) => {
  // Somebody saves the last file just before the save writes it, and from then on nothing can be written.
  const { folder, host } = await unsaved(t);
  const at = /** @type {number} */ ((await lastReads(t)).at(-1));
  const { writeFile: write } = fsp;
  let last = '';
  const { error } = await editAtRead(folder, at, async () => {
    const path = join(folder, last = lastRead);
    await write(path, `${await readFile(path, 'utf8')}\n`);
    /** @type {any} */ (fsp).writeFile = async () => { throw Object.assign(new Error('no room'), { code: 'ENOSPC' }); };
    syncBuiltinESMExports();
  }, () => host.files.save()).finally(() => { Object.assign(fsp, { writeFile: write }); syncBuiltinESMExports(); });
  assert.equal(last, `${UFO}/b.glif`, 'the file the rename takes away goes last');
  assert.match(String(error?.message), /b\.glif changed on disk while this save ran, so it was left as it is, and \d+ other files were written before it\. Save again\.$/);
  const after = await filesOf(folder);
  const named = [...(after.get(`${UFO}/contents.plist`) ?? '').matchAll(/<string>([^<]+)<\/string>/g)].map((m) => m[1]);
  assert.ok(named.length > 20);
  for (const file of named) assert.ok(after.has(`${UFO}/${file}`), `contents.plist names ${file}`);
  // The next save meets their b as a change like any other, and says that the edits are partly there.
  await assert.rejects(host.files.save(), /b\.glif changed on disk .* are only partly in the folder/);
});
