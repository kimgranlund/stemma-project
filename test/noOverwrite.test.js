// A save never writes one drawing over another's (#883, docs/design/stemma-project-folder.md, decision of 22 December
// 2026): a new or renamed master takes a UFO folder that nobody has, and keeps it; glyphs that a contents.plist lists
// with one file each get a file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createDirectoryFS, createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { loadProject, saveProject } from '../src/store/project.js';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openHost } from '../bin/host.mjs';
import { craftedFont } from './fixtures/craftedFont.js';
import { dirHandle } from './fixtures/dirHandle.js';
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
  const { list, children } = p.fs;
  let lists = 0, looks = 0;
  p.fs.children = async (...a) => { if (a[0]?.endsWith('/sources')) looks++; return children(...a); };
  p.fs.list = async (...a) => { lists++; return list(...a); };
  await p.files.save();
  assert.equal(lists, 0);
  assert.equal(text(p.fs.files.get(path)), 'theirs');
  assert.deepEqual(p.ufos(), ['Black', 'Black-2', 'Bold', 'Light']);
  widen(p, 'n', 901);
  await p.files.save();
  assert.equal(looks, 1, 'the sources folder is looked at only for a master with no folder');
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

/** The project's files as a folder picked from disk, each path changed or left out by at. @param {any} p @param {(path: string) => string | null} [at] @returns {Array<[string, any]>} */
const picked = (p, at = (f) => f) => [...p.fs.files].flatMap(([f, d]) => {
  if (!f.startsWith(`projects/${p.id}/`) || f.includes('/cache/')) return [];
  const to = at(f.slice(`projects/${p.id}/`.length));
  return to == null ? [] : [/** @type {[string, any]} */ ([to, d])];
});

const named = (/** @type {any} */ p, /** @type {string} */ id, /** @type {string} */ name) => p.session.tools.edit([{ op: 'setMaster', args: { master: id, name } }], { why: `Name it ${name}` });
const family = (/** @type {any} */ p, /** @type {string} */ familyName) => p.session.tools.edit([{ op: 'setFamilyName', args: { familyName } }], { why: `Name the family ${familyName}` });
/** The folder of each master as saved, by master id. */
const folders = async (/** @type {any} */ p) => Object.fromEntries((await p.reopened()).masters.map((/** @type {any} */ m) => [m.id, m.ufo.dir]));

test('a master that asked for a numbered folder and got another keeps it when a checkpoint is brought back, whatever it is called by then', async () => {
  /** @type {Record<string, (p: any, id: string) => Promise<void>>} */
  const between = {
    'no rename': async (p) => { await p.files.save(); },
    'renamed after a save': async (p, id) => { await p.files.save(); named(p, id, 'Heavy'); await p.files.save(); },
    'the family renamed': async (p) => { await p.files.save(); family(p, 'Other'); await p.files.save(); },
    'renamed before a save, and back': async (p, id) => { named(p, id, 'Heavy'); await p.files.save(); named(p, id, 'Bl ack'); await p.files.save(); },
  };
  for (const [what, rename] of Object.entries(between)) {
    const p = await project();
    add(p);
    add(p, 'Bl ack', 950);
    const id = p.session.font.masters.at(-1).id;
    await rename(p, id);
    const was = await folders(p);
    await p.files.checkpoint({ name: 'Both' });
    await p.open();
    const features = `${p.sources}${was[id]}/features.fea`;
    p.fs.files.set(features, bytes('# of Bl ack'));
    await p.files.restore({ checkpoint: 'Both', caller: 'person' });
    p.session.tools.edit([{ op: 'setWidth', args: { width: 951 } }], { glyph: 'n', master: id, why: 'Set n' });
    await p.files.save();
    assert.deepEqual(await folders(p), was, what);
    assert.equal(p.ufos().length, 4, `${what}: no other folder is made`);
    assert.equal(text(p.fs.files.get(features)), '# of Bl ack', what);
  }
});

