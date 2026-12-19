// The master in view is kept with the project (src/store/savedView.js): a reopen shows it, a master
// that is gone falls back to the default with a note, and switching masters never asks for a save.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/files.js';
import { threeMasterFont } from './helpers.js';
import { VIEW_FILE } from '../src/store/savedView.js';
import { unzipTree } from '../src/store/zip.js';
import { findLine } from '../src/agent/cli.js';

const viewFiles = (rootFS) => [...rootFS.files.keys()].filter((p) => p.endsWith(VIEW_FILE));
const read = (rootFS) => JSON.parse(new TextDecoder().decode(rootFS.files.get(viewFiles(rootFS)[0])));

test('a reopen shows the master that was in view at the save, on a three-master font', async () => {
  const { session, run, rootFS, files } = setup({ font: threeMasterFont() });
  await run('edit moveNodes ids=n2 dx=10 dy=0 -- Widen');
  assert.deepEqual(viewFiles(rootFS), [], 'no file before the first save');
  await run('master Bold');
  await run('save');
  assert.deepEqual(read(rootFS), { master: 'm-bold' });
  await run('master Light');
  assert.equal(files.dirty(), false, 'switching masters asks for no save');
  const name = (await run('projects'))[0].name;
  await run(`open "${name}"`);
  assert.equal(session.state.master, 'm-bold', 'Bold, as saved, not the default master');
  assert.equal(session.state.undoStack.length, 0, 'the restore is no undo step');
  // The script restarts on open: the restored master is written before the next act, so it replays there.
  const lines = () => session.scriptText().split('\n');
  assert.match(lines().at(-1), /^open /, 'the restore itself writes no line after the open');
  await run('edit moveNodes ids=n2 dx=1 dy=0 -- After the reopen');
  assert.deepEqual(lines().slice(-2), ['master Bold', 'edit moveNodes ids=n2 dx=1 dy=0 -- After the reopen'], 'the next act names the restored master, so it replays there');
});

test('without the file, or with a master that is gone, the open shows the default master', async () => {
  const { session, run, rootFS } = setup({ font: threeMasterFont() });
  await run('edit moveNodes ids=n2 dx=10 dy=0 -- Widen');
  await run('master Bold');
  await run('save');
  const path = viewFiles(rootFS)[0];
  rootFS.files.set(path, new TextEncoder().encode('{"master":"m-black"}\n'));
  const name = (await run('projects'))[0].name;
  const o = await run(`open "${name}"`);
  assert.equal(session.state.master, 'm-regular');
  assert.ok((o.notes ?? []).some((n) => /m-black/.test(n)), JSON.stringify(o.notes));
  assert.equal((await run('save')).filesChanged, 1, 'the next save puts the stale file right');
  assert.deepEqual(read(rootFS), { master: 'm-regular' });
  rootFS.files.delete(path);
  await run(`open "${name}"`);
  assert.equal(session.state.master, 'm-regular', 'no file: the default master, not the first');
});

test('a save writes the view file only when the master changed, and a zip leaves it out', async () => {
  const { run, rootFS, store, files } = setup({ font: threeMasterFont() });
  await run('edit moveNodes ids=n2 dx=10 dy=0 -- Widen');
  await run('master Regular');
  await run('save');
  assert.deepEqual(read(rootFS), { master: 'm-regular' });
  assert.equal((await run('save')).filesChanged, 0, 'nothing new: nothing written');
  await run('master Light');
  const r = await run('save');
  assert.equal(r.filesChanged, 1, 'only the view file');
  assert.deepEqual(read(rootFS), { master: 'm-light' });
  const zip = await store.exportZip({ projectId: files.projectId });
  const tree = await unzipTree(zip.bytes ?? zip);
  const paths = [...(tree.keys?.() ?? Object.keys(tree))];
  assert.ok(paths.some((p) => p.endsWith('stemma.json')), 'the zip holds the project');
  assert.ok(!paths.some((p) => p.endsWith(VIEW_FILE)), 'cache/ is never zipped, so the view stays local');
});

