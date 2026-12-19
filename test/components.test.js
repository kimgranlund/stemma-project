import { test } from 'node:test';
import assert from 'node:assert/strict';

import { componentPaths, layerBounds, brokenComponents, componentUses, pathDirection } from '../src/core/model.js';
import { checkCompatibility, pairingMismatch, PAIRING_MARGIN } from '../src/core/checks.js';
import { readGlif, writeGlif } from '../src/store/glif.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createMemoryFS } from '../src/store/fs.js';
import { saveProject, loadProject } from '../src/store/project.js';

const build = async (s, steps, why = 'build') => runCommand(s, `edit ${JSON.stringify(steps)} -- ${why}`);

test('glif: a component with a transform reads into the model and writes back', () => {
  const src = '<glyph name="Aacute" format="2"><advance width="600"/><outline><component base="A" identifier="c4"/><component base="acutecomb" xScale="0.9" yScale="0.9" xOffset="300" yOffset="120"/></outline></glyph>';
  const { layer } = readGlif(src, 'm1');
  assert.deepEqual(layer.components, [
    { id: 'c4', base: 'A', transform: [1, 0, 0, 1, 0, 0] },
    { id: 'c5', base: 'acutecomb', transform: [0.9, 0, 0, 0.9, 300, 120] },
  ]);
  assert.equal(layer.seq, 5, 'new ids come after the highest id in use');
  const out = writeGlif({ name: 'Aacute', unicodes: [] }, layer);
  assert.match(out, /<component base="acutecomb" xScale="0.9" yScale="0.9" xOffset="300" yOffset="120" identifier="c5"\/>/);
  assert.deepEqual(readGlif(out, 'm1').layer.components, layer.components);
});

test('componentPaths flattens nested components with their transforms composed', async () => {
  const s = createSession({ font: createSampleFont() });
  await build(s, [{ op: 'createGlyph', args: { glyph: 'v.one' } }, { op: 'addComponent', args: { base: 'v', x: 100 } }]);
  await build(s, [{ op: 'createGlyph', args: { glyph: 'v.two' } }, { op: 'addComponent', args: { base: 'v.one', x: 10, y: 5 } }]);
  const layer = s.font.glyphs['v.two'].layers['m-light'];
  const paths = componentPaths(layer, s.font);
  assert.equal(paths.length, 1);
  assert.match(paths[0].id, /^c\d+:c\d+:p\d+$/);
  assert.deepEqual(layerBounds(layer, s.font), { xMin: 110, yMin: 5, xMax: 610, yMax: 505 });
  assert.equal(layerBounds(layer), null, 'without the font a layer of components draws nothing');
});

test('a component cycle through another glyph is refused', async () => {
  const s = createSession({ font: createSampleFont() });
  await build(s, [{ op: 'createGlyph', args: { glyph: 'a1' } }, { op: 'addComponent', args: { base: 'o' } }]);
  await assert.rejects(build(s, [{ op: 'addComponent', glyph: 'o', args: { base: 'a1' } }]), /loop/);
});

test('undoing a rename puts the components back on the old name', async () => {
  const s = createSession({ font: createSampleFont() });
  await build(s, [{ op: 'createGlyph', args: { glyph: 'o.copy' } }, { op: 'addComponent', args: { base: 'o' } }]);
  await runCommand(s, 'edit renameGlyph glyph=o to=o.ss01 -- Rename');
  assert.equal(s.font.glyphs['o.copy'].layers['m-bold'].components[0].base, 'o.ss01');
  await runCommand(s, 'undo');
  assert.equal(s.font.glyphs['o.copy'].layers['m-bold'].components[0].base, 'o');
});

test('compatibility checks compare components across masters', () => {
  const a = { paths: [], components: [{ id: 'c1', base: 'A', transform: [1, 0, 0, 1, 0, 0] }] };
  const b = { paths: [], components: [] };
  assert.equal(checkCompatibility({ m1: a, m2: b })[0].code, 'incompatible');
  assert.deepEqual(checkCompatibility({ m1: a, m2: { ...a } }), []);
});

test('the canvas outline and render include components', async () => {
  const s = createSession({ font: createSampleFont() });
  await build(s, [{ op: 'createGlyph', args: { glyph: 'o.copy' } }, { op: 'addComponent', args: { base: 'o' } }]);
  assert.equal(s.state.glyph, 'o.copy');
  assert.equal(s.live().layer.paths.length, 2);
  assert.match(s.tools.render(), /d="M/);
  assert.equal(s.tools.context().components[0].base, 'o');
});

test('components save to UFO and open again', async () => {
  const s = createSession({ font: createSampleFont() });
  await build(s, [{ op: 'createGlyph', args: { glyph: 'o.copy' } }, { op: 'addComponent', args: { base: 'o', x: { Light: 10, Bold: 20 } } }]);
  const fs = createMemoryFS();
  await saveProject(fs, s.font);
  const { font } = await loadProject(fs);
  assert.deepEqual(font.glyphs['o.copy'].layers['m-bold'].components, s.font.glyphs['o.copy'].layers['m-bold'].components);
  assert.equal(font.glyphs['o.copy'].layers['m-bold'].components[0].transform[4], 20);
});

// #56: accepting part of a proposal must not leave a component pointing at a glyph left out.
const partProposal = (s) => s.tools.edit([
  { op: 'createGlyph', args: { glyph: 'part' } },
  { op: 'addComponent', glyph: 'part', args: { base: 'o' } },
  { op: 'addComponent', glyph: 'n', args: { base: 'part' } },
], { why: 'Share the bowl', propose: true });

const snapshot = (s) => ({ font: s.font, rev: s.font.rev, undo: s.tools.history().undo, glyph: s.state.glyph, selection: [...s.state.selection] });

test('accepting only the host of a new component is refused and the proposal stays open', () => {
  for (const opts of [{ glyphs: ['n'] }, { exceptGlyphs: ['part'] }]) {
    const s = createSession({ font: createSampleFont(), glyph: 'n' });
    const draft = partProposal(s);
    const before = snapshot(s);
    let err;
    try { s.tools.commit(draft.proposal, opts); } catch (e) { err = e; }
    assert.ok(err, `refused for ${JSON.stringify(opts)}`);
    assert.equal(err.code, 'component-broken');
    assert.equal(err.proposal, draft.proposal);
    assert.deepEqual(err.required, ['part']);
    assert.equal(err.broken.length, 1);
    assert.equal(err.broken[0].host, 'n');
    assert.equal(err.broken[0].base, 'part');
    assert.match(err.broken[0].placement, /^c\d+$/);
    assert.deepEqual(err.broken[0].masters.sort(), ['Bold', 'Light']);
    assert.match(err.message, /n uses part \(c\d+\) in (Light and Bold|Bold and Light).*Include part/);
    assert.ok(s.state.proposals.has(draft.proposal), 'the proposal is still open');
    assert.deepEqual(snapshot(s), before, 'font, revision, history, view and selection are unchanged');
    // The whole group still goes through, and n draws o's contours through part in each master.
    const c = s.tools.commit(draft.proposal);
    assert.deepEqual(c.accepted.sort(), ['n', 'part']);
    for (const m of ['m-light', 'm-bold']) {
      const o = s.font.glyphs.o.layers[m].paths.length;
      const own = s.font.glyphs.n.layers[m].paths.length;
      assert.equal(componentPaths(s.font.glyphs.n.layers[m], s.font).length, o, `${m}: n draws o's contours through part`);
      assert.equal(own, before.font.glyphs.n.layers[m].paths.length);
    }
    s.tools.history('undo');
    assert.equal(s.font.glyphs.part, undefined);
    s.tools.history('redo');
    assert.equal(componentPaths(s.font.glyphs.n.layers['m-bold'], s.font).length, s.font.glyphs.o.layers['m-bold'].paths.length);
  }
});

test('the refusal follows a rebase onto a glyph the person edited meanwhile', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const draft = partProposal(s);
  s.tools.edit([{ op: 'nudge', args: { ids: ['n/Light/p1/n2'], dx: 5, dy: 0 } }], { why: 'Nudge' });
  assert.throws(() => s.tools.commit(draft.proposal, { glyphs: ['n'] }), (e) => e.code === 'component-broken');
  assert.ok(s.state.proposals.has(draft.proposal));
  assert.deepEqual(s.tools.commit(draft.proposal).accepted.sort(), ['n', 'part']);
});

