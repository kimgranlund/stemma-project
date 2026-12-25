// The files service and its commands: save, projects, open, export, accept.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createMemoryFS } from '../src/store/fs.js';
import { unzipTree } from '../src/store/zip.js';
import { glyphDrawings, glyphImagesFile } from '../src/store/glyphImages.js';
import { layerShown } from '../src/core/model.js';
import { ensureGlyphIds } from '../src/store/project.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { registry } from '../src/kernel/index.js';
import { setup } from './support/files.js';
import { unreadableText } from '../src/store/unreadable.js';

const geometry = (font) => JSON.stringify(Object.fromEntries(Object.entries(font.glyphs).map(([n, g]) => [n, Object.fromEntries(Object.entries(g.layers).map(([m, l]) => [m, { w: l.width, paths: l.paths }]))])));

test('save, projects and open are commands; history is written once whoever saves', async () => {
  const { session, run, rootFS } = setup();
  await run('edit moveNodes ids=n2 dx=10 dy=0 -- Widen the stem');
  const r = await run('save');
  assert.equal(r.history, 1);
  assert.match(r.saved, /\.stemma$/);
  const again = await run('save');
  assert.equal(again.history, 0, 'a second save adds no history line');
  assert.equal(again.filesChanged, 0);
  const list = await run('projects');
  assert.equal(list.length, 1);
  assert.equal(list[0].current, true);
  const index = new TextDecoder().decode(rootFS.files.get([...rootFS.files.keys()].find((p) => p.endsWith('history/index.jsonl'))));
  assert.equal(index.trim().split('\n').length, 1);

  const before = geometry(session.font);
  await run('edit moveNodes ids=n2 dx=5 dy=0 -- More');
  await assert.rejects(run(`open ${list[0].name}`), /unsaved changes/);
  const o = await run(`open "${list[0].name}" --discard`);
  assert.equal(o.opened, session.font.familyName);
  assert.equal(geometry(session.font), before, 'the saved font comes back, the unsaved move is gone');
  assert.equal(session.state.undoStack.length, 0);
  await assert.rejects(run('open Nothing'), /no project "Nothing"/);
});

test('delete and storage are commands: the open project is refused, the trash keeps a deleted one until storage free', async () => {
  const { run, rootFS } = setup();
  await run('save');
  await run('save --as "Spare"');
  await run('save --as "Gone"');
  const names = (await run('projects')).map((p) => p.name);
  assert.equal(names.length, 3);
  await assert.rejects(run('delete Gone'), /Gone is the open project; open another one first/);
  await assert.rejects(run('delete Nothing'), /delete: no project "Nothing"/);
  await assert.rejects(run('delete Spare --soon'), /unknown option --soon/);
  await run(`open "${names.find((n) => n !== 'Spare' && n !== 'Gone')}"`);
  const d = await run('delete Gone');
  assert.deepEqual([d.deleted, d.permanently], ['Gone', false]);
  assert.match(d.note, /storage free/);
  assert.equal((await run('storage')).trash.entries, 1);
  const p = await run('delete Spare --permanently');
  assert.equal(p.permanently, true);
  assert.deepEqual((await run('projects')).map((x) => x.current), [true]);
  assert.equal((await run('storage free')).trashEmptied, 1);
  assert.equal([...rootFS.files.keys()].filter((k) => k.startsWith('trash/')).length, 0);
  await assert.rejects(run('storage now'), /storage free/);
});

test('the agent\'s export is a proposal while alwaysPropose lists it; accept writes the file', async () => {
  const { session, files, run, downloads } = setup();
  const p = await files.export({ format: 'ufo', caller: 'agent' });
  assert.match(p.proposal, /^\$p\d+$/);
  assert.equal(p.reason, 'export always asks for review');
  assert.equal(downloads.length, 0, 'nothing is written by proposing');
  assert.ok(session.tools.context().proposals.some((x) => x.id === p.proposal && x.export === 'ufo'));
  assert.throws(() => session.tools.commit(p.proposal), /person accepts it/, 'the model cannot accept an export');

  const a = await run(`accept ${p.proposal}`);
  assert.equal(a.exported, 'StemmaTest-ufo.zip');
  assert.equal(downloads.length, 1);
  const tree = await unzipTree(downloads[0].bytes);
  const names = [...tree.keys()];
  assert.ok(names.includes('StemmaTest-ufo/StemmaTest.designspace'));
  assert.ok(names.some((n) => /^StemmaTest-ufo\/[^/]+\.ufo\/glyphs\/n\.glif$/.test(n)));
  assert.ok(!names.some((n) => n.includes('stemma.json') || n.includes('history/')), 'only the sources');
  assert.equal(session.state.exports.size, 0);

  const z = await run('export zip --propose');
  await run(`reject ${z.proposal}`);
  assert.equal(session.state.exports.size, 0);
  assert.equal(downloads.length, 1);
  await assert.rejects(run('export woff2'), /unknown format "woff2"/);
});

test('font binaries: export otf and ttf propose the fonts they will build; accept writes them, with the options proposed', async () => {
  const { session, run, downloads } = setup();
  const p = await run('export otf --propose');
  assert.match(p.proposal, /^\$p\d+$/);
  assert.deepEqual(p.fonts, ['Light', 'Bold']);
  assert.equal(downloads.length, 0, 'nothing is written by proposing');
  assert.throws(() => session.tools.commit(p.proposal), /person accepts it/);
  const a = await run(`accept ${p.proposal}`);
  assert.match(a.exported, /-otf\.zip$/);
  assert.equal(a.fonts.length, 2);
  const tree = await unzipTree(downloads[0].bytes);
  const names = [...tree.keys()].map((n) => n.split('/').pop()).sort();
  assert.deepEqual(names, ['StemmaTest-Bold.otf', 'StemmaTest-Light.otf']);
  for (const [, bytes] of tree) assert.equal(new DataView(bytes.buffer, bytes.byteOffset).getUint32(0), 0x4f54544f, 'OTTO');

  // --only travels with the proposal: accepting it builds the one font, unzipped.
  const q = await run('export ttf --only bold --keep-overlaps --propose');
  assert.deepEqual(q.fonts, ['Bold']);
  assert.equal(q.keepOverlaps, true);
  const b = await run(`accept ${q.proposal}`);
  assert.equal(b.exported, 'StemmaTest-Bold.ttf');
  const bytes = downloads[1].bytes;
  assert.equal(new DataView(bytes.buffer, bytes.byteOffset).getUint32(0), 0x00010000);
  assert.ok(b.written.some((n) => /kept/.test(n)), 'the overlap note says they were kept');
  await assert.rejects(run('export otf --only Heavy'), /no master or instance named "Heavy"/);
  await assert.rejects(run('export otf --only'), /--only needs/);
});

test('font binaries: the agent project tool proposes an otf export and its CLI line replays to the same proposal', async () => {
  const { session, run, downloads } = setup();
  const tools = createModelTools(registry);
  const project = tools.definitions().find((t) => t.name === 'project');
  assert.ok(project.input_schema.properties.format.enum.includes('otf'));
  assert.ok(project.input_schema.properties.format.enum.includes('ttf'));
  const r = JSON.parse((await tools.dispatch(session, 'project', { action: 'export', format: 'otf', only: 'Light' })).content);
  assert.deepEqual(r.fonts, ['Light']);
  assert.equal(downloads.length, 0);
  const line = tools.cliLine('project', { action: 'export', format: 'otf', only: 'Light' });
  assert.equal(line, 'export otf --only Light --propose');
  const again = await run(line);
  assert.deepEqual(again.fonts, r.fonts);
});