test('an open that finds no view file writes none on a save with nothing new; a master change then writes it', async () => {
  const { run, rootFS, session } = setup({ font: threeMasterFont() });
  await run('edit moveNodes ids=n2 dx=10 dy=0 -- Widen');
  await run('master Regular');
  await run('save');
  rootFS.files.delete(viewFiles(rootFS)[0]);
  const name = (await run('projects'))[0].name;
  await run(`open "${name}"`);
  assert.equal((await run('save')).filesChanged, 0, 'the default master in view, as an open with no file shows: nothing to write');
  assert.deepEqual(viewFiles(rootFS), []);
  await run('master Bold');
  assert.equal((await run('save')).filesChanged, 1);
  assert.deepEqual(read(rootFS), { master: 'm-bold' });
  // An intermediate layer in view saves its master.
  await run('master Light');
  await run('edit addIntermediate glyph=n master=Light location.wght=350 -- A brace layer');
  session.canvas.setMaster('m-light~i1');
  assert.equal(session.state.master, 'm-light~i1');
  await run('save');
  assert.deepEqual(read(rootFS), { master: 'm-light' });
});

test('the Find pane\'s recent lines are kept with the project: each once, the last eight, and not another project\'s', async () => {
  const { run, rootFS, session, files } = setup({ font: threeMasterFont() });
  await run('edit moveNodes ids=n2 dx=10 dy=0 -- Widen');
  for (let i = 1; i <= 9; i++) session.canvas.addRecentFinds([`find n / all >> handle[tension<0.${i}]`]);
  session.canvas.addRecentFinds(['  find n / all >> handle[tension<0.3] ']);
  const recent = session.state.recentFinds;
  assert.deepEqual(recent.map((l) => l.at(-2)), ['3', '9', '8', '7', '6', '5', '4', '2'], 'newest first, a repeat moves up');
  await run('save');
  assert.deepEqual(read(rootFS).finds, recent);
  assert.equal((await run('save')).filesChanged, 0, 'nothing new: nothing written');
  session.canvas.addRecentFinds(['find all / all >> corner[sharp]']);
  assert.equal(files.dirty(), false, 'a find asks for no save');
  assert.equal(session.state.undoStack.length, 1, 'and is no undo step');
  const name = (await run('projects'))[0].name;
  await run(`open "${name}"`);
  assert.deepEqual(session.state.recentFinds, recent, 'a reopen shows the lines of the last save');
  assert.equal((await run('save')).filesChanged, 0, 'a reopen leaves nothing to write');
  session.loadFont(threeMasterFont());
  assert.deepEqual(session.state.recentFinds, [], 'another font starts with none');
});

test('recent lines in a view file that names a gone master, or holds something else, still open', async () => {
  const { run, rootFS, session } = setup({ font: threeMasterFont() });
  await run('edit moveNodes ids=n2 dx=10 dy=0 -- Widen');
  await run('master Bold');
  await run('save');
  const name = (await run('projects'))[0].name, path = viewFiles(rootFS)[0];
  for (const [finds, want] of [[['find n / all >> node', 7, null], ['find n / all >> node']], ['find', []]]) {
    rootFS.files.set(path, new TextEncoder().encode(JSON.stringify({ master: 'm-black', finds })));
    await run(`open "${name}"`);
    assert.deepEqual(session.state.recentFinds, want);
  }
});

test('a copy made with save --as takes the view along, saved before or not', async () => {
  const { run, session } = setup({ font: threeMasterFont() });
  await run('edit moveNodes ids=n2 dx=10 dy=0 -- Widen');
  await run('master Bold');
  session.canvas.addRecentFinds(['find n / all >> handle']);
  await run('save');
  await run('save --as "Brisa Height"');
  assert.equal(session.font.familyName, 'Brisa Height');
  assert.deepEqual(session.state.recentFinds, ['find n / all >> handle']);
  assert.equal(session.state.master, 'm-bold');
  assert.equal((await run('save')).filesChanged, 0, 'and the copy holds it');
});

