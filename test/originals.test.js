// What a save would lose of the files on disk is kept in originals/ (src/store/originals.js, docs/design/originals.md):
// which files, byte for byte, by which record, in which order, and what is said of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createSampleFont } from '../src/data/sampleFont.js';
import { registry } from '../src/kernel/index.js';
import { problemIds } from '../src/core/problemIds.js';
import { createMemoryFS } from '../src/store/fs.js';
import { mountCanvasNote } from '../src/ui/canvasNote.js';
import { keepOriginals, openedState } from '../src/store/originals.js';
import { findSources, loadProject, saveProject } from '../src/store/project.js';
import { createProjectStore } from '../src/store/store.js';
import { syncToLinked } from '../src/store/storeLinked.js';
import { unzipTree } from '../src/store/zip.js';
import { useSurface } from '../src/surfaces/index.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { createNodeFS, openHost } from '../bin/host.mjs';
import { losses } from './support/firstSave.js';
import { KINDS, LIGHT, MORE, listing, openBroken, richFont } from './support/problemKinds.js';

const ROOT = 'StemmaTest.stemma', N = `${LIGHT}glyphs/n.glif`;
const enc = (/** @type {string} */ t) => new TextEncoder().encode(t);
const dec = (/** @type {any} */ d) => (d ? new TextDecoder().decode(d) : null);
const sha = (/** @type {Uint8Array} */ d) => createHash('sha256').update(d).digest('hex');
const COMMENT = (/** @type {string} */ t) => t.replace('<outline>', '<!-- mine --><outline>');
const BUILDS = { fileName: 'x.otf', digest: `sha256:${'0'.repeat(64)}`, bytes: enc('x') };

/** The files of a saved sample font, some of them changed. @param {Record<string, (t: string, all: (p: string) => string) => string>} edits */
async function files(edits, font = createSampleFont()) {
  const fs = createMemoryFS();
  await saveProject(fs, font);
  const all = new Map([...fs.files].filter(([p]) => !p.includes('/cache/')));
  const text = new Map([...all].map(([p, d]) => [p, dec(d)]));
  for (const [p, change] of Object.entries(edits)) all.set(`${ROOT}/${p}`, enc(change(text.get(`${ROOT}/${p}`) ?? '', (q) => text.get(`${ROOT}/${q}`) ?? '')));
  return all;
}

/** What is in originals/ of a tree: the records, newest last, and the kept files by name. @param {Iterable<[string, Uint8Array]>} tree */
function originals(tree) {
  const own = new Map([...tree].flatMap(([p, d]) => { const m = /(^|\/)originals\/([^/]+)$/.exec(p); return m ? [[m[2], d]] : []; }));
  return {
    records: [...own].filter(([n]) => /^[0-9A-Z]{26}\.json$/.test(n)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([, d]) => JSON.parse(/** @type {string} */ (dec(d)))),
    kept: new Map([...own].filter(([n]) => /^[0-9a-f]{64}(\.|$)/.test(n))), ignore: dec(own.get('.gitignore')), names: [...own.keys()],
  };
}
const placesOf = (/** @type {any} */ report) => report.problems.flatMap((/** @type {any} */ p) => (p.altered ? p.places : []));
const wider = (/** @type {any} */ font, name = 'n', to = 777) => ({ ...font, glyphs: { ...font.glyphs, [name]: { ...font.glyphs[name], layers: Object.fromEntries(Object.entries(font.glyphs[name].layers).map(([m, l]) => [m, { ...l, width: to }])) } } });
/** One project's files in a store. @param {any} root @param {string} id */
const inStore = (root, id) => [...root.files].filter(([p]) => p.startsWith(`projects/${id}/`)).map(([p, d]) => /** @type {[string, Uint8Array]} */ ([p.slice(`projects/${id}/`.length), d]));

/** Every kept file is under the digest of its bytes, and holds what was on disk. @param {ReturnType<typeof originals>} o @param {Map<string, Uint8Array>} before */
function sameAsBefore(o, before) {
  for (const f of o.records.flatMap((r) => r.files)) {
    const bytes = before.get(`${ROOT}/${f.file}`);
    assert.ok(bytes, f.file);
    assert.equal(f.sha256, sha(bytes), f.file);
    const name = [...o.kept.keys()].find((n) => n.startsWith(f.sha256));
    assert.ok(name && f.file.endsWith(name.slice(64)), f.file);
    assert.deepEqual(Buffer.from(/** @type {Uint8Array} */ (o.kept.get(name))), Buffer.from(bytes), f.file);
  }
}

test('each broken project: the record names what the comparison finds, whether the font is held or read again, and with an edit before the save', async () => {
  let lossy = 0;
  for (const [what, edits, font] of [...KINDS.map(([w, , e]) => [w, e, createSampleFont()]), ...MORE.map(([w, e]) => [w, e, richFont()])]) {
    const before = await files(edits, font), plain = createMemoryFS([...before]);
    let loaded;
    try { loaded = await loadProject(plain); } catch { continue; }
    if (loaded.report.readOnly) continue;
    const expected = losses(before, await saveProject(plain, loaded.font).then(() => (/** @type {string} */ p) => plain.files.get(p)), loaded.report.problems, `${ROOT}/`).lost;
    // Files no font writes are for the tests below.
    for (const mode of ['held by the worker', 'held by the binary', 'read again', 'edited']) {
      const root = createMemoryFS(), store = createProjectStore(root, { remember: mode === 'held by the worker', locks: null });
      const opened = await store.importFiles({ files: [...before] });
      const later = mode === 'read again' ? createProjectStore(root, { locks: null }) : store;
      const name = Object.keys(opened.font.glyphs)[0];
      const r = await later.save({ font: mode === 'edited' ? wider(opened.font, name) : opened.font, places: placesOf(opened.report) });
      const o = originals(inStore(root, opened.projectId)), label = `${what}, ${mode}`;
      const [record] = o.records;
      assert.deepEqual((record?.files ?? []).map((/** @type {any} */ f) => f.file).sort(), Object.keys(expected).sort(), label);
      assert.deepEqual(r.originals, record ? { files: record.files.length, checked: true } : null, label);
      sameAsBefore(o, before);
      assert.equal(o.kept.size, new Set(record?.files.map((/** @type {any} */ f) => f.sha256)).size, label);
      if (!record) { assert.deepEqual(o.names, [], label); continue; }
      if (mode === 'read again') lossy++;
      assert.equal(o.ignore, '*\n');
      // A dropped place is there exactly where the places of the open explain not all of a file's loss.
      const dropped = record.places.filter((/** @type {any} */ p) => p.kind === 'dropped');
      assert.deepEqual(dropped.map((/** @type {any} */ p) => p.file).sort(), Object.keys(expected).filter((f) => /dropped: |, dropped/.test(expected[f])).sort(), label);
      for (const p of dropped) assert.equal(p.was, record.files.find((/** @type {any} */ f) => f.file === p.file).sha256);
      assert.equal(record.places.length, dropped.length + placesOf(opened.report).length, label);
      // A second save, one with an edit and another tab add nothing.
      const names = o.names.length;
      await later.save({ font: wider(opened.font, name, 888) });
      const tab = createProjectStore(root, { remember: true, locks: null });
      await tab.save({ font: wider((await tab.load({ projectId: opened.projectId })).font, name, 999) });
      assert.equal(originals(inStore(root, opened.projectId)).names.length, names, label);
    }
  }
  assert.ok(lossy >= 25, `${lossy} projects lost something`);
});