test('export writes directly from the header and from the person\'s typed line; the agent\'s waits while alwaysPropose lists export', async () => {
  const { session, files, run, downloads } = setup();
  const r = await files.export({ format: 'zip', caller: 'person', direct: true });
  assert.match(r.exported, /\.stemma\.zip$/);
  // A caller that names no kind is held, never let through, and direct counts only for the person.
  assert.ok((await files.export({ format: 'zip' })).proposal);
  assert.ok((await files.export({ format: 'zip', direct: true })).proposal);
  // The person's row of the caller policy writes a font file directly (src/core/policy.js); --propose still holds it.
  const d = await run('export zip');
  assert.ok(d.exported && !d.proposal);
  const p = await run('export zip --propose');
  assert.ok(p.proposal);
  assert.equal(p.reason, 'asked to propose');
  // The agent's caller kind is held while alwaysPropose lists export, and written once it does not.
  const held = await files.export({ format: 'zip', caller: 'agent' });
  assert.equal(held.reason, 'export always asks for review');
  session.state.font = { ...session.font, settings: { ...session.font.settings, agent: { ...session.font.settings.agent, alwaysPropose: ['removeOverlap'] } } };
  assert.ok((await files.export({ format: 'zip', caller: 'agent' })).exported);
  assert.equal(downloads.length, 3);
  // A refusal stands even for a click: a web page's row refuses export.
  await assert.rejects(files.export({ format: 'zip', caller: 'web', direct: true }), /a web page may not write a font file/);
});

test('the model tool spells every project action as a CLI line', async () => {
  const tools = createModelTools(registry);
  assert.equal(tools.cliLine('project', { action: 'save' }), 'save');
  assert.equal(tools.cliLine('project', { action: 'list' }), 'projects');
  assert.equal(tools.cliLine('project', { action: 'open', project: 'My Font' }), 'open "My Font"');
  assert.equal(tools.cliLine('commit', { proposal: '$p3' }), 'commit $p3');
  assert.equal(tools.cliLine('project', { action: 'export', format: 'glyphs' }), 'export glyphs --propose');
  const { session, downloads } = setup();
  const r = JSON.parse((await tools.dispatch(session, 'project', { action: 'export', format: 'zip' })).content);
  assert.ok(r.proposal, 'a model export is always a proposal');
  assert.equal(downloads.length, 0);
  // Dropping unsaved changes is the person's step: the model cannot pass discard.
  await runCommand(session, 'save');
  await runCommand(session, 'edit moveNodes ids=n2 dx=5 dy=0');
  const name = (await runCommand(session, 'projects'))[0].name;
  const d = await tools.dispatch(session, 'project', { action: 'open', project: name, discard: true });
  assert.equal(d.isError, true, 'discard is not in the tool schema');
  await assert.rejects(session.tools.project({ action: 'open', project: name, discard: true }), /ask the person to run "open .* --discard"/);
  const o = await tools.dispatch(session, 'project', { action: 'open', project: name });
  assert.match(o.content, /unsaved changes/);
  assert.equal(session.state.undoStack.length, 1, 'nothing was dropped');
  // The model's commit of an export is spelled "commit", which never writes a file, so a replay cannot export.
  const ex = JSON.parse((await tools.dispatch(session, 'project', { action: 'export', format: 'zip' })).content);
  const c = await tools.dispatch(session, 'commit', { proposal: ex.proposal });
  assert.equal(c.isError, true);
  await assert.rejects(runCommand(session, c.cli), /person accepts it/);
  assert.equal(downloads.length, 0);
  const noFiles = createSession({ font: createSampleFont() });
  const e = await tools.dispatch(noFiles, 'project', { action: 'save' });
  assert.equal(e.isError, true);
  assert.match(e.content, /no project store/);
});

test('a linked folder loses a file Stemma removed, unless it changed on disk', async () => {
  const { store, session, files } = setup();
  const disk = createMemoryFS();
  await files.save();
  const linked = (await store.list())[0].id;
  await store.syncLinked({ projectId: linked, linkedFS: disk });
  const glif = [...disk.files.keys()].find((p) => p.endsWith('/v.glif'));
  assert.ok(glif);
  await runCommand(session, 'edit deleteGlyph glyph=v');
  await files.save();
  const s = await store.syncLinked({ projectId: linked, linkedFS: disk });
  assert.ok(s.removed.some((p) => p.endsWith('/v.glif')), 'the deleted glyph leaves the disk folder too');
  assert.ok(!disk.files.has(glif));
  // A file Stemma removes that was changed on disk since the last sync is kept and reported.
  const o = [...disk.files.keys()].find((p) => p.endsWith('/o.glif'));
  disk.files.set(o, new TextEncoder().encode('<glyph name="o" format="2"/>'));
  await runCommand(session, 'edit deleteGlyph glyph=o');
  await files.save();
  const s2 = await store.syncLinked({ projectId: linked, linkedFS: disk });
  assert.ok(s2.conflicts.some((p) => p.endsWith('/o.glif')));
  assert.ok(disk.files.has(o));
});

// #491: a save whose browser copy was written but whose linked folder was not says so, so the Problems entry can
// name what was saved and what was not.
test('a linked folder that fails to sync marks the error as the sync stage, after the browser copy is saved', async () => {
  const { store, files } = setup();
  store.syncLinked = async () => { throw new Error('The folder was moved'); };
  const err = await files.link({ name: 'Disk copy' }).then(() => null, (e) => e);
  assert.ok(err, 'the save rejects');
  assert.equal(err.message, 'The folder was moved');
  assert.equal(err.stage, 'sync');
  assert.equal(err.folder, 'Disk copy');
  assert.equal((await store.list()).length, 1, 'the browser copy was written');
  assert.equal(files.linked, null, 'a link that failed leaves no folder linked');
  // A relink that fails keeps the folder linked before; a linked save that fails before the sync is not marked.
  store.syncLinked = async () => ({ written: [], conflicts: [] });
  await files.link({ name: 'First folder' });
  assert.equal(files.linked?.name, 'First folder');
  store.syncLinked = async () => { throw new Error('The folder was moved'); };
  await assert.rejects(files.link({ name: 'Second folder' }), /The folder was moved/);
  assert.equal(files.linked?.name, 'First folder', 'the earlier link stays');
  store.save = async () => { throw new Error('The browser storage is full'); };
  const before = await files.save().then(() => null, (e) => e);
  assert.ok(before, 'the linked save rejects');
  assert.equal(before.message, 'The browser storage is full');
  assert.equal(before.stage, undefined);
  assert.equal(files.linked?.name, 'First folder');
});

test('an export whose file was handed over names it on the error of the save after it, and one that stops earlier names none (#1090)', async () => {
  const { store, files, run, downloads } = setup();
  store.syncLinked = async () => ({ written: [], conflicts: [] });
  await files.link({ name: 'Disk copy' });
  const p = await run('export ttf --only bold --propose');
  store.syncLinked = async () => { throw new Error('The folder was moved'); };
  const after = await run(`accept ${p.proposal}`).then(() => null, (e) => e);
  assert.deepEqual([after?.message, after?.stage, after?.exported, downloads.length], ['The folder was moved', 'sync', 'StemmaTest-Bold.ttf', 1]);
  store.exportFile = async () => { throw new Error('v places itself'); };
  const before = await run(`accept ${p.proposal}`).then(() => null, (e) => e);
  assert.ok(before);
  assert.deepEqual([before.exported, downloads.length], [undefined, 1]);
});

// ---------------------------------------------------------------- checkpoints

const fullGlyphs = (font) => JSON.stringify(Object.entries(font.glyphs).map(([n, g]) => [n, g.id, g.unicodes, Object.fromEntries(Object.entries(g.layers).map(([m, l]) => [m, { w: l.width, paths: l.paths, t: l.treatments ?? null }]))]));

