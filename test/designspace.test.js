import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { registry } from '../src/kernel/index.js';
import { designAxes, readInstances, resolveLocation, mapToDesign, mapToUser } from '../src/formats/designspace.js';
import { glyphAt, glyphAtPlaces } from '../src/core/interpolate.js';
import { handleTask } from '../src/workers/tasks.js';
import { latestOnly } from '../src/workers/jobs.js';
import { createWorkerPool } from '../src/workers/pool.js';
import { readSources } from '../src/store/ufo.js';
import { exportTargets, resolveExportTarget } from '../src/export/sources.js';
import { compileVariable } from '../src/export/variable.js';
import { compileTarget } from '../src/export/compile.js';
import { designspaceProblems, designspaceFaults, newDesignspaceFaults } from '../src/core/designspace.js';

const MAP = '<map input="300" output="20"/><map input="400" output="60"/><map input="700" output="180"/>';

/** The sample font (Light at design 20, Bold at 180) with a weight map and two named instances. */
function scrubFont() {
  const font = createSampleFont();
  font.masters[0].location = { wght: 20 };
  font.masters[1].location = { wght: 180 };
  font.designspace = {
    axes: [{ tag: 'wght', name: 'Weight', minimum: 300, default: 300, maximum: 700, inner: MAP }],
    extra: ['<instances><instance stylename="Regular"><location><dimension name="Weight" uservalue="400"/></location></instance><instance stylename="Medium"><location><dimension name="Weight" xvalue="100"/></location></instance></instances>'],
  };
  return font;
}

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, `${msg}: ${a} vs ${b}`);

test('designspace: axes, instances and places read in user and design coordinates', () => {
  const font = scrubFont();
  const axes = designAxes(font);
  assert.deepEqual(axes.map((a) => [a.tag, a.min, a.default, a.max]), [['wght', 20, 20, 180]]);
  near(mapToDesign(axes[0], 400), 60, 'user 400 -> design 60');
  near(mapToUser(axes[0], 100), 500, 'design 100 -> user 500');
  const { instances } = readInstances(font, axes);
  assert.deepEqual(instances.map((i) => [i.styleName, i.location.wght, i.userLocation.wght]), [['Regular', 60, 400], ['Medium', 100, 500]]);
  assert.equal(resolveLocation(font, 'Bold', { axes }).location.wght, 180);
  assert.equal(resolveLocation(font, 'Regular', { axes }).location.wght, 60);
  assert.equal(resolveLocation(font, 'wght=500', { axes }).location.wght, 100);
  assert.equal(resolveLocation(font, { wght: 100 }, { axes, design: true }).userLocation.wght, 500);
  assert.throws(() => resolveLocation(font, 'wght=900', { axes }), /outside the axis \(300 to 700\)/);
  assert.throws(() => resolveLocation(font, 'wdth=90', { axes }), /No axis wdth/);
  assert.throws(() => resolveLocation(font, 'Heavy', { axes }), /No master or instance Heavy.*Instances: Regular, Medium/);
});

test('designspace: a glyph at a location is the weighted blend of its masters, with the first master\'s ids', () => {
  const font = scrubFont();
  const half = glyphAt(font, 'n', { wght: 100 }, { axes: designAxes(font) }); // design 100: halfway between 20 and 180
  assert.deepEqual(half.weights, { Light: 0.5, Bold: 0.5 });
  const [L, B] = ['m-light', 'm-bold'].map((m) => font.glyphs.n.layers[m]);
  half.layer.paths.forEach((p, i) => p.points.forEach((pt, j) => {
    assert.equal(pt.id, L.paths[i].points[j].id);
    near(pt.x, (L.paths[i].points[j].x + B.paths[i].points[j].x) / 2, `x of ${pt.id}`);
  }));
  near(half.layer.width, (L.width + B.width) / 2, 'width');
});

test('designspace: the location query draws instances as export does (fixture designspace)', async () => {
  const FIXTURE = new URL('./fixtures/export/', import.meta.url).pathname;
  const readDir = async (dir, prefix = '') => {
    const out = [];
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) out.push(...(await readDir(join(dir, e.name), p)));
      else out.push([p, new Uint8Array(await readFile(join(dir, e.name)))]);
    }
    return out;
  };
  const tree = new Map((await readDir(FIXTURE)).map(([p, d]) => [`src/${p}`, d]));
  const { font } = readSources(tree, 'src/Exp.designspace');
  const { targets } = exportTargets(font);
  const inst = targets.find((t) => t.kind === 'instance');
  assert.ok(inst, 'the fixture has an instance');
  const built = resolveExportTarget(font, inst, { tree, srcDir: 'src' });
  const name = Object.keys(built.layers).find((g) => built.layers[g].paths.length);
  const [report] = glyphAtPlaces(font, name, [resolveLocation(font, inst.styleName)], { axes: designAxes(font) });
  assert.deepEqual(report.layer.paths, built.layers[name].paths);
});

