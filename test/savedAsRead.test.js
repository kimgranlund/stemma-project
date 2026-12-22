// The first save after an open that changed or left out something says so and goes ahead
// (docs/design/stemma-project-folder.md, decisions of 22 December 2026, #737): once for that open, from the save
// itself, so every door says it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createMemoryFS } from '../src/store/fs.js';
import { saveProject } from '../src/store/project.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { registry } from '../src/kernel/index.js';
import { createMcpServer } from '../src/doors/mcp.js';
import { useSurface } from '../src/surfaces/index.js';
import { createGridBar } from '../src/ui/gridPrepare.js';
import { createNodeFS, openHost } from '../bin/host.mjs';
import { craftedFont } from './fixtures/craftedFont.js';
import { setup } from './support/files.js';

const BIN = new URL('../bin/stemma.mjs', import.meta.url).pathname;
const ONE = '1 thing changed or left out on opening is now saved that way.';
const TWO = '2 things changed or left out on opening are now saved that way.';
const WIDEN = 'edit setWidth width=640 -- Wider';
const SKILL = '---\nname: slab-serifs\ndescription: Put slab serifs on the stems.\ntags: [serifPart]\ntriggers: ["slab serifs"]\ntools: [find]\n---\n1. Find the stems with find.\n';
const CONTENTS = 'sources/StemmaTest-Light.ufo/glyphs/contents.plist';

/** contents.plist listing glyphs that have no file: one problem each on opening. @param {string} text @param {string[]} names */
const listing = (text, names) => text.replace(/<\/dict>\s*<\/plist>/, `${names.map((n) => `<key>${n}</key><string>${n}.glif</string>`).join('')}</dict></plist>`);

/** List glyphs with no file in a project saved in the browser store. @param {any} fs @param {string} id @param {string[]} names */
async function lose(fs, id, names) {
  const path = (await fs.list()).find((/** @type {string} */ p) => p.includes(id) && /\.ufo\/glyphs\/contents\.plist$/.test(p));
  await fs.write(path, listing(new TextDecoder().decode(await fs.read(path)), names));
}

/** A session with a saved project opened again, whose open found these missing glyphs. @param {string[]} names */
async function openedWith(names) {
  const s = setup();
  await s.run('save');
  const id = /** @type {string} */ (s.files.projectId);
  await lose(s.rootFS, id, names);
  await s.run('new Other --discard');
  const opened = await s.run(`open ${id} --discard`);
  assert.equal(opened.problems.length, names.length);
  return { ...s, id, opened };
}

/** A .stemma folder on disk whose open finds these missing glyphs. @param {import('node:test').TestContext} t @param {string[]} names */
async function folderWith(t, names) {
  const dir = await mkdtemp(join(tmpdir(), 'stemma-saved-'));
  t.after(async () => { useSurface('node'); await rm(dir, { recursive: true, force: true }); });
  await saveProject(createNodeFS(dir), createSampleFont());
  const folder = join(dir, 'StemmaTest.stemma');
  const path = join(folder, CONTENTS);
  await writeFile(path, listing(await readFile(path, 'utf8'), names));
  return { dir, folder };
}

test('the first save after an open that found problems says how many, goes ahead, and says it once', async () => {
  const { run } = await openedWith(['lost0', 'lost1']);
  await run(WIDEN);
  const first = await run('save');
  assert.equal(first.notice, TWO);
  assert.ok(first.filesChanged > 0);
  await run('edit setWidth width=650 -- Wider still');
  assert.equal((await run('save')).notice, undefined, 'not again for that open');
  const one = await openedWith(['lost0']);
  assert.equal((await one.run('save')).notice, ONE, 'with no edit too: the save drops the missing glyph from the listing');
});

