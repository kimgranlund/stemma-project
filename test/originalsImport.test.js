// The record of an import (src/store/originals.js, importRecord; docs/design/originals.md, "The folder" and step 5): what a UFO,
// a Glyphs file and a compiled font each leave in originals/, when it is written, and what the copies of a project make of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSampleFont } from '../src/data/sampleFont.js';
import { readSfnt, writeSfnt } from '../src/export/sfnt.js';
import { createMemoryFS } from '../src/store/fs.js';
import { importRecord, isRecord, originalsNotes } from '../src/store/originals.js';
import { saveProject } from '../src/store/project.js';
import { createProjectStore } from '../src/store/store.js';
import { syncToLinked } from '../src/store/storeLinked.js';
import { zipTree } from '../src/store/zip.js';
import { useSurface } from '../src/surfaces/index.js';
import { openHost } from '../bin/host.mjs';
import { craftedFont } from './fixtures/craftedFont.js';
import { setup } from './support/files.js';

const N = 'StemmaTest-Light.ufo/glyphs/n.glif', O = 'StemmaTest-Light.ufo/glyphs/o.glif', GLYPHS = 'fixtures/glyphs/';
const enc = (/** @type {string} */ t) => new TextEncoder().encode(t), dec = (/** @type {any} */ d) => new TextDecoder().decode(d);
const sha = (/** @type {any} */ d) => createHash('sha256').update(d).digest('hex');
/** @typedef {[string, Uint8Array][]} Tree */

/** The sample font's designspace and UFOs in a folder, with a comment in n and a width that is no number in o. @param {string} [folder] @returns {Promise<Tree>} */
async function ufos(folder = 'Theirs/', { clean = false } = {}) {
  const fs = createMemoryFS();
  await saveProject(fs, createSampleFont());
  return [...fs.files].filter(([p]) => p.includes('/sources/')).map(([p, d]) => {
    const path = p.slice(p.indexOf('/sources/') + 9);
    const text = clean ? null : path === N ? dec(d).replace('<outline>', '<!-- mine --><outline>') : path === O ? dec(d).replace(/<advance width="[^"]*"/, '<advance width="6OO"') : null;
    return [folder + path, text == null ? d : enc(text)];
  });
}
/** A compiled font with a table that Stemma does not read. */
const withKerning = (/** @type {Uint8Array} */ bytes) => writeSfnt({ ...Object.fromEntries(readSfnt(bytes).tables), GPOS: new Uint8Array(4) }, 'OTTO');
/** What each project in a store, or a folder, has in originals/. @param {Iterable<[string, Uint8Array]>} tree @param {string} [id] */
function originals(tree, id = '') {
  const own = new Map([...tree].flatMap(([p, d]) => { const m = /(?:^|\/)originals\/([^/]+)$/.exec(p); return m && p.includes(id) && !p.startsWith('trash/') ? [[m[1], dec(d)]] : []; }));
  return { names: [...own.keys()].sort(), records: [...own].filter(([n]) => /^[0-9A-Z]{26}\.json$/.test(n)).map(([, t]) => JSON.parse(t)) };
}
/** Until the store has done what was asked of it without waiting. @param {any} s */
const recorded = (s) => s.store.recordImport({ projectId: s.files.projectId });
const fixture = (/** @type {string} */ name) => readFile(fileURLToPath(new URL(GLYPHS + name, import.meta.url))).then((d) => new Uint8Array(d));
/** Every file under a folder on disk. @param {string} dir @param {string} [rel] @returns {Promise<Tree>} */
async function onDisk(dir, rel = '') {
  const out = /** @type {Tree} */ ([]);
  for (const e of await readdir(join(dir, rel), { withFileTypes: true })) out.push(...(e.isDirectory() ? await onDisk(dir, join(rel, e.name)) : [/** @type {[string, Uint8Array]} */ ([join(rel, e.name), new Uint8Array(await readFile(join(dir, rel, e.name)))])]));
  return out;
}

