import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registry } from '../src/ops/index.js';
import { createRegistry, OperationError } from '../src/core/registry.js';
import { pipe, withConstraint, forAllMasters, runOnGlyph } from '../src/core/compose.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { squareLayer, pt } from './helpers.js';

test('the registry holds the 22 spec operations plus extras, each with schema and effects', () => {
  const spec = ['insertNode', 'insertNodeAtExtremum', 'deleteNodes', 'breakAt', 'split', 'connectEnds', 'closePath', 'setStartNode', 'reversePath',
    'correctDirection', 'addExtremes', 'tidy', 'setNodeType', 'lineToCurve', 'curveToLine', 'retract', 'pullOut', 'addPath', 'deletePath', 'transform',
    'moveNodes', 'moveHandle', 'nudge', 'reshapeSegment', 'alignPoints', 'balanceHandles'];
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