const LIGHT = 'sources/StemmaTest-Light.ufo/';
const PLIST = (/** @type {string} */ body) => `<?xml version="1.0"?><plist version="1.0"><dict>${body}</dict></plist>`;
const ID = /(<key>com\.stemma\.glyphId<\/key>\s*<string>)([^<]*)(<\/string>)/;
/** Add a layer to layercontents.plist. @param {string} text @param {string} name */
const withLayer = (text, name) => text.replace(/<\/array>\s*<\/plist>/, `<array><string>${name}</string><string>glyphs.${name}</string></array></array></plist>`);
const SMART = 'com.stemma.smart.1';
/**
 * One problem of each kind the project readers make: whether it is counted, and how the files are changed to make it.
 * @type {[string, boolean, Record<string, (text: string, all: (path: string) => string) => string>][]}
 */
const KINDS = [
  ['a glyph with no file', true, { [`${LIGHT}glyphs/contents.plist`]: (t) => listing(t, ['lost']) }],
  ['a smart layer\'s glyph with no file', true, { [`${LIGHT}glyphs.${SMART}/contents.plist`]: () => PLIST('<key>n</key><string>n.glif</string>'), [`${LIGHT}layercontents.plist`]: (t) => withLayer(t, SMART) }],
  ['a number in a glyph', true, { [`${LIGHT}glyphs/n.glif`]: (t) => t.replace(/<advance width="[^"]*"/, '<advance width="1e999"') }],
  ['a number in the kerning', true, { [`${LIGHT}kerning.plist`]: () => PLIST('<key>n</key><dict><key>o</key><real>1e999</real></dict>') }],
  ['a number in the lib', true, { [`${LIGHT}lib.plist`]: (t) => t.replace('<dict>', '<dict><key>x.y</key><real>1e999</real>') }],
  ['a number in the font info', true, { [`${LIGHT}fontinfo.plist`]: (t) => t.replace('<dict>', '<dict><key>italicAngle</key><real>1e999</real>') }],
  ['another units per em in a master', true, { 'sources/StemmaTest-Bold.ufo/fontinfo.plist': (t) => t.replace('<integer>1000<', '<integer>2048<') }],
  ['a UFO of format 2', true, { [`${LIGHT}metainfo.plist`]: (t) => t.replace('<integer>3', '<integer>2') }],
  ['an id two glyphs hold', true, { [`${LIGHT}glyphs/o.glif`]: (t, all) => t.replace(ID, `$1${ID.exec(all(`${LIGHT}glyphs/n.glif`))?.[2]}$3`) }],
  ['a treatment listed twice', true, { 'settings/treatments.json': () => '{"treatment:ink-trap":{"depth":4},"inkTrap":{"depth":2}}' }],
  ['proof samples that are not JSON', true, { 'proof/samples.json': () => '{bad' }],
  ['a glyph file nobody lists', false, { [`${LIGHT}glyphs/mine.glif`]: () => '<?xml version="1.0"?><glyph name="mine" format="2"/>' }],
  ['a glyph with no id', false, { [`${LIGHT}glyphs/o.glif`]: (t) => t.replace(ID, '') }],
  ['masters whose nodes differ', false, { [`${LIGHT}glyphs/o.glif`]: (t) => t.replace(/<point[^>]*\/>\s*(?=<\/contour>)/, '') }],
  ['build receipts that are not JSON', false, { 'proof/builds.json': () => '{bad' }],
  ['a reference record that is not JSON', false, { 'references/abc.json': () => '{bad' }],
  ['collection pins that are not JSON', false, { 'settings/collections.json': () => '{bad' }],
  ['a saved proposal that is not JSON', false, { 'proposals/x.json': () => '{bad' }],
  ['a skill that cannot be read', false, { 'skills/bad.md': () => 'oops' }],
  ['a manifest of another format', false, { 'stemma.json': (t) => t.replace(/"format": "[^"]*"/, '"format": "other"') }],
];

for (const [what, counted, edits] of KINDS) {
  test(`${what}: ${counted ? 'counted, and the save does change the file' : 'in the opening report, and not counted'}`, async () => {
    const { run, rootFS, files } = setup();
    await run('save');
    const id = /** @type {string} */ (files.projectId);
    const base = /** @type {string} */ ((await rootFS.list()).find((p) => p.includes(id) && p.endsWith('/stemma.json'))).slice(0, -'stemma.json'.length);
    /** @type {Record<string, string>} */
    const text = {};
    for (const p of await rootFS.list(base)) text[p.slice(base.length)] = new TextDecoder().decode(await rootFS.read(p));
    /** @type {Record<string, string>} */
    const put = {};
    for (const [p, change] of Object.entries(edits)) {
      put[p] = change(text[p] ?? '', (q) => text[q]);
      assert.notEqual(put[p], text[p], p);
      await rootFS.write(base + p, put[p]);
    }
    await run('new Other --discard');
    assert.equal((await run(`open ${id} --discard`)).problems.length, 1);
    await run('edit setWidth width=655 --all-masters -- Wider');
    assert.equal((await run('save')).notice, counted ? ONE : undefined);
    const [path] = Object.keys(put);
    const now = await rootFS.read(base + path);
    if (counted) assert.notEqual(now && new TextDecoder().decode(now), put[path], 'the file no longer says what it did');
    // A counted one is not found again, so it is not said again in the next session.
    await run('new Another --discard');
    const again = await run(`open ${id} --discard`);
    if (counted) assert.equal(again.problems.length, 0);
    await run('edit setWidth width=656 --all-masters -- Wider');
    assert.equal((await run('save')).notice, undefined);
  });
}

test('one in a file outside the UFOs is said by the first save that writes a source, though a save before it wrote that file', async () => {
  for (const [file, bad] of [['settings/treatments.json', '{"treatment:ink-trap":{"depth":4},"inkTrap":{"depth":2}}'], ['proof/samples.json', '{bad']]) {
    const { run, rootFS, files } = setup();
    await run('save');
    const id = /** @type {string} */ (files.projectId);
    const path = /** @type {string} */ ((await rootFS.list()).find((p) => p.includes(id) && p.endsWith('/stemma.json'))).replace('stemma.json', file);
    await rootFS.write(path, bad);
    await run('new Other --discard');
    await run(`open ${id} --discard`);
    assert.equal((await run('save')).notice, undefined, file);
    assert.notEqual(new TextDecoder().decode(await rootFS.read(path)), bad, `${file} was written`);
    await run(WIDEN);
    assert.equal((await run('save')).notice, ONE, file);
  }
});

test('the line counts only the altered ones of an open that found both kinds', async () => {
  const s = setup();
  await s.run('save');
  const id = /** @type {string} */ (s.files.projectId);
  await lose(s.rootFS, id, ['lost0']);
  const at = /** @type {string} */ ((await s.rootFS.list()).find((p) => p.includes(id) && p.endsWith(CONTENTS))).slice(0, -CONTENTS.length);
  await s.rootFS.write(`${at}skills/bad.md`, 'oops');
  await s.run('new Other --discard');
  assert.equal((await s.run(`open ${id} --discard`)).problems.length, 2);
  assert.equal((await s.run('save')).notice, ONE);
});

test('a glyph of an intermediate layer with no file is counted', async () => {
  const { run, rootFS, files, session } = setup();
  session.tools.edit([{ op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 500 }, copy: 'master' } }], { why: 'A layer between' });
  await run('save');
  const id = /** @type {string} */ (files.projectId);
  const path = /** @type {string} */ ((await rootFS.list()).find((p) => p.includes(id) && /\.ufo\/glyphs\.[^/]+\/n\.glif$/.test(p)));
  await rootFS.remove(path);
  await run('new Other --discard');
  const { problems } = await run(`open ${id} --discard`);
  assert.match(problems[0].problem, /^layer .* lists n but the file is missing$/);
  assert.equal(problems.length, 1);
  assert.equal((await run('save')).notice, ONE);
});

test('a failed save says nothing and leaves it to the first that works', async () => {
  const { store, run, session } = await openedWith(['lost0', 'lost1']);
  const { save } = store;
  store.save = async () => { throw new Error('disk full'); };
  await run(WIDEN);
  await assert.rejects(run('save'), /disk full/);
  store.save = save;
  assert.equal((await run('save')).notice, TWO);
  assert.equal(session.files.dirty(), false);
});

test('a save that writes none of the sources says nothing and leaves it to the first that does', async () => {
  const { run, store } = await openedWith(['lost0', 'lost1']);
  const { save } = store;
  store.save = async (/** @type {any} */ args) => ({ ...(await save(args)), written: ['StemmaTest.stemma/cache/view.json'], removed: [] });
  assert.equal((await run('save')).notice, undefined);
  store.save = save;
  await run(WIDEN);
  assert.equal((await run('save')).notice, TWO);
});

test('another project opened in the session has its own count, and the one before is not carried over', async () => {
  const { run, id, rootFS, files } = await openedWith(['lost0', 'lost1']);
  await run('new Clean --discard');
  assert.equal((await run('save')).notice, undefined, 'a new family found nothing');
  const clean = /** @type {string} */ (files.projectId);
  await lose(rootFS, clean, ['lost9']);
  await run(`open ${id} --discard`);
  await run(`open ${clean} --discard`);
  assert.equal((await run('save')).notice, ONE);
  // The first was never saved, so opened again it is found and said again.
  await run(`open ${id} --discard`);
  assert.equal((await run('save')).notice, TWO);
});

test('a copy says nothing: the source it was made from is as it was, and still says it when it is saved', async () => {
  const { run, id } = await openedWith(['lost0', 'lost1']);
  const copy = await run('save --as "A Copy"');
  assert.equal(copy.notice, undefined);
  assert.equal((await run('save')).notice, undefined);
  assert.equal((await run(`open ${id}`)).problems.length, 2);
  assert.equal((await run('save')).notice, TWO);
});

test('a checkpoint, an export and an accepted skill do not say it, and the next save does, though they wrote the sources', async () => {
  for (const line of ['checkpoint before', 'export zip', 'export otf', 'accept $p1']) {
    const { run, session } = await openedWith(['lost0', 'lost1']);
    if (line.startsWith('accept')) session.tools.writeSkill('create', { text: SKILL, why: 'add' });
    await run(WIDEN);
    const r = await run(line);
    assert.doesNotMatch(JSON.stringify(r), /saved that way/, line);
    const next = await run('save');
    assert.equal(next.filesChanged, 0, `${line} had written the font`);
    assert.equal(next.notice, TWO, line);
    assert.equal((await run('save')).notice, undefined, line);
  }
});

test('it stands before the browser\'s own notice', async () => {
  const { run, store } = await openedWith(['lost0']);
  store.persisted = async () => false;
  assert.match((await run('save')).notice, /^1 thing changed or left out on opening is now saved that way\. The browser has not agreed/);
});

test('with a linked folder it waits for the save that writes the folder', async () => {
  const { run, store, files } = await openedWith(['lost0', 'lost1']);
  const disk = createMemoryFS();
  const { syncLinked } = store;
  store.syncLinked = async () => { throw new Error('The folder was moved'); };
  await assert.rejects(files.link({ name: 'Disk' }), /was moved/);
  store.syncLinked = async (/** @type {any} */ a) => syncLinked({ projectId: a.projectId, linkedFS: disk });
  assert.equal((await files.link({ name: 'Disk' })).notice, TWO);
  assert.equal((await run('save')).notice, undefined);
});

test('the command line and an MCP client get it in the save\'s result', async (t) => {
  const shell = await folderWith(t, ['lost0', 'lost1']);
  const r = spawnSync(process.execPath, [BIN, shell.folder, '--json', '-e', 'save', '-e', 'save'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split('\n').map((l) => JSON.parse(l).result.notice), [TWO, undefined]);

  const { folder } = await folderWith(t, ['lost0', 'lost1']);
  const host = await openHost({ folder, surface: 'mcp', caller: 'mcp' });
  const server = createMcpServer({ session: host.session, tools: createModelTools(registry) });
  await server.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } });
  const save = /** @type {any} */ (await server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'project', arguments: { action: 'save' } } }));
  assert.equal(save.result.isError, false);
  assert.equal(JSON.parse(save.result.content[0].text).notice, TWO);
});