test('accepting a rename without the glyphs that follow it is refused', async () => {
  const s = createSession({ font: createSampleFont() });
  await build(s, [{ op: 'createGlyph', args: { glyph: 'o.copy' } }, { op: 'addComponent', args: { base: 'o' } }]);
  const draft = s.tools.edit([{ op: 'renameGlyph', args: { glyph: 'o', to: 'o.ss01' } }], { why: 'Rename', propose: true });
  assert.throws(() => s.tools.commit(draft.proposal, { exceptGlyphs: ['o.copy'] }), (e) => e.code === 'component-broken' && e.required.includes('o.copy'));
  assert.ok(s.state.proposals.has(draft.proposal));
  s.tools.commit(draft.proposal);
  assert.equal(s.font.glyphs['o.copy'].layers['m-light'].components[0].base, 'o.ss01');
});

test('accepting a deletion without the decompose that frees it is refused', async () => {
  const s = createSession({ font: createSampleFont() });
  await build(s, [{ op: 'createGlyph', args: { glyph: 'o.copy' } }, { op: 'addComponent', args: { base: 'o' } }]);
  const draft = s.tools.edit([
    { op: 'decomposeComponents', glyph: 'o.copy', args: {} },
    { op: 'deleteGlyph', args: { glyph: 'o' } },
  ], { why: 'Drop o', propose: true });
  assert.throws(() => s.tools.commit(draft.proposal, { glyphs: ['o'] }), (e) => e.code === 'component-broken' && e.required.includes('o.copy'));
  assert.ok(s.font.glyphs.o, 'o is still there');
  s.tools.commit(draft.proposal);
  assert.equal(s.font.glyphs.o, undefined);
  assert.equal(s.font.glyphs['o.copy'].layers['m-light'].components?.length ?? 0, 0);
});

test('an older broken component elsewhere does not block an unrelated partial accept', () => {
  const font = createSampleFont();
  const v = font.glyphs.v;
  font.glyphs.v = { ...v, layers: { ...v.layers, 'm-light': { ...v.layers['m-light'], components: [{ id: 'c99', base: 'ghost', transform: [1, 0, 0, 1, 0, 0] }] } } };
  const s = createSession({ font, glyph: 'n' });
  const draft = s.tools.edit([
    { op: 'nudge', args: { ids: ['n/Light/p1/n2'], dx: 5, dy: 0 } },
    { op: 'nudge', args: { ids: ['v/Light/p1/n2'], dx: 5, dy: 0 } },
  ], { why: 'Nudge both', propose: true });
  assert.deepEqual(s.tools.commit(draft.proposal, { glyphs: ['v'] }).accepted, ['v'], 'v keeps its old defect and still takes the edit');
  const other = partProposal(s);
  assert.deepEqual(s.tools.commit(other.proposal, { exceptGlyphs: ['v'] }).accepted.sort(), ['n', 'part']);
  assert.ok(!s.state.proposals.has(other.proposal));
});

test('brokenComponents reports a missing base and a loop', () => {
  const font = createSampleFont();
  const t = [1, 0, 0, 1, 0, 0];
  const layerWith = (g, comps) => ({ ...g, layers: Object.fromEntries(Object.entries(g.layers).map(([m, l]) => [m, { ...l, components: comps }])) });
  font.glyphs.n = layerWith(font.glyphs.n, [{ id: 'c1', base: 'v', transform: t }]);
  font.glyphs.v = layerWith(font.glyphs.v, [{ id: 'c2', base: 'n', transform: t }, { id: 'c3', base: 'ghost', transform: t }]);
  const reasons = brokenComponents(font, ['v']).map((b) => `${b.placement}:${b.reason}`);
  assert.deepEqual([...new Set(reasons)].sort(), ['c2:cycle', 'c3:missing']);
});

