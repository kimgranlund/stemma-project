// A UFO's plist that holds another type than the format has (#935, src/store/plistTypes.js): the open says so and takes
// nothing from it, and the first save keeps the file. And a layer folder nothing lists: a new layer takes another one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSampleFont } from '../src/data/sampleFont.js';
import { registry } from '../src/kernel/index.js';
import { createMemoryFS } from '../src/store/fs.js';
import { saveProject } from '../src/store/project.js';
import { createProjectStore } from '../src/store/store.js';
import { createNodeFS } from '../bin/host.mjs';

const ROOT = 'StemmaTest.stemma', LIGHT = 'sources/StemmaTest-Light.ufo';
const BIN = new URL('../bin/stemma.mjs', import.meta.url).pathname;
const enc = (/** @type {string} */ t) => new TextEncoder().encode(t);
const dec = (/** @type {any} */ d) => (d ? new TextDecoder().decode(d) : undefined);
const plist = (/** @type {string} */ body) => `<?xml version="1.0"?><plist version="1.0">${body}</plist>`;
const row = (/** @type {string[]} */ ...texts) => `<array>${texts.map((t) => `<string>${t}</string>`).join('')}</array>`;
const GLIF = '<glyph name="n" format="2"><advance width="500"/><note>mine</note></glyph>', LISTS_N = plist('<dict><key>n</key><string>n.glif</string></dict>');

/** The sample font's project with these files of Light's UFO instead. @param {Record<string, string>} edits @param {any} [font] @returns {Promise<Map<string, Uint8Array>>} */
async function projectWith(edits, font = createSampleFont()) {
  const fs = createMemoryFS();
  await saveProject(fs, font);
  for (const [p, text] of Object.entries(edits)) fs.files.set(`${ROOT}/${LIGHT}/${p}`, enc(text));
  return new Map([...fs.files].filter(([p]) => !p.includes('/cache/')));
}

/** Those files brought into a store: what the open answered, and its files under Light's UFO and in originals/. @param {Iterable<[string, Uint8Array]>} files */
async function inStore(files, linked = false) {
  const root = createMemoryFS(), store = createProjectStore(root, { remember: true, locks: null });
  const opened = await store.importFiles({ files: [...files], linked });
  const base = `projects/${opened.projectId}/${ROOT}/`, under = (/** @type {string} */ dir) => new Map([...root.files].flatMap(([p, d]) => (p.startsWith(`${base}${dir}/`) ? [[p.slice(base.length + dir.length + 1), dec(d)]] : [])));
  return { root, store, ...opened, light: () => under(LIGHT), originals: () => under('originals') };
}

const lines = (/** @type {any} */ report, /** @type {string} */ file) => report.problems.filter((/** @type {any} */ p) => p.file === `${ROOT}/${LIGHT}/${file}`);
/** What the file service sends with the first save (src/store/fileSave.js). @param {any} report */
const placesOf = (report) => report.problems.flatMap((/** @type {any} */ p) => (p.altered ? p.places : []));
const wider = (/** @type {any} */ font) => ({ ...font, glyphs: { ...font.glyphs, n: { ...font.glyphs.n, layers: Object.fromEntries(Object.entries(font.glyphs.n.layers).map(([m, l]) => [m, { ...l, width: 777 }])) } } });
const intermediate = (/** @type {any} */ font) => registry.apply(font, { op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 500 } } }).font;
const record = (/** @type {Map<string, string | undefined>} */ originals) => JSON.parse([...originals].find(([p]) => /^[0-9A-Z]{26}\.json$/.test(p))?.[1] ?? 'null');

const ROOTS = { 'a list': row('me'), 'an empty list': '<array/>', 'a text': '<string>me</string>', nothing: '', 'a number': '<integer>3</integer>', 'a date': '<date>2026-01-01T00:00:00Z</date>', 'a dictionary': '<dict><key>me</key><string>x</string></dict>' };