test('the chat gets it in the save\'s result', async () => {
  const { session } = await openedWith(['lost0', 'lost1']);
  const r = await createModelTools(registry).dispatch(session, 'project', { action: 'save' });
  assert.equal(r.isError, false);
  assert.equal(JSON.parse(/** @type {string} */ (r.content)).notice, TWO);
});

test('a font brought in with --from: the folder is made without a word, and the first save line says it', async (t) => {
  const { dir, folder } = await folderWith(t, ['lost0', 'lost1']);
  const r = spawnSync(process.execPath, [BIN, join(dir, 'Made.stemma'), '--from', join(folder, 'sources'), '--json', '-e', 'save'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).result.notice, TWO);
});

test('a save that reads a changed folder again says what the open before it found; the new open has its own count', async (t) => {
  const { folder } = await folderWith(t, ['lost0', 'lost1']);
  const host = await openHost({ folder });
  await host.run(WIDEN);
  // Someone else changes another file meanwhile, in the Bold.
  const bold = join(folder, 'sources/StemmaTest-Bold.ufo/glyphs/contents.plist');
  await writeFile(bold, listing(await readFile(bold, 'utf8'), ['lost9']));
  const first = await host.run('save');
  assert.ok(first.reloaded);
  assert.equal(first.notice, TWO);
  await host.run('edit setWidth width=650 -- Wider still');
  assert.equal((await host.run('save')).notice, ONE);
});

