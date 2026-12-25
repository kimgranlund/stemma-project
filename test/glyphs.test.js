import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { registry } from '../src/kernel/index.js';
import { runStepsOnFont } from '../src/core/compose.js';
import { layerBounds, layerMetrics } from '../src/core/model.js';
import { glyphNameFor, codePointForName, parseCodePoint, guessCategory } from '../src/core/unicode.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { createMemoryFS } from '../src/store/fs.js';
import { saveProject, loadProject } from '../src/store/project.js';
import { skipExportGlyphs } from '../src/export/sources.js';
import { compileFonts } from '../src/export/compile.js';
import * as opentype from '../src/vendor/opentype/opentype.min.mjs';
import { fieldLines } from '../src/core/projectFields.js';
import { CODE_POINTS } from '../src/core/glyphNames.js';
import { readRules } from '../src/formats/designspace.js';

test('unicode: names follow AGLFN for ASCII and Latin-1, uniXXXX otherwise', () => {
  assert.equal(glyphNameFor(0x4b), 'K');
  assert.equal(glyphNameFor(0x30), 'zero');
  assert.equal(glyphNameFor(0xc1), 'Aacute');
  assert.equal(glyphNameFor(0x0416), 'uni0416');
  assert.equal(glyphNameFor(0x1f600), 'u1F600');
  assert.equal(codePointForName('zero'), 0x30);
  assert.equal(codePointForName('uni0416'), 0x416);
  assert.equal(codePointForName('K.alt'), null);
  // Names past Latin-1 say their code point too, and still are not given: the character ’ makes uni2019.
  const said = { quoteright: 0x2019, quotedblleft: 0x201c, idotless: 0x131, dotlessi: 0x131, Euro: 0x20ac, endash: 0x2013, Lslash: 0x141, acutecomb: 0x301, hungarumlautcomb: 0x30b };
  for (const [name, cp] of Object.entries(said)) assert.equal(codePointForName(name), cp, name);
  assert.equal(glyphNameFor(0x2019), 'uni2019');
  // Each is used for two characters, so neither is guessed; and an alternate has none.
  for (const name of ['Delta', 'Omega', 'Tcommaaccent', 'tcommaaccent', 'quoteright.alt', 'constructor']) assert.equal(codePointForName(name), null, name);
  // The digest was worked out from the two lists themselves (glyphNames.js names them), by name, and not from the table.
  const entries = [...CODE_POINTS].map(([name, cp]) => `${name} ${cp}`).sort().join('\n');
  assert.equal(createHash('sha256').update(entries).digest('hex'), '17302e7fa98f2a4e62d7aa68ae38bfea91df5023b0182de22c943f3e4a179747', 'an entry differs from the lists');
  assert.equal(parseCodePoint('U+004B'), 75);
  assert.equal(parseCodePoint(75), 75);
  assert.equal(parseCodePoint('zz'), null);
  assert.deepEqual(guessCategory([0x4b]), { category: 'Letter', case: 'upper' });
  // Combining marks of every kind: nonspacing, spacing and enclosing. A spacing accent such as ´ is a symbol.
  for (const cp of [0x301, 0x903, 0x20dd]) assert.deepEqual(guessCategory([cp]), { category: 'Mark' });
  assert.deepEqual(guessCategory([0xb4]), { category: 'Symbol' });
});

test('draw and a recipe give a glyph past Latin-1 the code point its name says', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await runCommand(s, 'draw oe --skeleton {"case":"lower","width":0.5,"sides":["straight","straight"],"strokes":[{"points":[["stem/2",0],["stem/2","H"]],"width":"stem"}]}');
  s.tools.edit([{ op: 'addAnchor', glyph: 'n', args: { name: 'top', x: 200, y: 500 } }, { op: 'createGlyph', args: { glyph: 'acutecomb' } },
    { op: 'addRectangle', glyph: 'acutecomb', args: { x: 0, y: 500, width: 80, height: 100 } }, { op: 'addAnchor', glyph: 'acutecomb', args: { name: '_top', x: 40, y: 500 } }], { why: 'Parts' });
  assert.deepEqual(s.tools.recipes(['n+acutecomb=nacute'], { build: true }).built, ['nacute']);
  assert.deepEqual(['oe', 'acutecomb', 'nacute'].map((n) => s.font.glyphs[n].unicodes), [[0x153], [0x301], [0x144]]);
});