/** Two masters of one rectangle whose start point differs by two nodes: they interpolate to a point. */
function shiftedRectangles() {
  const font = scrubFont();
  const rect = (pts) => ({ id: 'p1', closed: true, points: pts.map(([x, y], i) => ({ id: `n${i + 1}`, x, y, kind: 'node', nodeType: 'corner' })) });
  const light = [[50, 0], [450, 0], [450, 500], [50, 500]];
  const bold = [[450, 500], [50, 500], [50, 0], [450, 0]];
  font.glyphs.box = { name: 'box', unicodes: [], layers: {
    'm-light': { glyph: 'box', masterId: 'm-light', width: 500, paths: [rect(light)] },
    'm-bold': { glyph: 'box', masterId: 'm-bold', width: 500, paths: [rect(bold)] },
  } };
  return font;
}

test('designspace: a contour that collapses between masters shows areaRatio near 0', () => {
  const font = shiftedRectangles();
  const places = ['Light', 'Regular', 'wght=500', 'Bold'].map((p) => resolveLocation(font, p));
  const reports = glyphAtPlaces(font, 'box', places, { axes: designAxes(font) });
  assert.deepEqual(reports.map((r) => r.contours[0].direction), ['counterclockwise', 'counterclockwise', 'undefined', 'counterclockwise']);
  near(reports[2].contours[0].areaRatio, 0, 'collapsed halfway');
  near(reports[0].contours[0].areaRatio, 1, 'whole at a master');
});

test('designspace: the glyphAt worker task answers as the main thread does', () => {
  const font = shiftedRectangles();
  const places = ['Regular', 'wght=500'].map((p) => resolveLocation(font, p));
  const axes = designAxes(font);
  const local = glyphAtPlaces(font, 'box', places, { axes });
  const g = font.glyphs.box;
  const layers = font.masters.map((m) => {
    const l = g.layers[m.id];
    const n = l.paths.reduce((s, p) => s + p.points.length, 0);
    const coords = new Float64Array(n * 2), kinds = new Uint8Array(n), types = new Uint8Array(n), ids = [];
    let k = 0;
    for (const p of l.paths) for (const pt of p.points) { coords[2 * k] = pt.x; coords[2 * k + 1] = pt.y; ids.push(pt.id); k++; }
    return { glyph: 'box', master: m.id, width: l.width, paths: l.paths.map((p) => ({ id: p.id, closed: p.closed, count: p.points.length })), ids, coords, kinds, types, tags: {} };
  });
  const answer = handleTask(structuredClone({ type: 'glyphAt', request: 7, glyph: 'box', places, axes, masters: font.masters.map(({ id, name, location }) => ({ id, name, location })), layers }));
  assert.equal(answer.request, 7);
  assert.deepEqual(answer.reports.map((r) => r.contours), local.map((r) => r.contours));
  assert.deepEqual(answer.reports.map((r) => r.width), local.map((r) => r.width));
});

test('latestOnly: a reply that arrives after a newer request is dropped as stale', async () => {
  const resolvers = [];
  const run = latestOnly((x, id) => new Promise((resolve) => resolvers.push(() => resolve({ x, id }))));
  const first = run('a'), second = run('b');
  resolvers[1](); resolvers[0]();
  assert.deepEqual(await second, { x: 'b', id: 2 });
  assert.deepEqual(await first, { stale: true, request: 1 });
});

test('interpolate: the session tool, the CLI and the model tool agree and change nothing', async () => {
  const font = shiftedRectangles();
  const s = createSession({ font, glyph: 'box' });
  const before = JSON.stringify(s.font);
  const all = await s.tools.interpolate();
  assert.deepEqual(all.places.map((p) => p.place), ['Light', 'Bold', 'Regular', 'Medium']);
  const mid = await runCommand(s, 'interpolate box wght=500 --outline');
  assert.equal(mid.places.length, 1);
  assert.deepEqual(mid.places[0].weights, { Light: 0.5, Bold: 0.5 });
  assert.deepEqual(mid.collapsed, ['p1 at wght=500']);
  assert.match(mid.places[0].d, /^M/);
  const tools = createModelTools(registry);
  const call = { glyph: 'box', at: ['instances'] };
  assert.equal(tools.cliLine('interpolate', call), 'interpolate box instances');
  const viaModel = await tools.dispatch(s, 'interpolate', call);
  assert.equal(viaModel.isError, false);
  const viaCli = await runCommand(s, viaModel.cli);
  assert.deepEqual(viaCli.places.map((p) => p.place), ['Regular', 'Medium']);
  assert.match(viaModel.content, /"place": ?"Medium"/);
  assert.equal(JSON.stringify(s.font), before, 'read-only');
  await assert.rejects(runCommand(s, 'interpolate box wght=900'), /outside the axis/);
});