test('a refused save leaves it to the next', async (t) => {
  const { folder } = await folderWith(t, ['lost0', 'lost1']);
  const host = await openHost({ folder });
  await host.run(WIDEN);
  const n = join(folder, 'sources/StemmaTest-Light.ufo/glyphs/n.glif');
  await writeFile(n, (await readFile(n, 'utf8')).replace(/<advance width="\d+"/, '<advance width="700"'));
  await assert.rejects(host.run('save'), /Not saved to/);
  await host.run(WIDEN);
  assert.equal((await host.run('save')).notice, TWO);
});

test('two saves at once say it once', async () => {
  const { run } = await openedWith(['lost0', 'lost1']);
  await run('checkpoint before');
  const both = await Promise.all([run('save'), run('save')]);
  assert.deepEqual(both.map((r) => r.notice).filter(Boolean), [TWO]);
});

test('a checkpoint that reads a changed folder again leaves what it wrote for the next save to say', async (t) => {
  const { folder } = await folderWith(t, ['lost0', 'lost1']);
  const host = await openHost({ folder });
  await host.run(WIDEN);
  const o = join(folder, 'sources/StemmaTest-Bold.ufo/glyphs/o.glif');
  await writeFile(o, (await readFile(o, 'utf8')).replace(/<advance width="\d+"/, '<advance width="700"'));
  await host.run('checkpoint before');
  assert.equal((await host.run('save')).notice, TWO);
});

