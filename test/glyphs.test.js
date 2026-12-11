import { test } from 'node:test';
import assert from 'node:assert/strict';

import { registry } from '../src/ops/index.js';
import { runStepsOnFont } from '../src/core/compose.js';
import { layerBounds, layerMetrics } from '../src/core/model.js';
import { glyphNameFor, codePointForName, parseCodePoint, guessCategory } from '../src/core/unicode.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createModelTools } from '../src/agent/modelTools.js';
import { createMemoryFS } from '../src/store/fs.js';
import { saveProject, loadProject } from '../src/store/project.js';

test('unicode: names follow AGLFN for ASCII and Latin-1, uniXXXX otherwise', () => {
  assert.equal(glyphNameFor(0x4b), 'K');
  assert.equal(glyphNameFor(0x30), 'zero');
  assert.equal(glyphNameFor(0xc1), 'Aacute');
  assert.equal(glyphNameFor(0x0416), 'uni0416');
  assert.equal(glyphNameFor(0x1f600), 'u1F600');
  assert.equal(codePointForName('zero'), 0x30);
  assert.equal(codePointForName('uni0416'), 0x416);
  assert.equal(codePointForName('K.alt'), null);
  assert.equal(parseCodePoint('U+004B'), 75);
  assert.equal(parseCodePoint(75), 75);
  assert.equal(parseCodePoint('zz'), null);
  assert.deepEqual(guessCategory([0x4b]), { category: 'Letter', case: 'upper' });
});

test('createGlyph is a font operation: a new glyph with a layer in every master, the input untouched', () => {
  const font = createSampleFont();
  const r = registry.apply(font, { op: 'createGlyph', args: { char: 'K' } });
  assert.equal(registry.get('createGlyph').scope, 'font');
  assert.deepEqual(Object.keys(r.font.glyphs), ['n', 'o', 'v', 'K']);
  assert.equal(font.glyphs.K, undefined, 'the input font is not changed');
  const K = r.font.glyphs.K;
  assert.deepEqual(K.unicodes, [75]);
  assert.deepEqual(Object.keys(K.layers), ['m-light', 'm-bold']);
  assert.equal(K.layers['m-bold'].width, 600);
  assert.equal(r.font.glyphs.n, font.glyphs.n, 'other glyphs keep their identity');
});

