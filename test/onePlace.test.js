// Layers of a glyph that sit at one place (#934; docs/design/masters-and-axes.md): the glyph blends nowhere, and so
// does no composite that places it. A picture draws the base as in its master and says so; a font, a grade and an edit
// refuse, naming the layers. The same for a place or an axis limit that is not a number, and two masters at one place.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { makeLayer } from '../src/core/model.js';
import { designAxesOf } from '../src/core/designspace.js';
import { componentsAt, glyphAt, mastersAt } from '../src/core/interpolate.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { beforeAfterHtml } from '../src/agent/glyphThumbs.js';
import { escapeHtml } from '../src/core/html.js';
import { compileVariable } from '../src/export/variable.js';
import { compileVariableFonts } from '../src/export/variableFonts.js';
import { compileTarget } from '../src/export/compile.js';
import { compareSample } from '../src/export/proof.js';
import { exportTargets, refuseUnplaced } from '../src/export/sources.js';
import { glyphDrawings, glyphImagesFile } from '../src/store/glyphImages.js';
import { variantDrawing } from '../src/ui/questionCards.js';
import { layerToSVG } from '../src/core/svgpath.js';
import { createDerive } from '../src/store/derivedStyles.js';
import { saveProject } from '../src/store/project.js';
import { cellHtml, cellNote, cellSays, cellSvg } from '../src/ui/glyphCells.js';
import { spacingModel, spacingSteps, heldBearing } from '../src/ui/panels/spacingModel.js';
import { createWorkerPool } from '../src/workers/pool.js';
import { handleTask } from '../src/workers/tasks.js';
import { glyphAtInPool } from '../src/workers/jobs.js';
import { createNodeFS } from '../bin/host.mjs';
import { assertOne } from '../evals/run.mjs';
import { tempDir } from './support/tempDirs.js';

const metrics = { ascender: 750, capHeight: 700, xHeight: 500, baseline: 0, descender: -250 };
const rect = (/** @type {number} */ x, /** @type {number} */ w) => ({ closed: true, points: [[x, 0], [x + w, 0], [x + w, 500], [x, 500]] });
const AT = 'Light~i1';

/**
 * Light at wght 300, Bold at 600 on an axis to 700. nn places n twice, and o once, and has a layer of its own at 500;
 * n has the intermediate layers in `own`, each { name, master, wght }; o has none.
 * @param {{ name: string, master: string, wght: number }[]} own
 */
function fontOf(own) {
  const n = (/** @type {string} */ m, /** @type {number} */ w, /** @type {number} */ stem) => makeLayer('n', m, w, [rect(50, stem)]);
  const nn = (/** @type {string} */ m, /** @type {number} */ w) => ({ ...makeLayer('nn', m, w, []), components: [['c1', 'n', 0], ['c2', 'n', w / 2], ['c3', 'o', 0]].map(([id, base, x]) => ({ id, base, transform: [1, 0, 0, 1, x, 0] })) });
  return /** @type {any} */ ({
    familyName: 'One Place', unitsPerEm: 1000, rev: 0, defaultMaster: 'Light',
    masters: [
      { id: 'Light', name: 'Light', location: { wght: 300 }, metrics: { ...metrics } },
      { id: 'Bold', name: 'Bold', location: { wght: 600 }, metrics: { ...metrics } },
    ],
    designspace: {
      axes: [{ id: 'axis1', tag: 'wght', name: 'Weight', minimum: 300, default: 300, maximum: 700, inner: '' }],
      instances: [{ id: 'inst1', styleName: 'Medium', location: { wght: { user: 400 } }, attrs: {}, extra: [] }], extra: [], extraSources: [],
      intermediates: [{ id: 'i1', name: '{500}', master: 'Light', location: { wght: 500 } }, ...own.map((x, k) => ({ id: `own${k}`, name: x.name, master: x.master, location: { wght: x.wght } }))],
    },
    glyphs: {
      n: { name: 'n', unicodes: [0x6e], layers: { Light: n('Light', 400, 60), Bold: n('Bold', 600, 160) }, intermediates: Object.fromEntries(own.map((x, k) => [`own${k}`, n(x.master, 450, 90)])) },
      o: { name: 'o', unicodes: [0x6f], layers: { Light: { ...n('Light', 500, 70), glyph: 'o' }, Bold: { ...n('Bold', 700, 170), glyph: 'o' } } },
      nn: { name: 'nn', unicodes: [0x6d], layers: { Light: nn('Light', 800), Bold: nn('Bold', 1200) }, intermediates: { i1: nn('Light', 900) } },
    },
  });
}