test('interpolate: the worker pool gives the same answer as the main thread', async () => {
  const factory = () => {
    const w = { postMessage(msg) { const data = structuredClone(msg); setTimeout(() => w.onmessage({ data: { id: data.id, ok: true, result: handleTask(data.task) } })); }, terminate() {} };
    return w;
  };
  const pool = createWorkerPool({ size: 2, factory });
  const inPool = await createSession({ font: shiftedRectangles(), glyph: 'box', pool }).tools.interpolate('box', { at: ['Regular', 'wght=500'] });
  const inline = await createSession({ font: shiftedRectangles(), glyph: 'box' }).tools.interpolate('box', { at: ['Regular', 'wght=500'] });
  assert.equal(inPool.ranIn, 'workers');
  assert.deepEqual({ ...inPool, ranIn: null }, { ...inline, ranIn: null });
  pool.terminate();
});

test('interpolate: the worker pool draws through intermediate layers, each with its own master\'s treatments (#600)', async () => {
  const run = async (/** @type {any} */ font, /** @type {any} */ pool) => {
    const s = createSession({ font, glyph: 'n', pool });
    return s.tools.interpolate('n', { at: ['wght=100', 'wght=140', 'Bold'], design: true });
  };
  const s = createSession({ font: scrubFont(), glyph: 'n' });
  s.tools.edit([{ op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 100 } } }], { why: 'Test' });
  const font = structuredClone(s.font);
  const im = font.designspace.intermediates[0];
  font.glyphs.n.intermediates[im.id].width += 100;
  font.glyphs.n.intermediates[im.id].treatments = [{ id: 't1', type: 'roundCorner', target: 'n1', params: { radius: 10 } }];
  for (const l of Object.values(font.glyphs.n.layers)) l.treatments = [{ id: 't1', type: 'roundCorner', target: 'n1', params: { radius: 10 } }];
  const inline = await run(font, null);
  let ran = 0;
  const pool = createWorkerPool({ size: 1, factory: () => {
    const w = { postMessage(/** @type {any} */ msg) { ran++; const data = structuredClone(msg); setTimeout(() => w.onmessage({ data: { id: data.id, ok: true, result: handleTask(data.task) } })); }, terminate() {} };
    return w;
  } });
  const inPool = await run(font, pool);
  assert.ok(ran > 0, 'the pool did the work');
  assert.deepEqual(inline.places[0].weights, { '{100}': 1 }, 'the first place sits on the intermediate layer');
  assert.deepEqual(inPool.places, inline.places);
  pool.terminate();
});

/** One answer on the page and one through the pool's own task handler, which must agree. @param {any} font @param {string} glyph @param {any} args */
async function pageAndPool(font, glyph, args) {
  const pool = { size: 1, run: async (/** @type {any} */ task) => handleTask(structuredClone(task)) };
  const page = await createSession({ font, glyph }).tools.interpolate(glyph, args);
  const inPool = await createSession({ font, glyph, pool: /** @type {any} */ (pool) }).tools.interpolate(glyph, args);
  assert.deepEqual(inPool.places, page.places, 'the pool and the page agree');
  return page.places;
}

test('interpolate: a composite on its own intermediate layer draws its base as it is at that place, as the canvas does (#600)', async () => {
  const s = createSession({ font: scrubFont(), glyph: 'n' });
  s.tools.edit([
    { op: 'createGlyph', args: { glyph: 'nn', width: 600 } },
    { op: 'addComponent', glyph: 'nn', args: { base: 'n' } },
    { op: 'addIntermediate', args: { glyph: 'nn', master: 'Light', location: { wght: 100 } } },
  ], { why: 'Test' });
  const at = { at: ['wght=100'], design: true };
  const [base] = await pageAndPool(s.font, 'n', at), [placed] = await pageAndPool(s.font, 'nn', at);
  assert.deepEqual(placed.weights, { '{100}': 1 });
  assert.deepEqual(placed.bounds, base.bounds, 'n at 100, not the Light n');
  assert.deepEqual(placed.paths.map((/** @type {any} */ p) => p.area), base.paths.map((/** @type {any} */ p) => p.area));
  // After a rename too: the layer is told by its address, not by the glyph name it carries.
  s.tools.edit([{ op: 'renameGlyph', args: { glyph: 'nn', to: 'mm' } }], { why: 'Test' });
  assert.deepEqual((await pageAndPool(s.font, 'mm', at))[0].bounds, base.bounds);
});

