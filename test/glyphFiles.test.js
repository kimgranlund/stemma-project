// A glyph file its folder's contents.plist does not list is not Stemma's (src/store/glyphFiles.js, #872): a save
// keeps it byte for byte, a new glyph does not write over it, and an open says it is there. What Stemma wrote for
// a glyph since deleted or renamed still goes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSampleFont } from '../src/data/sampleFont.js';
import { ensureGlyphIds } from '../src/core/ids.js';
import { createMemoryFS } from '../src/store/fs.js';
import { problemLine } from '../src/store/openingReport.js';
import { loadProject, saveProject, savedState } from '../src/store/project.js';
import { createProjectStore } from '../src/store/store.js';
import { useSurface } from '../src/surfaces/index.js';
import { createNodeFS, openHost } from '../bin/host.mjs';
import { setup } from './support/files.js';

const BIN = new URL('../bin/stemma.mjs', import.meta.url).pathname;
const UFO = 'StemmaTest.stemma/sources/StemmaTest-Light.ufo';
const SMART = `${UFO}/glyphs.com.stemma.smart.1`;
const MINE = '<?xml version="1.0"?>\n<glyph name="mine" format="2"><!-- mine --></glyph>\n';
const read = (/** @type {any} */ fs, /** @type {string} */ p) => { const d = fs.files.get(p); return d && new TextDecoder().decode(d); };
const put = (/** @type {any} */ fs, /** @type {string} */ p, text = MINE) => fs.files.set(p, new TextEncoder().encode(text));
const unlisted = (/** @type {any} */ report) => report.problems.filter((/** @type {any} */ p) => /does not read/.test(p.problem)).map((/** @type {any} */ p) => p.file);
/** A font with one more glyph, drawn as v. @param {any} font @param {string} name */
const withGlyph = (font, name) => ({ ...font, glyphs: { ...font.glyphs, [name]: { ...structuredClone(font.glyphs.v), name, id: undefined, unicodes: [] } } });
const without = (/** @type {any} */ font, /** @type {string} */ name) => ({ ...font, glyphs: Object.fromEntries(Object.entries(font.glyphs).filter(([n]) => n !== name)) });

/** The sample font with a smart layer and an intermediate layer of n and v in Light. */
function layeredFont() {
  const font = /** @type {any} */ (createSampleFont());
  ensureGlyphIds(font);
  font.designspace = { axes: [{ id: 'axis1', tag: 'wght', name: 'Weight', minimum: 300, default: 300, maximum: 700, inner: '' }], instances: [], intermediates: [{ id: 'i1', name: 'mid', master: 'm-light', location: { wght: 500 }, layer: 'glyphs.mid' }] };
  for (const name of ['n', 'v']) {
    const g = font.glyphs[name], light = g.layers['m-light'];
    font.glyphs[name] = { ...g, axes: [{ name: 'Height', min: 0, max: 100 }], smartLayers: { 'm-light': [{ ...structuredClone(light), smartId: 's1', location: { Height: 0 } }] }, intermediates: { i1: { ...structuredClone(light), masterId: 'm-light' } } };
  }
  return font;
}

for (const [where, dir] of [['the glyphs', `${UFO}/glyphs`], ['a smart layer', SMART], ['an intermediate layer', `${UFO}/glyphs.mid`]]) {
  test(`${where}: an unlisted file is said and kept, and a glyph that would take its name gets another, the same at each save`, async () => {
    const fs = createMemoryFS();
    await saveProject(fs, without(layeredFont(), 'v'));
    put(fs, `${dir}/v.glif`);
    const { font, report } = await loadProject(fs);
    assert.deepEqual(unlisted(report), [`${dir}/v.glif`]);
    assert.ok(!report.problems.some((/** @type {any} */ p) => p.altered));
    const v = { ...font, glyphs: { ...font.glyphs, v: layeredFont().glyphs.v } };
    for (let i = 0; i < 2; i++) {
      const r = await saveProject(fs, v);
      assert.deepEqual(r.removed, []);
      assert.equal(read(fs, `${dir}/v.glif`), MINE);
      assert.match(read(fs, `${dir}/v000000000000001.glif`) ?? '', /name="v"/);
      if (i) assert.deepEqual(r.written, []);
    }
    const back = await loadProject(fs);
    assert.ok(back.font.glyphs.v.layers['m-light'].paths.length);
    assert.deepEqual((await saveProject(fs, without(back.font, 'v'))).removed.filter((/** @type {string} */ p) => p.startsWith(`${dir}/`)), [`${dir}/v000000000000001.glif`]);
    assert.equal(read(fs, `${dir}/v.glif`), MINE);
  });
}