/** The ways the layers of n can meet, and how the message names them. @type {Record<string, [{ name: string, master: string, wght: number }[], string]>} */
const MEET = {
  'two layers': [[{ name: '{500}', master: 'Light', wght: 500 }, { name: '{500} b', master: 'Bold', wght: 500 }], 'the intermediate layers {500} of Light and {500} b of Bold of n sit at the same location; move or delete one of them'],
  'a layer on a master': [[{ name: '{600}', master: 'Light', wght: 600 }], 'Bold and the intermediate layer {600} of Light of n sit at the same location; move or delete one of them'],
  'two past the axis end': [[{ name: '{800}', master: 'Light', wght: 800 }, { name: '{900}', master: 'Bold', wght: 900 }], 'the intermediate layers {800} of Light and {900} of Bold of n sit at the same location; move or delete one of them'],
};
/** Fonts where no glyph blends at all, and why. @type {Record<string, [(f: any) => void, string]>} */
const NOWHERE = {
  'a place that is not a number': [(f) => { f.masters[1].location.wght = NaN; }, 'the place of Bold on wght is not a number'],
  'a limit that is not a number': [(f) => { f.designspace.axes[0].maximum = NaN; }, 'a limit of the axis wght is not a number'],
  'two masters at one place': [(f) => {
    f.masters.push({ id: 'Black', name: 'Black', location: { wght: 600 }, metrics: { ...metrics } });
    for (const g of Object.values(f.glyphs)) /** @type {any} */ (g).layers.Black = { ...structuredClone(/** @type {any} */ (g).layers.Bold), masterId: 'Black' };
  }, 'Two masters sit at the same location'],
};
/** The font with n's layers together, and those where nothing blends, each with its reason. @returns {[string, any, string][]} */
const unplaceable = () => [
  ...Object.entries(MEET).map(([what, [own, why]]) => /** @type {[string, any, string]} */ ([what, fontOf(own), why])),
  ...Object.entries(NOWHERE).map(([what, [spoil, why]]) => { const f = fontOf([]); spoil(f); return /** @type {[string, any, string]} */ ([what, f, why]); }),
];
/** n's masters do not match, so it is drawn as in its master today, and stays so. */
function mismatched() {
  const f = fontOf([]);
  f.glyphs.n.layers.Bold = makeLayer('n', 'Bold', 600, [rect(50, 160), rect(300, 20)]);
  return f;
}
const MISMATCH = 'n cannot be blended at {500} (path counts differ between masters), so it is drawn as in its master';

/** A session with nn in view on its layer at 500. @param {any} font */
function viewing(font) {
  const s = createSession({ font, glyph: 'nn' });
  s.canvas.setMaster(AT);
  assert.equal(s.state.master, AT);
  return s;
}
const says = (/** @type {string} */ text, /** @type {string} */ why, /** @type {string} */ what) => assert.ok(text.includes(why), `${what}: ${text}`);
/** What a call throws. @param {() => any} fn @returns {string} */
const refusal = (fn) => { try { fn(); } catch (e) { return /** @type {Error} */ (e).message; } return 'not refused'; };

/** The operations that read the ink of a layer's bases, on nn at its layer; the last on n. @type {[string, any][]} */
const OPS = [
  ['setSidebearings', { left: 60 }], ['addMissingAnchors', {}], ['addComponent', { base: 'n', useWidth: true }], ['decomposeComponents', {}],
];
const onLayer = (/** @type {string} */ op, /** @type {any} */ args) => [{ op, args, glyph: 'nn', master: AT, allMasters: false }];

test('#934: a base that cannot be placed is drawn as in its master, with its reason and the kind', () => {
  for (const [what, font, why] of unplaceable()) {
    const axes = designAxesOf(font), bad = glyphAt(font, 'n', { wght: 400 }, { axes });
    assert.deepEqual([bad.kind, bad.problem?.replace(/\.$/, '')], ['noModel', why], what);
    const { problems, font: view } = componentsAt(font, AT, font.glyphs.nn.intermediates.i1);
    assert.deepEqual(problems[0], { glyph: 'n', text: `n cannot be blended at {500} (${why})`, kind: 'noModel' }, what);
    assert.equal(view.glyphs.n.layers.Light, font.glyphs.n.layers.Light, what);
    // o has no layers of its own: it blends, but where nothing does.
    assert.equal(problems.length, what in MEET ? 1 : 2, what);
  }
  const { problems } = componentsAt(mismatched(), AT, mismatched().glyphs.nn.intermediates.i1);
  assert.deepEqual(problems, [{ glyph: 'n', text: 'n cannot be blended at {500} (path counts differ between masters)' }], 'no kind: a picture, a file and an edit all go on');
  assert.deepEqual(viewing(fontOf([])).live().problems, []);
});

