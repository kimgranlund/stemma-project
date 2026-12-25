// The drawing of a UFO is the layer in its folder glyphs, whatever that layer is called and wherever layercontents.plist
// lists it (#965, src/store/ufoLayers.js). The other layers come back from a save as they were.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSampleFont } from '../src/data/sampleFont.js';
import { registry } from '../src/kernel/index.js';
import { parsePlist, writePlist } from '../src/formats/plist.js';
import { createMemoryFS } from '../src/store/fs.js';
import { saveProject } from '../src/store/project.js';
import { createProjectStore } from '../src/store/store.js';
import { writeSources } from '../src/store/ufo.js';
import { createNodeFS } from '../bin/host.mjs';

const ROOT = 'StemmaTest.stemma', LIGHT = 'sources/StemmaTest-Light.ufo', DESIGNSPACE = 'sources/StemmaTest.designspace';
const BIN = new URL('../bin/stemma.mjs', import.meta.url).pathname;
const enc = (/** @type {string} */ t) => new TextEncoder().encode(t);
const dec = (/** @type {any} */ d) => (d ? new TextDecoder().decode(d) : undefined);

const GLIF = '<glyph name="n" format="2"><advance width="111"/><note>background</note></glyph>';
const INFO = writePlist({ color: '1,0.75,0,0.7', lib: { 'x.y': 'mine' } });
/** A layer's folder: n at another width than the drawing's, and its colour. @param {string} folder @returns {Record<string, string>} */
const layer = (folder) => ({ [`${folder}/contents.plist`]: writePlist({ n: 'n.glif' }), [`${folder}/n.glif`]: GLIF, [`${folder}/layerinfo.plist`]: INFO });
const BACK = layer('glyphs.back');
const FORE = [['back', 'glyphs.back'], ['fore', 'glyphs']];
/** The files of Light's UFO with these layers. @param {any} rows @param {Record<string, string>} [more] */
const listing = (rows, more = BACK) => ({ 'layercontents.plist': writePlist(rows), 'glyphs/layerinfo.plist': INFO.replace('mine', 'the drawing'), ...more });

/**
 * The sample font's project with these files of Light's UFO; null takes one away, and a folder's name with a slash all in it.
 * @param {Record<string, string | null>} edits @param {any} [font] @param {(designspace: string) => string} [sources] @returns {Promise<Map<string, Uint8Array>>}
 */
async function projectWith(edits, font = createSampleFont(), sources = (t) => t) {
  const fs = createMemoryFS();
  await saveProject(fs, font);
  for (const [p, text] of Object.entries(edits)) {
    const path = `${ROOT}/${LIGHT}/${p}`;
    if (text !== null) fs.files.set(path, enc(text));
    else for (const q of [...fs.files.keys()]) if (q === path || (p.endsWith('/') && q.startsWith(path))) fs.files.delete(q);
  }
  const ds = `${ROOT}/${DESIGNSPACE}`, was = dec(fs.files.get(ds)) ?? '';
  fs.files.set(ds, enc(sources(was)));
  return new Map([...fs.files].filter(([p]) => !p.includes('/cache/')));
}

/** Those files brought into a store. @param {Iterable<[string, Uint8Array]>} files */
async function inStore(files, linked = false) {
  const root = createMemoryFS(), store = createProjectStore(root, { remember: true, locks: null });
  const opened = await store.importFiles({ files: [...files], linked });
  const base = `projects/${opened.projectId}/`;
  const under = (/** @type {string} */ dir) => new Map([...root.files].flatMap(([p, d]) => { const at = p.indexOf(`/${dir}/`); return p.startsWith(base) && at > 0 ? [[p.slice(at + dir.length + 2), dec(d)]] : []; }));
  return { root, store, ...opened, light: () => under(LIGHT), originals: () => under('originals'), again: () => store.load({ projectId: opened.projectId }) };
}

const rowsIn = (/** @type {Map<string, any>} */ light) => parsePlist(light.get('layercontents.plist') ?? '');
const drawn = (/** @type {string | undefined} */ glif) => Number(/<advance width="([^"]*)"/.exec(glif ?? '')?.[1]);
const widthOf = (/** @type {any} */ font, name = 'Light') => font.glyphs.n.layers[font.masters.find((/** @type {any} */ m) => m.name === name).id].width;
const wider = (/** @type {any} */ font, width = 777) => ({ ...font, glyphs: { ...font.glyphs, n: { ...font.glyphs.n, layers: Object.fromEntries(Object.entries(font.glyphs.n.layers).map(([m, l]) => [m, { ...l, width }])) } } });
const only = (/** @type {Map<string, any>} */ files, /** @type {Record<string, string>} */ of) => Object.fromEntries(Object.keys(of).map((p) => [p, files.get(p)]));
const said = (/** @type {any} */ report) => report.problems.filter((/** @type {any} */ p) => p.file === `${ROOT}/${LIGHT}/layercontents.plist`);
const placesOf = (/** @type {any} */ report) => report.problems.flatMap((/** @type {any} */ p) => (p.altered ? p.places : []));
/** What the records in originals/ say no line of the open explained. @param {Map<string, any>} originals */
const dropped = (originals) => [...originals].flatMap(([p, t]) => (/^[0-9A-Z]{26}\.json$/.test(p) ? JSON.parse(t).places.filter((/** @type {any} */ q) => q.kind === 'dropped') : []));
const WAS = createSampleFont().glyphs.n.layers['m-light'].width;

test('the layer in glyphs is the drawing whatever its name and place, and an edit, an undo and a redo leave the others alone', async () => {
  for (const rows of [FORE, [['fore', 'glyphs'], ['back', 'glyphs.back']], [['back', 'glyphs.back'], ['public.default', 'glyphs']], [['com.stemma.smart.1', 'glyphs'], ['back', 'glyphs.back']]]) {
    const what = JSON.stringify(rows), files = listing(rows), s = await inStore(await projectWith(files));
    assert.equal(widthOf(s.font), WAS, what);
    assert.deepEqual([said(s.report), s.font.masters[0].ufo.layers, Object.keys(s.font.masters[0].ufo.contents)], [[], [['back', 'glyphs.back']], ['n', 'o', 'v']], what);
    const edited = wider(s.font);
    for (const [font, width] of /** @type {[any, number][]} */ ([[s.font, WAS], [edited, 777], [s.font, WAS], [edited, 777]])) {
      await s.store.save({ font, places: placesOf(s.report) });
      assert.deepEqual([drawn(s.light().get('glyphs/n.glif')), rowsIn(s.light())], [width, rows], what);
      assert.deepEqual(only(s.light(), { ...BACK, 'glyphs/layerinfo.plist': '' }), only(new Map(Object.entries(files)), { ...BACK, 'glyphs/layerinfo.plist': '' }), what);
      const again = await s.again();
      assert.deepEqual([widthOf(again.font), said(again.report), again.font.masters[0].ufo.layers], [width, [], [['back', 'glyphs.back']]], what);
    }
    assert.deepEqual(dropped(s.originals()), [], what);
  }
});