for (const file of ['kerning.plist', 'groups.plist', 'lib.plist', 'fontinfo.plist', 'glyphs/contents.plist', 'layercontents.plist']) {
  test(`${file} of another type: the open names it and takes nothing from it, and the first save keeps it`, async () => {
    const wanted = file === 'layercontents.plist' ? 'a list of layers' : 'a dictionary';
    for (const [kind, body] of Object.entries(ROOTS)) {
      if (kind === wanted || (kind === 'a list' && file === 'layercontents.plist')) continue;
      for (const edited of [false, true]) {
        const old = plist(file === 'glyphs/contents.plist' ? body.replace('>me<', '>n.glif<') : body), what = `${file} ${kind} ${edited}`, s = await inStore(await projectWith({ [file]: old }));
        const [said, ...more] = lines(s.report, file);
        assert.equal(said?.problem, `holds ${kind}, not ${wanted}, so it was taken as empty. Mend the file and open the font again`, what);
        assert.deepEqual([more.length, said.altered], [0, true]);
        assert.deepEqual(said.places.map((/** @type {any} */ p) => [p.kind, p.file, p.at, 'was' in p]), [['unread', `${LIGHT}/${file}`, [], false]], what);
        const light = s.font.masters[0];
        assert.equal(light.name, 'Light');
        if (file === 'kerning.plist') assert.deepEqual(light.kerning, {}, what);
        if (file === 'groups.plist') assert.deepEqual(light.groups, {}, what);
        if (file === 'lib.plist') assert.deepEqual(light.ufo.lib, {}, what);
        if (file === 'glyphs/contents.plist') assert.deepEqual([light.ufo.contents, Object.keys(s.font.glyphs)], [{}, ['n', 'o', 'v']], what);
        if (file === 'layercontents.plist') assert.ok(s.font.glyphs.n.layers[light.id].paths.length, what);

        const was = s.light();
        await s.store.save({ font: edited ? wider(s.font) : s.font, places: placesOf(s.report) });
        assert.doesNotMatch(s.light().get(file) ?? '', /<key>(\d+|\$date)<\/key>/, what);
        assert.deepEqual([...was.keys()].filter((p) => !s.light().has(p)), [], `${what}: no file goes`);
        const kept = record(s.originals());
        // A type with nothing in it loses nothing.
        if (!['nothing', 'an empty list'].includes(kind)) {
          assert.equal(s.originals().get(`${createHash('sha256').update(old).digest('hex')}.plist`), old, what);
          assert.deepEqual(kept.places.filter((/** @type {any} */ p) => p.kind === 'dropped'), [], what);
        }
        assert.deepEqual(lines((await s.store.load({ projectId: s.projectId })).report, file), [], what);
      }
    }
  });
}

test('an entry of another type is left out by itself, with its place and its text, and the rest is read', async () => {
  const dict = (/** @type {Record<string, string>} */ o) => plist(`<dict>${Object.entries(o).map(([k, v]) => `<key>${k}</key>${v}`).join('')}</dict>`);
  /** @type {[string, string, string, [string[], string][], (m: any, font: any) => any, any][]} file, text, what the line lists, the places, what is read and what it is */
  const cases = [
    ['kerning.plist', dict({ n: '<string>x</string>', o: '<dict><key>n</key><string>-20</string><key>v</key><integer>-10</integer></dict>' }), '2 entries that cannot be read, so they were left out: n is a text, not a dictionary; o with n is a text, not a number', [[['n'], 'x'], [['o', 'n'], '-20']], (m) => m.kerning, { o: { v: -10 } }],
    ['groups.plist', dict({ a: '<string>n o</string>', b: row('n') }), 'an entry that cannot be read, so it was left out: a is a text, not a list', [[['a'], 'n o']], (m) => m.groups, { b: ['n'] }],
    ['lib.plist', dict({ 'public.glyphOrder': '<integer>3</integer>', 'com.stemma.masterId': row('m'), 'x.y': '<true/>' }), '2 entries that cannot be read, so they were left out: public.glyphOrder is a number, not a list; com.stemma.masterId is a list, not a text', [[['public.glyphOrder'], '3'], [['com.stemma.masterId'], '<array>\n\t<string>m</string>\n</array>']], (m) => [m.id, m.ufo.lib], ['Light', { 'x.y': true }]],
    ['fontinfo.plist', dict({ familyName: row('A'), ascender: '<string>700</string>', postscriptBlueValues: '<string>x</string>', unitsPerEm: '<integer>1000</integer>', versionMajor: '<integer>2</integer>' }), '3 entries that cannot be read, so they were left out: familyName is a list, not a text; ascender is a text, not a number; postscriptBlueValues is a text, not a list of numbers', [[['familyName'], '<array>\n\t<string>A</string>\n</array>'], [['ascender'], '700'], [['postscriptBlueValues'], 'x']], (m, font) => [m.metrics, font.familyName, m.ufo.fontinfo], [{ baseline: 0 }, 'Stemma Test', { versionMajor: 2 }]],
    ['glyphs/contents.plist', dict({ n: '<string>n.glif</string>', o: row('o.glif'), v: '<string/>' }), '2 entries that cannot be read, so they were left out: o is a list, not a file name; v is an empty text, not a file name', [[['o'], '<array>\n\t<string>o.glif</string>\n</array>'], [['v'], '']], (m) => m.ufo.contents, { n: 'n.glif' }],
  ];
  for (const [file, text, list, places, read, is] of cases) {
    const s = await inStore(await projectWith({ [file]: text }));
    const said = lines(s.report, file);
    assert.deepEqual(said.map((/** @type {any} */ p) => p.problem), [`has ${list}. Mend the file and open the font again`]);
    assert.deepEqual(said[0].places.map((/** @type {any} */ p) => [p.at, p.was]), places);
    assert.deepEqual(read(s.font.masters[0], s.font), is, file);
    await s.store.save({ font: s.font, places: placesOf(s.report) });
    assert.ok([...s.originals().values()].includes(text), file);
    assert.deepEqual(record(s.originals()).places.filter((/** @type {any} */ p) => p.kind === 'dropped'), [], file);
    assert.deepEqual(lines((await s.store.load({ projectId: s.projectId })).report, file), [], file);
  }
});