test('a deleted glyph loses its file in every layer, a renamed one its old file, and undo with a save brings the file back under its name', async () => {
  const fs = createMemoryFS();
  const store = createProjectStore(fs, { remember: true, locks: null });
  const first = await store.save({ font: layeredFont() });
  const { font } = await store.load({ projectId: first.projectId });
  const at = (/** @type {string} */ p) => `projects/${first.projectId}/${p}`;
  const files = [`${UFO}/glyphs/v.glif`, `${SMART}/v.glif`, `${UFO}/glyphs.mid/v.glif`];
  const was = files.map((p) => read(fs, at(p)));
  assert.ok(was.every(Boolean));
  for (const gone of [without(font, 'v'), { ...font, glyphs: Object.fromEntries(Object.entries(font.glyphs).map(([n, g]) => (n === 'v' ? ['w', { ...g, name: 'w' }] : [n, g]))) }]) {
    await store.save({ font: gone });
    for (const p of files) assert.equal(read(fs, at(p)), undefined, p);
    await store.save({ font });
    assert.deepEqual(files.map((p) => read(fs, at(p))), was);
  }
  // A glyph made and deleted in this session, which the listing read at the open never named.
  await store.save({ font: withGlyph(font, 'w') });
  assert.ok(read(fs, at(`${UFO}/glyphs/w.glif`)));
  await store.save({ font });
  assert.equal(read(fs, at(`${UFO}/glyphs/w.glif`)), undefined);
  assert.deepEqual(unlisted((await store.load({ projectId: first.projectId })).report), []);
});

test('a smart layer no longer used goes, except a file in it nobody listed', async () => {
  const fs = createMemoryFS();
  await saveProject(fs, layeredFont());
  put(fs, `${SMART}/mine.glif`);
  put(fs, `${SMART}/layerinfo.plist`, '<plist version="1.0"><dict><key>color</key><string>1,0,0,1</string></dict></plist>');
  const { font } = await loadProject(fs);
  await saveProject(fs, font);
  assert.ok(read(fs, `${SMART}/layerinfo.plist`), 'the layer is in use, so what another tool says of it stays');
  await saveProject(fs, { ...font, glyphs: Object.fromEntries(Object.entries(font.glyphs).map(([n, { smartLayers, ...g }]) => [n, g])) });
  assert.deepEqual([...fs.files.keys()].filter((p) => p.startsWith(SMART)), [`${SMART}/mine.glif`]);
  assert.equal(read(fs, `${SMART}/mine.glif`), MINE);
  assert.deepEqual(unlisted((await loadProject(fs)).report), [`${SMART}/mine.glif`]);
});

test('a glyph whose own file is missing was not deleted here, so its smart and intermediate drawings stay', async () => {
  const fs = createMemoryFS();
  await saveProject(fs, layeredFont());
  const files = [`${SMART}/v.glif`, `${UFO}/glyphs.mid/v.glif`], was = files.map((p) => read(fs, p));
  for (const m of ['Light', 'Bold']) fs.files.delete(`StemmaTest.stemma/sources/StemmaTest-${m}.ufo/glyphs/v.glif`);
  // A UFO beside them that is no master has a v, which says nothing of this font.
  put(fs, 'StemmaTest.stemma/sources/Italic.ufo/glyphs/v.glif');
  put(fs, 'StemmaTest.stemma/sources/Italic.ufo/glyphs/mine.glif');
  put(fs, 'StemmaTest.stemma/sources/Italic.ufo/glyphs/contents.plist', '<plist version="1.0"><dict><key>v</key><string>v.glif</string></dict></plist>');
  const { font } = await loadProject(fs);
  assert.ok(!font.glyphs.v);
  for (let i = 0; i < 2; i++) await saveProject(fs, font);
  assert.deepEqual(files.map((p) => read(fs, p)), was);
  const { report } = await loadProject(fs);
  assert.deepEqual(unlisted(report).sort(), [...files].sort());
  for (const p of report.problems) assert.match(p.problem, /for a glyph also drawn in the glyphs folder, and the folder in layercontents\.plist, or delete it$/);
});

test('two listed files whose names differ in case alone keep them, also beside an unlisted one', async () => {
  for (const other of [null, 'V.glif']) {
    const fs = createMemoryFS();
    await saveProject(fs, createSampleFont());
    if (other) put(fs, `${UFO}/glyphs/${other}`);
    else {
      // n in N.glif and v in n.glif.
      const dir = `${UFO}/glyphs`, contents = read(fs, `${dir}/contents.plist`) ?? '';
      put(fs, `${dir}/N.glif`, read(fs, `${dir}/n.glif`));
      put(fs, `${dir}/n.glif`, read(fs, `${dir}/v.glif`));
      fs.files.delete(`${dir}/v.glif`);
      put(fs, `${dir}/contents.plist`, contents.replace('<string>n.glif', '<string>N.glif').replace('<string>v.glif', '<string>n.glif'));
    }
    const { font } = await loadProject(fs);
    const r = await saveProject(fs, font);
    assert.deepEqual([r.written, r.removed], [[], []], String(other));
  }
});

