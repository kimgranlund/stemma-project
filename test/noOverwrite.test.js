// A save never writes one drawing over another's (#883, docs/design/stemma-project-folder.md, decision of 22 December
// 2026): a new or renamed master takes a UFO folder that nobody has, and keeps it; glyphs that a contents.plist lists
// with one file each get a file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { saveProject } from '../src/store/project.js';
import { page } from './fixtures/storePage.js';

const text = (/** @type {any} */ d) => new TextDecoder().decode(d);
const bytes = (/** @type {string} */ t) => new TextEncoder().encode(t);
const add = (/** @type {any} */ p, name = 'Black', at = 900) => p.session.tools.edit([{ op: 'addMaster', args: { name, location: { wght: at } } }], { why: `Add ${name}` });
const widen = (/** @type {any} */ p, /** @type {string} */ glyph, /** @type {number} */ width, /** @type {string} */ master = 'Black') => p.session.tools.edit([{ op: 'setWidth', args: { width } }], { glyph, master, why: `Set ${glyph}` });
const widths = (/** @type {any} */ font, /** @type {string} */ name) => Object.fromEntries(Object.entries(font.glyphs).map(([n, g]) => [n, g.layers[font.masters.find((/** @type {any} */ m) => m.name === name).id].width]));

/** A saved project open on a page, with somebody else's UFO beside its own: a copy of Light under another name. */
async function project({ foreign = 'StemmaTest-Black.ufo', reopen = true } = {}) {
  const fs = createMemoryFS(), p = page(fs);
  await p.files.save();
  const id = p.session.font.project.manifest.id, sources = `projects/${id}/StemmaTest.stemma/sources/`;
  /** @type {Map<string, string>} */
  const theirs = new Map();
  if (foreign) for (const [path, d] of [...fs.files]) {
    if (!path.startsWith(`${sources}StemmaTest-Light.ufo/`)) continue;
    const to = path.replace('StemmaTest-Light.ufo', foreign);
    theirs.set(to, text(d).replace(/<advance width="[^"]*"/, '<advance width="123"'));
    fs.files.set(to, bytes(/** @type {string} */ (theirs.get(to))));
  }
  const open = () => p.files.open({ project: id, discard: true });
  if (reopen) await open();
  /** The UFO folders there are, once somebody else's is seen to be as it was. */
  const ufos = () => {
    for (const [path, was] of theirs) assert.equal(text(fs.files.get(path)), was, path);
    const mine = [...fs.files.keys()].filter((f) => f.startsWith(sources) && f.includes('.ufo/')).map((f) => f.slice(sources.length).split('/')[0]);
    if (foreign) assert.equal(mine.filter((f) => f === foreign).length, theirs.size, 'nothing was added to it');
    return [...new Set(mine)].filter((f) => f !== foreign).map((f) => f.replace(/^StemmaTest-|\.ufo$/g, '')).sort();
  };
  const reopened = async () => (await createProjectStore(createMemoryFS(fs.files), { locks: null }).load({ projectId: id })).font;
  return { ...p, fs, id, sources, open, ufos, reopened };
}

test('a new master beside somebody else\'s UFO of its name gets a folder of its own and keeps it', async () => {
  for (const foreign of ['StemmaTest-Black.ufo', 'stemmatest-BLACK.ufo']) {
    const p = await project({ foreign });
    add(p);
    widen(p, 'n', 901);
    await p.files.save();
    assert.deepEqual(p.ufos(), ['Black-2', 'Bold', 'Light'], foreign);
    assert.equal(widths(await p.reopened(), 'Black').n, 901);
    widen(p, 'o', 902);
    await p.files.save();
    for (const line of ['undo', 'undo', 'undo']) p.run(line);
    await p.files.save();
    assert.equal((await p.reopened()).masters.length, 2);
    for (const line of ['redo', 'redo', 'redo']) p.run(line);
    await p.files.save();
    assert.deepEqual(p.ufos(), ['Black-2', 'Bold', 'Light'], 'the same folder after an undo and a redo');
    await p.open();
    widen(p, 'v', 903);
    await p.files.save();
    assert.deepEqual(p.ufos(), ['Black-2', 'Bold', 'Light']);
    const got = widths(await p.reopened(), 'Black');
    assert.deepEqual([got.n, got.o, got.v], [901, 902, 903]);
  }
});

test('a UFO put there since the open is seen by a save that lists nothing', async () => {
  const p = await project({ foreign: '' });
  const path = `${p.sources}StemmaTest-Black.ufo/glyphs/o.glif`;
  p.fs.files.set(path, bytes('theirs'));
  add(p);
  const { list } = p.fs;
  let lists = 0;
  p.fs.list = async (...a) => { lists++; return list(...a); };
  await p.files.save();
  assert.equal(lists, 0);
  assert.equal(text(p.fs.files.get(path)), 'theirs');
  assert.deepEqual(p.ufos(), ['Black', 'Black-2', 'Bold', 'Light']);
});

test('a new master keeps its folder after a save that failed at any step, also through an undo and a redo', async () => {
  for (const undo of [false, true]) {
    for (let at = 0, failed = true; failed; at++) {
      const p = await project();
      add(p);
      const { write, rename, remove } = p.fs;
      let left = at;
      const step = (/** @type {any} */ fn) => async (/** @type {any[]} */ ...a) => { if (left-- <= 0) throw new Error('disk'); return fn(...a); };
      Object.assign(p.fs, { write: step(write), rename: step(rename), remove: step(remove) });
      failed = await p.files.save().then(() => false, () => true);
      Object.assign(p.fs, { write, rename, remove });
      if (undo) { p.run('undo'); await p.files.save(); p.run('redo'); }
      widen(p, 'n', 901);
      await p.files.save();
      assert.deepEqual(p.ufos(), ['Black-2', 'Bold', 'Light'], `${undo ? 'undo, ' : ''}step ${at}`);
      assert.equal(widths(await p.reopened(), 'Black').n, 901);
    }
  }
});

test('two saves at once, two tabs and two new masters of one name each keep to their own folders', async () => {
  const p = await project();
  add(p);
  await Promise.all([p.files.save(), p.files.save()]);
  assert.deepEqual(p.ufos(), ['Black-2', 'Bold', 'Light'], 'two saves at once');

  // A second tab, open since before the first one's master was saved, adds one of the same name.
  const q = await project();
  const other = page(q.fs);
  await other.files.open({ project: q.id, discard: true });
  add(q);
  widen(q, 'n', 901);
  add(other);
  widen(other, 'n', 801);
  await q.files.save();
  const theirs = text(q.fs.files.get(`${q.sources}StemmaTest-Black-2.ufo/glyphs/n.glif`));
  await other.files.save();
  assert.deepEqual(q.ufos(), ['Black-2', 'Black-3', 'Bold', 'Light']);
  assert.equal(text(q.fs.files.get(`${q.sources}StemmaTest-Black-2.ufo/glyphs/n.glif`)), theirs);
  assert.equal(widths(await q.reopened(), 'Black').n, 801);
  widen(q, 'o', 902);
  await q.files.save();
  assert.deepEqual(q.ufos(), ['Black-2', 'Black-3', 'Bold', 'Light']);
  assert.equal(widths(await q.reopened(), 'Black').n, 901);

  const r = await project();
  add(r, 'Black');
  add(r, 'Bl ack', 950);
  await r.files.save();
  await r.files.save();
  assert.deepEqual(r.ufos(), ['Black-2', 'Black-3', 'Bold', 'Light'], 'two new masters');
  const font = await r.reopened();
  assert.deepEqual(font.masters.map((/** @type {any} */ m) => m.name).sort(), ['Bl ack', 'Black', 'Bold', 'Light']);
});

test('a master renamed before its font was ever opened again takes no folder that is there, and an undo finds its old one', async () => {
  const p = await project({ reopen: false });
  const light = p.session.font.masters[0];
  p.session.tools.edit([{ op: 'setMaster', args: { master: light.id, name: 'Black' } }], { why: 'Rename' });
  widen(p, 'n', 901);
  await p.files.save();
  assert.deepEqual(p.ufos(), ['Black-2', 'Bold', 'Light']);
  assert.equal(widths(await p.reopened(), 'Black').n, 901);
  p.run('undo');
  p.run('undo');
  await p.files.save();
  assert.deepEqual(p.ufos(), ['Black-2', 'Bold', 'Light'], 'its old folder is its own');
  p.run('redo');
  await p.files.save();
  assert.deepEqual(p.ufos(), ['Black-2', 'Bold', 'Light']);
  assert.deepEqual((await p.reopened()).masters.map((/** @type {any} */ m) => m.ufo.dir).sort(), ['StemmaTest-Black-2.ufo', 'StemmaTest-Bold.ufo']);
});

test('a master made from a new one gets that one\'s files, not somebody else\'s', async () => {
  const p = await project();
  p.fs.files.set(`${p.sources}StemmaTest-Light.ufo/features.fea`, bytes('# mine\n'));
  await p.open();
  add(p);
  await p.files.save();
  p.fs.files.set(`${p.sources}StemmaTest-Black.ufo/features.fea`, bytes('# theirs\n'));
  const black = p.session.font.masters.find((/** @type {any} */ m) => m.name === 'Black').id;
  p.session.tools.edit([{ op: 'addMaster', args: { name: 'Heavy', location: { wght: 950 }, from: black, copy: 'outlines' } }], { why: 'Add Heavy' });
  await p.files.save();
  assert.equal(text(p.fs.files.get(`${p.sources}StemmaTest-Heavy.ufo/features.fea`)), '# mine\n');
});

test('Save as with a new master leaves somebody else\'s UFO in the copy as it is', async () => {
  const p = await project();
  add(p);
  await p.files.saveAs({ familyName: 'Other' });
  const copy = p.session.font.project.manifest.id, at = (/** @type {string} */ id, /** @type {string} */ f) => [...p.fs.files].filter(([path]) => path.startsWith(`projects/${id}/`) && path.includes(f)).map(([, d]) => text(d)).sort();
  assert.notEqual(copy, p.id);
  assert.deepEqual(at(copy, 'StemmaTest-Black.ufo/'), at(p.id, 'StemmaTest-Black.ufo/'));
  assert.deepEqual(p.session.font.masters.map((/** @type {any} */ m) => m.ufo.dir).sort(), ['StemmaTest-Black-2.ufo', 'StemmaTest-Bold.ufo', 'StemmaTest-Light.ufo']);
});

test('a new master once saved has its folder in a copy made by Save as, and after a checkpoint of it is brought back', async () => {
  const p = await project();
  add(p);
  await p.files.save();
  await p.files.checkpoint({ name: 'With Black' });
  await p.files.saveAs({ familyName: 'Other' });
  const copy = p.session.font.project.manifest.id;
  const folders = [...new Set([...p.fs.files.keys()].filter((f) => f.startsWith(`projects/${copy}/`)).map((f) => /[^/]*\.ufo/.exec(f)?.[0]).filter(Boolean))].sort();
  assert.deepEqual(folders, ['StemmaTest-Black-2.ufo', 'StemmaTest-Black.ufo', 'StemmaTest-Bold.ufo', 'StemmaTest-Light.ufo']);
  await p.open();
  p.session.tools.edit([{ op: 'setMaster', args: { master: 'Black', location: { wght: 950 } } }], { why: 'Move Black' });
  await p.files.save();
  await p.files.restore({ checkpoint: 'With Black', caller: 'person' });
  assert.equal(p.session.font.masters.find((/** @type {any} */ m) => m.name === 'Black').ufo.dir, 'StemmaTest-Black.ufo', 'it asks for the name it was made with');
  await p.files.save();
  assert.deepEqual(p.ufos(), ['Black-2', 'Bold', 'Light']);
});

/** Lists o with n's file in every master's UFO, as a copy made by hand might. @param {Map<string, any>} files */
function share(files) {
  for (const [path, d] of [...files]) {
    if (/ufo\/glyphs\/contents\.plist$/.test(path)) files.set(path, bytes(text(d).replace('<string>o.glif</string>', '<string>n.glif</string>')));
    if (/ufo\/glyphs\/o\.glif$/.test(path)) files.delete(path);
  }
}
const shared = (/** @type {any[]} */ problems) => problems.filter((x) => /one file|glyph id/.test(x.problem));

test('two glyphs listed with one file each keep their own edits, and the open says so once', async () => {
  for (const [glyph, other] of [['n', 'o'], ['o', 'n']]) {
    const p = await project({ foreign: '' });
    share(p.fs.files);
    const { problems } = await p.open();
    assert.equal(shared(problems).length, 1, JSON.stringify(shared(problems)));
    assert.match(shared(problems)[0].problem, /^lists one file, n\.glif, for n and o, as one other UFO does\. n keeps it, and o gets a copy with a file and a glyph id of its own$/);
    assert.equal(shared(problems)[0].altered, true);
    const was = widths(p.session.font, 'Light');
    widen(p, glyph, 777, 'Light');
    await p.files.save();
    const twice = [...p.fs.files].map(([f, d]) => [f, text(d)]);
    await p.files.save();
    assert.deepEqual([...p.fs.files].map(([f, d]) => [f, text(d)]), twice, 'the next save has nothing to change');
    const again = await p.open();
    assert.deepEqual(widths(p.session.font, 'Light'), { ...was, [glyph]: 777, [other]: was[other] });
    assert.deepEqual(again.problems, []);
  }
});

test('a UFO folder brought in with one file for two glyphs says so once', async () => {
  const fs = createMemoryFS();
  await saveProject(fs, createSampleFont());
  share(fs.files);
  const files = [...fs.files].filter(([f]) => f.includes('/sources/')).map(([f, d]) => /** @type {[string, any]} */ ([f.replace(/^.*\/sources\//, 'Picked/'), d]));
  const { report, font } = await createProjectStore(createMemoryFS(), { locks: null }).importFiles({ files });
  assert.equal(shared(report.problems).length, 1, JSON.stringify(shared(report.problems)));
  assert.notEqual(font.glyphs.n.id, font.glyphs.o.id);
  assert.deepEqual(font.masters.map((/** @type {any} */ m) => m.ufo.contents.n === m.ufo.contents.o), [false, false]);
});