test('the first save finds each entry left out at the place the open gave it, whatever the entry holds', async () => {
  const drawing = row('public.default', 'glyphs'), back = row('back', 'glyphs.back');
  /** @type {[string, (v: string) => string, string[]][]} file, its text around the value, the value's place */
  const around = [
    ['layercontents.plist', (v) => `<array>${v}${drawing}</array>`, ['place', '1']],
    ['layercontents.plist', (v) => `<array>${drawing}${v}${back}</array>`, ['place', '2']],
    ['kerning.plist', (v) => `<dict><key>n</key>${v}</dict>`, ['n']],
    ['kerning.plist', (v) => `<dict><key>o</key><dict><key>n</key>${v}<key>v</key><integer>-10</integer></dict></dict>`, ['o', 'n']],
    ['groups.plist', (v) => `<dict><key>a</key>${v}</dict>`, ['a']],
    ['glyphs/contents.plist', (v) => `<dict><key>n</key><string>n.glif</string><key>o</key>${v}</dict>`, ['o']],
    ['lib.plist', (v) => `<dict><key>public.glyphOrder</key>${v}</dict>`, ['public.glyphOrder']],
    ['fontinfo.plist', (v) => `<dict><key>ascender</key>${v}</dict>`, ['ascender']],
  ];
  // Reading takes the line breaks out of data, and an empty dictionary has no text.
  const values = ['<string/>', '<true/>', '<date>2026-01-01T00:00:00Z</date>', '<data>\n\tQUJD\n\tREVG\n</data>', '<dict/>', '<dict><key>k</key><string>x</string></dict>'];
  for (const [file, text, at] of around) for (const v of [...values, ...(file === 'layercontents.plist' ? [row('other'), '<string>other</string>'] : [])]) {
    if (file === 'kerning.plist' && at.length === 1 && v.startsWith('<dict')) continue; // a row is one
    const what = `${file} ${at} ${v}`, s = await inStore(await projectWith({ [file]: plist(text(v)), 'glyphs.back/contents.plist': LISTS_N, 'glyphs.back/n.glif': GLIF }));
    assert.deepEqual(lines(s.report, file).flatMap((/** @type {any} */ p) => p.places.map((/** @type {any} */ q) => q.at)), [at], what);
    await s.store.save({ font: s.font, places: placesOf(s.report) });
    assert.deepEqual(record(s.originals()).places.map((/** @type {any} */ p) => [p.kind, p.at]), [['unread', at]], what);
  }
});

test('a row for the default layer that cannot be read does not make a background the drawing', async () => {
  const s = await inStore(await projectWith({ 'layercontents.plist': plist(`<array>${row('public.default')}${row('back', 'glyphs.back')}</array>`), 'glyphs.back/contents.plist': LISTS_N, 'glyphs.back/n.glif': GLIF }));
  assert.match(lines(s.report, 'layercontents.plist')[0].problem, /^has an entry .* place 1 is a list, not a name and a folder\./);
  const light = s.font.masters[0];
  assert.deepEqual([light.ufo.layers, Object.keys(light.ufo.contents)], [[['back', 'glyphs.back']], ['n', 'o', 'v']]);
  assert.ok(s.font.glyphs.n.layers[light.id].paths.length);
});