test('UFOs brought in: the record names each of the person\'s files that lost something, by its path in the project, and there is no copy', async () => {
  const tree = await ufos(), copies = tree.map(([p, d]) => [p, d.slice()]);
  const zip = await zipTree(new Map(tree));
  const own = /** @type {Tree} */ (tree.map(([p, d]) => [p.slice('Theirs/'.length), d]));
  for (const [how, open] of /** @type {[string, (s: any) => Promise<any>][]} */ ([
    ['a folder', (s) => s.files.openFiles({ files: tree })],
    ['a folder with a handle', (s) => s.files.openFiles({ files: own, handle: { name: 'Theirs' } })],
    ['a zip', (s) => s.files.openZip({ bytes: zip, name: 'Theirs.zip' })],
  ])) {
    const s = setup();
    await open(s);
    await recorded(s);
    const o = originals(s.rootFS.files), [record] = o.records;
    assert.deepEqual(o.names, ['.gitignore', `${record.id}.json`].sort(), how);
    assert.ok(isRecord(record));
    assert.deepEqual([record.version, record.from, record.settled, record.morePlaces], [1, null, [], 0]);
    const n = tree.find(([p]) => p.endsWith(N))?.[1], o1 = tree.find(([p]) => p.endsWith(O))?.[1];
    assert.deepEqual(record.files.map((/** @type {any} */ f) => [f.file, f.sha256, f.kept, f.lost.items.length, f.lost.more]), [[`sources/${N}`, sha(n), false, 1, 0], [`sources/${O}`, sha(o1), false, 1, 0]], how);
    // The bad width is the open's own problem; only the comment is one that nothing else names.
    assert.deepEqual(record.places.map((/** @type {any} */ p) => [p.kind, p.file, p.was]), [['unread', `sources/${O}`, '6OO'], ['dropped', `sources/${N}`, sha(n)]], how);
    // The first save says what it said before there was a record, keeps nothing and adds none.
    await s.run('edit setWidth width=640 -- Wider');
    const r = await s.run('save');
    assert.equal(r.notice, '1 thing changed or left out on opening is now saved that way.', how);
    assert.deepEqual(originals(s.rootFS.files).names, o.names, how);
  }
  // With no designspace another master is the default, so the lib of the first one's glyphs goes too.
  const s = setup();
  await s.files.openFiles({ files: own.filter(([p]) => !p.endsWith('.designspace')) });
  await recorded(s);
  const byFile = new Map(originals(s.rootFS.files).records[0].files.map((/** @type {any} */ f) => [f.file, f.sha256]));
  for (const p of [N, O]) assert.equal(byFile.get(`sources/${p}`), sha(own.find(([q]) => q === p)?.[1]));
  assert.deepEqual(tree, copies, 'nothing is written to what was brought in');
});

test('a Glyphs file, a package and a compiled font: the record names the file, with its digest, and what was not read', async () => {
  const bytes = await fixture('GlyphsUnitTestSans3.glyphs'), otf = withKerning(await craftedFont({ count: 4 })), at = fileURLToPath(new URL(`${GLYPHS}GlyphsUnitTestSans3.glyphspackage`, import.meta.url));
  const pkg = await onDisk(at), inside = pkg.map(([p, d]) => /** @type {[string, Uint8Array]} */ ([`GlyphsUnitTestSans3.glyphspackage/${p}`, d]));
  for (const [how, open, from] of /** @type {[string, (s: any) => Promise<any>, any][]} */ ([
    ['a Glyphs file', (s) => s.files.openGlyphs({ bytes, name: 'Mine.glyphs' }), { name: 'Mine.glyphs', sha256: sha(bytes) }],
    ['one whose name has its folder', (s) => s.files.openGlyphs({ bytes, name: '/Users/someone/Mine.glyphs' }), { name: 'Mine.glyphs', sha256: sha(bytes) }],
    ['a compiled font whose name has its folder', (s) => s.files.openFont({ bytes: otf, name: '/Users/someone/Mine.otf' }), { name: 'Mine.otf', sha256: sha(otf) }],
    ['a package whose name has its folder', (s) => s.files.openFiles({ files: pkg, name: '/Users/someone/Mine.glyphspackage' }), { name: 'Mine.glyphspackage', sha256: null }],
    ['a package', (s) => s.files.openFiles({ files: inside }), { name: 'GlyphsUnitTestSans3.glyphspackage', sha256: null }],
    ['a package that was picked itself', (s) => s.files.openFiles({ files: pkg, handle: { name: 'Mine.glyphspackage' } }), { name: 'Mine.glyphspackage', sha256: null }],
    ['a compiled font', (s) => s.files.openFont({ bytes: otf, name: 'Mine.otf' }), { name: 'Mine.otf', sha256: sha(otf) }],
  ])) {
    const s = setup(), out = await open(s);
    await recorded(s);
    const o = originals(s.rootFS.files), [record] = o.records;
    assert.deepEqual(o.names, ['.gitignore', `${record.id}.json`].sort(), how);
    assert.ok(isRecord(record));
    assert.deepEqual([record.from, record.files], [from, []], how);
    const altered = out.problems.flatMap((/** @type {any} */ p) => (p.altered ? p.places : []));
    assert.ok(altered.length, how);
    assert.equal(JSON.stringify(record).includes('someone'), false, how);
    const by = (/** @type {any[]} */ l) => l.map((p) => JSON.stringify(p)).sort();
    assert.deepEqual(by(record.places), by(JSON.parse(JSON.stringify(altered))), how);
  }
});

