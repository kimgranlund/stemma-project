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
import { num, parsePlist, writePlist } from '../src/formats/plist.js';
import { createMemoryFS } from '../src/store/fs.js';
import { saveProject } from '../src/store/project.js';
import { layersListed } from '../src/store/plistTypes.js';
import { createProjectStore } from '../src/store/store.js';
import { writeSources } from '../src/store/ufo.js';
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
      if (kind === 'nothing' && !/contents/.test(file)) continue; // as if it were not there
      for (const edited of [false, true]) {
        const old = plist(file === 'glyphs/contents.plist' ? body.replace('>me<', '>n.glif<') : body), what = `${file} ${kind} ${edited}`, s = await inStore(await projectWith({ [file]: old }));
        const [said, ...more] = lines(s.report, file);
        assert.equal(said?.problem, `holds ${kind}, not ${wanted}, so it was taken as empty. Mend the file and open the font again`, what);
        assert.deepEqual([more.length, said.altered, said.fix], [0, true, 'The next save writes the file without what is in it.']);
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
    ['fontinfo.plist', dict({ familyName: row('A'), styleName: '<integer>7</integer>', ascender: '<string>700</string>', postscriptBlueValues: '<string>x</string>', postscriptOtherBlues: '<string>y</string>', unitsPerEm: '<integer>1000</integer>', versionMajor: '<integer>2</integer>' }), '5 entries that cannot be read, so they were left out: familyName is a list, not a text; styleName is a number, not a text; ascender is a text, not a number; postscriptBlueValues is a text, not a list of numbers; postscriptOtherBlues is a text, not a list of numbers', [[['familyName'], '<array>\n\t<string>A</string>\n</array>'], [['styleName'], '7'], [['ascender'], '700'], [['postscriptBlueValues'], 'x'], [['postscriptOtherBlues'], 'y']], (m, font) => [m.metrics, font.familyName, m.ufo.fontinfo], [{ baseline: 0 }, 'Stemma Test', { versionMajor: 2 }]],
    ['glyphs/contents.plist', dict({ n: '<string>n.glif</string>', o: row('o.glif'), v: '<string/>' }), '2 entries that cannot be read, so they were left out: o is a list, not a file name; v is an empty text, not a file name', [[['o'], '<array>\n\t<string>o.glif</string>\n</array>'], [['v'], '']], (m) => m.ufo.contents, { n: 'n.glif' }],
  ];
  for (const [file, text, list, places, read, is] of cases) {
    const s = await inStore(await projectWith({ [file]: text }));
    const said = lines(s.report, file);
    assert.deepEqual(said.map((/** @type {any} */ p) => p.problem), [`has ${list}. Mend the file and open the font again`]);
    assert.equal(said[0].fix, `The next save writes the file without ${places.length > 1 ? 'those values' : 'that value'}.`);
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

test('a row that cannot be read is left out and no other row changes: the folder says which layer is the drawing', async () => {
  const bad = '<string>x</string>', noName = '<array><integer>1</integer><string>glyphs.x</string></array>', folder = { 'glyphs.b/contents.plist': LISTS_N, 'glyphs.b/n.glif': GLIF };
  /** @type {[string, string, string[][]][]} the file's rows, what is said of a readable one, and what a save lists: a name alone, the folder alone, neither, and with no row lost */
  const cases = [
    [bad + row('public.default', 'glyphs.b'), 'lists no layer in the folder glyphs|names the layer in glyphs.b public.default', [['public.default', 'glyphs'], ['b', 'glyphs.b']]],
    [bad + row('fore', 'glyphs'), '', [['fore', 'glyphs']]],
    [noName + row('back', 'glyphs.b'), 'lists no layer in the folder glyphs', [['public.default', 'glyphs'], ['back', 'glyphs.b']]],
    [row('fore', 'glyphs.b'), 'lists no layer in the folder glyphs', [['public.default', 'glyphs'], ['fore', 'glyphs.b']]],
  ];
  for (const [text, more, rows] of cases) {
    const file = plist(`<array>${text}</array>`), s = await inStore(await projectWith({ 'layercontents.plist': file, ...folder })), light = s.font.masters[0];
    assert.deepEqual(layersListed(parsePlist(file)).length, 1, text);
    const [first, ...rest] = lines(s.report, 'layercontents.plist').map((/** @type {any} */ p) => p.problem), others = text.startsWith('<array><string>') ? [first, ...rest] : rest;
    if (others === rest) assert.match(first, /^has an entry .*: place 1 is a (text|list), not a name and a folder\./);
    assert.deepEqual(others.map((/** @type {string} */ p, /** @type {number} */ i) => p.startsWith(more.split('|')[i])), more ? more.split('|').map(() => true) : [], text);
    assert.equal(s.font.glyphs.n.layers[light.id].width, 560, text);
    await s.store.save({ font: s.font, places: placesOf(s.report) });
    assert.deepEqual([parsePlist(s.light().get('layercontents.plist') ?? ''), s.light().get('glyphs.b/n.glif')], [rows, GLIF], text);
  }
});

test('the row for the drawing that stands in for a bad list is a new one each time', () => {
  layersListed('x')[0][1] = 'mine';
  assert.deepEqual(layersListed('x'), [['public.default', 'glyphs']]);
});

test('a line names five entries and counts the rest', async () => {
  const s = await inStore(await projectWith({ 'groups.plist': plist(`<dict>${[...'abcdefgh'].map((k) => `<key>${k}</key><true/>`).join('')}</dict>`) }));
  assert.match(lines(s.report, 'groups.plist')[0].problem, /^has 8 entries .*; e is true, not a list; and 3 more\. Mend/);
  assert.equal(lines(s.report, 'groups.plist')[0].places.length, 8);
});

test('kerning, groups, lib and font info with nothing in them open without a word, as if they were not there', async () => {
  for (const file of ['kerning.plist', 'groups.plist', 'lib.plist', 'fontinfo.plist']) {
    const s = await inStore(await projectWith({ [file]: plist('') }));
    assert.deepEqual(lines(s.report, file), [], file);
    await s.store.save({ font: s.font, places: placesOf(s.report) });
    if (/kerning|groups/.test(file)) assert.equal(s.light().get(file), plist(''), 'a save has nothing to write there');
    assert.deepEqual([...s.originals()], [], file);
  }
});

test('a metainfo.plist with nothing in it gives no format, which the open says', async () => {
  const s = await inStore(await projectWith({ 'metainfo.plist': plist('') }));
  assert.deepEqual(s.report.problems.map((/** @type {any} */ p) => p.problem), ['UFO format undefined; Stemma reads UFO 3']);
});

test('a master id of another type does not hide the default master that a save named', async () => {
  const files = await projectWith({}), path = [...files.keys()].find((p) => p.endsWith('.designspace')) ?? '';
  files.set(`${ROOT}/sources/StemmaTest-Bold.ufo/lib.plist`, enc(plist(`<dict><key>com.stemma.masterId</key>${row('m')}</dict>`)));
  // The axis's default is no number, so it is the default master's place, and only the name tells which that is.
  const lib = '<lib><dict><key>com.stemma.designspace</key><dict><key>defaultMaster</key><string>Bold</string></dict></dict></lib></designspace>';
  files.set(path, enc((dec(files.get(path)) ?? '').replace(/<lib>[\s\S]*?<\/lib>/, '').replace('</designspace>', lib).replace(/(<axis [^>]*default=")[^"]*/, '$17OO')));
  const { font, report } = await inStore(files), said = report.problems.filter((/** @type {any} */ p) => /default master/.test(p.problem));
  assert.deepEqual([font.defaultMaster, font.designspace.axes[0].default, said.length], ['Bold', 700, 1]);
  assert.match(said[0].problem, /its default was 7OO, .* is now 700, the place of Bold, the default master/);
});

test('a dictionary that has a key $data, $date or $real beside others is a dictionary, and a save writes all of it', async () => {
  for (const key of ['$data', '$date', '$real']) {
    const lib = { [key]: 'mine', 'x.y': { [key]: 'too', z: true } }, s = await inStore(await projectWith({ 'lib.plist': writePlist(lib), 'groups.plist': writePlist({ a: { [key]: 'x', b: 'y' } }) }));
    assert.deepEqual([lines(s.report, 'lib.plist'), s.font.masters[0].ufo.lib], [[], lib]);
    assert.match(lines(s.report, 'groups.plist')[0].problem, /: a is a dictionary, not a list\./);
    await s.store.save({ font: wider(s.font), places: placesOf(s.report) });
    const { 'public.glyphOrder': _order, 'com.stemma.masterId': _id, ...now } = parsePlist(s.light().get('lib.plist') ?? '');
    assert.deepEqual(now, lib);
  }
  const both = { $real: 1, x: 2 };
  assert.deepEqual([num(both), num({ $real: 1 }), num(3)], [both, 1, 3], 'nor is it a number');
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

/** Light's intermediate i1 with this name, and its n at 333. @param {any} font @param {string} name */
function called(font, name) {
  const f = registry.apply(font, { op: 'setIntermediate', args: { id: 'i1', name } }).font, n = f.glyphs.n;
  return { ...f, glyphs: { ...f.glyphs, n: { ...n, intermediates: { ...n.intermediates, i1: { ...n.intermediates.i1, width: 333 } } } } };
}
const drawn = (/** @type {string | undefined} */ glif) => Number(/<advance width="([^"]*)"/.exec(glif ?? '')?.[1]);
const anotherStore = (/** @type {any} */ s) => createProjectStore(s.root, { remember: true, locks: null });

test('an intermediate layer named as the default layer has a folder of its own and is read back, whenever it got the name', async () => {
  const OWN = 'glyphs.public.default';
  /** @type {[string, string[], string, string[]][]} the names it has, one save each, then its folder and the folders there are */
  const orders = [
    ['before the first save', ['public.default'], OWN, [OWN]],
    ['after it', ['{500}', 'public.default'], OWN, [OWN, 'glyphs.{500}']],
    ['named back', ['{500}', 'public.default', '{500}'], 'glyphs.{500}', [OWN, 'glyphs.{500}']],
    ['and once more', ['public.default', '{500}', 'public.default', 'public.default'], OWN, [OWN, 'glyphs.{500}']],
  ];
  for (const other of [false, true]) for (const [what, names, own, all] of orders) {
    const s = await inStore(await projectWith({})), was = s.font.glyphs.n.layers[s.font.masters[0].id].width, added = intermediate(s.font);
    for (const name of names) await s.store.save({ font: called(added, name) });
    const last = names[names.length - 1];
    // Another store knows the folder only by the list on disk.
    if (other) for (const k of [1, 2]) await anotherStore(s).save({ font: { ...called(added, last), rev: k } });
    assert.deepEqual([folders(s.light()), drawn(s.light().get('glyphs/n.glif')), drawn(s.light().get(`${own}/n.glif`))], [all, was, 333], what);
    assert.deepEqual(parsePlist(s.light().get('layercontents.plist') ?? ''), [['public.default', 'glyphs'], [last, own]], what);
    const again = (await s.store.load({ projectId: s.projectId })).font;
    // Only the layer in glyphs may be called public.default, so an open gives another one a name of its own (#965).
    assert.deepEqual([again.designspace.intermediates.map((/** @type {any} */ im) => [im.name, im.layer]), again.glyphs.n.intermediates.i1.width, again.glyphs.n.layers[again.masters[0].id].width], [[[last === 'public.default' ? 'public.default_' : last, own]], 333, was], what);
    assert.deepEqual([...s.originals()], [], what);
    // Read at an open, it stays where it is under any name.
    for (const name of ['public.default', '{500}', 'x']) {
      await s.store.save({ font: called(again, name) });
      assert.deepEqual([folders(s.light()), parsePlist(s.light().get('layercontents.plist') ?? '')], [all, [['public.default', 'glyphs'], [name, own]]], `${what}, then ${name}`);
    }
  }
});

test('a glyph that left a layer while it had another name does not come back when the layer is named back', async () => {
  const s = await inStore(await projectWith({})), both = registry.apply(intermediate(s.font), { op: 'addIntermediate', args: { glyph: 'o', master: 'Light', location: { wght: 500 } } }).font;
  await s.store.save({ font: both });
  await s.store.save({ font: called(both, 'public.default') });
  const less = registry.apply(called(both, 'public.default'), { op: 'deleteIntermediate', args: { id: 'i1', glyph: 'o' } }).font;
  await s.store.save({ font: less });
  assert.ok(s.light().has('glyphs.{500}/o.glif'), 'the folder it left is as it was, and nothing lists it');
  assert.deepEqual((await s.store.load({ projectId: s.projectId })).font.glyphs.o.intermediates, undefined);
  const t = await inStore(await projectWith({}));
  for (const f of [both, called(both, 'public.default'), less, called(less, '{500}')]) await t.store.save({ font: { ...f, project: t.font.project } });
  assert.deepEqual([...t.light().keys()].filter((p) => p.startsWith('glyphs.{500}/')).sort(), ['glyphs.{500}/contents.plist', 'glyphs.{500}/n.glif']);
  const { font } = await t.store.load({ projectId: t.projectId });
  assert.deepEqual([font.glyphs.n.intermediates.i1.width, font.glyphs.o.intermediates], [333, undefined]);
});

test('an intermediate layer with the name of a background keeps one folder of its own, also for another store', async () => {
  const s = await inStore(await projectWith({ 'layercontents.plist': plist(`<array>${row('public.default', 'glyphs')}${row('back', 'glyphs.b')}</array>`), 'glyphs.b/contents.plist': LISTS_N, 'glyphs.b/n.glif': GLIF }));
  const font = called(intermediate(s.font), 'back');
  await s.store.save({ font });
  for (const k of [1, 2]) await anotherStore(s).save({ font: { ...font, rev: k } });
  assert.deepEqual([folders(s.light()), s.light().get('glyphs.b/n.glif'), drawn(s.light().get('glyphs.back/n.glif'))], [['glyphs.b', 'glyphs.back'], GLIF, 333]);
});

test('an intermediate layer with the name of the layer taken for the drawing leaves that folder as it is, also for another store', async () => {
  for (const [name, main, list] of [['bg', 'glyphs.background', row('bg', 'glyphs.background') + row('fore', 'glyphs')], ['public.default', 'glyphs.main', row('public.default', 'glyphs.main')], ['public.default', 'glyphs.main', row('a', 'glyphs.a') + row('public.default', 'glyphs.main')]]) {
    const theirs = { [`${main}/contents.plist`]: LISTS_N, [`${main}/n.glif`]: GLIF };
    const s = await inStore(await projectWith({ 'layercontents.plist': plist(`<array>${list}</array>`), ...theirs }));
    // Their drawing does not blend with Bold's, so the layer starts from it as it is.
    const font = called(registry.apply(s.font, { op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 500 }, copy: 'master' } }).font, name);
    await s.store.save({ font });
    for (const k of [1, 2]) await anotherStore(s).save({ font: { ...font, rev: k } });
    assert.deepEqual([folders(s.light()), s.light().get(`${main}/n.glif`), s.light().get(`${main}/contents.plist`), drawn(s.light().get(`glyphs.${name}/n.glif`))], [[main, `glyphs.${name}`].sort(), GLIF, LISTS_N, 333], name);
  }
});