test('a contents.plist of an intermediate or a smart layer that is of another type is named too', async () => {
  const font = intermediate(createSampleFont());
  font.glyphs.n.smartLayers = { 'm-light': [{ ...structuredClone(font.glyphs.n.layers['m-light']), smartId: 's1' }] };
  for (const folder of ['glyphs.{500}', 'glyphs.com.stemma.smart.1']) {
    const s = await inStore(await projectWith({ [`${folder}/contents.plist`]: plist(row('n.glif')) }, font));
    const said = lines(s.report, `${folder}/contents.plist`);
    assert.deepEqual(said.map((/** @type {any} */ p) => [p.problem.split(',')[0], p.places[0].master]), [['holds a list', s.font.masters[0].id]]);
    const drawing = s.light().get(`${folder}/n.glif`);
    assert.ok(drawing);
    await s.store.save({ font: s.font });
    assert.equal(s.light().get(`${folder}/n.glif`), drawing, 'its drawings stay');
  }
});

test('a smart layer\'s folder that layercontents.plist does not list is left alone, also when a smart layer is added', async () => {
  const font = createSampleFont(), folder = 'glyphs.com.stemma.smart.1';
  const smart = (/** @type {any} */ f) => ({ ...f, glyphs: { ...f.glyphs, n: { ...f.glyphs.n, smartLayers: { [f.masters[0].id]: [{ ...structuredClone(f.glyphs.n.layers[f.masters[0].id]), smartId: 's1' }] } } } });
  const s = await inStore(await projectWith({ 'layercontents.plist': plist('<string>x</string>') }, smart(font)));
  const drawing = s.light().get(`${folder}/n.glif`), list = s.light().get(`${folder}/contents.plist`);
  assert.ok(drawing && list);
  await s.store.save({ font: s.font });
  await s.store.save({ font: wider(s.font) });
  assert.deepEqual([s.light().get(`${folder}/n.glif`), s.light().get(`${folder}/contents.plist`)], [drawing, list]);
  await s.store.save({ font: smart(s.font) });
  assert.equal(s.light().get(`${folder}/n.glif`), drawing);
  const again = await s.store.load({ projectId: s.projectId });
  assert.equal(again.font.glyphs.n.smartLayers[again.font.masters[0].id].length, 1);
});

/** The folders of Light's UFO, but for glyphs. @param {Map<string, any>} light */
const folders = (light) => [...new Set([...light.keys()].flatMap((p) => (p.startsWith('glyphs.') ? [p.split('/')[0]] : [])))].sort();

test('a new intermediate layer leaves a folder that nothing lists alone, whatever the case of its name, and keeps its own from save to save', async () => {
  for (const [there, name, own] of [['glyphs.{500}', null, 'glyphs.{500}_'], ['glyphs.a_', 'A', 'glyphs.A__'], ['glyphs.{600}', null, 'glyphs.{500}']]) {
    const s = await inStore(await projectWith({ [`${there}/contents.plist`]: LISTS_N, [`${there}/n.glif`]: GLIF }));
    const added = intermediate(s.font), font = name ? registry.apply(added, { op: 'setIntermediate', args: { id: 'i1', name } }).font : added;
    const alone = () => assert.deepEqual([folders(s.light()), s.light().get(`${there}/n.glif`), s.light().get(`${there}/contents.plist`)], [[there, own].sort(), GLIF, LISTS_N]);
    // Added, changed, undone and done again: always the one folder.
    for (const f of [font, wider(font), s.font, font]) { await s.store.save({ font: f }); alone(); }
    const again = await s.store.load({ projectId: s.projectId });
    assert.equal(again.font.designspace.intermediates[0].layer, own);
    assert.ok(again.font.glyphs.n.intermediates.i1.paths.length);
    await s.store.save({ font: wider(again.font) });
    alone();
  }
});

test('a layer that has a folder keeps it when another one that comes before it would ask for the same', async () => {
  const s = await inStore(await projectWith({}, intermediate(createSampleFont())));
  const [old] = s.font.designspace.intermediates;
  assert.equal(old.layer, 'glyphs.{500}');
  await s.store.save({ font: { ...s.font, designspace: { ...s.font.designspace, intermediates: [{ id: 'i2', name: old.name, master: old.master, location: { wght: 400 } }, old] } } });
  assert.match(s.light().get('glyphs.{500}/contents.plist') ?? '', /n\.glif/);
});