test('a broken placement on an intermediate or a smart layer only is found, and named by its layer (#659)', async () => {
  const { brokenPlacementNotes } = await import('../src/store/fileExport.js');
  const place = (/** @type {string} */ id, /** @type {string} */ base) => ({ id, base, transform: [1, 0, 0, 1, 0, 0] });
  const font = /** @type {any} */ (createSampleFont());
  font.designspace = { ...font.designspace, intermediates: [{ id: 'i1', name: '{500}', master: 'm-light', location: { wght: 500 } }] };
  const { v, n } = font.glyphs, light = (/** @type {any} */ g) => structuredClone(g.layers['m-light']);
  font.glyphs.v = { ...v, intermediates: { i1: { ...light(v), masterId: 'm-light', components: [place('c1', 'ghost')] } } };
  font.glyphs.n = { ...n, intermediates: { i1: { ...light(n), masterId: 'm-light', components: [place('c2', 'v')] } }, smartLayers: { 'm-bold': [{ ...light(n), masterId: 'm-bold', smartId: 's1', components: [place('c4', 'ghost')] }] } };
  // At 500 v and n place each other: a loop that no master has.
  font.glyphs.v.intermediates.i1.components.push(place('c3', 'n'));
  assert.deepEqual(brokenComponents(font, ['v', 'n']).map((b) => `${b.host} ${b.target} ${b.placement}:${b.reason}`), ['v m-light~i1 c1:missing', 'v m-light~i1 c3:cycle', 'n m-light~i1 c2:cycle', 'n m-bold~s1 c4:missing']);
  const s = createSession({ font, glyph: 'v' });
  const found = (await s.tools.check('all')).warnings.filter((/** @type {any} */ w) => w.code === 'brokenComponent').map((/** @type {any} */ w) => `${w.glyph} ${w.master}`);
  assert.deepEqual(found.sort(), ['n Bold~s1', 'n Light {500}', 'v Light {500}', 'v Light {500}']);
  const notes = brokenPlacementNotes(font).join(' ');
  assert.match(notes, /v places ghost \(Light \{500\}\)/);
  assert.match(notes, /n places v \(Light \{500\}\)/);
  // What draws is no loop: placements at two different intermediates, and one on a smart layer, which a placement does not draw.
  const fine = /** @type {any} */ (createSampleFont());
  fine.glyphs.n = { ...n, intermediates: { i1: { ...light(n), masterId: 'm-light', components: [place('c1', 'v')] } }, smartLayers: { 'm-light': [{ ...light(n), masterId: 'm-light', smartId: 's1', components: [place('c1', 'v')] }] } };
  fine.glyphs.v = { ...v, intermediates: { i2: { ...light(v), masterId: 'm-light', components: [place('c1', 'n')] } } };
  assert.deepEqual(brokenComponents(fine, ['v', 'n']), []);
});

test('accepting part of a proposal is refused where an intermediate layer would place a glyph left out (#659)', () => {
  const font = /** @type {any} */ (createSampleFont());
  font.designspace = { ...font.designspace, intermediates: [{ id: 'i1', name: '{500}', master: 'm-light', location: { wght: 500 } }] };
  font.glyphs.v = { ...font.glyphs.v, intermediates: { i1: { ...structuredClone(font.glyphs.v.layers['m-light']), masterId: 'm-light' } } };
  const s = createSession({ font, glyph: 'v' });
  const p = /** @type {any} */ (s.tools.edit([
    { op: 'createGlyph', args: { glyph: 'part' } },
    { op: 'addComponent', glyph: 'v', master: 'Light~i1', args: { base: 'part' } },
  ], { why: 'Place part at 500', propose: true }));
  assert.throws(() => s.tools.commit(p.proposal, { glyphs: ['v'] }), /part[^]*Light \{500\}/);
  assert.deepEqual(s.tools.commit(p.proposal).accepted.sort(), ['part', 'v']);
});

test('on a smart layer a smart placement can loop and a plain one cannot (#664)', () => {
  const place = (/** @type {string} */ base) => [{ id: 'c1', base, transform: [1, 0, 0, 1, 0, 0] }];
  const axes = [{ name: 'Height', min: 0, max: 100 }];
  const build = (/** @type {boolean} */ smartBase) => {
    const font = /** @type {any} */ (createSampleFont()), { n, v } = font.glyphs, light = n.layers['m-light'];
    font.glyphs.n = { ...n, axes, smartLayers: { 'm-light': [{ ...structuredClone(light), smartId: 's1', location: { Height: 0 }, components: place('v') }] } };
    font.glyphs.v = { ...v, ...(smartBase ? { axes } : {}), layers: Object.fromEntries(Object.entries(v.layers).map(([m, l]) => [m, { .../** @type {any} */ (l), components: place('n') }])) };
    return font;
  };
  assert.deepEqual(brokenComponents(build(false), ['n']), [], 'a plain v is not drawn from the smart layer');
  assert.deepEqual(brokenComponents(build(true), ['n']).map((b) => `${b.target} ${b.reason}`), ['m-light~s1 cycle'], 'a smart v is');
});

test('check reads a broken placement on an intermediate layer the proposal itself adds, and its accept is refused (#664)', () => {
  const font = /** @type {any} */ (createSampleFont()), v = font.glyphs.v;
  font.glyphs.v = { ...v, layers: Object.fromEntries(Object.entries(v.layers).map(([m, l]) => [m, { .../** @type {any} */ (l), components: [{ id: 'c1', base: 'ghost', transform: [1, 0, 0, 1, 0, 0] }] }])) };
  const s = createSession({ font, glyph: 'v' });
  const p = /** @type {any} */ (s.tools.edit([{ op: 'addIntermediate', args: { glyph: 'v', master: 'Light', location: { wght: 500 }, copy: 'master' } }], { why: 'A layer at 500', propose: true }));
  const broken = s.tools.check(p.proposal).filter((/** @type {any} */ w) => w.code === 'brokenComponent').map((/** @type {any} */ w) => w.master);
  assert.equal(broken.length, 3, String(broken));
  assert.throws(() => s.tools.commit(p.proposal), /ghost/);
});

test('accepting the deletion of a glyph that only an intermediate layer places is refused (#659)', () => {
  const font = /** @type {any} */ (createSampleFont());
  font.designspace = { ...font.designspace, intermediates: [{ id: 'i1', name: '{500}', master: 'm-light', location: { wght: 500 } }] };
  font.glyphs.part = { ...structuredClone(font.glyphs.o), name: 'part', unicodes: [] };
  font.glyphs.v = { ...font.glyphs.v, intermediates: { i1: { ...structuredClone(font.glyphs.v.layers['m-light']), masterId: 'm-light', components: [{ id: 'c1', base: 'part', transform: [1, 0, 0, 1, 0, 0] }] } } };
  const s = createSession({ font, glyph: 'v' });
  const p = /** @type {any} */ (s.tools.edit([{ op: 'decomposeComponents', glyph: 'v', master: 'Light~i1', args: {} }, { op: 'deleteGlyph', args: { glyph: 'part' } }], { why: 'Drop part', propose: true }));
  assert.throws(() => s.tools.commit(p.proposal, { glyphs: ['part'] }), /v[^]*part[^]*Light \{500\}/);
  assert.ok(s.font.glyphs.part, 'nothing is accepted');
});