test('#934: three at one place, and two places, are each told; a limit at Infinity puts no layers together', () => {
  const at = (/** @type {number[]} */ ...w) => glyphAt(fontOf(w.map((wght, k) => ({ name: `{${wght}} ${k}`, master: 'Light', wght }))), 'n', { wght: 400 }, { axes: designAxesOf(fontOf([])) }).problem;
  assert.equal(at(500, 500, 500), 'the intermediate layers {500} 0 of Light, {500} 1 of Light and {500} 2 of Light of n sit at the same location; move or delete one of them');
  assert.equal(at(400, 400, 500, 500), 'the intermediate layers {400} 0 of Light and {400} 1 of Light of n sit at the same location; the intermediate layers {500} 2 of Light and {500} 3 of Light of n sit at the same location; move or delete one of them at each');
  const f = fontOf([{ name: '{400}', master: 'Light', wght: 400 }, { name: '{500}', master: 'Light', wght: 500 }]);
  f.designspace.axes[0].maximum = Infinity;
  assert.equal(glyphAt(f, 'n', { wght: 400 }, { axes: designAxesOf(f) }).problem, 'a limit of the axis wght is not a number');
  // The masters alone are told by the model's own words, though a map hides a limit that is not a number.
  const g = unplaceable()[5][1];
  g.designspace.axes[0].maximum = NaN;
  g.designspace.axes[0].inner = '<map input="300" output="300"/><map input="700" output="700"/>';
  assert.equal(refusal(() => mastersAt(g, { wght: 400 }, designAxesOf(g))), 'Two masters sit at the same location.');
});

test('#934: an edit refuses a base that could not be placed, by name, and changes nothing', () => {
  for (const [what, font, why] of unplaceable()) {
    for (const [op, args] of OPS) {
      const s = viewing(font), was = JSON.stringify(s.font);
      const said = refusal(() => s.tools.edit(onLayer(op, args), { why: 'Test' }));
      says(said, `n cannot be blended at {500} (${why})`, `${what}, ${op}`);
      assert.equal(JSON.stringify(s.font), was, `${what}, ${op}`);
      assert.equal(s.canUndo?.() ?? false, false);
    }
    const s = viewing(font), was = JSON.stringify(s.font);
    says(refusal(() => s.tools.edit([{ op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 450 } } }], { why: 'Test' })), why, `${what}, addIntermediate`);
    assert.equal(JSON.stringify(s.font), was);
    // The advance is the layer's own.
    assert.ok(viewing(font).tools.edit(onLayer('setWidth', { width: 950 }), { why: 'Test' }).applied, what);
  }
});

test('#934: an edit that places or decomposes only a sound base is not refused for another one', () => {
  const s = viewing(fontOf(MEET['two layers'][0]));
  assert.ok(s.tools.edit(onLayer('addComponent', { base: 'o', useWidth: true }), { why: 'Test' }).applied);
  assert.equal(Math.round(s.font.glyphs.nn.intermediates.i1.width), 633, 'the width of o at 500');
  assert.ok(viewing(fontOf(MEET['two layers'][0])).tools.edit(onLayer('decomposeComponents', { ids: ['c3'] }), { why: 'Test' }).applied);
});

test('#934: a base whose layers do not match is measured, decomposed and drawn as in its master, and each picture says so', async () => {
  for (const [op, args] of OPS) assert.ok(viewing(mismatched()).tools.edit(onLayer(op, args), { why: 'Test' }).applied, op);
  const s = viewing(mismatched()), desc = `<desc>${MISMATCH}</desc>`;
  says(s.tools.render(), desc, 'render');
  const drawings = glyphDrawings(s.font, ['nn', 'o'], { target: AT, glyph: 'nn', live: s.live });
  assert.deepEqual(drawings.map((d) => d.note), [MISMATCH, undefined]);
  const file = await glyphImagesFile(drawings.slice(0, 1), { metrics });
  says(new TextDecoder().decode(file?.bytes), desc, 'the file');
  const sound = viewing(fontOf([]));
  assert.doesNotMatch(sound.tools.render(), /<desc>/);
  assert.doesNotMatch(new TextDecoder().decode((await glyphImagesFile(glyphDrawings(sound.font, ['nn'], { target: AT, glyph: 'nn', live: sound.live }), { metrics }))?.bytes), /<desc>/);
});

test('#934: render and the SVG export refuse a base that could not be placed, by name', () => {
  for (const [what, font, why] of unplaceable()) {
    const s = viewing(font);
    says(refusal(() => s.tools.render()), `nn is not drawn: n cannot be blended at {500} (${why})`, what);
    says(refusal(() => glyphDrawings(font, ['o', 'nn'], { target: AT, glyph: 'nn', live: s.live })), `nn is not exported: n cannot be blended at {500} (${why})`, what);
  }
});

