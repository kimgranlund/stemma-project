// The first save after an open that found problems says so and goes ahead (docs/design/stemma-project-folder.md,
// decision of 22 December 2026, #737): once for that open, from the save itself, so every door says it.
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
import { createNodeFS, openHost } from '../bin/host.mjs';
import { setup } from './support/files.js';

const BIN = new URL('../bin/stemma.mjs', import.meta.url).pathname;
const ONE = '1 problem found on opening is now saved as read.';
const TWO = '2 problems found on opening are now saved as read.';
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

test('a repair that lost nothing counts as it does in the opening report', async () => {
  const { run, rootFS, files } = setup();
  await run('save');
  const id = /** @type {string} */ (files.projectId);
  // A glyph with no Stemma id: the open gives it one, and says so.
  const path = (await rootFS.list()).find((p) => p.includes(id) && p.endsWith('StemmaTest-Light.ufo/glyphs/o.glif'));
  const text = new TextDecoder().decode(await rootFS.read(path));
  const bare = text.replace(/<key>com\.stemma\.glyphId<\/key>\s*<string>[^<]*<\/string>/, '');
  assert.notEqual(bare, text);
  await rootFS.write(path, bare);
  await run('new Other --discard');
  const opened = await run(`open ${id} --discard`);
  assert.equal(opened.problems.length, 1);
  assert.match(opened.problems[0].problem, /no Stemma glyph id/);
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
  for (const line of ['checkpoint before', 'export zip', 'accept $p1']) {
    const { run, session } = await openedWith(['lost0', 'lost1']);
    if (line.startsWith('accept')) session.tools.writeSkill('create', { text: SKILL, why: 'add' });
    await run(WIDEN);
    const r = await run(line);
    assert.doesNotMatch(JSON.stringify(r), /saved as read/, line);
    const next = await run('save');
    assert.equal(next.filesChanged, 0, `${line} had written the font`);
    assert.equal(next.notice, TWO, line);
    assert.equal((await run('save')).notice, undefined, line);
  }
});

test('it stands before the browser\'s own notice', async () => {
  const { run, store } = await openedWith(['lost0']);
  store.persisted = async () => false;
  assert.match((await run('save')).notice, /^1 problem found on opening is now saved as read\. The browser has not agreed/);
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
