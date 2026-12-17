import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registry } from '../src/kernel/index.js';
import { createRegistry, OperationError } from '../src/core/registry.js';
import { pipe, withConstraint, forAllMasters, runOnGlyph } from '../src/core/compose.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { squareLayer, pt } from './helpers.js';

test('the registry holds the 22 spec operations plus extras, each with schema and effects', () => {
  const spec = ['insertNode', 'insertNodeAtExtremum', 'deleteNodes', 'openPathAtNode', 'splitPath', 'connectEnds', 'closePath', 'setStartNode', 'reversePath',
    'correctDirection', 'addExtremes', 'tidyPaths', 'setNodeType', 'lineToCurve', 'curveToLine', 'deleteHandles', 'addHandle', 'addPath', 'deletePath', 'transformPoints',
    'moveNodes', 'moveHandle', 'nudgeNodes', 'reshapeSegment', 'alignPoints', 'balanceHandles'];
  for (const name of spec) {
    assert.ok(registry.has(name), name);
    const d = registry.describe(name);
    assert.equal(d.args.type, 'object');
    assert.ok('structural' in d.effects);
  }
});

test('operations never mutate their input and return an undo record', () => {
  const layer = squareLayer();
  const frozen = JSON.stringify(layer);
  const r = registry.apply(layer, { op: 'moveNodes', args: { ids: ['n2'], dx: 5, dy: 0 } });
  assert.equal(JSON.stringify(layer), frozen);
  assert.equal(pt(r.layer, 'n2').x, 5);
  assert.equal(r.undo.before, layer);
});

test('bad arguments throw an error that names the argument and shows an example', () => {
  assert.throws(() => registry.apply(squareLayer(), { op: 'moveNodes', args: { ids: ['n2'], dx: 'far' } }), (err) => {
    assert.ok(err instanceof OperationError);
    assert.match(err.message, /args\.dx must be number/);
    assert.match(err.message, /args\.dy is required/);
    assert.match(err.message, /Example/);
    return true;
  });
  assert.throws(() => registry.apply(squareLayer(), { op: 'moveNode', args: {} }), /did you mean moveNodes/);
});

test('pipe runs steps as one with a single undo record', () => {
  const layer = squareLayer();
  const r = pipe(registry)(layer, [
    { op: 'moveNodes', args: { ids: ['n2'], dx: 10, dy: 0 } },
    { op: 'moveNodes', args: { ids: ['n2'], dx: 0, dy: 10 } },
  ]);
  assert.deepEqual([pt(r.layer, 'n2').x, pt(r.layer, 'n2').y], [10, 10]);
  assert.equal(r.undo.before, layer);
});

test('withConstraint is a modifier key: fixed extra arguments', () => {
  const moveAlone = withConstraint(registry.get('moveNodes').fn, { keepHandles: false });
  const r = moveAlone(squareLayer(), { ids: ['n3'], dx: 1, dy: 1 });
  assert.equal(r.undo.args.keepHandles, false);
});

test('forAllMasters lifts a layer op and keeps masters compatible', () => {
  const font = createSampleFont();
  const r = forAllMasters(registry, 'insertNode')(font.glyphs.n, { segment: 's7', at: { arc: 0.5 } }, { primary: 'm-light' });
  const counts = Object.values(r.glyph.layers).map((l) => l.paths[0].points.length);
  assert.deepEqual(counts, [23, 23]);
  assert.equal(r.warnings.filter((w) => w.code === 'incompatible').length, 0);
  // The same new id in both masters, at the same t.
  const ids = Object.values(r.glyph.layers).map((l) => l.paths[0].points.map((p) => p.id).join());
  assert.equal(ids[0], ids[1]);
  assert.equal(r.info['m-light'].t, r.info['m-bold'].t);
});

// #483: resolveArgs sees every layer the step runs on, keyed by layer target, and each run knows its own target,
// so an op can plan across masters once and every layer take its part.
test('resolveArgs gets every layer the step runs on, by target, and run gets its own target with or without env (#483)', () => {
  const r = createRegistry();
  /** @type {{ resolved: string[][], ran: string[] }} */
  const seen = { resolved: [], ran: [] };
  r.define({
    name: 'probeLayers', namespace: 'test', summary: 'Records the layers it was given.', effects: { structural: true }, masters: 'all',
    args: { type: 'object', properties: {}, additionalProperties: true },
    resolveArgs(_layer, args, _env, layers) { seen.resolved.push(Object.keys(layers ?? {})); return args; },
    run(_layer, _args, ctx) { seen.ran.push(ctx.env.target); return {}; },
  });
  const layer = (/** @type {string} */ masterId, /** @type {any} */ extra = {}) => ({ glyph: 'x', masterId, paths: [], anchors: [], components: [], width: 500, ...extra });
  const glyph = /** @type {any} */ ({
    name: 'x', unicodes: [],
    layers: { L: layer('L'), B: layer('B') },
    smartLayers: { L: [layer('L', { smartId: 'wide' })] },
    intermediates: { i1: layer('L') },
  });
  forAllMasters(r, 'probeLayers')(glyph, {});
  assert.deepEqual(seen.resolved, [['L', 'B', 'L~wide', 'L~i1']]);
  assert.deepEqual(seen.ran, ['L', 'B', 'L~wide', 'L~i1'], 'every layer knows its target, also with no env');
  seen.resolved = []; seen.ran = [];
  forAllMasters(r, 'probeLayers')(glyph, {}, { masters: ['B'] });
  assert.deepEqual(seen.resolved, [['B']], 'a step that names masters sees only those');
  assert.deepEqual(seen.ran, ['B']);
  seen.ran = [];
  forAllMasters(r, 'probeLayers')(glyph, {}, { env: { font: null } });
  assert.deepEqual(seen.ran, ['L', 'B', 'L~wide', 'L~i1']);
});