test('a master keeps its folder through any order of names, saves, opens and checkpoints brought back', async () => {
  let seed = 883;
  const pick = (/** @type {any[]} */ list) => list[(seed = (seed * 48271) % 2147483647) % list.length];
  let restored = 0, numberedOn = 0;
  for (let run = 0; run < 40; run++) {
    const p = await project({ foreign: pick(['StemmaTest-Black.ufo', 'StemmaTest-55.ufo', 'StemmaTest-Black-2.ufo']) });
    /** @type {string[]} */
    const did = [], points = [];
    /** @type {Record<string, string>} */
    let had = await folders(p);
    const save = async () => {
      await p.files.save();
      const now = await folders(p);
      for (const [id, dir] of Object.entries(now)) if (had[id]) assert.equal(dir, had[id], `run ${run}, ${id}: ${did.join('; ')}`);
      had = { ...had, ...now };
      p.ufos(); // somebody else's is as it was
    };
    for (const name of ['Black', pick(['Bl ack', '55', 'Black-2']), pick(['5 5', 'BLACK', 'Heavy'])]) { did.push(`add ${name}`); add(p, name, 900 + p.session.font.masters.length * 7); }
    for (let step = 0; step < 9; step++) {
      const act = pick(['name', 'name', 'family', 'save', 'checkpoint', 'open', 'restore', 'restore']);
      const m = pick(p.session.font.masters), name = pick(['Heavy', 'Black', 'Bl ack', '55', 'Black-2', 'Black-3']);
      did.push(act === 'name' ? `name ${m.id} ${name}` : act);
      if (act === 'name' && !p.session.font.masters.some((/** @type {any} */ x) => x.name.toLowerCase() === name.toLowerCase())) named(p, m.id, name);
      if (act === 'family') family(p, pick(['Other', 'Stemma Test', 'StemmaTest-Black']));
      if (act === 'save') await save();
      if (act === 'checkpoint') { await save(); points.push(`At ${step}`); await p.files.checkpoint({ name: `At ${step}` }); }
      if (act === 'open') { await save(); await p.open(); }
      if (act === 'restore' && points.length) { await save(); await p.files.restore({ checkpoint: pick(points), caller: 'person' }); restored++; await save(); }
    }
    await save();
    numberedOn += Object.values(had).filter((dir) => /-\d+\.ufo$/.test(dir)).length;
  }
  assert.ok(restored > 20 && numberedOn > 40, `${restored} brought back, ${numberedOn} numbered folders`);
});

test('which folders are the masters\' own is asked anew when the project comes in again, as a folder or a zip', async () => {
  for (const zip of [false, true]) {
    // Another version of the project, where Black has the folder that was somebody else's here, and a features.fea.
    const p = await project();
    add(p);
    await p.files.save();
    assert.deepEqual(p.ufos(), ['Black-2', 'Bold', 'Light']);
    const files = picked(p, (f) => (f.includes('StemmaTest-Black.ufo/') ? null : f.replace('StemmaTest-Black-2.ufo', 'StemmaTest-Black.ufo')))
      .map(([f, d]) => /** @type {[string, any]} */ ([f, f.endsWith('.designspace') ? bytes(text(d).replace('StemmaTest-Black-2.ufo', 'StemmaTest-Black.ufo')) : d]));
    files.push(['StemmaTest.stemma/sources/StemmaTest-Black.ufo/features.fea', bytes('# mine\n')]);
    if (zip) {
      const other = createMemoryFS(files.map(([f, d]) => [`projects/${p.id}/${f}`, d]));
      await p.files.openZip({ bytes: (await createProjectStore(other, { locks: null }).exportZip({ projectId: p.id })).bytes });
    } else await p.files.openFiles({ files });
    widen(p, 'n', 901);
    await p.files.save();
    const ufos = new Set([...p.fs.files.keys()].filter((f) => f.startsWith(p.sources)).map((f) => /[^/]*\.ufo/.exec(f)?.[0]).filter(Boolean));
    assert.deepEqual([...ufos].sort(), ['StemmaTest-Black.ufo', 'StemmaTest-Bold.ufo', 'StemmaTest-Light.ufo'], zip ? 'zip' : 'folder');
    assert.equal(widths(await p.reopened(), 'Black').n, 901);
  }
});

