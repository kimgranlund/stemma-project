// Intermediate layers (Glyphs brace layers, designspace sparse layer sources), issue #234:
// the model and store round trip, blending through them, static instances, deleting their master.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layerBounds, makeLayer, layerInView, masterOfTarget, targetLabel, targetSpelling, sourceTargets } from '../src/core/model.js';
import { layersModel } from '../src/ui/panels/layers.js';
import { spacingModel, spacingSteps } from '../src/ui/panels/spacingModel.js';
import { infoModel } from '../src/ui/infoModel.js';
import { proofLines } from '../src/ui/sceneViews.js';
import { lineEntries, masterEntries } from '../src/core/scenes.js';
import { measureLayer } from '../src/measure/index.js';
import { glyphAt, glyphSources } from '../src/core/interpolate.js';
import { correspondence } from '../src/core/correspondence.js';
import { boxesOf, sameWay } from '../src/core/inStep.js';
import { pointInPolygon } from '../src/core/geometry.js';
import { readSources, writeSources, designAxes } from '../src/store/ufo.js';
import { resolveExportTarget } from '../src/export/sources.js';
import { compileVariable } from '../src/export/variable.js';
import { shaper } from './support/harfbuzz.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { forAllMasters } from '../src/core/compose.js';
import { registry } from '../src/kernel/index.js';
import { liveLayer, treatmentEnv } from '../src/treatments/index.js';
import { movedPaths } from '../src/treatments/firstMaster.js';
import { pairedElsewhere, pairedStart } from '../src/treatments/fillLines.js';
import { inkOutline } from '../src/pathops/index.js';
import { runCommand } from '../src/agent/cli.js';

const metrics = { ascender: 750, capHeight: 700, xHeight: 500, baseline: 0, descender: -250 };
const rect = (x, y, w, h) => ({ closed: true, points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] });

/** Light at wght 300 (default), Bold at 700; s has an intermediate at 500 that is narrower than the midpoint; o has none. */
function braceFont() {
  const s = (m, w, stem) => makeLayer('s', m, w, [rect(50, 0, stem, 500)]);
  const o = (m, w) => makeLayer('o', m, w, [rect(40, 0, w - 80, 500)]);
  return {
    familyName: 'Brace', unitsPerEm: 1000, rev: 0, defaultMaster: 'Light',
    masters: [
      { id: 'Light', name: 'Light', location: { wght: 300 }, metrics: { ...metrics } },
      { id: 'Bold', name: 'Bold', location: { wght: 700 }, metrics: { ...metrics } },
    ],
    designspace: {
      axes: [{ id: 'axis1', tag: 'wght', name: 'Weight', minimum: 300, default: 300, maximum: 700, inner: '' }], instances: [], extra: [], extraSources: [],
      intermediates: [{ id: 'i1', name: '{500}', master: 'Light', location: { wght: 500 } }],
    },
    glyphs: {
      s: { name: 's', unicodes: [0x73], layers: { Light: s('Light', 400, 60), Bold: s('Bold', 600, 160) }, intermediates: { i1: s('Light', 450, 90) } },
      o: { name: 'o', unicodes: [0x6f], layers: { Light: o('Light', 500), Bold: o('Bold', 700) } },
    },
  };
}

const xs = (layer) => layer.paths[0].points.map((p) => Math.round(p.x * 1000) / 1000);

test('intermediates: a glyph blends through its intermediate layer; other glyphs keep the masters alone', () => {
  const font = braceFont();
  const axes = designAxes(font);
  const at500 = glyphAt(font, 's', { wght: 500 }, { axes });
  assert.equal(at500.layer.width, 450, 'at the intermediate the glyph is its drawing there');
  assert.deepEqual(xs(at500.layer), [50, 140, 140, 50]);
  assert.deepEqual(at500.weights, { '{500}': 1 });
  const at400 = glyphAt(font, 's', { wght: 400 }, { axes });
  assert.equal(at400.layer.width, 425, 'halfway between Light and the intermediate, not a quarter of the way to Bold (450)');
  assert.deepEqual(at400.sources.map((s) => s.label).sort(), ['Light', '{500}']);
  assert.equal(glyphAt(font, 'o', { wght: 500 }, { axes }).layer.width, 600, 'a glyph with no intermediate layer interpolates as before');
  assert.deepEqual(glyphSources(font, font.glyphs.s).map((s) => s.label), ['Light', 'Bold', '{500}']);
});

test('intermediates: a static instance at or near the intermediate draws through it', () => {
  const font = braceFont();
  const r = resolveExportTarget(font, { kind: 'instance', location: { wght: 500 } });
  assert.equal(r.layers.s.width, 450);
  assert.equal(r.layers.o.width, 600);
  assert.equal(r.problems.length, 0);
});

test('intermediates: written as glyphsLib writes a brace layer, a UFO layer and a sparse <source layer>, and read back', () => {
  const { files, designspace } = writeSources(braceFont(), 'sources');
  const ds = files.get(designspace);
  assert.match(ds, /<source filename="Brace-Light\.ufo" layer="\{500\}">\s*<location>\s*<dimension name="Weight" xvalue="500"\/>/);
  assert.doesNotMatch(ds, /intermediateIds/, 'ids a reader would assign are not written');
  const layers = files.get('sources/Brace-Light.ufo/layercontents.plist');
  assert.match(layers, /<string>\{500\}<\/string>\s*<string>glyphs\.[^<]+<\/string>/);
  const back = readSources(files, designspace).font;
  assert.deepEqual(back.designspace.intermediates.map(({ id, name, master, location }) => ({ id, name, master, location })), [{ id: 'i1', name: '{500}', master: 'Light', location: { wght: 500 } }]);
  assert.equal(back.glyphs.s.intermediates.i1.width, 450);
  assert.equal(back.glyphs.s.intermediates.i1.masterId, 'Light');
  assert.equal(back.glyphs.o.intermediates, undefined);
  assert.equal(back.masters[0].ufo.layers.length, 0, 'the intermediate is not also kept as a plain UFO layer');
  assert.equal(back.designspace.extraSources.length, 0);
  // Written and read again, nothing changes (the first read adds the guessed category to each glif).
  const again = writeSources(back, 'sources').files;
  const third = writeSources(readSources(again, designspace).font, 'sources').files;
  assert.deepEqual([...third.keys()].sort(), [...again.keys()].sort());
  for (const [p, t] of again) assert.equal(third.get(p), t, p);
});

test('intermediates: a sparse layer source in a UFO that is not a master is kept as written', () => {
  const { files, designspace } = writeSources(braceFont(), 'sources');
  const ds = files.get(designspace).replace('filename="Brace-Light.ufo" layer="{500}"', 'filename="Other.ufo" layer="{500}"');
  files.set(designspace, ds);
  const back = readSources(files, designspace).font;
  assert.equal(back.designspace.intermediates, undefined);
  assert.equal(back.designspace.extraSources.length, 1);
  assert.match(back.designspace.extraSources[0], /Other\.ufo/);
});

test('intermediates: deleting a master deletes its intermediates, and undo brings them back', () => {
  const font = braceFont();
  font.designspace.intermediates[0].master = 'Bold';
  font.glyphs.s.intermediates.i1.masterId = 'Bold';
  const s = createSession({ font });
  const r = s.tools.edit([{ op: 'deleteMaster', args: { master: 'Bold' } }], { why: 'Drop Bold' });
  assert.equal(r.applied, true);
  assert.deepEqual(s.font.designspace.intermediates, []);
  assert.equal(s.font.glyphs.s.intermediates, undefined);
  s.tools.history('undo');
  assert.equal(s.font.designspace.intermediates.length, 1);
  assert.equal(s.font.glyphs.s.intermediates.i1.width, 450);
});

test('intermediates: .glyphs brace layers come in as intermediates and go back out as brace layers', async () => {
  const { readFile } = await import('node:fs/promises');
  const { readGlyphs } = await import('../src/store/glyphsApp/readGlyphs.js');
  const { writeGlyphs } = await import('../src/store/glyphsApp/writeGlyphs.js');
  const text = await readFile(new URL('./fixtures/glyphs/GlyphsUnitTestSans3.glyphs', import.meta.url), 'utf8');
  const r = readGlyphs(text, { fileName: 'GlyphsUnitTestSans3.glyphs' });
  assert.equal(r.report.notImported['brace layers'], undefined, 'brace layers are no longer listed as not imported');
  const font = readSources(r.tree, r.designspace).font;
  const pick = (f) => f.designspace.intermediates.map(({ name, location }) => ({ name, master: f.masters.find((m) => m.id === f.designspace.intermediates[0].master).name, location }));
  assert.deepEqual(pick(font), [{ name: '{155}', master: 'Regular', location: { wght: 155 } }]);
  assert.deepEqual(Object.values(font.glyphs).filter((g) => g.intermediates).map((g) => g.name), ['a']);
  const out = writeGlyphs(font, r.tree, '');
  assert.match(out.text, /associatedMasterId = [^;]+;\nattr = \{\ncoordinates = \(155\);\n\};\nname = "\{155\}";/);
  const back = readGlyphs(out.text, { fileName: 'again.glyphs' });
  const again = readSources(back.tree, back.designspace).font;
  assert.deepEqual(pick(again), pick(font));
  const w = (f) => f.glyphs.a.intermediates[f.designspace.intermediates[0].id];
  assert.equal(w(again).width, w(font).width);
  assert.deepEqual(w(again).paths.map((p) => p.points.map((q) => [q.x, q.y])), w(font).paths.map((p) => p.points.map((q) => [q.x, q.y])));
});

test('intermediates: the variable font varies a glyph through its intermediate, and a glyph drawn out of it too, as fontmake does', async () => {
  const hb = await import('harfbuzzjs');
  const { compileVariable } = await import('../src/export/variable.js');
  const font = braceFont();
  // so: a contour of its own plus s as a component, so it is drawn out (decomposed) and its s part follows s's intermediate.
  const so = (m) => ({ ...makeLayer('so', m, 700, [rect(500, 0, 50, 500)]), components: [{ id: 'c1', base: 's', transform: [1, 0, 0, 1, 0, 0] }] });
  font.glyphs.so = { name: 'so', unicodes: [0x24], layers: { Light: so('Light'), Bold: so('Bold') } };
  const v = await compileVariable(font, {});
  assert.ok([...v.notes].some((n) => /1 intermediate layer \(\{500\}\) vary 1 glyphs/.test(n)), [...v.notes].join('\n'));
  const face = new hb.Face(new hb.Blob(v.font.bytes));
  const at = (wght) => {
    const f = new hb.Font(face);
    f.setVariations([new hb.Variation('wght', wght)]);
    const s = f.glyphFromName('s'), so2 = f.glyphFromName('so');
    return { s: f.glyphHAdvance(s), sBox: f.glyphExtents(s).width, so: f.glyphToPath(so2) };
  };
  assert.deepEqual([300, 400, 500, 700].map((w) => at(w).s), [400, 425, 450, 600], 's advances through {500}: halfway between Light and it at 400');
  assert.deepEqual([300, 400, 500, 700].map((w) => at(w).sBox), [60, 75, 90, 160], 's stem width');
  // so's drawn-out s stem is 90 wide at 500 (its right edge at x 140), as s is there, not the masters' midpoint (x 160).
  const xs = (path) => [...path.matchAll(/[ML](-?[\d.]+),/g)].map((m) => Number(m[1]));
  assert.ok(xs(at(500).so).includes(140), at(500).so);
  assert.ok(!xs(at(500).so).includes(160), at(500).so);
  assert.ok(xs(at(400).so).includes(125), at(400).so);
});

test('intermediates: addIntermediate draws the glyph as it blends there, and its points are edited by address', () => {
  const s = createSession({ font: braceFont() });
  const r = s.tools.edit([{ op: 'addIntermediate', args: { glyph: 'o', master: 'Light', location: { wght: 400 } } }], { why: 'Brace o' });
  assert.equal(r.applied, true, JSON.stringify(r));
  const im = s.font.designspace.intermediates.find((x) => x.name === '{400}');
  assert.deepEqual({ id: im.id, master: im.master, location: im.location }, { id: 'i2', master: 'Light', location: { wght: 400 } });
  const o = s.font.glyphs.o.intermediates.i2;
  assert.equal(o.width, 550, 'o blends halfway from Light (500) to its midpoint at 500 (600)');
  assert.deepEqual(xs(o), [40, 510, 510, 40]);
  assert.deepEqual(o.paths[0].points.map((p) => p.id), s.font.glyphs.o.layers.Light.paths[0].points.map((p) => p.id), 'the master\'s point ids');
  // s at 500 joins the existing {500} rather than making a second one; s already has one there.
  assert.throws(() => s.tools.edit([{ op: 'addIntermediate', args: { glyph: 's', master: 'Light', location: { wght: 500 } } }], { why: 'again' }), /already has the intermediate layer \{500\} \(i1\) there/);
  // o's right side at {400} moves 20 by address; the masters stay.
  const p = o.paths[0];
  const right = p.points.filter((q) => q.x === 510).map((q) => `o/Light~i2/${p.id}/${q.id}`);
  assert.equal(s.tools.edit([{ op: 'moveNodes', args: { ids: right, dx: 20, dy: 0 } }], { why: 'widen o at 400' }).applied, true);
  assert.deepEqual(xs(s.font.glyphs.o.intermediates.i2), [40, 530, 530, 40]);
  assert.deepEqual(xs(s.font.glyphs.o.layers.Light), [40, 460, 460, 40]);
  // Static instance at 400 draws o's intermediate.
  assert.equal(resolveExportTarget(s.font, { kind: 'instance', location: { wght: 400 } }).layers.o.paths[0].points[1].x, 530);
});

test('intermediates: a new layer keeps the live treatments, so the glyph still blends (#604)', async () => {
  for (const copy of ['interpolate', 'master']) {
    const s = createSession({ font: createSampleFont(), glyph: 'n' });
    s.tools.edit([{ op: 'attachTreatment', args: { type: 'inkTrap', target: { node: 'n19' }, params: { depth: 20 } } }], { why: 'Test', allMasters: true });
    const read = async () => /** @type {any} */ (await s.tools.interpolate('n', { at: ['wght=600'] }));
    const before = await read();
    s.tools.edit([{ op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 500 }, copy } }], { why: 'Test' });
    const g = s.font.glyphs.n;
    const made = /** @type {any} */ (Object.values(g.intermediates ?? {})[0]);
    const own = g.layers[made.masterId];
    assert.equal(own.treatments?.length, 1, copy);
    assert.deepEqual(made.treatments, own.treatments, copy);
    assert.notEqual(made.treatments, own.treatments);
    assert.deepEqual(made.paths.map((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => q.id)), own.paths.map((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => q.id)), copy);
    const after = await read();
    assert.doesNotMatch(JSON.stringify(after), /"problem"/, copy);
    // The trap is now drawn at wght 500 too, not blended there, so the area may move by a hair.
    const area = (/** @type {any} */ r) => Number(/"area":([\d.]+)/.exec(JSON.stringify(r))?.[1]);
    if (copy === 'interpolate') assert.ok(area(before) > 0 && Math.abs(area(after) / area(before) - 1) < 0.001, `${area(before)} then ${area(after)}`);
    await compileVariable(s.font);
  }
});

test('intermediates: a new layer takes ids and treatments from a layer the blend uses there, and warns where treatments differ (#604)', async () => {
  const trap = (/** @type {number} */ depth) => ({ id: 't1', type: 'inkTrap', target: { node: 'n1' }, params: { depth } });
  /** braceFont with a third master, Black at 900, and no intermediate; the middle of Bold and Black leaves Light out. */
  const three = () => {
    const f = /** @type {any} */ (braceFont());
    f.masters.push({ id: 'Black', name: 'Black', location: { wght: 900 }, metrics: { ...metrics } });
    f.designspace.axes[0].maximum = 900;
    f.designspace.intermediates = [];
    delete f.glyphs.s.intermediates;
    f.glyphs.s.layers.Black = makeLayer('s', 'Black', 700, [rect(50, 0, 220, 500)]);
    f.glyphs.o.layers.Black = makeLayer('o', 'Black', 800, [rect(40, 0, 720, 500)]);
    return f;
  };
  const add = (/** @type {any} */ font, /** @type {number} */ wght, master = 'Light') => {
    const s = createSession({ font, glyph: 's' });
    const r = /** @type {any} */ (s.tools.edit([{ op: 'addIntermediate', args: { glyph: 's', master, location: { wght } } }], { why: 'Test' }));
    return { s, r, layer: /** @type {any} */ (Object.values(s.font.glyphs.s.intermediates ?? {})[0]) };
  };
  // Light takes no part at 800, has no trap and lists its points in another order.
  const f = three();
  for (const m of ['Bold', 'Black']) f.glyphs.s.layers[m].treatments = [trap(20)];
  const light = f.glyphs.s.layers.Light.paths[0];
  light.points = [...light.points].reverse();
  light.closed = false;
  const a = add(f, 800);
  assert.deepEqual(a.layer.treatments, [trap(20)]);
  assert.equal(a.layer.paths[0].closed, true);
  assert.deepEqual(a.layer.paths[0].points.map((/** @type {any} */ p) => p.id), a.s.font.glyphs.s.layers.Bold.paths[0].points.map((/** @type {any} */ p) => p.id));
  assert.doesNotMatch(JSON.stringify(a.r.warnings ?? []), /treatmentsFromDonor/);
  assert.equal(glyphAt(a.s.font, 's', { wght: 800 }, { axes: designAxes(a.s.font) }).problem, undefined);
  // Between Light and Bold the traps differ in depth: Light's are kept, and the op says so.
  const d = three();
  for (const [m, depth] of /** @type {[string, number][]} */ ([['Light', 20], ['Bold', 60], ['Black', 60]])) d.glyphs.s.layers[m].treatments = [trap(depth)];
  const b = add(d, 500);
  assert.deepEqual(b.layer.treatments, [trap(20)]);
  assert.match(JSON.stringify(b.r.warnings), /treatmentsFromDonor.*has Light's/);
  // A layer on Bold takes Bold's ids and Bold's trap, though Light comes first and weighs more at 500.
  const e = three();
  const bold = e.glyphs.s.layers.Bold;
  bold.paths[0].points.forEach((/** @type {any} */ p, /** @type {number} */ i) => { p.id = `n${i + 41}`; });
  bold.treatments = [{ ...trap(60), target: { node: 'n41' } }];
  e.glyphs.s.layers.Light.treatments = [trap(20)];
  const c = add(e, 500, 'Bold');
  assert.deepEqual(c.layer.paths[0].points.map((/** @type {any} */ p) => p.id), bold.paths[0].points.map((/** @type {any} */ p) => p.id));
  assert.deepEqual(c.layer.treatments, bold.treatments);
  assert.match(JSON.stringify(c.r.warnings), /treatmentsFromDonor.*has Bold's/);
});

test('intermediates: a structural edit runs in the intermediate layers too, so they stay compatible', () => {
  const s = createSession({ font: braceFont() });
  const p = s.font.glyphs.s.layers.Light.paths[0];
  const seg = 's' + p.points[1].id.slice(1);
  const r = s.tools.edit([{ op: 'insertNode', args: { segment: seg, at: { t: 0.5 } } }], { why: 'Add a node', glyph: 's' });
  assert.equal(r.applied, true, JSON.stringify(r));
  const counts = (l) => l.paths[0].points.length;
  assert.equal(counts(s.font.glyphs.s.intermediates.i1), counts(s.font.glyphs.s.layers.Light));
  assert.equal(counts(s.font.glyphs.s.intermediates.i1), counts(s.font.glyphs.s.layers.Bold));
  assert.equal(counts(s.font.glyphs.s.intermediates.i1), 5);
});

test('an intermediate layer takes no name that the sources cannot hold or would read as something else (#988)', () => {
  const at = registry.apply(createSampleFont(), { op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 500 } } }).font;
  const call = (/** @type {string} */ name) => registry.apply(at, { op: 'setIntermediate', args: { id: 'i1', name } });
  for (const [name, why] of /** @type {[string, RegExp][]} */ ([['', /needs a name.*\{500\}/], [' \u00a0', /needs a name/], ['a\nb', /control characters/], ['a\u0000', /control characters/], ['\ud800', /control characters/], ['a\u007f', /control characters/], ['a\ufffe', /control characters/], ['a\uffff', /control characters/], ['com.stemma.smart.1', /smart layers.*\{500\}/], ['com.stemma.smart.01', /smart layers/]])) assert.throws(() => call(name), why, JSON.stringify(name));
  for (const name of ['Between', '{500}', 'com.stemma.smart.', 'com.stemma.smart.1b', '\ud83d\ude00', 'é "&" <b>', 'public.background']) assert.equal(call(name).font.designspace.intermediates[0].name, name);
});