// Fable's notes on PR 508: a second smart layer writes back at its own index, a geometry op skips smart layers, and a
// subset of three masters sees only those.
test('stepTargets: smart layers by index, geometry ops without smart layers, a subset of masters (#483)', () => {
  const r = createRegistry();
  /** @type {string[][]} */
  const resolved = [];
  // Each layer's width is set to its target's place here, so a write-back to the wrong layer shows.
  const widths = ['L', 'R', 'B', 'L~wide', 'L~tall', 'L~i1'];
  for (const structural of [true, false]) {
    r.define({
      name: structural ? 'tagStructural' : 'tagGeometry', namespace: 'test', summary: 'Tags each layer with its target.', effects: { structural }, masters: 'all',
      args: { type: 'object', properties: {}, additionalProperties: true },
      resolveArgs(_layer, args, _env, layers) { resolved.push(Object.keys(layers ?? {})); return args; },
      run(layer, _args, ctx) { layer.width = widths.indexOf(ctx.env.target); return {}; },
    });
  }
  const layer = (/** @type {string} */ masterId, /** @type {any} */ extra = {}) => ({ glyph: 'x', masterId, paths: [], anchors: [], components: [], width: 500, ...extra });
  const glyph = /** @type {any} */ ({
    name: 'x', unicodes: [],
    layers: { L: layer('L'), R: layer('R'), B: layer('B') },
    smartLayers: { L: [layer('L', { smartId: 'wide' }), layer('L', { smartId: 'tall' })] },
    intermediates: { i1: layer('L') },
  });
  const s = forAllMasters(r, 'tagStructural')(glyph, {});
  assert.deepEqual(resolved.pop(), ['L', 'R', 'B', 'L~wide', 'L~tall', 'L~i1']);
  assert.deepEqual(s.glyph.smartLayers.L.map((/** @type {any} */ l) => l.width), [3, 4], 'each smart layer is written back at its own index');
  assert.deepEqual([s.glyph.layers.B.width, s.glyph.intermediates.i1.width], [2, 5]);
  assert.deepEqual(Object.keys(s.info), ['L', 'R', 'B', 'L~i1']);
  const g = forAllMasters(r, 'tagGeometry')(glyph, {});
  assert.deepEqual(resolved.pop(), ['L', 'R', 'B', 'L~i1'], 'a geometry op does not run in smart layers');
  assert.equal(g.glyph.smartLayers, glyph.smartLayers);
  forAllMasters(r, 'tagStructural')(glyph, {}, { masters: ['L', 'B'] });
  assert.deepEqual(resolved.pop(), ['L', 'B'], 'a subset sees only its masters, and no smart or intermediate layer');
});

test('structural edits default to all masters, geometry edits stay local', () => {
  const font = createSampleFont();
  const g = font.glyphs.v;
  const moved = runOnGlyph(registry, g, 'm-light', { op: 'moveNodes', args: { ids: ['n2'], dx: 5, dy: 0 } });
  assert.equal(moved.glyph.layers['m-bold'], g.layers['m-bold']);
  const typed = runOnGlyph(registry, g, 'm-light', { op: 'lineToCurve', args: { segment: 's3' } });
  assert.equal(typed.glyph.layers['m-bold'].paths[0].points.length, 9);
  const local = runOnGlyph(registry, g, 'm-light', { op: 'lineToCurve', args: { segment: 's3' } }, { allMasters: false });
  assert.ok(local.warnings.some((w) => w.code === 'incompatible'));
});

test('a fresh registry rejects duplicate definitions', () => {
  const r = createRegistry();
  r.define({ name: 'x', run() {} });
  assert.throws(() => r.define({ name: 'x', run() {} }), /already defined/);
});

test('an old op name still works for one release, with its old argument names, and says what it is called now', () => {
  const layer = squareLayer();
  const now = registry.apply(layer, { op: 'nudgeNodes', args: { ids: ['n2'], dx: 1, dy: 0 } });
  const old = registry.apply(layer, { op: 'nudge', args: { ids: ['n2'], dx: 1, dy: 0 } });
  assert.deepEqual(old.layer, now.layer);
  assert.equal(now.warnings.some((w) => w.code === 'renamed'), false);
  const w = old.warnings.find((x) => x.code === 'renamed');
  assert.match(w.message, /nudge is now nudgeNodes/);
  const r = registry.renamed({ op: 'pullOut', args: { nodeId: 'n2', side: 'out', x: 30, y: -20 } });
  assert.deepEqual(r.step, { op: 'addHandle', args: { id: 'n2', side: 'out', x: 30, y: -20 } });
  assert.match(r.warning.message, /pullOut is now addHandle \(nodeId is now id\)/);
  assert.equal(registry.canonical('removeComponent'), 'deleteComponent');
  assert.equal(registry.renamed({ op: 'moveNodes', args: {} }), null);
});

test('every op that adds, inserts, creates or attaches names a registered inverse', () => {
  for (const o of registry.list()) {
    if (!/^(add|insert|create|attach)[A-Z]/.test(o.name)) continue;
    assert.ok(o.inverse && registry.names().includes(o.inverse), `${o.name} -> ${o.inverse}`);
    assert.equal(registry.describe(o.name).inverse, o.inverse);
  }
});

test('an alias cannot take a name another op already has', () => {
  const r = createRegistry();
  r.define({ name: 'moveThing', run() {} });
  assert.throws(() => r.define({ name: 'shiftThing', aliases: ['moveThing'], run() {} }), /already taken/);
});