test('what a checkpoint wrote in one project is not said by a save of another', async () => {
  const { run } = await openedWith(['lost0', 'lost1']);
  await run('checkpoint before');
  await run('new Clean');
  assert.equal((await run('save')).notice, undefined);
});

test('a linked save that writes no source to the folder leaves it to the one that does', async () => {
  const { run, store, files } = await openedWith(['lost0', 'lost1']);
  const { syncLinked } = store;
  store.syncLinked = async () => ({ written: ['cache/view.json'], conflicts: [], skipped: [], removed: [] });
  const first = await files.link({ name: 'Disk' });
  assert.ok(first.filesChanged > 0, 'the browser\'s copy of the sources was written');
  assert.equal(first.notice, undefined);
  const disk = createMemoryFS();
  store.syncLinked = async (/** @type {any} */ a) => syncLinked({ projectId: a.projectId, linkedFS: disk });
  assert.equal((await run('save')).notice, TWO);
});

/** The problems of an open: what each says, and whether it is counted. @param {{ problems: any[] }} opened */
const kindsOf = (opened) => opened.problems.map((p) => [p.problem.replace(/[:,].*/s, ''), !!p.altered]);

test('from a Glyphs file, what is not brought in and a number no font can hold are counted, and a new id is not', async () => {
  const { files, run } = setup();
  const text = await readFile(new URL('fixtures/glyphs/GlyphsUnitTestSans3.glyphs', import.meta.url), 'utf8');
  const bad = text.replace(/pos = 800;/, 'pos = 1e999;');
  assert.notEqual(bad, text);
  const opened = await files.openGlyphs({ bytes: new TextEncoder().encode(bad), name: 'Test.glyphs' });
  assert.deepEqual(kindsOf(opened).map(([, counted]) => counted), [false, true, true], JSON.stringify(opened.problems));
  await run('edit setWidth width=640 -- Wider');
  assert.equal((await run('save')).notice, TWO);
});