test('intermediates: setIntermediate moves one in every glyph and renames a brace name with it; deleteIntermediate takes it out and undo brings it back', () => {
  const s = createSession({ font: braceFont() });
  assert.equal(s.tools.edit([{ op: 'setIntermediate', args: { id: 'i1', location: { wght: 450 } } }], { why: 'Move' }).applied, true);
  assert.deepEqual(s.font.designspace.intermediates.map(({ id, name, location }) => ({ id, name, location })), [{ id: 'i1', name: '{450}', location: { wght: 450 } }]);
  assert.throws(() => s.tools.edit([{ op: 'setIntermediate', args: { id: 'i1', location: { wght: 700 } } }], { why: 'Onto Bold' }), /where the master Bold sits/);
  assert.equal(s.tools.edit([{ op: 'deleteIntermediate', args: { id: '{450}' } }], { why: 'Drop it' }).applied, true);
  assert.deepEqual(s.font.designspace.intermediates, []);
  assert.equal(s.font.glyphs.s.intermediates, undefined);
  assert.equal(glyphAt(s.font, 's', { wght: 500 }, { axes: designAxes(s.font) }).layer.width, 500, 's blends between its masters again');
  s.tools.history('undo');
  assert.equal(s.font.glyphs.s.intermediates.i1.width, 450);
  assert.equal(s.font.designspace.intermediates[0].name, '{450}');
});

// ---- slice 5 (#251): the intermediate layer in view on the canvas

test('intermediates: a layer target resolves to its layer, its master and its name', () => {
  const font = braceFont();
  assert.equal(layerInView(font.glyphs.s, 'Light~i1'), font.glyphs.s.intermediates.i1);
  assert.equal(layerInView(font.glyphs.s, 'Bold'), font.glyphs.s.layers.Bold);
  assert.equal(layerInView(font.glyphs.o, 'Light~i1'), undefined, 'o has no drawing at {500}');
  assert.equal(masterOfTarget('Light~i1'), 'Light');
  assert.equal(masterOfTarget('Bold'), 'Bold');
  assert.equal(targetLabel(font, 'Light~i1'), 'Light {500}');
  assert.equal(targetSpelling(font, 'Light~i1'), 'Light~i1');
  assert.deepEqual(sourceTargets(font.glyphs.s), ['Light', 'Bold', 'Light~i1']);
});

test('intermediates: with {500} in view, a canvas drag changes only that layer, as one undo step', () => {
  const s = createSession({ font: braceFont(), glyph: 's' });
  s.canvas.setMaster('Light~i1');
  assert.equal(s.state.master, 'Light~i1');
  assert.equal(s.layer, s.font.glyphs.s.intermediates.i1, 'session.layer is the layer in view');
  const p = s.layer.paths[0];
  const right = p.points.filter((q) => q.x === 140).map((q) => q.id);
  const undoBefore = s.state.undoStack.length;
  s.canvas.commitSteps([{ op: 'moveNodes', args: { ids: right, dx: 10, dy: 0 } }], 'Drag');
  assert.deepEqual(xs(s.font.glyphs.s.intermediates.i1), [50, 150, 150, 50]);
  assert.deepEqual(xs(s.font.glyphs.s.layers.Light), [50, 110, 110, 50], 'Light stays');
  assert.deepEqual(xs(s.font.glyphs.s.layers.Bold), [50, 210, 210, 50], 'Bold stays');
  assert.equal(s.state.undoStack.length, undoBefore + 1);
  s.tools.history('undo');
  assert.deepEqual(xs(s.font.glyphs.s.intermediates.i1), [50, 140, 140, 50]);
  assert.equal(s.state.master, 'Light~i1', 'undo keeps the layer in view');
  // The sidebearing and width edits of the Sidebearings pane change the intermediate's own advance.
  s.canvas.commitSteps(spacingSteps(s.font, 's', [s.state.master], 'width', { value: 470 }), 'Width');
  assert.equal(s.font.glyphs.s.intermediates.i1.width, 470);
  assert.equal(s.font.glyphs.s.layers.Light.width, 400);
});

test('intermediates: move in all masters, from an intermediate layer, moves every source of the glyph', () => {
  const s = createSession({ font: braceFont(), glyph: 's' });
  s.canvas.setMaster('Light~i1');
  s.canvas.setAllMasters(true);
  const right = s.layer.paths[0].points.filter((q) => q.x === 140).map((q) => q.id);
  s.canvas.commitSteps([{ op: 'moveNodes', args: { ids: right, dx: 10, dy: 0 } }], 'Drag');
  assert.deepEqual(xs(s.font.glyphs.s.intermediates.i1), [50, 150, 150, 50]);
  assert.deepEqual(xs(s.font.glyphs.s.layers.Light), [50, 120, 120, 50]);
  assert.deepEqual(xs(s.font.glyphs.s.layers.Bold), [50, 220, 220, 50]);
  // ...and from a master too, so the result does not depend on the layer you stood on.
  s.canvas.setMaster('Bold');
  s.canvas.commitSteps([{ op: 'moveNodes', args: { ids: right, dx: -10, dy: 0 } }], 'Drag back');
  assert.deepEqual(xs(s.font.glyphs.s.intermediates.i1), [50, 140, 140, 50]);
});

test('intermediates: opening a glyph with no layer there falls back to the master, with one note; setMaster refuses it', () => {
  const s = createSession({ font: braceFont(), glyph: 's' });
  s.canvas.setMaster('Light~i1');
  s.canvas.setGlyph('o');
  assert.equal(s.state.master, 'Light');
  assert.equal(s.state.viewNote, 'o has no {500} layer; showing Light.');
  assert.equal(s.layer, s.font.glyphs.o.layers.Light);
  assert.throws(() => s.canvas.setMaster('Light~i1'), /o has no layer at Light~i1/);
  assert.throws(() => s.canvas.setMaster('Bold~i1'), /No intermediate layer i1 in master Bold/);
  // Deleting the layer in view falls back too; undo brings the layer back and the view stays on the master.
  s.canvas.setGlyph('s');
  s.canvas.setMaster('Light~i1');
  s.tools.edit([{ op: 'deleteIntermediate', args: { id: 'i1' } }], { why: 'Drop it' });
  assert.equal(s.state.master, 'Light');
  s.tools.history('undo');
  assert.equal(s.state.master, 'Light');
  assert.ok(s.font.glyphs.s.intermediates.i1);
});

test('intermediates: the panes read the layer in view', () => {
  const s = createSession({ font: braceFont(), glyph: 's' });
  s.canvas.setMaster('Light~i1');
  const font = s.font;
  // Layers nests the glyph's intermediates under their master.
  const m = layersModel(font, 's', 'Light~i1');
  assert.deepEqual(m.masters.map((x) => [x.id, x.current, x.parent, x.intermediates.map((i) => [i.id, i.name, i.current])]),
    [['Light', false, true, [['Light~i1', '{500}', true]]], ['Bold', false, false, []]]);
  assert.deepEqual(layersModel(font, 'o', 'Light').masters[0].intermediates, [], 'o has none');
  // Sidebearings: the intermediate's own width.
  const occ = s.occurrence();
  assert.equal(spacingModel(font, occ, 'Light~i1', s.glyphsInView()).metrics.width, 450);
  // Info: the point's address names the layer, and every master is another.
  const id = s.layer.paths[0].points[1].id;
  const info = infoModel({ font, glyph: 's', master: 'Light~i1', layer: s.layer, selection: [id], measure: measureLayer });
  assert.match(info.address, /^s\/Light~i1\//);
  assert.deepEqual(info.others.map((o) => o[0]), ['Light', 'Bold']);
  // Line and Masters scenes: the edited glyph has the intermediate's advance; Masters puts it after Light.
  const line = lineEntries(font, ['s', 'o'], 0, 'Light~i1');
  assert.equal(line[0].offset, 450);
  const ms = masterEntries(font, 's', 'Light~i1');
  assert.deepEqual(ms.map((e) => e.master), ['Light', 'Bold']);
  assert.ok(ms[0].offset < 0 && ms[1].offset > 450);
  // Proof: in Light's row the glyph in view takes the intermediate's advance; others stay on Light.
  const runs = [{ glyph: 's', index: 0 }, { glyph: 'o', index: 1 }];
  const [row] = proofLines(font, runs, 'Light', [0, 0], 1, 10000, { glyph: 's', layer: font.glyphs.s.intermediates.i1 });
  assert.deepEqual(row.map((r) => r.adv), [450, 500]);
  // The agent's context names the layer both ways.
  const ctx = s.tools.context();
  assert.equal(ctx.master, 'Light~i1');
  assert.equal(ctx.layer, 'Light {500}');
});

test('intermediates: review fixes for #254 (primary layer, inspect, find, measure)', async () => {
  const s = createSession({ font: braceFont(), glyph: 's' });
  s.canvas.setMaster('Light~i1');
  // find in the current master: s is read at {500}, o (which has no {500}) in Light, not skipped.
  const found = await s.tools.find('s,o / @current >> node');
  assert.equal(found.count, 8, JSON.stringify(found));
  const ids = s.state.sets.get(found.handle).ids;
  assert.ok(ids.some((a) => a.startsWith('s/Light~i1/')) && ids.some((a) => a.startsWith('o/Light/')), ids.join(' '));
  // measure reports every source of the glyph, the intermediate too.
  const id = s.layer.paths[0].points[0].id;
  const m = s.tools.measure('x', [id]);
  assert.deepEqual(Object.keys(m.perMaster), ['Light', 'Bold', 'Light~i1']);
  // inspect at a layer the glyph lacks is a teaching error, not a TypeError.
  s.state.sets.set('$bad', { ids: [`o/Light~i1/p1/${id}`] });
  assert.throws(() => s.tools.inspect('$bad'), /o has no layer at Light~i1/);
  // With all masters on, insertNode's position resolves in the layer in view (the person clicked there), and that t
  // is used in every source: nearest x 130 on the bottom edge is t 8/9 in {500} (50 to 140), so Light (50 to 110) gets 103.33, rounded to 103 on commit.
  s.canvas.setAllMasters(true);
  const p = s.layer.paths[0];
  const seg = 's' + p.points[1].id.slice(1);
  s.canvas.commitSteps([{ op: 'insertNode', args: { segment: seg, at: { nearest: [130, 0] } } }], 'Add a node');
  const xsAt = (l) => l.paths[0].points.map((q) => Math.round(q.x * 100) / 100);
  assert.ok(xsAt(s.font.glyphs.s.intermediates.i1).includes(130), `in {500}: ${xsAt(s.font.glyphs.s.intermediates.i1)}`);
  assert.ok(xsAt(s.font.glyphs.s.layers.Light).includes(103), `in Light: ${xsAt(s.font.glyphs.s.layers.Light)}`);
});

test('intermediates: re-review fixes for #254 (rename in view, edits on other glyphs, primary fallback)', () => {
  // Renaming the glyph in view keeps its intermediate layer in view.
  const s = createSession({ font: braceFont(), glyph: 's' });
  s.canvas.setMaster('Light~i1');
  s.tools.edit([{ op: 'renameGlyph', args: { glyph: 's', to: 's.alt' } }], { why: 'Rename' });
  assert.equal(s.state.glyph, 's.alt');
  assert.equal(s.state.master, 'Light~i1');
  assert.equal(s.state.viewNote, null);
  // An edit on a glyph with no {500} layer, with no master named, runs in the master.
  const r = s.tools.edit([{ op: 'setWidth', glyph: 'o', args: { width: 520 } }], { why: 'Widen o' });
  assert.equal(r.applied, true, JSON.stringify(r));
  assert.equal(s.font.glyphs.o.layers.Light.width, 520);
  assert.equal(s.font.glyphs.o.layers.Bold.width, 700);
  // ...but a master named outright is not quietly changed.
  assert.throws(() => s.tools.edit([{ op: 'setWidth', glyph: 'o', args: { width: 530 } }], { why: 'Widen o', master: 'Light~i1' }), /no smart layer or intermediate layer i1/);
  // A primary layer the glyph lacks resolves in its parent master, not the first master.
  const o = s.font.glyphs.o;
  const seg = 's' + o.layers.Bold.paths[0].points[1].id.slice(1); // bottom edge: 40 to 460 in Light, 40 to 660 in Bold
  const out = forAllMasters(registry, 'insertNode')(o, { segment: seg, at: { nearest: [350, 0] } }, { primary: 'Bold~i1' });
  const xsAt = (l) => l.paths[0].points.map((q) => Math.round(q.x));
  assert.ok(xsAt(out.glyph.layers.Bold).includes(350), `t resolved in Bold: ${xsAt(out.glyph.layers.Bold)}`);
});

/** braceFont plus a composite: 'ss' places s twice; s has {500}, so ss at {500} draws s's {500} drawing. */
function compositeFont() {
  const font = braceFont();
  const comp = (m) => ({ ...makeLayer('ss', m, 0, []), width: 900, components: [{ id: 'c1', base: 's', transform: [1, 0, 0, 1, 0, 0] }, { id: 'c2', base: 's', transform: [1, 0, 0, 1, 450, 0] }], masterId: m });
  font.glyphs.ss = { name: 'ss', layers: { Light: comp('Light'), Bold: comp('Bold') }, intermediates: { i1: comp('Light') } };
  font.glyphs.os = { name: 'os', layers: { Light: { ...comp('Light'), components: [{ id: 'c1', base: 'o', transform: [1, 0, 0, 1, 0, 0] }] }, Bold: { ...comp('Bold'), components: [{ id: 'c1', base: 'o', transform: [1, 0, 0, 1, 0, 0] }] } }, intermediates: { i1: { ...comp('Light'), components: [{ id: 'c1', base: 'o', transform: [1, 0, 0, 1, 0, 0] }] } } };
  return font;
}

test('intermediates: on an intermediate layer a component draws its base as the font draws it there, as export does', () => {
  const s = createSession({ font: compositeFont(), glyph: 'ss' });
  const xsOf = (layer) => layer.paths.map((p) => p.points.map((q) => Math.round(q.x)).join(','));
  // In Light the components draw s's Light drawing (stem 60).
  assert.deepEqual(xsOf(s.live().layer), ['50,110,110,50', '500,560,560,500']);
  // At {500} they draw s's own {500} drawing (stem 90), not Light's.
  s.canvas.setMaster('Light~i1');
  assert.deepEqual(xsOf(s.live().layer), ['50,140,140,50', '500,590,590,500']);
  // A base without a {500} layer (o) is drawn blended there, as an instance at 500 draws it (width 600, so 40 to 560).
  s.canvas.setGlyph('os');
  assert.equal(s.state.master, 'Light~i1');
  assert.deepEqual(xsOf(s.live().layer), ['40,560,560,40']);
  // The same as the static instance at 500 draws o, which os places.
  const inst = resolveExportTarget(s.font, { kind: 'instance', location: { wght: 500 } });
  assert.equal(inst.layers.o.paths[0].points[1].x, 560);
});

test('intermediates: per-master read tools take Light~i1', async () => {
  const s = createSession({ font: compositeFont(), glyph: 's' });
  const m = s.tools.metrics(undefined, { master: 'Light~i1' });
  assert.deepEqual(Object.keys(m.glyphs.s), ['Light~i1']);
  assert.equal(m.glyphs.s['Light~i1'].width, 450);
  const all = s.tools.metrics();
  assert.deepEqual(Object.keys(all.glyphs.s), ['Light', 'Bold', 'Light~i1'], 'with no master, every source of the glyph');
  const pooled = await s.tools.metrics('s,o', { master: 'Light~i1' });
  assert.deepEqual(Object.keys(pooled.glyphs.s), ['Light~i1']);
  assert.deepEqual(Object.keys(pooled.glyphs.o), [], 'o has no {500} layer');
  assert.equal(s.tools.uses('s', { master: 'Light~i1' }).master, 'Light', 'placements are per master');
  assert.ok(s.tools.kerning('s o', { master: 'Light~i1' }));
  assert.ok(s.tools.spacing({ master: 'Light~i1' }));
});

test('intermediates: metrics, the Sidebearings pane and setSidebearings measure a composite at {500} as the canvas draws it', () => {
  const s = createSession({ font: compositeFont(), glyph: 'ss' });
  // ss at {500} places s's {500} drawing (stem 90) at 0 and 450: ink 50 to 590 in a width of 900.
  const m = s.tools.metrics(undefined, { master: 'Light~i1' }).glyphs.ss['Light~i1'];
  assert.deepEqual([m.left, m.right, m.bounds.xMax], [50, 310, 590], 'not 340, which the Light drawing of s gives');
  s.canvas.setMaster('Light~i1');
  const xMax = Math.max(...s.live().layer.paths.flatMap((p) => p.points.map((q) => q.x)));
  assert.equal(xMax, m.bounds.xMax, 'metrics agree with the canvas');
  const occ = { index: 0, glyph: 'ss', nth: 1, of: 1, left: null, right: null };
  assert.equal(spacingModel(s.font, occ, 'Light~i1', ['ss']).metrics.rsb, 310, 'the pane reads the same');
  assert.deepEqual(spacingSteps(s.font, 'ss', ['Light~i1'], 'right', { value: 200 }).map((x) => x.args), [{ right: 200 }]);
  // Setting the right sidebearing lands at the value asked for, measured the same way.
  s.tools.edit([{ op: 'setSidebearings', glyph: 'ss', master: 'Light~i1', args: { right: 200 } }], { why: 'Tighter' });
  assert.equal(s.font.glyphs.ss.intermediates.i1.width, 790);
  assert.equal(s.tools.metrics(undefined, { master: 'Light~i1' }).glyphs.ss['Light~i1'].right, 200);
  assert.equal(s.font.glyphs.ss.layers.Light.width, 900, 'Light is untouched');
});

test('intermediates: render draws a fallback master with its own components; unknown layers are refused; blend problems are named', async () => {
  const font = compositeFont();
  font.glyphs.sx = { name: 'sx', layers: { Light: { ...font.glyphs.ss.layers.Light, glyph: 'sx', components: [{ id: 'c1', base: 's', transform: [1, 0, 0, 1, 0, 0] }] }, Bold: { ...font.glyphs.ss.layers.Bold, glyph: 'sx', components: [{ id: 'c1', base: 's', transform: [1, 0, 0, 1, 0, 0] }] } } };
  const s = createSession({ font, glyph: 'sx' });
  const light = s.tools.render();
  s.state.master = 'Light~i1'; // sx has no {500} layer: render draws Light, with Light's s
  assert.equal(s.tools.render(), light);
  assert.doesNotMatch(light, /\b140\b/);
  // A sub-layer id that is not one of that master's intermediate layers is refused, not read as the master.
  s.state.master = 'Light';
  for (const bad of ['Light~bogus', 'Bold~i1']) {
    assert.throws(() => s.tools.metrics(undefined, { master: bad }), /has no intermediate layer/);
    assert.throws(() => s.tools.uses('s', { master: bad }), /has no intermediate layer/);
    assert.throws(() => s.tools.kerning('s o', { master: bad }), /has no intermediate layer/);
    assert.throws(() => s.tools.spacing({ master: bad }), /has no intermediate layer/);
  }
  // A base that cannot be blended at {500} (x has no Bold drawing) is drawn as in Light, and metrics say so.
  const f2 = compositeFont();
  f2.glyphs.x = { name: 'x', layers: { Light: makeLayer('x', 'Light', 300, [rect(20, 0, 30, 500)]) } };
  f2.glyphs.ss.intermediates.i1 = { ...f2.glyphs.ss.intermediates.i1, components: [{ id: 'c1', base: 'x', transform: [1, 0, 0, 1, 0, 0] }] };
  const s2 = createSession({ font: f2, glyph: 'ss' });
  const r = s2.tools.metrics(undefined, { master: 'Light~i1' });
  assert.equal(r.glyphs.ss['Light~i1'].bounds.xMax, 50);
  assert.match(r.problems.join(), /Light~i1: x cannot be blended at \{500\}/);
  assert.equal((await s2.tools.metrics('ss,s', { master: 'Light~i1' })).problems.length, 1, 'the pooled path reports it too');
});

test('intermediates: decompose, useWidth and default anchors at {500} use the bases as drawn there; a component only a base intermediate places is drawn', () => {
  const s = createSession({ font: compositeFont(), glyph: 'ss' });
  const xsOf = (layer) => layer.paths.map((p) => p.points.map((q) => Math.round(q.x)).join(','));
  // Decomposing keeps what the canvas showed in each layer: s's {500} drawing at {500}, Light's in Light.
  s.tools.edit([{ op: 'decomposeComponents', glyph: 'ss', args: {} }], { why: 'Flatten' });
  assert.deepEqual(xsOf(s.font.glyphs.ss.intermediates.i1), ['50,140,140,50', '500,590,590,500']);
  assert.deepEqual(xsOf(s.font.glyphs.ss.layers.Light), ['50,110,110,50', '500,560,560,500']);
  // useWidth at {500} takes the base's width there (s is 450 at {500}, 400 in Light).
  const s2 = createSession({ font: compositeFont(), glyph: 'os' });
  s2.tools.edit([{ op: 'addComponent', glyph: 'os', master: 'Light~i1', args: { base: 's', useWidth: true } }], { why: 'Take s' });
  assert.equal(s2.font.glyphs.os.intermediates.i1.width, 450);
  // Default anchors at {500} centre on the ink as drawn there: ss ink 50 to 590, so top at 320.
  const s3 = createSession({ font: compositeFont(), glyph: 'ss' });
  s3.tools.edit([{ op: 'addMissingAnchors', glyph: 'ss', args: {} }], { why: 'Anchors' });
  assert.equal(s3.font.glyphs.ss.intermediates.i1.anchors.find((a) => a.name === 'top').x, 320);
  assert.equal(s3.font.glyphs.ss.layers.Light.anchors.find((a) => a.name === 'top').x, 305);
  // s's {500} drawing places dot, which no master of s places: ss at {500} draws it too, as dot is drawn there (blended to 750).
  const f4 = compositeFont();
  f4.glyphs.dot = { name: 'dot', layers: { Light: makeLayer('dot', 'Light', 100, [rect(700, 0, 20, 20)]), Bold: makeLayer('dot', 'Bold', 100, [rect(800, 0, 20, 20)]) } };
  f4.glyphs.s.intermediates.i1 = { ...f4.glyphs.s.intermediates.i1, components: [{ id: 'c1', base: 'dot', transform: [1, 0, 0, 1, 0, 0] }] };
  const s4 = createSession({ font: f4, glyph: 'ss' });
  s4.canvas.setMaster('Light~i1');
  assert.deepEqual(xsOf(s4.live().layer), ['50,140,140,50', '750,770,770,750', '500,590,590,500', '1200,1220,1220,1200']);
});

test('intermediates: a treatment env names the layer it draws and every source, and is new when the designspace moves (#700)', () => {
  // With settings, as every real font has: the env is kept across edits, keyed by them.
  const s = createSession({ font: { ...braceFont(), settings: { font: {} } }, glyph: 's' });
  const env = treatmentEnv(s.font, 'Light~i1');
  s.tools.edit([{ op: 'setWidth', glyph: 's', args: { width: 410 } }], { why: 'Test' });
  assert.equal(treatmentEnv(s.font, 'Light~i1'), env, 'a glyph edit keeps it');
  assert.equal(env.layer, 'Light~i1');
  assert.deepEqual(env.master, { id: 'Light', name: 'Light' }, 'an intermediate layer takes its master and its defaults');
  assert.deepEqual(env.sources, [
    { target: 'Light', name: 'Light', location: { wght: 300 } },
    { target: 'Bold', name: 'Bold', location: { wght: 700 } },
    { target: 'Light~i1', name: 'Light~i1 ({500})', location: { wght: 500 } },
  ]);
  assert.equal(treatmentEnv(s.font, 'Light~i1'), env, 'kept per target');
  assert.equal(treatmentEnv(s.font, 'Light').layer, 'Light');
  s.tools.edit([{ op: 'setMaster', args: { master: 'Bold', name: 'Black', location: { wght: 900 } } }], { why: 'Test' });
  const moved = treatmentEnv(s.font, 'Light~i1');
  assert.notEqual(moved, env);
  assert.deepEqual(moved.sources[1], { target: 'Bold', name: 'Black', location: { wght: 900 } });
  assert.equal(treatmentEnv(s.font, 'Bold').masters.Bold.name, 'Black', 'a renamed master is named anew');
  s.tools.edit([{ op: 'addIntermediate', args: { glyph: 'o', master: 'Black', location: { wght: 600 } } }], { why: 'Test' });
  assert.deepEqual(treatmentEnv(s.font, 'Light~i1').sources.map((x) => x.target), ['Light', 'Bold', 'Light~i1', 'Bold~i2']);
  // A coordinate a source leaves out is the axis default, which is the default master's.
  s.tools.edit([{ op: 'addAxis', args: { tag: 'wdth', minimum: 50, default: 100, maximum: 100 } }], { why: 'Test' });
  assert.deepEqual(treatmentEnv(s.font, 'Light~i1').sources.find((x) => x.target === 'Light~i1').location, { wght: 500, wdth: 100 });
  s.tools.edit([{ op: 'setMaster', args: { master: 'Bold', location: { wght: 900, wdth: 50 } } }], { why: 'Test' });
  treatmentEnv(s.font, 'Light~i1');
  s.tools.edit([{ op: 'setDefaultMaster', args: { master: 'Black' } }], { why: 'Test' });
  assert.deepEqual(treatmentEnv(s.font, 'Light~i1').sources.find((x) => x.target === 'Light~i1').location, { wght: 500, wdth: 50 }, 'the default master moved the default');
});

test('intermediates: an intermediate layer of the first master matches the first with its inline, live, in export and in the blend (#700)', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  assert.equal((await runCommand(s, 'apply inline n')).applied, true);
  s.tools.edit([{ op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 450 } } }], { why: 'Test' });
  const g = s.font.glyphs.n, count = (/** @type {any} */ l) => l.paths.reduce((n, p) => n + p.points.length, 0);
  const live = s.live(g.intermediates.i1, 'm-light~i1').layer;
  assert.equal(count(live), count(s.live(g.layers['m-light'], 'm-light').layer), 'as many points as the first master: it was matched to itself before');
  const axes = designAxes(s.font);
  for (const wght of [380, 550]) assert.equal(glyphAt(s.font, 'n', { wght }, { axes, draw: (l, mid, at) => s.live(l, at ?? mid).layer }).problem, undefined, `the blend at ${wght}`);
  const exported = resolveExportTarget(s.font, { kind: 'instance', styleName: '450', location: { wght: 450 } }, { axes }).layers.n;
  const xy = (/** @type {any} */ l) => l.paths.map((p) => p.points.map((q) => [Math.round(q.x * 1000) / 1000, Math.round(q.y * 1000) / 1000]));
  assert.deepEqual(xy(exported), xy(live), 'export draws the intermediate layer as the canvas does');
  const { writeGlyphs } = await import('../src/store/glyphsApp/writeGlyphs.js');
  const { readGlyphs } = await import('../src/store/glyphsApp/readGlyphs.js');
  const back = readGlyphs(writeGlyphs(s.font, writeSources(s.font, 'sources').files, 'sources').text, { fileName: 'again.glyphs' });
  const again = readSources(back.tree, back.designspace).font;
  assert.equal(count(again.glyphs.n.intermediates[again.designspace.intermediates[0].id]), count(live), 'a .glyphs brace layer is drawn as the canvas draws it');
  const scrub = /** @type {any} */ (await s.tools.interpolate('n', { at: ['wght=380', 'wght=550'] }));
  assert.deepEqual(scrub.places.map((/** @type {any} */ p) => p.problem), [undefined, undefined], 'the interpolate tool blends through it too');
  s.tools.edit([{ op: 'bakeTreatments', glyph: 'n', args: {}, allMasters: true }], { why: 'Test' });
  assert.equal(count(s.font.glyphs.n.intermediates.i1), count(s.font.glyphs.n.layers['m-light']), 'and bakes as it is drawn');
});