test('a file put back before an undo is not written over', async () => {
  for (const name of ['v.glif', 'V.glif']) {
    const fs = createMemoryFS();
    await saveProject(fs, createSampleFont());
    const { font } = await loadProject(fs);
    await saveProject(fs, without(font, 'v'));
    put(fs, `${UFO}/glyphs/${name}`);
    await saveProject(fs, font);
    assert.equal(read(fs, `${UFO}/glyphs/${name}`), MINE);
    assert.match(read(fs, `${UFO}/glyphs/v000000000000001.glif`) ?? '', /name="v"/);
  }
});

test('a new glyph\'s file name is compared in lower case with an unlisted one', async () => {
  const fs = createMemoryFS();
  await saveProject(fs, createSampleFont());
  put(fs, `${UFO}/glyphs/ZED.glif`);
  const { font } = await loadProject(fs);
  await saveProject(fs, withGlyph(font, 'zed'));
  assert.ok(read(fs, `${UFO}/glyphs/zed000000000000001.glif`) && !read(fs, `${UFO}/glyphs/zed.glif`));
});

test('a contents.plist whose remembered bytes are empty is read again, so its glyphs keep their files', async () => {
  const fs = createMemoryFS(), known = savedState();
  await saveProject(fs, createSampleFont(), { known });
  const { font } = await loadProject(fs);
  known.disk?.set(`${UFO}/glyphs/contents.plist`, new Uint8Array(0));
  const r = await saveProject(fs, without(font, 'v'), { known });
  assert.equal(r.full, false, 'the save trusts what it remembers');
  assert.ok(r.removed.includes(`${UFO}/glyphs/v.glif`));
  assert.ok(read(fs, `${UFO}/glyphs/n.glif`) && ![...fs.files.keys()].some((p) => /0001\.glif$/.test(p)));
});

test('a save after one that stopped part way still removes what that one was to remove, and nothing else', async () => {
  for (const undo of [false, true]) {
    const fs = createMemoryFS();
    await saveProject(fs, createSampleFont());
    put(fs, `${UFO}/glyphs/mine.glif`);
    const { font } = await loadProject(fs);
    const { remove } = fs;
    fs.remove = async () => { throw new Error('stopped'); };
    await assert.rejects(saveProject(fs, without(font, 'v')), /stopped/);
    fs.remove = remove;
    assert.ok(read(fs, `${UFO}/glyphs/v.glif`) && !/<key>v<\/key>/.test(read(fs, `${UFO}/glyphs/contents.plist`) ?? ''), 'the listing is written and the file still there');
    await saveProject(fs, undo ? font : without(font, 'v'));
    assert.equal(!!read(fs, `${UFO}/glyphs/v.glif`), undo);
    assert.ok(![...fs.files.keys()].some((p) => /v0+1\.glif$/.test(p)));
    assert.equal(read(fs, `${UFO}/glyphs/mine.glif`), MINE);
  }
});

test('an unlisted file comes through a copy, a zip and a linked folder, and the saves after each', async () => {
  const fs = createMemoryFS();
  const store = createProjectStore(fs, { remember: true, locks: null });
  const { projectId } = await store.save({ font: createSampleFont() });
  put(fs, `projects/${projectId}/${UFO}/glyphs/mine.glif`);
  const check = async (/** @type {string} */ id, /** @type {any} */ s = store, root = fs) => {
    const { font, report } = await s.load({ projectId: id });
    assert.equal(unlisted(report).length, 1);
    await s.save({ font: without(font, 'v'), full: true });
    const kept = [...root.files.keys()].filter((p) => p.startsWith(`projects/${id}/`) && p.endsWith('/mine.glif'));
    assert.equal(kept.length, 1);
    assert.equal(read(root, kept[0]), MINE);
  };
  const { bytes } = await store.exportZip({ projectId });
  await check((await store.copy({ projectId, familyName: 'Other' })).projectId);
  await check(projectId);
  const zipFS = createMemoryFS(), zipped = createProjectStore(zipFS, { remember: true, locks: null });
  await check((await zipped.importZip({ bytes })).projectId, zipped, zipFS);

  const disk = createMemoryFS();
  await saveProject(disk, createSampleFont());
  put(disk, `${UFO}/glyphs/mine.glif`);
  const opened = await zipped.importFiles({ files: [...disk.files], linked: true });
  await zipped.save({ font: without(opened.font, 'v') });
  const inFolder = createMemoryFS([...disk.files].map(([p, d]) => [p.replace('StemmaTest.stemma/', ''), d]));
  const r = await zipped.syncLinked({ projectId: opened.projectId, linkedFS: inFolder });
  assert.ok(r.removed.includes('sources/StemmaTest-Light.ufo/glyphs/v.glif'));
  assert.equal(read(inFolder, 'sources/StemmaTest-Light.ufo/glyphs/mine.glif'), MINE);

  // A sync that stops at its removals makes them the next time.
  await zipped.save({ font: without(without(opened.font, 'v'), 'o') });
  const { remove } = inFolder, o = 'sources/StemmaTest-Light.ufo/glyphs/o.glif';
  inFolder.remove = async () => { throw new Error('stopped'); };
  await assert.rejects(zipped.syncLinked({ projectId: opened.projectId, linkedFS: inFolder }), /stopped/);
  inFolder.remove = remove;
  assert.ok(read(inFolder, o));
  await zipped.syncLinked({ projectId: opened.projectId, linkedFS: inFolder });
  assert.equal(read(inFolder, o), undefined);
});