test('nothing is recorded for UFOs that lose nothing, or for a project that is opened, from a folder or a zip', async () => {
  const s = setup();
  await s.files.openFiles({ files: await ufos('', { clean: true }) });
  await recorded(s);
  await s.run('edit setWidth width=640 -- Wider');
  await s.run('save');
  assert.deepEqual(originals(s.rootFS.files).names, []);
  const { bytes } = await s.store.exportZip({ projectId: s.files.projectId });
  const project = (await s.store.readFiles({ projectId: s.files.projectId, prefix: '', bytes: true })).filter(([p]) => !p.startsWith('cache/')).map(([p, d]) => [p, p.endsWith('Light.ufo/glyphs/n.glif') ? enc(dec(d).replace('<outline>', '<!-- mine --><outline>')) : d]);
  for (const open of [() => s.files.openZip({ bytes, discard: true }), () => s.files.openFiles({ files: project, handle: { name: 'P' }, discard: true }), () => s.files.newFamily({ familyName: 'New', discard: true })]) {
    await open();
    await recorded(s);
    assert.deepEqual(originals(s.rootFS.files).names, []);
  }
});

test('the open does not wait for the record: it compares nothing, and asks for it once, after its last read', async () => {
  const s = setup(), asked = /** @type {string[]} */ ([]);
  /** @type {() => void} */
  let go = () => {};
  const gate = new Promise((r) => { go = () => r(undefined); }), { recordImport } = s.store;
  for (const m of ['importFiles', 'readFiles']) { const f = s.store[m]; s.store[m] = (/** @type {any} */ a) => { asked.push(m); return f(a); }; }
  /** @type {Promise<void> | null} */
  let writing = null;
  s.store.recordImport = (/** @type {any} */ a) => { asked.push('recordImport'); return writing = gate.then(() => recordImport(a)); };
  // One that waits fails here, and does not hold the run up.
  /** @type {any} */
  let timer;
  const open = await Promise.race([s.files.openFiles({ files: await ufos() }).then(() => true), new Promise((r) => { timer = setTimeout(() => r(false), 5000); })]);
  clearTimeout(timer);
  assert.ok(open, 'the open answers before the record is made');
  assert.ok(asked.includes('readFiles'));
  assert.deepEqual([asked[0], asked.indexOf('recordImport'), asked.length], ['importFiles', asked.length - 1, asked.length]);
  assert.deepEqual(originals(s.rootFS.files).names, [], 'the font is open and nothing is written yet');
  go();
  await writing;
  assert.equal(originals(s.rootFS.files).records.length, 1);
});

test('a save waits for a record that is being written, so a folder that is linked at once has it', async () => {
  const s = setup(), { write } = s.rootFS, disk = createMemoryFS();
  s.rootFS.write = async (p, d) => { if (p.includes('/originals/')) await new Promise((r) => setTimeout(r, 20)); return write(p, d); };
  const { syncLinked } = s.store;
  s.store.syncLinked = (/** @type {any} */ a) => syncLinked({ projectId: a.projectId, linkedFS: disk });
  await s.files.openFiles({ files: await ufos() });
  await s.files.link({ name: 'F' });
  assert.equal(originals(disk.files).records.length, 1);
});

