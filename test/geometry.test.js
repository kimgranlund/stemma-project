import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as g from '../src/core/geometry.js';

const C = [{ x: 0, y: 0 }, { x: 0, y: 100 }, { x: 100, y: 100 }, { x: 100, y: 0 }];

test('cubicAt hits end points and the symmetric middle', () => {
  assert.deepEqual(g.cubicAt(C, 0), { x: 0, y: 0 });
  assert.deepEqual(g.cubicAt(C, 1), { x: 100, y: 0 });
  const m = g.cubicAt(C, 0.5);
  assert.equal(m.x, 50);
  assert.equal(m.y, 75);
});

test('splitCubic halves meet at the split point', () => {
  const [a, b] = g.splitCubic(C, 0.3);
  assert.deepEqual(a[3], b[0]);
  assert.ok(g.dist(a[3], g.cubicAt(C, 0.3)) < 1e-9);
});

test('cubicLength of a straight cubic equals its chord', () => {
  const line = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }, { x: 30, y: 0 }];
  assert.ok(Math.abs(g.cubicLength(line) - 30) < 1e-6);
});

test('arc-length midpoint differs from t 0.5 on an uneven curve', () => {
  const c = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }, { x: 100, y: 0 }];
  const t = g.cubicTAtArc(c, 0.5);
  assert.ok(Math.abs(g.cubicAt(c, t).x - 50) < 0.01);
  assert.notEqual(Math.round(t * 100), 50);
});

test('extrema of an arch are at its top', () => {
  assert.deepEqual(g.cubicExtrema(C, 'y').map((t) => Math.round(t * 100) / 100), [0.5]);
});

test('signedTurn is positive for a left turn', () => {
  assert.equal(g.signedTurn({ x: 1, y: 0 }, { x: 0, y: 1 }), 90);
  assert.equal(g.signedTurn({ x: 1, y: 0 }, { x: 0, y: -1 }), -90);
});

test('fitTwoCubics recovers a split curve exactly', () => {
  const [a, b] = g.splitCubic(C, 0.37);
  const fit = g.fitTwoCubics(a, b);
  for (let k = 0; k < 4; k++) assert.ok(g.dist(fit[k], C[k]) < 0.01, `point ${k}`);
});

test('polygonArea is positive counterclockwise', () => {
  assert.equal(g.polygonArea([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]), 100);
});