test('check names each broken placement: a glyph that is gone, one not in that master, and a loop (#384)', async () => {
  const t = [1, 0, 0, 1, 0, 0];
  const put = (/** @type {any} */ font, /** @type {string} */ host, /** @type {string[]} */ masters, /** @type {string[]} */ bases) => {
    const g = font.glyphs[host];
    font.glyphs[host] = { ...g, layers: Object.fromEntries(Object.entries(g.layers).map(([m, l]) => [m, masters.includes(m) ? { ...l, components: bases.map((base, i) => ({ id: `c${i + 1}`, base, transform: t })) } : l])) };
  };
  const broken = (/** @type {any} */ list) => list.filter((/** @type {any} */ w) => w.code === 'brokenComponent').map((/** @type {any} */ w) => `${w.glyph} ${w.master}: ${w.message}`);
  const font = /** @type {any} */ (createSampleFont());
  const both = ['m-light', 'm-bold'];
  put(font, 'n', both, ['v']);
  put(font, 'v', ['m-light'], ['n', 'ghost']);
  const only = { ...structuredClone(font.glyphs.o.layers['m-light']), glyph: 'part' };
  font.glyphs.part = { name: 'part', unicodes: [], layers: { 'm-light': only } };
  put(font, 'o', both, ['part']);
  const s = createSession({ font, glyph: 'v' });
  const v = ['v Light: c1 places n, which leads back to v: a loop', 'v Light: c2 places ghost, which is not in the font, so it draws nothing'];
  assert.deepEqual(broken(s.tools.check()), v, 'the glyph in view');
  const all = await s.tools.check('all');
  assert.deepEqual(broken(all.warnings).sort(), [
    'n Bold: c1 places v, which leads back to n: a loop',
    'n Light: c1 places v, which leads back to n: a loop',
    'o Bold: c1 places part, which is not drawn in Bold, so it draws nothing',
    ...v,
  ]);
  // The command line's --strict, which a font repository's CI runs, now stops on one.
  await assert.rejects(runCommand(s, 'check o --strict'), /check --strict: .*places part, which is not drawn/s);

  // A whole font has none, and a proposal is read with its own glyphs: one that adds the missing glyph mends what places it.
  const clean = createSession({ font: createSampleFont(), glyph: 'n' });
  assert.deepEqual(broken((await clean.tools.check('all')).warnings), []);
  const lacking = /** @type {any} */ (createSampleFont());
  put(lacking, 'v', both, ['ghost']);
  const mend = createSession({ font: lacking, glyph: 'v' });
  assert.equal(broken(mend.tools.check()).length, 2);
  const draft = mend.tools.edit([{ op: 'createGlyph', args: { glyph: 'ghost', width: 100 } }, { op: 'nudge', glyph: 'v', args: { ids: ['v/Light/p1/n2'], dx: 5, dy: 0 } }], { why: 'Ghost', propose: true });
  assert.deepEqual(broken(mend.tools.check(draft.proposal)), []);
});

// #62: which glyphs change if this glyph changes in one master.
function usesFixture() {
  const s = createSession({ font: createSampleFont(), glyph: 'o' });
  const steps = [
    { op: 'createGlyph', args: { glyph: 'linked' } }, { op: 'createGlyph', args: { glyph: 'nested' } },
    { op: 'createGlyph', args: { glyph: 'twice' } }, { op: 'createGlyph', args: { glyph: 'detached' } },
    { op: 'createGlyph', args: { glyph: 'mirror' } }, { op: 'createGlyph', args: { glyph: 'boldonly' } },
  ];
  s.tools.edit(steps, { why: 'Hosts' });
  const t = [1, 0, 0, 1, 0, 0];
  const put = (host, master, comps) => {
    const g = s.font.glyphs[host];
    s.font.glyphs[host] = { ...g, layers: { ...g.layers, [master]: { ...g.layers[master], components: comps } } };
  };
  put('linked', 'm-light', [{ id: 'c1', base: 'o', transform: t }]);
  put('nested', 'm-light', [{ id: 'c1', base: 'linked', transform: [1, 0, 0, 1, 20, 0] }]);
  put('twice', 'm-light', [{ id: 'c1', base: 'o', transform: t }, { id: 'c2', base: 'o', transform: [1, 0, 0, 1, 650, 0] }]);
  put('detached', 'm-light', []);
  put('mirror', 'm-light', [{ id: 'c1', base: 'o', transform: [-1, 0, 0, 1, 600, 0] }]);
  put('boldonly', 'm-bold', [{ id: 'c1', base: 'o', transform: t }]);
  return s;
}

test('uses: direct and nested hosts of o in Light, each route once, with composed transforms', async () => {
  const s = usesFixture();
  const rev = s.font.rev;
  const r = await runCommand(s, 'uses o --master Light');
  assert.equal(r.complete, true);
  assert.deepEqual([...new Set(r.uses.map((u) => u.host))], ['linked', 'mirror', 'nested', 'twice']);
  assert.equal(r.hosts, 4);
  assert.deepEqual(r.occurrences, { direct: 4, indirect: 1, total: 5 });
  const nested = r.uses.find((u) => u.host === 'nested');
  assert.deepEqual(nested.chain.map((c) => c.glyph), ['nested', 'linked']);
  assert.equal(nested.transform[4], 20);
  const twice = r.uses.filter((u) => u.host === 'twice');
  assert.equal(twice.length, 2);
  assert.equal(twice[1].transform[4] - twice[0].transform[4], 650);
  // A +10 move of a source point moves the mirrored occurrence by -10.
  const m = r.uses.find((u) => u.host === 'mirror').transform;
  assert.equal(m[0] * 10 + m[2] * 0, -10);
  assert.ok(!r.uses.some((u) => ['detached', 'boldonly', 'n'].includes(u.host)), 'detached, Bold-only and unrelated glyphs stay out');
  assert.equal(s.font.rev, rev, 'reading never advances the revision');
  assert.deepEqual(s.tools.history().undo, ['Hosts']);
  // From the model tool, the same answer.
  const { createModelTools } = await import('../src/tools/modelTools.js');
  const { registry } = await import('../src/kernel/index.js');
  const d = await createModelTools(registry).dispatch(s, 'uses', { glyph: 'o', master: 'Light' });
  assert.equal(JSON.parse(d.content).occurrences.total, 5);
});