test('checkpoint, edit, restore: every glyph comes back exactly, as one undo step', async () => {
  const { session, run, rootFS } = setup();
  // An off-grid coordinate: rounding on commit must not touch a restore.
  session.state.font = { ...session.font, settings: { ...session.font.settings, font: { ...session.font.settings.font, rounding: { enabled: false, grid: 1 } } } };
  await run('edit moveNodes ids=n2 dx=0.25 dy=0 -- Off grid');
  session.state.font = { ...session.font, settings: { ...session.font.settings, font: { ...session.font.settings.font, rounding: { enabled: true, grid: 1 } } } };
  const c = await run('checkpoint "before changes" -- Safe point');
  assert.equal(c.checkpoint, 'before changes');
  const at = fullGlyphs(session.font);
  const objects = [...rootFS.files.keys()].filter((p) => /\/objects\/[0-9a-f]{2}\/[0-9a-f]{62}\.glif$/.test(p));
  assert.equal(objects.length, 6, 'three glyphs in two masters');

  await run('edit moveNodes ids=n2 dx=40 dy=0 -- Wider');
  await run('edit renameGlyph glyph=o to=o.alt');
  await run('edit deleteGlyph glyph=v');
  await run('edit createGlyph char=K -- New K');
  assert.notEqual(fullGlyphs(session.font), at);
  ensureGlyphIds(session.font); // the restore's safety checkpoint gives K its id
  const changed = fullGlyphs(session.font);

  const r = await run('restore "before changes"');
  assert.equal(r.applied, true);
  assert.deepEqual(r.changed.sort(), ['n', 'o']);
  assert.deepEqual(r.created, ['v']);
  assert.deepEqual(r.deleted, ['K']);
  assert.deepEqual(r.renamed, { 'o.alt': 'o' });
  assert.equal(r.safety, 'Before restore before changes');
  assert.equal(fullGlyphs(session.font), at, 'glyphs, ids, order and off-grid points as they were');
  assert.ok(session.font.glyphs.n.layers[session.state.master].paths[0].points.some((pt) => pt.x % 1 !== 0), 'the off-grid point is still off grid');

  await run('undo');
  assert.equal(fullGlyphs(session.font), changed, 'undo gives back the font before the restore');

  // A second checkpoint of unchanged glyphs adds no objects.
  await run('redo');
  await run('checkpoint again');
  const after = [...rootFS.files.keys()].filter((p) => p.includes('/objects/'));
  assert.ok(after.length < objects.length + 12);
  const list = await run('checkpoints');
  assert.deepEqual(list.map((x) => x.name), ['before changes', 'Before restore before changes', 'again']);
  const same = await run('restore again');
  assert.equal(same.unchanged, true);
  await assert.rejects(run('restore nothing'), /no checkpoint "nothing"/);
});

test('a restore that changes only the glyph order puts it back, as one undo step that is saved', async () => {
  const { session, run } = setup();
  const order = () => Object.keys(session.font.glyphs);
  await run('checkpoint base');
  await run(`edit restoreGlyphs glyphs={} order=["v","o","n"] -- Sort`);
  await run('checkpoint sorted');
  await run('restore base');
  assert.deepEqual(order(), ['n', 'o', 'v']);
  assert.equal((await run('restore base')).unchanged, true);
  await run('undo');
  assert.deepEqual(order(), ['v', 'o', 'n']);
  await run('redo');
  await run('save');
  const before = session.font;
  await run(`open "${(await run('projects'))[0].name}" --discard`);
  assert.notEqual(session.font, before);
  assert.deepEqual(order(), ['n', 'o', 'v'], 'reopened');
});

test('a restore the agent sends again after a stop takes no second safety checkpoint; any other restore takes its own', async () => {
  const { session, run } = setup();
  await run('checkpoint base');
  await run('edit setWidth width=690 -- Wide');
  await run('checkpoint other');
  session.unseen.begin();
  await run('edit setWidth width=700 -- Wider');
  const restore = (/** @type {string} */ name) => session.asCaller('agent', () => run(`restore ${name}`), { turn: 1 });
  /** The safety checkpoints so far. */
  const safety = async () => (await run('checkpoints')).map((/** @type {any} */ x) => x.name).filter((/** @type {string} */ n) => n.startsWith('Before')).map((/** @type {string} */ n) => n.slice('Before restore '.length));
  await assert.rejects(restore('other'), /Not run, and the font was not changed/);
  await assert.rejects(restore('base'), /Not run, and the font was not changed/);
  assert.deepEqual(await safety(), ['other', 'base'], 'each is named for its own restore');
  session.unseen.tell(); // the stops' results went out
  const r = await restore('base');
  assert.deepEqual([r.applied, r.safety], [true, 'Before restore base']);
  assert.deepEqual(await safety(), ['other', 'base'], 'the same restore, sent again');
  await run('undo');
  await run('restore base');
  assert.deepEqual(await safety(), ['other', 'base', 'base'], 'a later restore is another act');
});

test('an edit that lands while the safety checkpoint is saved is in the one the restore sent again takes', async () => {
  const { session, store, run } = setup();
  await run('checkpoint base');
  await run('edit setWidth width=690 -- Wide');
  session.unseen.begin();
  const save = store.save;
  store.save = async (/** @type {any[]} */ ...args) => {
    store.save = save;
    await run('edit setWidth width=700 -- During the save');
    return save.apply(store, args);
  };
  const restore = () => session.asCaller('agent', () => run('restore base'), { turn: 1 });
  await assert.rejects(restore(), /Not run, and the font was not changed/);
  session.unseen.tell();
  assert.equal((await restore()).applied, true);
  const last = (await run('checkpoints')).filter((/** @type {any} */ c) => c.name === 'Before restore base').at(-1);
  await run(`restore ${last.id}`);
  assert.equal(session.font.glyphs.n.layers['m-light'].width, 700);
});

test('restore over the agent\'s review threshold is a proposal', async () => {
  const { session, run } = setup();
  await run('checkpoint base');
  for (let i = 0; i < 21; i++) await run(`edit createGlyph glyph=g${i} unicodes=${(0xE000 + i).toString(16)}`);
  const r = await session.asAgent(() => run('restore base'));
  assert.ok(r.proposal, 'deleting 21 glyphs waits for review');
  assert.equal(Object.keys(session.font.glyphs).length, 24);
  await run(`accept ${r.proposal}`);
  assert.deepEqual(Object.keys(session.font.glyphs), ['n', 'o', 'v']);
  // The agent's call holds its caller only while it starts; restore takes it before the store's reads,
  // so its edit is still the agent's once those reads are done (issue #300).
  await run('checkpoint three');
  for (let i = 0; i < 21; i++) await run(`edit createGlyph glyph=h${i} unicodes=${(0xE100 + i).toString(16)}`);
  const held = await session.asCaller('agent', () => session.tools.project({ action: 'restore', name: 'three' }));
  assert.ok(held.proposal, 'the agent\'s restore is judged as the agent\'s after its waits');
});

// ---------------------------------------------------------------- saved proposals

test('an open proposal is saved, reopened from its steps and accepted to the same font', async () => {
  const rootFS = createMemoryFS();
  const a = setup({ rootFS });
  const p = await a.run('propose moveNodes ids=n2 dx=12 dy=0 -- Widen the stem');
  await a.run('propose moveNodes ids=n4 dx=-3 dy=0 -- Other');
  await a.run('save');
  const files = [...rootFS.files.keys()].filter((x) => x.includes('/proposals/'));
  assert.equal(files.length, 2);
  // The expected result: accept it in the first session.
  a.session.tools.commit(p.proposal);
  const expected = geometry(a.session.font);

  const b = setup({ rootFS });
  const o = await b.run(`open ${(await b.run('projects'))[0].id}`);
  assert.equal(o.proposals.length, 2);
  assert.equal(o.proposals[0].why, 'Widen the stem');
  await b.run(`accept ${o.proposals[0].proposal}`);
  assert.equal(geometry(b.session.font), expected);
  await b.run(`reject ${o.proposals[1].proposal}`);
  await b.run('save');
  assert.equal([...rootFS.files.keys()].filter((x) => x.includes('/proposals/')).length, 0, 'closed proposals leave the folder');
});