/** A project whose Black was saved and is then gone from it, with somebody else's UFO in the folder it had. */
async function blackGone() {
  const p = await project({ foreign: '' });
  const before = picked(p);
  add(p);
  await p.files.save();
  assert.deepEqual(p.ufos(), ['Black', 'Bold', 'Light']);
  const theirs = 'StemmaTest.stemma/sources/StemmaTest-Black.ufo/glyphs/n.glif';
  return { ...p, before: [...before, /** @type {[string, any]} */ ([theirs, bytes('theirs')])], theirs: () => text(p.fs.files.get(`projects/${p.id}/${theirs}`)) };
}

test('a folder a master had before the project came in again, or was opened again, is somebody else\'s', async () => {
  const p = await blackGone();
  await p.files.openFiles({ files: p.before });
  add(p);
  await p.files.save();
  assert.equal(p.theirs(), 'theirs', 'imported');
  assert.deepEqual(p.ufos(), ['Black', 'Black-2', 'Bold', 'Light']);

  const q = await blackGone();
  for (const f of [...q.fs.files.keys()]) if (f.startsWith(`projects/${q.id}/`)) q.fs.files.delete(f);
  for (const [f, d] of q.before) q.fs.files.set(`projects/${q.id}/${f}`, d);
  await q.open();
  add(q);
  await q.files.save();
  assert.equal(q.theirs(), 'theirs', 'opened');
  assert.deepEqual(q.ufos(), ['Black', 'Black-2', 'Bold', 'Light']);
});

test('a save of the font from before an import, answered after it, says nothing of the imported one\'s folders', async () => {
  const p = await blackGone();
  const old = p.session.font;
  await p.files.openFiles({ files: p.before });
  await p.client.save({ font: old }); // as one that waited its turn behind the import
  const n = `${p.sources}StemmaTest-Black.ufo/glyphs/n.glif`;
  p.fs.files.set(n, bytes('theirs'));
  add(p);
  await p.files.save();
  assert.equal(p.theirs(), 'theirs');
  assert.deepEqual(p.ufos(), ['Black', 'Black-2', 'Bold', 'Light']);
});

test('a new master keeps its folder when the store worker stops, and none of what the store keeps for it is written', async () => {
  const p = await project();
  add(p);
  await p.files.save();
  await p.files.checkpoint({ name: 'With Black' });
  p.worker().onerror({ message: 'gone' });
  widen(p, 'n', 901);
  await p.files.save();
  assert.equal(p.client.inWorker, false);
  assert.deepEqual(p.ufos(), ['Black-2', 'Bold', 'Light']);
  assert.equal(widths(await p.reopened(), 'Black').n, 901);
  const { opening } = p.session.font.project;
  assert.ok(opening);
  await p.files.saveAs({ familyName: 'Other' });
  for (const [f, d] of p.fs.files) for (const mark of ['ufoDirs', opening, p.session.font.project.opening]) assert.ok(!text(d).includes(mark), `${f} holds ${mark}`);
});

test('the binary: a master added again after a save that was refused leaves somebody else\'s UFO on disk as it is', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'stemma-no-overwrite-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const folder = join(dir, 'T.stemma');
  await (await openHost({ folder, family: 'T' })).files.save();
  const host = await openHost({ folder });
  host.session.tools.edit([{ op: 'addAxis', args: { tag: 'wght', name: 'Weight', minimum: 100, maximum: 900, default: 400 } }], { why: 'Axis' });
  await host.files.save();
  const theirs = join(folder, 'sources/T-Black.ufo');
  await cp(join(folder, 'sources/T-Regular.ufo'), theirs, { recursive: true });
  const glif = join(theirs, 'glyphs/A_.glif');
  await writeFile(glif, `${await readFile(glif, 'utf8')}<!-- theirs -->\n`);
  const was = await readFile(glif, 'utf8');
  add(host);
  await assert.rejects(host.files.save());
  assert.equal(await readFile(glif, 'utf8'), was, 'the refused save');
  add(host);
  await host.files.save();
  assert.equal(await readFile(glif, 'utf8'), was, 'the next one');
  assert.ok(await readFile(join(folder, 'sources/T-Black-2.ufo/glyphs/A_.glif'), 'utf8'));
});