test('#934: an eval grades no number of a composite whose base is a stand-in, for any reason', () => {
  for (const [what, font, why] of [...unplaceable(), /** @type {[string, any, string]} */ (['layers that do not match', mismatched(), 'path counts differ between masters'])]) {
    says(assertOne({ metrics: `nn/${AT}`, width: 900 }, { font }) ?? 'graded', `nn/${AT} is not graded: n cannot be blended at {500} (${why})`, what);
  }
  assert.equal(assertOne({ metrics: `nn/${AT}`, width: 900 }, { font: fontOf([]) }), null);
});

test('#934: metrics, the Spacing pane, the Grid and before and after draw the base and say why', () => {
  for (const [what, font, why] of [...unplaceable(), /** @type {[string, any, string]} */ (['layers that do not match', mismatched(), 'path counts differ between masters'])]) {
    const s = viewing(font), text = `n cannot be blended at {500} (${why}), so it is drawn as in its master`;
    const m = s.tools.metrics(undefined, { master: AT });
    assert.equal(m.glyphs.nn[AT].left, 50, what);
    says(m.problems?.[0] ?? '', text, what);
    const occ = { index: 0, glyph: 'nn', nth: 1, of: 1, left: null, right: null };
    const pane = spacingModel(font, occ, AT, ['nn']);
    assert.equal(pane?.metrics.lsb, 50);
    says(pane?.drawnAs ?? '', text, what);
    const held = what !== 'layers that do not match';
    assert.equal(spacingSteps(font, 'nn', [AT], 'left', { delta: 1 }).length, held ? 0 : 1, what);
    assert.equal(heldBearing(font, 'nn', ['Light', AT], 'left').includes(why), held, what);
    assert.equal(heldBearing(font, 'nn', [AT], 'width'), '');
    assert.deepEqual(spacingSteps(font, 'nn', [AT], 'width', { delta: 1 }).map((x) => x.args), [{ width: 901 }]);
    const g = font.glyphs.nn, svg = cellSvg(s, g, AT, true), note = cellNote(s, g, AT, true);
    assert.match(svg, /d="M/, what);
    says(note, text, what);
    says(cellHtml({ name: 'nn', glyph: g, svg, as: 'grid', note }), `role="img" aria-label="${escapeHtml(note)}" title="${escapeHtml(note)}"`, what);
    assert.equal(cellNote(s, g, AT, false), '', 'a cell not in view shows its master, which is sound');
    const html = beforeAfterHtml({ before: font, after: font, changes: { glyphs: [{ name: 'nn', targets: [AT, AT] }], more: 0 }, escape: escapeHtml, live: (l, t, f) => s.live(l, t, f) });
    assert.equal(html.split('glyph-strip-note').length, 2, 'said once for both drawings');
    says(html.split('glyph-strip-note')[1] ?? '', `nn: ${escapeHtml(text)}`, what);
    says(html.match(/aria-label="([^"]*)"/)?.[1] ?? '', escapeHtml(text), what);
  }
  const s = viewing(fontOf([]));
  assert.equal(cellNote(s, s.font.glyphs.nn, AT, true), '');
  assert.doesNotMatch(cellHtml({ name: 'nn', glyph: {}, svg: '', as: 'grid', note: '' }), /cell-note/);
});

/** A pool that runs in this thread, its messages cloned as a worker's are. */
const pool = () => createWorkerPool({ size: 1, factory: () => {
  const w = /** @type {any} */ ({ terminate() {}, postMessage(/** @type {any} */ msg) {
    const { id, task } = structuredClone(msg);
    setTimeout(() => {
      try { w.onmessage({ data: structuredClone({ id, ok: true, result: handleTask(task) }) }); } catch (e) { const err = /** @type {Error} */ (e); w.onmessage({ data: { id, ok: false, error: { message: err.message, name: err.name } } }); }
    });
  } });
  return w;
} });

test('#934: interpolate names the layers of a glyph, draws a composite of it and lists the base, the same in the workers', async () => {
  for (const [what, font, why] of unplaceable()) {
    const told = [];
    for (const p of [null, pool()]) {
      const s = createSession({ font, glyph: 'nn', ...(p ? { pool: p } : {}) }), at = { at: ['wght=400'] };
      const run = async (/** @type {string} */ g, /** @type {any} */ more = {}) => { try { const r = await s.tools.interpolate(g, { ...at, ...more }); delete (/** @type {any} */ (r).ranIn); return /** @type {any} */ (r); } catch (e) { return { refused: /** @type {Error} */ (e).message }; } };
      const [n, nn, o, line] = [await run('n'), await run('nn'), await run('o'), await run('n', { text: 'mo' })];
      told.push([n, nn, o, line]);
      if (what in MEET) {
        assert.equal(n.places[0].problem, why, what);
        assert.ok(nn.places[0].width > 0 && nn.places[0].paths, what);
        for (const r of [nn, line]) assert.deepEqual(r.problems, [`n cannot be blended at {500} (${why}), so it is drawn as in its master`], what);
        assert.ok(o.places[0].width > 0 && !o.problems, what);
      } else for (const r of [n, nn, o]) says(r.refused ?? 'drawn', why, what);
    }
    assert.deepEqual(told[1], told[0], what);
  }
});

test('#934: the kind of a problem comes back from a worker in the report', async () => {
  const font = fontOf(MEET['two layers'][0]), axes = designAxesOf(font);
  const { reports } = await glyphAtInPool(pool(), font, 'n', [{ label: 'x', kind: 'location', location: { wght: 400 } }], { axes, draw: (l) => l });
  assert.deepEqual(reports, [{ label: 'x', kind: 'location', location: { wght: 400 }, userLocation: undefined, problem: MEET['two layers'][1], problemKind: 'noModel' }]);
  const other = await glyphAtInPool(pool(), mismatched(), 'n', [{ label: 'x', location: { wght: 400 } }], { axes, draw: (l) => l });
  assert.equal(other.reports[0].problemKind, undefined);
});

test('#934: a new master blended where a glyph\'s layers meet has the donor\'s drawing of that glyph, and says so; for a value that is not a number none is made', () => {
  const add = [{ op: 'addMaster', args: { name: 'Mid', location: { wght: 400 }, copy: 'interpolate' } }];
  for (const [what, [own, why]] of Object.entries(MEET)) {
    const s = createSession({ font: fontOf(own), glyph: 'o' }), r = s.tools.edit(add, { why: 'Mid' });
    assert.ok(r.applied, what);
    const id = s.font.masters.find((/** @type {any} */ m) => m.name === 'Mid').id;
    assert.deepEqual([s.font.glyphs.n.layers[id].width, s.font.glyphs.o.layers[id].width], [400, 566.667], what);
    says(r.warnings.join('\n'), `n (${why}; it has Light's drawing)`, what);
  }
  for (const [what, [spoil, why]] of Object.entries(NOWHERE)) {
    for (const own of [[], [{ name: '{450}', master: 'Light', wght: 450 }]]) {
      const f = fontOf(own);
      spoil(f);
      const s = createSession({ font: f, glyph: 'o' }), was = JSON.stringify(s.font);
      says(refusal(() => s.tools.edit(add, { why: 'Mid' })), why, what);
      assert.equal(JSON.stringify(s.font), was, what);
    }
  }
  // A limit at Infinity leaves the masters apart, and puts the layers of a glyph together only in the model.
  const f = fontOf([{ name: '{400}', master: 'Light', wght: 400 }, { name: '{500}', master: 'Light', wght: 500 }]);
  f.masters[1].location.wght = 100;
  f.designspace.axes[0].maximum = Infinity;
  says(refusal(() => createSession({ font: f, glyph: 'o' }).tools.edit([{ op: 'addMaster', args: { name: 'Mid', location: { wght: 200 }, copy: 'interpolate' } }], { why: 'Mid' })), 'a limit of the axis wght is not a number', 'Infinity');
});

test('#934: no font is built with a glyph that could not be placed: the variable font lists each, an instance names it, a sample asks only for its own', async () => {
  for (const [what, [own, why]] of Object.entries(MEET)) {
    const font = fontOf(own), { targets } = exportTargets(font), medium = targets.find((t) => t.kind === 'instance');
    const master = targets.find((t) => t.kind === 'master');
    await assert.rejects(compileVariable(font), (/** @type {Error} */ e) => e.message === `export variable: a glyph cannot vary between the masters: ${why}`, what);
    await assert.rejects(compileTarget(font, medium), (/** @type {Error} */ e) => e.message === `Medium: a glyph cannot be drawn between the masters: ${why}`, what);
    assert.ok((await compileTarget(font, master)).bytes.length > 0, 'a master is still built');
    const { bytes } = await compileTarget(fontOf([]), medium);
    await assert.rejects(compareSample({ font, target: medium, text: 'no', bytes }), (/** @type {Error} */ e) => e.message === `compare Medium: a glyph cannot be drawn between the masters: ${why}`, what);
    assert.equal((await compareSample({ font, target: medium, text: 'o', bytes })).differences, 0, what);
  }
  const two = fontOf(MEET['two layers'][0]);
  two.glyphs.o.intermediates = structuredClone(two.glyphs.n.intermediates);
  await assert.rejects(compileVariable(two), /^Error: export variable: 2 glyphs cannot vary between the masters: the intermediate layers [^.]* of n sit [^.]*\. the intermediate layers [^.]* of o sit /);
  for (const [what, [spoil, why]] of Object.entries(NOWHERE)) {
    const f = fontOf([]);
    spoil(f);
    await assert.rejects(compileTarget(f, { id: 'x', kind: 'instance', styleName: 'Medium', location: { wght: 400 } }), (/** @type {Error} */ e) => e.message.includes(why), what);
  }
});

test('#934: an italic derived from an instance names the glyph that could not be placed, and not a glyph the font lacks', () => {
  const s = createSession({ font: fontOf(MEET['two layers'][0]), glyph: 'o' }), derive = createDerive(s);
  const id = exportTargets(s.font).targets.find((t) => t.kind === 'instance')?.id;
  says(refusal(() => derive({ action: 'preview', target: id, glyph: 'n', angle: 10 })), MEET['two layers'][1], 'preview');
  assert.equal(derive({ action: 'preview', target: id, glyph: 'o', angle: 10 }).glyph, 'o');
  // nn places n, which would be missing from the drawing; the same one glyph further down, and in a layer of its own only.
  says(refusal(() => derive({ action: 'preview', target: id, glyph: 'nn', angle: 10 })), MEET['two layers'][1], 'a composite');
  for (const own of ['layers', 'intermediates']) {
    const f = fontOf(MEET['two layers'][0]);
    f.glyphs.deep = { name: 'deep', unicodes: [], layers: {}, intermediates: {} };
    for (const m of ['Light', 'Bold']) f.glyphs.deep.layers[m] = { ...structuredClone(f.glyphs.o.layers[m]), glyph: 'deep' };
    const place = (/** @type {any} */ l) => { l.components = [{ id: 'c1', base: 'nn', transform: [1, 0, 0, 1, 0, 0] }]; };
    if (own === 'layers') Object.values(f.glyphs.deep.layers).forEach(place);
    else place(f.glyphs.deep.intermediates.i1 = { ...structuredClone(f.glyphs.o.layers.Light), glyph: 'deep' });
    says(refusal(() => createDerive(createSession({ font: f, glyph: 'o' }))({ action: 'preview', target: id, glyph: 'deep', angle: 10 })), own === 'layers' ? MEET['two layers'][1] : 'deep: components differ between masters', own);
  }
  assert.equal(createDerive(createSession({ font: fontOf([]), glyph: 'o' }))({ action: 'preview', target: id, glyph: 'nn', angle: 10 }).nodes.length, 10, 'a sound font draws every base');
  says(refusal(() => derive({ action: 'set', target: id, angle: 10, swaps: [['n', 'o']] })), MEET['two layers'][1], 'set');
});

test('#983: an intermediate layer at a place that is not a number is named, and nothing blends without it unsaid', async () => {
  for (const [what, bad] of Object.entries({ NaN, Infinity, text: '5x0' })) {
    const font = fontOf([{ name: '{500}', master: 'Light', wght: 500 }, { name: '{450}', master: 'Bold', wght: 450 }]);
    font.designspace.intermediates[1].location.wght = /** @type {any} */ (bad);
    const place = 'the place of the intermediate layer {500} of Light of n on wght is not a number', why = `${place}; move or delete it`;
    const r = glyphAt(font, 'n', { wght: 400 }, { axes: designAxesOf(font) });
    assert.deepEqual([r.problem, r.kind], [why, 'noModel'], what);
    assert.equal(glyphAt(font, 'o', { wght: 400 }, { axes: designAxesOf(font) }).problem, undefined, 'a glyph without the layer blends');
    await assert.rejects(compileVariable(font), (/** @type {Error} */ e) => e.message === `export variable: a glyph cannot vary between the masters: ${why}`, what);
    font.designspace.intermediates[2].location.wght = NaN;
    says(String(glyphAt(font, 'n', { wght: 400 }, { axes: designAxesOf(font) }).problem), `${place}; the place of the intermediate layer {450} of Bold of n on wght is not a number; move or delete them`, 'both');
  }
});

test('#983: a composite on a layer at such a place draws its bases as in the master and says why, a file and an edit refuse it, and a layer no glyph has stops nothing', async () => {
  for (const bad of [NaN, Infinity]) {
    const font = fontOf([]);
    font.designspace.intermediates[0].location.wght = bad;
    const why = 'the place of the intermediate layer {500} of Light on wght is not a number; move or delete it';
    const { problems, font: view } = componentsAt(font, AT, font.glyphs.nn.intermediates.i1);
    assert.deepEqual(problems, ['n', 'o'].map((glyph) => ({ glyph, text: `${glyph} cannot be blended at {500} (${why})`, kind: 'noModel' })));
    assert.equal(view.glyphs.n.layers.Light, font.glyphs.n.layers.Light);
    const s = viewing(font), was = s.font;
    for (const [op, args] of OPS.slice(0, 1)) says(refusal(() => s.tools.edit(onLayer(op, args))), why, op);
    assert.equal(s.font, was);
  }
  const font = fontOf([]);
  font.designspace.intermediates.push({ id: 'i9', name: '{x}', master: 'Light', location: { wght: NaN } });
  assert.ok(await compileVariable(font));
  // One that says nothing of an axis sits at its default, and with such a place nothing is said to meet.
  const two = fontOf([{ name: '{500}', master: 'Light', wght: 500 }]);
  two.designspace.axes.push({ id: 'axis2', tag: 'wdth', name: 'Width', minimum: 50, default: 100, maximum: 100, inner: '' });
  assert.equal(glyphAt(two, 'n', { wght: 400, wdth: 100 }, { axes: designAxesOf(two) }).problem, undefined);
  const past = fontOf([{ name: '{800}', master: 'Light', wght: Infinity }, { name: '{900}', master: 'Bold', wght: 900 }]);
  await assert.rejects(compileVariable(past), /the place of the intermediate layer \{800\} of Light of n on wght is not a number; move or delete it$/);
});

test('#983: a variable font that the designspace describes is refused for such a layer too, and one that does not have its master is built', async () => {
  const describe = (/** @type {any} */ font, /** @type {string} */ subsets) => { font.designspace.extra = [`<variable-fonts><variable-font name="One"><axis-subsets>${subsets}</axis-subsets></variable-font></variable-fonts>`]; return compileVariableFonts(font); };
  const all = '<axis-subset name="Weight"/>';
  for (const bad of [NaN, Infinity]) for (const [glyph, font] of /** @type {[string, any][]} */ ([['n', fontOf([{ name: '{500}', master: 'Light', wght: 500 }])], ['nn', fontOf([])]])) {
    font.designspace.intermediates.at(-1).location.wght = bad;
    const { fonts, failed } = await describe(font, all);
    assert.deepEqual([fonts.length, failed.map((f) => f.font)], [0, ['One']]);
    assert.match(failed[0].reason, new RegExp(`^a glyph cannot vary between the masters: the place of the intermediate layer .* of Light of ${glyph} on wght is not a number; move or delete it$`));
  }
  // On an axis that the font has at one value, and of a master that the font does not have.
  const two = fontOf([{ name: '{500}', master: 'Light', wght: 500 }]);
  two.designspace.axes.push({ id: 'axis2', tag: 'wdth', name: 'Width', minimum: 50, default: 100, maximum: 100, inner: '' });
  two.designspace.intermediates.at(-1).location.wdth = NaN;
  assert.match((await describe(two, all)).failed[0]?.reason ?? '', /of Light of n on wdth is not a number/);
  const wide = fontOf([{ name: '{600}', master: 'Black', wght: 600 }]);
  wide.masters.push({ id: 'Black', name: 'Black', location: { wght: 700 }, metrics: { ...metrics } });
  wide.designspace.intermediates.at(-1).location.wght = NaN;
  const built = await describe(wide, '<axis-subset name="Weight" userminimum="300" userdefault="300" usermaximum="600"/>');
  assert.deepEqual([built.fonts.length, built.failed], [1, []]);
  // A sound place past the font's range is left out, and the rest is the font without that layer.
  const narrow = '<axis-subset name="Weight" userminimum="300" userdefault="300" usermaximum="400"/>', lean = (/** @type {any[]} */ own) => { const f = fontOf(own); f.masters.splice(1, 0, { id: 'Mid', name: 'Mid', location: { wght: 400 }, metrics: { ...metrics } }); for (const g of Object.values(f.glyphs)) g.layers.Mid = { ...g.layers.Light, masterId: 'Mid' }; return describe(f, narrow); };
  const [past, none] = [await lean([{ name: '{550}', master: 'Light', wght: 550 }]), await lean([])];
  assert.equal(none.fonts.length, 1);
  assert.deepEqual([past.failed, past.fonts[0]?.bytes.length], [[], none.fonts[0]?.bytes.length]);
});

test('#983: the preview of an italic draws the bases of a composite upright too, and refuses one it could not blend', () => {
  const d = (/** @type {string} */ svg) => / d="([^"]*)"/.exec(svg)?.[1] ?? '';
  const preview = (/** @type {any} */ font, /** @type {string} */ glyph, more = {}) => { const s = createSession({ font, glyph: 'o' }); return createDerive(s)({ action: 'preview', target: exportTargets(s.font).targets.find((t) => t.kind === 'instance')?.id, glyph, angle: 10, ...more }); };
  const r = preview(fontOf([]), 'nn', { overlap: 'keep' });
  assert.equal(d(r.svg.upright).split('M').length, 4, 'n twice and o once');
  assert.equal(d(r.svg.upright).split('M').length, d(r.svg.derived).split('M').length);
  assert.notEqual(d(r.svg.upright), d(r.svg.derived));
  const why = 'cannot be drawn between the masters: n: path counts differ between masters';
  assert.ok(refusal(() => preview(mismatched(), 'nn')).endsWith(why), refusal(() => preview(mismatched(), 'nn')));
  assert.ok(refusal(() => preview(mismatched(), 'n')).endsWith(why), 'the glyph itself');
  assert.equal(preview(mismatched(), 'o').glyph, 'o');
  // Also where a designspace rule swaps to it.
  const ruled = fontOf([]);
  ruled.designspace.extra = ['<rules><rule name="r"><conditionset><condition name="Weight" minimum="0"/></conditionset><sub name="o" with="zz"/></rule></rules>'];
  for (const font of [fontOf([]), ruled]) assert.match(refusal(() => preview(font, 'zz')), /has no glyph zz$/);
  // A base only a layer away from the instance's place has is none of its drawing.
  const f = fontOf(MEET['two layers'][0]);
  f.masters.push({ id: 'Black', name: 'Black', location: { wght: 700 }, metrics: { ...metrics } });
  f.glyphs.far = { name: 'far', unicodes: [], layers: {} };
  for (const m of ['Light', 'Bold', 'Black']) { for (const g of [f.glyphs.n, f.glyphs.o, f.glyphs.nn]) g.layers[m] ??= { ...structuredClone(g.layers.Bold), masterId: m }; f.glyphs.far.layers[m] = { ...structuredClone(f.glyphs.o.layers.Light), glyph: 'far', masterId: m }; }
  f.glyphs.far.layers.Black.components = [{ id: 'c1', base: 'n', transform: [1, 0, 0, 1, 0, 0] }];
  assert.equal(preview(f, 'far').glyph, 'far');
});