test('interpolate: two layers of a glyph at one place are its own problem, and the rest of a line still draws (#600)', async () => {
  const s = createSession({ font: scrubFont(), glyph: 'n' });
  s.tools.edit([{ op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 100 } } }], { why: 'Test' });
  const font = structuredClone(s.font), [im] = font.designspace.intermediates;
  font.designspace.intermediates.push({ ...im, id: 'twin', master: font.masters[1].id });
  font.glyphs.n.intermediates.twin = { ...structuredClone(font.glyphs.n.intermediates[im.id]), masterId: font.masters[1].id };
  const [place] = await pageAndPool(font, 'n', { at: ['wght=140'], design: true });
  assert.match(place.problem, /the intermediate layers \{100\} of Light and \{100\} of Bold of n sit at the same location; move or delete one of them/);
  const [line] = await pageAndPool(font, 'n', { at: ['wght=140'], design: true, text: 'on' });
  assert.match(JSON.stringify(line), /the intermediate layers \{100\} of Light and \{100\} of Bold of n sit at the same location; move or delete one of them/);
  assert.ok(line.width > 0 || line.advance > 0, JSON.stringify(line).slice(0, 300));
  // Export never drops the layer without a word.
  await assert.rejects(compileVariable(font), /the intermediate layers .* of n sit at the same location/);
  const { axes, targets } = exportTargets(font), instance = /** @type {any} */ ({ ...targets[0], kind: 'instance', styleName: 'Mid', location: { wght: 140 } });
  assert.deepEqual(resolveExportTarget(font, instance, { axes }).problems.map((p) => [p.glyph, p.kind]), [['n', 'noModel']]);
  await assert.rejects(compileTarget(font, instance, { axes }), /^Error: Mid: a glyph cannot be drawn between the masters: the intermediate layers .* of n sit at the same location/);
});

test('interpolate: instances are looked up by id, so shared names still draw at their own places', async () => {
  const font = scrubFont();
  font.designspace.extra = ['<instances><instance stylename="Bold"><location><dimension name="Weight" uservalue="400"/></location></instance><instance stylename="Twin"><location><dimension name="Weight" uservalue="500"/></location></instance><instance stylename="Twin"><location><dimension name="Weight" uservalue="600"/></location></instance></instances>'];
  const s = createSession({ font, glyph: 'n' });
  const r = await s.tools.interpolate('n', { at: 'instances' });
  assert.deepEqual(r.places.map((p) => [p.place, p.location.wght]), [['Bold', 400], ['Twin', 500], ['Twin', 600]]);
  const all = await s.tools.interpolate('n');
  assert.deepEqual(all.places.map((p) => [p.place, p.location.wght]), [['Light', 300], ['Bold', 700], ['Bold', 400], ['Twin', 500], ['Twin', 600]]);
  // A name still works where it is unique; a master's name wins over an instance with the same name.
  assert.equal(resolveLocation(font, 'Bold').kind, 'master');
});

test('an instance coordinate with neither design nor user sits at the axis default, not at user 0 (review of #260)', async () => {
  const { instanceLocation } = await import('../src/core/designspace.js');
  const axes = [{ tag: 'wght', name: 'Weight', minimum: 100, default: 400, maximum: 900 }];
  const loc = instanceLocation({ masters: [] }, { location: { wght: {} } }, axes);
  assert.equal(loc.wght, 400);
});

/**
 * The fixture of issue #68: a linear Width axis from 25 to 100, with I 156 wide at 25 and 600
 * wide at 100, a Medium instance at 62.5 and a Wide instance placed outside the axis at 400.
 */