test('a master gets its donor\'s files when both are new, and in a copy made by Save as', async () => {
  const from = (/** @type {any} */ p, name = 'Heavy') => p.session.tools.edit([{ op: 'addMaster', args: { name, location: { wght: 950 }, from: 'Black', copy: 'outlines' } }], { why: `Add ${name}` });
  const start = async () => {
    const p = await project();
    p.fs.files.set(`${p.sources}StemmaTest-Light.ufo/features.fea`, bytes('# mine\n'));
    for (const f of p.fs.files.keys()) if (f.startsWith(`${p.sources}StemmaTest-Black.ufo/`)) { p.fs.files.set(`${p.sources}StemmaTest-Black.ufo/features.fea`, bytes('# theirs\n')); break; }
    await p.open();
    p.session.tools.edit([{ op: 'addMaster', args: { name: 'Black', location: { wght: 900 }, from: 'Light', copy: 'outlines' } }], { why: 'Add Black' });
    return p;
  };
  const fea = (/** @type {any} */ p) => Object.fromEntries(p.session.font.masters.map((/** @type {any} */ m) => [m.name, text(p.fs.files.get(`projects/${p.session.font.project.manifest.id}/${p.session.font.project.dir}/sources/${m.ufo.dir}/features.fea`))]));

  const p = await start();
  from(p);
  // Heavy first, so its donor is still to come when it is written.
  p.session.font.masters.reverse();
  await p.files.save();
  await p.open();
  assert.deepEqual([fea(p).Black, fea(p).Heavy], ['# mine\n', '# mine\n'], 'both new');

  for (const saved of [true, false]) {
    const q = await start();
    if (saved) await q.files.save();
    from(q);
    await q.files.saveAs({ familyName: 'Other' });
    assert.deepEqual([fea(q).Black, fea(q).Heavy], ['# mine\n', '# mine\n'], `Save as, Black ${saved ? 'saved' : 'new'}`);
  }
});

test('a donor of the font comes before one that is gone and asked for the same folder', async () => {
  const p = await project({ foreign: '' });
  p.fs.files.set(`${p.sources}StemmaTest-Bold.ufo/features.fea`, bytes('# gone\n'));
  const { id } = p.session.font.masters.find((/** @type {any} */ m) => m.name === 'Bold');
  p.session.tools.edit([{ op: 'deleteMaster', args: { master: 'Bold' } }], { why: 'Delete Bold' });
  await p.files.save();
  add(p, 'Bold'); // under another id than the first
  await p.files.save();
  assert.ok(!p.session.font.masters.some((/** @type {any} */ m) => m.id === id));
  assert.deepEqual(p.ufos(), ['Bold', 'Bold-2', 'Light']);
  p.fs.files.set(`${p.sources}StemmaTest-Bold-2.ufo/features.fea`, bytes('# now\n'));
  p.session.tools.edit([{ op: 'addMaster', args: { name: 'Heavy', location: { wght: 950 }, from: 'Bold', copy: 'outlines' } }], { why: 'Add Heavy' });
  await p.client.save({ font: p.session.font, full: true }); // full, since the files were put there behind its back
  assert.equal(text(p.fs.files.get(`${p.sources}StemmaTest-Heavy.ufo/features.fea`)), '# now\n');
});

test('a master whose first save was undone takes the name it asked for, though its empty folder is still there', async () => {
  const root = createDirectoryFS(dirHandle());
  let stop = false;
  const p = page({ ...root, write: async (/** @type {string} */ f, /** @type {any} */ d) => { if (stop && f.includes('Black.ufo/') && f.includes('/glyphs/v.glif')) throw new Error('full'); return root.write(f, d); } });
  await p.files.save();
  const id = p.session.font.project.manifest.id;
  await p.files.open({ project: id });
  add(p);
  stop = true;
  await assert.rejects(p.files.save(), /full/);
  stop = false;
  await p.files.save();
  const sources = `projects/${id}/StemmaTest.stemma/sources`;
  assert.deepEqual((await root.children(sources)).filter((n) => n.endsWith('/')), ['StemmaTest-Black.ufo/', 'StemmaTest-Bold.ufo/', 'StemmaTest-Light.ufo/']);
});

