import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hitTest, pointsInRect, activeHandles } from '../src/canvas/hittest.js';
import { createView } from '../src/canvas/view.js';
import { pathToD } from '../src/core/svgpath.js';
import { ovalLayer, squareLayer } from './helpers.js';

test('hit priority: node before handle before segment', () => {
  const L = ovalLayer();
  assert.equal(hitTest(L, { x: 501, y: 251 }, { r: 6, rs: 4 }).id, 'n5');
  assert.equal(hitTest(L, { x: 500, y: 102 }, { r: 6, rs: 4 }).kind, 'handle');
  const seg = hitTest(L, { x: 163, y: 432 }, { r: 6, rs: 4 }); // near the curve n8 -> n11
  assert.equal(seg.kind, 'segment');
  assert.equal(seg.id, 's11');
  assert.equal(hitTest(L, { x: 300, y: 250 }, { r: 6, rs: 4 }), null);
});

test('a node is a 24 px pointer target in open space, never over a nearer curve', () => {
  const L = ovalLayer();
  // 10 units right of n5, off the curve: out of the drawn radius, inside the 12 unit reach (half of --target).
  assert.equal(hitTest(L, { x: 511, y: 251 }, { r: 6, rs: 4 }), null);
  assert.equal(hitTest(L, { x: 511, y: 251 }, { r: 6, rs: 4, reach: 12 })?.id, 'n5');
  // On the curve near a node the segment still wins, so Option-drag on a curve keeps working.
  assert.equal(hitTest(L, { x: 163, y: 432 }, { r: 6, rs: 4, reach: 12 })?.kind, 'segment');
});

test('inside the pointer reach the nearest point wins, whatever its kind', () => {
  const L = { paths: [{ id: 'p1', closed: false, points: [
    { id: 'n1', x: 0, y: 0, kind: 'node', nodeType: 'corner' }, { id: 'h1', x: 16, y: 0, kind: 'handle' },
    { id: 'h2', x: 100, y: 84, kind: 'handle' }, { id: 'n2', x: 100, y: 100, kind: 'node', nodeType: 'corner' }] }] };
  // 8.5 units from h1 and 11.7 from n1: both outside r, both inside the reach; the nearer handle is the target.
  assert.equal(hitTest(L, { x: 10, y: -6 }, { r: 6, rs: 4, reach: 12 })?.id, 'h1');
});

test('handles of unselected nodes outside the focused path cannot be hit', () => {
  const L = ovalLayer();
  L.paths.push({ id: 'p99', closed: true, points: [{ id: 'n90', x: 1000, y: 0, kind: 'node', nodeType: 'corner' }, { id: 'n91', x: 1100, y: 0, kind: 'node', nodeType: 'corner' }, { id: 'n92', x: 1100, y: 100, kind: 'node', nodeType: 'corner' }] });
  const act = activeHandles(L, new Set(['n90']));
  assert.equal(act.size, 0);
  assert.notEqual(hitTest(L, { x: 500, y: 100 }, { r: 6, rs: 4, selection: new Set(['n90']) })?.kind, 'handle');
});

test('marquee selects points inside; Option-marquee nodes only', () => {
  const L = ovalLayer();
  assert.deepEqual(pointsInRect(L, { x: 450, y: 50 }, { x: 550, y: 450 }).sort(), ['h4', 'h6', 'n5']);
  assert.deepEqual(pointsInRect(L, { x: 450, y: 50 }, { x: 550, y: 450 }, { onlyNodes: true }), ['n5']);
});

test('the view maps font units (y up) to screen (y down) and back', () => {
  const v = createView({ zoom: 0.5, tx: 100, ty: 600 });
  assert.deepEqual(v.toScreen(200, 100), { x: 200, y: 550 });
  assert.deepEqual(v.toModel(200, 550), { x: 200, y: 100 });
  v.zoomAt(2, 200, 550);
  assert.deepEqual(v.toScreen(200, 100), { x: 200, y: 550 });
  assert.equal(v.matrix, 'matrix(1, 0, 0, -1, 0, 650)');
});

test('path data: M at the start node, L for lines, C for curves, Z when closed', () => {
  assert.equal(pathToD(squareLayer().paths[0]), 'M0 0L100 0L100 100L0 100Z');
  assert.match(pathToD(ovalLayer().paths[0]), /^M300 0C400 0 500 100 500 250C.*C100 100 200 0 300 0Z$/);
});