test('uses: a valid unused glyph is complete with no matches; a loop ends and is reported', () => {
  const s = usesFixture();
  const none = s.tools.uses('v', { master: 'Light' });
  assert.equal(none.complete, true);
  assert.equal(none.occurrences.total, 0);
  assert.match(none.reading, /not used as a component in Light/);
  const t = [1, 0, 0, 1, 0, 0];
  // A malformed file: o places linked, which places o.
  const o = s.font.glyphs.o;
  s.font.glyphs.o = { ...o, layers: { ...o.layers, 'm-light': { ...o.layers['m-light'], components: [{ id: 'c9', base: 'linked', transform: t }] } } };
  const r = s.tools.uses('o', { master: 'Light' });
  assert.equal(r.complete, false);
  assert.ok(r.diagnostics.some((x) => x.kind === 'cycle' && x.chain.join(' ') === 'o:c9 linked:c1'));
  assert.match(r.reading, /incomplete/);
});

/** A one-master font of glyphs from { name: [[base, transform], ...] }; a name mapped to null has no layer. */
function chainFont(spec) {
  const glyphs = {};
  for (const [name, comps] of Object.entries(spec)) {
    glyphs[name] = { name, id: `g-${name}`, layers: comps === null ? {} : { m: { paths: [], components: comps.map(([base, transform], i) => ({ id: `c${i + 1}`, base, transform })) } } };
  }
  return { masters: [{ id: 'm', name: 'Regular' }], glyphs };
}

test('uses: nested transforms compose in order, so a scaled and rotated route maps points as componentPaths draws them', () => {
  const font = chainFont({ o: [], A: [['o', [2, 0, 0, 3, 10, 20]]], B: [['A', [0, 1, -1, 0, 100, 0]]] });
  const u = componentUses(font, 'o', 'm').uses.find((x) => x.host === 'B');
  assert.deepEqual(u.transform, [0, 2, -3, 0, 80, 10]);
  assert.throws(() => componentUses(font, 'o', 'nope'), /No master nope/);
});

test('uses: a chain of exactly 16 is complete, 17 is truncated, and a missing layer makes the answer incomplete', () => {
  const t = [1, 0, 0, 1, 0, 0];
  const chain = (n) => Object.fromEntries([['g0', []], ...Array.from({ length: n }, (_, i) => [`g${i + 1}`, [[`g${i}`, t]]])]);
  const sixteen = componentUses(chainFont(chain(16)), 'g0', 'm');
  assert.equal(sixteen.complete, true);
  assert.equal(sixteen.occurrences.total, 16);
  const seventeen = componentUses(chainFont(chain(17)), 'g0', 'm');
  assert.equal(seventeen.complete, false);
  assert.ok(seventeen.diagnostics.some((d) => d.kind === 'truncated'));
  const missing = componentUses(chainFont({ o: null, A: [['o', t]], B: [['o', t]] }), 'o', 'm');
  assert.equal(missing.complete, false);
  assert.equal(missing.diagnostics.filter((d) => d.kind === 'missingLayer').length, 2);
});

// ---------------------------------------------------------------- #79: convert paths to a component
import { registry } from '../src/kernel/index.js';

/** A layer's ink as point lists, components flattened, in a stable order. */
const ink = (font, glyph, mid) => {
  const layer = font.glyphs[glyph].layers[mid];
  return [...layer.paths, ...componentPaths(layer, font)].map((p) => p.points.map((q) => `${q.kind}:${q.x},${q.y}`).join(' ')).sort();
};

test('convertPathsToComponent moves paths into a new glyph in every master and leaves the host\'s ink, width and unicodes as they were', async () => {
  const s = createSession({ font: createSampleFont() });
  await build(s, [{ op: 'addPath', args: { points: [[200, 600], [300, 600], [300, 700], [200, 700]] } }], 'a second path');
  s.canvas.setGlyph('n');
  const added = s.font.glyphs.n.layers['m-light'].paths[1].id;
  const before = Object.fromEntries(s.font.masters.map((m) => [m.id, ink(s.font, 'n', m.id)]));
  const { width } = s.font.glyphs.n.layers['m-bold'];
  const unicodes = s.font.glyphs.n.unicodes;
  const undo = s.state.undoStack.length;
  await build(s, [{ op: 'convertPathsToComponent', args: { glyph: 'n', paths: ['p1'], name: '_part.n.stem' } }], 'extract');
  for (const m of s.font.masters) {
    assert.deepEqual(ink(s.font, 'n', m.id), before[m.id], `the ink in ${m.name} is unchanged`);
    const host = s.font.glyphs.n.layers[m.id];
    assert.deepEqual(host.paths.map((p) => p.id), [added], 'only the chosen path moved');
    assert.deepEqual(host.components.map((c) => [c.base, c.transform]), [['_part.n.stem', [1, 0, 0, 1, 0, 0]]]);
    assert.deepEqual(s.font.glyphs['_part.n.stem'].layers[m.id].paths.map((p) => p.id), ['p1'], 'ids are kept');
  }
  assert.equal(s.font.glyphs.n.layers['m-bold'].width, width);
  assert.deepEqual(s.font.glyphs.n.unicodes, unicodes);
  assert.deepEqual(s.font.glyphs['_part.n.stem'].unicodes, [], 'the new glyph has no unicode by default');
  assert.equal(s.font.glyphs.n.layers['m-light'].components[0].id, s.font.glyphs.n.layers['m-bold'].components[0].id, 'one placement id in every master');
  assert.equal(s.state.undoStack.length, undo + 1, 'one undo step');
  // Editing the source moves the host's ink; undo takes the whole conversion back.
  await runCommand(s, 'undo');
  assert.equal(s.font.glyphs['_part.n.stem'], undefined);
  for (const m of s.font.masters) assert.deepEqual(ink(s.font, 'n', m.id), before[m.id]);
});

