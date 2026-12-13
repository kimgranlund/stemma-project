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