test('what was mended or deleted before the first save is still kept when an unedited save would lose it, and an edit alone keeps nothing', async () => {
  const before = await files({ [N]: (t) => COMMENT(t), [`${LIGHT}glyphs/o.glif`]: (t) => t.replace(/<advance width="[^"]*"/, '<advance width="1e999"') });
  const open = async () => { const root = createMemoryFS(), store = createProjectStore(root, { remember: true, locks: null }); return { root, store, ...(await store.importFiles({ files: [...before] })) }; };
  const a = await open();
  await a.store.save({ font: wider(a.font, 'o', 500), places: placesOf(a.report) }); // the value put right
  const files1 = originals(inStore(a.root, a.projectId)).records[0].files;
  assert.deepEqual(files1.map((/** @type {any} */ f) => [f.file, f.lost.items.length]), [[N, 1], [`${LIGHT}glyphs/o.glif`, 1]]);

  // A deleted glyph's file goes because of the edit, not because of what Stemma cannot keep.
  const b = await open();
  const { o, n, ...glyphs } = b.font.glyphs;
  await b.store.save({ font: { ...b.font, glyphs } });
  assert.deepEqual(originals(inStore(b.root, b.projectId)).records, []);
  assert.equal(b.root.files.has(`projects/${b.projectId}/${ROOT}/${N}`), false);

  const c = await open(), clean = await files({}), id = (await c.store.importFiles({ files: [...clean] })).projectId;
  const font = (await c.store.load({ projectId: id })).font;
  await c.store.save({ font: wider({ ...font, familyName: 'Other' }) });
  assert.deepEqual(originals(inStore(c.root, id)).names, []);
});

test('a second tab that had the font open before the first save adds nothing, and reads the font again', async () => {
  const before = await files({ [N]: COMMENT }), root = createMemoryFS();
  const [one, two] = [0, 1].map(() => createProjectStore(root, { remember: true, locks: null }));
  const { projectId } = await one.importFiles({ files: [...before] });
  const [a, b] = [await one.load({ projectId }), await two.load({ projectId })];
  assert.equal((await one.save({ font: wider(a.font) })).originals?.files, 1);
  assert.equal((await two.save({ font: wider(b.font, 'o') })).originals, null);
  assert.equal(originals(inStore(root, projectId)).records.length, 1);
});

test('the same project brought in again by another tab is another copy: what a late save loses of it is kept', async () => {
  const root = createMemoryFS(), store = createProjectStore(root, { remember: true, locks: null }), tree = await files({});
  const first = await store.importFiles({ files: [...tree] });
  await store.save({ font: wider(first.font) });
  await createProjectStore(root, { locks: null }).importFiles({ files: [...tree].map(([p, d]) => [p, p.endsWith(N) ? enc(COMMENT(/** @type {string} */ (dec(d)))) : d]) });
  assert.equal((await store.save({ font: wider(first.font, 'o') })).originals?.files, 1);
});

test('a file that a later save is the first to replace: its own reader says what is lost', async () => {
  const { run, rootFS, base, files: service, opened } = await openBroken({ 'proof/builds.json': () => '{bad', 'references/abc.json': () => '{bad', 'settings/collections.json': () => '{bad' });
  assert.equal(opened.problems.length, 3);
  await run('edit setWidth width=640 -- Wider');
  assert.equal((await run('save')).notice, undefined);
  assert.equal(dec(rootFS.files.get(`${base}proof/builds.json`)), '{bad', 'a save alone leaves it');
  service.samples.addBuilds?.([BUILDS], { rev: 1, at: 'now' });
  await run('export otf');
  const { notice } = await run('save');
  assert.match(notice, /^This save left out parts of 1 file that Stemma does not keep, such as comments\. 1 file is kept as it was in originals\/\./);
  const o = originals(rootFS.files);
  assert.deepEqual(o.records.map((r) => r.files.map((/** @type {any} */ f) => f.file)), [['proof/builds.json']]);
  assert.deepEqual(o.records[0].places.map((/** @type {any} */ p) => [p.kind, p.file]), [['dropped', 'proof/builds.json']]);
  assert.deepEqual([...o.kept.values()].map(dec), ['{bad']);
  await run('export otf');
  assert.equal((await run('save')).notice, undefined, 'once');

  // The store's side of the other ones, each written for the first time by a later save.
  const REC = '{"id":"abc","a":1}', SAMPLE = '{"samples":[{"name":"a","text":"a"},{"name":"A","text":"b"}],"mine":1}';
  for (const [path, old, refused, loses] of /** @type {[string, string, boolean, boolean][]} */ ([
    ['references/abc.json', REC, false, false], ['references/abc.json', REC, true, true], ['references/abc.json', '{bad', false, true], ['references/abc.json', '{"id":"abc","a":1,"a":2}', false, true],
    ['settings/collections.json', '[1]', false, false], ['settings/collections.json', '[1]', true, true],
    ['proof/builds.json', '{"builds":[{"a":1}]}', false, false], ['proof/builds.json', '{"builds":[],"mine":1}', false, true],
    ['proof/samples.json', SAMPLE, false, true], ['proof/samples.json', '{"samples":[{"name":"a","text":"a"}]}', false, false],
    ['vocab/unknown.json', '{"version":1,"words":[{"term":"spur","count":2,"mine":1}]}', false, true],
  ])) {
    const root = createMemoryFS(), store = createProjectStore(root, { remember: true, locks: null });
    const { font, projectId } = await store.importFiles({ files: [...await files({ [path]: () => old })] });
    if (path !== 'vocab/unknown.json') assert.equal((await store.save({ font })).originals, null, path); // the queue's file is written by the first
    const words = { version: 1, words: [{ term: 'leg', count: 1 }] };
    const r = await store.save({ font: wider(font), ...(path === 'vocab/unknown.json' ? { unknownWords: words } : { extraFiles: { [path]: '{"new":2}' } }), refused: refused ? [path] : [] });
    assert.deepEqual(r.originals, loses ? { files: 1, checked: true } : null, `${path} ${old} ${refused}`);
    if (loses) assert.equal(dec([...originals(inStore(root, projectId)).kept.values()][0]), old);
  }
});

/** The font with a smart layer for n in Light, as it is drawn there. @param {any} font */
const smart = (font) => ({ ...font, glyphs: { ...font.glyphs, n: { ...font.glyphs.n, smartLayers: { 'm-light': [{ ...structuredClone(font.glyphs.n.layers['m-light']), smartId: 's1' }] } } } });

test('a file of the font that the first save leaves alone is compared when a later one writes it', async () => {
  // A smart layer's folder that layercontents.plist does not list is not read, and a save leaves it, until the font has a smart layer: its name is fixed.
  const layer = `${LIGHT}glyphs.com.stemma.smart.1/`, list = '<plist version="1.0"><dict><key>n</key><string>n.glif</string></dict></plist>', glif = '<glyph name="n" format="2"><advance width="500"/><note>mine</note></glyph>';
  const root = createMemoryFS(), store = createProjectStore(root, { remember: true, locks: null });
  const { font, projectId } = await store.importFiles({ files: [...await files({ [`${layer}contents.plist`]: () => list, [`${layer}n.glif`]: () => glif })] });
  const on = (/** @type {string} */ p) => dec(root.files.get(`projects/${projectId}/${ROOT}/${layer}${p}`));
  assert.equal((await store.save({ font })).originals, null);
  assert.deepEqual([on('contents.plist'), on('n.glif')], [list, glif]);
  const { originals: kept } = await store.save({ font: smart(font) });
  assert.notEqual(on('contents.plist'), list);
  assert.equal(on('n.glif'), glif, 'a drawing there is written over by nothing');
  assert.deepEqual([...originals(inStore(root, projectId)).kept.values()].map(dec), [list]);
  assert.equal(kept?.files, 1);
});

/** What each file of a font has in it that Stemma does not keep. @param {string} p @param {string} t */
const marked = (p, t) => (p.endsWith('.glif') ? t.replace('<outline', `<!-- ${p} --><outline`) : /\.(plist|designspace)$/.test(p) ? `${t}<!-- ${p} -->` : t);

test('an edit before the first save that moves or removes a file loses nothing: each old file is in its place or in originals/', async () => {
  const font = richFont();
  font.glyphs.o.intermediates = { i1: { ...structuredClone(font.glyphs.o.layers['m-light']), masterId: 'm-light' } };
  const before = new Map([...await files({}, font)].map(([p, d]) => [p, enc(marked(p, /** @type {string} */ (dec(d))))]));
  /** @type {[string, { op: string, args: any }[], string[]][]} op, its steps, and files that go and are kept */
  const cases = [
    ['a glyph\'s new name', [{ op: 'renameGlyph', args: { glyph: 'n', to: 'n.alt' } }], ['Light.ufo/glyphs/n.glif', 'Medium.ufo/glyphs/n.glif', 'Bold.ufo/glyphs/n.glif', 'glyphs.wght500/n.glif', 'smart.1/n.glif']],
    ['a new name and an edit', [{ op: 'renameGlyph', args: { glyph: 'v', to: 'w' } }, { op: 'renameGlyph', args: { glyph: 'n', to: 'v' } }], ['Light.ufo/glyphs/n.glif', 'Light.ufo/glyphs/v.glif']],
    ['a deleted intermediate layer of one glyph', [{ op: 'deleteIntermediate', args: { id: 'i1', glyph: 'n' } }], ['glyphs.wght500/n.glif']],
    ['a deleted intermediate layer', [{ op: 'deleteIntermediate', args: { id: 'i1' } }], []],
    ['a moved intermediate layer', [{ op: 'setIntermediate', args: { id: 'i1', location: { wght: 600 } } }], []],
    ['a deleted smart layer', [{ op: 'deleteSmartLayer', args: { glyph: 'n', id: 's1' } }], ['smart.1/n.glif', 'smart.1/contents.plist']],
    ['a deleted master', [{ op: 'deleteMaster', args: { master: 'Medium' } }], []],
    ['a master\'s new name', [{ op: 'setMaster', args: { master: 'Medium', name: 'Regular' } }], []],
    ['a new family name', [{ op: 'setFamilyName', args: { familyName: 'Another' } }], []],
  ];
  for (const [what, steps, gone] of cases) for (const held of [true, false]) {
    const root = createMemoryFS(), store = createProjectStore(root, { remember: true, locks: null });
    const opened = await store.importFiles({ files: [...before] });
    let now = opened.font;
    for (const step of steps) now = registry.apply(now, step).font;
    const r = await (held ? store : createProjectStore(root, { locks: null })).save({ font: now });
    const tree = new Map(inStore(root, opened.projectId)), there = new Set([...tree.values()].map(sha)), kept = originals(tree);
    for (const [p, d] of before) if (marked(p, 'x<outline') !== 'x<outline') assert.ok(there.has(sha(d)), `${what}: ${p}`);
    for (const p of gone) {
      assert.ok(kept.records[0].files.some((/** @type {any} */ f) => f.file.endsWith(p)), `${what}: ${p} is kept`);
    }
    assert.equal(r.originals?.files, kept.records[0].files.length, what);
    sameAsBefore(kept, before);
  }
});

test('a glyph renamed before the first save: the person is told, and one that is deleted is not', async () => {
  const s = await openBroken({ [N]: COMMENT });
  await s.run('edit renameGlyph glyph=n to=n.alt -- Rename');
  assert.match((await s.run('save')).notice, /^This save left out parts of 1 file .* 1 file is kept as it was in originals\//);
  const other = await openBroken({ [N]: COMMENT });
  await other.run('edit deleteGlyph glyph=n -- Delete');
  assert.doesNotMatch(String((await other.run('save')).notice), /originals/);

  // With no id in the files, one read again has other ids than the page's font: it is not taken for deleted.
  const noId = (/** @type {string} */ t) => COMMENT(t).replace(/<key>com\.stemma\.glyphId<\/key>\s*<string>[^<]*<\/string>/, '');
  const root = createMemoryFS(), before = await files({ [N]: noId });
  assert.doesNotMatch(/** @type {string} */ (dec(before.get(`${ROOT}/${N}`))), /com\.stemma\.glyphId</);
  const { font } = await createProjectStore(root, { locks: null }).importFiles({ files: [...before] });
  const r = await createProjectStore(root, { locks: null }).save({ font: registry.apply(font, { op: 'renameGlyph', args: { glyph: 'n', to: 'n.alt' } }).font });
  assert.equal(r.originals?.files, 1);
});

test('a glyph whose id each read makes anew is never taken for deleted: renamed, its file in another master is kept', async () => {
  const bold = 'sources/StemmaTest-Bold.ufo/glyphs/', V = `${bold}v.glif`, ID = /<key>com\.stemma\.glyphId<\/key>\s*<string>([^<]*)<\/string>/;
  const idOf = (/** @type {string} */ t) => /** @type {RegExpExecArray} */ (ID.exec(t))[1];
  // Every way a read makes an id, all through one mint (project.js assignGlyphIds): v's own file has none, an empty one or another
  // glyph's; two glyphs share a file, whichever is listed first; the file with the id is not there, or the default master does not list the glyph.
  // And a list, which is taken as it is and is another object each time.
  /** @type {[string, Record<string, (t: string, all: (p: string) => string) => string>][]} */
  const ways = [
    ['shared file', { [`${LIGHT}glyphs/contents.plist`]: (t) => t.replace(/(<key>o<\/key>\s*<string>)[^<]*/, '$1v.glif') }],
    ['no id', { [`${LIGHT}glyphs/v.glif`]: (t) => t.replace(ID, '') }],
    ['an empty id', { [`${LIGHT}glyphs/v.glif`]: (t) => t.replace(ID, '<key>com.stemma.glyphId</key><string></string>') }],
    ['a list for an id', { [`${LIGHT}glyphs/v.glif`]: (t) => t.replace(ID, '<key>com.stemma.glyphId</key><array><string>x</string></array>') }],
    ['the id of another', { [`${LIGHT}glyphs/v.glif`]: (t, all) => t.replace(idOf(t), idOf(all(N))) }],
    ['no file', { [`${LIGHT}glyphs/contents.plist`]: (t) => t.replace(/(<key>v<\/key>\s*<string>)[^<]*/, '$1gone.glif') }],
    ['not in the default master', { [`${LIGHT}glyphs/contents.plist`]: (t) => t.replace(/<key>v<\/key>\s*<string>[^<]*<\/string>/, '') }],
  ];
  for (const [how, edits] of ways) {
    const root = createMemoryFS(), before = await files({ ...edits, [V]: COMMENT });
    const { font } = await createProjectStore(root, { locks: null }).importFiles({ files: [...before] });
    const again = (await loadProject(createMemoryFS([...before]))).font;
    assert.notEqual(again.glyphs.v.id, font.glyphs.v.id, `${how}: another read, another id`);
    const r = await createProjectStore(root, { locks: null }).save({ font: registry.apply(font, { op: 'renameGlyph', args: { glyph: 'v', to: 'v.alt' } }).font });
    const kept = originals([...root.files]).kept;
    assert.ok(r.originals && kept.has(`${sha(/** @type {Uint8Array} */ (before.get(`${ROOT}/${V}`)))}.glif`), how);
  }
  // One whose id is in its file is deleted when that id is gone, also when another glyph of the font has none.
  const root = createMemoryFS(), before = await files({ [`${LIGHT}glyphs/o.glif`]: (t) => t.replace(ID, ''), [V]: COMMENT });
  const { font } = await createProjectStore(root, { locks: null }).importFiles({ files: [...before] });
  await createProjectStore(root, { locks: null }).save({ font: registry.apply(font, { op: 'deleteGlyph', args: { glyph: 'v' } }).font });
  assert.equal(originals([...root.files]).kept.has(`${sha(/** @type {Uint8Array} */ (before.get(`${ROOT}/${V}`)))}.glif`), false);
});

test('a part of a kept file, left by a write that stopped, is written again whole: in the store, in a linked folder and by the binary', async (t) => {
  const before = await files({ [N]: COMMENT }), whole = /** @type {Uint8Array} */ (before.get(`${ROOT}/${N}`)), part = whole.slice(0, whole.length / 2);
  const name = `originals/${sha(whole)}.glif`;
  const torn = new Map([...before, [`${ROOT}/${name}`, part]]);
  const root = createMemoryFS(), store = createProjectStore(root, { remember: true, locks: null });
  const { font, projectId } = await store.importFiles({ files: [...torn] });
  await store.save({ font: wider(font) });
  sameAsBefore(originals(inStore(root, projectId)), before);

  // A folder that was synced before: the part is no conflict, and the source is written after it. One that is whole stays.
  for (const [there, writes] of /** @type {[Uint8Array | null, boolean][]} */ ([[part, true], [null, true], [whole, false]])) {
    const fs = createMemoryFS([...before]), last = createMemoryFS(), disk = createMemoryFS([...before].map(([p, d]) => [p.slice(ROOT.length + 1), d]));
    await syncToLinked(fs, last);
    if (there) disk.files.set(name, there);
    fs.files.set(`${ROOT}/${name}`, whole);
    fs.files.set(`${ROOT}/${N}`, enc('<glyph name="n" format="2"/>'));
    const { conflicts, written, restored } = await syncToLinked(fs, disk);
    assert.deepEqual(restored, [], 'a part was changed by nobody');
    assert.deepEqual([conflicts, written.includes(name), sha(/** @type {any} */ (disk.files.get(name))) === sha(whole)], [[], writes, true]);
    if (writes) assert.ok(written.indexOf(name) < written.indexOf(N));
  }
  // The store's copy is the part and the folder's is whole: the folder's stays.
  const fs = createMemoryFS([...before, [`${ROOT}/${name}`, part]]), disk = createMemoryFS([[name, whole]]);
  assert.deepEqual((await syncToLinked(fs, disk)).conflicts, []);
  assert.equal(sha(/** @type {any} */ (disk.files.get(name))), sha(whole));

  const dir = await mkdtemp(join(tmpdir(), 'stemma-originals-'));
  t.after(async () => { useSurface('node'); await rm(dir, { recursive: true, force: true }); });
  for (const when of ['before the open', 'after it']) {
    const folder = join(dir, when.replaceAll(' ', '-'), ROOT), to = createNodeFS(folder);
    for (const [p, d] of when === 'after it' ? before : torn) await to.write(p.slice(ROOT.length + 1), d);
    const host = await openHost({ folder, caller: 'shell' });
    if (when === 'after it') await to.write(name, part);
    await host.run('edit setWidth width=640 -- Wider');
    assert.match((await host.run('save')).notice, /1 file is kept as it was/, when);
    assert.equal(sha(await readFile(join(folder, name))), sha(whole), when);
    assert.match(await readFile(join(folder, N), 'utf8'), /width="640"/, when);
    // Changed by hand: the original is there again, and the save says so once.
    await to.write(name, enc('my words'));
    assert.match(String((await host.run('save')).notice), /1 file in originals\/ had been changed in the folder and is there again as before\./, when);
    assert.equal(sha(await readFile(join(folder, name))), sha(whole), when);
    assert.equal((await host.run('save')).notice, undefined);
  }
});

test('nothing in originals/ makes a save fail: a file there of another shape is left as it is, and what must be kept is kept', async () => {
  const record = { version: 1, id: '7'.repeat(26), files: [], places: [], settled: [] }, settled = [{ id: 'x1', t: '2026-12-23T00:00:00Z', settled: true }];
  const bad = [null, 5, [], {}, { ...record, places: [null], settled }, { ...record, places: [5, 'a'], settled }, { ...record, places: [{ kind: 'unread', file: 5, at: [] }], settled }, { ...record, places: [{ kind: 'unread', file: 'a', at: 'b' }], settled }, { ...record, places: [{ kind: 'unread', file: 'a', at: [null] }], settled }, { ...record, places: [{ kind: 'unread', file: 'a', at: [], was: 3 }], settled }, { ...record, settled: [null] }, { ...record, settled: [{ settled: true }] }, { ...record, settled: 5 }];
  const at = `originals/${'7'.repeat(26)}.json`;
  /** @type {[string, string][]} */
  const cases = [...bad.map((r) => /** @type {[string, string]} */ ([at, JSON.stringify(r)])), [at, '{"pla'],
    ...[5, null, { a: 1 }, 'x', [null]].map((ids) => /** @type {[string, string]} */ (['originals/emptied.json', JSON.stringify({ version: 1, ids })])), ['originals/emptied.json', 'null'], ['originals/.gitignore', 'mine']];
  for (const [path, text] of cases) {
    const root = createMemoryFS(), store = createProjectStore(root, { remember: true, locks: null });
    const { font, projectId } = await store.importFiles({ files: [...await files({ [N]: COMMENT, [at]: () => JSON.stringify(record), [path]: () => text })] });
    assert.deepEqual((await store.save({ font })).originals, { files: 1, checked: true }, text);
    const o = originals(inStore(root, projectId).filter(([p]) => !p.endsWith(at)));
    assert.equal(o.kept.size, 1);
    assert.deepEqual(o.records.find((r) => r?.files?.length)?.settled, [], text);
    if (!path.endsWith('ignore')) assert.equal(dec(root.files.get(`projects/${projectId}/${ROOT}/${path}`)), text);
  }
  // Nor does one that cannot be read at all.
  const root = createMemoryFS(), store = createProjectStore(root, { remember: true, locks: null }), { read } = root;
  const { font, projectId } = await store.importFiles({ files: [...await files({ [N]: COMMENT, [at]: () => JSON.stringify(record), 'originals/emptied.json': () => '{}', 'originals/.gitignore': () => '*' })] });
  root.read = async (/** @type {string} */ p) => { if (/\/originals\//.test(p)) throw new Error('EACCES'); return read.call(root, p); };
  assert.deepEqual((await store.save({ font })).originals, { files: 1, checked: true });
  root.read = read;
  assert.equal(originals(inStore(root, projectId)).kept.size, 1);
});

test('pins or a reference record changed while a project opens: the file, which was then not read, is kept when it is written over', async () => {
  const PINS = 'settings/collections.json', REC = 'references/abc.json';
  for (const [path, old] of [[PINS, '[{"id":"mine"}]'], [REC, '{"id":"abc","mine":1}']]) for (const early of [false, true, 'a copy']) {
    const s = await openBroken({ [path]: () => old }), { readFiles } = s.store, { numerals } = s.session;
    assert.equal((await s.run('save')).notice, undefined);
    let changed = false;
    const change = () => {
      if (changed) return;
      changed = true;
      if (path === REC) { s.session.state.references.set('abc', { id: 'abc', new: 1 }); s.session.state.referencesRev++; return; }
      const revision = numerals.revision + 1;
      Object.defineProperties(numerals, { revision: { get: () => revision }, dirty: { get: () => true }, pins: { get: () => [{ id: 'new' }] } });
    };
    /** @type {any} */
    let first = null;
    s.store.readFiles = async (/** @type {any} */ req) => {
      const mine = req.paths?.includes(PINS) || req.prefix === 'references/';
      if (mine && (path === PINS) === !!req.paths) { change(); if (early === true) first ??= await s.files.save(); }
      return readFiles.call(s.store, req);
    };
    const { problems } = await s.run(`open ${s.id} --discard`);
    assert.ok(changed);
    assert.deepEqual(problems, [], 'the file is not taken over the change');
    const r = first ?? await s.run(early === 'a copy' ? 'save --as "Second"' : 'save');
    if (early === 'a copy') s.base = [...s.rootFS.files.keys()].filter((p) => p.endsWith(`/${path}`)).map((p) => p.slice(0, -path.length)).find((b) => b !== s.base) ?? '';
    assert.match(String(r.notice), /1 file is kept as it was in originals\//, `${path}, ${early ? 'a save during the open' : 'a save after it'}`);
    assert.ok([...originals(s.rootFS.files).kept.values()].map(dec).includes(old), path);
    assert.match(/** @type {string} */ (dec(s.rootFS.files.get(s.base + path))), /new/);
  }
});

test('pins changed after they were read lose nothing, and a kept file that is whole is not written again', async () => {
  const PINS = 'settings/collections.json', s = await openBroken({ [PINS]: () => '[]' }), { numerals } = s.session;
  Object.defineProperties(numerals, { revision: { get: () => 9 }, dirty: { get: () => true }, pins: { get: () => [{ id: 'new' }] } });
  assert.equal((await s.run('save')).kept, undefined);
  assert.match(/** @type {string} */ (dec(s.rootFS.files.get(s.base + PINS))), /new/);

  const root = createMemoryFS(), before = await files({ [N]: COMMENT });
  for (const width of [777, 778]) { // the second time the file is as it was again, and loses the same
    const store = createProjectStore(root, { locks: null }), { font, projectId } = await store.importFiles({ files: [...before] });
    const { write } = root, wrote = /** @type {string[]} */ ([]); // the second import took the kept file over from the trash
    root.write = async (/** @type {string} */ p, /** @type {any} */ d) => { if (/originals\/[0-9a-f]{64}/.test(p)) wrote.push(p); return write.call(root, p, d); };
    const { originals: kept } = await store.save({ font: wider(font, 'n', width) });
    root.write = write;
    assert.deepEqual([kept?.files, wrote.length, originals(inStore(root, projectId)).kept.size], [1, width === 777 ? 1 : 0, 1]);
  }
});

test('a save that lands after another project opened marks nothing of that one: its pins, changed before they are read, are kept', async () => {
  const PINS = 'settings/collections.json', old = '[{"id":"mine"}]', s = await openBroken({ [PINS]: () => old }), { save, readFiles } = s.store, { numerals } = s.session;
  await s.run('new Another --discard');
  await s.run('save');
  let dirty = true, revision = numerals.revision + 1;
  Object.defineProperties(numerals, { revision: { get: () => revision }, dirty: { get: () => dirty }, pins: { get: () => [{ id: 'new' }] } });
  /** @type {any} */
  let land;
  s.store.save = async (/** @type {any} */ req) => { await new Promise((r) => { land = r; }); return save.call(s.store, req); };
  const late = s.files.save().then(() => null, (/** @type {any} */ e) => e);
  while (!land) await new Promise((r) => { setTimeout(r); });
  dirty = false;
  s.store.readFiles = async (/** @type {any} */ req) => {
    if (req.paths?.includes(PINS)) { land(); assert.match(String(await late), /project changed during save/); dirty = true; revision++; }
    return readFiles.call(s.store, req);
  };
  await s.run(`open ${s.id} --discard`);
  s.store.save = save;
  assert.match(String((await s.run('save')).notice), /1 file is kept as it was in originals\//);
  assert.ok([...originals([...s.rootFS.files].filter(([p]) => p.startsWith(s.base))).kept.values()].map(dec).includes(old));
});

test('the font as read is let go when a save lands and when another project opens, and what was settled when the project is removed', async () => {
  // A second read of the files would fail, so a save that cannot tell what it loses has read them again.
  const layer = `${LIGHT}glyphs.com.stemma.smart.1/`;
  const open = async () => {
    const root = createMemoryFS(), store = createProjectStore(root, { locks: null });
    const r = await store.importFiles({ files: [...await files({ [N]: COMMENT, [`${layer}contents.plist`]: () => '<plist version="1.0"><dict><key>n</key><string>n.glif</string></dict></plist>', [`${layer}n.glif`]: () => '<glyph name="n" format="2"><note>mine</note></glyph>' })] });
    return { root, store, ...r, at: `projects/${r.projectId}/${ROOT}/` };
  };
  const landed = await open();
  assert.equal((await landed.store.save({ font: landed.font })).originals?.checked, true);
  landed.root.files.set(`${landed.at}settings/agent.json`, enc('{torn'));
  assert.equal((await landed.store.save({ font: smart(landed.font) })).originals?.checked, false, 'after a save');

  const left = await open();
  left.root.files.set(`${left.at}settings/agent.json`, enc('{torn'));
  await left.store.importFiles({ files: [...await files({})] });
  assert.equal((await left.store.save({ font: left.font })).originals?.checked, false, 'after another open');

  // Removed here and put back by somebody else, with a comment there: what an earlier save settled is not of these files.
  const back = await open();
  await back.store.save({ font: back.font });
  const files1 = [...back.root.files];
  await back.store.remove({ projectId: back.projectId, permanently: true });
  for (const [p, d] of files1) back.root.files.set(p, p.endsWith(`Light.ufo/glyphs/o.glif`) ? enc(COMMENT(/** @type {string} */ (dec(d)))) : d);
  assert.equal((await back.store.save({ font: back.font })).originals?.files, 1, 'after a removal');
});

test('the binary says on stderr when it looks for a second for what a save would lose, once, and otherwise nothing', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'stemma-originals-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [each, times] of [[0, 0], [1200, 1]]) {
    const folder = join(dir, String(each), ROOT), disk = createNodeFS(folder);
    for (const [p, d] of await files({ [N]: COMMENT })) await disk.write(p.slice(ROOT.length + 1), d);
    const clock = `data:text/javascript,let t=Date.now();Date.now=()=>(t+=${each})`;
    const ran = spawnSync(process.execPath, ['--import', clock, fileURLToPath(new URL('../bin/stemma.mjs', import.meta.url)), folder, '-e', 'edit setWidth width=640 -- Wider', '-e', 'save', '-e', 'save'], { encoding: 'utf8' });
    assert.equal(ran.status, 0, ran.stderr);
    assert.equal(ran.stderr.split('stemma: comparing the files on disk').length - 1, times, ran.stderr);
  }
});

test('ordinary work keeps nothing: a prune of old session logs, a closed proposal, a changed skill, a checkpoint and an export', async () => {
  const { run, rootFS, session, base } = await openBroken({ 'history/sessions/2020-01-01T0000Z_old.jsonl': () => '{"id":"x"}\n' });
  await run('edit setWidth width=640 -- Wider');
  await run('propose edit setWidth width=700 -- Hold').catch(() => run('edit setWidth width=700 --propose -- Hold'));
  await run('save');
  assert.equal(rootFS.files.has(`${base}history/sessions/2020-01-01T0000Z_old.jsonl`), false);
  for (const id of [...session.state.proposals.keys()]) await run(`reject ${id}`);
  for (const line of ['checkpoint one', 'export otf', 'export zip', 'save']) await run(line);
  assert.deepEqual(originals(rootFS.files).names, []);
});

test('when what is lost cannot be told, the save goes ahead and every file it replaces is kept', async () => {
  const before = await files({ [N]: COMMENT }), root = createMemoryFS();
  const [one, two] = [0, 1].map(() => createProjectStore(root, { remember: true, locks: null }));
  const { projectId } = await one.importFiles({ files: [...before] });
  const { font } = await one.load({ projectId });
  await two.save({ font: (await two.load({ projectId })).font });
  const settings = `projects/${projectId}/${ROOT}/settings/font.json`;
  root.files.set(settings, enc('{torn')); // the font can no longer be read again
  const r = await one.save({ font: wider(font), now: Date.now() + 1000 }); // two saves in one millisecond have ids in any order
  assert.equal(r.originals?.checked, false);
  assert.ok(root.files.get(`projects/${projectId}/${ROOT}/${N}`)?.length);
  const [, record] = originals(inStore(root, projectId)).records;
  assert.deepEqual(record.files.map((/** @type {any} */ f) => [f.file, f.lost]).sort(), [['settings/font.json', null], [N.replace('Light', 'Bold'), null], [N, null]]);
  assert.equal(record.files.length, r.originals.files);
  assert.deepEqual(record.places, []);

  const s = await openBroken({ [N]: COMMENT });
  const { save } = s.store;
  s.store.save = async (/** @type {any} */ a) => ({ ...(await save(a)), originals: { files: 3, checked: false } });
  assert.match((await s.run('save')).notice, /^Stemma could not tell all that this save left out\. 3 files are kept as they were in originals\//);
});

/** The same project with its sources elsewhere. @param {Map<string, Uint8Array>} tree @param {string} to a folder, or '' for beside stemma.json */
function sourcesIn(tree, to) {
  return new Map([...tree].map(([p, d]) => (p === `${ROOT}/stemma.json`
    ? [p, enc(/** @type {string} */ (dec(d)).replace('"sources/', `"${to && `${to}/`}`))]
    : [p.replace(`${ROOT}/sources/`, `${ROOT}/${to && `${to}/`}`), d])));
}

for (const to of ['sources', 'Masters', '']) {
  test(`a save stopped at any step, with the sources ${to ? `in ${to}/` : 'beside stemma.json'}: no old file is ever gone, and the record is there in the end`, async () => {
    const before = sourcesIn(await files({ [N]: COMMENT, [`${LIGHT}glyphs/contents.plist`]: (t) => listing(t, ['lost']), 'settings/treatments.json': () => '{"treatment:ink-trap":{"depth":4},"inkTrap":{"depth":2}}' }), to);
    const lossy = [N, `${LIGHT}glyphs/contents.plist`].map((p) => p.replace('sources/', to && `${to}/`)).concat('settings/treatments.json');
    let steps = Infinity;
    for (let at = 0; at < steps; at++) {
      const root = createMemoryFS(), store = createProjectStore(root, { remember: true, locks: null });
      const { font, projectId } = await store.importFiles({ files: [...before] });
      const dir = `projects/${projectId}/${ROOT}/`;
      let done = 0;
      const real = { write: root.write, rename: root.rename, remove: root.remove };
      const step = () => { if (done++ >= at) throw new Error('stopped'); };
      Object.assign(root, {
        write: async (/** @type {string} */ p, /** @type {any} */ d) => { step(); return real.write.call(root, p, d); },
        remove: async (/** @type {string} */ p) => { step(); return real.remove.call(root, p); },
        rename: async (/** @type {string} */ a, /** @type {string} */ b) => { step(); await real.remove.call(root, b); step(); return real.rename.call(root, a, b); },
      });
      const late = await store.save({ font: wider(font) }).then(() => null, (/** @type {any} */ err) => err);
      Object.assign(root, real);
      if (!late) steps = done;
      // Each old file is in its place, or under its digest (perhaps still under the name the save gave it to begin with).
      const now = new Set([...root.files].filter(([p]) => p.startsWith(dir)).map(([, d]) => sha(d)));
      for (const p of lossy) assert.ok(now.has(sha(/** @type {Uint8Array} */ (before.get(`${ROOT}/${p}`)))), `${p} after ${at} steps`);
      const said = late ? (await store.save({ font: wider(font) })).originals : null;
      if (late) assert.deepEqual(said, { files: 3, checked: true }, `said after ${at} steps`);
      const o = originals(inStore(root, projectId));
      assert.equal(o.records.length, 1, `${at} steps`);
      assert.deepEqual(o.records[0].files.map((/** @type {any} */ f) => f.file).sort(), [...lossy].sort());
      sameAsBefore(o, before);
      assert.equal([...root.files.keys()].some((p) => p.endsWith('.stemma-tmp')), false);
      assert.equal(Object.keys((await store.load({ projectId })).font.glyphs).length, Object.keys(font.glyphs).length);
    }
    assert.ok(steps > 20);
  });

  test(`a folder whose sync stops at any write, with the sources ${to ? `in ${to}/` : 'beside stemma.json'}: an old file is replaced only once it is in originals/ with its record`, async () => {
    const before = sourcesIn(await files({ [N]: COMMENT, [`${LIGHT}glyphs/contents.plist`]: (t) => listing(t, ['lost']) }), to);
    const lossy = [N, `${LIGHT}glyphs/contents.plist`].map((p) => p.replace('sources/', to && `${to}/`));
    const root = createMemoryFS(), store = createProjectStore(root, { remember: true, locks: null });
    const { font, projectId } = await store.importFiles({ files: [...before].map(([p, d]) => [p.slice(ROOT.length + 1), d]), linked: true });
    const { v, ...glyphs } = font.glyphs;
    await store.save({ font: wider({ ...font, glyphs }), extraFiles: { 'history/checkpoints/a.json': '{}' } });
    const saved = [...root.files];
    let steps = Infinity;
    for (let at = 0; at < steps; at++) {
      const disk = createMemoryFS([...before].map(([p, d]) => [p.slice(ROOT.length + 1), d]));
      /** @type {string[]} */
      const log = [];
      const step = (/** @type {string} */ what) => { if (log.length >= at) throw new Error('stopped'); log.push(what); };
      const linked = { ...disk, write: async (/** @type {string} */ p, /** @type {any} */ d) => { step(p); return disk.write(p, d); }, remove: async (/** @type {string} */ p) => { step(`- ${p}`); return disk.remove(p); } };
      const mem = createMemoryFS(saved), fs = { ...mem, read: (/** @type {string} */ p) => mem.read(`projects/${projectId}/${p}`), write: (/** @type {string} */ p, /** @type {any} */ d) => mem.write(`projects/${projectId}/${p}`, d), list: async () => (await mem.list(`projects/${projectId}/`)).map((/** @type {string} */ p) => p.slice(`projects/${projectId}/`.length)) };
      const err = await syncToLinked(fs, linked).then(() => null, (e) => e);
      if (!err) steps = log.length;
      const o = originals(disk.files);
      for (const p of lossy) {
        const old = /** @type {Uint8Array} */ (before.get(`${ROOT}/${p}`)), there = disk.files.get(p);
        if (there && sha(there) === sha(old)) continue;
        assert.ok([...o.kept.keys()].some((n) => n.startsWith(sha(old))), `${p} after ${at} writes`);
        assert.equal(o.records.length, 1, `${p} is replaced after its record, ${at} writes`);
      }
      if (o.names.length) assert.equal(o.ignore, '*\n', 'git is told first');
      if (!err) {
        const last = log.findLastIndex((p) => p.startsWith('originals/')), rest = log.filter((p) => !p.startsWith('originals/'));
        assert.equal(last, 3, log.slice(0, 6).join(', '));
        assert.equal(rest.findIndex((p) => p.startsWith('- ')), rest.length - 2, 'removals last');
      }
    }
    assert.ok(steps > 5);
  });
}

test('a save that lands and then fails has kept what it lost, and the next one says so', async () => {
  const s = await openBroken({ [N]: COMMENT });
  const { remove } = s.rootFS;
  s.rootFS.remove = async (/** @type {string} */ p) => { if (/journal/.test(p)) throw new Error('full'); return remove.call(s.rootFS, p); };
  await assert.rejects(s.run('save'), /full/);
  s.rootFS.remove = remove;
  assert.match((await s.run('save')).notice, /1 file is kept as it was in originals\//);
  assert.equal(originals(s.rootFS.files).records.length, 1);
});

test('what goes where: a zip holds the originals and says so; a UFO export, a copy and a font found in a folder do not', async () => {
  const before = sourcesIn(await files({ [N]: COMMENT, 'sources/StemmaTest.designspace': (t) => t.replace('<sources>', '<!-- mine --><sources>') }), '');
  const root = createMemoryFS(), store = createProjectStore(root, { locks: null });
  const { font, projectId } = await store.importFiles({ files: [...before] });
  assert.deepEqual((await store.exportFile({ projectId, format: 'zip' })).notes, []);
  await store.save({ font });
  const kept = originals(inStore(root, projectId));
  assert.equal(kept.kept.size, 2);

  const zip = await store.exportFile({ projectId, format: 'zip' });
  assert.deepEqual(zip.notes, ['This zip holds 2 files in originals/, as they were before Stemma saved over them. Whoever gets the zip can read them.']);
  assert.deepEqual(originals(await unzipTree(zip.bytes)).names.sort(), kept.names.sort());
  const again = createMemoryFS(), other = createProjectStore(again, { locks: null });
  const opened = await other.importZip({ bytes: zip.bytes });
  assert.deepEqual(originals(inStore(again, opened.projectId)).names.sort(), kept.names.sort(), 'and still has them when it is opened');

  const ufo = await unzipTree((await store.exportFile({ projectId, format: 'ufo' })).bytes);
  assert.ok([...ufo.keys()].some((p) => p.endsWith('n.glif')));
  assert.deepEqual(originals(ufo).names, []);

  const copy = await store.copy({ projectId, familyName: 'Other' });
  assert.deepEqual(originals(inStore(root, copy.projectId)).names, []);

  // The kept designspace is beside the font's own, one folder down: neither an open of the project nor one of the bare sources takes it.
  const read = /** @type {string[]} */ ([]), fs = createMemoryFS(inStore(root, projectId));
  await loadProject({ ...fs, read: async (/** @type {string} */ p) => { read.push(p); return fs.read(p); } });
  assert.deepEqual(read.filter((p) => p.includes('/originals/')), []);
  const loose = [...inStore(root, projectId)].map(([p]) => p).filter((p) => !p.endsWith('stemma.json')).sort();
  assert.equal(findSources(loose.filter((p) => p.includes('/originals/') || /\.ufo\//.test(p)))?.designspace, undefined);
  assert.equal(findSources(['originals/Mine.designspace'])?.designspace, 'originals/Mine.designspace', 'a person\'s own folder of that name is read');
});

test('a copy saved before the first save of its source keeps what the copy loses, in the copy, and the source is as it was', async () => {
  const { run, rootFS, base, files: service } = await openBroken({ [N]: COMMENT });
  const { notice } = await run('save --as "Stemma Two"');
  assert.match(notice, /^This save left out parts of 1 file .* 1 file is kept as it was in originals\//);
  assert.deepEqual([...originals(inStore(rootFS, /** @type {string} */ (service.projectId))).kept.values()].map(dec), [dec(rootFS.files.get(base + N))]);
  assert.match(/** @type {string} */ (dec(rootFS.files.get(base + N))), /<!-- mine -->/);
  assert.equal([...rootFS.files.keys()].some((p) => p.startsWith(`${base}originals/`)), false);
});

test('a checkpoint keeps them, and the next save says so; the binary and an MCP client keep them in the folder', async (t) => {
  const { run, rootFS } = await openBroken({ [N]: COMMENT });
  assert.doesNotMatch(JSON.stringify(await run('checkpoint before')), /originals/);
  assert.equal(originals(rootFS.files).kept.size, 1);
  assert.match((await run('save')).notice, /1 file is kept as it was/);

  const dir = await mkdtemp(join(tmpdir(), 'stemma-originals-'));
  t.after(async () => { useSurface('node'); await rm(dir, { recursive: true, force: true }); });
  for (const caller of /** @type {const} */ (['shell', 'mcp'])) {
    const folder = join(dir, caller, ROOT), disk = createNodeFS(folder), before = await files({ [N]: COMMENT });
    for (const [p, d] of before) await disk.write(p.slice(ROOT.length + 1), d);
    const host = await openHost({ folder, surface: caller === 'mcp' ? 'mcp' : 'claude-code', caller });
    assert.match((await host.run('save')).notice, /1 file is kept as it was in originals\//, caller);
    const names = await readdir(join(folder, 'originals'));
    const kept = /** @type {string} */ (names.find((n) => n.endsWith('.glif')));
    assert.deepEqual(await readFile(join(folder, 'originals', kept)), Buffer.from(/** @type {Uint8Array} */ (before.get(`${ROOT}/${N}`))));
    assert.deepEqual(names.length, 3, names.join(', '));
    assert.equal((await host.run('save')).notice, undefined, 'once');
    // The next session finds nothing more to keep.
    const next = await openHost({ folder, caller: 'shell' });
    await next.run('edit setWidth width=640 -- Wider');
    assert.equal((await next.run('save')).notice, undefined);
    assert.equal((await readdir(join(folder, 'originals'))).length, 3);
  }
});

test('the folder tells git to leave it alone: its .gitignore is written again when it is gone or says something else', async () => {
  const before = await files({ [N]: COMMENT });
  for (const there of [null, 'glyphs\n', '*\n']) {
    const root = createMemoryFS(), store = createProjectStore(root, { locks: null });
    const { font, projectId } = await store.importFiles({ files: [...before, ...(there === null ? [] : [/** @type {[string, Uint8Array]} */ ([`${ROOT}/originals/.gitignore`, enc(there)])])] });
    await store.save({ font });
    assert.equal(originals(inStore(root, projectId)).ignore, '*\n');
  }
});

test('a second loss of a file adds its bytes and a record; a settle goes over with its place while the value used is the same', async () => {
  const wrong = (/** @type {string} */ v) => (/** @type {string} */ t) => t.replace(/<advance width="[^"]*"/, `<advance width="${v}"`);
  /** Open the files, save them once, and give the originals. @param {Map<string, Uint8Array>} tree */
  const open = async (tree) => {
    const root = createMemoryFS(), store = createProjectStore(root, { locks: null });
    const { font, projectId, report } = await store.importFiles({ files: [...tree] });
    await store.save({ font, places: placesOf(report), now: Date.now() + 1000 * ++clock });
    return new Map(inStore(root, projectId).filter(([p]) => !p.includes('/cache/')));
  };
  let clock = 0;
  const first = await open(await files({ [N]: wrong('1OO') }));
  const [r1] = originals(first).records;
  const [id] = await problemIds(r1.places);
  assert.equal(r1.places[0].was, '1OO');
  /** The project with its newest record changed and the bad file put back. @param {(r: any) => void} change @param {string} value */
  const next = (change, value, from = first) => {
    const tree = new Map(from), name = /** @type {string} */ ([...from.keys()].filter((p) => /originals\/[0-9A-Z]{26}\.json$/.test(p)).sort().at(-1));
    const record = JSON.parse(/** @type {string} */ (dec(tree.get(name))));
    change(record);
    tree.set(name, enc(JSON.stringify(record)));
    return tree.set(`${ROOT}/${N}`, enc(wrong(value)(/** @type {string} */ (dec(tree.get(`${ROOT}/${N}`))))));
  };
  const settle = { id, t: '2026-12-23T00:00:00Z', settled: true };
  const same = originals(await open(next((r) => { r.settled = [settle]; }, '1OO')));
  assert.deepEqual([same.records.length, same.records[1].settled, same.kept.size], [2, [settle], 1], 'the same bytes are kept once');
  assert.deepEqual(same.records[1].places.map((/** @type {any} */ p) => p.was), ['1OO'], 'once, not also as a new one');
  // Another bad value is another problem: the settle and its place go over, and the new one is open.
  const other = originals(await open(next((r) => { r.settled = [settle]; }, 'x9')));
  assert.deepEqual(other.records[1].places.map((/** @type {any} */ p) => p.was), ['1OO', 'x9']);
  assert.deepEqual(other.records[1].settled, [settle]);
  for (const [why, change] of /** @type {[string, (r: any) => void][]} */ ([
    ['another value is used now', (r) => { r.settled = [settle]; r.places[0].used = 12; }],
    ['it was reopened', (r) => { r.settled = [{ ...settle, settled: false }]; }],
    ['the place has no old text', (r) => { delete r.places[0].was; r.settled = [settle]; }],
  ])) {
    const o = originals(await open(next(change, '1OO')));
    assert.deepEqual(o.records[1].settled, [], why);
    assert.deepEqual(o.records[1].places.length, 1, why);
  }
  // A record that was emptied, or that cannot be read, is not the one before.
  const tree = next((r) => { r.settled = [settle]; }, '1OO');
  tree.set(`${ROOT}/originals/emptied.json`, enc(JSON.stringify({ version: 1, ids: [r1.id] })));
  assert.deepEqual(originals(await open(tree)).records[1].settled, []);
  const torn = next((r) => { r.settled = [settle]; }, '1OO');
  torn.set(`${ROOT}/originals/${'7'.repeat(26)}.json`, enc('{"pla'));
  const third = JSON.parse(/** @type {string} */ (dec([...(await open(torn))].filter(([p]) => /originals\/0[0-9A-Z]{25}\.json$/.test(p)).sort().at(-1)?.[1])));
  assert.deepEqual(third.settled, [settle], 'a part of a record says nothing');
  // One of another shape may have undone the settle.
  torn.set(`${ROOT}/originals/${'7'.repeat(26)}.json`, enc(JSON.stringify({ version: 2, settles: { [id]: false } })));
  const after = JSON.parse(/** @type {string} */ (dec([...(await open(torn))].filter(([p]) => /originals\/0[0-9A-Z]{25}\.json$/.test(p)).sort().at(-1)?.[1])));
  assert.deepEqual(after.settled, []);
});

test('a record names three things of a file and at most 5,000 places: those with an old text first, then the others, then the dropped ones', async () => {
  const places = Array.from({ length: 5002 }, (_, i) => ({ kind: /** @type {const} */ ('unread'), file: 'a.glif', at: ['lib', `k${i}`], ...(i % 2 ? { was: `${i}` } : {}) }));
  const before = enc(`<glyph><lib><dict>${['a', 'b', 'c', 'd', 'e'].map((k) => `<key>${k}</key><string>${k}</string>`).join('')}</dict></lib></glyph>`);
  const keep = (/** @type {any[]} */ some) => keepOriginals({
    fs: { read: async () => null }, root: '', existing: new Set(['a.glif']), replaced: new Map([['a.glif', before]]), writes: new Map([['a.glif', enc('<glyph/>')]]), unused: [], ofFont: new Set(['a.glif']),
    asRead: async () => ({ files: new Map([['a.glif', '<glyph><lib><dict/></lib></glyph>']]), removed: new Set(), places: null }), opened: openedState({}, null), places: some, refused: [], now: 1,
  });
  const read = async (/** @type {any[]} */ some) => originals(/** @type {any} */ (await keep(some)).files).records[0];
  const big = await read(places);
  assert.equal(big.places.length, 5000);
  assert.equal(big.morePlaces, 3);
  assert.deepEqual([big.places[0].at[1], big.places[2500].at[1], big.places[2501].at[1]], ['k1', 'k5001', 'k0']);
  const small = await read(places.slice(0, 3));
  assert.deepEqual(small.places.map((/** @type {any} */ p) => p.kind), ['unread', 'unread', 'unread', 'dropped']);
  assert.deepEqual([small.files[0].lost.items.length, small.files[0].lost.more], [3, 2]);
  assert.equal(small.from, null);
});

test('the page is told, whole, what a save or a copy left out and that a zip holds it, whoever asked; and nothing else', async () => {
  const s = await openBroken({ [N]: COMMENT });
  await s.run('edit setWidth width=640 -- Wider');
  await s.run('export ufo');
  assert.deepEqual(s.told, [], 'the save before an export is quiet');
  const saved = await s.run('save');
  assert.equal(saved.kept, 1);
  assert.match(saved.notice, /^This save left out parts of 1 file .* 1 file is kept as it was in originals\//);
  assert.deepEqual(s.told, [saved.notice]);
  const again = await s.run('save');
  assert.deepEqual([again.kept, s.told.length], [undefined, 1]);
  const zip = await s.run('export zip');
  assert.match(zip.written[0], /^This zip holds 1 file in originals\//);
  assert.deepEqual(s.told.slice(1), zip.written);
  const { exportFile } = s.store;
  s.store.exportFile = async (/** @type {any} */ req) => ({ ...await exportFile.call(s.store, req), notes: ['a note of its own'] });
  assert.ok(JSON.stringify(await s.run('export ufo')).includes('a note of its own'));
  assert.deepEqual(s.told.slice(1), zip.written, 'what another export notes is only in its result');

  const other = await openBroken({ [N]: COMMENT });
  const copy = await other.run('save --as "Second"');
  assert.equal(copy.kept, 1);
  assert.deepEqual(other.told, [copy.notice], 'after the copy opened, which ends what was told before');
  await other.run('new Third --discard');
  assert.deepEqual(other.told, []);
});

test('in a linked folder the line waits for the save that puts them there', async () => {
  const { files: service, store, run, told } = await openBroken({ [N]: COMMENT });
  const { syncLinked } = store, disk = createMemoryFS();
  store.syncLinked = async () => { throw new Error('The folder was moved'); };
  await assert.rejects(service.link({ handle: {}, name: 'Folder' }), /moved/);
  assert.deepEqual(told, []);
  store.syncLinked = async (/** @type {any} */ a) => syncLinked({ projectId: a.projectId, linkedFS: disk });
  const linked = await service.link({ handle: {}, name: 'Folder' });
  assert.match(/** @type {string} */ (linked.notice), /1 file is kept as it was/);
  assert.deepEqual([linked.kept, told], [1, [linked.notice]]);
  assert.equal(originals(disk.files).kept.size, 1);
  assert.equal((await run('save')).notice, undefined);
});

test('a comparison that takes longer than a second is said once, and one that does not is not', async (t) => {
  const before = await files({ [N]: COMMENT });
  for (const [each, times] of [[0, 0], [1200, 1]]) {
    let said = 0, now = 1e12;
    const store = createProjectStore(createMemoryFS(), { locks: null, onSlowKeep: () => { said++; } });
    const { font } = await store.importFiles({ files: [...before] });
    const clock = t.mock.method(Date, 'now', () => (now += each));
    await store.save({ font, now: 1e12 });
    clock.mock.restore();
    assert.equal(said, times);
  }
});

test('two stores with nothing remembered: another one\'s edit since the open is not taken for a loss, and the places are those of the font read again', async () => {
  const before = await files({}), root = createMemoryFS(), [one, two] = [0, 1].map(() => createProjectStore(root, { locks: null }));
  const { font, projectId } = await one.importFiles({ files: [...before] });
  await two.save({ font: wider((await two.load({ projectId })).font) });
  assert.equal((await one.save({ font: wider(font, 'o') })).originals, null);

  // The open of a store that started again sends no places, or older ones: what the second read finds explains the loss.
  const late = createProjectStore(root, { locks: null }), path = `projects/${projectId}/${ROOT}/${N}`;
  root.files.set(path, enc(/** @type {string} */ (dec(root.files.get(path))).replace(/<advance width="[^"]*"/, '<advance width="1OO"')));
  await late.save({ font });
  assert.deepEqual(originals(inStore(root, projectId)).records[0].places.map((/** @type {any} */ p) => p.was), ['1OO']);
});

test('a file whose bytes the worker has posted away is kept whole', async () => {
  const before = await files({ [N]: COMMENT }), root = createMemoryFS(), { read } = root;
  /** @type {Uint8Array[]} */
  const seen = [];
  root.read = async (/** @type {string} */ p) => { const d = await read.call(root, p); if (d && p.endsWith(N)) seen.push(d); return d; };
  const store = createProjectStore(root, { remember: true, locks: null });
  const { projectId } = await store.importFiles({ files: [...before] });
  const { font } = await store.load({ projectId });
  assert.ok(seen.length);
  for (const d of seen) structuredClone(d.buffer, { transfer: [d.buffer] });
  assert.equal((await store.save({ font: wider(font) })).originals?.files, 1);
  sameAsBefore(originals(inStore(root, projectId)), before);
});

test('the store gets the places of what the open changed until a save has landed, and always the files it refused', async () => {
  const s = await openBroken({ [N]: (t) => t.replace(/<advance width="[^"]*"/, '<advance width="1OO"'), 'settings/collections.json': () => '{bad', 'references/abc.json': () => '{bad' });
  const { save } = s.store, /** @type {any[]} */ sent = [];
  s.store.save = async (/** @type {any} */ a) => { sent.push([a.places.map((/** @type {any} */ p) => p.was), a.refused.toSorted()]); if (sent.length === 1) throw new Error('full'); return save(a); };
  const refused = ['references/abc.json', 'settings/collections.json'];
  await assert.rejects(s.run('save'), /full/);
  await s.run('save --as "Stemma Two"');
  assert.deepEqual(sent, [[['1OO'], refused], [['1OO'], refused]]);

  const again = await openBroken({ [N]: (t) => t.replace(/<advance width="[^"]*"/, '<advance width="1OO"') }), own = again.store.save;
  /** @type {number[]} */
  const places = [];
  again.store.save = async (/** @type {any} */ a) => { places.push(a.places.length); return own(a); };
  await again.run('save');
  await again.run('edit setWidth width=640 -- Wider');
  await again.run('save');
  assert.deepEqual(places, [1, 0]);
});

test('the font held since the open is what a file is compared with, not another read of the files', async () => {
  const root = createMemoryFS(), store = createProjectStore(root, { locks: null });
  const { font, projectId } = await store.importFiles({ files: [...await files({ [N]: COMMENT })] });
  root.files.set(`projects/${projectId}/${ROOT}/settings/font.json`, enc('{torn')); // a second read would fail
  assert.deepEqual((await store.save({ font })).originals, { files: 2, checked: true });
});

test('a reference record that the session changes keeps what Stemma does not know in it, so nothing is kept', async () => {
  const path = 'references/abc.json', record = { schema: 'specimen-record/1', id: 'abc', mine: { a: 1 }, source: { title: 'T', captured: '2026-12-14', how: 'h', licence: 'l', note: 'n' }, images: [], panels: [{ id: 'p1', kind: 'textPanel', mine: 2 }], glyphs: [{ id: 'g1', panel: 'p1', mine: 3 }], traits: [], scores: [] };
  const { run, rootFS, base, session, opened } = await openBroken({ [path]: () => JSON.stringify(record) });
  assert.deepEqual(opened.problems, []);
  const r = await createModelTools(registry).dispatch(session, 'reference', { action: 'label', id: 'abc', labels: { g1: 'n' } });
  assert.ok(!r.isError, JSON.stringify(r));
  await run('save');
  const now = JSON.parse(/** @type {string} */ (dec(rootFS.files.get(base + path))));
  assert.deepEqual([now.mine, now.panels[0].mine, now.glyphs[0].mine, now.glyphs[0].character], [{ a: 1 }, 2, 3, 'n']);
  assert.deepEqual(originals(rootFS.files).names, []);
});

test('a page without a place for the message over the canvas still opens', () => {
  const note = mountCanvasNote({ root: /** @type {any} */ ({ querySelector: () => null }) });
  note.show('This save left out parts of 1 file');
  note.hide();
  note.dispose();
});