test('from a compiled font, tables not read and glyphs it renames are counted, and the line about hints is not', async () => {
  const font = createSampleFont();
  for (const m of font.masters) /** @type {any} */ (m).kerning = { n: { o: -20 } };
  const { files, run, downloads } = setup({ font });
  await run('save');
  await run('export otf --only Light');
  const kerned = await files.openFont({ bytes: downloads[0].bytes, name: 'Kerned.otf' });
  assert.deepEqual(kindsOf(kerned).filter(([what]) => !/Stemma glyph id/.test(what)), [['not read from the font yet', true], ['hints are not kept', false]]);
  const twice = await files.openFont({ bytes: await craftedFont({ count: 12, contours: 1, segments: 2, names: (k) => (k < 3 ? 'same' : `g${k}`) }), name: 'Twice.otf' });
  assert.deepEqual(kindsOf(twice).filter(([what]) => /same|hints/.test(what)), [['hints are not kept', false], ['a second glyph named same (glyph 2) was opened as same.1', true]]);
});

/** The Grid's bar with its new-family form open over unsaved changes, on just enough of an element. @param {any} session @param {string} family */
function newFamilyForm(session, family) {
  /** @type {Map<string, any>} */
  const parts = new Map();
  const part = () => {
    /** @type {Record<string, (e: any) => any>} */
    const on = {};
    const field = new Map([['family', family], ['master', 'Regular'], ['upm', '1000'], ['chars', 'A-B']].map(([k, value]) => [k, { value, addEventListener() {} }]));
    return { on, addEventListener: (/** @type {string} */ type, /** @type {any} */ fn) => { on[type] = fn; }, focus() {}, elements: { namedItem: (/** @type {string} */ n) => field.get(n) }, querySelector: (/** @type {string} */ q) => find(q) };
  };
  const find = (/** @type {string} */ q) => { if (!parts.has(q)) parts.set(q, part()); return parts.get(q); };
  const el = /** @type {any} */ ({ isConnected: true, innerHTML: '', querySelector: find });
  createGridBar({ session })(el);
  find('[data-grid-new]').on.click();
  return {
    async saveThenCreate() {
      find('[data-grid-new-save]').on.click();
      for (let i = 0; i < 200 && !/data-grid-bar-message[^>]*>[^<]/.test(el.innerHTML); i++) await new Promise((r) => setTimeout(r, 5));
      return /data-grid-bar-message[^>]*>([^<]*)/.exec(el.innerHTML)?.[1];
    },
  };
}

test('the new-family form says which family the line is about, also when the new family is then not made', async () => {
  const made = await openedWith(['lost0', 'lost1']);
  await made.run(WIDEN);
  const said = await newFamilyForm(made.session, 'Fresh').saveThenCreate();
  assert.match(said ?? '', /^Fresh: 2 glyphs in Regular\. /);
  assert.ok(said?.endsWith(` · Stemma Test: ${TWO}`), said);
  const failed = await openedWith(['lost0', 'lost1']);
  await failed.run(WIDEN);
  assert.equal(await newFamilyForm(failed.session, ' ').saveThenCreate(), `new: give the family a name, such as new &quot;Brisa&quot; · Stemma Test: ${TWO}`);
  const clean = await openedWith([]);
  await clean.run(WIDEN);
  assert.doesNotMatch(await newFamilyForm(clean.session, 'Fresh').saveThenCreate() ?? '', /Stemma Test/);
});