test('intermediate, smart and background layers keep their names and their order, and a new layer comes after the drawing', async () => {
  const font = createSampleFont(), rows = [['sketch', 'glyphs.sketch'], ['{500}', 'glyphs.{500}'], ['fore', 'glyphs'], ['com.stemma.smart.1', 'glyphs.com.stemma.smart.1'], ['back', 'glyphs.back']];
  font.glyphs.n.smartLayers = { 'm-light': [{ ...structuredClone(font.glyphs.n.layers['m-light']), smartId: 's1' }] };
  const add = (/** @type {any} */ f, /** @type {number} */ wght) => registry.apply(f, { op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght } } }).font;
  const s = await inStore(await projectWith(listing(rows, { ...BACK, ...layer('glyphs.sketch') }), add(font, 500)));
  assert.deepEqual([s.font.designspace.intermediates[0].layer, s.font.glyphs.n.smartLayers[s.font.masters[0].id].length], ['glyphs.{500}', 1]);
  await s.store.save({ font: wider(s.font) });
  assert.deepEqual(rowsIn(s.light()), rows);
  assert.deepEqual(dropped(s.originals()), []);

  const more = add(s.font, 600), now = rows.toSpliced(3, 0, ['{600}', 'glyphs.{600}']);
  await s.store.save({ font: more });
  // The one that is new has no place of its own: it follows the smart layer or the intermediate before it.
  assert.deepEqual(rowsIn(s.light()).filter(([n]) => n !== '{600}'), rows);
  const listed = rowsIn(s.light());
  assert.equal(listed.length, now.length);
  await s.store.save({ font: wider((await s.again()).font) });
  assert.deepEqual(rowsIn(s.light()), listed, 'and the next save lists it there too');
  assert.deepEqual(only(s.light(), layer('glyphs.sketch')), layer('glyphs.sketch'));
});