function widthFont() {
  const font = createSampleFont();
  font.masters[0] = { ...font.masters[0], id: 'm-cond', name: 'Condensed', location: { wdth: 25 } };
  font.masters[1] = { ...font.masters[1], id: 'm-wide', name: 'Wide', location: { wdth: 100 } };
  font.defaultMaster = 'm-cond';
  const bar = (w) => ({ id: 'p1', closed: true, points: [[40, 0], [w - 40, 0], [w - 40, 700], [40, 700]].map(([x, y], i) => ({ id: `n${i + 1}`, x, y, kind: 'node', nodeType: 'corner' })) });
  const I = (mid, w) => ({ glyph: 'I', masterId: mid, width: w, paths: [bar(w)] });
  font.glyphs = { I: { name: 'I', unicodes: [0x49], layers: { 'm-cond': I('m-cond', 156), 'm-wide': I('m-wide', 600) } } };
  font.designspace = {
    axes: [{ tag: 'wdth', name: 'Width', minimum: 25, default: 25, maximum: 100, inner: '' }],
    extra: ['<instances><instance stylename="Medium"><location><dimension name="Width" uservalue="62.5"/></location></instance><instance stylename="Too Wide"><location><dimension name="Width" uservalue="400"/></location></instance></instances>'],
  };
  return font;
}

test('interpolate (#68): advances along a linear Width axis, and a line of four at the midpoint', async () => {
  const s = createSession({ font: widthFont(), glyph: 'I' });
  const before = JSON.stringify(s.font);
  const r = await s.tools.interpolate('I', { at: ['wdth=25', 'wdth=50', 'wdth=62.5', 'wdth=75', 'wdth=100'] });
  assert.deepEqual(r.places.map((p) => p.width), [156, 304, 378, 452, 600]);
  const line = await runCommand(s, 'interpolate --text IIII wdth=62.5');
  assert.equal(line.places[0].advance, 1512);
  assert.deepEqual(line.places[0].glyphs.map((g) => g.x), [0, 378, 756, 1134]);
  assert.equal(line.shaped, false);
  // The same line at every named instance: four widths side by side, one per place.
  const each = await s.tools.interpolate(undefined, { text: 'I', at: 'instances' });
  assert.deepEqual(each.places.map((p) => [p.place, p.advance]), [['Medium', 378], ['Too Wide', 600]]);
  assert.equal(JSON.stringify(s.font), before, 'read-only');
});

test('interpolate (#68): kerning is blended at the place, and a failed glyph is named, not dropped', async () => {
  const font = widthFont();
  font.masters[0].kerning = { I: { I: -20 } };
  font.masters[1].kerning = { I: { I: -60 } };
  font.glyphs.J = { name: 'J', unicodes: [0x4a], layers: { 'm-cond': { glyph: 'J', masterId: 'm-cond', width: 200, paths: [] } } };
  const s = createSession({ font, glyph: 'I' });
  const line = await s.tools.interpolate(undefined, { text: 'IIJI', at: 'wdth=62.5' });
  const p = line.places[0];
  assert.deepEqual(p.kerning, [{ pair: 'I I', value: -40 }]);
  assert.equal(p.kerned, 378 * 3 - 40);
  assert.equal(p.advance, 378 * 3);
  assert.deepEqual(p.failed, ['J']);
  assert.ok(p.glyphs[2].problem, 'J is failed in the line');
  const raw = await runCommand(s, 'interpolate --text IIJI wdth=62.5 --no-kern');
  assert.equal(raw.places[0].kerned, raw.places[0].advance);
});

test('interpolate (#68): an instance outside its axis is flagged and drawn at the axis end', async () => {
  const font = widthFont();
  const { instances, problems } = readInstances(font);
  const wide = instances.find((i) => i.styleName === 'Too Wide');
  assert.match(wide.outside, /wdth 400 is outside the axis \(25 to 100\)/);
  assert.match(problems.join('\n'), /Too Wide sits outside its axes/);
  const r = await createSession({ font, glyph: 'I' }).tools.interpolate('I', { at: 'instances' });
  const [med, too] = r.places;
  assert.equal(med.outside, undefined);
  assert.equal(too.width, 600);
  assert.match(too.outside, /outside the axis/);
});

