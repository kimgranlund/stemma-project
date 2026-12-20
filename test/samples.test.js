// Saved proof samples and comparison against the exact bytes of a build (issue #86).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { setup } from './support/files.js';
import { createSampleBook, occurrenceIndex, normalizeSample } from '../src/store/samples.js';
import { compareSample } from '../src/export/proof.js';
import { digestOf } from '../src/core/digest.js';
import { readSources } from '../src/store/ufo.js';
import { exportTargets } from '../src/export/sources.js';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { registry } from '../src/kernel/index.js';
import { annotationsOf } from '../src/doors/mcp.js';
import { createFileService } from '../src/store/files.js';
import { textCharacters } from '../src/core/text.js';

test('samples: an occurrence is an index into the characters, found by "last E", "2 E" or a number', () => {
  assert.deepEqual(textCharacters('E/V E\nx//'), ['E', '/V', 'E', 'x', '/']);
  assert.equal(occurrenceIndex('EVE', 'last E'), 2);
  assert.equal(occurrenceIndex('EVE', 'E'), 0);
  assert.equal(occurrenceIndex('EVE', '2 E'), 2);
  assert.equal(occurrenceIndex('EVE', 1), 1);
  assert.throws(() => occurrenceIndex('EVE', '3 E'), /no number 3/);
  assert.throws(() => occurrenceIndex('EVE', 'K'), /not in the text/);
  assert.throws(() => occurrenceIndex('EVE', 5), /outside the text/);
  assert.throws(() => normalizeSample({ name: 'x', text: 'a', features: { lig: true } }), /four-letter/);
  assert.throws(() => normalizeSample({ name: 'x', text: 'a', from: { kind: 'build', digest: 'Font.ttf' } }), /digest/);
});

test('samples: recall keeps the occurrence through a change of size; cancel puts back the view before', () => {
  const book = createSampleBook();
  book.save({ name: 'EVE', text: 'EVE', occurrence: 'last E' });
  book.save({ name: 'HOH', text: 'HOH', group: 'caps' });
  assert.equal(book.recall('HOH').occurrence, null);
  const r = book.recall('EVE');
  assert.equal(r.occurrence, 2);
  assert.equal(r.replaced.sample, 'HOH');
  // A new size is a new save of the same sample: the occurrence is kept, as it is an index, not a position.
  book.save({ ...book.get('EVE'), size: 240 });
  assert.equal(book.get('EVE').occurrence, 2);
  assert.equal(book.step(1).occurrence, 0, 'stepping wraps around');
  assert.equal(book.step(-1).occurrence, 2);
  assert.deepEqual(book.cancel(), { sample: 'HOH', occurrence: null });
  assert.deepEqual(book.groups(), { '': ['EVE'], caps: ['HOH'] });
});

/** The sample font with an E (a copy of n under U+0045) and no V. */
function withE(session) {
  const n = session.font.glyphs.n;
  const E = structuredClone(n);
  delete E.id;
  E.name = 'E';
  E.unicodes = [0x45];
  for (const l of Object.values(E.layers)) l.glyph = 'E';
  session.font.glyphs.E = E;
}