test('a linked folder and the binary draw the layer in glyphs and write it there', async (t) => {
  const files = await projectWith(listing(FORE));
  const s = await inStore(files, true), linkedFS = createMemoryFS([...files].map(([p, d]) => [p.slice(ROOT.length + 1), d]));
  await s.store.save({ font: wider(s.font) });
  await s.store.syncLinked({ projectId: s.projectId, linkedFS });
  const there = new Map([...linkedFS.files].flatMap(([p, d]) => (p.startsWith(`${LIGHT}/`) ? [[p.slice(LIGHT.length + 1), dec(d)]] : [])));
  assert.deepEqual([drawn(there.get('glyphs/n.glif')), rowsIn(there), only(there, BACK)], [777, FORE, BACK]);

  const dir = await mkdtemp(join(tmpdir(), 'stemma-default-layer-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const disk = createNodeFS(dir);
  for (const [p, d] of files) await disk.write(p, d);
  const stemma = (/** @type {string[]} */ ...lines) => { const r = spawnSync(process.execPath, [BIN, join(dir, ROOT), ...lines.flatMap((l) => ['-e', l])], { encoding: 'utf8', input: '' }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  const at = (/** @type {string} */ p) => readFile(join(dir, ROOT, LIGHT, p), 'utf8');
  stemma('glyph n', 'edit setWidth width=640 --all-masters -- Wider', 'save', 'undo', 'save', 'redo', 'save');
  assert.deepEqual([drawn(await at('glyphs/n.glif')), await at('glyphs.back/n.glif'), await at('glyphs.back/layerinfo.plist'), parsePlist(await at('layercontents.plist'))], [640, GLIF, INFO, FORE]);
});

test('UFOs with no designspace, and a UFO 2, open with the drawing in glyphs', async () => {
  const files = await projectWith(listing(FORE));
  const loose = [...files].flatMap(([p, d]) => (p.includes('.ufo/') ? [/** @type {[string, Uint8Array]} */ ([p.slice(`${ROOT}/sources/`.length), d])] : []));
  const s = await inStore(loose);
  assert.equal(widthOf(s.font), WAS);
  await s.store.save({ font: wider(s.font) });
  assert.deepEqual([drawn(s.light().get('glyphs/n.glif')), rowsIn(s.light()), only(s.light(), BACK)], [777, FORE, BACK]);

  const metainfo = writePlist({ creator: 'org.robofab.ufoLib', formatVersion: 2 });
  const two = await inStore(await projectWith({ 'metainfo.plist': metainfo, 'layercontents.plist': null }));
  assert.equal(widthOf(two.font), WAS);
  await two.store.save({ font: two.font, places: placesOf(two.report) });
  assert.deepEqual(rowsIn(two.light()), [['public.default', 'glyphs']]);
});

test('a list with no row for glyphs: the drawing is read from that folder and said, and with no such folder the open stops', async () => {
  for (const [rows, others] of [[[['back', 'glyphs.back']], [['back', 'glyphs.back']]], [[['public.default', 'glyphs.back']], [['back', 'glyphs.back']]]]) {
    const s = await inStore(await projectWith(listing(rows)));
    assert.equal(widthOf(s.font), WAS);
    assert.match(said(s.report)[0].problem, /^lists no layer in the folder glyphs, .*the drawing was read from there/);
    await s.store.save({ font: wider(s.font), places: placesOf(s.report) });
    assert.deepEqual([rowsIn(s.light()), drawn(s.light().get('glyphs/n.glif')), only(s.light(), BACK)], [[['public.default', 'glyphs'], ...others], 777, BACK]);
    assert.deepEqual([dropped(s.originals()), said((await s.again()).report)], [[], []]);

    const files = await projectWith({ ...listing(rows), 'glyphs/': null });
    await assert.rejects(inStore(files), /StemmaTest-Light\.ufo\/layercontents\.plist lists no layer in the folder glyphs, .*there is no such folder\. Rename the folder glyphs\.back to glyphs, on disk and in the list, and open/);
  }
});

test('public.default on another folder is a layer under another name, and a second row for glyphs is left out: both are said', async () => {
  const taken = [['x', 'glyphs.x'], ['public.default', 'glyphs.back'], ['fore', 'glyphs'], ['back', 'glyphs.b2']];
  /** @type {[string[][], string[][], RegExp, string[]][]} the list, what a save makes of it, what is said and where */
  const cases = [
    [[['public.default', 'glyphs.back'], ['fore', 'glyphs']], [['back', 'glyphs.back'], ['fore', 'glyphs']], /^names the layer in glyphs\.back public\.default, .* so it is called back now/, ['place', '1']],
    [taken, [taken[0], ['back_', 'glyphs.back'], taken[2], taken[3]], /so it is called back_ now/, ['place', '2']],
    [[['fore', 'glyphs'], ['back', 'glyphs.back'], ['other', 'glyphs']], [['fore', 'glyphs'], ['back', 'glyphs.back']], /^lists the folder glyphs twice, as fore and other\. .* fore/, ['place', '3']],
  ];
  for (const [rows, now, line, at] of cases) {
    const files = { ...BACK, ...layer('glyphs.x'), ...layer('glyphs.b2') }, s = await inStore(await projectWith(listing(rows, files)));
    assert.equal(widthOf(s.font), WAS);
    assert.deepEqual(said(s.report).map((/** @type {any} */ p) => [line.test(p.problem), p.altered, p.places.map((/** @type {any} */ q) => q.at)]), [[true, true, [at]]], said(s.report)[0]?.problem);
    await s.store.save({ font: wider(s.font), places: placesOf(s.report) });
    assert.deepEqual([rowsIn(s.light()), drawn(s.light().get('glyphs/n.glif')), only(s.light(), files)], [now, 777, files]);
    assert.ok([...s.originals().values()].includes(writePlist(rows)), 'the first save keeps the old list');
    assert.deepEqual([dropped(s.originals()), said((await s.again()).report)], [[], []]);
  }
});

const source = (/** @type {string} */ name, /** @type {number} */ at, ufo = 'StemmaTest-Light.ufo') => `<source filename="${ufo}" layer="${name}"><location><dimension name="Weight" xvalue="${at}"/></location></source>`;
/** Light's own source names a layer. @param {string} name */
const lightNames = (name) => (/** @type {string} */ t) => t.replace('filename="StemmaTest-Light.ufo"', `$& layer="${name}"`);

test('a designspace source that names the default layer by its own name is that UFO\'s master, and keeps the name', async () => {
  for (const [rows, name] of /** @type {[string[][], string][]} */ ([[FORE, 'fore'], [[['public.default', 'glyphs'], ['back', 'glyphs.back']], 'public.default']])) {
    const s = await inStore(await projectWith(listing(rows), undefined, lightNames(name)));
    assert.deepEqual([s.font.masters.map((/** @type {any} */ m) => m.name), s.font.defaultMaster, s.font.designspace.extraSources, widthOf(s.font)], [['Light', 'Bold'], s.font.masters[0].id, [], WAS]);
    await s.store.save({ font: wider(s.font) });
    const text = [...s.root.files].find(([p]) => p.endsWith('.designspace') && !p.includes('/originals/'))?.[1];
    assert.match(dec(text) ?? '', new RegExp(`<source filename="StemmaTest-Light\\.ufo" name="Light" layer="${name}"`));
    assert.deepEqual([dropped(s.originals()), widthOf((await s.again()).font)], [[], 777]);
  }
  // The name of a second row for glyphs is that layer's too: never an intermediate layer in glyphs.
  const twice = await inStore(await projectWith(listing([...FORE, ['other', 'glyphs']]), undefined, lightNames('other')));
  assert.deepEqual([twice.font.masters.length, twice.font.designspace.intermediates], [2, undefined]);
});

test('a source that names a layer of a UFO whose list cannot be parsed stops the open: the font would lack a master without a word', async () => {
  await assert.rejects(async () => inStore(await projectWith({ 'layercontents.plist': '<plist><array>' }, undefined, lightNames('fore'))), /<array> is never closed/);
});

test('a second source that names the default layer is a master there too, as one with no layer is', async () => {
  const more = (/** @type {string} */ s) => (/** @type {string} */ t) => t.replace('</sources>', `${s}</sources>`);
  const [named, plain] = await Promise.all([source('fore', 500), source('fore', 500).replace(' layer="fore"', '')].map(async (x) => inStore(await projectWith(listing(FORE), undefined, more(x)))));
  const shape = (/** @type {any} */ s) => s.font.masters.map((/** @type {any} */ m) => [m.location, s.font.glyphs.n.layers[m.id].width]);
  assert.deepEqual(shape(named), shape(plain));
  assert.equal(shape(named).length, 3);
});

test('a source that names a background or an intermediate layer reads that one, beside a default layer of any name', async () => {
  const s = await inStore(await projectWith(listing([...FORE, ['Between', 'glyphs.B_etween']], { ...BACK, ...layer('glyphs.B_etween') }), undefined, (t) => t.replace('</sources>', `${source('back', 400)}${source('Between', 500)}${source('fore', 600, 'Other.ufo')}</sources>`)));
  const { intermediates: ims, extraSources } = s.font.designspace;
  assert.deepEqual(ims.map((/** @type {any} */ im) => [im.name, im.layer, im.location, s.font.glyphs.n.intermediates[im.id].width]), [['back', 'glyphs.back', { wght: 400 }, 111], ['Between', 'glyphs.B_etween', { wght: 500 }, 111]]);
  assert.equal(extraSources.length, 1);
  await s.store.save({ font: wider(s.font) });
  assert.deepEqual([rowsIn(s.light()), drawn(s.light().get('glyphs/n.glif')), drawn(s.light().get('glyphs.back/n.glif'))], [[...FORE, ['Between', 'glyphs.B_etween']], 777, 111]);
});

test('two names for one other folder: each drawing is kept, also when a source names both', async () => {
  const rows = [['fore', 'glyphs'], ['back', 'glyphs.back'], ['again', 'glyphs.back']];
  for (const sources of ['', source('again', 500), source('back', 400) + source('again', 500)]) {
    const s = await inStore(await projectWith(listing(rows), undefined, (t) => t.replace('</sources>', `${sources}</sources>`)));
    await s.store.save({ font: wider(s.font) });
    await s.store.save({ font: s.font });
    const { font } = await s.again(), ims = font.designspace.intermediates ?? [];
    assert.deepEqual([widthOf(font), drawn(s.light().get('glyphs.back/n.glif')), rowsIn(s.light()).map(([n]) => n).sort()], [WAS, 111, ['again', 'back', 'fore']]);
    assert.deepEqual(ims.map((/** @type {any} */ im) => font.glyphs.n.intermediates[im.id].width), ims.map(() => 111));
    assert.equal(ims.length, sources.split('<source ').length - 1);
  }
});

test('an intermediate layer given the name of the default layer never goes into glyphs, and comes back as one', async () => {
  for (const [rows, name] of /** @type {[string[][], string][]} */ ([[FORE, 'fore'], [[['public.default', 'glyphs']], 'public.default']])) {
    for (const names of [(/** @type {string} */ t) => t, lightNames(name)]) {
      const s = await inStore(await projectWith(listing(rows), undefined, names));
      const added = registry.apply(s.font, { op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 500 }, copy: 'master' } }).font;
      const font = registry.apply(added, { op: 'setIntermediate', args: { id: 'i1', name } }).font;
      await s.store.save({ font: wider(font) });
      await createProjectStore(s.root, { remember: true, locks: null }).save({ font }); // one that knows only the folder
      const again = (await s.again()).font;
      assert.deepEqual([again.masters.length, Object.keys(again.masters[0].ufo.contents), widthOf(again)], [2, ['n', 'o', 'v'], WAS]);
      assert.deepEqual(again.designspace.intermediates.map((/** @type {any} */ im) => im.name), [name === 'public.default' ? 'public.default_' : name]);
      assert.equal(rowsIn(s.light()).length, rows.length + 1);
      assert.deepEqual(new Set([...s.light().keys()].flatMap((p) => (p.includes('/') ? [p.split('/')[0]] : []))), new Set(['glyphs', 'glyphs.back', `glyphs.${name}`]), 'one folder, from save to save');
    }
  }
});

test('an intermediate layer that gets the default layer\'s own name after a save, or loses it again, keeps its drawing in one folder that the list names', async () => {
  for (const names of [['fore'], ['{500}', 'fore'], ['{500}', 'fore', '{500}'], ['fore', '{500}', 'fore']]) for (const other of [false, true]) {
    const s = await inStore(await projectWith(listing(FORE))), what = `${names} ${other}`;
    const added = registry.apply(s.font, { op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 500 }, copy: 'master' } }).font, n = added.glyphs.n;
    const drawing = { ...added, glyphs: { ...added.glyphs, n: { ...n, intermediates: { i1: { ...n.intermediates.i1, width: 333 } } } } };
    const called = (/** @type {any} */ f, /** @type {string} */ name) => registry.apply(f, { op: 'setIntermediate', args: { id: 'i1', name } }).font;
    for (const name of names) await (other ? createProjectStore(s.root, { remember: true, locks: null }) : s.store).save({ font: called(drawing, name) });
    const name = names[names.length - 1], rows = [FORE[0], FORE[1], [name, `glyphs.${name}`]];
    // One store after another cannot tell the folder that a rename left from somebody else's.
    if (other && names.length > 2) rows[2][1] += '_';
    assert.deepEqual([rowsIn(s.light()), drawn(s.light().get(`${rows[2][1]}/n.glif`)), drawn(s.light().get('glyphs/n.glif')), only(s.light(), BACK)], [rows, 333, WAS, BACK], what);
    const again = (await s.again()).font;
    assert.deepEqual([again.designspace.intermediates.map((/** @type {any} */ im) => [im.name, im.layer]), again.glyphs.n.intermediates.i1.width, widthOf(again)], [[[name, rows[2][1]]], 333, WAS], what);
    for (const next of ['fore', 'back', '{500}']) {
      await s.store.save({ font: called(again, next) });
      assert.deepEqual([drawn(s.light().get(`${rows[2][1]}/n.glif`)), drawn(s.light().get('glyphs/n.glif')), only(s.light(), BACK)], [333, WAS, BACK], `${what} ${next}`);
      assert.equal((await s.again()).font.glyphs.n.intermediates.i1.width, 333, `${what} ${next}`);
    }
  }
});