/** Its intermediate layers under a smart layer's name, which only a font from before #988 can have. @param {any} font */
const likeSmart = (font) => ({ ...font, designspace: { ...font.designspace, intermediates: font.designspace.intermediates.map((/** @type {any} */ im) => ({ ...im, name: 'com.stemma.smart.1' })) } });

test('a layer named like a smart layer leaves the folder of a row with that name as it is, and two layers of one name keep their folders in every store', async () => {
  const smart = await inStore(await projectWith({ 'layercontents.plist': plist(`<array>${row('public.default', 'glyphs')}${row('com.stemma.smart.1', 'glyphs.mine')}</array>`), 'glyphs.mine/contents.plist': LISTS_N, 'glyphs.mine/n.glif': GLIF }));
  await smart.store.save({ font: likeSmart(intermediate(smart.font)) });
  assert.deepEqual([smart.light().get('glyphs.mine/n.glif'), smart.light().get('glyphs.mine/contents.plist')], [GLIF, LISTS_N]);
  // The same in a UFO whose folder does not end in .ufo, which an open takes as well.
  const named = (/** @type {string} */ p) => p.replace('StemmaTest-Light.ufo', 'StemmaTest-Light');
  const other = await inStore([...await projectWith({ 'layercontents.plist': plist(`<array>${row('public.default', 'glyphs')}${row('com.stemma.smart.1', 'glyphs.mine')}</array>`), 'glyphs.mine/contents.plist': LISTS_N, 'glyphs.mine/n.glif': GLIF })].map(([p, d]) => [named(p), p.endsWith('.designspace') ? enc((dec(d) ?? '').replaceAll('StemmaTest-Light.ufo', 'StemmaTest-Light')) : d]));
  await other.store.save({ font: likeSmart(intermediate(other.font)) });
  const there = [...other.root.files].filter(([p]) => p.endsWith('StemmaTest-Light/glyphs.mine/n.glif')).map(([, d]) => dec(d));
  assert.deepEqual(there, [GLIF]);

  const s = await inStore(await projectWith({}));
  const one = intermediate(s.font), [first] = one.designspace.intermediates, font = { ...one, designspace: { ...one.designspace, intermediates: [{ ...first, name: 'same' }, { ...first, id: 'i2', name: 'same', location: { wght: 600 } }] } };
  await s.store.save({ font });
  const had = folders(s.light());
  assert.equal(had.length, 2);
  for (const k of [1, 2]) await anotherStore(s).save({ font: { ...font, rev: k } });
  assert.deepEqual(folders(s.light()), had);
});