test('samples: EVE against the exact bytes; a second build under the same name is told apart by digest', async () => {
  const { session, run, downloads } = setup();
  withE(session);
  await run('save');

  // The first build.
  const p1 = await run('export ttf --only Light --propose');
  const b1 = await run(`accept ${p1.proposal}`);
  assert.equal(b1.exported, 'StemmaTest-Light.ttf');
  assert.equal(b1.builds.length, 1);
  assert.equal(b1.builds[0].digest, await digestOf(downloads[0].bytes), 'the receipt is the digest of the bytes handed over');

  const undoBefore = session.state.undoStack.length;
  await run('sample save EVE EVE --at "last E" --size 96');
  const shown = await run('sample recall EVE');
  assert.deepEqual([shown.occurrence, shown.char], [2, 'E']);
  assert.equal(session.state.proofText, 'EVE');

  const c1 = await run('sample compare EVE');
  assert.equal(c1.measured, 'advances');
  assert.equal(c1.digest, b1.builds[0].digest);
  assert.equal(c1.identity.known, true);
  assert.equal(c1.identity.superseded, false);
  assert.equal(c1.identity.stale, false);
  assert.deepEqual(c1.runs.map((r) => r.char), ['E', 'V', 'E']);
  assert.equal(c1.runs[2].active, true);
  assert.equal(c1.active.index, 2);
  assert.deepEqual(c1.active.gaps.map((g) => g.between), [['V', 'E']], 'the gap into the last E');
  // V is missing from the binary's own cmap, whatever a fallback font could draw.
  assert.deepEqual(c1.missingInBinary, ['V']);
  assert.equal(c1.runs[1].binary.gid, 0);
  assert.equal(c1.runs[0].binary.glyph, 'E');
  assert.equal(c1.runs[0].binary.advance, c1.runs[0].source.advance);
  assert.equal(c1.differences, 0, 'source and binary agree at the same settings');

  // Shorten E, then build again under the same file name.
  const E = session.font.glyphs.E.layers['m-light'];
  const right = E.paths[0].points.filter((q) => q.kind === 'node').sort((a, b) => b.x - a.x)[0];
  await run(`edit moveNodes ids=${right.id} dx=-40 dy=0 --glyph E -- Shorten the arm`);
  const p2 = await run('export ttf --only Light --propose');
  const b2 = await run(`accept ${p2.proposal}`);
  assert.equal(b2.exported, b1.exported, 'the same file name');
  assert.notEqual(b2.builds[0].digest, b1.builds[0].digest);

  // The first build, handed back deliberately: its digest names it, not its file name.
  const old = await session.files.compare({ sample: 'EVE', bytes: downloads[0].bytes, fileName: 'StemmaTest-Light.ttf' });
  assert.equal(old.digest, b1.builds[0].digest);
  assert.equal(old.identity.superseded, true);
  assert.equal(old.identity.stale, true);
  assert.equal(old.identity.latestDigest, b2.builds[0].digest);
  assert.match(old.identity.note, /later build/);

  // A negative control: bytes Stemma never built are not passed off as a build.
  const tampered = downloads[1].bytes.slice();
  tampered[tampered.length - 1] ^= 1;
  const unknown = await session.files.compare({ sample: 'EVE', bytes: tampered, fileName: 'StemmaTest-Light.ttf' });
  assert.equal(unknown.identity.known, false);
  assert.equal(unknown.identity.latestDigest, b2.builds[0].digest);
  await assert.rejects(session.files.compare({ sample: 'EVE', bytes: new Uint8Array([1, 2, 3, 4]) }), /not a font/);

  // Samples and compare never touch undo; only the edit did.
  assert.equal(session.state.undoStack.length, undoBefore + 1);
  assert.deepEqual(session.state.undoStack.map((e) => e.label).slice(-1), ['Shorten the arm']);
});

test('samples: saved with the project and read back on open; cancel restores the proof text', async () => {
  const { session, run, store } = setup();
  withE(session);
  session.canvas.setProofText('nono');
  await run('sample save EVE EVE --at "last E" --group caps');
  await run('sample recall EVE');
  assert.equal(session.state.proofText, 'EVE');
  const back = await run('sample cancel');
  assert.equal(back.text, 'nono');
  const p = await run('export otf --only Bold --propose');
  const built = await run(`accept ${p.proposal}`);

  const again = createSession({ font: createSampleFont(), glyph: 'n' });
  const files = createFileService({ store, session: again, newSessionId: () => 'test0002' });
  await files.open({ project: session.files.projectId });
  const list = files.sample({ action: 'list' });
  assert.deepEqual(list.samples.map((s) => [s.name, s.occurrence, s.group]), [['EVE', 2, 'caps']]);
  assert.deepEqual(files.samples.builds.map((b) => b.digest), [built.builds[0].digest]);
  // The bytes themselves are not kept across a reopen: compare asks for the file.
  await assert.rejects(files.compare({ sample: 'EVE' }), /no build yet in this session/);
});