test('an intermediate layer that says its folder is glyphs, as a checkpoint of a font read before #965 can, gets one of its own', () => {
  const font = registry.apply(createSampleFont(), { op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 500 }, copy: 'master' } }).font;
  font.designspace.intermediates[0].layer = 'glyphs';
  const { files } = writeSources(font, 'sources');
  assert.deepEqual(parsePlist(files.get(`${LIGHT}/layercontents.plist`)), [['public.default', 'glyphs'], ['{500}', 'glyphs_']]);
  assert.deepEqual(Object.keys(parsePlist(files.get(`${LIGHT}/glyphs/contents.plist`))), ['n', 'o', 'v']);
});

test('a new intermediate layer with the name of a background listed above the drawing is the one its source finds', async () => {
  const s = await inStore(await projectWith(listing([['{500}', 'glyphs.back'], ['fore', 'glyphs']])));
  const { font } = registry.apply(s.font, { op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 500 }, copy: 'master' } });
  await s.store.save({ font });
  const again = (await s.again()).font;
  assert.deepEqual([again.glyphs.n.intermediates.i1.width, again.masters[0].ufo.layers, only(s.light(), BACK)], [WAS, [['{500}', 'glyphs.back']], BACK]);
});

test('two intermediate layers called public.default both come back, from save to save, and such a list passes an export with --ci', async () => {
  const s = await inStore(await projectWith({}));
  let { font } = s;
  for (const [i, wght] of [450, 550].entries()) {
    font = registry.apply(font, { op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght }, copy: 'master' } }).font;
    font = registry.apply(font, { op: 'setIntermediate', args: { id: `i${i + 1}`, name: 'public.default' } }).font;
    font = { ...font, glyphs: { ...font.glyphs, n: { ...font.glyphs.n, intermediates: { ...font.glyphs.n.intermediates, [`i${i + 1}`]: { ...font.glyphs.n.intermediates[`i${i + 1}`], width: wght } } } } };
  }
  for (const round of [1, 2, 3]) {
    await s.store.save({ font });
    const exported = await s.store.exportFile({ projectId: s.projectId, format: 'glyphs', strict: true });
    assert.ok(exported, `round ${round}`);
    const again = await s.again();
    font = again.font;
    assert.deepEqual([font.masters.length, font.designspace.extraSources, font.masters[0].ufo.layers], [2, [], []], `round ${round}`);
    assert.deepEqual(font.designspace.intermediates.map((/** @type {any} */ im) => [im.name, im.location.wght, font.glyphs.n.intermediates[im.id].width]), [['public.default_', 450, 450], ['public.default__', 550, 550]], `round ${round}`);
    assert.deepEqual(said(again.report).map((/** @type {any} */ p) => p.places[0].kind), round === 1 ? ['changed', 'changed'] : [], `round ${round}`);
  }
});

/** The font with an intermediate layer of n, 333 wide, under this name, as a Stemma before #988 let a person give it; smart: and a smart layer of o, 222 wide. @param {string} name @param {boolean} smart @param {number[]} [places] */
function named(name, smart, places = [500]) {
  let font = createSampleFont();
  for (const wght of places) font = registry.apply(font, { op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght }, copy: 'master' } }).font;
  const { n, o } = font.glyphs, ims = Object.fromEntries(Object.entries(n.intermediates).map(([id, l], i) => [id, { ...l, width: 333 + i }]));
  return {
    ...font, designspace: { ...font.designspace, intermediates: font.designspace.intermediates.map((/** @type {any} */ im) => ({ ...im, name })) },
    glyphs: { ...font.glyphs, n: { ...n, intermediates: ims }, ...(smart ? { o: { ...o, axes: [{ id: 'a1', name: 'W', tag: 'W', min: 0, max: 100 }], smartLayers: { 'm-light': [{ ...o.layers['m-light'], smartId: 's1', width: 222, location: { W: 100 } }] } } } : {}) },
  };
}

test('an intermediate layer saved with no name, or with a smart layer\'s, comes back as one, under a name it can have, and is said once (#988)', async () => {
  for (const name of ['', 'com.stemma.smart.1', 'com.stemma.smart.7']) for (const smart of [false, true]) for (const places of [[500], [450, 550]]) {
    const what = `${name} ${smart} ${places}`, own = name || '_';
    const s = await inStore(await projectWith({}, named(name, smart, places)));
    let { font, report } = s;
    for (const round of [1, 2, 3]) {
      assert.deepEqual([font.masters.length, font.designspace.extraSources], [2, []], what);
      const ims = font.designspace.intermediates;
      assert.deepEqual(ims.map((/** @type {any} */ im) => [im.location.wght, font.glyphs.n.intermediates[im.id].width]), places.map((p, i) => [p, 333 + i]), what);
      assert.ok(ims.every((/** @type {any} */ im) => im.name.startsWith(own) && im.name !== name) && new Set(ims.map((/** @type {any} */ im) => im.name)).size === ims.length, `${what}: ${ims.map((/** @type {any} */ im) => im.name)}`);
      assert.deepEqual([font.glyphs.n.smartLayers, font.glyphs.o.smartLayers?.['m-light'].map((/** @type {any} */ l) => l.width)], [undefined, smart ? [222] : undefined], what);
      assert.equal(said(report).length, round === 1 ? places.length : 0, `${what} round ${round}`);
      if (round === 1) assert.match(said(report)[0].problem, name ? /^names the layer in \S+ com\.stemma\.smart\.\d, which only a smart layer may be called, so it is called \S+_ now/ : /^gives the layer in \S+ no name, so it is called _+ now/);
      await s.store.save({ font });
      ({ font, report } = await s.again());
    }
  }
});

test('a smart layer stays one when a source names it, and so does a master whose source has an empty layer', async () => {
  const s = await inStore(await projectWith({}, named('{500}', true), (t) => t.replace('</sources>', `${source('com.stemma.smart.1', 600)}</sources>`)));
  assert.deepEqual([s.font.glyphs.o.smartLayers['m-light'].length, s.font.designspace.intermediates.length, s.font.designspace.extraSources.length], [1, 1, 1]);
  // By its name alone, too, with no id in the .glif and no source that names it.
  const files = await projectWith({}, named('{500}', true)), glif = [...files.keys()].find((q) => /smart\.1\/o\.glif$/.test(q)) ?? '';
  const bare = (dec(files.get(glif)) ?? '').replace(/<key>[^<]*<\/key>\s*<string>s1<\/string>/, '');
  assert.ok(bare && !bare.includes('s1</string>'));
  assert.deepEqual((await inStore(files.set(glif, enc(bare)))).font.glyphs.o.smartLayers['m-light'].map((/** @type {any} */ l) => l.width), [222]);
  for (const rows of [[['public.default', 'glyphs']], [['', 'glyphs']], [['', 'glyphs.back'], ['fore', 'glyphs']]]) {
    const m = await inStore(await projectWith(listing(rows), undefined, (t) => t.replace(/(<source filename="StemmaTest-Light\.ufo")/, '$1 layer=""')));
    assert.deepEqual([m.font.masters.map((/** @type {any} */ x) => x.name), widthOf(m.font), m.font.designspace.intermediates], [['Light', 'Bold'], WAS, undefined], JSON.stringify(rows));
  }
});

test('the source one too many keeps its other attributes as written, also one that looks like a layer', async () => {
  for (const was of ['', 'public.default', 'com.stemma.smart.1']) for (const name of [`name="a layer='q' b"`, `name='a layer="q" b' `, 'xlayer="q"']) {
    const s = await inStore(await projectWith(listing([[was, 'glyphs.back'], ['fore', 'glyphs']]), undefined, (t) => t.replace('</sources>', `${source(was, 400)}${source(was, 500).replace('<source ', `<source ${name} `)}</sources>`)));
    for (const round of [1, 2]) { await s.store.save({ font: s.font }); assert.equal((await s.again()).font.masters.length, 2, `${was} ${name} ${round}`); }
    const [raw] = (await s.again()).font.designspace.extraSources;
    assert.ok(raw.includes(name.trim()) && /\slayer="[^"]+"/.test(raw.replace(name.trim(), '')), raw);
  }
});

