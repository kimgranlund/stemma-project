// The files service and its commands: save, projects, open, export, accept.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { createFileService } from '../src/store/files.js';
import { unzipTree } from '../src/store/zip.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createModelTools } from '../src/agent/modelTools.js';
import { registry } from '../src/ops/index.js';

export function setup({ rootFS = createMemoryFS(), clock = 1765465200000 } = {}) {
  const store = createProjectStore(rootFS);
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const downloads = [];
  let t = clock;
  const files = createFileService({ store, session, download: (bytes, fileName) => downloads.push({ bytes, fileName }), now: () => (t += 1000), newSessionId: () => 'test0001' });
  return { store, session, files, downloads, rootFS, run: (line) => runCommand(session, line) };
}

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

test('export is a proposal while alwaysPropose lists it; accept writes the file', async () => {
  const { session, run, downloads } = setup();
  const p = await run('export ufo');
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

  const z = await run('export zip');
  await run(`reject ${z.proposal}`);
  assert.equal(session.state.exports.size, 0);
  assert.equal(downloads.length, 1);
  await assert.rejects(run('export otf'), /unknown format "otf"/);
});

test('export writes directly when export is taken off alwaysPropose, or from the header', async () => {
  const { session, files, run, downloads } = setup();
  const r = await files.export({ format: 'zip', direct: true });
  assert.match(r.exported, /\.stemma\.zip$/);
  session.state.font = { ...session.font, settings: { ...session.font.settings, agent: { ...session.font.settings.agent, alwaysPropose: ['removeOverlap'] } } };
  const d = await run('export zip');
  assert.ok(d.exported && !d.proposal);
  const p = await run('export zip --propose');
  assert.ok(p.proposal);
  assert.equal(downloads.length, 2);
});

test('the model tool spells every project action as a CLI line', async () => {
  const tools = createModelTools(registry);
  assert.equal(tools.cliLine('project', { action: 'save' }), 'save');
  assert.equal(tools.cliLine('project', { action: 'list' }), 'projects');
  assert.equal(tools.cliLine('project', { action: 'open', project: 'My Font', discard: true }), 'open "My Font" --discard');
  assert.equal(tools.cliLine('project', { action: 'export', format: 'glyphs' }), 'export glyphs --propose');
  const { session, downloads } = setup();
  const r = JSON.parse((await tools.dispatch(session, 'project', { action: 'export', format: 'zip' })).content);
  assert.ok(r.proposal, 'a model export is always a proposal');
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
  await runCommand(session, 'edit deleteGlyph name=v');
  await files.save();
  const s = await store.syncLinked({ projectId: linked, linkedFS: disk });
  assert.ok(s.removed.some((p) => p.endsWith('/v.glif')), 'the deleted glyph leaves the disk folder too');
  assert.ok(!disk.files.has(glif));
  // A file Stemma removes that was changed on disk since the last sync is kept and reported.
  const o = [...disk.files.keys()].find((p) => p.endsWith('/o.glif'));
  disk.files.set(o, new TextEncoder().encode('<glyph name="o" format="2"/>'));
  await runCommand(session, 'edit deleteGlyph name=o');
  await files.save();
  const s2 = await store.syncLinked({ projectId: linked, linkedFS: disk });
  assert.ok(s2.conflicts.some((p) => p.endsWith('/o.glif')));
  assert.ok(disk.files.has(o));
});