test('a reopened proposal says when its glyph changed since; one that no longer applies is reported and kept', async () => {
  const rootFS = createMemoryFS();
  const a = setup({ rootFS });
  await a.run('propose moveNodes ids=n2 dx=12 dy=0 -- Widen');
  await a.run('edit createGlyph char=K');
  // K needs a point to move: a move that names a point the glyph does not have is refused.
  await a.run('edit addPath points=[[0,0],[100,0],[100,100]] --glyph K');
  await a.run('propose moveNodes ids=n2 dx=5 dy=0 --glyph K -- On K');
  await a.run('save');
  // Elsewhere, n changes and K is deleted, without the proposals.
  const id = (await a.run('projects'))[0].id;
  const c = setup({ rootFS });
  await c.files.open({ project: id });
  for (const pid of [...c.session.state.proposals.keys()]) c.session.tools.commit(pid, { reject: true });
  // Save with the store directly, so the proposal files stay as they were.
  c.session.tools.edit([{ op: 'moveNodes', args: { ids: ['n4'], dx: 0, dy: 3 } }], { glyph: 'n' });
  c.session.tools.edit([{ op: 'deleteGlyph', args: { glyph: 'K' } }]);
  await c.store.save({ font: c.session.font });

  const b = setup({ rootFS });
  const o = await b.files.open({ project: id });
  // Each is opened on the glyphs it was made on (#975), so the one on K is there to look at, and goes stale when it is accepted.
  assert.deepEqual(o.proposals.map((p) => [p.why, p.changedSince]), [['Widen', ['n']], ['On K', ['K']]]);
  const was = b.session.font;
  assert.deepEqual([(await b.run(`accept ${o.proposals[1].proposal}`)).stale, b.session.font === was], [['K'], true]);
  assert.deepEqual(o.problems.filter((p) => /no longer applies/.test(p.problem)), []);
  // One whose operation Stemma does not have cannot be opened, and its file stays.
  const file = [...rootFS.files.keys()].find((x) => x.includes('/proposals/')) ?? '';
  rootFS.files.set(file, new TextEncoder().encode(textAt(rootFS, '.json', '/proposals/').replaceAll('"moveNodes"', '"noSuchOperation"')));
  const d = setup({ rootFS });
  assert.ok((await d.files.open({ project: id })).problems.some((p) => /no longer applies/.test(p.problem)));
  await d.files.save();
  assert.equal([...rootFS.files.keys()].filter((x) => x.includes('/proposals/')).length, 2, 'the broken one stays on disk');
});

// #57: an export proposal builds exactly what was reviewed, or nothing.
const weightOf = (bytes) => {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = v.getUint16(4);
  for (let i = 0; i < n; i++) {
    const r = 12 + i * 16;
    if (String.fromCharCode(...bytes.subarray(r, r + 4)) === 'OS/2') return v.getUint16(v.getUint32(r + 8) + 4);
  }
  return null;
};
const boldInstance = (stylename, extra = '') => `<instance stylename="${stylename}"${extra}><location><dimension name="wght" xvalue="400"/></location></instance>`;

test('export: a style name two fonts share is refused with their ids, and either can be chosen by id', async () => {
  const { session, run, downloads } = setup();
  session.font.designspace = { extra: [`<instances>${boldInstance('Bold')}</instances>`] };
  await assert.rejects(run('export ttf --only Bold'), (e) => /"Bold" names 2 fonts: m-bold \(master Bold, wght 700\); instance:Bold \(instance Bold, wght 400\)/.test(e.message));
  await assert.rejects(run('export ttf --only bold --propose'), /names 2 fonts/);
  // Every font at once: the master and the instance would both be StemmaTest-Bold.ttf, so the instance is
  // built, as fontmake -i and Glyphs do, even though it sits elsewhere (wght 400, the master 700).
  const all = await run('export ttf --propose');
  const built = await run(`accept ${all.proposal}`);
  assert.deepEqual(all.fonts, ['Light', 'Bold'], 'one Bold, not two');
  assert.equal(built.fonts.length, 2);
  const tree = await unzipTree(downloads.at(-1).bytes);
  const bold = [...tree].filter(([n]) => n.endsWith('StemmaTest-Bold.ttf'));
  assert.equal(bold.length, 1);
  assert.equal(weightOf(bold[0][1]), 400, 'the instance is the font built');
  for (const [id, weight] of [['m-bold', 700], ['instance:Bold', 400]]) {
    const p = await run(`export ttf --only ${id} --propose`);
    assert.deepEqual(p.fonts, ['Bold']);
    await run(`accept ${p.proposal}`);
    assert.equal(weightOf(downloads.at(-1).bytes), weight, `${id} is the font built`);
  }
});

test('export: distinct names build every font, and the zip holds exactly the planned files', async () => {
  const { session, run, downloads } = setup();
  session.font.designspace = { extra: [`<instances>${boldInstance('Book')}</instances>`] };
  const p = await run('export ttf --propose');
  assert.deepEqual(p.fonts, ['Light', 'Bold', 'Book']);
  const a = await run(`accept ${p.proposal}`);
  const tree = await unzipTree(downloads[0].bytes);
  assert.deepEqual([...tree.keys()].map((n) => n.split('/').pop()).sort(), [...a.fonts].sort());
  const weights = Object.fromEntries([...tree].map(([n, b]) => [n.split('/').pop(), weightOf(b)]));
  assert.equal(weights['StemmaTest-Bold.ttf'], 700);
  assert.equal(weights['StemmaTest-Book.ttf'], 400);
});

test('export: names that differ only in case clash', async () => {
  const { session, run, downloads } = setup();
  session.font.designspace = { extra: [`<instances>${boldInstance('Book', ' postscriptfontname="StemmaTest-Book"')}${boldInstance('Text', ' postscriptfontname="StemmaTest-BOOK"')}</instances>`] };
  const p = await run('export otf --propose');
  await assert.rejects(run(`accept ${p.proposal}`), /instance:Book and instance:Text would both be written as StemmaTest-Book\.otf/);
  assert.equal(downloads.length, 0, 'nothing is downloaded');
  assert.ok(session.state.exports.has(p.proposal), 'the proposal stays open after a refused build');
});

test('export: a proposal is refused after the font changes, and stays open when the write fails', async () => {
  const { session, run, downloads } = setup();
  const p = await run('export ttf --only Light --propose');
  session.tools.edit([{ op: 'nudge', args: { ids: ['n/Light/p1/n2'], dx: 25, dy: 0 } }], { why: 'Move n2' });
  await assert.rejects(run(`accept ${p.proposal}`), /stale: the outlines changed since it was proposed/);
  assert.equal(downloads.length, 0, 'nothing written');
  assert.ok(session.state.exports.has(p.proposal));
  assert.equal(session.font.glyphs.n.layers['m-light'].paths[0].points.find((pt) => pt.id === 'n2').x > 0, true, 'the edit stays');
  await run(`reject ${p.proposal}`);
  // A fresh proposal; the first write fails, the proposal stays, and one retry writes once.
  const q = await run('export ttf --only Light --propose');
  let fail = true;
  const realDownload = downloads.push.bind(downloads);
  downloads.push = (x) => { if (fail) { fail = false; throw new Error('disk full'); } return realDownload(x); };
  await assert.rejects(run(`accept ${q.proposal}`), /disk full/);
  assert.ok(session.state.exports.has(q.proposal), 'kept for a retry');
  const r = await run(`accept ${q.proposal}`);
  assert.equal(r.exported, 'StemmaTest-Light.ttf', 'a unique Light request is one unzipped file');
  assert.equal(downloads.length, 1);
  assert.ok(!session.state.exports.has(q.proposal));
});

test('opening a project reads each master\'s features.fea, and the pane follows the default master', async () => {
  const { feaCaltPath } = await import('../src/ui/panels/alternates.js');
  const rootFS = createMemoryFS();
  const a = setup({ rootFS });
  await a.run('save');
  assert.equal(a.session.state.featureCode, null, 'a font never opened from a project has none');
  const reopen = async () => { const b = setup({ rootFS }); await b.run(`open ${(await b.run('projects'))[0].id}`); return b; };
  const font = (await reopen()).session.state.font;
  const def = font.masters.find((m) => m.id === font.defaultMaster) ?? font.masters[0];
  const other = font.masters.find((m) => m !== def);
  assert.ok(other, 'the sample font has two masters');
  const feaOf = (m) => [...rootFS.files.keys()].find((k) => k.includes(`/${m.ufo.dir}/fontinfo.plist`)).replace(/fontinfo\.plist$/, 'features.fea');

  // calt in a master export does not read: listed, but no warning.
  await rootFS.write(feaOf(other), 'feature calt {\n  sub n by o;\n} calt;\n');
  let b = await reopen();
  assert.equal(b.session.state.featureCode.length, 1);
  assert.equal(feaCaltPath(b.session.state.font, b.session.state.featureCode), null);
  // Making that master the default makes it the file export reads, with no reopen.
  await b.run(`edit setDefaultMaster master=${other.name} -- test`);
  assert.match(feaCaltPath(b.session.state.font, b.session.state.featureCode) ?? '', new RegExp(`${other.ufo.dir}/features\\.fea$`));

  // In the default master: warned. A commented-out block and another feature do not count.
  await rootFS.write(feaOf(def), 'feature calt {\n  sub n by o;\n} calt;\n');
  b = await reopen();
  assert.match(feaCaltPath(b.session.state.font, b.session.state.featureCode) ?? '', new RegExp(`${def.ufo.dir}/features\\.fea$`));
  await rootFS.write(feaOf(def), '# feature calt { } calt;\nfeature liga { sub f i by f_i; } liga;\n');
  b = await reopen();
  assert.equal(feaCaltPath(b.session.state.font, b.session.state.featureCode), null);
  assert.equal(b.session.state.featureCode.find((f) => f.ufo === def.ufo.dir).definesCalt, false);
});