test('each source finds the layer it names among those that got another name, and a new name can be had', async () => {
  const more = { ...BACK, ...Object.fromEntries(Object.entries(layer('glyphs.com.stemma.smart.2')).map(([p, t]) => [p, t.replace('111', '222')])) };
  const files = await projectWith(listing([['public.default', 'glyphs.back'], ['', 'glyphs.com.stemma.smart.2'], ['fore', 'glyphs']], more), undefined, (t) => t.replace('</sources>', `${source('', 400)}${source('public.default', 500)}</sources>`));
  const { font } = await inStore(files);
  assert.deepEqual(font.designspace.intermediates.map((/** @type {any} */ im) => [im.name, im.location.wght, font.glyphs.n.intermediates[im.id].width]), [['com.stemma.smart.2_', 400, 222], ['back', 500, 111]]);
  assert.equal(font.glyphs.n.smartLayers, undefined);
  const own = await inStore(await projectWith(listing([['', 'glyphs.public.default'], ['fore', 'glyphs']], layer('glyphs.public.default')), undefined, (t) => t.replace('</sources>', `${source('', 400)}</sources>`)));
  assert.equal(own.font.designspace.intermediates[0].name, 'public.default_');
  const bare = await inStore(await projectWith(listing([['public.default', 'glyphs.'], ['fore', 'glyphs']], layer('glyphs.')), undefined, (t) => t.replace('</sources>', `${source('public.default', 400)}</sources>`)));
  assert.equal(bare.font.designspace.intermediates[0].name, '_');
  const alone = await inStore(await projectWith(listing([['public.default', 'glyphs.'], ['fore', 'glyphs']], layer('glyphs.'))));
  assert.deepEqual(alone.font.masters[0].ufo.layers, [['_', 'glyphs.']]);
  // A smart layer that the list calls public.default is the smart layer its folder says, also when another is added (#965).
  const smart = await projectWith({}, named('{500}', true)), its = [...smart.keys()].find((p) => p.includes('Light') && p.endsWith('layercontents.plist')) ?? '';
  smart.set(its, enc(writePlist(parsePlist(dec(smart.get(its)) ?? '').map((/** @type {string[]} */ [n, f]) => [f === 'glyphs' ? 'fore' : f === 'glyphs.com.stemma.smart.1' ? 'public.default' : n, f]))));
  const parts = (/** @type {any} */ f) => Object.values(f.glyphs).flatMap((g) => Object.values(g.smartLayers ?? {}).flat().map((/** @type {any} */ l) => [g.name, l.smartId, l.width]));
  const plain = await inStore(await projectWith({}, named('{500}', true)));
  assert.ok(parts(plain.font).length);
  assert.deepEqual(parts((await inStore(smart)).font), parts(plain.font));
  // With no name it is an intermediate layer whatever is in its files.
  const marked = await projectWith({}, named('com.stemma.smart.1', true)), list = [...marked.keys()].find((p) => p.includes('Light') && p.endsWith('layercontents.plist')) ?? '';
  const rows = parsePlist(dec(marked.get(list)) ?? '').map((/** @type {string[]} */ row) => (row[1] === 'glyphs.com.stemma.smart.1' ? ['', row[1]] : row));
  marked.set(list, enc(writePlist(rows)));
  const ds = [...marked.keys()].find((p) => p.endsWith('.designspace')) ?? '';
  marked.set(ds, enc((dec(marked.get(ds)) ?? '').replace('</sources>', `${source('', 600)}</sources>`)));
  assert.ok((await inStore(marked)).font.designspace.intermediates.every((/** @type {any} */ im) => im.name));
  // A list that has a layer with no name in another UFO, or none but the drawing, makes no source a layer.
  for (const only of [[['', 'glyphs'], ['back', 'glyphs.back']], [['public.default', 'glyphs'], ['back', 'glyphs.back']]]) {
    const m = await inStore(await projectWith(listing(only), undefined, (t) => t.replace('</sources>', `${source('', 400)}</sources>`)));
    assert.deepEqual([m.font.masters.length, m.font.designspace.intermediates], [3, undefined], JSON.stringify(only));
  }
  // Another UFO's source says nothing of this one's smart layers.
  const bold = await inStore(await projectWith(listing([['com.stemma.smart.1', 'glyphs.back'], ['fore', 'glyphs']]), undefined, (t) => t.replace('</sources>', `${source('com.stemma.smart.1', 400, 'StemmaTest-Bold.ufo')}</sources>`)));
  assert.equal(bold.font.glyphs.n.smartLayers['m-light'].length, 1);
});

test('a layer that was given a name it can have keeps its drawing under each name it gets later, public.default too (#988)', async () => {
  for (const smart of [false, true]) for (const name of ['public.default', 'mine']) {
    const s = await inStore(await projectWith({}, named('com.stemma.smart.1', smart)));
    let font = registry.apply(s.font, { op: 'setIntermediate', args: { id: s.font.designspace.intermediates[0].id, name } }).font;
    for (const round of [1, 2]) {
      await s.store.save({ font });
      ({ font } = await s.again());
      const ims = font.designspace.intermediates;
      assert.deepEqual([font.masters.length, font.designspace.extraSources, ims.map((/** @type {any} */ im) => [im.location.wght, font.glyphs.n.intermediates[im.id].width])], [2, [], [[500, 333]]], `${name} ${smart} ${round}`);
      assert.deepEqual([font.glyphs.n.smartLayers, font.glyphs.o.smartLayers?.['m-light'].length], [undefined, smart ? 1 : undefined], `${name} ${smart} ${round}`);
    }
  }
  // Only a layer whose name leaves it open has its drawings read first: the open stops at the first bad file, as for any font.
  const cut = (/** @type {Map<string, Uint8Array>} */ files, /** @type {RegExp} */ at) => { for (const [p, d] of files) if (at.test(p)) files.set(p, d.slice(0, 30)); return files; };
  const beside = await projectWith(listing([['public.default', 'glyphs.back'], ['fore', 'glyphs']]), undefined, (t) => t.replace('</sources>', `${source('public.default', 400)}</sources>`));
  for (const files of [await projectWith({}, named('{500}', false)), beside]) await assert.rejects(inStore(cut(cut(files, /Light\.ufo\/glyphs\/o\.glif$/), /Light\.ufo\/glyphs\.[^/]+\/n\.glif$/)), /glyphs\/o\.glif/);
});