test('a folder whose name only starts like a new layer\'s does not take its place', async () => {
  const s = await inStore(await projectWith({ 'glyphs.{500}.old/n.glif': GLIF }));
  await s.store.save({ font: intermediate(s.font) });
  assert.deepEqual(folders(s.light()), ['glyphs.{500}', 'glyphs.{500}.old']);
});

test('a layer that says its folder is glyphs, or one that a background has, gets one of its own', async () => {
  const font = intermediate(createSampleFont());
  for (const layer of ['glyphs', 'GLYPHS']) { // some disks take the two for one
    font.designspace.intermediates[0].layer = layer;
    assert.deepEqual(parsePlist(writeSources(font, 'sources').files.get(`${LIGHT}/layercontents.plist`)), [['public.default', 'glyphs'], ['{500}', `${layer}_`]]);
  }

  const files = await projectWith({ 'layercontents.plist': plist(`<array>${row('public.default', 'glyphs')}${row('back', 'glyphs.b')}${row('again', 'glyphs.b')}</array>`), 'glyphs.b/contents.plist': LISTS_N, 'glyphs.b/n.glif': GLIF });
  for (const [p, d] of files) if (p.endsWith('.designspace')) files.set(p, enc((dec(d) ?? '').replace('</sources>', '<source filename="StemmaTest-Light.ufo" layer="again"><location><dimension name="Weight" xvalue="500"/></location></source></sources>')));
  const s = await inStore(files);
  assert.equal(s.font.designspace.intermediates[0].layer, 'glyphs.b');
  await s.store.save({ font: called(s.font, 'again') });
  assert.deepEqual([s.light().get('glyphs.b/n.glif'), drawn(s.light().get('glyphs.b_/n.glif'))], [GLIF, 333]);
});