// ---------------------------------------------------------------- project fields (issue #60)

const textAt = (fs, suffix, within = '') => new TextDecoder().decode(fs.files.get([...fs.files.keys()].find((p) => p.endsWith(suffix) && p.includes(within))));

test('history and checkpoints keep reasons, with paths cut to the file name; names and the undo label stay whole', async () => {
  const { session, run, rootFS } = setup();
  await run('edit moveNodes ids=n2 dx=10 dy=0 -- Widen and/or match n/Light/n2, as in /Users/SECRETme/Work/Brief.pdf');
  await run('checkpoint v1/final -- Sent from ~/SECRETclients/Atlas/b.txt');
  const all = [...rootFS.files.keys()];
  const committed = all.filter((p) => /\/history\//.test(p));
  assert.equal(committed.filter((p) => /index\.jsonl$|\/sessions\/|\/checkpoints\/|\/scripts\//.test(p)).length, 4, committed.join('\n'));
  for (const p of committed) assert.ok(!new TextDecoder().decode(rootFS.files.get(p)).includes('SECRET'), p);
  const why = 'Widen and/or match n/Light/n2, as in Brief.pdf';
  assert.equal(JSON.parse(textAt(rootFS, 'history/index.jsonl')).why, why);
  const detail = all.find((p) => /\/history\/sessions\//.test(p));
  assert.equal(JSON.parse(new TextDecoder().decode(rootFS.files.get(detail))).why, why);
  assert.deepEqual((await run('checkpoints')).map((c) => [c.name, c.why]), [['v1/final', 'Sent from b.txt']]);
  assert.match(session.state.undoStack[0].label, /\/Users\/SECRETme\/Work\/Brief\.pdf$/, 'the label on screen is as it was written');
  assert.equal((await run('restore v1/final')).unchanged, true);
});

test('a family rename makes the project dirty, saves with a history line and reopens with no geometry change', async () => {
  const rootFS = createMemoryFS();
  const a = setup({ rootFS });
  await a.run('save');
  const geo = geometry(a.session.font);
  assert.equal(a.files.dirty(), false);
  const p = await a.run('propose setFamilyName familyName="Stemma Sans" -- Rename the family');
  await a.run(`reject ${p.proposal}`);
  assert.equal(a.files.dirty(), false, 'rejecting leaves nothing to save');
  await a.run('edit setFamilyName familyName="Stemma Sans" -- Rename the family');
  assert.equal(a.files.dirty(), true);
  await a.run('save');
  const line = JSON.parse(textAt(rootFS, 'history/index.jsonl').trim().split('\n').pop());
  assert.deepEqual(line.fields, ['familyName']);
  assert.equal(line.glyphs, 0);
  const b = setup({ rootFS });
  await b.files.open({ project: (await b.run('projects'))[0].id });
  assert.equal(b.session.font.familyName, 'Stemma Sans');
  assert.equal(geometry(b.session.font), geo);
});

test('a saved proposal reopened after its field changed elsewhere is stale, and accept refuses it', async () => {
  const rootFS = createMemoryFS();
  const a = setup({ rootFS });
  await a.run('propose setFamilyName familyName="Stemma Sans" -- Rename');
  await a.run('save');
  const rec = JSON.parse(textAt(rootFS, '.json', '/proposals/'));
  assert.equal(rec.version, 3);
  assert.deepEqual(rec.fields, ['familyName']);
  const id = (await a.run('projects'))[0].id;
  // Elsewhere, the family is renamed without the proposal.
  const c = setup({ rootFS });
  await c.files.open({ project: id });
  for (const pid of [...c.session.state.proposals.keys()]) c.session.tools.commit(pid, { reject: true });
  c.session.tools.edit([{ op: 'setFamilyName', args: { familyName: 'Other' } }]);
  await c.store.save({ font: c.session.font });

  const b = setup({ rootFS });
  const o = await b.files.open({ project: id });
  assert.deepEqual(o.proposals[0].changedSince, ['(familyName)']);
  await assert.rejects(b.run(`accept ${o.proposals[0].proposal}`), /stale: family name \(now "Other"\)/);
  assert.equal(b.session.font.familyName, 'Other');
  // Negative control: reopened where nothing changed, the same proposal accepts.
  const d = setup({ rootFS: createMemoryFS() });
  await d.run('propose setFamilyName familyName="X" -- Rename');
  await d.run('save');
  const e = setup({ rootFS: d.rootFS });
  const oe = await e.files.open({ project: (await e.run('projects'))[0].id });
  assert.equal(oe.proposals[0].changedSince, undefined);
  await e.run(`accept ${oe.proposals[0].proposal}`);
  assert.equal(e.session.font.familyName, 'X');
});

test('a checkpoint keeps the family name, metrics and kerning; restore brings them back as one undo step', async () => {
  const { session, run, rootFS } = setup();
  await run('checkpoint base');
  const cp = JSON.parse(textAt(rootFS, '.json', '/history/checkpoints/'));
  assert.equal(cp.version, 3);
  assert.deepEqual(cp.scope, ['glyphs', 'project']);
  const at = JSON.stringify([session.font.familyName, session.font.masters]);
  await run('edit setFamilyName familyName="Stemma Sans"');
  await run('edit setMaster master=Bold metrics.xHeight=520');
  await run('edit setKerningPair first=n second=o value=-30');
  await run('edit moveNodes ids=n2 dx=10 dy=0');
  const r = await run('restore base');
  assert.equal(r.applied, true);
  assert.equal(r.scope, 'glyphs and project');
  assert.ok(r.fields.some((f) => f.key === 'familyName'));
  assert.equal(JSON.stringify([session.font.familyName, session.font.masters]), at);
  await run('undo');
  assert.equal(session.font.familyName, 'Stemma Sans');
  assert.equal(session.font.masters[1].metrics.xHeight, 520);
  // A restore with only a field changed is not "unchanged".
  await run('redo');
  await run('edit setFamilyName familyName="Again"');
  const again = await run('restore base');
  assert.equal(again.unchanged, undefined);
  assert.equal(session.font.familyName, 'Stemma Test');
});

test('a glyph-only checkpoint restores glyphs, says so, and is refused after its master was deleted', async () => {
  const { session, run, rootFS } = setup();
  await run('checkpoint old');
  // Make it look like a checkpoint from before issue #60: no version, no project.
  const path = [...rootFS.files.keys()].find((k) => k.includes('/history/checkpoints/'));
  const old = JSON.parse(new TextDecoder().decode(rootFS.files.get(path)));
  delete old.version; delete old.scope; delete old.project;
  rootFS.files.set(path, new TextEncoder().encode(JSON.stringify(old)));
  assert.equal((await run('checkpoints'))[0].scope, 'glyphs only');
  await run('edit setFamilyName familyName="Stemma Sans"');
  await run('edit moveNodes ids=n2 dx=10 dy=0');
  const r = await run('restore old');
  assert.equal(r.scope, 'glyphs only');
  assert.ok(r.notes.some((n) => /holds glyphs only/.test(n)));
  assert.equal(session.font.familyName, 'Stemma Sans', 'the family name stays');
  await run('edit setDefaultMaster master=Light');
  await run('edit deleteMaster master=Bold');
  await assert.rejects(run('restore old'), (e) => e.code === 'master-set-changed' && /m-bold/.test(e.message));
});

test('derive set and clear are undo steps', async () => {
  const { session, run } = setup();
  const r = await run('derive set Light --angle 9');
  assert.ok(r.undoLabel);
  assert.equal(session.font.settings.font.derivedStyles['m-light'].angle, 9);
  await run('undo');
  assert.equal(session.font.settings.font.derivedStyles, undefined);
  await run('redo');
  await run('derive clear Light');
  assert.equal(session.font.settings.font.derivedStyles, undefined);
  await run('undo');
  assert.equal(session.font.settings.font.derivedStyles['m-light'].angle, 9);
});

test('a version 2 restore across a deleted master brings back the master, its layers and kerning, as one undo step', async () => {
  const { session, run } = setup();
  session.tools.edit([{ op: 'setKerningPair', args: { first: 'n', second: 'o', value: -30, masters: ['Bold'] } }]);
  await run('checkpoint both');
  const at = geometry(session.font);
  const masters = JSON.stringify(session.font.masters);
  await run('edit setDefaultMaster master=Light');
  await run('edit deleteMaster master=Bold');
  assert.equal(session.font.masters.length, 1);
  const r = await run('restore both');
  assert.equal(r.applied, true);
  assert.equal(JSON.stringify(session.font.masters), masters);
  assert.equal(geometry(session.font), at, 'every glyph has its Bold layer back');
  await run('undo');
  assert.deepEqual(session.font.masters.map((m) => m.name), ['Light']);
  await run('redo');
  assert.equal(geometry(session.font), at);
});

test('restoring only project fields touches no glyph, so a large font restores directly', async () => {
  const { session, run } = setup();
  for (let i = 0; i < 24; i++) await run(`edit createGlyph glyph=g${i} unicodes=${(0xE000 + i).toString(16)}`);
  await run('checkpoint many');
  await run('edit setFamilyName familyName=Other');
  const r = await run('restore many');
  assert.equal(r.applied, true, 'not a proposal: no glyph changes');
  assert.deepEqual(r.changed, []);
  assert.equal(session.font.familyName, 'Stemma Test');
  assert.deepEqual(Object.keys(session.state.undoStack.at(-1).glyphs), []);
});

test('the command line keeps a quoted value whole and a lone apostrophe as it is', async () => {
  const { session, run } = setup();
  await run("edit setFamilyName familyName=O'Neil -- O'Neil's family");
  assert.equal(session.font.familyName, "O'Neil");
  await run('edit setFamilyName familyName="Stemma Sans"');
  assert.equal(session.font.familyName, 'Stemma Sans');
  const c = await run("checkpoint Kim's first");
  assert.equal(c.checkpoint, "Kim's first");
  await run('edit addStroke points=[[0,0],[0,100]] width={"Light":40,"Bold":40}');
});

test('a deleted master restored from a checkpoint keeps its features.fea, and its lib and font info come back as they were', async () => {
  const rootFS = createMemoryFS();
  const a = setup({ rootFS });
  await a.run('save');
  const dir = [...rootFS.files.keys()].find((k) => k.endsWith('/fontinfo.plist') && k.includes('Bold')).replace(/fontinfo\.plist$/, '');
  await rootFS.write(dir + 'features.fea', 'feature kern { pos n o -5; } kern;\n');
  const files = () => Object.fromEntries([...rootFS.files.keys()].filter((k) => k.startsWith(dir)).map((k) => [k.slice(dir.length), new TextDecoder().decode(rootFS.files.get(k))]));
  await a.run('checkpoint both');
  const before = files();
  await a.run('edit setDefaultMaster master=Light');
  await a.run('edit deleteMaster master=Bold');
  await a.run('save');
  // A new session, so nothing comes back through undo: only the checkpoint knows Bold.
  const b = setup({ rootFS });
  await b.files.open({ project: (await b.run('projects'))[0].id });
  assert.deepEqual(b.session.font.masters.map((m) => m.name), ['Light']);
  await b.run('restore both');
  await b.run('save');
  assert.deepEqual(files(), before, 'features.fea, lib.plist, fontinfo.plist and every glyph file as at the checkpoint');
  const c = setup({ rootFS });
  await c.files.open({ project: (await c.run('projects'))[0].id });
  assert.deepEqual(c.session.font.masters.map((m) => m.name), ['Light', 'Bold']);
  assert.ok(Object.values(c.session.font.glyphs).every((g) => g.layers['m-bold']), 'every glyph has its Bold layer');
});

// ---------------------------------------------------------------- New family (#78)

test('new: a family with one named master, its units per em and an empty encoded A-Z; refused over unsaved work, which then stays; saves and reopens', async () => {
  const { session, run, files } = setup();
  await run('edit moveNodes ids=n2 dx=10 dy=0 -- unsaved work');
  const before = geometry(session.font);
  await assert.rejects(run('new "Brisa" --master Book --upm 2048'), /unsaved changes/);
  assert.equal(session.font.familyName, 'Stemma Test');
  assert.equal(geometry(session.font), before, 'a refused new family leaves the work as it was');
  assert.equal(session.state.undoStack.length, 1);
  const r = await run('new "Brisa" --master Book --upm 2048 --discard');
  assert.equal(r.opened, 'Brisa');
  assert.equal(r.created, 26);
  assert.deepEqual(r.masters, ['Book']);
  assert.equal(session.font.unitsPerEm, 2048);
  assert.equal(session.font.masters[0].metrics.capHeight, 1434, 'metrics in proportion to the em');
  assert.deepEqual(Object.keys(session.font.glyphs), [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']);
  assert.deepEqual(session.font.glyphs.Q.unicodes, [0x51]);
  assert.ok(Object.values(session.font.glyphs).every((g) => g.layers[session.font.masters[0].id].paths.length === 0));
  assert.equal(session.state.undoStack.length, 0);
  assert.equal(files.dirty(), true, 'a new family is unsaved until its first save');
  // Running the set again in the open family creates none.
  const again = session.tools.edit([{ op: 'createGlyphs', args: { chars: 'A-Z' } }], { why: 'again' });
  assert.deepEqual(again.glyphs ?? [], []);
  const saved = await run('save');
  assert.match(saved.saved, /\.stemma$/);
  await run('new "Other" --chars a-c');
  assert.deepEqual(Object.keys(session.font.glyphs), ['a', 'b', 'c']);
  await assert.rejects(run('open Brisa'), /unsaved changes/, 'the unsaved Other is guarded too');
  const back = await run('open Brisa --discard');
  assert.equal(back.opened, 'Brisa');
  assert.equal(Object.keys(session.font.glyphs).length, 26);
  assert.deepEqual(session.font.glyphs.A.unicodes, [0x41]);
  assert.equal(session.font.unitsPerEm, 2048);
});

test('new: refuses a missing name, a bad units per em and an empty set, leaving the family open', async () => {
  const { session, run } = setup();
  await assert.rejects(run('new'), /give the family a name/);
  await assert.rejects(run('new "X" --upm 12.5'), /whole number/);
  await assert.rejects(run('new "X" --chars ""'), /give the characters/);
  await assert.rejects(run('new "X" --chars Z-A'), /runs backwards/);
  assert.equal(session.font.familyName, 'Stemma Test');
});

test('new: an unsaved new family counts as unsaved work, and its first save is a new project beside the old one', async () => {
  const { session, run, files } = setup();
  await run('save');
  await run('new "Brisa"');
  assert.equal(files.dirty(), true, 'nothing of it is on disk yet');
  await assert.rejects(run('open "Stemma Test"'), /unsaved changes/);
  assert.equal(session.font.familyName, 'Brisa');
  await run('save');
  assert.equal(files.dirty(), false);
  const list = await run('projects');
  assert.deepEqual(list.map((p) => p.name).sort(), ['Brisa', 'Stemma Test']);
  await run('open "Stemma Test"');
  assert.equal(Object.keys(session.font.glyphs).length, 3, 'the old project is as it was');
  await assert.rejects(run('new "X" --master A/B --discard'), /can't hold "\/"/);
  await assert.rejects(run('new "X" --mastr Bold'), /unknown option --mastr/);
});

test('a .glyphs export with a treatment whose target is gone is refused on accept, and --omit-skipped names it', async () => {
  const { session, run, downloads } = setup();
  for (const l of Object.values(session.font.glyphs.n.layers)) l.treatments = [{ id: 't9', type: 'inkTrap', target: { node: 'n999' }, params: { depth: 20, aperture: 16 } }];
  await run('save');
  const p = await run('export glyphspackage --propose');
  await assert.rejects(run(`accept ${p.proposal}`), /export glyphspackage: 2 live treatments cannot be drawn because the target is gone: n t9 at n999 in Light.*--omit-skipped/);
  assert.equal(downloads.length, 0, 'nothing is written');
  const o = await run('export glyphs --omit-skipped --propose');
  const a = await run(`accept ${o.proposal}`);
  assert.equal(downloads.length, 1);
  assert.ok(JSON.stringify(a).includes('Omitted live treatment (its target is gone): n t9 at n999 in Bold'), JSON.stringify(a));
});

// #88: save --as makes a separate project copy; the original is never relinked or rewritten.
test('save --as copies the project under a new family and keeps the original byte for byte; a failed copy changes nothing', async () => {
  const { session, run, rootFS, store } = setup();
  const original = session.font.familyName;
  await run('edit moveNodes ids=n2 dx=10 dy=0 -- Widen the stem');
  const saved = await run('save');
  const filesOf = (id) => new Map([...rootFS.files].filter(([p]) => p.includes(`/${id}/`)).map(([p, d]) => [p.slice(p.indexOf(`/${id}/`) + id.length + 2), Buffer.from(d).toString('base64')]));
  const originalFiles = filesOf(saved.projectId);
  assert.ok(originalFiles.size > 0);
  await run('edit moveNodes ids=n2 dx=5 dy=0 -- Unsaved before the copy');
  const unsaved = session.font.glyphs.n.layers['m-light'].paths[0].points.find((q) => q.id === 'n2').x;
  const undoBefore = session.tools.history().undo;
  // Settings that would turn a family rename into a proposal do not reach the copy's own rename.
  session.font.settings.agent.alwaysPropose.push('setFamilyName');

  // A failed copy, at either step: the session is untouched and no half-made copy is listed.
  for (const [method, fail] of [['save', async () => { throw new Error('disk full'); }], ['copy', async () => { throw new Error('quota'); }]]) {
    const real = store[method];
    store[method] = fail;
    await assert.rejects(run('save --as "Stemma Height"'), method === 'save' ? /disk full/ : /quota/);
    store[method] = real;
    assert.equal(session.font.familyName, original);
    assert.equal(session.font.project.manifest.id, saved.projectId, 'still linked to the original');
    assert.deepEqual(session.tools.history().undo, undoBefore, 'the undo history is as it was');
    assert.equal((await run('projects')).length, 1, 'the half-made copy is gone');
  }

  const r = await run('save --as "Stemma Height"');
  assert.notEqual(r.projectId, saved.projectId);
  assert.equal(r.copiedFrom, saved.projectId);
  assert.equal(r.saved, 'StemmaHeight.stemma', 'its own folder');
  assert.equal(session.font.familyName, 'Stemma Height', 'renamed, not proposed');
  assert.equal(session.font.project.manifest.id, r.projectId, 'the copy is what is open');
  assert.equal(session.font.project.manifest.copiedFrom.id, saved.projectId);
  assert.deepEqual(session.tools.history().undo, [], 'the copy opens with a fresh history');
  assert.equal(session.font.glyphs.n.layers['m-light'].paths[0].points.find((q) => q.id === 'n2').x, unsaved, 'the unsaved move went to the copy');
  const list = await run('projects');
  assert.deepEqual(list.map((p) => [p.name, p.current]).sort(), [[original, false], ['Stemma Height', true]].sort());
  assert.deepEqual(filesOf(saved.projectId), originalFiles, 'the original is untouched, byte for byte');
  // One set of sources in the copy, under the original's file names, with the new family inside.
  const copyFiles = [...filesOf(r.projectId).keys()];
  const designspaces = copyFiles.filter((p) => p.endsWith('.designspace'));
  assert.equal(designspaces.length, 1, designspaces.join(', '));
  const ufos = new Set(copyFiles.map((p) => p.match(/[^/]+\.ufo(?=\/)/)?.[0]).filter(Boolean));
  assert.equal(ufos.size, session.font.masters.length, [...ufos].join(', '));
  assert.ok(!copyFiles.some((p) => /^StemmaHeight\.stemma\/(history\/checkpoints|objects|proposals)\//.test(p) || p.endsWith('proof/builds.json')));
  const ds = Buffer.from(filesOf(r.projectId).get(designspaces[0]), 'base64').toString();
  assert.ok(!ds.includes(`familyname="${original}"`), 'no instance keeps the old family');
  // Later saves go to the copy.
  await run('edit moveNodes ids=n2 dx=1 dy=0 -- After the copy');
  await run('save');
  assert.deepEqual(filesOf(saved.projectId), originalFiles);
  await assert.rejects(run(`save --as "${original}"`), /already saved here/);
  await assert.rejects(run(`save --as "${'Stemma Height'}" --discard`), /not an option/);
  await assert.rejects(run('save extra'), /takes no arguments/);
  // The model tool's copy action is the same command.
  const tools = createModelTools(registry);
  assert.equal(tools.cliLine('project', { action: 'copy', name: 'Stemma Tall' }), 'save --as "Stemma Tall"');
  const viaTool = JSON.parse((await tools.dispatch(session, 'project', { action: 'copy', name: 'Stemma Tall' })).content);
  assert.equal(viaTool.familyName, 'Stemma Tall');
  assert.equal((await run('projects')).length, 3);
});

test('save --as: sources kept beside the .stemma folder land beside the copy, unmodelled files included', async () => {
  const { run, rootFS, store } = setup();
  const { projectId: id } = await run('save');
  const pre = `projects/${id}/`;
  // Move the saved project to Pick/A.stemma with its sources in Pick/src, as a picked folder can be.
  const entries = [...rootFS.files].filter(([p]) => p.startsWith(pre));
  for (const [p] of entries) rootFS.files.delete(p);
  for (const [p, d] of entries) {
    const rel = p.slice(pre.length);
    if (rel.endsWith('.stemma/stemma.json')) {
      const m = JSON.parse(Buffer.from(d).toString());
      m.sources.designspace = `../src/${m.sources.designspace.split('/').pop()}`;
      rootFS.files.set(`${pre}Pick/A.stemma/stemma.json`, new TextEncoder().encode(JSON.stringify(m)));
    } else rootFS.files.set(pre + rel.replace(/^[^/]+\.stemma\/sources\//, 'Pick/src/').replace(/^[^/]+\.stemma\//, 'Pick/A.stemma/'), d);
  }
  rootFS.files.set(`${pre}Pick/src/StemmaTest-Light.ufo/features.fea`, new TextEncoder().encode('# fea\n'));
  const c = await store.copy({ projectId: id, familyName: 'Out Height' });
  const paths = [...rootFS.files.keys()].filter((p) => p.startsWith(`projects/${c.projectId}/`)).map((p) => p.slice(`projects/${c.projectId}/`.length));
  assert.ok(paths.includes('src/StemmaTest-Light.ufo/features.fea'), 'the unmodelled file sits where the manifest points');
  assert.ok(paths.includes('OutHeight.stemma/stemma.json'));
  assert.ok(!paths.some((p) => /^OutHeight\.stemma\/(StemmaTest|src)/.test(p)), 'nothing is mangled into the project folder');
  const loaded = await store.load({ projectId: c.projectId });
  assert.deepEqual([Object.keys(loaded.font.glyphs).length, loaded.report.problems], [3, []]);
});

test('every file act, from the CLI, the model tool or the File menu, goes through one session method (S4)', async () => {
  const session = createSession({ font: createSampleFont() });
  /** @type {string[]} */
  const served = [];
  // A files service that only says which of its methods ran.
  session.files = new Proxy({}, { get: (_, k) => (typeof k === 'string' && k !== 'then' ? (/** @type {any} */ a) => { served.push(`${k}${a?.propose ? ' propose' : ''}`); return { ok: k }; } : undefined) });
  /** @type {{ action: string, by: string }[]} */
  const calls = [];
  const one = session.tools.project;
  session.tools.project = (req, who) => { calls.push({ action: req.action, by: who?.by ?? 'agent' }); return one(req, who); };
  session.state.exports.set('$p9', { id: '$p9' });
  const cli = [
    ['save', 'save', 'save'], ['save --as "Brisa Copy"', 'copy', 'saveAs'], ['projects', 'list', 'list'],
    ['open Atlas', 'open', 'open'], ['open Atlas --discard', 'open', 'open'], ['new Brisa', 'new', 'newFamily'],
    ['delete Atlas', 'delete', 'remove'], ['storage', 'storage', 'storage'], ['storage free', 'free', 'freeStorage'],
    ['checkpoint before -- why', 'checkpoint', 'checkpoint'], ['checkpoints', 'checkpoints', 'checkpoints'], ['restore before', 'restore', 'restore'],
    ['export otf', 'export', 'export'], ['export zip --propose', 'export', 'export propose'], ['accept $p9', 'accept', 'accept'],
    ['project save', 'save', 'save'],
  ];
  for (const [line, action, method] of cli) {
    calls.length = 0; served.length = 0;
    await runCommand(session, line, { record: false });
    assert.deepEqual(calls, [{ action, by: 'person' }], `${line} runs tools.project once, as the person`);
    assert.deepEqual(served, [method], `${line} reaches files.${method}`);
  }
  // The model tool is the same method, as the agent: its export is a proposal, and the person's steps are refused.
  const tools = createModelTools(registry);
  calls.length = 0; served.length = 0;
  await tools.dispatch(session, 'project', { action: 'export', format: 'otf' });
  assert.deepEqual(calls, [{ action: 'export', by: 'agent' }]);
  assert.deepEqual(served, ['export propose']);
  for (const req of [{ action: 'delete', project: 'Atlas' }, { action: 'free' }, { action: 'accept', id: '$p9' }, { action: 'new', name: 'X', discard: true }]) {
    await assert.rejects(one(req), /person/, `the agent cannot ${req.action}`);
  }
  // The model's empty fields mean "the default", as before S4 (review of #263).
  let asked = null;
  session.files = { newFamily: (/** @type {any} */ a) => { asked = a; return { ok: true }; } };
  await one({ action: 'new', name: 'Brisa', chars: '', master: '', unitsPerEm: 0 });
  assert.deepEqual(asked, { familyName: 'Brisa' });
});

test('image export draws what the Grid shows: the glyph in view in the layer in view, live treatments and components drawn in', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const L = s.font.masters[0].id;
  s.tools.edit([{ op: 'attachTreatment', args: { type: 'inkTrap', target: { node: 'n19' }, params: { depth: 20 } } }], { why: 'a live ink trap' });
  s.tools.edit([{ op: 'createGlyph', args: { glyph: 'oo' } }, { op: 'addComponent', args: { base: 'o' } }], { why: 'o placed' });
  const nodes = (layer) => layer.paths.reduce((k, p) => k + p.points.length, 0);
  const raw = s.font.glyphs.n.layers[L];
  const drawn = glyphDrawings(s.font, ['n', 'oo', 'missing'], { target: L, glyph: 'n', live: s.live });
  assert.deepEqual(drawn.map((d) => d.name), ['n', 'oo'], 'a glyph with no drawing is left out');
  assert.ok(nodes(drawn[0].layer) > nodes(raw), 'the ink trap is drawn in');
  assert.equal(drawn[0].layer.paths[0].id, raw.paths[0].id);
  assert.equal(s.font.glyphs.oo.layers[L].paths.length, 0, 'oo has no outline of its own');
  assert.equal(drawn[1].layer.paths.length, s.font.glyphs.o.layers[L].paths.length, 'the placed o is drawn in');
  assert.equal(nodes(drawn[1].layer), nodes(s.font.glyphs.o.layers[L]));
  // With an intermediate layer in view, the glyph in view shows it and the others their master (#251).
  const a = { paths: [], width: 1 }, b = { paths: [], width: 2 }, g = { name: 'x', layers: { L: a }, intermediates: { i1: b } };
  assert.deepEqual(layerShown(g, 'L~i1', true), { target: 'L~i1', layer: b });
  assert.deepEqual(layerShown(g, 'L~i1', false), { target: 'L', layer: a });
  assert.deepEqual(layerShown({ name: 'y', layers: { L: a } }, 'L~i1', true), { target: 'L', layer: a }, 'no drawing there: its master');
  assert.equal(layerShown({ name: 'z', layers: {} }, 'L', true), null);
});

test('image export: one glyph is one SVG; several are a zip of one SVG each, named so A and a do not collide', async () => {
  const font = createSampleFont();
  const m = font.masters[0];
  const n = font.glyphs.n.layers[m.id];
  const one = await glyphImagesFile([{ name: 'n', layer: n }], { metrics: m.metrics });
  assert.equal(one?.fileName, 'n.svg');
  assert.equal(one?.count, 1);
  const svg = new TextDecoder().decode(one?.bytes);
  // The advance plus 50 each side across, ascender to descender plus 50 above and below; drawn at half size.
  const { ascender: asc, descender: desc } = m.metrics;
  assert.ok(svg.startsWith(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="-50 ${-(asc + 50)} ${n.width + 100} ${asc - desc + 100}" width="${(n.width + 100) / 2}" height="${(asc - desc + 100) / 2}">`), svg.slice(0, 120));
  assert.match(svg, /<path transform="scale\(1,-1\)"[^>]* d="M80 0L/, 'the outline, y flipped, from its first node');
  const all = await glyphImagesFile([{ name: 'n', layer: n }, { name: 'A', layer: n }, { name: 'a', layer: n }], { metrics: m.metrics, zipName: 'Sample Light SVG.zip' });
  assert.equal(all?.fileName, 'Sample Light SVG.zip');
  assert.equal(all?.count, 3);
  const tree = await unzipTree(all?.bytes);
  assert.deepEqual([...tree.keys()].sort(), ['A_.svg', 'a.svg', 'n.svg']);
  assert.equal(await glyphImagesFile([]), null, 'nothing to draw is nothing to hand over');
});

test('a checkpoint that holds a number that cannot be drawn is refused by glyph and master, before anything is saved, and another one restores (#737)', async () => {
  const { session, run } = setup();
  await run('checkpoint sound');
  const n = session.font.glyphs.n, light = n.layers['m-light'];
  const bad = { ...light, paths: light.paths.map((/** @type {any} */ p, /** @type {number} */ i) => (i ? p : { ...p, points: p.points.map((/** @type {any} */ q, /** @type {number} */ k) => (k ? q : { ...q, x: Infinity })) })) };
  const sound = session.font;
  session.state.font = { ...sound, glyphs: { ...sound.glyphs, n: { ...n, layers: { ...n.layers, 'm-light': bad } } } };
  await run('checkpoint broken');
  session.state.font = sound;
  await run('edit moveNodes ids=n4 dx=10 dy=0 -- Nudge');
  const before = JSON.stringify(session.font);
  await assert.rejects(run('restore broken'), (/** @type {any} */ err) => {
    assert.match(err.message, /^restore: broken was saved with numbers that cannot be drawn, so none of it was put back and your font is as it was\. n in Light: the x of point n\d+ \(Infinity\)\. Restore another checkpoint, one made before that glyph went wrong\.$/);
    return true;
  });
  assert.equal(JSON.stringify(session.font), before);
  assert.deepEqual((await run('checkpoints')).map((/** @type {any} */ c) => c.name), ['sound', 'broken'], 'no safety checkpoint for a restore that cannot run');
  assert.equal((await run('restore sound')).applied, true);
});

test('a restore names three numbers that cannot be drawn and counts the rest (#737)', () => {
  const list = ['1e999', '', 'nan', 'x', 'y'].map((value, i) => ({ what: `the x of point n${i + 1}`, value }));
  assert.equal(unreadableText(list), 'the x of point n1 (1e999), the x of point n2 (empty), the x of point n3 (nan) and 2 more');
  assert.equal(unreadableText(list.slice(0, 1)), 'the x of point n1 (1e999)');
});