test('of more layers with a smart layer\'s name or folder than sources that name them, the rest stay smart layers, and none is written over (#988)', async () => {
  const at = (/** @type {number} */ width, /** @type {string} */ folder) => ({ ...layer(folder), [`${folder}/n.glif`]: GLIF.replace('111', String(width)) });
  const smart = (/** @type {any} */ f, /** @type {string} */ g) => (f.glyphs[g].smartLayers?.['m-light'] ?? []).map((/** @type {any} */ l) => l.width);
  const one = 'glyphs.com.stemma.smart.1', two = 'glyphs.com.stemma.smart.2', PD = 'public.default';
  for (const [rows, files, name, brace, rest] of /** @type {[string[][], Record<string, string>, string, number, number[]][]} */ ([
    [[[PD, 'glyphs'], [PD, one], [PD, two]], { ...at(414, one), ...at(417, two) }, PD, 414, [417]],
    [[[PD, 'glyphs'], [PD, 'glyphs.back'], [PD, one]], { ...at(414, 'glyphs.back'), ...at(417, one) }, PD, 414, [417]],
    [[[PD, 'glyphs'], ['com.stemma.smart.1', `${one}_`], ['com.stemma.smart.1', one]], { ...at(414, `${one}_`), ...at(417, one) }, 'com.stemma.smart.1', 414, [417]],
  ])) {
    const s = await inStore(await projectWith(listing(rows, files), undefined, (t) => t.replace('</sources>', `${source(name, 500)}</sources>`))), what = JSON.stringify(rows);
    let { font } = s;
    const has = () => assert.deepEqual([font.designspace.intermediates.map((/** @type {any} */ im) => font.glyphs.n.intermediates[im.id].width), smart(font, 'n')], [[brace], rest], what);
    has();
    // Smart layers added since take the folders with those names; the drawings there stay.
    const { o } = font.glyphs, part = (/** @type {number} */ i) => ({ ...o.layers['m-light'], smartId: `s${i}`, width: 220 + i, location: { W: 100 } });
    font = { ...font, glyphs: { ...font.glyphs, o: { ...o, axes: [{ id: 'a1', name: 'W', tag: 'W', min: 0, max: 100 }], smartLayers: { 'm-light': [part(1), part(2)] } } } };
    for (const _ of [1, 2]) {
      await s.store.save({ font });
      ({ font } = await s.again());
      has();
      assert.deepEqual(smart(font, 'o'), [221, 222], what);
      const folders = rowsIn(s.light()).map((/** @type {string[]} */ r) => r[1]);
      assert.equal(new Set(folders).size, folders.length, what);
    }
  }
});

test('one source too many for a layer called public.default is kept as text and never becomes a master', async () => {
  for (const quote of ['"', "'"]) {
    const both = source('public.default', 400) + source('public.default', 500).replace('layer="public.default"', `layer=${quote}public.default${quote}`);
    const s = await inStore(await projectWith(listing([['public.default', 'glyphs.back'], ['fore', 'glyphs']]), undefined, (t) => t.replace('</sources>', `${both}</sources>`)));
    let { font } = s;
    for (const round of [1, 2, 3]) {
      assert.deepEqual([font.masters.length, font.designspace.intermediates.map((/** @type {any} */ im) => [im.name, im.location.wght]), font.designspace.extraSources.length, widthOf(font)], [2, [['back', 400]], 1, WAS], `${quote} ${round}`);
      assert.match(font.designspace.extraSources[0], /layer="back"/);
      await s.store.save({ font });
      font = (await s.again()).font;
    }
  }
});

test('a master whose source names the default layer stays one when a background has that name too', async () => {
  const s = await inStore(await projectWith(listing([['a', 'glyphs'], ['main', 'glyphs'], ['a', 'glyphs.back']]), undefined, lightNames('main')));
  assert.equal(s.font.masters.length, 2);
  assert.ok(await s.store.exportFile({ projectId: s.projectId, format: 'glyphs', strict: true }), 'a list that names glyphs twice passes an export with --ci');
  await s.store.save({ font: s.font });
  const { font } = await s.again();
  assert.deepEqual([font.masters.map((/** @type {any} */ m) => m.name), widthOf(font), only(s.light(), BACK)], [['Light', 'Bold'], WAS, BACK]);
});

test('a source that names a layer of a UFO that is not there, or has no drawing, is kept as text', async () => {
  const rows = writePlist([['back', 'glyphs.back']]), extra = `${ROOT}/sources/Other.ufo`;
  for (const [what, files] of Object.entries({ 'no UFO': {}, 'a list and no metainfo': { 'layercontents.plist': rows }, 'no drawing': { 'layercontents.plist': rows, 'metainfo.plist': writePlist({ formatVersion: 3 }) } })) {
    for (const name of ['back', 'public.default']) {
      const project = await projectWith({}, undefined, (t) => t.replace('</sources>', `${source(name, 500, 'Other.ufo')}</sources>`));
      for (const [p, text] of Object.entries(files)) project.set(`${extra}/${p}`, enc(text));
      const { font } = await inStore(project);
      assert.deepEqual([font.masters.length, font.designspace.extraSources.length], [2, 1], `${what} ${name}`);
    }
  }
});