test('a layer read at the open that is deleted, saved and added again has its own folder again, and a file nobody listed there stays', async () => {
  const s = await inStore(await projectWith({ 'glyphs.{500}/extra.glif': GLIF }, intermediate(createSampleFont())));
  const gone = registry.apply(s.font, { op: 'deleteIntermediate', args: { id: 'i1' } }).font;
  for (const again of [called(intermediate(gone), '{500}'), called(s.font, '{500}')]) for (const font of [gone, again]) {
    await s.store.save({ font });
    assert.deepEqual([folders(s.light()), s.light().get('glyphs.{500}/extra.glif')], [['glyphs.{500}'], GLIF]);
  }
  assert.equal(drawn(s.light().get('glyphs.{500}/n.glif')), 333);

  // In a later open nothing tells it from somebody else's, and a project put back by somebody else is not what was read.
  await s.store.save({ font: gone });
  const later = await anotherStore(s).load({ projectId: s.projectId });
  await anotherStore(s).save({ font: called(intermediate(later.font), '{500}') });
  assert.deepEqual(folders(s.light()), ['glyphs.{500}', 'glyphs.{500}_']);
  const t = await inStore(await projectWith({}, intermediate(createSampleFont()))), without = registry.apply(t.font, { op: 'deleteIntermediate', args: { id: 'i1' } }).font;
  await t.store.save({ font: without });
  for (const p of [...t.root.files.keys()]) if (p.startsWith(`projects/${t.projectId}/`)) t.root.files.delete(p);
  for (const [p, d] of await projectWith({ 'glyphs.{500}/contents.plist': LISTS_N, 'glyphs.{500}/n.glif': GLIF })) t.root.files.set(`projects/${t.projectId}/${p}`, d);
  for (const font of [called(intermediate(without), '{500}'), without, called(intermediate(without), '{500}')]) {
    await t.store.save({ font });
    assert.deepEqual([folders(t.light()), t.light().get('glyphs.{500}/n.glif')], [['glyphs.{500}', 'glyphs.{500}_'], GLIF]);
  }
});

test('a folder that nothing lists is seen where the project is inside a folder called .ufo', async () => {
  const fs = createMemoryFS(), font = createSampleFont();
  font.project = { ...font.project, dir: 'work.ufo/P.stemma' };
  const { ufoDirs } = await saveProject(fs, font);
  const at = 'work.ufo/P.stemma/sources/StemmaTest-Light.ufo/glyphs.{500}';
  fs.files.set(`${at}/contents.plist`, enc(LISTS_N));
  fs.files.set(`${at}/n.glif`, enc(GLIF));
  await saveProject(fs, intermediate({ ...font, project: { ...font.project, ufoDirs } }));
  assert.deepEqual([dec(fs.files.get(`${at}/n.glif`)), fs.files.has(`${at}_/n.glif`)], [GLIF, true]);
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