test('a save while a project is still opening leaves the view it has not read yet', async () => {
  const { run, rootFS, session, files } = setup({ font: threeMasterFont() });
  await run('edit moveNodes ids=n2 dx=10 dy=0 -- Widen');
  await run('master Bold');
  session.canvas.addRecentFinds(['find n / all >> handle']);
  await run('save');
  const name = (await run('projects'))[0].name;
  session.canvas.addRecentFinds(['find o / all >> node']);
  let saved = null;
  files.hooks.afterOpen.unshift(async () => { saved ??= await files.save(); }); // before the view is read
  await run(`open "${name}"`);
  assert.ok(saved, 'the save ran during the open');
  assert.deepEqual(read(rootFS), { master: 'm-bold', finds: ['find n / all >> handle'] });
  assert.deepEqual(session.state.recentFinds, ['find n / all >> handle']);
});

test('findLine gives the line of a lone find, as it can be run again, and nothing else', () => {
  for (const l of ['find n / all >> handle', '/find n / all >> handle', '> find n / all >> handle', ' stemma find n / all >> handle ']) assert.equal(findLine(l), 'find n / all >> handle');
  for (const l of ['find n / all >> handle ; edit moveNodes ids=n2 dx=10 dy=0 -- Widen', 'find n / all >> corner | inspect', 'help find', 'finder', '']) assert.equal(findLine(l), null, l);
});

test('after an open that failed part way, a save keeps the view that changed since, and writes over nothing before', async () => {
  const { run, rootFS, session, files } = setup({ font: threeMasterFont() });
  await run('edit moveNodes ids=n2 dx=10 dy=0 -- Widen');
  await run('master Bold');
  session.canvas.addRecentFinds(['find n / all >> handle']);
  await run('save');
  const name = (await run('projects'))[0].name, stored = { master: 'm-bold', finds: ['find n / all >> handle'] };
  files.hooks.afterOpen.unshift(async () => { throw new Error('a step of the open failed'); });
  await assert.rejects(run(`open "${name}"`), /a step of the open failed/);
  files.hooks.afterOpen.shift();
  await run('save');
  assert.deepEqual(read(rootFS), stored, 'nothing changed since: the stored view stays');
  await run('master Light');
  await run('save');
  assert.deepEqual(read(rootFS), { master: 'm-light' });
});

test('an open that ends late does not end the one that overtook it', async () => {
  const { run, rootFS, session, files } = setup({ font: threeMasterFont() });
  await run('edit moveNodes ids=n2 dx=10 dy=0 -- Widen');
  await run('master Bold');
  await run('save');
  const name = (await run('projects'))[0].name;
  files.hooks.afterOpen.unshift(async () => {
    for (const ended of files.hooks.openEnded) ended({}); // an open overtaken by this one ends
    session.canvas.setMaster('m-light');
    await files.save();
  });
  await run(`open "${name}"`);
  assert.deepEqual(read(rootFS), { master: 'm-bold' });
  assert.equal(session.state.master, 'm-bold');
});

test('a find run while a project is still opening goes before the lines it had', async () => {
  const { run, session, files } = setup({ font: threeMasterFont() });
  await run('edit moveNodes ids=n2 dx=10 dy=0 -- Widen');
  session.canvas.addRecentFinds(['find n / all >> handle']);
  await run('save');
  const name = (await run('projects'))[0].name;
  files.hooks.afterOpen.unshift(async () => { session.canvas.addRecentFinds(['find o / all >> node']); });
  await run(`open "${name}"`);
  assert.deepEqual(session.state.recentFinds, ['find o / all >> node', 'find n / all >> handle']);
});