test('a source whose layer is not read is said on opening, with why, and a save does with it what the line says (#989)', async () => {
  const SMART = 'com.stemma.smart.1', L = 'StemmaTest-Light.ufo', RENAMED = [['public.default', 'glyphs.back'], ['fore', 'glyphs']];
  const mid = (/** @type {string} */ s) => s.replace('<source ', '<source name="Mid" ');
  const ends = {
    'no layer': ['which that UFO does not list', "Correct the layer's name in the designspace, or add the layer to the UFO,"], taken: ['which another source before it already has', 'Give it a layer of its own'],
    smart: ['a name that stands for a smart layer there', 'Name another layer in it, or take the source out,'], 'no master': ['and no master is read from that UFO', 'Put the layer in the UFO of a master and name that one,'],
    spelled: [`a file name that the masters' sources write as ${L}`, 'Write it the same way in it'],
  };
  const line = (/** @type {string} */ what, /** @type {keyof typeof ends} */ why, who = 'the source Mid') => `${who} names ${what}, ${ends[why][0]}, so its drawings are not in the font. ${ends[why][1]} and open the font again`;
  // The rows of Light's list, the sources (the last one is not read), the line, the place, the layer's name as the save writes it, and the line at the next open.
  for (const [what, rows, sources, said, place, now, next = said] of /** @type {[string, string[][], string[], string, number, string?, string?][]} */ ([
    ['no such layer', FORE, [mid(source('gone', 500))], line(`the layer gone of ${L}`, 'no layer'), 3],
    ['no name of its own', FORE, [source('gone', 500)], line(`the layer gone of ${L}`, 'no layer', 'the source'), 3],
    ['another UFO', FORE, [mid(source('back', 500, 'Other.ufo'))], line('the layer back of Other.ufo', 'no master'), 3],
    ['no UFO', FORE, [mid(source('back', 500, ''))], line('the layer back of a UFO it does not name', 'no master'), 3],
    ['the UFO spelled another way', FORE, [mid(source('back', 500, `./${L}`))], line(`the layer back of ./${L}`, 'spelled'), 3],
    ['the UFO by way of its own folder', FORE, [mid(source('back', 500, `../sources/${L}`))], line(`the layer back of ../sources/${L}`, 'spelled'), 3],
    ['a slash after the UFO', FORE, [mid(source('back', 500, `${L}/`))], line(`the layer back of ${L}/`, 'spelled'), 3],
    ['one too many', FORE, [source('back', 400), mid(source('back', 500))], line(`the layer back of ${L}`, 'taken'), 4],
    ['one too many, renamed', RENAMED, [source('public.default', 400), mid(source('public.default', 500))], line(`the layer public.default of ${L}`, 'taken'), 4, 'back', line(`the layer back of ${L}`, 'taken')],
    ['one too many, called by both names', RENAMED, [source('back', 400), mid(source('public.default', 500))], line(`the layer public.default of ${L}`, 'taken'), 4, 'back', line(`the layer back of ${L}`, 'taken')],
    ['one too many, by both names the other way', RENAMED, [source('public.default', 400), mid(source('back', 500))], line(`the layer back of ${L}`, 'taken'), 4],
    ['one too many with no name', [['', 'glyphs.back'], ['fore', 'glyphs']], [source('', 400), mid(source('', 500))], line(`a layer with no name of ${L}`, 'taken'), 4, 'back', line(`the layer back of ${L}`, 'taken')],
    ['one too many with a smart layer\'s name', [[SMART, 'glyphs.back'], ['fore', 'glyphs']], [source(SMART, 400), mid(source(SMART, 500))], line(`the layer ${SMART} of ${L}`, 'taken'), 4, 'back', line(`the layer back of ${L}`, 'taken')],
    ['a third source for two layers of one name', [...RENAMED, ['public.default', 'glyphs.two']], [source('public.default', 400), source('public.default', 450), mid(source('public.default', 500))], line(`the layer public.default of ${L}`, 'taken'), 5, 'back', line(`the layer back of ${L}`, 'taken')],
    ['the other master\'s layer of that name', FORE, [source('back', 400), mid(source('back', 500, 'StemmaTest-Bold.ufo'))], line('the layer back of StemmaTest-Bold.ufo', 'no layer'), 4],
    ['a smart layer\'s name', FORE, [mid(source(SMART, 500))], line(`the layer ${SMART} of ${L}`, 'smart'), 3],
  ])) {
    const last = sources[sources.length - 1], was = /layer="([^"]*)"/.exec(last)?.[1] ?? '';
    const s = await inStore(await projectWith(listing(rows, { ...BACK, ...(rows.length > 2 ? layer('glyphs.two') : {}) }), undefined, (t) => t.replace('</sources>', `${sources.join('')}</sources>`)));
    const left = (/** @type {any} */ r) => r.report.problems.filter((/** @type {any} */ p) => p.places.some((/** @type {any} */ x) => x.kind === 'left-out'));
    assert.deepEqual(left(s), [{
      file: `${ROOT}/${DESIGNSPACE}`, problem: said, fix: now ? `The next save names the layer ${now} in it, as the layer is called now.` : 'A save keeps the source as text.', ...(now ? { altered: true } : {}),
      places: [{ kind: 'left-out', file: DESIGNSPACE, at: ['sources', 'source', 'place', String(place), 'layer'], was, ...(now ? { used: now } : {}) }],
    }], what);
    assert.ok(await s.store.exportFile({ projectId: s.projectId, format: 'glyphs', strict: true }), `${what}: an export with --ci is not refused`);
    await s.store.save({ font: s.font });
    const kept = dec([...s.root.files].find(([p]) => p.endsWith('.designspace') && p.startsWith('projects/'))?.[1]) ?? '';
    assert.ok(kept.includes(now ? last.replace(`layer="${was}"`, `layer="${now}"`) : last), what);
    assert.deepEqual(left(await s.again()).map((/** @type {any} */ p) => [p.problem, p.altered]), [[next, undefined]], `${what}: said at each open`);
  }
  // A smart layer that the list calls public.default (#965): the source that names it means that one, by either name.
  const files = await projectWith({}, named('{500}', true), (t) => t.replace('</sources>', `${mid(source('public.default', 600))}</sources>`)), its = [...files.keys()].find((p) => p.includes('Light') && p.endsWith('layercontents.plist')) ?? '';
  files.set(its, enc(writePlist(parsePlist(dec(files.get(its)) ?? '').map((/** @type {string[]} */ [n, f]) => [f === 'glyphs' ? 'fore' : f === `glyphs.${SMART}` ? 'public.default' : n, f]))));
  const smart = await inStore(files), said = (/** @type {any} */ r) => r.report.problems.filter((/** @type {any} */ p) => p.places.some((/** @type {any} */ x) => x.kind === 'left-out')).map((/** @type {any} */ p) => [p.problem, p.places[0].used]);
  assert.deepEqual(said(smart), [[line(`the layer public.default of ${L}`, 'smart'), SMART]]);
  await smart.store.save({ font: smart.font });
  assert.deepEqual(said(await smart.again()), [[line(`the layer ${SMART} of ${L}`, 'smart'), undefined]]);
  const s = await inStore(await projectWith(listing(FORE), undefined, (t) => t.replace('</sources>', `${source('back', 400)}</sources>`)));
  assert.deepEqual([s.report.problems, s.font.designspace.intermediates.length], [[], 1], 'nothing is said where each is read');
});

test('a list with no row for glyphs, and no drawing there either, says which folder to rename, or which file to put back (#1004)', async () => {
  const two = [['fore', 'glyphs.fore'], ['public.default', 'glyphs.back']];
  await assert.rejects(inStore(await projectWith({ ...listing(two), 'glyphs/': null })), /Rename the folder glyphs\.back to glyphs/);
  await assert.rejects(inStore(await projectWith({ ...listing([two[0], ['back', 'glyphs.back']]), 'glyphs/': null })), /Rename the folder of the layer that is the drawing to glyphs/);
  await assert.rejects(inStore(await projectWith({ ...listing(two), 'glyphs/contents.plist': null })), /that folder has no contents\.plist\. Put its contents\.plist back and open the font again/);
  // It names no folder where the list has a row that cannot be read, or the folder is not there.
  for (const rows of [[['fore', 5], ['back', 'glyphs.back']], [['gone', 'glyphs.gone']], [['public.default', 'glyphs.gone'], ['back', 'glyphs.back']]]) await assert.rejects(inStore(await projectWith({ ...listing(rows), 'glyphs/': null })), /Rename the folder of the layer that is the drawing to glyphs/);
});

test('the only source of a UFO that names its drawing by a name another layer has too is that master (#1004)', async () => {
  for (const [name, rows] of /** @type {[string, string[][]][]} */ ([['public.default', [['public.default', 'glyphs'], ['public.default', 'glyphs.back']]], ['a', [['a', 'glyphs'], ['a', 'glyphs.back']]], ['a', [['a', 'glyphs.back'], ['a', 'glyphs']]]])) {
    const s = await inStore(await projectWith(listing(rows), undefined, lightNames(name)));
    let { font } = s;
    for (const round of [1, 2]) {
      assert.deepEqual([font.masters.map((/** @type {any} */ m) => m.name), widthOf(font), font.designspace.extraSources], [['Light', 'Bold'], round === 1 ? WAS : 777, []], `${name} ${round}`);
      await s.store.save({ font: wider(font) });
      assert.deepEqual([drawn(s.light().get('glyphs/n.glif')), only(s.light(), BACK)], [777, BACK]);
      font = (await s.again()).font;
    }
  }
  // Each UFO has a first source of its own.
  const project = await projectWith(listing([['a', 'glyphs'], ['a', 'glyphs.back']]), undefined, (t) => lightNames('a')(t).replace('filename="StemmaTest-Bold.ufo"', '$& layer="a"'));
  for (const [file, text] of Object.entries(listing([['a', 'glyphs'], ['a', 'glyphs.back']]))) project.set(`${ROOT}/sources/StemmaTest-Bold.ufo/${file}`, enc(text));
  assert.deepEqual((await inStore(project)).font.masters.map((/** @type {any} */ m) => m.name), ['Light', 'Bold']);
  // One that spells the UFO's file name another way is a source of the same UFO, and stays text as it was: as a master it would be written over the first (#1004).
  const spelled = await inStore(await projectWith(listing([['a', 'glyphs'], ['a', 'glyphs.back']]), undefined, (t) => t.replace('</sources>', `${source('a', 500, './StemmaTest-Light.ufo')}</sources>`)));
  assert.deepEqual([spelled.font.masters.length, spelled.font.designspace.extraSources.length], [2, 1]);
  await spelled.store.save({ font: wider(spelled.font) });
  assert.equal(widthOf((await spelled.again()).font), 777);
  // Of two such sources the first is the master, and the second means the other layer.
  const both = await inStore(await projectWith(listing([['a', 'glyphs'], ['a', 'glyphs.back']]), undefined, (t) => lightNames('a')(t).replace('</sources>', `${source('a', 500)}</sources>`)));
  assert.deepEqual([both.font.masters.length, both.font.designspace.intermediates.map((/** @type {any} */ im) => im.layer)], [2, ['glyphs.back']]);
});