test('a UFO folder brought in keeps its unlisted files and says so once; many in one folder are one line', async () => {
  const fs = createMemoryFS();
  await saveProject(fs, createSampleFont());
  const names = Array.from({ length: 7 }, (_, i) => `x${i}.glif`);
  for (const n of names) put(fs, `${UFO}/glyphs/${n}`);
  const sources = [...fs.files].filter(([p]) => p.includes('/sources/')).map(([p, d]) => /** @type {[string, Uint8Array]} */ ([p.replace('StemmaTest.stemma/', ''), d]));
  const root = createMemoryFS();
  const { report } = await createProjectStore(root, { locks: null }).importFiles({ files: sources });
  assert.deepEqual(report.problems.map(problemLine), [`${UFO}/glyphs holds 7 glyph files that no contents.plist in it lists, so Stemma does not read them: x0.glif, x1.glif, x2.glif, x3.glif, x4.glif and 2 more. List them in a contents.plist in that folder to use them, or delete them`]);
  for (const n of names) assert.ok([...root.files.keys()].some((p) => p.endsWith(`/glyphs/${n}`)), n);
});

test('createGlyph, deleteGlyph and undo leave an unlisted file alone in the app\'s own save', async () => {
  const { run, rootFS, files } = setup();
  await run('save');
  const id = files.projectId, path = `projects/${id}/${UFO}/glyphs/zed.glif`;
  put(rootFS, path);
  await run('new Other --discard');
  assert.equal((await run(`open ${id} --discard`)).problems.length, 1);
  for (const line of ['edit createGlyph glyph=zed -- Add zed', 'edit deleteGlyph glyph=zed -- Delete zed', 'undo']) {
    await run(line);
    assert.equal((await run('save')).notice, undefined);
    assert.equal(read(rootFS, path), MINE, line);
    assert.equal(!!read(rootFS, path.replace('zed.glif', 'zed000000000000001.glif')), !line.includes('delete'), line);
  }
});

test('the binary: a listed file that was missing, saved over and put back is said and kept on disk', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'stemma-unlisted-'));
  t.after(async () => { useSurface('node'); await rm(dir, { recursive: true, force: true }); });
  await saveProject(createNodeFS(dir), createSampleFont());
  const folder = join(dir, 'StemmaTest.stemma'), file = join(dir, UFO, 'glyphs/v.glif'), aside = join(dir, 'v.glif');
  const stemma = (/** @type {string[]} */ ...lines) => { const r = spawnSync(process.execPath, [BIN, folder, ...lines.flatMap((l) => ['-e', l])], { encoding: 'utf8', input: '' }); assert.equal(r.status, 0, r.stderr); return r; };
  const was = await readFile(file, 'utf8');
  await rename(file, aside);
  assert.match(stemma('save').stderr, /v is listed in contents\.plist but the file is missing/);
  await rename(aside, file);
  assert.match(stemma('save').stderr, /glyphs\/v\.glif is not listed in a contents\.plist in its folder, so Stemma does not read it\. List it in a contents\.plist in that folder to use it, or delete it/);
  assert.equal(await readFile(file, 'utf8'), was);
  stemma('edit setWidth width=640 -- Wider', 'save');
  assert.equal(await readFile(file, 'utf8'), was);

  // Put there while a session has the folder open: the save reads the folder again, and that save and the next keep it.
  const host = await openHost({ folder }), mine = join(dir, UFO, 'glyphs/mine.glif');
  await writeFile(mine, MINE);
  for (const width of [650, 660]) {
    await host.run(`edit setWidth width=${width} -- Wider`);
    await host.run('save');
    assert.equal(await readFile(mine, 'utf8'), MINE);
  }
  await host.run('edit deleteGlyph glyph=o -- Delete o');
  await host.run('save');
  await assert.rejects(access(join(dir, UFO, 'glyphs/o.glif')));
  assert.equal(await readFile(mine, 'utf8'), MINE);
  assert.equal(await readFile(file, 'utf8'), was);
});