test('samples: the agent sample tool and its CLI line reach the same result', async () => {
  const { session, run } = setup();
  const { createModelTools } = await import('../src/tools/modelTools.js');
  const { registry } = await import('../src/kernel/index.js');
  const tools = createModelTools(registry);
  const input = { action: 'save', name: 'nov', text: 'nov', at: 'last n', size: 48 };
  const r = JSON.parse((await tools.dispatch(session, 'sample', input)).content);
  const line = tools.cliLine('sample', input);
  assert.equal(line, 'sample save nov nov --size 48 --at "last n"');
  const again = await run(line);
  assert.deepEqual(again.sample, r.sample);
});

// ------------------------------------------------------------ kerning, against the export fixture

const FIXTURE = fileURLToPath(new URL('./fixtures/export/', import.meta.url));
async function readDir(dir, prefix = '') {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await readDir(join(dir, e.name), p)));
    else out.push([p, new Uint8Array(await readFile(join(dir, e.name)))]);
  }
  return out;
}

test('samples: both ordered gaps around the active O come from the binary\'s own kerning', async () => {
  const tree = new Map((await readDir(FIXTURE)).map(([p, d]) => [`src/${p}`, d]));
  const { font } = readSources(tree, 'src/Exp.designspace');
  const { compileTarget } = await import('../src/export/compile.js');
  const target = exportTargets(font).targets.find((t) => t.styleName === 'Regular');
  const built = await compileTarget(font, target, { format: 'otf', tree, srcDir: 'src' });
  const r = await compareSample({ font, tree, srcDir: 'src', target, text: 'HOH', bytes: built.bytes, active: 1 });
  assert.deepEqual(r.active.gaps.map((g) => [g.between.join(''), g.source, g.binary]), [['HO', 0, 0], ['OH', -15, -15]]);
  assert.equal(r.differences, 0);

  // A negative control: the same text against the bytes of another master shows the advances that differ.
  const black = exportTargets(font).targets.find((t) => t.styleName === 'Black');
  const other = await compileTarget(font, black, { format: 'otf', tree, srcDir: 'src' });
  const d = await compareSample({ font, tree, srcDir: 'src', target, text: 'HOH', bytes: other.bytes, active: 1 });
  assert.ok(d.differences > 0);
  assert.ok(d.runs.some((x) => x.differences?.some((m) => /advance/.test(m))));
});

test('samples: one isolated face per build; replacing releases the old one, a failed load leaves none', async () => {
  const { createBinaryFaceSlot } = await import('../src/ui/binaryFace.js');
  const set = new Set();
  const fontSet = { add: (f) => set.add(f), delete: (f) => set.delete(f) };
  class FakeFace { constructor(family, bytes) { this.family = family; this.bytes = bytes; } async load() { if (this.bytes[0] === 0) throw new Error('bad'); } }
  const slot = createBinaryFaceSlot({ FontFaceClass: FakeFace, fontSet });
  const a = await slot.load(new Uint8Array([1]), `sha256:${'a'.repeat(64)}`);
  assert.equal(a.family, 'stemma-build-aaaaaaaaaaaaaaaa');
  assert.equal(set.size, 1);
  await slot.load(new Uint8Array([2]), `sha256:${'b'.repeat(64)}`);
  assert.deepEqual([...set].map((f) => f.family), ['stemma-build-bbbbbbbbbbbbbbbb'], 'the first face is released');
  const bad = await slot.load(new Uint8Array([0]), `sha256:${'c'.repeat(64)}`);
  assert.match(bad.error, /did not load/);
  assert.equal(set.size, 0);
  assert.equal(slot.current, null);
});