test('a number that is the master\'s own name is not counted on from', async () => {
  const p = await project({ foreign: 'StemmaTest-55.ufo' });
  add(p, '55');
  await p.files.save();
  await p.files.save();
  assert.deepEqual(p.ufos(), ['55-2', 'Bold', 'Light']);
  await p.open();
  widen(p, 'n', 901, '55');
  await p.files.save();
  assert.deepEqual(p.ufos(), ['55-2', 'Bold', 'Light']);
});

test('two masters that a designspace names one UFO for get a folder each, and the first keeps it', async () => {
  const make = async () => {
    const p = await project({ foreign: 'StemmaTest-Light-2.ufo' });
    const ds = `${p.sources}StemmaTest.designspace`;
    p.fs.files.set(ds, bytes(text(p.fs.files.get(ds)).replace('StemmaTest-Bold.ufo', 'StemmaTest-Light.ufo')));
    return p;
  };
  const p = await make();
  await p.open();
  widen(p, 'n', 901, p.session.font.masters[0].id);
  widen(p, 'n', 801, p.session.font.masters[1].id);
  await p.files.save();
  p.ufos();
  const font = await p.reopened();
  assert.deepEqual(font.masters.map((/** @type {any} */ m) => [m.ufo.dir, font.glyphs.n.layers[m.id].width]), [['StemmaTest-Light.ufo', 901], ['StemmaTest-Light-3.ufo', 801]]);

  // The same sources picked as a plain folder, which are saved before a record is made.
  const q = await make();
  const files = [...q.fs.files].filter(([f]) => f.startsWith(q.sources)).map(([f, d]) => /** @type {[string, any]} */ ([`Picked/${f.slice(q.sources.length)}`, d]));
  const r = await createProjectStore(createMemoryFS(), { locks: null }).importFiles({ files });
  assert.deepEqual(r.font.masters.map((/** @type {any} */ m) => m.ufo.dir), ['StemmaTest-Light.ufo', 'StemmaTest-Light-3.ufo']);
});

test('a master added to a compiled font just opened leaves a UFO of its name as it is', async () => {
  const fs = createMemoryFS(), p = page(fs);
  await p.files.openFont({ bytes: await craftedFont({ count: 21, contours: 2, segments: 6 }) });
  const { dir, manifest } = p.session.font.project, [own] = p.session.font.masters, sources = `projects/${manifest.id}/${dir}/sources`;
  const theirs = `${sources}/${own.ufo.dir.replace(/-[^-]*$/, '-Black.ufo')}/glyphs/a.glif`;
  fs.files.set(theirs, bytes('theirs'));
  p.session.tools.edit([{ op: 'addAxis', args: { tag: 'wght', name: 'Weight', minimum: 100, maximum: 900, default: 400 } }], { why: 'Axis' });
  add(p);
  await p.files.save();
  assert.equal(text(fs.files.get(theirs)), 'theirs');
  assert.deepEqual((await fs.children(sources)).filter((n) => n.endsWith('/')).map((n) => `${n.slice(0, -1)}`), [theirs.split('/').at(-3), theirs.split('/').at(-3)?.replace('.ufo', '-2.ufo'), own.ufo.dir].sort());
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

test('three glyphs listed with one file: the line speaks of all of them', async () => {
  const p = await project({ foreign: '' });
  share(p.fs.files);
  for (const [f, d] of [...p.fs.files]) if (/ufo\/glyphs\/contents\.plist$/.test(f)) p.fs.files.set(f, bytes(text(d).replace('<string>v.glif</string>', '<string>n.glif</string>')));
  const { problems } = await p.open();
  const [line] = shared(problems);
  assert.match(line.problem, /for n, o and v, as one other UFO does\. n keeps it, and o and v each get a copy/);
  assert.match(line.fix, /^The next save writes the copies\. Look at all of these glyphs, /);
});