test('#934: a reason that several glyphs share is said once', () => {
  const twice = { problems: [{ glyph: 'n', problem: 'path counts differ' }, { glyph: 'o', problem: 'a hole' }, { glyph: 'n', problem: 'a rule' }] };
  assert.equal(refusal(() => refuseUnplaced(twice, 'Medium', undefined, { any: true })), 'Medium: 2 glyphs cannot be drawn between the masters: n: path counts differ. o: a hole');
  const resolved = { problems: ['n', 'o', 'nn'].map((glyph) => ({ glyph, problem: 'Two masters sit at the same location.', kind: 'noModel' })) };
  assert.equal(refusal(() => refuseUnplaced(resolved, 'Medium')), 'Medium: 3 glyphs cannot be drawn between the masters: Two masters sit at the same location.');
});

test('#945: a variant is drawn in the intermediate layer its question names', () => {
  const s = viewing(fontOf([]));
  const { proposal } = s.tools.edit([{ op: 'setWidth', args: { width: 901 }, glyph: 'nn', master: AT, allMasters: false }], { why: 'wider', propose: true });
  assert.equal(variantDrawing(s, { glyph: 'nn', master: AT }, proposal)?.layer.width, 901);
  assert.equal(variantDrawing(s, { glyph: 'nn', master: 'Light' }, proposal)?.layer.width, 800);
  assert.equal(variantDrawing(s, { glyph: 'nn', master: AT }, '$p99'), null);
});

