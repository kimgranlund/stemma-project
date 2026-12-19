// Comparing rings from every start at once (src/core/correlate.js) against trying each start in turn (#525).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { costFromEveryStart, matchesFromEveryStart } from '../src/core/correlate.js';

/** Seeded numbers in [0, 1). @param {number} s */
const seeded = (s) => () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;

test('costFromEveryStart gives each start the summed squares that trying it would, for any length', () => {
  const r = seeded(5);
  const ring = (n) => ({ x: Float64Array.from({ length: n }, () => r() * 4 - 2), y: Float64Array.from({ length: n }, () => r() * 4 - 2) });
  for (const n of [1, 2, 3, 7, 8, 9, 31, 100]) {
    const a = ring(n), rings = [ring(n), ring(n)];
    costFromEveryStart(a, rings[0], rings[1]).forEach((cost, j) => {
      assert.equal(cost.length, n);
      cost.forEach((c, k) => {
        const tried = a.x.reduce((s, x, i) => { const at = (i + k) % n; return s + (x - rings[j].x[at]) ** 2 + (a.y[i] - rings[j].y[at]) ** 2; }, 0);
        assert.ok(Math.abs(c - tried) < 1e-9, `${n} points, ring ${j}, start ${k}: ${c} for ${tried}`);
      });
    });
  }
});

test('matchesFromEveryStart finds every start a ring reads the same from, repeats included', () => {
  assert.deepEqual(matchesFromEveryStart([1], [1]), [true]);
  assert.deepEqual(matchesFromEveryStart([1, 2], [2, 2]), [false, false]);
  const r = seeded(9);
  let found = 0;
  for (let t = 0; t < 400; t++) {
    const n = 1 + Math.floor(r() * 12), a = Array.from({ length: n }, (_, i) => (t % 2 ? i % 3 : Math.floor(r() * 2)));
    const turn = Math.floor(r() * n), b = a.map((_, i) => a[(i + turn) % n]);
    const want = b.map((_, k) => a.every((x, i) => x === b[(i + k) % n]));
    found += want.filter(Boolean).length;
    assert.deepEqual(matchesFromEveryStart(a, b), want, `${a} in ${b}`);
  }
  assert.ok(found > 400, 'some rings read the same from several starts');
});