test('a mark made from its character takes a mark\'s default anchors, not a letter\'s', () => {
  const r = runStepsOnFont(registry, createSampleFont(), 'Light', [
    { op: 'createGlyph', args: { glyph: 'acutecomb', unicodes: ['U+0301'] } },
    { op: 'addRectangle', glyph: 'acutecomb', args: { x: 100, y: 500, width: 100, height: 120 } },
    { op: 'addMissingAnchors', glyph: 'acutecomb', args: {} },
  ], { allMasters: true });
  const mark = r.font.glyphs.acutecomb;
  assert.equal(mark.category, 'Mark');
  for (const layer of Object.values(mark.layers)) assert.deepEqual((layer.anchors ?? []).map((a) => a.name), ['_top', 'top']);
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
  assert.throws(() => registry.apply(font, { op: 'createGlyph', args: { glyph: 'n' } }), /already exists/);
  assert.throws(() => registry.apply(font, { op: 'createGlyph', args: { glyph: 'a/b' } }), /cannot contain \//);
  assert.throws(() => registry.apply(font, { op: 'createGlyph', args: {} }), /give char/);
  assert.throws(() => registry.apply(font, { op: 'createGlyph', args: { char: 'KL' } }), /one character/);
});

test('a step with no glyph runs on the glyph the same run created', () => {
  const font = createSampleFont();
  const r = runStepsOnFont(registry, font, 'm-light', [
    { op: 'createGlyph', args: { glyph: 'I' } },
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
    { op: 'renameGlyph', args: { glyph: 'o', to: 'o.ss01' } },
    { op: 'setWidth', glyph: 'o.ss01', args: { width: 500 } },
  ], { defaultGlyph: 'n' });
  assert.deepEqual(Object.keys(r.font.glyphs), ['n', 'o.ss01', 'v']);
  assert.equal(r.font.glyphs['o.ss01'].layers['m-light'].glyph, 'o.ss01');
  assert.equal(r.font.glyphs['o.ss01'].layers['m-light'].width, 500);
  assert.deepEqual(r.renamed, { o: 'o.ss01' });
});

test('glyph operations take the glyph as glyph; the old argument name still works, with a renamed warning', async () => {
  // N4: every op that names a glyph calls it glyph. name worked until 13 December 2026, and saved
  // history, proposals and recorded runs still use it, so it is rewritten wherever the op runs.
  for (const op of ['createGlyph', 'deleteGlyph', 'renameGlyph', 'setUnicodes']) {
    const props = registry.describe(op).args.properties;
    assert.ok(props.glyph && !props.name, `${op} names its glyph glyph`);
  }
  const font = createSampleFont();
  const viaApply = registry.apply(font, { op: 'renameGlyph', args: { name: 'o', to: 'o.alt' } });
  assert.ok(viaApply.font.glyphs['o.alt']);
  assert.equal(viaApply.warnings[0].code, 'renamed');
  assert.match(viaApply.warnings[0].message, /name is now glyph/);
  const viaRun = runStepsOnFont(registry, font, 'm-light', [{ op: 'createGlyph', args: { name: 'K.alt' } }, { op: 'setUnicodes', args: { name: 'K.alt', unicodes: ['E000'] } }]);
  assert.deepEqual(viaRun.created, ['K.alt']);
  assert.deepEqual(viaRun.font.glyphs['K.alt'].unicodes, [0xe000]);
  assert.equal(viaRun.warnings.filter((w) => w.code === 'renamed').length, 2);
  assert.equal(registry.argName('deleteGlyph', 'name'), 'glyph');
  // The CLI spelling and a proposal: the step is stored with the new name.
  const s = createSession({ font: createSampleFont() });
  const r = await runCommand(s, 'edit renameGlyph name=o to=o.alt --propose -- Rename');
  const p = s.state.proposals.get(r.proposal ?? [...s.state.proposals.keys()].at(-1));
  assert.deepEqual(p.steps[0].args, { glyph: 'o', to: 'o.alt' });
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
  await runCommand(s, 'edit renameGlyph glyph=K to=K.alt -- Rename');
  assert.equal(s.state.glyph, 'K.alt');
  await runCommand(s, 'undo');
  assert.equal(s.state.glyph, 'K');
  await runCommand(s, 'undo');
  assert.equal(s.font.glyphs.K, undefined);
  assert.equal(s.state.glyph, 'n');
  await runCommand(s, 'redo');
  assert.equal(s.state.glyph, 'K');
  await runCommand(s, 'edit deleteGlyph glyph=o -- Drop o');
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

// ---------------------------------------------------------------- Glyph sets (#78a)

test('createGlyphs A-Z by the agent: 26 encoded empty letters, proposed for review first; accepting is one undo step; a second run creates none', async () => {
  const s = createSession({ font: createSampleFont() });
  const before = Object.keys(s.font.glyphs).length;
  const r = s.asAgent(() => s.tools.edit([{ op: 'createGlyphs', args: { chars: 'A-Z' } }], { why: 'capitals' }));
  // 26 glyphs is past the agent's review threshold of 20, so the set is shown before anything is written.
  assert.ok(r.proposal, JSON.stringify(r));
  assert.equal(r.glyphs.length, 26);
  assert.equal(Object.keys(s.font.glyphs).length, before, 'nothing written yet');
  const undo = s.state.undoStack.length;
  await runCommand(s, `accept ${r.proposal}`);
  assert.equal(Object.keys(s.font.glyphs).length, before + 26);
  assert.deepEqual(s.font.glyphs.K.unicodes, [0x4b]);
  assert.equal(s.font.glyphs.K.case, 'upper');
  for (const m of s.font.masters) assert.equal(s.font.glyphs.Z.layers[m.id].paths.length, 0);
  assert.equal(s.state.undoStack.length, undo + 1);
  const again = s.tools.edit([{ op: 'createGlyphs', args: { chars: 'A-Z' } }], { why: 'again' });
  assert.equal(again.applied, true);
  assert.equal(Object.keys(s.font.glyphs).length, before + 26, 'a second run creates none');
  assert.match(again.warnings.join(' '), /26 already there/);
  assert.equal(s.state.undoStack.length, undo + 1, 'a run that creates nothing leaves no undo step');
  await runCommand(s, 'undo');
  assert.equal(Object.keys(s.font.glyphs).length, before, 'one undo takes the whole batch back');
});

test('createGlyphs keeps existing artwork, and refuses the whole set, naming names and code points, when one clashes', async () => {
  const s = createSession({ font: createSampleFont() });
  s.tools.edit([{ op: 'createGlyph', args: { char: 'B' } }], { why: 'B' });
  s.tools.edit([{ op: 'addPath', glyph: 'B', args: { points: [[0, 0], [100, 0], [100, 700]] } }], { why: 'draw B' });
  const r = s.tools.edit([{ op: 'createGlyphs', args: { chars: 'A-D' } }], { why: 'A to D' });
  assert.equal(r.applied, true);
  assert.equal(s.font.glyphs.B.layers[s.state.master].paths.length, 1, 'B keeps its drawing');
  assert.ok(s.font.glyphs.A && s.font.glyphs.D);
  // A glyph under another name that holds U+0045 counts as E; a glyph named F with no code point clashes, so nothing is made.
  s.tools.edit([{ op: 'createGlyph', args: { glyph: 'E.cy', unicodes: [0x45] } }], { why: 'E.cy' });
  s.tools.edit([{ op: 'createGlyph', args: { glyph: 'F', unicodes: [] } }], { why: 'F' });
  const count = Object.keys(s.font.glyphs).length;
  assert.throws(() => s.tools.edit([{ op: 'createGlyphs', args: { chars: 'E-H' } }], { why: 'E to H' }), /nothing was created: F exists with no code point, not U\+0046\n/);
  assert.equal(Object.keys(s.font.glyphs).length, count, 'nothing created');
  s.tools.edit([{ op: 'setUnicodes', args: { glyph: 'F', unicodes: [0x46] } }], { why: 'encode F' });
  const r2 = s.tools.edit([{ op: 'createGlyphs', args: { chars: 'E-H' } }], { why: 'E to H' });
  assert.deepEqual(Object.keys(s.font.glyphs).filter((n) => ['E', 'G', 'H'].includes(n)), ['G', 'H'], 'E.cy stands for E');
  assert.match(r2.warnings.join(' '), /E\.cy, F/);
  assert.throws(() => s.tools.edit([{ op: 'createGlyphs', args: { chars: 'Z-A' } }]), /runs backwards/);
});

test('createGlyphs reads ranges, single characters, a literal hyphen and composed characters', () => {
  const run = (chars) => runStepsOnFont(registry, createSampleFont(), 'm-light', [{ op: 'createGlyphs', args: { chars } }]).created;
  assert.deepEqual(run('a-c x- 0-1'), ['a', 'b', 'c', 'x', 'hyphen', 'zero', 'one']);
  assert.deepEqual(run('--a'), ['hyphen', 'a'], 'a hyphen next to a hyphen is never a range end');
  assert.deepEqual(run('x--'), ['x', 'hyphen']);
  assert.deepEqual(run('e\u0301'), ['eacute'], 'a decomposed é is one character');
  assert.throws(() => run('\ud800'), /surrogate/);
});

test('createGlyphs: a proposal accepted after another glyph took one of its code points is run again on the font as it is', async () => {
  const s = createSession({ font: createSampleFont() });
  const p = s.asAgent(() => s.tools.edit([{ op: 'createGlyphs', args: { chars: 'a-z' } }], { why: 'lowercase' }));
  assert.ok(p.proposal);
  s.tools.edit([{ op: 'createGlyph', args: { glyph: 'b.alt', unicodes: [0x62] } }], { why: 'an alternate' });
  await runCommand(s, `accept ${p.proposal}`);
  const holders = Object.values(s.font.glyphs).filter((g) => (g.unicodes ?? []).includes(0x62)).map((g) => g.name);
  assert.deepEqual(holders, ['b.alt'], 'no second glyph takes U+0062');
});

test('createGlyphs: a prepared set saves and reopens with its code points, and the drawn glyphs keep their outlines', async () => {
  const { createMemoryFS } = await import('../src/store/fs.js');
  const { saveProject, loadProject } = await import('../src/store/project.js');
  const s = createSession({ font: createSampleFont() });
  const p = s.asAgent(() => s.tools.edit([{ op: 'createGlyphs', args: { chars: 'A-Za-z' } }], { why: 'letters' }));
  await runCommand(s, `accept ${p.proposal}`);
  const fs = createMemoryFS();
  await saveProject(fs, s.font);
  const { font } = await loadProject(fs);
  assert.deepEqual(font.glyphs.A.unicodes, [0x41]);
  assert.deepEqual(font.glyphs.a.unicodes, [0x61]);
  assert.equal(Object.keys(font.glyphs).length, Object.keys(s.font.glyphs).length);
  assert.deepEqual(font.glyphs.o.layers['m-bold'].paths.map((x) => x.points.length), s.font.glyphs.o.layers['m-bold'].paths.map((x) => x.points.length));
});

test('planGlyphSet, the plan the Grid previews: missing, existing (under any name) and conflicts, before anything is written', async () => {
  const { planGlyphSet } = await import('../src/core/unicode.js');
  const font = createSampleFont();
  font.glyphs['o.alt'] = { name: 'o.alt', unicodes: [], layers: {} };
  font.glyphs.p = { name: 'p', unicodes: [], layers: {} };
  const plan = planGlyphSet(font, 'n-q');
  assert.deepEqual(plan.missing.map((x) => x.name), ['q']);
  assert.deepEqual(plan.existing.map((x) => x.name), ['n', 'o']);
  assert.deepEqual(plan.conflicts.map((x) => x.message), ['p exists with no code point, not U+0070']);
  assert.equal(Object.keys(font.glyphs).length, 5, 'planning writes nothing');
  assert.throws(() => planGlyphSet(font, ''), /give characters/);
});

test('a step that gives both the old and the new argument name is refused, not silently merged', () => {
  // From the review of #256: name and glyph together used to collapse to whichever came last,
  // so deleteGlyph { glyph: 'o', name: 'v' } deleted v.
  const font = createSampleFont();
  for (const step of [{ op: 'deleteGlyph', args: { glyph: 'o', name: 'v' } }, { op: 'renameGlyph', args: { glyph: 'n', name: 'o', to: 'x' } }]) {
    assert.throws(() => registry.apply(font, step), /name and glyph name the same argument/);
    assert.throws(() => runStepsOnFont(registry, font, 'm-light', [step]), /name and glyph name the same argument/);
  }
  assert.ok(registry.apply(font, { op: 'deleteGlyph', args: { name: 'o' } }).font, 'the old name alone still works');
});

test('renameGlyphs: an empty find appends to every name, keeps the order, and later steps follow', () => {
  const font = createSampleFont();
  const r = runStepsOnFont(registry, font, 'm-light', [
    { op: 'renameGlyphs', args: { glyphs: ['n', 'o'], find: '', replace: '.ss01' } },
    { op: 'setWidth', glyph: 'o.ss01', args: { width: 500 } },
  ], { defaultGlyph: 'v' });
  assert.deepEqual(Object.keys(r.font.glyphs), ['n.ss01', 'o.ss01', 'v']);
  assert.deepEqual(r.renamed, { n: 'n.ss01', o: 'o.ss01' });
  assert.equal(r.font.glyphs['o.ss01'].layers['m-light'].width, 500);
  assert.equal(r.font.glyphs['n.ss01'].layers['m-bold'].glyph, 'n.ss01');
});

test('renameGlyphs: a regex with a back-reference, and a name with no match is kept with a warning', () => {
  const font = createSampleFont();
  const r = registry.apply(font, { op: 'renameGlyphs', args: { glyphs: ['n', 'o', 'v'], find: '^([no])$', replace: '\\1.sc', regex: true } });
  assert.deepEqual(Object.keys(r.font.glyphs), ['n.sc', 'o.sc', 'v']);
  assert.equal(r.warnings.find((w) => w.code === 'unchanged')?.message, '1 name had no match and kept: v');
  // A $ in replace is text, not a JavaScript replacement pattern; back-references are written \\1 as in Glyphs.
  const dollar = registry.apply(font, { op: 'renameGlyphs', args: { glyphs: ['n'], find: '(n)', replace: '$1$&\\1', regex: true } });
  assert.deepEqual(Object.keys(dollar.font.glyphs), ['$1$&n', 'o', 'v']);
});

test('renameGlyphs: every match in a name is replaced, plain and regex, as in Glyphs; a glyph listed twice is renamed once', () => {
  const font = registry.apply(createSampleFont(), { op: 'renameGlyph', args: { glyph: 'n', to: 'a.alt.alt' } }).font;
  const plain = registry.apply(font, { op: 'renameGlyphs', args: { glyphs: ['a.alt.alt'], find: '.alt', replace: '.ss01' } });
  assert.deepEqual(Object.keys(plain.font.glyphs), ['a.ss01.ss01', 'o', 'v']);
  const rx = registry.apply(font, { op: 'renameGlyphs', args: { glyphs: ['a.alt.alt'], find: '\\.(al)t', replace: '.\\1x', regex: true } });
  assert.deepEqual(Object.keys(rx.font.glyphs), ['a.alx.alx', 'o', 'v']);
  const twice = registry.apply(font, { op: 'renameGlyphs', args: { glyphs: ['o', 'o'], find: '', replace: '.sc' } });
  assert.deepEqual(twice.info.renamed, { o: 'o.sc' });
});

test('renameGlyphs and renameGlyph: names that are Object.prototype keys are not glyphs and no glyph may take one, and \\N beyond the groups is refused', () => {
  const font = createSampleFont();
  const refuse = (op, args, re) => assert.throws(() => registry.apply(font, { op, args }), re);
  refuse('renameGlyphs', { glyphs: ['constructor'], find: '', replace: '.alt' }, /constructor does not exist/);
  refuse('renameGlyph', { glyph: 'constructor', to: 'x' }, /no glyph constructor/);
  refuse('renameGlyphs', { glyphs: ['n'], find: 'n', replace: 'toString' }, /n would become "toString": a glyph name cannot be toString/);
  refuse('renameGlyph', { glyph: 'n', to: 'toString' }, /cannot be toString/);
  refuse('renameGlyph', { glyph: 'n', to: '__proto__' }, /cannot be __proto__/);
  refuse('renameGlyphs', { glyphs: ['n'], find: 'n', replace: '__proto__' }, /n would become "__proto__": a glyph name cannot be __proto__/);
  refuse('createGlyph', { glyph: '__proto__' }, /cannot be __proto__/);
  refuse('createGlyph', { glyph: 'constructor' }, /cannot be constructor/);
  refuse('renameGlyphs', { glyphs: ['n'], find: '(n)', replace: '\\2', regex: true }, /replace refers to \\2, but find has 1 bracketed group/);
  refuse('renameGlyphs', { glyphs: ['n'], find: 'n', replace: 'x\\0', regex: true }, /replace refers to \\0, but find has 0 bracketed groups/);
  assert.deepEqual(Object.keys(font.glyphs), ['n', 'o', 'v']);
});

test('renameGlyphs: components and kerning follow; a chain is refused, since one edit reports its renames as one map', async () => {
  const setup = runStepsOnFont(registry, createSampleFont(), 'm-light', [
    { op: 'renameGlyph', args: { glyph: 'n', to: 'one' } },
    { op: 'renameGlyph', args: { glyph: 'o', to: 'one.ss01' } },
    { op: 'addComponent', glyph: 'v', args: { base: 'one', x: 0, y: 0 }, allMasters: true },
    { op: 'addComponent', glyph: 'v', args: { base: 'one.ss01', x: 300, y: 0 }, allMasters: true },
    { op: 'setKerningPair', args: { first: 'one', second: 'one.ss01', value: -20 } },
  ], { defaultGlyph: 'v' });
  const font = setup.font;
  assert.throws(() => registry.apply(font, { op: 'renameGlyphs', args: { glyphs: ['one', 'one.ss01'], find: 'one', replace: 'one.ss01' } }),
    /one would become one\.ss01, which this batch also renames; rename them in two steps/);
  const r = runStepsOnFont(registry, font, 'm-light', [
    { op: 'renameGlyphs', args: { glyphs: ['one', 'one.ss01'], find: 'one', replace: 'uni' } },
    { op: 'setWidth', args: { width: 444 } },
  ], { defaultGlyph: 'one' });
  assert.deepEqual(Object.keys(r.font.glyphs), ['uni', 'uni.ss01', 'v']);
  assert.equal(r.font.glyphs.uni.layers['m-light'].width, 444, 'the glyph in view follows its own new name, once');
  assert.deepEqual(r.font.glyphs.v.layers['m-light'].components.map((c) => c.base), ['uni', 'uni.ss01']);
  assert.deepEqual(r.results[0].componentsUpdated, ['v']);
  assert.match(JSON.stringify(r.font.masters.map((m) => m.kerning ?? null).concat(r.font.kerning ?? null)), /uni\.ss01/);
  // In a session the view follows and the batch undoes as one step.
  const s = createSession({ font: createSampleFont(), glyph: 'o' });
  await runCommand(s, 'edit [{"op":"renameGlyphs","args":{"glyphs":["n","o"],"find":"","replace":".sc"}}] -- Small caps');
  assert.equal(s.state.glyph, 'o.sc');
  await runCommand(s, 'undo');
  assert.deepEqual(Object.keys(s.font.glyphs), ['n', 'o', 'v']);
  assert.equal(s.state.glyph, 'o');
});

test('a rename reaches the skip-export list, the designspace rules and derived swaps, and undo puts them back (#609)', async () => {
  const SKIP = 'public.skipExportGlyphs';
  const make = (/** @type {boolean} */ inLib) => {
    const font = /** @type {any} */ (createSampleFont());
    font.masters = font.masters.map((/** @type {any} */ m) => ({ ...m, ufo: { ...m.ufo, lib: { ...m.ufo?.lib, [SKIP]: ['n', 'o'], other: ['n'] } } }));
    const rules = '<rules processing="last">\n  <rule name="n">\n    <conditionset><condition name="wght" minimum="500"/></conditionset>\n    <sub name="n" with="v"/>\n    <sub name="v" with="n"/>\n    <sub name=\'o\' with=\'n\'/>\n  </rule>\n</rules>';
    const lib = `<lib>\n  <dict>\n    <key>a</key><string>n</string>\n    <key>${SKIP}</key>\n    <array>\n      <string>n</string>\n      <string>o</string>\n    </array>\n  </dict>\n</lib>`;
    font.designspace = { ...font.designspace, extra: inLib ? [rules, lib] : [rules] };
    font.settings = { font: { derivedStyles: { [font.masters[0].id]: { angle: 9, swaps: [['n', 'o'], ['v', 'n']] } } }, agent: {} };
    return createSession({ font, glyph: 'n' });
  };
  /** Everything that lists names, as the app reads it. @param {any} font */
  const read = (font) => ({
    skip: [...skipExportGlyphs(font)], libs: font.masters.map((/** @type {any} */ m) => m.ufo.lib[SKIP]), other: font.masters.map((/** @type {any} */ m) => m.ufo.lib.other),
    subs: readRules(font).rules.flatMap((r) => r.subs), rule: /<rule name="([^"]*)"/.exec(font.designspace.extra[0])?.[1], condition: /<condition name="([^"]*)"/.exec(font.designspace.extra[0])?.[1],
    key: /<key>a<\/key><string>([^<]*)/.exec(font.designspace.extra[1] ?? '')?.[1], swaps: Object.values(font.settings.font.derivedStyles).map((/** @type {any} */ r) => r.swaps),
  });
  for (const inLib of [true, false]) {
    for (const step of [{ op: 'renameGlyph', args: { glyph: 'n', to: 'm' } }, { op: 'renameGlyphs', args: { glyphs: ['n'], find: 'n', replace: 'm' } }]) {
      const s = make(inLib);
      const before = read(s.font);
      s.tools.edit([step], { why: 'Test' });
      assert.deepEqual(read(s.font), { ...before, skip: ['m', 'o'], libs: [['m', 'o'], ['m', 'o']], subs: [['m', 'v'], ['v', 'm'], ['o', 'm']], swaps: [[['m', 'o'], ['v', 'm']]] }, `${step.op} ${inLib}`);
      await runCommand(s, 'undo');
      assert.deepEqual(read(s.font), before, `${step.op} undone`);
    }
  }
  // Names XML must escape, and lists written with entities or a comment, are read and written as the parser does.
  const x = make(true);
  x.font.designspace = { ...x.font.designspace, extra: x.font.designspace.extra.map((/** @type {string} */ t) => t.replaceAll('<string>n</string>\n      <string>o', '<!-- kept --><string>&#110;</string>\n      <string>o').replace('<array>', '<!-- list --> <array>')) };
  x.tools.edit([{ op: 'renameGlyph', args: { glyph: 'n', to: `n'"&<>` } }], { why: 'Test' });
  assert.deepEqual([...skipExportGlyphs(x.font)], [`n'"&<>`, 'o']);
  assert.deepEqual(readRules(x.font).rules.flatMap((r) => r.subs), [[`n'"&<>`, 'v'], ['v', `n'"&<>`], ['o', `n'"&<>`]]);
  x.tools.edit([{ op: 'renameGlyph', args: { glyph: `n'"&<>`, to: 'm' } }], { why: 'Test' });
  assert.deepEqual(read(x.font).subs, [['m', 'v'], ['v', 'm'], ['o', 'm']]);
  // A proposal that changes the list cannot be accepted in part: the list would name a glyph that kept its name.
  const p = make(false);
  p.font.designspace = { ...p.font.designspace, extra: [] };
  p.font.settings = { font: {}, agent: {} };
  const made = /** @type {any} */ (p.tools.edit([{ op: 'renameGlyphs', args: { glyphs: ['n', 'v'], find: '', replace: '.alt' } }], { why: 'Test', propose: true }));
  assert.throws(() => p.tools.commit(made.proposal, { glyphs: ['v', 'v.alt'] }), /glyphs left out of the export.*accept or reject it whole/);
  p.tools.commit(made.proposal);
  assert.deepEqual([...skipExportGlyphs(p.font)], ['n.alt', 'o']);
  // Only the designspace names it: whole too, and said as what it is, with no list of names in the preview.
  const d = make(true);
  d.font.masters = d.font.masters.map((/** @type {any} */ m) => ({ ...m, ufo: undefined }));
  d.font.settings = { font: {}, agent: {} };
  const inText = /** @type {any} */ (d.tools.edit([{ op: 'renameGlyphs', args: { glyphs: ['n', 'v'], find: '', replace: '.alt' } }], { why: 'Test', propose: true }));
  assert.throws(() => d.tools.commit(inText.proposal, { glyphs: ['v', 'v.alt'] }), /changes designspace settings together.*the glyph edits were made against these values/);
  assert.deepEqual(fieldLines(d.font, d.state.proposals.get(inText.proposal)?.fields), ['designspace settings changed']);
  // A rename proposed before another rename still lands, whichever lists both change.
  const w = make(true);
  const open = /** @type {any} */ (w.tools.edit([{ op: 'renameGlyph', args: { glyph: 'n', to: 'q' } }], { why: 'Test', propose: true }));
  assert.ok(fieldLines(w.font, w.state.proposals.get(open.proposal)?.fields).some((l) => l.endsWith('glyphs left out of the export changed')));
  w.tools.edit([{ op: 'renameGlyph', args: { glyph: 'o', to: 'zero' } }], { why: 'Test' });
  w.tools.commit(open.proposal);
  assert.deepEqual([read(w.font).skip, read(w.font).swaps], [['q', 'zero'], [[['q', 'zero'], ['v', 'q']]]]);
  // A rename of a glyph no list names replaces none of them.
  const s = make(true);
  s.tools.edit([{ op: 'createGlyph', args: { glyph: 'x.alt', width: 500 } }], { why: 'Test' });
  const { masters, designspace } = s.font;
  s.tools.edit([{ op: 'renameGlyph', args: { glyph: 'x.alt', to: 'x.ss01' } }], { why: 'Test' });
  assert.equal(s.font.designspace, designspace);
  assert.deepEqual(s.font.masters.map((/** @type {any} */ m, /** @type {number} */ i) => m.ufo === masters[i].ufo), masters.map(() => true));
  // The exported font leaves the renamed glyph out, as it did before.
  const t = make(true);
  for (const g of ['o']) t.tools.edit([{ op: 'renameGlyph', args: { glyph: g, to: 'zero' } }], { why: 'Test' });
  t.font.designspace = { ...t.font.designspace, extra: t.font.designspace.extra.slice(1) };
  const { fonts } = await compileFonts(t.font, { format: 'otf', masters: true });
  const { glyphs } = opentype.parse(new Uint8Array(fonts[0].bytes).buffer);
  const names = Array.from({ length: glyphs.length }, (_, i) => glyphs.get(i).name);
  assert.ok(names.includes('v') && !names.includes('zero') && !names.includes('n'), names.join());
});

test('a rename reaches intermediate and smart layers: their own glyph and the components they place, and undo puts them back (#606)', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const made = /** @type {any} */ (s.tools.edit([
    { op: 'createGlyph', args: { glyph: 'nn', width: 600 } },
    { op: 'addComponent', glyph: 'nn', args: { base: 'n' } },
    { op: 'addIntermediate', args: { glyph: 'nn', master: 'Light', location: { wght: 500 } } },
    { op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 500 } } },
    { op: 'createGlyph', args: { glyph: '_part.n', width: 600 } },
    { op: 'addComponent', glyph: '_part.n', args: { base: 'n' } },
    { op: 'addGlyphAxis', args: { glyph: '_part.n', name: 'Height', min: 0, max: 100 } },
    { op: 'addSmartLayer', args: { glyph: '_part.n', location: { Height: 0 } } },
  ], { why: 'Test' }));
  assert.equal(made.applied, true, JSON.stringify(made).slice(0, 300));
  /** Every layer of a glyph, whatever kind. @param {any} g @returns {any[]} */
  const all = (g) => [...Object.values(g.layers), ...Object.values(g.intermediates ?? {}), ...Object.values(g.smartLayers ?? {}).flat()];
  const bases = (/** @type {string} */ name) => all(s.font.glyphs[name]).map((l) => (l.components ?? []).map((/** @type {any} */ c) => c.base).join());
  assert.deepEqual([bases('nn').length, bases('_part.n').length], [3, 4], 'two masters and an intermediate; two masters and two smart layers');
  for (const step of [{ op: 'renameGlyph', args: { glyph: 'n', to: 'm' } }, { op: 'renameGlyphs', args: { glyphs: ['n'], find: 'n', replace: 'm' } }]) {
    s.tools.edit([step], { why: 'Test' });
    for (const g of ['nn', '_part.n']) assert.ok(bases(g).every((b) => b === 'm'), `${step.op} ${g}: ${bases(g)}`);
    assert.ok(all(s.font.glyphs.m).length === 3 && all(s.font.glyphs.m).every((l) => l.glyph === 'm'), `${step.op}: its own layers carry the new name`);
    await runCommand(s, 'undo');
    for (const g of ['nn', '_part.n']) assert.ok(bases(g).every((b) => b === 'n'), `${step.op} undone, ${g}: ${bases(g)}`);
  }
  // A glyph only an intermediate layer places cannot be deleted from under it.
  const font = structuredClone(s.font);
  for (const g of ['nn', '_part.n']) for (const l of Object.values(font.glyphs[g].layers)) delete l.components;
  const onlySmart = structuredClone(font);
  for (const ls of Object.values(font.glyphs['_part.n'].smartLayers)) for (const l of ls) delete l.components;
  assert.throws(() => registry.apply(font, { op: 'deleteGlyph', args: { glyph: 'n' } }), /: nn uses n as a component/);
  // Nor one that only a smart layer places.
  for (const l of Object.values(onlySmart.glyphs.nn.intermediates)) delete l.components;
  assert.throws(() => registry.apply(onlySmart, { op: 'deleteGlyph', args: { glyph: 'n' } }), /: _part\.n uses n as a component/);
  // A glyph with smart layers takes its own new name on them too.
  s.tools.edit([{ op: 'renameGlyph', args: { glyph: '_part.n', to: '_part.m' } }], { why: 'Test' });
  assert.deepEqual(all(s.font.glyphs['_part.m']).map((l) => l.glyph), Array(4).fill('_part.m'));
});

test('renameGlyphs: all or nothing; a clash, two names into one, a bad name or a missing glyph refuses the whole batch', () => {
  const font = createSampleFont();
  const refuse = (args, re) => assert.throws(() => registry.apply(font, { op: 'renameGlyphs', args }), re);
  refuse({ glyphs: ['n', 'o'], find: 'n', replace: 'v' }, /n would become v, which already exists/);
  refuse({ glyphs: ['n', 'o'], find: '^.$', replace: 'x', regex: true }, /n and o would both become x/);
  refuse({ glyphs: ['n'], find: 'n', replace: 'n/a' }, /n would become "n\/a": a glyph name cannot contain \//);
  refuse({ glyphs: ['n', 'Q'], find: '', replace: '.alt' }, /Q does not exist/);
  refuse({ glyphs: ['n'], find: '(', replace: 'x', regex: true }, /Invalid regular expression/);
  assert.deepEqual(Object.keys(font.glyphs), ['n', 'o', 'v']);
});