test('interpolate (#68, review): a mapped axis still flags a user value past its end, and a line names what it leaves out', async () => {
  const font = scrubFont(); // wght 300 to 700, mapped to design 20 to 180
  font.designspace.extra = ['<instances><instance stylename="Ultra"><location><dimension name="Weight" uservalue="950"/></location></instance><instance stylename="Regular"><location><dimension name="Weight" uservalue="400"/></location></instance></instances>'];
  const { instances, problems } = readInstances(font);
  assert.match(instances[0].outside, /wght 950 is outside the axis \(300 to 700\)/);
  assert.equal(instances[1].outside, undefined);
  assert.match(problems.join('\n'), /Ultra sits outside/);
  const s = createSession({ font, glyph: 'n' });
  const r = await s.tools.interpolate('n', { at: 'instances' });
  assert.deepEqual(r.places.map((p) => p.id), instances.map((i) => i.instanceId), 'each place carries its instance id');
  const line = await s.tools.interpolate(undefined, { text: 'nn oo', at: 'Light' });
  assert.deepEqual(line.missing, ['space']);
  assert.equal(line.places[0].glyphs.length, 4);
  assert.ok(line.places[0].bounds.xMax > line.places[0].glyphs[3].x, 'the line\'s bounds cover its ink');
  await assert.rejects(runCommand(s, 'interpolate n --text nn Light'), /drop n/);
  await assert.rejects(runCommand(s, 'interpolate --text --outline Light'), /right after --text/);
});

/** A font of the given masters and axes, for the faults (#930). @param {[string, Record<string, number>, string?][]} masters id, location, name @param {any[]} [axes] @param {any[]} [instances] */
function placed(masters, axes = [{}], instances = []) {
  return /** @type {any} */ ({
    defaultMaster: masters[0][0], glyphs: {},
    masters: masters.map(([id, location, name = id]) => ({ id, name, location })),
    designspace: { axes: axes.map((a, i) => ({ id: `axis${i + 1}`, tag: 'wght', name: 'Weight', minimum: 0, default: 0, maximum: 200, inner: '', ...a })), instances },
  });
}
const map = (/** @type {number[][]} */ ...pairs) => pairs.map(([u, d]) => `<map input="${u}" output="${d}"/>`).join('');
const L = /** @type {[string, Record<string, number>]} */ (['L', { wght: 0 }]);
const at = (/** @type {number} */ wght) => ({ wght });
/** The sentences of what is new, without the reason a pair is a fault. @param {any} a @param {any} b */
const added = (a, b) => newDesignspaceFaults(a, b).map((f) => f.text.replace(/; two masters at one location.*/, ''));

/** One font for each kind of fault, with the sentences it had before the list was built from faults. @type {Record<string, [any, string[]]>} */
const FAULTY = {
  'axis id': [placed([L], [{}, { id: 'axis1', tag: 'wdth' }]), ['two axes have the id axis1']],
  'axis tag': [placed([['L', {}]], [{ tag: 'weight' }]), ['axis tag "weight" is not 1 to 4 printable ASCII characters']],
  'axis tag twice': [placed([L], [{}, {}]), ['two axes have the tag wght']],
  'axis number': [placed([L], [{ maximum: NaN }]), ['axis wght: maximum is NaN, not a number']],
  'axis order': [placed([['L', at(50)]], [{ minimum: 100, default: 50, maximum: 20 }]), ['axis wght: minimum 100, default 50 and maximum 20 are not in order']],
  'axis map': [placed([L], [{ inner: map([0, 0], [100, 60], [200, 50]) }]), ['axis wght: the map is not increasing at user 200 (design 60 then 50), so it cannot be inverted']],
  'axis map, one user value': [placed([L], [{ inner: map([0, 0], [0, 60]) }]), ['axis wght: two map points have the user value 0']],
  'axis map, a word': [placed([L], [{ inner: '<map input="0" output="0"/><map input="100" output="x"/>' }]), ['axis wght: the map is not increasing at user 100 (design 0 then NaN), so it cannot be inverted', 'axis wght: a map value is not a number']],
  'master id': [placed([L, ['A', at(50)], ['A', at(100), 'B']]), ['two masters have the id A']],
  'master name': [placed([L, ['A', at(50), 'Bold'], ['B', at(100), 'Bold']]), ['two masters are called Bold']],
  'master place': [placed([L, ['A', at(NaN)], ['B', at(NaN)]]), ['master A: wght is NaN, not a number', 'master B: wght is NaN, not a number', 'masters A and B sit at the same location (NaN); two masters at one location cannot drive interpolation']],
  'master metric': [{ ...placed([L]), masters: [{ id: 'L', name: 'L', location: at(0), metrics: { xHeight: Infinity } }] }, ['master L: xHeight is Infinity, not a number']],
  'masters at one place': [placed([L, ['A', at(100)], ['B', at(100)], ['C', at(100)]]), ['masters A and B sit at the same location (100); two masters at one location cannot drive interpolation', 'masters A and C sit at the same location (100); two masters at one location cannot drive interpolation']],
  'default master': [{ ...placed([L]), defaultMaster: 'gone' }, ['the default master gone does not exist']],
  'axis default': [placed([['L', at(10)]]), ['the default master L sits at wght 10 (design), but the axis default is user 0 = design 0; move the master or set the axis default']],
  'instance id': [placed([L], [{}], [{ id: 'i', styleName: 'X', location: {} }, { id: 'i', styleName: 'Y', location: {} }]), ['two instances have the id i']],
  'instance link': [placed([L], [{}], [{ id: 'i', styleName: 'X', linkedMaster: 'gone' }]), ['instance X follows master gone, which does not exist']],
  'instance place': [placed([L], [{}], [{ id: 'i', styleName: 'X', location: { wght: { user: NaN }, HGHT: {} } }]), ['instance X: wght is not a number', 'instance X sits on HGHT, which is not an axis', 'instance X: HGHT is not a number']],
};