test('samples: the agent cannot delete a saved sample; the designer can, on the command line', async () => {
  const { session, run } = setup();
  await run('sample save nov nov');
  await assert.rejects(session.tools.sample({ action: 'delete', name: 'nov' }), /designer's own step/);
  assert.equal((await run('sample delete nov')).deleted, 'nov');
});

test('samples: a derived italic build compares against its upright after the swaps', async () => {
  const { session, run } = setup();
  await run('derive set Light --angle 9 --swap n=v');
  await run('save');
  const p = await run('export ttf --only "Light Italic" --propose');
  await run(`accept ${p.proposal}`);
  const r = await session.files.compare({ text: 'nv' });
  assert.equal(r.target.id, 'derived:m-light');
  assert.equal(r.differences, 0, 'the swapped advances agree with the binary');
  const light = session.font.glyphs;
  assert.notEqual(light.n.layers['m-light'].width, light.v.layers['m-light'].width, 'the swap is visible in the advances');
  assert.equal(r.runs[0].source.advance, light.v.layers['m-light'].width, 'n carries v\'s advance');
});

test('samples: a derived italic build still compares once its recipe is cleared, against the upright, and says so', async () => {
  const { session, run, downloads } = setup();
  await run('derive set Light --angle 9 --swap n=v');
  await run('save');
  const p = await run('export ttf --only "Light Italic" --propose');
  await run(`accept ${p.proposal}`);
  await run('derive clear Light');
  await run('save');
  const r = await session.files.compare({ text: 'nv', bytes: downloads[0].bytes, fileName: downloads[0].fileName });
  assert.equal(r.target.id, 'm-light');
  assert.match(r.targetNote, /recipe is cleared or off now/);
  assert.equal(r.differences, 2, 'without the swaps, n and v differ from the build');
});

test('samples: recall, step, cancel and delete keep the Proof scene\'s active occurrence, and it maps to the run under it', async () => {
  const { occurrenceRun, occurrenceBarHtml } = await import('../src/ui/sceneViews.js');
  const { textToGlyphs } = await import('../src/core/text.js');
  const { session, run } = setup();
  await run('sample save NV "no\nvon" --at "last o"');
  assert.equal(session.state.proofOccurrence, null, 'saving shows nothing');
  await run('sample recall NV');
  assert.deepEqual(session.state.proofOccurrence, { sample: 'NV', index: 3, text: 'no\nvon' });
  await run('sample next');
  await run('sample next');
  assert.equal(session.state.proofOccurrence.index, 0, 'stepping wraps around the characters');
  await run('sample prev');
  await run('sample prev');
  await run('sample prev');
  assert.equal(session.state.proofOccurrence.index, 2);

  // Characters skip the newline; runs do not. Character 2 is the v on the second line, run 2 is the newline.
  const runs = textToGlyphs(session.font, 'no\nvon').map((r, index) => ({ ...r, index }));
  assert.equal(occurrenceRun(runs, 2), 3);
  assert.equal(runs[occurrenceRun(runs, 2)].glyph, 'v');
  assert.equal(occurrenceRun(runs, 9), null);
  assert.match(occurrenceBarHtml(session.state.proofOccurrence), /Sample <strong>NV<\/strong>: v, 3 of 5<\/span>.*data-proof-step="-1".*data-proof-step="1"/s);
  assert.match(occurrenceBarHtml({ sample: '<b>', index: 0, text: '<a>' }), /<strong>&lt;b&gt;<\/strong>: &lt;, 1 of 3/, 'the bar is escaped');
  assert.match(occurrenceBarHtml({ sample: 'X', index: null, text: 'abc' }), /no active letter yet, 3 in all/);

  await run('sample cancel');
  assert.equal(session.state.proofOccurrence, null, 'cancel puts back the view before the recall');
  await run('sample recall NV');
  await run('sample delete NV');
  assert.equal(session.state.proofOccurrence, null, 'deleting the sample showing clears its mark');
});

test('samples: the Proof mark follows a resave, starts from no letter, and never outlives an open', async () => {
  const { session, run, files } = setup();
  // No active letter: the bar shows, and the first step lands on the first letter (back: the last).
  await run('sample save Plain non');
  await run('sample recall Plain');
  assert.deepEqual(session.state.proofOccurrence, { sample: 'Plain', index: null, text: 'non' });
  await run('sample next');
  assert.equal(session.state.proofOccurrence.index, 0);
  await run('sample save Plain2 vov');
  await run('sample recall Plain2');
  await run('sample prev');
  assert.equal(session.state.proofOccurrence.index, 2);

  // Saving over the sample showing, in another case and a shorter text, keeps the mark on it.
  await run('sample save Long novnov --at 5');
  await run('sample recall Long');
  await run('sample save long no');
  assert.deepEqual(session.state.proofOccurrence, { sample: 'long', index: null, text: 'no' }, 'index 5 is past the new text, so the saved occurrence (none) is used');
  await run('sample save long nov --at 1');
  assert.equal(session.state.proofOccurrence.index, 1, 'with no active letter, the saved occurrence is taken');
  await run('sample next');
  await run('sample save long von --at 0');
  assert.deepEqual(session.state.proofOccurrence, { sample: 'long', index: 2, text: 'von' }, 'an active letter still inside the text is kept');

  // Opening another project drops the old samples before anything can read them back.
  await run('sample save Keep non --at 1');
  await run('sample recall Keep');
  await run('save');
  const projects = await files.list();
  let seen = [];
  const off = session.subscribe(() => { seen.push(JSON.stringify(files.sample({ action: 'list' }).showing)); });
  await files.open({ project: projects[0].name ?? projects[0].id, discard: true });
  off();
  assert.equal(session.state.proofOccurrence, null);
  assert.ok(seen.every((v) => v === 'null'), `no emit during the open saw the old sample: ${seen.join(', ')}`);
});

test('samples: a caller whose edits are held as proposals may save a new one, not replace or delete one (#701)', async () => {
  const tools = createModelTools(registry);
  const { session, files } = setup();
  const save = (by, name, text) => tools.dispatch(session, 'sample', { action: 'save', name, text }, { by });
  files.sample({ action: 'save', name: 'Mine', text: 'nnn' });
  for (const by of ['mcp', 'web']) {
    for (const name of ['Mine', 'MINE', ' mine ']) {
      const r = await save(by, name, 'ooo');
      assert.ok(r.isError, `${by} is refused, whatever the case of the name or the spaces around it`);
      assert.match(String(r.content), /may not save over the sample "Mine"; give the new one another name/);
    }
    assert.equal((await save(by, `from ${by}`, 'ooo')).isError, false, `${by} may save a new one`);
    assert.throws(() => session.asCaller(by, () => files.sample({ action: 'delete', name: 'Mine' })), /may not delete a saved sample/);
  }
  assert.equal(files.samples.get('Mine').text, 'nnn', 'the designer\'s sample is as it was');
  for (const by of ['ci', 'agent', 'shell', 'person']) assert.equal((await save(by, 'Mine', by)).isError, false, `${by} may save over it`);
  assert.equal(files.samples.get('Mine').text, 'person');
  files.sample({ action: 'delete', name: 'Mine' });

  // Saving keeps something, so a host is not told the tool only reads; the words the model reads stay as they were.
  assert.equal(annotationsOf(tools.effect('sample'), tools.writes('sample')).readOnlyHint, false);
  assert.equal(annotationsOf(tools.effect('find'), tools.writes('find')).readOnlyHint, true);
  assert.match(tools.definitions().find((t) => t.name === 'sample')?.description ?? '', /Effect: read-only\./);
});