test('the store that wrote a record still lists nothing at the next save, and knows the record is there', async () => {
  const root = createMemoryFS(), store = createProjectStore(root, { remember: true, locks: null });
  const { font, projectId } = await store.importFont({ bytes: await craftedFont({ count: 4 }), fileName: 'Mine.otf' });
  await store.recordImport({ projectId });
  const [record] = originals(root.files).records, path = `originals/${record.id}.json`;
  let lists = 0;
  const { list } = root;
  root.list = (...a) => { lists++; return list(...a); };
  const none = await store.save({ font });
  assert.deepEqual([none.written, none.compared, none.listed, lists], [[], 0, false, 0]);
  // A save takes away only what it knows is there.
  const r = await store.save({ font, removeFiles: [path] });
  assert.deepEqual([r.removed.map((/** @type {string} */ p) => p.endsWith(path)), lists], [[true], 0]);
});

test('an import that is deleted, refused or stopped leaves no record, and one that is overtaken or fails to write has its own', async () => {
  const files = await ufos();
  // Deleted before the record was asked for, or while it is made.
  for (const early of [true, false]) for (const permanently of [true, false]) {
    const root = createMemoryFS(), store = createProjectStore(root, { locks: null }), { projectId } = await store.importFiles({ files });
    const making = early ? null : store.recordImport({ projectId });
    await store.remove({ projectId, permanently });
    await making;
    await store.recordImport({ projectId });
    assert.deepEqual([...root.files.keys()].filter((p) => p.startsWith('projects/')), []);
  }
  // Another tab deleted it: this one's store still has what the record is made of.
  const shared = createMemoryFS(), [mine, theirs] = [0, 1].map(() => createProjectStore(shared, { locks: null })), { projectId: id } = await mine.importFiles({ files });
  await theirs.remove({ projectId: id });
  await mine.recordImport({ projectId: id });
  assert.deepEqual([...shared.files.keys()].filter((p) => p.startsWith('projects/')), []);
  // A font no reader takes, and an import whose files could not be written.
  const root = createMemoryFS(), store = createProjectStore(root, { locks: null }), { write } = root;
  await assert.rejects(store.importFont({ bytes: new Uint8Array(64), fileName: 'Bad.otf' }));
  root.write = async (p, d) => { if (p.endsWith('stemma.json')) throw new Error('disk full'); return write(p, d); };
  await assert.rejects(store.importFiles({ files }));
  root.write = write;
  for (const id of new Set([...root.files.keys()].map((p) => p.split('/')[1]))) await store.recordImport({ projectId: id });
  assert.deepEqual(originals(root.files).names, []);

  // The record's own write fails: the font opens and saves all the same, and the next save has it.
  const s = setup(), was = s.rootFS.write;
  s.rootFS.write = async (p, d) => { if (p.includes('/originals/')) throw new Error('disk full'); return was(p, d); };
  await s.files.openFiles({ files });
  await s.run('save');
  assert.deepEqual(originals(s.rootFS.files).names, []);
  s.rootFS.write = was;
  // Written, and not given its name: each try uses the same file, so none is left behind.
  const { rename } = s.rootFS;
  s.rootFS.rename = async (a, b) => { if (b.includes('/originals/')) throw new Error('disk full'); return rename(a, b); };
  await s.run('save');
  await assert.rejects(recorded(s), /disk full/);
  assert.equal(originals(s.rootFS.files).names.filter((n) => n.endsWith('.stemma-tmp')).length, 1);
  s.rootFS.rename = rename;
  await s.run('save');
  const { names, records } = originals(s.rootFS.files);
  assert.deepEqual([names.length, records.length], [2, 1], 'the record and .gitignore');

  // Two fonts brought in at once: the first is overtaken, and both projects are there, each with its own.
  const two = setup(), glyphs = await fixture('GlyphsUnitTestSans3.glyphs');
  const first = two.files.openFiles({ files }), second = two.files.openGlyphs({ bytes: glyphs, name: 'Mine.glyphs' });
  const asked = /** @type {Promise<void>[]} */ ([]), { recordImport } = two.store;
  two.store.recordImport = (/** @type {any} */ a) => { const p = recordImport(a); asked.push(p); return p; };
  await assert.rejects(Promise.all([first, second]), /superseded/);
  await Promise.allSettled([first, second]);
  const projects = await two.store.list();
  assert.equal(projects.length, 2);
  await Promise.all(asked);
  assert.deepEqual(projects.map(({ id }) => originals(two.rootFS.files, id).records.map((r) => r.from?.name ?? null)).flat().sort(), ['Mine.glyphs', null]);
});