test('convertPathsToComponent gives the placement one id in every master, even when the masters\' id counters differ, so decompose names it once', async () => {
  const s = createSession({ font: createSampleFont() });
  s.canvas.setGlyph('o');
  const [light, bold] = s.font.masters.map((m) => m.id);
  // A path drawn and removed in Light only moves Light's id counter ahead of Bold's.
  s.canvas.commitSteps([{ op: 'addPath', args: { points: [[900, 900], [950, 900], [950, 950]] }, master: light }], 'spend an id', { allMasters: false });
  s.canvas.commitSteps([{ op: 'deletePath', args: { path: s.font.glyphs.o.layers[light].paths.at(-1).id }, master: light }], 'tidy', { allMasters: false });
  assert.notEqual(s.font.glyphs.o.layers[light].seq, s.font.glyphs.o.layers[bold].seq);
  const inner = s.font.glyphs.o.layers[light].paths[1].id;
  await build(s, [{ op: 'convertPathsToComponent', args: { glyph: 'o', paths: [inner], name: 'o.part1' } }], 'extract');
  const ids = [light, bold].map((mid) => s.font.glyphs.o.layers[mid].components[0].id);
  assert.equal(ids[0], ids[1]);
  // A later id in either master comes after it.
  assert.equal(s.font.glyphs.o.layers[light].seq, s.font.glyphs.o.layers[bold].seq);
  assert.equal(`c${s.font.glyphs.o.layers[bold].seq}`, ids[0]);
  // The part's counters match too: a path drawn in every master gets one id.
  await build(s, [{ op: 'addPath', glyph: 'o.part1', args: { points: [[10, 10], [20, 10], [20, 20]] } }], 'draw in the part');
  assert.equal(s.font.glyphs['o.part1'].layers[light].paths.at(-1).id, s.font.glyphs['o.part1'].layers[bold].paths.at(-1).id);
  const r = s.tools.edit([{ op: 'decomposeComponents', glyph: 'o', args: { ids: [ids[0]] } }], { why: 'decompose' });
  assert.equal(r.applied, true, JSON.stringify(r.reason));
  for (const mid of [light, bold]) assert.equal(s.font.glyphs.o.layers[mid].components?.length ?? 0, 0);
});

test('convertPathsToComponent: placed again mirrored, the part maps (30, 700) to (30, 0); the links survive save and reopen', async () => {
  const s = createSession({ font: createSampleFont() });
  await build(s, [{ op: 'convertPathsToComponent', args: { glyph: 'n', paths: ['p1'], name: '_part.n' } }], 'extract');
  await build(s, [{ op: 'addComponent', glyph: 'v', args: { base: '_part.n', transform: [1, 0, 0, -1, 0, 700] } }], 'mirror');
  const v = s.font.glyphs.v.layers['m-light'];
  const c = v.components.at(-1);
  const [a, b, cc, d, e, f] = c.transform;
  assert.deepEqual([a * 30 + cc * 700 + e, b * 30 + d * 700 + f], [30, 0]);
  const fs = createMemoryFS();
  await saveProject(fs, s.font);
  const { font } = await loadProject(fs);
  assert.deepEqual(font.glyphs.n.layers['m-bold'].components.map((x) => x.base), ['_part.n']);
  assert.deepEqual(font.glyphs.v.layers['m-light'].components.at(-1).transform, [1, 0, 0, -1, 0, 700]);
  assert.deepEqual(ink(font, 'n', 'm-bold'), ink(s.font, 'n', 'm-bold'));
});

test('convertPathsToComponent refuses a stale path, a taken name, a live treatment or a confirmed ending, and changes nothing', async () => {
  const font = createSampleFont();
  const run = (args, f = font) => registry.apply(f, { op: 'convertPathsToComponent', args });
  assert.throws(() => run({ glyph: 'n', paths: ['p9'], name: 'x' }), /n has no path p9 in Light/);
  assert.throws(() => run({ glyph: 'n', paths: ['p1'], name: 'o' }), /o already exists/);
  assert.throws(() => run({ glyph: 'n', paths: ['p1', 'p1'], name: 'x' }), /named twice/);
  const tagged = registry.apply(font, { op: 'tagEndings', args: { glyph: 'n', endings: [{ segment: 's3' }] } }).font;
  assert.throws(() => run({ glyph: 'n', paths: ['p1'], name: 'x' }, tagged), /confirmed stroke endings s3/);
  const n = font.glyphs.n;
  const trapped = { ...font, glyphs: { ...font.glyphs, n: { ...n, layers: { ...n.layers, 'm-bold': { ...n.layers['m-bold'], treatments: [{ id: 't1', type: 'inkTrap', target: { node: 'n19' }, params: {} }] } } } } };
  assert.throws(() => run({ glyph: 'n', paths: ['p1'], name: 'x' }, trapped), /t1 in Bold is a live treatment/);
  const atJunction = { ...font, glyphs: { ...font.glyphs, n: { ...n, layers: { ...n.layers, 'm-light': { ...n.layers['m-light'], treatments: [{ id: 't2', type: 'inkTrap', target: { junction: 'nx3x4' }, params: {} }] } } } } };
  assert.throws(() => run({ glyph: 'n', paths: ['p1'], name: 'x' }, atJunction), /t2 in Light is a live treatment/, 'a junction of two of its segments counts');
  const profile = { ...font, glyphs: { ...font.glyphs, v: { ...font.glyphs.v, layers: { ...font.glyphs.v.layers, 'm-light': { ...font.glyphs.v.layers['m-light'], treatments: [{ id: 't3', type: 'cornerComponent', target: { node: 'n2' }, params: { source: 'n' } }] } } } } };
  assert.throws(() => run({ glyph: 'n', paths: ['p1'], name: 'x' }, profile), /n is the profile of corner components in v/);
  const r = registry.apply(font, { op: 'convertPathsToComponent', args: { glyph: 'n', paths: ['p1'], name: 'x', unicodes: ['006E'] } });
  assert.ok(r.warnings.some((w) => w.code === 'unicodeTaken'), 'a code point another glyph has is warned about');
  const s = createSession({ font: createSampleFont() });
  const rev = s.font.rev, undo = s.state.undoStack.length;
  await assert.rejects(build(s, [{ op: 'convertPathsToComponent', args: { glyph: 'n', paths: ['p7'], name: 'x' } }]), /no path p7/);
  assert.equal(s.font.rev, rev); assert.equal(s.state.undoStack.length, undo, 'a refused conversion leaves history alone');
});

test('convertPathsToComponent as a proposal: accepting the host without the new part is refused (#56)', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const draft = s.tools.edit([{ op: 'convertPathsToComponent', args: { glyph: 'n', paths: ['p1'], name: '_part.n' } }], { why: 'part', propose: true });
  const before = snapshot(s);
  assert.throws(() => s.tools.commit(draft.proposal, { glyphs: ['n'] }), (e) => e.code === 'component-broken');
  assert.ok(s.state.proposals.has(draft.proposal));
  assert.deepEqual(snapshot(s), before);
  assert.deepEqual(s.tools.commit(draft.proposal).accepted.sort(), ['_part.n', 'n']);
});

// ---------------------------------------------------------------- #492: a path whose points pair up in reverse

