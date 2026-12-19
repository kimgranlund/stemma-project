// The tests a trimmed stroke plan must pass (src/core/trimHolds.js). Strokes they refuse are in test/stroke.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mostWrong } from '../src/core/trimHolds.js';

/** A seeded random number from a to b (mulberry32). @param {number} a */
function seeded(a) {
  return (lo, hi) => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return lo + (hi - lo) * (((t ^ (t >>> 14)) >>> 0) / 4294967296); };
}

test('mostWrong finds the same worst cell as measuring every one (#543)', () => {
  // Cells on the unit grid in a few clumps, as two outlines that differ in a few places leave them, each measured by one of
  // the two distances trimsHold uses: to the ink (discs, 0 inside) and to an outline's edges. mostWrong measures a block by
  // its middle plus how far a cell can lie from it; without that margin, or with half of it, it skips the worst block.
  for (let seed = 1; seed <= 300; seed++) {
    const r = seeded(seed);
    const discs = Array.from({ length: 1 + Math.floor(r(0, 12)) }, () => ({ x: r(0, 400), y: r(0, 400), h: r(5, 80) }));
    const edges = Array.from({ length: 1 + Math.floor(r(0, 12)) }, () => [{ x: r(0, 400), y: r(0, 400) }, { x: r(0, 400), y: r(0, 400) }]);
    const toInk = (q) => Math.max(0, Math.min(...discs.map((d) => Math.hypot(q.x - d.x, q.y - d.y) - d.h)));
    const toEdges = (q) => Math.min(...edges.map(([a, b]) => {
      const vx = b.x - a.x, vy = b.y - a.y, t = Math.max(0, Math.min(1, ((q.x - a.x) * vx + (q.y - a.y) * vy) / (vx * vx + vy * vy)));
      return Math.hypot(q.x - a.x - vx * t, q.y - a.y - vy * t);
    }));
    const fs = [toInk, toEdges], cells = [];
    for (let clump = 1 + Math.floor(r(0, 5)); clump > 0; clump--) {
      const x0 = Math.floor(r(-50, 400)) + 0.41, y0 = Math.floor(r(-50, 400)) + 0.37, w = r(1, 32), h = r(1, 32), by = r(0, 1) < 0.5 ? 0 : 1;
      for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) cells.push({ q: { x: x0 + x, y: y0 + y }, by });
    }
    const plain = Math.max(...cells.map(({ q, by }) => fs[by](q)));
    assert.ok(Math.abs(mostWrong(cells, fs) - plain) < 1e-9, `seed ${seed}: ${mostWrong(cells, fs)} against ${plain}, ${cells.length} cells`);
  }
  assert.equal(mostWrong([], []), 0);
});