test('the binary: --from leaves the record in the folder, with no path of this computer, and the person\'s files as they were', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'stemma-import-'));
  t.after(async () => { useSurface('node'); await rm(dir, { recursive: true, force: true }); });
  for (const [p, d] of await ufos('Theirs/')) { await mkdir(dirname(join(dir, 'in', p)), { recursive: true }); await writeFile(join(dir, 'in', p), d); }
  await writeFile(join(dir, 'in/Mine.glyphs'), await fixture('GlyphsUnitTestSans3.glyphs'));
  await writeFile(join(dir, 'in/Mine.otf'), await craftedFont({ count: 4 }));
  await writeFile(join(dir, 'in/Mine.zip'), await zipTree(new Map(await ufos('Theirs/'))));
  const before = await onDisk(join(dir, 'in'));
  for (const [from, name] of [['Theirs', null], ['Mine.zip', null], ['Mine.glyphs', 'Mine.glyphs'], ['Mine.otf', 'Mine.otf']]) {
    const folder = join(dir, 'out', `${basename(/** @type {string} */ (from))}.stemma`);
    await openHost({ folder, from: join(dir, 'in', /** @type {string} */ (from)) });
    const there = await onDisk(folder), o = originals(there);
    assert.deepEqual([o.names.length, o.records.length, o.records[0].from?.name ?? null], [2, 1, name], /** @type {string} */ (from));
    assert.equal(JSON.stringify(o.records).includes(dir) || JSON.stringify(o.records).includes('in/'), false);
    // Opened again, edited and saved, the folder has the same record and no other.
    const again = await openHost({ folder });
    await again.run('edit setWidth width=640 -- Wider').catch(() => {}); // the crafted font has no n
    await again.run('save');
    assert.deepEqual(originals(await onDisk(folder)), o);
  }
  assert.deepEqual(await onDisk(join(dir, 'in')), before);
});

test('an import\'s record in a linked folder, a zip, a copy and the trash: it goes where records go, and names no kept file', async () => {
  const s = setup();
  const theirs = await ufos();
  await s.files.openFiles({ files: theirs });
  await recorded(s);
  const id = /** @type {string} */ (s.files.projectId), fs = { ...s.rootFS, ...subOf(s.rootFS, `projects/${id}`) }, { records: [record], names } = originals(s.rootFS.files);
  const disk = createMemoryFS();
  await syncToLinked(fs, disk);
  assert.deepEqual(originals(disk.files).names, names);
  const { notes, bytes } = await s.store.exportZip({ projectId: id });
  assert.deepEqual(notes, ['This zip holds a record in originals/ that quotes text that Stemma left out of the font. Whoever gets the zip can read that.']);
  assert.ok(bytes.length);
  await s.files.saveAs({ familyName: 'Other' });
  assert.deepEqual(originals(s.rootFS.files, /** @type {string} */ (s.files.projectId)).names, []);

  // The folder lost originals/ and is opened again: the record comes back, and no file is said to have.
  const files = [...disk.files].filter(([p]) => !p.startsWith('originals/') && !p.startsWith('cache/'));
  const out = await s.files.openFiles({ files, handle: { name: 'F' }, discard: true });
  assert.equal(out.projectId, id);
  assert.deepEqual([originals(s.rootFS.files, id).names, out.notes.filter((/** @type {string} */ n) => /originals/.test(n))], [names, []]);

  // The same bytes kept by a save, whose record was emptied: the import's record names them too, and does not bring the copy back.
  const mine = theirs.find(([p]) => p.endsWith(N))?.[1], digest = sha(mine), listed = '01MAFZEZA6MGM219AMEV9Z9SE0', later = '01MAFZEZA6MGM219AMEV9Z9SE1';
  const newer = JSON.stringify({ version: 2, id: later, what: 'of a later Stemma' });
  await disk.write(`originals/${digest}.glif`, /** @type {Uint8Array} */ (mine));
  await disk.write(`originals/${listed}.json`, JSON.stringify({ ...record, id: listed, files: [{ ...record.files[0], kept: true }] }));
  await disk.write(`originals/${later}.json`, newer);
  await fs.write('StemmaTest.stemma/originals/emptied.json', JSON.stringify({ version: 1, ids: [listed] }));
  await syncToLinked(fs, disk);
  const inStore = originals(s.rootFS.files, id).names;
  assert.deepEqual(inStore, [...names, 'emptied.json', `${later}.json`].sort());
  assert.deepEqual([dec(await disk.read(`originals/${later}.json`)), dec(await fs.read(`StemmaTest.stemma/originals/${later}.json`))], [newer, newer]);
});