/** A path from literal [x, y, type] points (type corner, smooth or o for a handle). @param {string} id @param {any[]} pts @param {boolean} [closed] */
const lit = (id, pts, closed = true) => ({ id, closed, points: pts.map(([x, y, t], i) => (t === 'o' ? { id: `${id}h${i}`, kind: 'handle', x, y } : { id: `${id}n${i}`, kind: 'node', nodeType: t, x, y })) });
const pairFindings = (a, b) => checkCompatibility({ Light: { paths: [a] }, Bold: { paths: [b] } }).map((w) => w.message);
const rect = (x0, y0, x1, y1) => [[x0, y0, 'corner'], [x1, y0, 'corner'], [x1, y1, 'corner'], [x0, y1, 'corner']];
const shift = (pts, k) => pts.map((_, i) => pts[(i + k) % pts.length]);
const backwards = (pts) => [pts[0], ...pts.slice(1).reverse()];
const REVERSED = 'Path 0 runs the other way in Bold than in Light: its points pair up in reverse';

test('#492: a counter that runs the same way by area in both masters but pairs up in reverse is incompatible', () => {
  // A closed stroke's counter as the outliner drew it before PR #493 (Fable's bowl fuzz): 15 corners, clockwise in
  // both masters, so neither wrongDirection nor the node types saw it.
  const light = lit('p0', [[377, 385, "corner"], [372, 381, "corner"], [378, 379, "corner"], [415, 450, "corner"], [397, 456, "corner"], [386, 440, "corner"], [413, 427, "corner"], [421, 439, "corner"], [406, 438, "corner"], [410, 371, "corner"], [426, 373, "corner"], [414, 383, "corner"], [396, 349, "corner"], [401, 344, "corner"], [406, 348, "corner"]]);
  const bold = lit('p0', [[388, 393, "corner"], [417, 356, "corner"], [401, 344, "corner"], [386, 357, "corner"], [396, 398, "corner"], [426, 373, "corner"], [386, 370, "corner"], [380, 436, "corner"], [421, 439, "corner"], [398, 405, "corner"], [383, 435, "corner"], [397, 456, "corner"], [420, 448, "corner"], [391, 375, "corner"], [372, 381, "corner"]]);
  assert.equal(pathDirection(light), pathDirection(bold), 'the same direction by area');
  assert.deepEqual(pairFindings(light, bold), [REVERSED]);
  assert.equal(pairingMismatch(light, bold), 'reversed');
});

test('#492: a square or a curved contour reversed in one master is incompatible; a copy is not', () => {
  const sq = rect(100, 0, 400, 300);
  assert.deepEqual(pairFindings(lit('p0', sq), lit('p0', backwards(sq))), [REVERSED]);
  assert.deepEqual(pairFindings(lit('p0', sq), lit('p0', sq)), []);
  assert.equal(pairingMismatch(lit('p0', sq), lit('p0', sq.map(([x, y, t], i) => [x, i === 2 ? NaN : y, t]))), null, 'a coordinate that is not a number is not called reversed');
  // Two smooth nodes: only the handles tell the directions apart.
  const lens = [[0, 0, 'smooth'], [0, 100, 'o'], [200, 100, 'o'], [200, 0, 'smooth'], [200, -40, 'o'], [0, -40, 'o']];
  assert.deepEqual(pairFindings(lit('p0', lens), lit('p0', backwards(lens))), [REVERSED]);
  assert.deepEqual(pairFindings(lit('p0', lens), lit('p0', lens.map(([x, y, t]) => [x * 1.2, y * 0.8, t]))), [], 'a wider lens in step');
});

test('#492: a start node moved along the same direction is a start mismatch, never a reversal, even on a long stem', () => {
  const thin = rect(80, 0, 120, 700), wide = rect(40, 0, 160, 700);
  for (const k of [1, 2, 3]) {
    assert.deepEqual(pairFindings(lit('p0', thin), lit('p0', shift(wide, k))), ['Path 0 starts at another node in Bold than in Light: its points pair up from another start'], `start ${k} corner(s) on`);
  }
  // A square ties both ways when its start moves: still a start.
  assert.equal(pairingMismatch(lit('p0', rect(0, 0, 100, 100)), lit('p0', shift(rect(0, 0, 100, 100), 1))), 'start');
});

test('#525: an exact tie is a start, whatever the rounding', () => {
  // Nodes at one place: the ring reads the same forwards and backwards, so both pairings fit equally well.
  const corners = (pts) => lit('p0', pts.map(([x, y]) => [x, y, 'corner']));
  for (const [light, bold] of [
    [[[0, 50], [150, 150], [150, 150]], [[151, 145], [152, 152], [5, 45]]],
    [[[0, 0], [100, 150], [0, 0]], [[1, 4], [0, -2], [100, 149]]],
    [[[50, 150], [100, 50], [100, 50]], [[95, 53], [114, 31], [50, 166]]],
  ]) assert.equal(pairingMismatch(corners(light), corners(bold)), 'start');
});

test('#525: a nearly symmetrical path reversed in one master is reversed, not a moved start', () => {
  const pts = [[0, 0], [300, 0.01], [700, 100.01], [1000, 0], [700, 100], [300, 0]].map(([x, y]) => [x, y, 'corner']);
  assert.equal(pairingMismatch(lit('p0', pts), lit('p0', backwards(pts))), 'reversed');
  // Another start is closer by the margin too, but the reversal fits exactly.
  const corners = (p) => lit('p0', p.map(([x, y]) => [x, y, 'corner']));
  assert.equal(pairingMismatch(corners([[50, 50], [0, 50], [150, 50], [50, 100], [150, 100], [0, 0], [50, 0], [50, 100]]),
    corners([[150, 100], [50, 100], [150, 50], [0, 50], [50, 50], [50, 100], [50, 0], [0, 0]])), 'reversed');
});