test('a layer keeps its folder when another store saves it, and takes another one where the project was put back by somebody else', async () => {
  const s = await inStore(await projectWith({})), font = intermediate(s.font);
  await s.store.save({ font });
  await createProjectStore(s.root, { remember: true, locks: null }).save({ font: wider(font) });
  assert.deepEqual(folders(s.light()), ['glyphs.{500}']);

  await s.store.save({ font: s.font });
  for (const p of [...s.root.files.keys()]) if (p.startsWith(`projects/${s.projectId}/`)) s.root.files.delete(p);
  for (const [p, d] of await projectWith({ 'glyphs.{500}/contents.plist': LISTS_N, 'glyphs.{500}/n.glif': GLIF })) s.root.files.set(`projects/${s.projectId}/${p}`, d);
  await s.store.save({ font });
  assert.deepEqual([folders(s.light()), s.light().get('glyphs.{500}/n.glif')], [['glyphs.{500}', 'glyphs.{500}_'], GLIF]);
});

test('in a linked folder and with the binary the folder that nothing lists stays as it is', async (t) => {
  const files = await projectWith({ 'glyphs.{500}/contents.plist': LISTS_N, 'glyphs.{500}/n.glif': GLIF });
  const s = await inStore(files, true), linkedFS = createMemoryFS([...files].map(([p, d]) => [p.slice(ROOT.length + 1), d]));
  await s.store.save({ font: intermediate(s.font) });
  await s.store.syncLinked({ projectId: s.projectId, linkedFS });
  assert.equal(dec(linkedFS.files.get(`${LIGHT}/glyphs.{500}/n.glif`)), GLIF);
  assert.ok(linkedFS.files.has(`${LIGHT}/glyphs.{500}_/n.glif`));

  // The second folder differs from the one the layer asks for in case alone; many disks take them for one.
  const add = `edit addIntermediate glyph=n master=Light location='{"wght":500}' -- Between`;
  for (const [there, own, steps] of /** @type {[string, string, string[]][]} */ ([['glyphs.{500}', 'glyphs.{500}_', [add]], ['glyphs.a_', 'glyphs.A__', [add, 'edit setIntermediate id=i1 name=A -- Name it']]])) {
    const { ufo, stemma } = await onDisk(t, { [`${there}/contents.plist`]: LISTS_N, [`${there}/n.glif`]: GLIF });
    stemma(...steps, 'save', 'edit setWidth width=640 -- Wider', 'save');
    assert.equal(await readFile(join(ufo, there, 'n.glif'), 'utf8'), GLIF);
    assert.deepEqual((await readdir(ufo)).filter((n) => n.startsWith('glyphs.')).sort(), [there, own].sort());
  }
});

/** The project with these files, on disk, and the binary on it. @param {any} t @param {Record<string, string>} edits */
async function onDisk(t, edits) {
  const dir = await mkdtemp(join(tmpdir(), 'stemma-plist-types-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const disk = createNodeFS(dir);
  for (const [p, d] of await projectWith(edits)) await disk.write(p, d);
  const stemma = (/** @type {string[]} */ ...lines) => { const r = spawnSync(process.execPath, [BIN, join(dir, ROOT), ...lines.flatMap((l) => ['-e', l])], { encoding: 'utf8', input: '' }); assert.equal(r.status, 0, r.stderr); return r; };
  return { folder: join(dir, ROOT), ufo: join(dir, ROOT, LIGHT), stemma };
}

test('the binary names a plist of another type, and its save counts it as changed on opening and keeps the file', async (t) => {
  for (const [file, text] of [['kerning.plist', plist(row('me'))], ['layercontents.plist', plist('<string>me</string>')], ['groups.plist', plist('<dict><key>a</key><string>n</string></dict>')]]) {
    const { folder, stemma } = await onDisk(t, { [file]: text });
    const { stdout, stderr } = stemma('save');
    assert.match(stderr, new RegExp(`${file.replace('.', '\\.')} (holds a (list|text), not a|has an entry that cannot be read)`));
    assert.match(stdout + stderr, /1 thing changed or left out on opening is now saved that way\. 1 file is kept as it was in originals\//);
    const names = await readdir(join(folder, 'originals'));
    assert.equal(await readFile(join(folder, 'originals', names.find((n) => n.endsWith('.plist')) ?? ''), 'utf8'), text);
    const kept = JSON.parse(await readFile(join(folder, 'originals', names.find((n) => /^[0-9A-Z]{26}\.json$/.test(n)) ?? ''), 'utf8'));
    assert.deepEqual(kept.places.map((/** @type {any} */ p) => p.kind), ['unread'], file);
  }
});