test('a zip says what a record lets whoever gets it read: old text, and the file the font came from', async () => {
  const id = (/** @type {number} */ n) => `F.stemma/originals/01MAFZEZA6MGM219AMEV9Z9SE${n}.json`, digest = 'a'.repeat(64);
  const says = (/** @type {any[]} */ records, more = {}) => originalsNotes(new Map(Object.entries({ ...Object.fromEntries(records.map((r, i) => [id(i), enc(typeof r === 'string' ? r : JSON.stringify({ version: 1, from: null, files: [], places: [], ...r }))])), ...more })));
  const quotes = { places: [{ kind: 'unread', file: 'a', at: [], was: '6OO' }] }, named = { from: { name: 'Mine.glyphs', sha256: digest } };
  const lost = (/** @type {any} */ item, kept = false) => ({ files: [{ file: 'a', sha256: digest, kept, lost: item && { items: [item], more: 0 } }] });
  const one = (/** @type {string} */ what, also = '') => `This zip ${also}holds a record in originals/ that ${what}. Whoever gets the zip can read that.`;
  const TEXT = 'quotes text that Stemma left out of the font', FROM = 'names the file it came from, Mine.glyphs';
  for (const [records, notes] of /** @type {[any[], string[]][]} */ ([
    [[], []], [[quotes], [one(TEXT)]], [[lost({ at: ['comment'], was: '<!-- a -->' })], [one(TEXT)]], [[named], [one(FROM)]], [[named, quotes], [one(`${TEXT} and ${FROM}`)]],
    [['no JSON'], [one(TEXT)]], [['{"version":9}'], [one(TEXT)]],
    // Nothing of the file's text: a digest, and something with no old text.
    [[{ places: [{ kind: 'dropped', file: 'a', at: [], was: digest }, { kind: 'missing', file: 'b', at: [] }], ...lost({ at: ['x'] }) }, lost(null)], []],
    // The copy the record names was taken out, so nothing else says what it quotes.
    [[{ ...quotes, ...lost(null, true) }], [one(TEXT)]],
  ])) assert.deepEqual(says(records), notes, JSON.stringify(records));
  const kept = { [`F.stemma/originals/${digest}.glif`]: enc('x') }, file = 'This zip holds 1 file in originals/, as it was before Stemma saved over it. Whoever gets the zip can read it.';
  assert.deepEqual(says([{ ...quotes, ...lost(null, true) }], kept), [file], 'said of the file already');
  assert.deepEqual(says([{ ...quotes, ...lost(null, true) }, named], kept), [file, one(FROM, 'also ')]);
});

test('a comparison that fails names every file that was replaced, and a record has at most 5,000 places', async () => {
  const report = { problems: [{ problem: 'x', altered: true, places: Array.from({ length: 5001 }, (_, i) => ({ kind: /** @type {const} */ ('unread'), file: 'sources/a.glif', at: [`${i}`], ...(i === 5000 ? { was: 'q' } : {}) })) }] };
  const before = enc('<glyph name="a" format="2"/>'), replaced = new Map([['sources/a.glif', before], ['sources/b.glif', before]]);
  const { text } = /** @type {any} */ (await importRecord({ from: null, replaced, written: async () => enc('<glyph'), report, now: 1 }));
  const record = JSON.parse(text);
  assert.deepEqual(record.files, ['a', 'b'].map((n) => ({ file: `sources/${n}.glif`, sha256: sha(before), kept: false, lost: null })));
  assert.deepEqual([record.places.length, record.morePlaces, record.places[0].was, record.t], [5000, 1, 'q', '1970-01-01T00:00:00Z']);
});

/** A project's own folder of a store's file system. @param {any} fs @param {string} base */
function subOf(fs, base) {
  const at = (/** @type {string} */ p) => (p ? `${base}/${p}` : base);
  return {
    list: async (p = '') => (await fs.list(at(p))).map((/** @type {string} */ q) => q.slice(base.length + 1)), children: (p = '') => fs.children(at(p)),
    read: (/** @type {string} */ p) => fs.read(at(p)), write: (/** @type {string} */ p, /** @type {any} */ d) => fs.write(at(p), d), rename: (/** @type {string} */ a, /** @type {string} */ b) => fs.rename(at(a), at(b)), remove: (/** @type {string} */ p) => fs.remove(at(p)),
  };
}