test('createGlyph refuses a name in use, a bad name and a missing name', () => {
  const font = createSampleFont();
  assert.throws(() => registry.apply(font, { op: 'createGlyph', args: { name: 'n' } }), /already exists/);
  assert.throws(() => registry.apply(font, { op: 'createGlyph', args: { name: 'a/b' } }), /cannot contain \//);
  assert.throws(() => registry.apply(font, { op: 'createGlyph', args: {} }), /give char/);
  assert.throws(() => registry.apply(font, { op: 'createGlyph', args: { char: 'KL' } }), /one character/);
});

test('a step with no glyph runs on the glyph the same run created', () => {
  const font = createSampleFont();
  const r = runStepsOnFont(registry, font, 'm-light', [
    { op: 'createGlyph', args: { name: 'I' } },
    { op: 'addPath', args: { points: [[0, 0], [40, 0], [40, 700], [0, 700]] } },
    { op: 'setSidebearings', args: { left: 50, right: 50 } },
  ], { defaultGlyph: 'n' });
  assert.deepEqual(r.created, ['I']);
  assert.equal(r.font.glyphs.n, font.glyphs.n);
  assert.deepEqual(layerMetrics(r.font.glyphs.I.layers['m-light']), { width: 140, left: 50, right: 50, bounds: { xMin: 50, yMin: 0, xMax: 90, yMax: 700 } });
});

test('renameGlyph keeps the glyph order and follows into later steps', () => {
  const font = createSampleFont();
  const r = runStepsOnFont(registry, font, 'm-light', [
    { op: 'renameGlyph', args: { name: 'o', to: 'o.ss01' } },
    { op: 'setWidth', glyph: 'o.ss01', args: { width: 500 } },
  ], { defaultGlyph: 'n' });
  assert.deepEqual(Object.keys(r.font.glyphs), ['n', 'o.ss01', 'v']);
  assert.equal(r.font.glyphs['o.ss01'].layers['m-light'].glyph, 'o.ss01');
  assert.equal(r.font.glyphs['o.ss01'].layers['m-light'].width, 500);
  assert.deepEqual(r.renamed, { o: 'o.ss01' });
});

test('layerBounds counts curve extrema, not handles', () => {
  const o = createSampleFont().glyphs.o.layers['m-light'];
  assert.deepEqual(layerBounds(o), { xMin: 50, yMin: -10, xMax: 510, yMax: 510 });
  assert.equal(layerBounds({ paths: [] }), null);
});

test('session: create, rename and delete undo and redo as single steps, with the view following', async () => {
  const s = createSession({ font: createSampleFont() });
  await runCommand(s, 'edit createGlyph char=K -- New K');
  assert.equal(s.state.glyph, 'K');
  await runCommand(s, 'edit renameGlyph name=K to=K.alt -- Rename');
  assert.equal(s.state.glyph, 'K.alt');
  await runCommand(s, 'undo');
  assert.equal(s.state.glyph, 'K');
  await runCommand(s, 'undo');
  assert.equal(s.font.glyphs.K, undefined);
  assert.equal(s.state.glyph, 'n');
  await runCommand(s, 'redo');
  assert.equal(s.state.glyph, 'K');
  await runCommand(s, 'edit deleteGlyph name=o -- Drop o');
  await runCommand(s, 'undo');
  assert.deepEqual(Object.keys(s.font.glyphs), ['n', 'o', 'v', 'K'], 'undo puts a deleted glyph back in its place');
});

test('session: a proposal that creates a glyph changes nothing until accepted, and rebases on the current font', async () => {
  const s = createSession({ font: createSampleFont() });
  const p = await runCommand(s, 'propose createGlyph char=K -- New K');
  assert.ok(p.proposal);
  assert.equal(s.font.glyphs.K, undefined);
  await runCommand(s, 'edit nudge ids=n2 dx=5 dy=0 -- Nudge');
  const c = await runCommand(s, 'accept');
  assert.deepEqual(c.accepted, ['K']);
  assert.ok(s.font.glyphs.K);
  assert.equal(s.font.glyphs.n.layers['m-light'].paths[0].points[0].x, 85, 'the nudge made while the proposal was open stays');
});

test('the model sees a glyph field on edit steps, and its CLI line replays', async () => {
  const tools = createModelTools(registry);
  const edit = tools.definitions().find((d) => d.name === 'edit');
  assert.ok(edit.input_schema.properties.steps.items.properties.glyph);
  const s = createSession({ font: createSampleFont() });
  const input = { steps: [{ op: 'createGlyph', args: { char: 'L' } }, { op: 'setWidth', glyph: 'L', args: { width: 480 } }], why: 'New L' };
  const r = await tools.dispatch(s, 'edit', input);
  assert.equal(r.isError, false, r.content);
  const replay = createSession({ font: createSampleFont() });
  await runCommand(replay, r.cli);
  assert.equal(replay.font.glyphs.L.layers['m-light'].width, 480);
});

test('a created glyph saves to UFO and opens again with its unicode and widths', async () => {
  const s = createSession({ font: createSampleFont() });
  await runCommand(s, 'edit [{"op":"createGlyph","args":{"char":"K","width":540}},{"op":"addPath","master":"Light","args":{"points":[[0,0],[40,0],[40,700],[0,700]]}},{"op":"addPath","master":"Bold","args":{"points":[[0,0],[110,0],[110,700],[0,700]]}}] -- K');
  const fs = createMemoryFS();
  await saveProject(fs, s.font);
  const { font } = await loadProject(fs);
  assert.deepEqual(font.glyphs.K.unicodes, [75]);
  assert.equal(font.glyphs.K.case, 'upper');
  assert.equal(font.glyphs.K.layers['m-bold'].width, 540);
  assert.equal(font.glyphs.K.layers['m-bold'].paths[0].points[1].x, 110);
});