test('a master whose drawing is called what a smart layer is stays one when a glyph gets a smart layer (#1004)', async () => {
  const name = 'com.stemma.smart.1', s = await inStore(await projectWith(listing([[name, 'glyphs'], ['back', 'glyphs.back']]), undefined, lightNames(name)));
  const add = (/** @type {any} */ font, /** @type {string} */ op, /** @type {any} */ args) => registry.apply(font, { op, args }).font;
  const font = add(add(s.font, 'addGlyphAxis', { glyph: 'n', name: 'Fat', min: 0, max: 200 }), 'addSmartLayer', { glyph: 'n', location: { Fat: 100 } });
  await s.store.save({ font });
  assert.doesNotMatch(dec([...s.root.files].find(([p]) => p.endsWith(DESIGNSPACE))?.[1]) ?? '', /layer=/, 'the name would mean two layers');
  const again = (await s.again()).font;
  assert.deepEqual([again.masters.map((/** @type {any} */ m) => m.name), again.glyphs.n.smartLayers['m-light'].length, widthOf(again)], [['Light', 'Bold'], 1, WAS]);
});

test('a drawing called what a second smart layer would be keeps its name in the source while there is one (#1004)', async () => {
  const name = 'com.stemma.smart.2', s = await inStore(await projectWith(listing([[name, 'glyphs'], ['back', 'glyphs.back']]), undefined, lightNames(name)));
  const add = (/** @type {any} */ font, /** @type {string} */ op, /** @type {any} */ args) => registry.apply(font, { op, args }).font;
  await s.store.save({ font: add(add(s.font, 'addGlyphAxis', { glyph: 'n', name: 'Fat', min: 0, max: 200 }), 'addSmartLayer', { glyph: 'n', location: { Fat: 100 } }) });
  assert.match(dec([...s.root.files].find(([p]) => p.endsWith(DESIGNSPACE))?.[1]) ?? '', /layer="com\.stemma\.smart\.2"/);
  assert.equal((await s.again()).font.masters.length, 2);
});

test('a source whose layer got another name is no loss in the record of the first save (#1004)', async () => {
  const s = await inStore(await projectWith(listing([['public.default', 'glyphs'], ['public.default', 'glyphs.back']]), undefined, (t) => t.replace('</sources>', `${source('public.default', 500)}</sources>`)));
  await s.store.save({ font: s.font, places: placesOf(s.report) });
  assert.deepEqual(dropped(s.originals()), []);
  assert.match(dec([...s.root.files].find(([p]) => p.endsWith(DESIGNSPACE))?.[1]) ?? '', /layer="back"/);
});

test('a layer\'s name with characters XML keeps for itself is written as it is in a source that gets it (#1004)', async () => {
  const both = source('public.default', 400) + source('public.default', 500);
  const s = await inStore(await projectWith(listing([['public.default', 'glyphs.a &"<b'], ['fore', 'glyphs']], layer('glyphs.a &"<b')), undefined, (t) => t.replace('</sources>', `${both}</sources>`)));
  await s.store.save({ font: s.font });
  const { font } = await s.again();
  assert.deepEqual([font.masters.length, font.designspace.intermediates.map((/** @type {any} */ im) => im.name), font.designspace.extraSources.length], [2, ['a &"<b'], 1]);
  assert.match(font.designspace.extraSources[0], /layer="a &amp;&quot;&lt;b"/);
});

test('a second master from one UFO gets a UFO with the files that Stemma does not read, and lists no folder that is not there (#1004)', async () => {
  const s = await inStore(await projectWith({ ...listing([['public.default', 'glyphs'], ['back', 'glyphs.back']]), 'features.fea': '# mine' }, undefined, (t) => t.replace('</sources>', `<source filename="StemmaTest-Light.ufo" name="Mid"><location><dimension name="Weight" xvalue="500"/></location></source></sources>`)));
  await s.store.save({ font: s.font });
  const second = new Map([...s.root.files].flatMap(([p, d]) => (p.includes('/StemmaTest-Light-2.ufo/') ? [[p.split('/StemmaTest-Light-2.ufo/')[1], dec(d)]] : [])));
  assert.deepEqual([only(second, BACK), second.get('features.fea')], [BACK, '# mine']);
  for (const [, folder] of rowsIn(second)) assert.ok(second.has(`${folder}/contents.plist`), folder);
});

test('a row for the drawing among a master\'s other layers, as an old checkpoint can hold, is not listed twice (#1004)', () => {
  const font = createSampleFont();
  font.masters[0].ufo = { ...font.masters[0].ufo, layers: [['old', 'glyphs'], ['back', 'glyphs.back']] };
  const list = [...writeSources(font, 'sources').files].find(([p]) => p.endsWith('Light.ufo/layercontents.plist'))?.[1];
  assert.deepEqual(parsePlist(list), [['public.default', 'glyphs'], ['back', 'glyphs.back']]);
});

test('a contents.plist of a background layer that cannot be read is said by the open and by triage, and fails no export (#1020)', async (t) => {
  for (const [text, why] of [['<plist><dict><key>n', /XML: <key> is never closed/], [writePlist(['n.glif']), /it is a list, not a dictionary/], [writePlist({ n: 5 }), /n is a number, not a file name/]]) {
    const files = await projectWith(listing([['public.default', 'glyphs'], ['back', 'glyphs.back']], { ...BACK, 'glyphs.back/contents.plist': String(text) }));
    const s = await inStore(files), lines = s.report.problems.filter((/** @type {any} */ p) => p.file.endsWith('glyphs.back/contents.plist'));
    assert.equal(lines.length, 1);
    assert.match(lines[0].problem, text.includes('<integer>') ? /^of the background layer back cannot be read in part: / : /^of the background layer back cannot be read: /);
    assert.match(lines[0].problem, /** @type {RegExp} */ (why));
    assert.ok(await s.store.exportFile({ projectId: s.projectId, format: 'glyphs', strict: true }), 'the layer is in no export');
    await s.store.save({ font: wider(s.font), places: placesOf(s.report) });
    assert.equal(s.light().get('glyphs.back/contents.plist'), text);
    assert.deepEqual(dropped(s.originals()), []);

    const dir = await mkdtemp(join(tmpdir(), 'stemma-layers-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const disk = createNodeFS(dir);
    for (const [p, data] of files) await disk.write(p, data);
    const { stdout } = spawnSync(process.execPath, [BIN, 'triage', join(dir, ROOT)], { encoding: 'utf8' });
    assert.match(stdout, /glyphs\.back\/contents\.plist of the background layer back cannot be read/);
  }
  // It is said once of a folder that two rows name, or a UFO that two masters share, and not of a layer that a source names, which has a line of its own.
  const bad = { ...BACK, 'glyphs.back/contents.plist': writePlist({ n: 5 }) }, lineCount = async (/** @type {any} */ rows, /** @type {string} */ more) => (await inStore(await projectWith(listing(rows, bad), undefined, (t) => t.replace('</sources>', `${more}</sources>`)))).report.problems.filter((/** @type {any} */ p) => p.file?.endsWith('glyphs.back/contents.plist')).map((/** @type {any} */ p) => /background/.test(p.problem));
  const two = [['public.default', 'glyphs'], ['back', 'glyphs.back']];
  assert.deepEqual(await lineCount([...two, ['again', 'glyphs.back']], ''), [true]);
  assert.deepEqual(await lineCount(two, '<source filename="StemmaTest-Light.ufo" name="Mid"><location><dimension name="Weight" xvalue="500"/></location></source>'), [true]);
  assert.deepEqual(await lineCount(two, source('back', 500)), [false]);
  // A list with nothing wrong, and a layer with no list of files, are said nothing of.
  const sound = await inStore(await projectWith(listing([['public.default', 'glyphs'], ['back', 'glyphs.back'], ['none', 'glyphs.none']])));
  assert.deepEqual(sound.report.problems, []);
});