test('designspaceFaults: the sentences and their order are as they were, and a font compared with itself has nothing new (#930)', () => {
  const fine = placed([L, ['A', at(100)]]);
  assert.deepEqual([designspaceProblems(fine), designspaceFaults(fine), newDesignspaceFaults(FAULTY['master name'][0], fine)], [[], [], []]);
  for (const [kind, [font, sentences]] of Object.entries(FAULTY)) {
    assert.deepEqual(designspaceProblems(font), sentences, kind);
    assert.ok(designspaceFaults(font).length >= sentences.length, kind);
    // A repeated id counts every time, as a step by id reaches both records.
    const again = newDesignspaceFaults(font, structuredClone(font));
    assert.deepEqual(again, / id$/.test(kind) ? designspaceFaults(font) : [], kind);
    // On a font without the fault, all of it is new.
    assert.equal(newDesignspaceFaults(fine, font).length > 0, true, kind);
  }
});

test('newDesignspaceFaults: a rename, a retag, another axis and a mend make nothing new (#930)', () => {
  const twins = placed([L, ['A', at(100)], ['B', at(100)], ['C', at(100)]]);
  const rename = { ...twins, masters: twins.masters.map((/** @type {any} */ m) => (m.id === 'B' ? { ...m, name: 'Heavy' } : m)) };
  const retag = placed([['L', { HGHT: 0 }], ...['A', 'B', 'C'].map((id) => /** @type {any} */ ([id, { HGHT: 100 }]))], [{ tag: 'HGHT' }]);
  const wider = placed([['L', { wght: 0, wdth: 5 }], ...['A', 'B', 'C'].map((id) => /** @type {any} */ ([id, { wght: 100, wdth: 5 }]))], [{}, { tag: 'wdth', default: 5 }]);
  for (const after of [rename, retag, wider]) assert.deepEqual(added(twins, after), []);
  // Without A, B and C are the pair that is listed; they met before.
  assert.deepEqual(added(twins, placed([L, ['B', at(100)], ['C', at(100)]])), []);
  // Out of order below and in order above: the maximum changes, the fault does not.
  const order = (/** @type {number} */ maximum) => placed([['L', at(50)]], [{ minimum: 100, default: 50, maximum }]);
  assert.deepEqual(added(order(200), order(300)), []);
  assert.equal(added(order(200), order(20)).length, 1, 'the maximum is below the default now');
  assert.deepEqual(added(order(200), placed([['L', { HGHT: 50 }]], [{ tag: 'HGHT', minimum: 100, default: 50 }])), [], 'the axis is the same one after a retag');
  // The other points of a map may change round the pair that goes back.
  assert.deepEqual(added(FAULTY['axis map'][0], placed([L], [{ inner: map([0, 0], [100, 60], [200, 50], [300, 400]) }])), []);
  // Of three called Bold, one gets another name.
  const names = (/** @type {string[]} */ ...n) => placed([L, ...n.map((name, i) => /** @type {any} */ ([`m${i}`, at(50 + i), name]))]);
  assert.deepEqual(added(names('Bold', 'Bold', 'Bold'), names('Bold', 'Bold', 'Black')), []);
  // Two axes no file describes are numbered by place: without W, wdth is axis1 as wght was.
  const bare = (/** @type {[string, any][]} */ ms) => ({ ...placed(ms), designspace: undefined });
  const wide = /** @type {[string, any][]} */ ([['A', { wdth: 100 }], ['B', { wdth: 100 }]]);
  assert.deepEqual(added(bare([['L', {}], ['W', { wght: 0 }], ['C', { wdth: 5 }], ...wide]), bare([['L', {}], ['C', { wdth: 5 }], ...wide])), []);
});