test('intermediates: flow strands on an intermediate layer of the first master match it live, in export, in the blend, in apply\'s dry run and baked, and a refusal names the layer (#723, #727)', async () => {
  const bar = (/** @type {string} */ m, /** @type {number[][]} */ points) => makeLayer('b', m, 600, [{ closed: true, points }]);
  const box = (/** @type {number} */ w, /** @type {number} */ h) => [[0, 0], [w, 0], [w, h], [0, h]];
  const start = (/** @type {any} */ mid) => {
    const font = braceFont();
    font.glyphs = { b: { name: 'b', unicodes: [0x62], layers: { Light: bar('Light', box(400, 100)), Bold: bar('Bold', box(420, 130)) }, intermediates: { i1: mid } } };
    return createSession({ font, glyph: 'b' });
  };
  // Taller than it is wide at 500, wider than tall in both masters: every strand runs across.
  const s = start(bar('Light', box(100, 400)));
  const across = (/** @type {any} */ l, /** @type {number} */ w, /** @type {string} */ where) => { const xs = l.paths[0].points.map((/** @type {any} */ p) => p.x); assert.ok(Math.abs(Math.max(...xs) - Math.min(...xs) - w) < 1, `${where}: ${Math.max(...xs) - Math.min(...xs)}, not ${w}`); };
  assert.equal((await runCommand(s, 'apply fillLines b --count 2 --weight 6')).applied, true);
  const live = () => s.live(s.font.glyphs.b.intermediates.i1, 'Light~i1');
  across(live().layer, 100, 'live');
  const axes = designAxes(s.font), draw = (/** @type {any} */ l, /** @type {string} */ mid, /** @type {string} */ at) => s.live(l, at ?? mid).layer;
  const blend = glyphAt(s.font, 'b', { wght: 400 }, { axes, draw });
  assert.equal(blend.problem, undefined);
  across(blend.layer, 250, 'half way to it');
  across(resolveExportTarget(s.font, { kind: 'instance', styleName: '500', location: { wght: 500 } }, { axes }).layers.b, 100, 'export');
  s.tools.edit([{ op: 'bakeTreatments', glyph: 'b', args: {}, allMasters: false, master: 'Light' }], { why: 'Test' });
  assert.match(live().skipped[0].reason, /^Light~i1 \(\{500\}\) does not have the paths the glyph has in the first master; make the layers compatible first/, 'the first master alone is baked');
  s.tools.history('undo');
  s.tools.edit([{ op: 'bakeTreatments', glyph: 'b', args: {}, allMasters: true }], { why: 'Test' });
  across(s.font.glyphs.b.intermediates.i1, 100, 'baked');
  // Another number of nodes, so that the end nodes are no longer its corners: what to mend is the outline, and not the weight.
  const more = start(bar('Light', [[0, 0], [40, 0], [100, 0], [100, 400], [0, 400]]));
  const r = /** @type {any} */ (await runCommand(more, 'apply fillLines b --count 2 --weight 6'));
  assert.equal(r.applied, false);
  assert.match(r.skipped[0].reason, /^Light~i1: the nodes of Light~i1 \(\{500\}\) are not the first master's in number or order, and the stroke's end nodes in the glyph are not neighbouring corners there, so its strands cannot run between the same ends; make the layers compatible first$/);
  // A node more, last, on the left end of the masters' bar, moves no end: too heavy, it is told the weight first.
  const wall = start(bar('Light', [[0, 0], [100, 0], [100, 400], [0, 400], [0, 200]]));
  assert.equal((await runCommand(wall, 'apply fillLines b --count 2 --weight 6')).applied, true);
  const heavy = start(wall.font.glyphs.b.intermediates.i1);
  heavy.tools.edit([{ op: 'attachTreatment', glyph: 'b', args: { id: 't1', type: 'fillLines', target: { shape: '*' }, params: { pattern: 'flow', count: 2, weight: 300 } }, allMasters: true }], { why: 'Test' });
  assert.match(heavy.live(heavy.font.glyphs.b.intermediates.i1, 'Light~i1').skipped[0].reason, /use a lighter weight or fewer strands in the glyph \(the nodes of Light~i1 \(\{500\}\) are not the first master's in number or order\)$/);
  // An end node of the first master's missing: that is what to mend.
  const gone = start(bar('Light', box(100, 400)));
  const ids = gone.font.glyphs.b.layers.Light.paths[0].points.map((/** @type {any} */ p) => p.id);
  const i1 = gone.font.glyphs.b.intermediates.i1;
  gone.state.font = { ...gone.font, glyphs: { b: { ...gone.font.glyphs.b, intermediates: { i1: { ...i1, paths: [{ ...i1.paths[0], points: i1.paths[0].points.map((/** @type {any} */ p, /** @type {number} */ k) => ({ ...p, id: k ? ids[k] : 'nX' })) }] } } } } };
  // A reason that opens with the layer's name is not given it again, in the answer or in the plan's text (#727).
  const named = /** @type {any} */ (await runCommand(gone, 'apply fillLines b --count 2 --weight 6')).skipped[0].reason;
  assert.match(named, /^Light~i1 \(\{500\}\) does not have the end nodes the glyph has in the first master/);
  assert.match(String(await runCommand(gone, 'apply fillLines b --count 2 --weight 6 --plan')), /^skipped: b shape:\S+ \(Light~i1 \(\{500\}\) does not have the end nodes/m);
});

test('intermediates: a flow refusal on an intermediate layer says when its nodes are not the first master\'s, per stroke, and the ends it cannot find (#727)', async () => {
  const bars = (/** @type {string} */ m, /** @type {number[][][]} */ paths) => makeLayer('b', m, 900, paths.map((points) => ({ closed: true, points })));
  const box = (/** @type {number} */ x, /** @type {number} */ w, /** @type {number} */ h) => [[x, 0], [x + w, 0], [x + w, h], [x, h]];
  // Two bars side by side, wider than tall in both masters.
  const start = (/** @type {number[][][]} */ mid) => {
    const font = braceFont();
    font.glyphs = { b: { name: 'b', unicodes: [0x62], layers: { Light: bars('Light', [box(0, 400, 100), box(500, 400, 100)]), Bold: bars('Bold', [box(0, 420, 130), box(500, 420, 130)]) }, intermediates: { i1: bars('Light', mid) } } };
    return createSession({ font, glyph: 'b' });
  };
  /** One path of the intermediate layer, changed, its ids kept. @param {any} s @param {number} k @param {(points: any[]) => any[]} change */
  const path = (s, k, change) => {
    const i1 = s.font.glyphs.b.intermediates.i1;
    s.state.font = { ...s.font, glyphs: { b: { ...s.font.glyphs.b, intermediates: { i1: { ...i1, paths: i1.paths.map((/** @type {any} */ q, /** @type {number} */ j) => (j === k ? { ...q, points: change(q.points) } : q)) } } } } };
  };
  const second = (/** @type {any} */ s, /** @type {(points: any[]) => any[]} */ change) => path(s, 1, change);
  // Attached in every layer and read live in the intermediate one, so a master that refuses too does not answer first.
  const refusal = async (/** @type {any} */ s, /** @type {string} */ args) => {
    s.tools.edit([{ op: 'attachTreatment', glyph: 'b', args: { id: 't1', type: 'fillLines', target: { shape: '*' }, params: { pattern: 'flow', count: 2, weight: Number(args.split(' ')[1]) } }, allMasters: true }], { why: 'Test' });
    return s.live(s.font.glyphs.b.intermediates.i1, 'Light~i1').skipped.map((/** @type {any} */ k) => k.reason);
  };
  const note = /\(the nodes of Light~i1 \(\{500\}\) are not the first master's in number or order\)$/;
  // The second bar's end nodes are no longer at its corners, the first bar's are: the second bar's nodes are named, so each stroke is judged by its own.
  assert.match((await refusal(start([box(0, 100, 400), [[500, 0], [540, 0], [600, 0], [600, 400], [500, 400]]]), '--weight 6'))[0], /^the nodes of Light~i1 \(\{500\}\) are not the first master's in number or order, and the stroke's end nodes in the glyph are not neighbouring corners there/);
  // The same nodes, starting at another one: the ends stay, and the weight leads with the order named after it.
  const moved = start([box(0, 100, 400), box(500, 100, 250)]);
  second(moved, (points) => [...points.slice(1), points[0]]);
  assert.match((await refusal(moved, '--weight 150'))[0], /use a lighter weight or fewer strands/);
  assert.match((await refusal(moved, '--weight 150'))[0], note);
  // Two handles more, on an end: the same.
  const handles = start([box(0, 100, 400), box(500, 100, 250)]);
  second(handles, (points) => [points[0], points[1], { id: 'hx1', x: 620, y: 80, kind: 'handle' }, { id: 'hx2', x: 620, y: 170, kind: 'handle' }, points[2], points[3]]);
  assert.match((await refusal(handles, '--weight 150'))[0], note);
  // The first bar holds that weight and the second does not; with the first master's nodes, no note.
  assert.doesNotMatch((await refusal(start([box(0, 100, 400), box(500, 100, 250)]), '--weight 150'))[0], /nodes of/);
  // The first bar, the smaller, which is read first, has a node more on its left wall and draws; the second, with the first
  // master's nodes, is too narrow at its ends: its refusal is its own, with no note.
  const each = start([box(0, 60, 400), box(500, 200, 250)]);
  path(each, 0, (points) => [...points, { id: 'nx1', x: 0, y: 200, kind: 'node', nodeType: 'corner' }]);
  assert.doesNotMatch((await refusal(each, '--weight 150'))[0], /nodes of/);
  // A notch between the two nodes of an end: they are still corners, but not neighbouring ones, so the end is not the first master's.
  const notch = start([box(0, 100, 400), box(500, 100, 250)]);
  second(notch, (points) => [points[0], points[1], ...[[600, 100], [560, 125], [600, 150]].map(([x, y], k) => ({ id: `nx${k + 1}`, x, y, kind: 'node', nodeType: 'corner' })), points[2], points[3]]);
  assert.match((await refusal(notch, '--weight 150'))[0], /^the nodes of Light~i1 \(\{500\}\) are not the first master's in number or order, and the stroke's end nodes/);
  // An end node on top of the node beside it: the stroke's ends cannot be found there.
  // The first bar, smaller and read first, has a node more and draws; the note is not the second's.
  const onTop = start([box(0, 40, 400), [[500, 0], [600, 0], [600, 400], [600, 400]]]);
  path(onTop, 0, (points) => [...points, { id: 'nx1', x: 0, y: 200, kind: 'node', nodeType: 'corner' }]);
  assert.match((await refusal(onTop, '--weight 6'))[0], /^the stroke has an end node on top of the node beside it, so its strands have no end to start from in the glyph$/);
});

test('intermediates: a flow end is judged at the corner within reach of its nodes, so rounded corners of other sizes and an end narrower than reach keep the measured reason (#727)', () => {
  const k = 0.55;
  /** A w by h bar whose four corners are rounded rx by ry, each by two nodes and two handles. @param {number} w @param {number} h @param {number} rx @param {number} ry */
  const rounded = (w, h, rx, ry) => [
    [rx, 0], [w - rx, 0], [w - rx + k * rx, 0, 'o'], [w, ry - k * ry, 'o'], [w, ry], [w, h - ry], [w, h - ry + k * ry, 'o'], [w - rx + k * rx, h, 'o'],
    [w - rx, h], [rx, h], [rx - k * rx, h, 'o'], [0, h - ry + k * ry, 'o'], [0, h - ry], [0, ry], [0, ry - k * ry, 'o'], [rx - k * rx, 0, 'o'],
  ];
  const plain = (/** @type {number} */ w, /** @type {number} */ h) => [[0, 0], [w, 0], [w, h], [0, h]];
  const layerOf = (/** @type {string} */ m, /** @type {any[]} */ points) => makeLayer('b', m, 600, [{ closed: true, points }]);
  /** The intermediate layer as given, then changed with its ids kept; read live in it with flow at a weight. */
  const reason = (/** @type {any[][]} */ masters, /** @type {any[]} */ mid, /** @type {(points: any[]) => any[]} */ change, /** @type {number} */ weight) => {
    const font = braceFont();
    font.glyphs = { b: { name: 'b', unicodes: [0x62], layers: { Light: layerOf('Light', masters[0]), Bold: layerOf('Bold', masters[1]) }, intermediates: { i1: layerOf('Light', mid) } } };
    const i1 = font.glyphs.b.intermediates.i1;
    i1.paths[0].points = change(i1.paths[0].points);
    const s = createSession({ font, glyph: 'b' });
    s.tools.edit([{ op: 'attachTreatment', glyph: 'b', args: { id: 't1', type: 'fillLines', target: { shape: '*' }, params: { pattern: 'flow', count: 2, weight } }, allMasters: true }], { why: 'Test' });
    return s.live(s.font.glyphs.b.intermediates.i1, 'Light~i1').skipped[0]?.reason ?? null;
  };
  const note = /^2 strands 40 wide need 80, .*; use a lighter weight or fewer strands in the glyph \(the nodes of Light~i1 \(\{500\}\) are not the first master's in number or order\)$/;
  const masters = [rounded(400, 100, 6, 6), rounded(420, 130, 6, 6)];
  const moved = (/** @type {any[]} */ points) => [...points.slice(1), points[0]];
  const more = (/** @type {any[]} */ points) => [points[0], { id: 'nx1', x: 200, y: 0, kind: 'node', nodeType: 'corner' }, ...points.slice(1)];
  // Corners of other sizes against 6 by 6, and 13 by 13 in every layer, whose peaks lie between nodes farther apart than reach.
  for (const [first, [rx, ry]] of /** @type {[any[][], number[]][]} */ ([[masters, [7, 6]], [masters, [6, 5]], [masters, [9, 4]], [masters, [4, 9]], [masters, [12, 6]], [[rounded(400, 100, 13, 13), rounded(420, 130, 13, 13)], [13, 13]]])) {
    for (const [what, change] of /** @type {[string, (points: any[]) => any[]][]} */ ([['a moved start', moved], ['a node more on a wall', more]])) {
      assert.equal(reason(first, rounded(400, 60, rx, ry), change, 6), null, `${what}, corners ${rx} by ${ry}: it draws`);
      assert.match(/** @type {string} */ (reason(first, rounded(400, 60, rx, ry), change, 40)), note, `${what}, corners ${rx} by ${ry}: the weight leads`);
    }
  }
  // A node more on each corner's arc, the curve split at half and its shape unchanged: the peak may fall on the piece away
  // from the named node, which the run of curved pieces from the node still reaches.
  const lerp = (/** @type {any} */ a, /** @type {any} */ b, /** @type {number} */ t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const halves = (/** @type {any[]} */ points) => {
    const out = [];
    let n = 0;
    for (let i = 0; i < points.length; i++) {
      const [a, h1, h2, b] = [0, 1, 2, 3].map((d) => points[(i + d) % points.length]);
      if (a.kind !== 'node' || h1.kind !== 'handle') { out.push(a); continue; }
      const ab = lerp(a, h1, 0.5), bc = lerp(h1, h2, 0.5), cd = lerp(h2, b, 0.5), abc = lerp(ab, bc, 0.5), bcd = lerp(bc, cd, 0.5);
      out.push(a, { id: `sh${++n}`, ...ab, kind: 'handle' }, { id: `sh${++n}`, ...abc, kind: 'handle' }, { id: `sn${++n}`, ...lerp(abc, bcd, 0.5), kind: 'node', nodeType: 'smooth' }, { id: `sh${++n}`, ...bcd, kind: 'handle' }, { id: `sh${++n}`, ...cd, kind: 'handle' });
      i += 2;
    }
    return out;
  };
  for (const [first, [rx, ry]] of /** @type {[any[][], number[]][]} */ ([[masters, [12, 6]], [[rounded(400, 100, 13, 13), rounded(420, 130, 13, 13)], [13, 13]]])) {
    assert.equal(reason(first, rounded(400, 60, rx, ry), halves, 2), null, `corners ${rx} by ${ry} split at half: it draws`);
    assert.match(/** @type {string} */ (reason(first, rounded(400, 60, rx, ry), halves, 40)), note, `corners ${rx} by ${ry} split at half: the weight leads`);
  }
  // A square first master, and a layer rounded 13 whose corners keep the square's ids on their first node: the peak lies
  // in the piece after that node, farther than reach from it.
  const square = [plain(400, 100), plain(420, 130)];
  const firstNodes = (/** @type {any[]} */ points) => {
    const keep = { '387,0': 'n3', '400,47': 'n4', '13,60': 'n5', '0,13': 'n2' };
    let n = 0;
    return points.map((q) => (q.kind === 'node' ? { ...q, id: /** @type {any} */ (keep)[`${q.x},${q.y}`] ?? `nk${++n}` } : { ...q, id: `hk${++n}` }));
  };
  assert.equal(reason(square, rounded(400, 60, 13, 13), firstNodes, 2), null, 'rounded 13 against a square: it draws');
  assert.match(/** @type {string} */ (reason(square, rounded(400, 60, 13, 13), firstNodes, 40)), note, 'rounded 13 against a square: the weight leads');
  // The arcs in two pieces, then in four: the run goes on from that node past more than one piece, and past more than two.
  for (const split of [halves, (/** @type {any[]} */ points) => halves(halves(points))]) {
    assert.match(/** @type {string} */ (reason(square, rounded(400, 60, 13, 13), (points) => firstNodes(split(points)), 40)), note, 'rounded 13 against a square, its arcs split: the weight leads');
  }
  // The limit: corners 15 by 15 are too round to be read as corners, so against 6 by 6 the outline leads.
  assert.match(/** @type {string} */ (reason(masters, rounded(400, 60, 15, 15), moved, 40)), /are not neighbouring corners there/);
  // An end node 40 from the nearest corner is at no corner, though that corner neighbours its partner's: refused, the outline leads.
  const off = (/** @type {any[]} */ points) => [[0, 0, 'n2'], [60, 0, 'n3'], [100, 0, 'n4'], [100, 400, 'n6'], [0, 400, 'n5']].map(([x, y, id]) => ({ id, x, y, kind: 'node', nodeType: 'corner' }));
  assert.match(/** @type {string} */ (reason([plain(400, 100), plain(420, 130)], plain(100, 400), off, 40)), /^the nodes of Light~i1 \(\{500\}\) are not the first master's in number or order, and the stroke's end nodes in the glyph are not neighbouring corners there/);
  // The same with the piece from it to the corner a curve: a peak on the node that ends the run is the next node's, not its.
  const offCurve = (/** @type {any[]} */ points) => { const p = off(points); return [p[0], p[1], { id: 'hc1', x: 75, y: 0, kind: 'handle' }, { id: 'hc2', x: 90, y: 0, kind: 'handle' }, ...p.slice(2)]; };
  assert.match(/** @type {string} */ (reason([plain(400, 100), plain(420, 130)], plain(100, 400), offCurve, 40)), /are not neighbouring corners there/);
  // An end 6 wide, under the reach of a corner, with a node more on a wall: its two nodes share one corner.
  assert.match(/** @type {string} */ (reason([plain(400, 100), plain(420, 130)], plain(400, 6), more, 6)), /use a lighter weight or fewer strands in the glyph \(the nodes of Light~i1/);
});

test('intermediates: tune judges a treatment in the intermediate layers too, and refuses a value one of them cannot draw (#727)', async () => {
  const font = braceFont();
  // The ends of the bar are 100 and 130 wide in the masters and 60 in the intermediate layer.
  const bar = (/** @type {string} */ m, /** @type {number} */ h) => makeLayer('b', m, 600, [{ closed: true, points: [[0, 0], [400, 0], [400, h], [0, h]] }]);
  font.glyphs = { b: { name: 'b', unicodes: [0x62], layers: { Light: bar('Light', 100), Bold: bar('Bold', 130) }, intermediates: { i1: bar('Light', 60) } } };
  const s = createSession({ font, glyph: 'b' });
  s.tools.edit([{ op: 'attachTreatment', glyph: 'b', args: { id: 't1', type: 'fillLines', target: { shape: '*' }, params: { pattern: 'flow', count: 2, weight: 6 } }, allMasters: true }], { why: 'Test' });
  const looked = /** @type {any} */ (s.tools.tune(['t1'], { glyph: 'b' }));
  assert.deepEqual(Object.keys(looked.placements[0].perMaster), ['Light', 'Bold', 'Light~i1'], 'the masters first, then the intermediate layer');
  const r = /** @type {any} */ (s.tools.tune(['t1'], { glyph: 'b', set: { weight: 40 } }));
  assert.equal(r.applied, false);
  assert.deepEqual(r.skippedMasters.map((/** @type {any} */ k) => k.master), ['Light~i1']);
  assert.match(r.skippedMasters[0].reason, /2 strands 40 wide need 80, but the stroke is 60 wide/);
  assert.equal(s.font.glyphs.b.intermediates.i1.treatments[0].params.weight, 6, 'nothing changed');
  assert.equal(/** @type {any} */ (s.tools.tune(['t1'], { glyph: 'b', set: { weight: 20 } })).applied, true);
  assert.equal(s.font.glyphs.b.intermediates.i1.treatments[0].params.weight, 20, 'and a value every layer draws lands in all of them');
  // Judged with its own env: an intermediate layer 60 by 400 runs its strands between the first master's ends, which are 400
  // long there, and draws a weight of 40; read as a master of its own, its ends would be its 60-wide sides and refuse it.
  const tall = braceFont();
  tall.glyphs = { b: { name: 'b', unicodes: [0x62], layers: { Light: bar('Light', 100), Bold: bar('Bold', 130) }, intermediates: { i1: makeLayer('b', 'Light', 600, [{ closed: true, points: [[0, 0], [60, 0], [60, 400], [0, 400]] }]) } } };
  const t = createSession({ font: tall, glyph: 'b' });
  t.tools.edit([{ op: 'attachTreatment', glyph: 'b', args: { id: 't1', type: 'fillLines', target: { shape: '*' }, params: { pattern: 'flow', count: 2, weight: 6 } }, allMasters: true }], { why: 'Test' });
  const own = /** @type {any} */ (t.tools.tune(['t1'], { glyph: 'b', set: { weight: 40 } }));
  assert.deepEqual([own.applied, own.skippedMasters], [true, []]);
});

test('intermediates: an inline on an intermediate layer of the first master that joins differently is refused, live and in apply\'s dry run (#700)', async () => {
  const tee = (/** @type {string} */ m, /** @type {number} */ b) => makeLayer('t', m, 600, [{ closed: true, points: [[60, 700], [540, 700], [540, 700 - b], [300 + b / 2, 700 - b], [300 + b / 2, 0], [300 - b / 2, 0], [300 - b / 2, 700 - b], [60, 700 - b]] }]);
  // The same eight points as a corner: the stem moved to the bar's end.
  const corner = (/** @type {string} */ m, /** @type {number} */ b) => makeLayer('t', m, 600, [{ closed: true, points: [[60, 700], [540, 700], [540, 700 - b], [60 + b, 700 - b], [60 + b, 0], [60, 0], [60, 300], [60, 650 - b]] }]);
  const font = braceFont();
  font.glyphs = { t: { name: 't', unicodes: [0x74], layers: { Light: tee('Light', 80), Bold: tee('Bold', 120) }, intermediates: { i1: corner('Light', 100) } } };
  const s = createSession({ font, glyph: 't' });
  const r = /** @type {any} */ (await runCommand(s, 'apply inline t'));
  assert.equal(r.applied, false);
  assert.match(r.skipped[0].reason, /^Light~i1: the strokes of t join differently in Light~i1 \(\{500\}\) than in the first master/);
  s.tools.edit([{ op: 'attachTreatment', glyph: 't', args: { id: 't1', type: 'inline', target: { shape: '*' }, params: {} }, allMasters: true }], { why: 'Test' });
  assert.match(s.live(s.font.glyphs.t.intermediates.i1, 'Light~i1').skipped[0].reason, /join differently in Light~i1/);
  assert.deepEqual(s.live(s.font.glyphs.t.layers.Bold, 'Bold').skipped, [], 'the masters match each other');
});

test('intermediates: flow strands are refused where a layer\'s path starts at another node than the first master\'s, and the steps named mend it (#727)', async () => {
  /** @param {string} m @param {number[][][]} loops */
  const drawn = (m, loops) => makeLayer('b', m, 600, loops.map((points) => ({ closed: true, points })));
  /** @param {any[]} list @param {number} k */
  const from = (list, k) => [...list.slice(k), ...list.slice(0, k)];
  const box = (/** @type {number} */ w, /** @type {number} */ h, x = 0) => [[x, x], [x + w, x], [x + w, x + h], [x, x + h]];
  const flow = { id: 't1', type: 'fillLines', target: { shape: '*' }, params: { pattern: 'flow', count: 2, weight: 6 } };
  const start = (/** @type {any} */ light, /** @type {any} */ bold, /** @type {any} */ mid = undefined) => {
    const font = braceFont();
    font.glyphs = { b: { name: 'b', unicodes: [0x62], layers: { Light: light, Bold: bold }, ...(mid ? { intermediates: { i1: mid } } : {}) } };
    const s = createSession({ font, glyph: 'b' });
    s.tools.edit([{ op: 'attachTreatment', glyph: 'b', args: flow, allMasters: true }], { why: 'Test' });
    return s;
  };
  const why = (/** @type {any} */ s, at = 'Bold') => s.live(at === 'Bold' ? s.font.glyphs.b.layers.Bold : s.font.glyphs.b.intermediates.i1, at).skipped[0]?.reason ?? null;
  /** The first strand's width and height. @param {any} s */
  const size = (s, at = 'Bold') => {
    const l = s.live(at === 'Bold' ? s.font.glyphs.b.layers.Bold : s.font.glyphs.b.intermediates.i1, at).layer, b = /** @type {any} */ (layerBounds({ ...l, paths: l.paths.slice(0, 1) }));
    return [Math.round(b.xMax - b.xMin), Math.round(b.yMax - b.yMin)];
  };
  const land = (/** @type {any} */ s, /** @type {any[]} */ steps) => { const r = s.tools.edit(steps, { why: 'Mend' }); if (r.proposal) s.tools.commit(r.proposal); };
  const light = () => drawn('Light', [box(80, 600)]);
  const lines = (/** @type {any} */ s) => s.live(s.font.glyphs.b.layers.Bold, 'Bold').layer.paths.map((/** @type {any} */ q) => q.points.map((/** @type {any} */ z) => [z.x, z.y]));
  // One stroke, from every other start: it drew across the bar, or its strands blended into the far side.
  for (const k of [1, 2, 3]) {
    const s = start(light(), drawn('Bold', [from(box(120, 600), k)]));
    assert.match(why(s), /^the points of the glyph pair with the first master's from another start node in Bold, .*; give its path the first master's start node and point ids, with setStartNode and renamePoints on that layer alone \(scope "this"\); landmarks with Light as its reference shows where it should start$/);
    const [finding] = /** @type {any} */ (await runCommand(s, 'landmarks b')).masters[0].findings;
    land(s, finding.repair);
    assert.deepEqual([why(s), size(s)], [null, [6, 600]], `mended from ${k}`);
  }
  // Put right by hand, the start fits but the ids do not: the ends are still named on the long sides, and renamePoints alone mends it.
  const half = start(light(), drawn('Bold', [from(box(120, 600), 1)]));
  const bold = () => half.font.glyphs.b.layers.Bold.paths[0], alone = { glyph: 'b', master: 'Bold', scope: 'this' };
  land(half, [{ op: 'setStartNode', ...alone, args: { id: bold().points[3].id } }]);
  assert.match(why(half), /by place but not by id in Bold, .*; give its path the first master's point ids, with renamePoints on that layer alone \(scope "this"\)$/);
  const firsts = half.font.glyphs.b.layers.Light.paths[0].points;
  land(half, [{ op: 'renamePoints', ...alone, args: { path: bold().id, map: Object.fromEntries(bold().points.map((/** @type {any} */ q, /** @type {number} */ i) => [q.id, firsts[i].id])) } }]);
  assert.deepEqual([why(half), size(half)], [null, [6, 600]]);
  // The start leads over what is measured in the wrong place: an L gave a reason about junctions.
  const ell = (/** @type {number} */ w) => [[0, 0], [300, 0], [300, w], [w, w], [w, 500], [0, 500]];
  assert.equal(why(start(drawn('Light', [ell(80)]), drawn('Bold', [ell(110)]))), null);
  assert.match(why(start(drawn('Light', [ell(80)]), drawn('Bold', [from(ell(110), 1)]))), /from another start node in Bold/);
  // Its ends go by node id: a start moved with its ids still draws along the bar.
  const moved = start(light(), drawn('Bold', [box(120, 600)]));
  land(moved, [{ op: 'setStartNode', glyph: 'b', master: 'Bold', scope: 'this', args: { id: moved.font.glyphs.b.layers.Bold.paths[0].points[1].id } }]);
  assert.deepEqual([why(moved), size(moved)], [null, [6, 600]]);
  // The other way round, and with its curve at another place in the order, from another start and the other way round.
  const slope = (/** @type {number} */ w) => [[0, 0], [w, 0], [w, 600], [0, 400]];
  assert.match(why(start(drawn('Light', [slope(80)]), drawn('Bold', [[...slope(120)].reverse()]))), /pair with the first master's the other way round in Bold/);
  const round = (/** @type {number} */ w) => [[0, 0], [w, 0], [w, 600], { x: w, y: 640, handle: true }, { x: 0, y: 640, handle: true }, [0, 600]].map((p) => (Array.isArray(p) ? { x: p[0], y: p[1], kind: 'node' } : { x: p.x, y: p.y, kind: 'handle' }));
  const curved = (/** @type {string} */ m, /** @type {any[]} */ pts) => { const l = drawn(m, [pts.map((p) => [p.x, p.y])]); l.paths[0].points = l.paths[0].points.map((/** @type {any} */ q, /** @type {number} */ i) => ({ ...q, kind: pts[i].kind })); return l; };
  assert.equal(why(start(curved('Light', round(80)), curved('Bold', round(120)))), null);
  assert.equal(why(start(curved('Light', round(80)), curved('Bold', from(round(120), 1)))), null, 'read as the same stroke from either start');
  const bump = (/** @type {number} */ w) => { const [a, b, c, h, i, d] = round(w); return [a, b, { x: w, y: 300, kind: 'node' }, c, h, i, d]; };
  assert.match(why(start(curved('Light', bump(80)), curved('Bold', [...bump(120)].reverse()))), /the other way round in Bold, .* with reversePath, setStartNode and renamePoints on/);
  // Curves with one, two and three nodes between them: only backwards do its nodes and handles line up at all.
  const twist = (/** @type {number} */ w) => [...'nhhnnhhnnnhh'].map((k, i) => ({ x: Math.round(w * Math.cos((i * Math.PI) / 6)), y: Math.round(300 * Math.sin((i * Math.PI) / 6)), kind: k === 'n' ? 'node' : 'handle' }));
  assert.match(why(start(curved('Light', twist(80)), curved('Bold', [...twist(120)].reverse()))), /the other way round in Bold/);
  // A ring reads its paths from their start: its outer path from another start is refused, and its counter's changes nothing.
  const ring = (/** @type {string} */ m, /** @type {number} */ w, out = 0, inn = 0) => drawn(m, [from(box(w, 600), out), from([...box(w - 160, 440, 80)].reverse(), inn)]);
  assert.equal(why(start(ring('Light', 400), ring('Bold', 440))), null);
  for (const out of [1, 2, 3]) assert.match(why(start(ring('Light', 400), ring('Bold', 440, out))), /from another start node in Bold/, `outer ${out}`);
  for (const inn of [1, 2, 3]) assert.deepEqual(lines(start(ring('Light', 400), ring('Bold', 440, 0, inn))), lines(start(ring('Light', 400), ring('Bold', 440))), `counter ${inn}`);
  const turned = start(ring('Light', 400), ring('Bold', 440));
  land(turned, [{ op: 'setStartNode', glyph: 'b', master: 'Bold', scope: 'this', args: { id: turned.font.glyphs.b.layers.Bold.paths[0].points[1].id } }]);
  assert.match(why(turned), /from another start node in Bold/);
  // One stroke with a curve on its side and the ids a file gives, n for a node and h for a handle from one count: a moved
  // start leaves some ids out, and is read by place.
  const bow = (/** @type {string} */ m, /** @type {number} */ w, k = 0) => {
    const l = curved(m, from([[0, 0], [w, 0], [w, 200], [w + 12, 270, 1], [w + 12, 330, 1], [w, 400], [w, 600], [0, 600]].map(([x, y, h]) => ({ x, y, kind: h ? 'handle' : 'node' })), k));
    l.paths[0].points = l.paths[0].points.map((/** @type {any} */ q, /** @type {number} */ i) => ({ ...q, id: `${q.kind === 'node' ? 'n' : 'h'}${i + 1}` }));
    return l;
  };
  assert.equal(why(start(bow('Light', 80), bow('Bold', 120))), null);
  for (const k of [1, 2, 5, 6, 7]) assert.match(why(start(bow('Light', 80), bow('Bold', 120, k))), /from another start node in Bold/, `bow ${k}`);
  // Joined strokes that read the same from either start draw the very strands they draw unmoved; a T whose strokes change places does not.
  const tee = (/** @type {number} */ w) => [[250 - w, 0], [250 + w, 0], [250 + w, 600 - 2 * w], [500, 600 - 2 * w], [500, 600], [0, 600], [0, 600 - 2 * w], [250 - w, 600 - 2 * w]];
  const tees = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => start(drawn('Light', [tee(40)]), drawn('Bold', [from(tee(55), k)])));
  const draws = tees.flatMap((t, k) => (why(t) ? [] : [k]));
  assert.deepEqual(draws, [0, 1]);
  assert.deepEqual(lines(tees[1]), lines(tees[0]));
  // A counter's start can change them too: a P's bowl runs round its counter, and begins at another corner of it.
  const pee = (/** @type {number} */ w, k = 0) => [[[0, 0], [w, 0], [w, 280], [290, 280], [360, 350], [360, 530], [290, 600], [0, 600]], from([[w, 300], [w, 580], [270, 580], [360 - w, 520], [360 - w, 360], [270, 300]], k)];
  const pees = [0, 1, 2, 3, 4, 5].map((k) => start(drawn('Light', pee(70)), drawn('Bold', pee(80, k))));
  const flat = (/** @type {any} */ s) => lines(s).flat(2), far = (/** @type {number[]} */ a, /** @type {number[]} */ b) => (a.length === b.length ? Math.max(...a.map((v, i) => Math.abs(v - b[i]))) : Infinity);
  assert.equal(why(pees[0]), null);
  for (const [k, t] of pees.entries()) if (why(t)) assert.match(why(t), /from another start node in Bold/, `pee ${k}`); else assert.ok(far(flat(t), flat(pees[0])) < 10, `pee ${k} is ${far(flat(t), flat(pees[0]))} away`);
  // Read again from the start that pairs, all of this must be as it was (each case fails with one of the four left out):
  // the same strokes, or a start that gives them others is let through;
  const flag = [[0, 0], [80, 0], [80, 350], [300, 350], [300, 430], [80, 430], [80, 600], [0, 600]];
  assert.match(why(start(drawn('Light', [flag]), drawn('Bold', [[[40, 190], [160, 170], [140, 240], [20, 230], [40, 300], [-20, 320], [10, 10], [20, 0]]]))), /from another start node in Bold/, 'the strokes');
  // each stroke's last line across, as well as its first;
  const eyes = (/** @type {number} */ w, /** @type {number} */ t, out = 0) => [box(w, 600), from([[w - t, 260], [w - t, 80], [t, 80], [t, 260]], out), [[t, 340], [t, 520], [w - t, 520], [w - t, 340]]];
  assert.match(why(start(drawn('Light', [box(400, 600), [[40, 40], [40, 280], [360, 280], [360, 40]], [[40, 320], [40, 560], [360, 560], [360, 320]]]), drawn('Bold', eyes(200, 40)))), /from another start node in Bold/, 'the last line across');
  // both walls of it;
  assert.match(why(start(drawn('Light', [[[0, 0], [60, 0], [60, 350], [300, 350], [300, 410], [60, 410], [60, 600], [0, 600]]]), drawn('Bold', [[[220, -30], [210, 320], [740, 350], [750, 420], [180, 430], [190, 580], [-10, 620], [-30, 20]]]))), /from another start node in Bold/, 'the second wall');
  // and no path that runs backwards, though another start of it would pass.
  assert.match(why(start(drawn('Light', [box(200, 600), [[35, 70], [35, 530], [165, 530], [165, 70]]]), drawn('Bold', [[[0, 300], [640, 300], [640, 0], [0, 0]], [[110, 270], [110, 40], [530, 40], [530, 270]]]))), /the other way round in Bold/, 'backwards');
  // A first master too heavy to read, where this layer is not: it says whose skeleton it is, why, and which layer is left without.
  assert.equal(why(start(drawn('Light', [tee(200)]), drawn('Bold', [tee(40)]))), 'the first master\'s skeleton of the glyph cannot be read (the shape has no two walls to run strands between), so the strands of Bold have nothing to match');
  // Changes a design makes draw as before: wider, narrower, slanted, and wider than tall where the first is nearly square.
  for (const to of [box(300, 600), box(20, 600), [[0, 0], [120, 0], [320, 600], [200, 600]]]) assert.equal(why(start(light(), drawn('Bold', [to]))), null);
  assert.equal(why(start(drawn('Light', [box(200, 220)]), drawn('Bold', [box(220, 200)]))), null);
  // An intermediate layer: landmarks has no steps for it, so the refusal names the two operations, and they mend it.
  const s = start(light(), drawn('Bold', [box(120, 600)]), drawn('Light', [from(box(100, 600), 1)]));
  assert.match(why(s, 'Light~i1'), /from another start node in Light~i1 \(\{500\}\), .*; give its path the first master's start node and point ids, with setStartNode and renamePoints on that layer alone \(scope "this"\)$/);
  const pts = s.font.glyphs.b.intermediates.i1.paths[0].points.map((/** @type {any} */ p) => p.id), want = s.font.glyphs.b.layers.Light.paths[0].points.map((/** @type {any} */ p) => p.id);
  const only = { glyph: 'b', master: 'Light~i1', scope: 'this' };
  land(s, [{ op: 'setStartNode', ...only, args: { id: pts[3] } }, { op: 'renamePoints', ...only, args: { path: s.font.glyphs.b.intermediates.i1.paths[0].id, map: Object.fromEntries(from(pts, 3).map((id, i) => [id, want[i]]).filter(([a, b]) => a !== b)) } }]);
  assert.deepEqual([why(s, 'Light~i1'), size(s, 'Light~i1')], [null, [6, 600]]);
});

/** A session on b, drawn as the loops given for Light, Bold and, when there are more, Black, with live flow strands, or another pattern's lines, or an inline, on a shape of it. */
function flowSession(/** @type {any[]} */ [light, bold, black], shapes = ['*'], /** @type {any} */ mid = undefined, pattern = 'flow') {
  const font = Object.assign(braceFont(), { settings: { font: {} } }); // kept from edit to edit, so a drawing is kept too
  const drawn = (/** @type {string} */ m, /** @type {number[][][]} */ loops) => makeLayer('b', m, 600, loops.map((points) => ({ closed: true, points })));
  if (black) font.masters.push({ id: 'Black', name: 'Black', location: { wght: 900 }, metrics: { ...metrics } });
  font.glyphs = { b: { name: 'b', unicodes: [0x62], layers: { Light: drawn('Light', light), Bold: drawn('Bold', bold), ...(black ? { Black: drawn('Black', black) } : {}) }, ...(mid ? { intermediates: { i1: drawn('Light', mid) } } : {}) } };
  const s = createSession({ font, glyph: 'b' });
  s.tools.edit(shapes.map((shape, i) => ({ op: 'attachTreatment', glyph: 'b', args: { id: `t${i + 1}`, target: { shape }, ...(pattern === 'inline' ? { type: 'inline', params: { width: 8 } } : { type: 'fillLines', params: { pattern, count: 1, weight: 6 } }) }, allMasters: true })), { why: 'Test' });
  const at = (/** @type {string} */ m) => (m.includes('~') ? s.font.glyphs.b.intermediates.i1 : s.font.glyphs.b.layers[m]);
  return {
    s,
    layer: at,
    live: (/** @type {string} */ m) => s.live(at(m), m),
    why: (/** @type {string} */ m) => s.live(at(m), m).skipped[0]?.reason ?? null,
    /** Each strand's middle, in the order they are drawn, which is how they pair. @param {string} m */
    middles: (m) => s.live(at(m), m).layer.paths.map((/** @type {any} */ p) => { const b = /** @type {any} */ (layerBounds({ paths: [p] })); return [Math.round((b.xMin + b.xMax) / 2), Math.round((b.yMin + b.yMax) / 2)]; }),
    land: (/** @type {any[]} */ steps) => { const r = s.tools.edit(steps, { why: 'Mend' }); if (r.proposal) s.tools.commit(r.proposal); },
  };
}
const boxAt = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ w, /** @type {number} */ h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

test('fill lines: flow strands pair part by part in the paths\' own order, whichever part is the larger in each master (#727)', async () => {
  // An equals sign: the bars come lower first in both masters, but the lower one is the larger in Light and the smaller in Bold.
  const equals = flowSession([[boxAt(50, 100, 402, 60), boxAt(50, 300, 400, 60)], [boxAt(50, 80, 400, 100), boxAt(50, 280, 402, 100)]]);
  assert.deepEqual(equals.middles('Light'), [[251, 130], [250, 330]]);
  assert.deepEqual(equals.middles('Bold'), [[250, 130], [251, 330]]);
  const half = /** @type {any} */ (glyphAt(equals.s.font, 'b', { wght: 500 }, { axes: designAxes(equals.s.font), draw: (l, m) => equals.s.live(l, m).layer })).layer;
  assert.deepEqual(half.paths.map((/** @type {any} */ p) => Math.round(/** @type {any} */ (layerBounds({ paths: [p] })).yMin)), [127, 327], 'each strand stays in its bar half way');
  // Bold's paths put in another order, ids and all: the strands follow the ids, for two bars and for the two counters of a B.
  equals.land([{ op: 'setPathOrder', glyph: 'b', master: 'Bold', scope: 'this', args: { order: equals.layer('Bold').paths.map((/** @type {any} */ p) => p.id).reverse() } }]);
  assert.deepEqual([equals.why('Bold'), equals.middles('Bold')], [null, [[250, 130], [251, 330]]]);
  const eight = (/** @type {number} */ w) => [boxAt(0, 0, 400, 700), [...boxAt(w, w, 400 - 2 * w, 300 - w)].reverse(), [...boxAt(w, 300 + w, 400 - 2 * w, 400 - 2 * w)].reverse()];
  const plain = flowSession([eight(60), eight(70)]), turned = flowSession([eight(60), eight(70)]);
  const [outer, low, high] = turned.layer('Bold').paths.map((/** @type {any} */ p) => p.id);
  turned.land([{ op: 'setPathOrder', glyph: 'b', master: 'Bold', scope: 'this', args: { order: [outer, high, low] } }]);
  assert.equal(plain.why('Bold'), null);
  const drawnAt = (/** @type {any} */ b) => b.live('Bold').layer.paths.map((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => [q.x, q.y]));
  assert.deepEqual(drawnAt(turned), drawnAt(plain));
  // Filled bar by bar, the lines take each path's place, which then differs; the order alone mends it.
  const each = flowSession([[boxAt(50, 100, 400, 60), boxAt(50, 300, 400, 60)], [boxAt(50, 80, 400, 100), boxAt(50, 280, 400, 100)]], equals.layer('Light').paths.map((/** @type {any} */ p) => p.id));
  assert.equal(each.why('Bold'), null);
  const order = each.layer('Bold').paths.map((/** @type {any} */ p) => p.id);
  each.land([{ op: 'setPathOrder', glyph: 'b', master: 'Bold', scope: 'this', args: { order: [...order].reverse() } }]);
  assert.match(each.why('Bold'), /^the paths of the glyph come in another order in Bold than in the first master, .*; give them the first master's order, with setPathOrder on that layer alone \(scope "this"\)/);
  each.land([{ op: 'setPathOrder', glyph: 'b', master: 'Bold', scope: 'this', args: { order } }]);
  assert.equal(each.why('Bold'), null);
});

test('fill lines: flow strands are refused where a layer\'s paths come in another order than the first master\'s, and the steps named mend it (#727)', async () => {
  const dot = (/** @type {number} */ w) => boxAt(100 - w / 2, 600, w, 100), stem = (/** @type {number} */ w) => boxAt(100 - w / 2, 0, w, 500);
  const told = /^the paths of the glyph come in another order in Bold than in the first master, so its strands would pair with another part's; give them the first master's order and ids, with setPathOrder and renamePoints on that layer alone \(scope "this"\); landmarks with Light as its reference shows the order$/;
  // The dot and stem of an i, two bars and a row of three, with the ids a file gives, by place.
  const row = (/** @type {number} */ w) => [0, 200, 400].map((x) => boxAt(x, 0, w, 500));
  const cases = { i: [[dot(120), stem(80)], [stem(120), dot(160)]], bars: [row(60).slice(1), row(100).slice(1).reverse()], row: [row(60), [row(100)[1], row(100)[2], row(100)[0]]] };
  for (const [name, [light, bold]] of Object.entries(cases)) {
    const b = flowSession([light, bold]);
    assert.equal(b.why('Light'), null, name);
    assert.match(b.why('Bold'), told, name);
    const [finding] = /** @type {any} */ (await runCommand(b.s, 'landmarks b')).masters[0].findings;
    b.land(finding.repair);
    assert.equal(b.why('Bold'), null, `${name} mended`);
    b.middles('Bold').forEach(([x, y], k) => { const [u, v] = b.middles('Light')[k]; assert.ok(Math.hypot(x - u, y - v) < 60, `${name}: strand ${k} stays with its part`); });
  }
  // The order put right without the ids: only the ids are left to mend. One path of it filled alone says the same.
  const half = flowSession(cases.i);
  half.land([{ op: 'setPathOrder', glyph: 'b', master: 'Bold', scope: 'this', args: { order: half.layer('Bold').paths.map((/** @type {any} */ p) => p.id).reverse() } }]);
  assert.match(half.why('Bold'), /^the paths of the glyph have other ids in Bold than in the first master, .*; give them the first master's ids, with renamePoints on that layer alone \(scope "this"\)$/);
  assert.match(flowSession(cases.i, [half.layer('Light').paths[0].id]).why('Bold'), told);
  // A path that keeps its place is filled while two others change theirs.
  const three = [boxAt(0, 0, 400, 60), boxAt(0, 200, 60, 400), boxAt(340, 200, 60, 400)];
  const one = flowSession([three, [three[0], three[2], three[1]]], [half.layer('Light').paths[0].id]);
  assert.equal(one.why('Bold'), null);
  // An intermediate layer, which landmarks does not read.
  const mid = flowSession([cases.i[0], [dot(160), stem(120)]], ['*'], cases.i[1]);
  assert.equal(mid.why('Bold'), null);
  assert.match(mid.why('Light~i1'), /in another order in Light~i1 \(\{500\}\) than .* with setPathOrder and renamePoints on that layer alone \(scope "this"\)$/);
  // What a design does to its parts is not another order: resized, moved, slanted, or one laid nearer where the other was.
  const lean = (/** @type {number[][]} */ loop) => loop.map(([x, y]) => [x + y * 0.4, y]);
  for (const bold of [[dot(300), stem(60)], [boxAt(300, 600, 100, 100), stem(80)], [lean(dot(120)), lean(stem(80))], [boxAt(60, 420, 80, 100), boxAt(60, 0, 80, 400)]]) assert.equal(flowSession([cases.i[0], bold]).why('Bold'), null);
  // One bar moved to where the other was, which moved on: no two change places.
  const bars = (/** @type {number[]} */ xs) => xs.map((x) => boxAt(x, 0, 60, 500));
  assert.equal(flowSession([bars([0, 200, 400, 1000]), bars([0, 350, 650, 1000])]).why('Bold'), null);
  // Two that pass each other, though not so far that each is twice as near the other's place.
  assert.equal(flowSession([bars([0, 400, 500, 1000]), bars([0, 460, 440, 1000])]).why('Bold'), null);
});

test('fill lines: a flow refusal names the first master when it is the odd one out, and is read again when another master changes (#727)', async () => {
  const dot = (/** @type {number} */ w) => boxAt(100 - w / 2, 600, w, 100), stem = (/** @type {number} */ w) => boxAt(100 - w / 2, 0, w, 500);
  const right = (/** @type {number} */ w) => [dot(w + 40), stem(w)], swapped = (/** @type {number} */ w) => [stem(w), dot(w + 40)];
  const odd = flowSession([right(80), swapped(110), swapped(130)]);
  for (const [m, other] of [['Bold', 'Black'], ['Black', 'Bold']]) {
    assert.match(odd.why(m), new RegExp(`^the paths of the glyph come in another order in Light, the first master, than in ${m} and most other masters, so the strands of the others would pair with another part's; give the paths of Light the order and ids they have in ${m}, with setPathOrder and renamePoints on Light alone \\(scope "this"\\); landmarks with ${m} as its reference shows the order$`), other);
  }
  // Two masters against one: with Bold put right, Black is the odd one out, and its refusal says so though Black did not change.
  const before = odd.layer('Black');
  const fix = async (/** @type {any} */ b, /** @type {string} */ reference, /** @type {string} */ m) => b.land(/** @type {any} */ (await runCommand(b.s, `landmarks b --reference ${reference}`)).masters.find((/** @type {any} */ x) => x.master === m).findings[0].repair);
  await fix(odd, 'Light', 'Bold');
  assert.equal(odd.layer('Black'), before);
  assert.match(odd.why('Black'), /in another order in Black than in the first master/);
  // The step it names mends every master at once.
  const mended = flowSession([right(80), swapped(110), swapped(130)]);
  await fix(mended, 'Bold', 'Light');
  assert.deepEqual(['Light', 'Bold', 'Black'].map(mended.why), [null, null, null]);
  // One later master alone in its order is named itself; so is one of two that differ from the first in different ways.
  const alone = flowSession([right(80), swapped(110), right(130)]);
  assert.match(alone.why('Bold'), /in another order in Bold than in the first master/);
  // The same for a path that starts at another node.
  const from = (/** @type {number[][]} */ l, /** @type {number} */ k) => [...l.slice(k), ...l.slice(0, k)];
  const start = flowSession([[from(stem(80), 1)], [stem(110)], [stem(130)]]);
  assert.match(start.why('Black'), /^the points of the glyph pair with those of Black and most other masters from another start node in Light, the first master, so the strands of the others may run between other ends; give its path Black's start node and point ids, with setStartNode and renamePoints on Light alone \(scope "this"\); landmarks with Black as its reference shows where it should start$/);
  await fix(start, 'Bold', 'Light');
  assert.deepEqual(['Light', 'Bold', 'Black'].map(start.why), [null, null, null]);
  assert.match(flowSession([[stem(80)], [from(stem(110), 1)], [from(stem(130), 2)]]).why('Bold'), /pair with the first master's from another start node in Bold/);
});

test('fill lines: a swap in a narrow stacked glyph is refused though a part also moves far sideways, and a part that only moves is not (#727)', async () => {
  const dot = boxAt(70, 600, 60, 100), stem = boxAt(70, 0, 60, 500);
  const b = flowSession([[dot, stem], [boxAt(60, 0, 120, 500), boxAt(230, 600, 140, 100)]]);
  assert.match(b.why('Bold'), /^the paths of the glyph come in another order in Bold than in the first master, /);
  const [finding] = /** @type {any} */ (await runCommand(b.s, 'landmarks b --reference Light')).masters[0].findings;
  b.land(finding.repair);
  assert.deepEqual([b.why('Bold'), b.middles('Bold')], [null, [[300, 650], [120, 250]]]);
  // Three parts, two of them swapped; two of about one size, whose places alone are clearly closer the other way; and a dot
  // moved so far that only the sizes are.
  for (const [light, bold] of [
    [[dot, stem, boxAt(60, 800, 80, 40)], [boxAt(60, 0, 120, 500), boxAt(330, 600, 140, 100), boxAt(70, 800, 100, 60)]],
    [[boxAt(50, 310, 100, 200), boxAt(70, 0, 60, 210)], [boxAt(100, -10, 90, 220), boxAt(-190, 310, 130, 220)]],
    [[boxAt(70, 190, 60, 90), boxAt(30, 0, 140, 90)], [boxAt(-270, -10, 160, 100), boxAt(50, 200, 80, 100)]],
  ]) assert.match(flowSession([light, bold]).why('Bold'), /another order in Bold/, JSON.stringify(bold));
  // In step: the dot moved far sideways; a block that passes another and keeps its own size; two bars of one size that pass
  // each other, so neither is clearly closer the other way; and two parts that change heights but keep their sides.
  for (const [light, bold] of [
    [[dot, stem], [boxAt(230, 600, 140, 100), boxAt(60, 0, 120, 500)]],
    [[boxAt(71, 108, 58, 112), boxAt(65, 0, 70, 52)], [boxAt(76, 97, 64, 115), boxAt(138, 240, 76, 56)]],
    [[boxAt(0, 0, 400, 60), boxAt(0, 100, 400, 60)], [boxAt(0, 60, 400, 60), boxAt(390, 0, 400, 60)]],
    [[boxAt(20, 640, 70, 170), boxAt(370, -140, 210, 100)], [boxAt(50, -170, 160, 50), boxAt(350, 540, 70, 50)]],
  ]) assert.equal(flowSession([light, bold]).why('Bold'), null, JSON.stringify(bold));
});

test('fill lines: parts within a hundredth of the glyph\'s box of each other are not taken to change places (#727)', () => {
  // Two specks side by side under a mark as tall as the glyph is wide, their paths the other way round in the second list.
  const paths = (/** @type {number[][][]} */ loops) => makeLayer('b', 'Light', 600, loops.map((points) => ({ closed: true, points }))).paths;
  const pair = (/** @type {number} */ gap) => { const [tall, a, b] = [boxAt(0, 0, 1000, 1000), boxAt(300, 300, 4, 4), boxAt(300 + gap, 300, 4, 4)]; return movedPaths(paths([tall, a, b]), paths([tall, b, a])); };
  assert.equal(pair(6).size, 0);
  assert.deepEqual([...pair(8)], [[1, 2], [2, 1]]);
});

test('fill lines: concentric lines go part by part in the first master\'s path order, and are refused where a layer\'s paths come in another (#727)', async () => {
  const rings = (/** @type {any[]} */ loops, shapes = ['*']) => flowSession(loops, shapes, undefined, 'concentric');
  // An equals sign whose lower bar is the larger in Light and the smaller in Bold: two edges a ring, the lower bar's first.
  const equals = rings([[boxAt(50, 100, 402, 60), boxAt(50, 300, 400, 60)], [boxAt(50, 80, 400, 100), boxAt(50, 280, 402, 100)]]);
  const ys = (/** @type {string} */ m) => equals.middles(m).map(([, y]) => y);
  assert.deepEqual([ys('Light'), ys('Bold')], [[130, 130, 330, 330], [130, 130, 330, 330]]);
  // Bold's paths in another order, ids and all: the rings follow the ids. An edit of the first master's order is followed too.
  const turn = (/** @type {string} */ m) => equals.land([{ op: 'setPathOrder', glyph: 'b', master: m, scope: 'this', args: { order: equals.layer(m).paths.map((/** @type {any} */ p) => p.id).reverse() } }]);
  turn('Bold');
  assert.deepEqual([equals.why('Bold'), ys('Bold')], [null, [130, 130, 330, 330]]);
  turn('Light');
  assert.deepEqual([ys('Light'), ys('Bold')], [[330, 330, 130, 130], [330, 330, 130, 130]]);
  // Another order, with the ids a file gives, by place; and the same where Bold's ids are not the first master's.
  const dot = (/** @type {number} */ w) => boxAt(100 - w / 2, 600, w, 100), stem = (/** @type {number} */ w) => boxAt(100 - w / 2, 0, w, 500);
  const i = rings([[dot(120), stem(80)], [stem(120), dot(160)]]);
  assert.match(i.why('Bold'), /^the paths of the glyph come in another order in Bold than in the first master, so its lines would pair with another part's; .*; landmarks with Light as its reference shows the order$/);
  const [finding] = /** @type {any} */ (await runCommand(i.s, 'landmarks b')).masters[0].findings;
  i.land(finding.repair);
  assert.equal(i.why('Bold'), null);
  i.middles('Bold').forEach(([, y], k) => assert.ok(Math.abs(y - i.middles('Light')[k][1]) < 60));
  const fresh = (/** @type {any[]} */ loops) => { const b = rings(loops), ids = b.layer('Bold').paths.map((/** @type {any} */ p) => p.id); b.land([{ op: 'renamePoints', glyph: 'b', master: 'Bold', scope: 'this', args: { map: {}, paths: Object.fromEntries(ids.map((/** @type {string} */ id) => [id, `${id}9`])) } }]); return b; };
  assert.match(fresh([[dot(120), stem(80)], [stem(120), dot(160)]]).why('Bold'), /another order in Bold/);
  assert.equal(fresh([[dot(120), stem(80)], [dot(160), stem(120)]]).why('Bold'), null);
  // One path filled alone.
  assert.match(rings([[dot(120), stem(80)], [stem(120), dot(160)]], [i.layer('Light').paths[0].id]).why('Bold'), /another order in Bold/);
  // Within one part the order changes nothing: a path and its counter, and two strokes that overlap.
  const o = (/** @type {number} */ w) => [boxAt(0, 0, 400, 500), [...boxAt(w, w, 400 - 2 * w, 500 - 2 * w)].reverse()];
  assert.equal(rings([o(60), o(90).reverse()]).why('Bold'), null);
  const beam = (/** @type {number} */ w) => [boxAt(0, 0, 300, w), boxAt(200, 8, 300, w)];
  assert.equal(rings([beam(80), beam(100).reverse()]).why('Bold'), null, 'two strokes that overlap');
  // So does a path and its counter that change places round another part: the part keeps its place by either of them.
  const around = (/** @type {number} */ w, /** @type {number[]} */ order) => { const [outer, counter] = o(w), all = [outer, boxAt(150, 600, 100, 100), counter]; return order.map((k) => all[k]); };
  const ring = rings([around(60, [0, 1, 2]), around(90, [2, 1, 0])]);
  assert.equal(ring.why('Bold'), null);
  assert.deepEqual([ring.middles('Light'), ring.middles('Bold')].map((l) => l.map(([, y]) => y > 500)), [[false, false, true, true], [false, false, true, true]]);
  // Two parts, one of them drawn from two strokes that overlap: each outline takes the first of the paths it is drawn from.
  const between = (/** @type {number} */ w) => { const [left, right] = beam(w); return [left, boxAt(0, 300, 490, w), right]; };
  const joined = rings([between(80), between(100)]);
  const [p1, p2, p3] = joined.layer('Bold').paths.map((/** @type {any} */ p) => p.id);
  joined.land([{ op: 'setPathOrder', glyph: 'b', master: 'Bold', scope: 'this', args: { order: [p3, p2, p1] } }]);
  assert.equal(joined.why('Bold'), null);
  assert.deepEqual([joined.middles('Light'), joined.middles('Bold')].map((l) => l.map(([, y]) => y > 200)), [[false, false, true, true], [false, false, true, true]]);
});

test('fill lines: concentric lines are refused where the parts\' sizes say that two changed places though their places do not, and not where a part only takes another\'s size (#727)', async () => {
  const rings = (/** @type {any[]} */ loops) => flowSession(loops, ['*'], undefined, 'concentric');
  // An i whose dot moved both ways, so that it lies nearest to neither place, with the stem drawn first in Bold.
  const light = [boxAt(40, 600, 120, 100), boxAt(60, 0, 80, 500)], stem = boxAt(40, 0, 120, 500), dot = boxAt(330, 300, 160, 100);
  const b = rings([light, [stem, dot]]);
  assert.equal(b.why('Light'), null);
  assert.equal(movedPaths(b.layer('Light').paths, b.layer('Bold').paths).size, 0, 'the places alone do not show it');
  // landmarks goes by place too, so it may not see such an order; here it does.
  assert.equal(b.why('Bold'), 'going by the sizes of its parts, the paths of the glyph seem to come in another order in Bold than in the first master, so its lines would pair with another part\'s; if they do, give them the first master\'s order and ids, with setPathOrder and renamePoints on that layer alone (scope "this"); landmarks with Light as its reference may show the order; if the parts are meant to trade sizes, keep them as they are and use pattern flow, which goes by place alone');
  // The way out it names: flow strands do not go by size, so the very same paths draw.
  assert.equal(flowSession([light, [stem, dot]]).why('Bold'), null);
  // With the order put right and not the ids, only the sizes say so still, and landmarks says nothing of ids.
  const ids = rings([light, [stem, dot]]);
  ids.land([{ op: 'setPathOrder', glyph: 'b', master: 'Bold', scope: 'this', args: { order: ids.layer('Bold').paths.map((/** @type {any} */ p) => p.id).reverse() } }]);
  assert.match(ids.why('Bold'), /^going by the sizes of its parts, the paths of the glyph seem to have other ids in Bold .*; if they do, give them the first master's ids, with renamePoints on that layer alone \(scope "this"\); if the parts are meant/);
  // Flow is named only where it draws. One path filled alone takes another place among the paths there, which flow refuses too;
  const reverse = (/** @type {any} */ g) => g.land([{ op: 'setPathOrder', glyph: 'b', master: 'Bold', scope: 'this', args: { order: g.layer('Bold').paths.map((/** @type {any} */ p) => p.id).reverse() } }]);
  const [alone, aloneFlow] = ['concentric', 'flow'].map((pattern) => { const g = flowSession([light, [stem, dot]], [ids.layer('Light').paths[0].id], undefined, pattern); reverse(g); return g; });
  assert.match(aloneFlow.why('Bold'), /^the paths of the glyph come in another order in Bold/);
  assert.match(alone.why('Bold'), /^going by the sizes of its parts, .*with renamePoints on that layer alone \(scope "this"\)$/);
  // and where the places say it of the paths as their ids pair them, it is a fact, which flow says too.
  const three = [[boxAt(71, 0, 297, 132), boxAt(42, 183, 286, 134), boxAt(105, 417, 98, 292)], [boxAt(105, 409, 114, 282), boxAt(43, 198, 290, 137), boxAt(363, -325, 327, 137)]];
  for (const pattern of ['concentric', 'flow']) {
    const g = flowSession(three, ['*'], undefined, pattern), [p, q, r] = g.layer('Bold').paths.map((/** @type {any} */ x) => x.id);
    g.land([{ op: 'setPathOrder', glyph: 'b', master: 'Bold', scope: 'this', args: { order: [p, r, q] } }]);
    assert.match(g.why('Bold'), /^the paths of the glyph (come in another order|have other ids) in Bold (?!.*pattern flow)/, pattern);
  }
  // Where the order is another by place too, but the ids pair the paths where they lie, only the sizes refuse them still: flow, which follows the ids, draws.
  const listed = [[boxAt(-28, 0, 251, 100), boxAt(19, 176, 174, 183), boxAt(36, 395, 146, 242)], [boxAt(22, 176, 194, 188), boxAt(-338, -312, 271, 105), boxAt(35, 395, 166, 247)]];
  const [listedRings, listedFlow] = ['concentric', 'flow'].map((pattern) => {
    const g = flowSession(listed, ['*'], undefined, pattern), [p, q, r] = g.layer('Bold').paths.map((/** @type {any} */ x) => x.id);
    g.land([{ op: 'setPathOrder', glyph: 'b', master: 'Bold', scope: 'this', args: { order: [p, r, q] } }]);
    return g.why('Bold');
  });
  assert.match(listedRings, /^going by the sizes of its parts, .* use pattern flow/);
  assert.equal(listedFlow, null);
  b.land(/** @type {any} */ (await runCommand(b.s, 'landmarks b --reference Light')).masters[0].findings[0].repair);
  assert.deepEqual([b.why('Bold'), b.middles('Bold')], [null, [[410, 350], [410, 350], [100, 250], [100, 250]]]);
  // With two masters against the first, the first is named.
  assert.match(rings([light, [stem, dot], [boxAt(30, 0, 140, 500), boxAt(340, 310, 170, 110)]]).why('Bold'), /^going by the sizes of its parts, the paths of the glyph seem to come in another order in Light, the first master, than in Bold and most other masters, .*; if they do, give the paths of Light the order and ids they have in Bold, .*use pattern flow/);
  // In step: the same with its paths in order; a small part over a large one that take each other's sizes where they
  // stand; two bars that differ by two units and trade that, one of them also moved past the other; and three parts that the
  // other order would put in others' places.
  for (const [first, bold] of [
    [light, [dot, stem]],
    [[boxAt(0, 300, 60, 60), boxAt(0, 0, 300, 200)], [boxAt(0, 300, 300, 200), boxAt(0, 0, 60, 60)]],
    [[boxAt(50, 100, 402, 60), boxAt(50, 300, 400, 60)], [boxAt(50, 80, 400, 60), boxAt(50, 280, 402, 60)]],
    [[boxAt(0, 0, 402, 60), boxAt(0, 100, 400, 60)], [boxAt(0, 60, 440, 100), boxAt(450, 0, 442, 100)]],
    [[boxAt(140, 240, 150, 390), boxAt(80, 230, 50, 60), boxAt(360, 270, 150, 370)], [boxAt(230, 570, 140, 200), boxAt(100, 360, 90, 500), boxAt(230, 230, 120, 180)]],
  ]) assert.equal(rings([first, bold]).why('Bold'), null, JSON.stringify(bold));
});

test('fill lines: two parts whose boxes nearly coincide are not refused for a few units where their ink says they are in step, and a real swap of them still is (#727)', () => {
  // Two wedges either side of a diagonal, each a few units off: by place, then by size, their boxes alone say they are swapped.
  const cases = {
    place: [[[[30, 20], [420, -10], [152, 100], [-20, 240]], [[340, 290], [-40, 260], [228, 150], [380, 40]]], [[[-20, 10], [340, 20], [152, 100], [-20, 270]], [[360, 240], [10, 250], [228, 150], [400, -20]]]],
    size: [[[[-40, 30], [210, 20], [96, 124], [-20, 300]], [[270, 300], [-10, 310], [144, 186], [230, -10]]], [[[20, -10], [260, 10], [96, 124], [-30, 300]], [[210, 340], [-10, 360], [144, 186], [240, 60]]]],
  };
  for (const [name, [light, bold]] of Object.entries(cases)) {
    const b = flowSession([light, bold], ['*'], undefined, 'concentric');
    assert.deepEqual([b.why('Light'), b.why('Bold')], [null, null], name);
    // Nor does landmarks offer to swap them.
    assert.deepEqual(correspondence(b.s.font, 'b').masters[0].findings, [], name);
    // Half way too each ring, drawn as two edges, stays inside its own part.
    const half = /** @type {any} */ (glyphAt(b.s.font, 'b', { wght: 500 }, { axes: designAxes(b.s.font), draw: (l, m) => b.s.live(l, m).layer })).layer;
    assert.equal(half.paths.length, 4, name);
    for (const [k, path] of half.paths.entries()) {
      const part = light[k >> 1].map(([x, y], n) => ({ x: (x + bold[k >> 1][n][0]) / 2, y: (y + bold[k >> 1][n][1]) / 2 }));
      assert.ok(path.points.every((/** @type {any} */ p) => pointInPolygon(p, part)), `${name}, edge ${k}`);
    }
  }
  // A true swap of two such wedges is refused.
  const wedges = (/** @type {number} */ w, /** @type {number} */ g) => [[[0, 0], [w - g, 0], [0, 400 - g]], [[w, 400], [g, 400], [w, g]]];
  const swap = flowSession([wedges(300, 40), wedges(320, 40).reverse()], ['*'], undefined, 'concentric');
  assert.match(swap.why('Bold'), /in another order in Bold/);
  const [found] = correspondence(swap.s.font, 'b').masters[0].findings;
  assert.deepEqual([found.kind, found.repair?.map((r) => r.op).includes('setPathOrder')], ['order', true], 'landmarks mends it');
  // Where each wedge has the other's number of points, the numbers are what is said, not an order that would send each across.
  const [near, far] = wedges(300, 40), more = (/** @type {number[][]} */ [a, b, c]) => [a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], b, c];
  const uneven = flowSession([[more(near), far], [near, more(far)]], ['*'], undefined, 'concentric');
  assert.deepEqual(correspondence(uneven.s.font, 'b').masters[0].findings.map((f) => [f.kind, f.repair]), [['points', null], ['points', null]]);
  // So is a counter listed before its contour, where the thick side of the letter is the other one: the ink then seems in step.
  const heavy = [[[[0, 1], [320, -3], [315, 517], [1, 514]], [[56, 508], [304, 509], [305, 101], [55, 100]]], [[[55, 408], [307, 412], [304, 7], [55, 6]], [[-4, -3], [321, -2], [318, 512], [-3, 513]]]];
  for (const pair of [heavy, [...heavy].reverse()]) {
    // Rings find the outer path by its shape, so they draw; landmarks says which is which.
    const thick = flowSession(pair, ['*'], undefined, 'concentric');
    assert.equal(thick.why('Bold'), null);
    const [turned] = correspondence(thick.s.font, 'b').masters[0].findings;
    assert.deepEqual([turned.kind, turned.repair?.some((r) => r.op === 'setPathOrder')], ['order', true]);
    assert.deepEqual(correspondence(flowSession([pair[0], [...pair[1]].reverse()]).s.font, 'b').masters[0].findings, [], 'in step');
  }
  // A box in a box is not a path in a path: two wedges in step, of which the one box holds the other's, and in the next layer the other way.
  const [one, other] = [[[[0, 0], [300, 0], [0, 300]], [[290, 290], [10, 290], [290, 10]]], [[[10, 10], [290, 10], [10, 290]], [[300, 300], [0, 300], [300, 0]]]].map((l) => makeLayer('b', 'Light', 600, l.map((points) => ({ closed: true, points }))).paths);
  assert.equal(sameWay(one, other, boxesOf(one), boxesOf(other), 0, 1), true);
  const stepped = (/** @type {number[][][][]} */ lists) => {
    const [a, b] = lists.map((l) => makeLayer('b', 'Light', 600, l.map((points) => ({ closed: true, points }))).paths);
    return sameWay(a, b, boxesOf(a), boxesOf(b), 0, 1);
  };
  assert.equal(stepped([[[[0, 0], [300, 0], [0, 300]], [[300, 300], [10, 280], [280, 10]]], [[[0, 0], [290, 20], [20, 290]], [[300, 300], [0, 300], [300, 0]]]]), true, 'wedges whose tips lie in one another');
  const nested = [boxAt(0, 0, 300, 300), boxAt(80, 2, 218, 296)];
  for (const both of [nested, [...nested].reverse()]) assert.equal(stepped([both, both]), true, 'a counter that stays inside its contour');
  // A round contour with its nodes on the diagonals is wider than the box of its nodes, and its counter lies in it all the same.
  const light = [[[367, 415, 'smooth'], [283, 510, 'o'], [147, 510, 'o'], [63, 415, 'smooth'], [-21, 320, 'o'], [-21, 166, 'o'], [63, 71, 'smooth'], [147, -24, 'o'], [283, -24, 'o'], [367, 71, 'smooth'], [452, 166, 'o'], [452, 320, 'o']],
    [[335, 423, 'smooth'], [402, 348, 'o'], [402, 227, 'o'], [335, 152, 'smooth'], [269, 78, 'o'], [162, 78, 'o'], [96, 152, 'smooth'], [29, 227, 'o'], [29, 348, 'o'], [96, 423, 'smooth'], [162, 498, 'o'], [269, 498, 'o']]];
  const counter = [[335, 334, 'smooth'], [401, 259, 'o'], [401, 138, 'o'], [335, 63, 'smooth'], [269, -12, 'o'], [161, -12, 'o'], [95, 63, 'smooth'], [29, 138, 'o'], [29, 259, 'o'], [95, 334, 'smooth'], [161, 408, 'o'], [269, 408, 'o']];
  assert.equal(stepped(/** @type {any} */ ([light, [counter, light[0]]])), false, 'a round counter listed before its contour');
  // Three that go round by their numbers of points stay a round: no path is named twice.
  const longer = (/** @type {number[][]} */ loop, /** @type {number} */ n) => Array.from({ length: n }).reduce((/** @type {any} */ l) => [l[0], [(l[0][0] + l[1][0]) / 2, (l[0][1] + l[1][1]) / 2], ...l.slice(1)], loop);
  const lid = boxAt(0, 600, 300, 40), round = flowSession([[near, longer(far, 1), longer(lid, 1)], [longer(near, 2), far, lid]], ['*'], undefined, 'concentric');
  const told = correspondence(round.s.font, 'b').masters[0];
  assert.deepEqual(told.order, [1, 2, 0].map((k) => told.paths[k].path));
  // Nor do nodes crowded at one end of a long side in one layer, and at the other end in the next, hide it: those move the
  // middle of the nodes, and not that of the area. Both drew, the ring and the strand of each part crossing to the other's.
  const crowded = {
    concentric: [[[[-2, -4], [453, -1], [74, 230], [60, 238], [47, 246], [34, 254], [20, 262], [7, 270]], [[490, 312], [44, 323], [424, 86], [438, 78], [451, 69], [464, 61], [478, 53], [491, 44]]], [[[518, 317], [33, 317], [48, 309], [63, 300], [77, 292], [92, 284], [107, 275], [522, 37]], [[-3, -3], [477, 4], [462, 12], [448, 21], [433, 29], [419, 38], [405, 46], [-4, 287]]]],
    flow: [[[[-1, 5], [195, 3], [189, 14], [183, 24], [177, 35], [171, 46], [-1, 358]], [[229, 389], [35, 393], [41, 382], [47, 372], [53, 361], [58, 351], [227, 42]]], [[[261, 476], [36, 477], [228, 88], [234, 75], [241, 61], [247, 48], [254, 35]], [[3, -7], [224, 3], [32, 392], [26, 406], [19, 419], [13, 432], [6, 446]]]],
  };
  for (const [pattern, [light, bold]] of Object.entries(crowded)) {
    assert.match(flowSession([light, bold], ['*'], undefined, pattern).why('Bold'), /in another order in Bold/, pattern);
    assert.equal(flowSession([light, [...bold].reverse()], ['*'], undefined, pattern).why('Bold')?.includes('another order') ?? false, false, `${pattern}, in step`);
  }
  // A path and its counter lie round one middle, so the ink says nothing and the boxes stand: this swap was refused, and is.
  const o = (/** @type {number} */ w, /** @type {number} */ x) => [boxAt(0, 0, w, 390), [...boxAt(x, 50, w - 100, 290)].reverse()];
  assert.match(flowSession([o(480, 40), o(460, 55).reverse()]).why('Bold'), /in another order in Bold/);
  // Two parts that stand apart and change sides are judged by their boxes, wherever their nodes crowd.
  const crowd = (/** @type {number} */ l, /** @type {number} */ b, /** @type {number} */ w, /** @type {number} */ h, /** @type {number} */ d) => [[l, b], [l + d, b], [l + 2 * d, b], [l + 3 * d, b], [l + w, b], [l + w, b + h], [l, b + h]];
  const top = (/** @type {number} */ l, /** @type {number} */ b, /** @type {number} */ w, /** @type {number} */ h) => [[l, b], [l + w, b], [l + w, b + h], [l + w - 10, b + h], [l + w - 20, b + h], [l + w - 30, b + h], [l, b + h]];
  const paths = (/** @type {number[][][]} */ loops) => makeLayer('b', 'Light', 600, loops.map((points) => ({ closed: true, points }))).paths;
  assert.equal(movedPaths(paths([crowd(150, 190, 60, 230, 10), top(0, 300, 70, 250)]), paths([crowd(120, 590, 72, 460, 12), top(230, 780, 70, 475)])).size, 2);
  // A path that crosses itself has loops that cancel out, and an area whose middle can lie anywhere: there the boxes stand.
  const bows = [[[[5, 7], [338, 398], [339, 4], [2, 399]], [[381, 459], [53, 49], [49, 455], [387, 58]]], [[[335, 529], [49, 53], [52, 528], [329, 47]], [[-6, -4], [290, 476], [291, -2], [-5, 481]]]];
  assert.equal(movedPaths(paths(bows[0]), paths(bows[1])).size, 2);
  // The middle is that of the curved outline: two parts on much the same four nodes, one hollowed from above and one from below.
  const hollow = (/** @type {number} */ x, /** @type {boolean} */ up) => ({ closed: true, points: [[x, 0], ...(up ? [[x + 100, 300, 1], [x + 200, 300, 1]] : []), [x + 300, 0], [x + 300, 300], ...(up ? [] : [[x + 200, 0, 1], [x + 100, 0, 1]]), [x, 300]].map(([px, y, h], i) => ({ id: `n${i}`, kind: h ? 'handle' : 'node', x: px, y })) });
  assert.equal(movedPaths([hollow(0, false), hollow(10, true)], [hollow(10, false), hollow(0, true)]).size, 0);
  // So are two whose boxes lie apart in only one of the two layers, or share under half their ground in one, and three that go round.
  const apart = {
    'in the first': [[[[70, 100], [420, 100], [70, 380]], [[410, 270], [50, 270], [410, 60]]], [[[10, 0], [380, 0], [10, 200]], [[430, 240], [40, 240], [430, 20]]]],
    'in the later': [[[[70, 40], [400, 40], [70, 380]], [[370, 350], [80, 350], [370, 110]]], [[[130, 120], [340, 120], [130, 330]], [[400, 330], [80, 330], [400, 0]]]],
    'three': [[[[60, 70], [290, 70], [60, 340]], [[330, 300], [70, 300], [330, 60]], [[0, 30], [380, 30], [0, 390]]], [[[100, 40], [490, 40], [100, 310]], [[440, 410], [40, 410], [440, 60]], [[110, 110], [440, 110], [110, 370]]]],
  };
  for (const [what, [first, later]] of Object.entries(apart)) assert.equal(movedPaths(paths(first), paths(later)).size, first.length, what);
});

test('fill lines: a refusal for the order of the paths names the first master, says so first where the layers have other numbers of paths, and counts masters alone (#727)', async () => {
  const dot = (/** @type {number} */ w) => boxAt(100 - w / 2, 600, w, 100), stem = (/** @type {number} */ w) => boxAt(100 - w / 2, 0, w, 500);
  const right = (/** @type {number} */ w) => [dot(w + 40), stem(w)], swapped = (/** @type {number} */ w) => [stem(w), dot(w + 40)];
  // With Bold the font's default master, landmarks alone would mend Light; with the reference named, it mends Bold.
  const b = flowSession([right(80), swapped(110)]);
  b.s.font.defaultMaster = 'Bold';
  const command = /** @type {RegExpExecArray} */ (/landmarks with (\w+) as its reference shows the order$/.exec(b.why('Bold')))[1];
  assert.equal(/** @type {any} */ (await runCommand(b.s, 'landmarks b')).reference, 'Bold');
  const { masters: [found] } = /** @type {any} */ (await runCommand(b.s, `landmarks b --reference ${command}`));
  assert.equal(found.master, 'Bold');
  b.land(found.findings[0].repair);
  assert.equal(b.why('Bold'), null);
  // A path more: the layers are incompatible, which comes first, and landmarks cannot help.
  const more = flowSession([right(80), [...swapped(110), boxAt(500, 0, 60, 60)]], [b.layer('Light').paths[0].id]);
  assert.equal(more.why('Bold'), "Bold has 3 closed paths and Light, the first master, has 2, so the layers are incompatible, and the paths they share lie in other places, so its strands would pair with another part's; give the layers the same paths first, then the same order");
  // An intermediate layer is no master: with two masters neither is odd, whichever way its own master stands.
  const mid = flowSession([right(80), swapped(110)], ['*'], swapped(95));
  assert.match(mid.why('Light~i1'), /in another order in Light~i1 \(\{500\}\) than in the first master/);
  assert.match(mid.why('Bold'), /in another order in Bold than in the first master/);
  // With three, two of them against the first, it is, and the intermediate layer says the same as they do.
  const odd = flowSession([right(80), swapped(110), swapped(130)], ['*'], swapped(95));
  for (const m of ['Bold', 'Black', 'Light~i1']) assert.match(odd.why(m), /in another order in Light, the first master, than in /, m);
});

test('fill lines: a refusal that names the odd one out is read again when another master changes, a junction treatment on the layer or not (#727)', () => {
  // A stored file can hold both, though attachTreatment refuses the pair: plan then reads the ink outline, not the stored layer.
  const cross = (/** @type {number} */ w) => [boxAt(300, 200, 300, w), boxAt(420, 0, w, 500)];
  const right = (/** @type {number} */ w) => [boxAt(0, 600, w + 40, 100), boxAt(0, 0, w, 500), ...cross(w)], swapped = (/** @type {number} */ w) => { const [a, b, ...rest] = right(w); return [b, a, ...rest]; };
  const started = (/** @type {number} */ w) => { const [[p, ...rest], ...others] = right(w); return [[...rest, p], ...others]; };
  // What is refused: the order of the paths, or where the first of them starts. Black is right in neither, and Bold agrees with it, then with Light.
  for (const [other, before, after] of /** @type {const} */ ([
    [swapped, /in another order in Light, the first master, than in Black/, /in another order in Black than in the first master/],
    [started, /pair with those of Black and most other masters from another start node in Light, the first master/, /pair with the first master's from another start node in Black/],
  ])) for (const joined of [true, false]) for (const fill of [{ type: 'fillLines', params: { pattern: 'flow', count: 1, weight: 6 } }, { type: 'inline', params: { width: 8 } }]) {
    const what = `${other.name}, ${fill.type}, ${joined ? 'with' : 'without'} a junction treatment`;
    const layers = (/** @type {number[][][]} */ bold) => Object.fromEntries(Object.entries({ Light: right(80), Bold: bold, Black: other(100) }).map(([m, loops]) => {
      const layer = /** @type {any} */ (makeLayer('b', m, 700, loops.map((points) => ({ closed: true, points }))));
      const junction = [...inkOutline(layer).source.keys()].find((id) => id.startsWith('nx'));
      layer.treatments = [...(joined ? [{ id: 't1', type: 'inkTrap', target: { junction }, params: { depth: 10, aperture: 5 } }] : []), { id: 't2', target: { shape: layer.paths[0].id }, ...fill }];
      return [m, layer];
    }));
    const drawn = layers(other(90)), black = drawn.Black;
    const env = { unitsPerEm: 1000, layer: 'Black', master: { id: 'Black', name: 'Black' }, glyphs: { b: { name: 'b', layers: drawn } } };
    const why = () => liveLayer(black, env).skipped.find((/** @type {any} */ x) => x.id === 't2')?.reason;
    assert.match(why(), before, what);
    env.glyphs = { b: { name: 'b', layers: { ...drawn, Bold: layers(right(90)).Bold } } };
    assert.match(why(), after, what);
  }
});

test('fill lines: concentric lines go by place where the first master lacks a path\'s id, and landmarks is named only where the layers have as many paths (#727)', () => {
  // An equals sign whose lower bar is the smaller in Light and the larger in Bold, where one id, or both, are Bold's own.
  for (const own of [[0], [1], [0, 1]]) {
    const b = flowSession([[boxAt(50, 100, 400, 60), boxAt(50, 300, 402, 60)], [boxAt(50, 80, 402, 100), boxAt(50, 280, 400, 100)]], ['*'], undefined, 'concentric');
    b.land([{ op: 'renamePoints', glyph: 'b', master: 'Bold', scope: 'this', args: { map: {}, paths: Object.fromEntries(own.map((k) => b.layer('Bold').paths[k].id).map((id) => [id, `${id}9`])) } }]);
    assert.deepEqual([b.why('Bold'), b.middles('Bold').map(([, y]) => y)], [null, [130, 130, 330, 330]], `ids ${own}`);
  }
  // An i in another order: with an open path more in Bold, its closed paths can still be put in order, but landmarks pairs none.
  const i = flowSession([[boxAt(40, 600, 120, 100), boxAt(60, 0, 80, 500)], [boxAt(40, 0, 120, 500), boxAt(20, 600, 160, 100)]]);
  assert.match(i.why('Bold'), /on that layer alone \(scope "this"\); landmarks with Light as its reference shows the order$/);
  i.land([{ op: 'addPath', glyph: 'b', master: 'Bold', scope: 'this', args: { points: [[300, 0], [300, 500]], closed: false } }]);
  assert.equal(i.layer('Bold').paths.length, 3);
  assert.match(i.why('Bold'), /in another order in Bold .* on that layer alone \(scope "this"\)$/);
  // Two of four bars filled one at a time, whose ids tell that Bold's order is another: where they also pass each other a
  // little, landmarks, which goes by place, finds nothing, so it is not said to show it.
  const bars = (/** @type {number[]} */ xs) => xs.map((x) => boxAt(x, 0, 10, 500));
  for (const [xs, word, found] of /** @type {const} */ ([[[0, 451, 449, 1000], 'may show', 0], [[0, 420, 480, 1000], 'shows', 1]])) for (const pattern of ['flow', 'concentric']) {
    const id = i.layer('Light').paths[1].id, row = flowSession([bars([0, 400, 500, 1000]), bars([...xs])], [id], undefined, pattern);
    const [p, q, r, s4] = row.layer('Bold').paths.map((/** @type {any} */ x) => x.id);
    row.land([{ op: 'setPathOrder', glyph: 'b', master: 'Bold', scope: 'this', args: { order: [p, r, q, s4] } }]);
    assert.match(row.why('Bold'), new RegExp(`^the paths of the glyph come in another order in Bold .*; landmarks with Light as its reference ${word} the order$`));
    assert.equal(correspondence(row.s.font, 'b', { reference: 'Light' }).masters[0].findings.length, found);
  }
});

test('inline: refused by name where a layer\'s path starts at another node than the first master\'s, or its paths come in another order, and that changes the channel (#727)', async () => {
  const inlined = (/** @type {any[]} */ loops, /** @type {any} */ mid = undefined, shapes = ['*']) => flowSession(loops, shapes, mid, 'inline');
  const from = (/** @type {number[][]} */ l, /** @type {number} */ k) => [...l.slice(k), ...l.slice(0, k)];
  const drawn = (/** @type {any} */ b, m = 'Bold') => b.live(m).layer.paths.map((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => [q.x, q.y]));
  const bar = boxAt(0, 0, 80, 600), wide = boxAt(0, 0, 120, 600);
  const right = drawn(inlined([[bar], [wide]]));
  // Moved three nodes it drew, up the bar in Light and down it in Bold, so the channel shrank to nothing half way; moved one
  // or two, or turned round, the words were of a wall. The steps it names mend it.
  for (const moved of [from(wide, 3), from(wide, 1), from(wide, 2)]) {
    const b = inlined([[bar], [moved]]);
    assert.match(b.why('Bold'), /^the points of b pair with the first master's from another start node in Bold, so its channel may run between other ends; give its path the first master's start node and point ids, with setStartNode and renamePoints on that layer alone \(scope "this"\); landmarks with Light as its reference shows where it should start$/);
    b.land(/** @type {any} */ (await runCommand(b.s, 'landmarks b --reference Light')).masters[0].findings[0].repair);
    assert.deepEqual([b.why('Bold'), drawn(b)], [null, right]);
  }
  assert.match(inlined([[bar], [[...wide].reverse()]]).why('Bold'), /the other way round in Bold, so its channel .* with reversePath/);
  assert.match(inlined([[bar], [wide]], [from(boxAt(0, 0, 100, 600), 3)]).why('Light~i1'), /from another start node in Light~i1 \(\{500\}\)/);
  assert.match(inlined([[from(bar, 3)], [wide], [boxAt(0, 0, 140, 600)]]).why('Bold'), /those of Bold and most other masters from another start node in Light, the first master, so the channel of the others/);
  // Where the start changes nothing the channel follows, as a counter's here, it draws as it did; and where the right start
  // would not draw either, the reason stands.
  const ring = (/** @type {number} */ w, k = 0) => [boxAt(0, 0, w, 600), from([...boxAt(80, 80, w - 160, 440)].reverse(), k)];
  const [still, turned] = [0, 2].map((k) => inlined([ring(400), ring(440, k)]));
  assert.deepEqual([still.why('Bold'), turned.why('Bold')], [null, null]);
  assert.deepEqual(drawn(turned).slice(2), drawn(still).slice(2));
  const [thin, thinMoved] = [0, 3].map((k) => inlined([[bar], [from(boxAt(0, 0, 10, 600), k)]]).why('Bold'));
  assert.ok(thin);
  assert.equal(thinMoved, thin);
  // More than a hundredth of the em is another channel, as in a dot whose short channel runs the other way.
  assert.match(inlined([[boxAt(0, 0, 40, 90)], [from(boxAt(0, 0, 44, 96), 3)]]).why('Bold'), /from another start node in Bold/);
  // A path whose id the first master lacks has nothing to pair with: the words for that stand.
  const own = inlined([[bar], [from(wide, 3)]]);
  own.land([{ op: 'renamePoints', glyph: 'b', master: 'Bold', scope: 'this', args: { map: {}, paths: { [own.layer('Bold').paths[0].id]: 'p9' } } }]);
  assert.match(own.why('Bold'), /its paths are not the same as this master's; make the masters compatible first/);
  // Two bars in the other order: with the ids a file gives, by place, and with their own. Both drew, each channel blending into the other bar's.
  const bars = (/** @type {number} */ h) => [boxAt(50, 100, 400, h), boxAt(50, 300, 400, h)], swapped = inlined([bars(60), bars(100).reverse()]);
  assert.match(swapped.why('Bold'), /^the paths of the glyph come in another order in Bold than in the first master, so its channel would pair with another part's; give them the first master's order and ids, with setPathOrder and renamePoints on that layer alone \(scope "this"\); landmarks with Light as its reference shows the order$/);
  swapped.land(/** @type {any} */ (await runCommand(swapped.s, 'landmarks b --reference Light')).masters[0].findings[0].repair);
  assert.deepEqual([swapped.why('Bold'), drawn(swapped)], [null, drawn(inlined([bars(60), bars(100)]))]);
  const turn = (/** @type {any} */ b) => b.land([{ op: 'setPathOrder', glyph: 'b', master: 'Bold', scope: 'this', args: { order: b.layer('Bold').paths.map((/** @type {any} */ p) => p.id).reverse() } }]);
  const kept = inlined([bars(60), bars(100)]);
  turn(kept);
  assert.match(kept.why('Bold'), /^the paths of the glyph come in another order in Bold .*; give them the first master's order, with setPathOrder on that layer alone/);
  turn(kept);
  assert.equal(kept.why('Bold'), null);
  // An inline on one bar alone takes no place from the other, so with its own ids it draws in that bar.
  const one = inlined([bars(60), bars(100)], undefined, [kept.layer('Light').paths[1].id]), before = drawn(one).at(-1);
  turn(one);
  assert.deepEqual([one.why('Bold'), drawn(one).at(-1)], [null, before]);
});

test('the start of a path that pairs with the first master\'s is the one that trying each in turn finds (#727)', () => {
  // Ovals of 24 nodes, every other one smooth: near starts pair as well as the closest, which cannot pair where the others are the smooth ones.
  const oval = (/** @type {number} */ w, corner = 0) => Array.from({ length: 24 }, (_, i) => ({ kind: 'node', nodeType: i % 2 === corner ? 'corner' : 'smooth', x: w * Math.cos(i * Math.PI / 12), y: 300 * Math.sin(i * Math.PI / 12) }));
  const from = (/** @type {any[]} */ list, /** @type {number} */ k) => ({ closed: true, points: [...list.slice(k), ...list.slice(0, k)] }), ref = from(oval(300), 0);
  for (const points of [oval(300), oval(900), oval(900).reverse(), oval(400, 1)]) for (const k of points.keys()) {
    const path = from(points, k), first = points.findIndex((_, i) => i > 0 && !pairedElsewhere(ref, from(path.points, i), false));
    if (pairedElsewhere(ref, path, false)) assert.deepEqual(pairedStart(ref, path), first < 0 ? null : from(path.points, first));
  }
});

/**
 * Light, Bold and an intermediate layer of n at 500 that lies off the line between them. In turn a composite nn places n: with a layer
 * of its own there, whose second n sits elsewhere, or without, and o, which has no layer there; ring places nn; mix has a path of its own beside n.
 * @param {{ own: boolean, angle?: number, swaps?: string[][] }} o
 */
function italicFont({ own, angle = 10, swaps }) {
  const metrics = { ascender: 750, capHeight: 700, xHeight: 500, baseline: 0, descender: -250 };
  const box = (/** @type {number} */ x, /** @type {number} */ w) => /** @type {any} */ ({ closed: true, points: [[x, 0], [x + w, 0], [x + w, 500], [x, 500]] });
  const place = (/** @type {string} */ id, /** @type {string} */ base, /** @type {number} */ x) => ({ id, base, transform: [1, 0, 0, 1, x, 0] });
  const layer = (/** @type {string} */ name, /** @type {string} */ m, /** @type {number} */ width, /** @type {any[]} */ paths, /** @type {any[]} */ components = []) => ({ ...makeLayer(name, m, width, paths), components });
  /** @param {string} name @param {number} code @param {(m: string, i: number) => any} draw @param {any} [at] */
  const glyph = (name, code, draw, at) => ({ name, unicodes: [code], layers: { Light: draw('Light', 0), Bold: draw('Bold', 1) }, ...(at ? { intermediates: { i1: at } } : {}) });
  return /** @type {any} */ ({
    familyName: 'Lean', unitsPerEm: 1000, rev: 0, defaultMaster: 'Light', settings: { font: { derivedStyles: { Light: { angle, ...(swaps ? { swaps } : {}) } } } },
    masters: [{ id: 'Light', name: 'Light', location: { wght: 300 }, metrics }, { id: 'Bold', name: 'Bold', location: { wght: 700 }, metrics }],
    designspace: { axes: [{ id: 'axis1', tag: 'wght', name: 'Weight', minimum: 300, default: 300, maximum: 700, inner: '' }], instances: [], extra: [], extraSources: [], intermediates: [{ id: 'i1', name: '{500}', master: 'Light', location: { wght: 500 } }] },
    glyphs: {
      n: glyph('n', 0x6e, (m, i) => layer('n', m, 400, [box(50, 60 + i * 100)]), layer('n', 'Light', 400, [box(80, 200)])),
      o: glyph('o', 0x6f, (m, i) => layer('o', m, 400, [box(20, 30 + i * 50)])),
      nn: glyph('nn', 0x6d, (m, i) => layer('nn', m, 800, [], [place('c1', 'n', 0), place('c2', 'n', 400 + i * 40), place('c3', 'o', 0)]), own ? layer('nn', 'Light', 800, [], [place('c1', 'n', 0), place('c2', 'n', 470), place('c3', 'o', 0)]) : undefined),
      ring: glyph('ring', 0x72, (m) => layer('ring', m, 800, [], [place('c1', 'nn', 10)])),
      mix: glyph('mix', 0x78, (m, i) => layer('mix', m, 800, [box(600, 20 + i * 20)], [place('c1', 'n', 0)])),
    },
  });
}

test('the variable italic is the upright slanted at every weight, also a composite with an intermediate layer and one whose base has one (#1063)', async () => {
  const lean = Math.tan((10 * Math.PI) / 180);
  for (const own of [true, false]) {
    const font = italicFont({ own }), [upright, italic] = [await compileVariable(font), await compileVariable(font, { italic: true })].map((r) => /** @type {any} */ (r).font.bytes);
    for (const wght of [300, 400, 500, 600, 700]) for (const name of ['n', 'o', 'mix', 'nn', 'ring']) {
      const want = shaper(upright, { wght }).points(name), got = shaper(italic, { wght }).points(name);
      assert.equal(got.length, want.length, `${name} ${wght}`);
      want.forEach(([x, y], i) => assert.ok(Math.abs(got[i][0] - (x + y * lean)) <= 1.5 && Math.abs(got[i][1] - y) <= 1, `${name} at ${wght}${own ? '' : ', no layer of its own'}: point ${i} is at ${got[i]}, not ${[x + y * lean, y]}`));
    }
  }
  // Bases with a layer at one place in different masters, and one there beside the composite's own.
  for (const own of [true, false]) {
    const font = italicFont({ own }), box = font.glyphs.o.layers.Bold.paths[0];
    font.designspace.intermediates.push({ id: 'i2', name: '{500} Bold', master: 'Bold', location: { wght: 500 } });
    font.glyphs.o.intermediates = { i2: { ...makeLayer('o', 'Bold', 400, [{ closed: true, points: box.points.map((/** @type {any} */ q) => [q.x + 90, q.y]) }]), components: [] } };
    if (own) font.glyphs.nn.intermediates = { i2: { ...font.glyphs.nn.intermediates.i1, masterId: 'Bold' } };
    const [upright, italic] = [await compileVariable(font), await compileVariable(font, { italic: true })].map((r) => /** @type {any} */ (r).font.bytes);
    for (const wght of [300, 400, 500, 600, 700]) for (const name of ['n', 'o', 'mix', 'nn', 'ring']) {
      const want = shaper(upright, { wght }).points(name), got = shaper(italic, { wght }).points(name);
      want.forEach(([x, y], i) => assert.ok(Math.abs(got[i][0] - (x + y * lean)) <= 1.5 && Math.abs(got[i][1] - y) <= 1, `${name} at ${wght}, two layers at one place (${own}): point ${i} is at ${got[i]}, not ${[x + y * lean, y]}`));
    }
    // In the upright too, a composite with a path of its own is drawn out of its components.
    font.glyphs.nn.layers.Light.paths = [box]; font.glyphs.nn.layers.Bold.paths = [box];
    if (!own) assert.ok(await compileVariable(font));
  }
  // Glyphs that change places take the layers of their drawings along, and those of a glyph of the swap that is drawn in.
  for (const swap of [['n', 'o'], ['nn', 'n'], ['mix', 'n'], ['mix', 'o']]) for (const own of [true, false]) {
    const font = italicFont({ own, swaps: [swap] }), [upright, italic] = [await compileVariable(font), await compileVariable(font, { italic: true })].map((r) => /** @type {any} */ (r).font.bytes);
    // The order of the paths can differ where one is drawn in.
    const sorted = (/** @type {number[][]} */ ps) => ps.map(([x, y]) => [Math.round(x), Math.round(y)]).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    for (const wght of [300, 400, 500, 600, 700]) for (const [name, was] of [swap, [swap[1], swap[0]]]) {
      const got = sorted(shaper(italic, { wght }).points(name)), want = sorted(shaper(upright, { wght }).points(was).map(([x, y]) => [x + y * lean, y]));
      assert.equal(got.length, want.length);
      want.forEach(([x, y], k) => assert.ok(Math.abs(got[k][0] - x) <= 2 && Math.abs(got[k][1] - y) <= 1, `${name}, drawn as ${was}, at ${wght} (${own}): ${got[k]}, not ${[x, y]}`));
    }
  }
});

/** Whether the italic is the upright slanted at each weight. @param {any} font @param {string[]} names @param {string} said */
async function leans(font, names, said) {
  const lean = Math.tan((10 * Math.PI) / 180), [upright, italic] = [await compileVariable(font), await compileVariable(font, { italic: true })].map((r) => /** @type {any} */ (r).font.bytes);
  for (const wght of [300, 400, 500, 600, 700]) for (const name of names) {
    const want = shaper(upright, { wght }).points(name), got = shaper(italic, { wght }).points(name);
    assert.equal(got.length, want.length, `${said}: ${name} at ${wght}`);
    want.forEach(([x, y], i) => assert.ok(Math.abs(got[i][0] - (x + y * lean)) <= 1.5 && Math.abs(got[i][1] - y) <= 1, `${said}: ${name} at ${wght}, point ${i} is at ${got[i]}, not ${[x + y * lean, y]}`));
  }
  return upright;
}

test('an intermediate layer is a source of the variable font and not an instance: the rules swap nothing in it, and a glyph some masters lack follows its base (#1066)', async () => {
  // With a rule from n to o at 450, n at 500 has its own drawing, which the font then swaps.
  const font = italicFont({ own: false }), plain = /** @type {any} */ (await compileVariable(italicFont({ own: false }))).font.bytes;
  font.designspace.extra = ['<rules><rule name="r"><conditionset><condition name="Weight" minimum="450"/></conditionset><sub name="n" with="o"/></rule></rules>'];
  const ruled = await leans(font, ['n', 'o', 'nn', 'ring', 'mix'], 'with a rule');
  for (const wght of [300, 400, 500, 600, 700]) for (const name of ['n', 'o', 'nn', 'ring', 'mix']) assert.deepEqual(shaper(ruled, { wght }).points(name), shaper(plain, { wght }).points(name), `${name} at ${wght}`);
  // A master between Light and Bold has no drawing of the composites: they vary between the other two, and n and o vary through all three.
  for (const at of [400, 600]) for (const own of [true, false]) {
    const some = italicFont({ own }), g = some.glyphs, mid = (/** @type {string} */ name, /** @type {number} */ dx) => ({ ...g[name].layers.Light, masterId: 'Mid', paths: g[name].layers.Light.paths.map((/** @type {any} */ p) => ({ ...p, points: p.points.map((/** @type {any} */ q) => ({ ...q, x: q.x + dx })) })) });
    some.masters.splice(1, 0, { ...some.masters[0], id: 'Mid', name: 'Mid', location: { wght: at } });
    g.n.layers.Mid = mid('n', 30);
    g.o.layers.Mid = mid('o', 10);
    await leans(some, ['n', 'o', 'nn', 'ring', 'mix'], `no composites in the master at ${at} (${own})`);
    // One that the default master has no drawing of is left out as before.
    const late = structuredClone(some);
    late.glyphs.late = { ...structuredClone(g.nn), name: 'late', unicodes: [0x6c], intermediates: undefined, layers: { Mid: { ...g.nn.layers.Light, masterId: 'Mid' }, Bold: g.nn.layers.Bold } };
    assert.ok(/** @type {any} */ (await compileVariable(late)).notes.some((/** @type {string} */ n) => /1 glyph is left out because the default master has no layer for it: late/.test(n)));
    // Turned round, a composite is drawn out in the upright too, and has the place of its base there.
    const turned = structuredClone(some);
    for (const l of [...Object.values(turned.glyphs.nn.layers), ...Object.values(turned.glyphs.nn.intermediates ?? {})]) l.components[0].transform = [-1, 0, 0, 1, 400, 0];
    const bytes = await leans(turned, ['nn'], 'turned round');
    for (const wght of [300, 400, 500, 600, 700]) {
      const n = shaper(bytes, { wght }).points('n').map(([x]) => x), first = shaper(bytes, { wght }).points('nn').slice(0, n.length).map(([x]) => 400 - x);
      for (const end of [Math.min, Math.max]) assert.ok(Math.abs(end(...first) - end(...n)) <= 1.5, `turned at ${wght}: ${first}, not ${n}`);
    }
  }
});

test('the variable italic follows the layers of what a swapped drawing was made of, however deep, and those of every base it has in some master (#1066)', async () => {
  const lean = Math.tan((10 * Math.PI) / 180), place = (/** @type {string} */ base, x = 0) => ({ id: 'c1', base, transform: [1, 0, 0, 1, x, 0] });
  const made = (/** @type {any} */ font, /** @type {string} */ name, /** @type {number} */ code, /** @type {string[]} */ bases, x = 0) => { font.glyphs[name] = { name, unicodes: [code], layers: Object.fromEntries(['Light', 'Bold'].map((m, i) => [m, { ...makeLayer(name, m, 500, []), components: [place(bases[i % bases.length], x)] }])) }; };
  // a places b, b places m and m places n, which has the intermediate layer. a changes places with n, and b with o: the drawing now under n still has the n it had.
  const deep = (/** @type {string[][] | undefined} */ swaps) => { const font = italicFont({ own: false, swaps }); made(font, 'm', 0x6b, ['n'], 5); made(font, 'b', 0x62, ['m'], 7); made(font, 'a', 0x61, ['b'], 9); return font; };
  for (const [swaps, pairs] of [[[['a', 'n'], ['b', 'o']], [['a', 'n'], ['n', 'a'], ['b', 'o']]], [[['b', 'o']], [['b', 'o'], ['o', 'b']]], [[['a', 'o'], ['m', 'n']], [['a', 'o'], ['m', 'n'], ['n', 'm']]]]) {
    const [upright, italic] = [await compileVariable(deep(undefined)), await compileVariable(deep(swaps), { italic: true })].map((r) => /** @type {any} */ (r).font.bytes);
    for (const wght of [300, 400, 500, 600, 700]) {
      const at = (/** @type {any} */ bytes, /** @type {string} */ name) => shaper(bytes, { wght }).points(name);
      for (const [name, was] of pairs) {
        const want = at(upright, was), got = at(italic, name);
        assert.equal(got.length, want.length);
        want.forEach(([x, y], i) => assert.ok(Math.abs(got[i][0] - (x + y * lean)) <= 2, `${name}, drawn as ${was}, at ${wght} with ${swaps.join(' ')}: point ${i} is at ${got[i]}, not ${[x + y * lean, y]}`));
      }
      // o has the drawing of b, which places m, and m, in no swap, places what is under n by now.
      if (swaps[0][0] === 'a' && swaps[1]?.[0] === 'b') at(italic, 'n').forEach(([x], i) => assert.ok(Math.abs(at(italic, 'o')[i][0] - x - 12) <= 2, `o at ${wght}`));
    }
  }
  // A composite that places o in Light and n in Bold, which are alike enough to blend.
  const mixed = italicFont({ own: false });
  made(mixed, 'm', 0x6b, ['o', 'n']);
  await leans(mixed, ['n', 'o', 'm'], 'other bases in Bold');
  // A middle master that draws n alone: nn places n and o there, and o is blended as nn is. The same with a path of its own, and turned round.
  for (const change of [() => {}, (/** @type {any} */ l) => { l.paths = structuredClone(mixed.glyphs.o.layers.Light.paths); }, (/** @type {any} */ l) => { l.components[0].transform = [-1, 0, 0, 1, 400, 0]; }]) {
    const few = italicFont({ own: false });
    few.masters.splice(1, 0, { ...few.masters[0], id: 'Mid', name: 'Mid', location: { wght: 600 } });
    few.glyphs.n.layers.Mid = { ...structuredClone(few.glyphs.n.layers.Bold), masterId: 'Mid' };
    Object.values(few.glyphs.nn.layers).forEach(change);
    await leans(few, ['n', 'o', 'nn', 'ring', 'mix'], 'a master with n alone');
    // o has the drawing of n, which Mid draws, and n that of o, which it does not.
    few.settings.font.derivedStyles.Light.swaps = [['n', 'o']];
    const [upright, italic] = [await compileVariable(few), await compileVariable(few, { italic: true })].map((r) => /** @type {any} */ (r).font.bytes);
    for (const wght of [300, 400, 500, 600, 700]) for (const [name, was] of [['n', 'o'], ['o', 'n']]) shaper(upright, { wght }).points(was).forEach(([x, y], i) => assert.ok(Math.abs(shaper(italic, { wght }).points(name)[i][0] - (x + y * lean)) <= 1.5, `${name} at ${wght}, drawn as ${was}`));
    // And ring placed in a master that has nn no more than o.
    few.settings.font.derivedStyles.Light.swaps = undefined;
    few.glyphs.ring.layers.Mid = { ...structuredClone(few.glyphs.ring.layers.Light), masterId: 'Mid' };
    await leans(few, ['ring'], 'ring drawn where nn is not');
  }
  // A mark that sits live on an anchor follows the drawing the swap puts there, in a master that lacks the composite too.
  const live = italicFont({ own: false, swaps: [['n', 'o']] });
  live.masters.splice(1, 0, { ...live.masters[0], id: 'Mid', name: 'Mid', location: { wght: 500 } });
  live.designspace.intermediates = [];
  live.glyphs = { n: live.glyphs.n, o: live.glyphs.o };
  live.glyphs.n.intermediates = undefined;
  for (const [name, x] of /** @type {[string, number][]} */ ([['n', 100], ['o', 250]])) { const one = { ...live.glyphs[name].layers.Light, anchors: [{ id: 'a1', name: 'top', x, y: 500 }] }; live.glyphs[name].layers = Object.fromEntries(['Light', 'Mid', 'Bold'].map((m) => [m, { ...structuredClone(one), masterId: m }])); }
  const dot = { ...structuredClone(live.glyphs.o.layers.Light), anchors: [{ id: 'a1', name: '_top', x: 30, y: 0 }] };
  live.glyphs.dot = { name: 'dot', unicodes: [0x64], layers: Object.fromEntries(['Light', 'Mid', 'Bold'].map((m) => [m, { ...structuredClone(dot), masterId: m }])) };
  live.glyphs.marked = { name: 'marked', unicodes: [0x6d], layers: Object.fromEntries(['Light', 'Bold'].map((m) => [m, { ...makeLayer('marked', m, 400, []), components: [{ id: 'c1', base: 'n', transform: [1, 0, 0, 1, 0, 0] }, { id: 'c2', base: 'dot', transform: [1, 0, 0, 1, 70, 500], bind: { mode: 'live', to: 'c1', anchor: 'top' } }] }])) };
  // Nor does it matter which anchors Mid has, as a master or as an intermediate layer: marked is not drawn there.
  for (const lacks of [[], ['n', 'o'], ['o'], ['n'], ['dot'], ['n', 'o', 'dot']]) for (const brace of [false, true]) {
    const font = structuredClone(live), all = Object.values(font.glyphs);
    for (const name of lacks) font.glyphs[name].layers.Mid.anchors = [];
    if (brace) {
      font.masters.splice(1, 1);
      font.designspace.intermediates = [{ id: 'i1', name: '{500}', master: 'Light', location: { wght: 500 } }];
      for (const g of all) if (g.layers.Mid) { g.intermediates = { i1: { ...g.layers.Mid, masterId: 'Light' } }; delete g.layers.Mid; }
    }
    const marked = /** @type {any} */ (await compileVariable(font, { italic: true })).font.bytes, first = shaper(marked, { wght: 300 }).points('marked');
    assert.ok(Math.abs(first[5][0] - (20 + 220 + 500 * lean)) <= 1.5, `the dot sits on the anchor of o: ${first}`);
    for (const wght of [400, 500, 600, 700]) assert.deepEqual(shaper(marked, { wght }).points('marked'), first, `marked at ${wght}, no anchors in ${lacks}, ${brace}`);
  }
  // So does the drawing of a composite that takes part in a swap itself, under the name that has it then.
  for (const lacks of [[], ['n', 'o'], ['o'], ['n'], ['dot'], ['n', 'o', 'dot']]) for (const brace of [false, true]) {
    const font = structuredClone(live);
    font.settings.font.derivedStyles.Light.swaps = [['marked', 'bar']];
    font.glyphs.bar = { name: 'bar', unicodes: [0x7c], layers: structuredClone(font.glyphs.dot.layers) };
    for (const name of lacks) font.glyphs[name].layers.Mid.anchors = [];
    // The mark sits elsewhere in Bold, so that its place in the middle is neither end's.
    for (const name of ['n', 'o']) font.glyphs[name].layers.Bold.anchors[0].x += 80;
    font.glyphs.marked.layers.Bold.components[1].transform[4] += 80;
    if (brace) {
      font.masters.splice(1, 1);
      font.designspace.intermediates = [{ id: 'i1', name: '{500}', master: 'Light', location: { wght: 500 } }];
      for (const g of /** @type {any[]} */ (Object.values(font.glyphs))) if (g.layers.Mid) { g.intermediates = { i1: { ...g.layers.Mid, masterId: 'Light' } }; delete g.layers.Mid; }
    }
    const bytes = /** @type {any} */ (await compileVariable(font, { italic: true })).font.bytes;
    for (const wght of [300, 400, 500, 600, 700]) {
      const x = shaper(bytes, { wght }).points('bar')[5][0], want = 20 + 70 + 80 * (wght - 300) / 400 + 500 * lean;
      assert.ok(Math.abs(x - want) <= 1.5, `the mark of bar is at ${x}, not ${want}, at ${wght}, no anchors in ${lacks}, ${brace}`);
    }
    // Where the glyph with the anchor changes places too, it is drawn in, and the export says that the mark has nothing to follow.
    font.settings.font.derivedStyles.Light.swaps.push(['n', 'o']);
    await assert.rejects(compileVariable(font, { italic: true }), /the swap leaves 1 live placement unable to follow the new drawing: bar/);
  }
  // Drawn in a master where the anchor is missing, a mark has nothing to follow, and the export says that it stays.
  const stays = structuredClone(live), kept = /Mid Italic.*: 1 live placement stays where the drawing before the swap had it: marked \(nothing placed before dot has a top anchor\)\./;
  stays.glyphs.marked.layers.Mid = { ...structuredClone(stays.glyphs.marked.layers.Light), masterId: 'Mid' };
  const said = async (/** @type {any} */ font) => [.../** @type {any} */ (await compileVariable(font, { italic: true })).notes].join('\n');
  assert.doesNotMatch(await said(stays), /live placement/);
  for (const name of ['n', 'o']) stays.glyphs[name].layers.Mid.anchors = [];
  assert.match(await said(stays), kept);
  delete stays.glyphs.marked.layers.Mid;
  assert.doesNotMatch(await said(stays), /live placement/);
  // Nothing is said of one that sits on a glyph the swap leaves alone.
  const apart = structuredClone(live);
  apart.glyphs.marked.layers.Mid = { ...structuredClone(apart.glyphs.marked.layers.Light), masterId: 'Mid' };
  for (const name of ['n', 'o']) apart.glyphs[name].layers.Mid.anchors = [];
  apart.glyphs.bar = { name: 'bar', unicodes: [0x7c], layers: structuredClone(apart.glyphs.o.layers) };
  apart.settings.font.derivedStyles.Light.swaps = [['o', 'bar']];
  assert.doesNotMatch(await said(apart), /live placement/);
  // Nor of a mark before the glyph that the swap changes; but where the mark itself changes, it is.
  for (const l of Object.values(apart.glyphs.marked.layers)) l.components.push({ id: 'c3', base: 'o', transform: [1, 0, 0, 1, 500, 0] });
  assert.doesNotMatch(await said(apart), /live placement/);
  for (const l of Object.values(apart.glyphs.marked.layers)) l.components.pop();
  const marks = structuredClone(apart);
  marks.glyphs.bar.layers = structuredClone(marks.glyphs.dot.layers);
  marks.settings.font.derivedStyles.Light.swaps = [['dot', 'bar']];
  assert.match(await said(marks), /Mid Italic.*1 live placement stays .*: marked/);
  // Through a glyph that places one, it is.
  apart.glyphs.via = { name: 'via', unicodes: [0x76], layers: Object.fromEntries(['Light', 'Mid', 'Bold'].map((m) => [m, { ...makeLayer('via', m, 400, []), components: [{ id: 'c1', base: 'o', transform: [1, 0, 0, 1, 0, 0] }] }])) };
  for (const l of Object.values(apart.glyphs.marked.layers)) l.components[0].base = 'via';
  assert.match(await said(apart), /Mid Italic.*1 live placement stays .*: marked/);
  // A glyph with no drawing where an axis ends goes back to the default master's past its last one, and the export names it.
  const short = structuredClone(live), ends = /1 glyph has no drawing at the end of an axis, and past the last one it has goes back to the default master's, as fontmake builds it: marked\. Draw it there too\./;
  const notesOf = async (/** @type {any} */ font) => [.../** @type {any} */ (await compileVariable(font)).notes].join('\n');
  short.glyphs.marked.layers.Mid = { ...structuredClone(short.glyphs.marked.layers.Light), masterId: 'Mid' };
  assert.doesNotMatch(await notesOf(short), /end of an axis/);
  // In the italic it is named by the drawing that is missing, whatever name a swap gives it, and also where its components are drawn there.
  const other = structuredClone(short);
  delete other.glyphs.o.layers.Bold;
  assert.match(await said(other), /1 glyph has no drawing at the end of an axis, .*: o\. Draw it/);
  other.glyphs.o.layers.Bold = structuredClone(short.glyphs.o.layers.Bold);
  delete other.glyphs.marked.layers.Bold;
  assert.match(await said(other), ends);
  // The .notdef that the export adds is not the designer's to draw.
  const far = italicFont({ own: false });
  far.masters[1].location = { wght: 600 };
  far.designspace.intermediates[0].location = { wght: 700 };
  assert.match(await notesOf(far), /4 glyphs have no drawing at the end of an axis.*: o, nn, ring, mix\./);
  const last = short.glyphs.marked.layers.Bold;
  delete short.glyphs.marked.layers.Bold;
  assert.match(await notesOf(short), ends);
  assert.doesNotMatch(await notesOf({ ...short, glyphs: { ...short.glyphs, marked: { ...short.glyphs.marked, layers: { Light: short.glyphs.marked.layers.Light } } } }), /end of an axis/);
  // The same below the default master; one in the middle is no end, and one drawn in the default master alone does not vary.
  short.masters[0].location = { wght: 700 }; short.masters[2].location = { wght: 300 }; short.designspace.axes[0].default = 700;
  assert.match(await notesOf(short), ends);
  delete short.glyphs.marked.layers.Mid;
  assert.doesNotMatch(await notesOf(short), /end of an axis/);
  short.glyphs.marked.layers.Bold = last;
  assert.doesNotMatch(await notesOf(short), /end of an axis/);
  // An intermediate layer of marked itself counts in the blend: at 600, which Mid draws without anchors, all of it is halfway from 500 to 700.
  const own = structuredClone(live);
  own.masters[1].location = { wght: 600 };
  for (const name of ['n', 'o']) own.glyphs[name].layers.Mid.anchors = [];
  own.designspace.intermediates = [{ id: 'i1', name: '{500}', master: 'Light', location: { wght: 500 } }];
  own.glyphs.marked.intermediates = { i1: structuredClone(own.glyphs.marked.layers.Light) };
  for (const c of own.glyphs.marked.intermediates.i1.components) c.transform[4] += 60;
  const bytes = /** @type {any} */ (await compileVariable(own, { italic: true })).font.bytes, [at5, at6, at7] = [500, 600, 700].map((wght) => shaper(bytes, { wght }).points('marked').map(([x]) => x));
  assert.ok(at5[0] - at7[0] > 50);
  at6.forEach((x, i) => assert.ok(Math.abs(x - (at5[i] + at7[i]) / 2) <= 1.5, `point ${i} at 600: ${x}, between ${at5[i]} and ${at7[i]}`));
  // Two layers past the end of the axis have one place there.
  const past = italicFont({ own: false });
  past.masters[1].location = { wght: 600 };
  past.designspace.intermediates = [{ id: 'i1', name: '{800}', master: 'Bold', location: { wght: 800 } }, { id: 'i2', name: '{900}', master: 'Bold', location: { wght: 900 } }];
  past.glyphs.o.intermediates = { i2: { ...structuredClone(past.glyphs.o.layers.Bold) } };
  assert.ok(await compileVariable(past, { italic: true }));
});