test('#934: the words reach a screen reader and the picture file, whatever is in a master\'s name', () => {
  assert.equal(cellSays('nn', undefined, MISMATCH, false), `nn (${MISMATCH})`);
  assert.equal(cellSays('nn', undefined, '', true), 'nn: click to select, double-click or Enter to open');
  assert.match(layerToSVG(makeLayer('n', 'Light', 400, []), { desc: 'Light & <Bold>' }), /<desc>Light &amp; &lt;Bold&gt;<\/desc>/);
});

test('#934: --ci exits 1 for an instance and a variable font it cannot build, and writes no font', async () => {
  const repo = await tempDir('stemma-one-place-');
  await saveProject(createNodeFS(repo), fontOf(MEET['two layers'][0]));
  const [folder] = await readdir(repo);
  for (const [k, line] of ['export otf --only Medium', 'export variable'].entries()) {
    const out = join(repo, `out${k}`);
    const r = spawnSync(process.execPath, [new URL('../bin/stemma.mjs', import.meta.url).pathname, join(repo, folder), '--ci', '--out', out, '-e', line], { encoding: 'utf8' });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /the intermediate layers .* of n sit at the same location/, line);
    const written = await readdir(out, { recursive: true }).catch(() => []);
    assert.deepEqual(written.filter((x) => /\.(otf|ttf)$/.test(x)), [], line);
  }
});

test('#934: the command line gives the same words', async () => {
  await assert.rejects(runCommand(viewing(fontOf(MEET['two layers'][0])), 'render'), /nn is not drawn: n cannot be blended at \{500\} \(the intermediate layers/);
});