test('newDesignspaceFaults: a joint move, one more of a name, another bad value and a master that joins a pair are new (#930)', () => {
  const pair = (/** @type {any} */ a, /** @type {any} */ b, /** @type {any[]} */ axes = [{}]) => placed([L, ['A', a], ['B', b]], axes);
  assert.deepEqual(added(pair(at(100), at(100)), pair(at(150), at(150))), ['masters A and B sit at the same location (150)']);
  // A coordinate that is left out is the axis's default: writing it out moves nothing, and neither does another default.
  const off = (/** @type {number} */ d) => [{ default: d }];
  assert.deepEqual(added(placed([['A', {}], ['B', at(0)]]), placed([['A', at(0)], ['B', at(0)]])), []);
  assert.deepEqual(added(placed([['A', {}], ['B', {}]], off(0)), placed([['A', {}], ['B', {}]], off(50))), []);
  assert.equal(added(placed([['A', {}], ['B', at(0)]], off(0)), placed([['A', at(50)], ['B', at(50)]], off(50))).length, 1, 'written out somewhere else');
  // C joins A and B: both pairs with it are named, and theirs is not.
  const three = (/** @type {number} */ c) => placed([L, ['A', at(100)], ['B', at(100)], ['C', at(c)]]);
  assert.deepEqual(added(three(50), three(100)), ['masters A and C sit at the same location (100)', 'masters B and C sit at the same location (100)']);
  // Each name is counted apart: a second Bold does not take the place of a Medium that went.
  const names = (/** @type {string[]} */ ...n) => placed([L, ...n.map((name, i) => /** @type {any} */ ([`m${i}`, at(50 + i), name]))]);
  assert.deepEqual(added(names('Medium', 'Medium', 'Bold'), names('Medium', 'Bold', 'Bold')), ['two masters are called Bold']);
  assert.deepEqual(added(names('Bold', 'Bold', 'Black'), names('Bold', 'Bold', 'Bold')), ['two masters are called Bold']);
  assert.deepEqual(added(placed([L], [{ maximum: NaN }]), placed([L], [{ maximum: Infinity }])), ['axis wght: maximum is Infinity, not a number']);
  assert.deepEqual(added(placed([['L', at(10)]]), placed([['L', at(20)]])).length, 1);
});

test('newDesignspaceFaults: a repeated id counts every fault while it is there, and its mend leaves the rest compared as any other (#930)', () => {
  const twice = placed([L, ['A', at(50)], ['A', at(100), 'B'], ['C', at(100)]]);
  assert.deepEqual(added(twice, twice), ['two masters have the id A', 'masters B and C sit at the same location (100)']);
  const mended = placed([L, ['A', at(100), 'B'], ['C', at(100)]]);
  assert.deepEqual(added(twice, mended), []);
  assert.deepEqual(added(twice, { ...mended, designspace: { ...mended.designspace, axes: [{ ...mended.designspace.axes[0], maximum: NaN }] } }), ['axis wght: maximum is NaN, not a number']);
});

test('newDesignspaceFaults: every kind is counted, and an instance\'s coordinate is known by its tag, with an axis or without (#930)', () => {
  const points = (/** @type {number} */ n) => placed([L], [{ inner: map(...Array.from({ length: n }, () => [0, 0])) }]);
  assert.deepEqual(added(points(2), points(3)), ['axis wght: two map points have the user value 0'], 'a third point at one place');
  assert.deepEqual(added(points(3), points(2)), []);
  const X = (/** @type {any} */ location, /** @type {any[]} */ axes = [{}]) => placed([['L', {}]], axes, [{ id: 'i', styleName: 'X', location }]);
  const stray = { opsz: { user: NaN } }, both = [{}, { tag: 'opsz' }];
  assert.deepEqual(added(X(stray), X(stray, both)), [], 'the axis is added');
  assert.deepEqual(added(X(stray, both), X(stray)), ['instance X sits on opsz, which is not an axis'], 'and taken away');
  assert.deepEqual(added(X({ wght: { user: NaN } }), X({ HGHT: { user: NaN } }, [{ tag: 'HGHT' }])), [], 'a retag');
  assert.deepEqual(added(X(stray), X(stray, [{ tag: 'opsz' }])), [], 'an axis retagged onto the stray tag');
  assert.deepEqual(added(X({ wght: { user: NaN } }, both), X(stray, both)), ['instance X: opsz is not a number'], 'another axis is another fault');
  assert.deepEqual(added(X(stray, both), X({ ...stray, wght: { user: NaN } }, both)), ['instance X: wght is not a number']);
});