test('#525: a long path finds the same start or reversal as a short one', () => {
  // Long enough, and alike enough all round, that trying each start in turn is given up for the transform.
  const ring = (n) => Array.from({ length: n }, (_, i) => { const a = (2 * Math.PI * i) / n, d = 200 + 60 * Math.sin(5 * a) + 40 * Math.cos(2 * a); return [d * Math.cos(a), d * Math.sin(a), 'corner']; });
  for (const n of [12, 900]) {
    const light = ring(n), wide = light.map(([x, y, t]) => [x * 1.1, y, t]), typed = (pts) => pts.map(([x, y], i) => [x, y, i < n - 1 ? 'corner' : 'smooth']);
    assert.equal(pairingMismatch(lit('p0', light), lit('p0', wide)), null, `${n} in step`);
    assert.equal(pairingMismatch(lit('p0', light), lit('p0', shift(wide, n / 2))), 'start', `${n} moved`);
    assert.equal(pairingMismatch(lit('p0', light), lit('p0', shift(backwards(wide), n / 2))), 'reversed', `${n} turned`);
    assert.equal(pairingMismatch(lit('p0', typed(light)), lit('p0', typed(shift(wide, n / 2)))), null, `${n} moved, types as drawn`);
  }
  // Every corner at one of two places: forwards and backwards fit equally well, which is a start.
  const there = Array.from({ length: 900 }, (_, i) => [(i * i) % 7 < 3 ? 0 : 400, (i * i) % 7 < 3 ? 0 : 300, 'corner']);
  for (const by of [1, 2, 3, 4]) assert.equal(pairingMismatch(lit('p0', there), lit('p0', shift(there, by))), 'start', `from start ${by}`);
  // Two long outlines with nothing in common: no start is closer by the margin.
  let s = 3;
  const noise = () => Array.from({ length: 900 }, () => [(s = (s * 16807) % 2147483647) % 500, (s = (s * 16807) % 2147483647) % 500, 'corner']);
  assert.equal(pairingMismatch(lit('p0', noise()), lit('p0', noise())), null);
  // A ring wound round many times fits itself from many starts: scaled, it still pairs as it is, though every start is as
  // good and none is given up early.
  const twice = Array.from({ length: 1200 }, (_, i) => [[0, 0, 'corner'], [100, 0, 'corner'], [100, 50, 'corner']][i % 3]);
  for (const k of [1.1, 1.3, 1.7, 2.3]) assert.equal(pairingMismatch(lit('p0', twice), lit('p0', twice.map(([x, y, t]) => [x * k + 7, y * k, t]))), null, `scaled ${k}`);
});

test('#525: the quick search answers as trying every start in full does', () => {
  let s = 5;
  const r = () => (s = (s * 48271) % 2147483647) / 2147483647;
  const ring = (/** @type {any[][]} */ pts) => {
    const n = pts.length, mx = pts.reduce((q, p) => q + p[0], 0) / n, my = pts.reduce((q, p) => q + p[1], 0) / n;
    const spread = Math.sqrt(pts.reduce((q, p) => q + (p[0] - mx) ** 2 + (p[1] - my) ** 2, 0) / n);
    return pts.map(([x, y, t]) => [(x - mx) / spread, (y - my) / spread, t]);
  };
  /** The least summed squared distance from any start whose types pair. */
  const least = (/** @type {any[][]} */ a, /** @type {any[][]} */ b) => Math.min(Infinity, ...a.map((_, k) => a.reduce((q, p, i) => { const o = b[(i + k) % b.length]; return p[2] === o[2] ? q + (p[0] - o[0]) ** 2 + (p[1] - o[1]) ** 2 : Infinity; }, 0)));
  const seen = /** @type {Record<string, number>} */ ({});
  for (let c = 0; c < 3000; c++) {
    const n = 3 + Math.floor(r() * 30), types = r() < 0.5 ? ['corner'] : ['corner', 'smooth', 'o'], period = 1 + Math.floor(r() * 3);
    const pts = Array.from({ length: n }, (_, i) => [r() * 400, r() * 400, types[(i % period) % types.length]]);
    // Moved points, up to far enough that a better pairing is a close call; half keep the types where they were.
    const jitter = 400 * r() ** 2, near = pts.map(([x, y, t]) => [x * (0.8 + c % 5 / 10) + r() * jitter, y + r() * jitter, t]), moved = shift(near, Math.floor(r() * n));
    const placed = c % 3 ? (c % 3 === 1 ? moved : backwards(moved)) : near, other = r() < 0.5 ? placed : placed.map(([x, y], i) => [x, y, pts[i][2]]);
    const a = ring(pts), b = ring(other), asIs = a.reduce((q, p, i) => q + (p[0] - b[i][0]) ** 2 + (p[1] - b[i][1]) ** 2, 0);
    const [start, reversed] = [least(a, b), least(a, backwards(b))], bar = asIs / PAIRING_MARGIN ** 2;
    const want = Math.min(start, reversed) >= bar ? null : start <= reversed ? 'start' : 'reversed';
    seen[String(want)] = (seen[String(want)] ?? 0) + 1;
    assert.equal(pairingMismatch(lit('p0', pts), lit('p0', other)), want, `case ${c}, ${n} points`);
  }
  assert.ok(Object.keys(seen).length === 3 && Object.values(seen).every((n) => n > 300), JSON.stringify(seen));
});

test('#525: a copy moved and scaled pairs as it is, and no pairing joins a corner to a smooth node', () => {
  assert.equal(pairingMismatch(lit('p0', [[50, 150, 'smooth'], [100, 0, 'o']]), lit('p0', [[25, 155, 'smooth'], [74, 8, 'o']])), null);
  const places = [[0, 0], [300, 0], [320, 200], [40, 90]], moved = shift(places, 1);
  const typed = (pts, last) => lit('p0', pts.map(([x, y], i) => [x, y, i === 3 ? last : 'corner']));
  assert.equal(pairingMismatch(typed(places, 'corner'), typed(moved, 'corner')), 'start');
  assert.equal(pairingMismatch(typed(places, 'smooth'), typed(moved, 'smooth')), null);
});

test('#492: an open path reversed end to end is incompatible, a two-node line too', () => {
  const open = [[0, 0, 'corner'], [100, 50, 'corner'], [200, 200, 'corner'], [300, 210, 'corner']];
  assert.deepEqual(pairFindings(lit('p0', open, false), lit('p0', [...open].reverse(), false)), [REVERSED]);
  assert.equal(pairingMismatch(lit('p0', [[0, 0, 'corner'], [100, 300, 'corner']], false), lit('p0', [[110, 310, 'corner'], [0, 0, 'corner']], false)), 'reversed');
});

test('#492: a counter in step whose area sign flips in one master (a fold) stays compatible, by the margin', () => {
  // Main's bowl fuzz, seed 2, stroke 164: pairing by index costs 0.764, reversed 0.439, 1.74 times closer, under
  // PAIRING_MARGIN 2; the fold already shows as wrongDirection.
  const light = lit('p0', [[358, 316, "corner"], [327, 304, "corner"], [304, 324, "corner"], [290, 359, "corner"], [318, 375, "corner"], [334, 350, "corner"]]);
  const bold = lit('p0', [[332, 320, "corner"], [331, 320, "corner"], [325, 342, "corner"], [306, 356, "corner"], [307, 356, "corner"], [308, 331, "corner"]]);
  assert.notEqual(pathDirection(light), pathDirection(bold), 'the area sign flips');
  assert.deepEqual(pairFindings(light, bold), []);
  assert.equal(pairingMismatch(light, bold), null);
  assert.equal(PAIRING_MARGIN, 2);
});
