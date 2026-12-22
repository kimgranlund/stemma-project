// The glyph cells smoke's verdict on a font read (scripts/smoke-frames.cjs): one slow moment of the machine passes, a page
// that blocks on every read fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import frames from '../scripts/smoke-frames.cjs';

const { readProblems, readsVerdict } = frames;

/** A read of `ms` with a frame each 16 ms, but none for `stall` ms from its middle on, seen as a long task if `task`. */
function read({ ms = 320, stall = 0, task = false } = {}) {
  const at = 1000 + ms / 2, times = [];
  for (let t = 1000; t <= 1000 + ms; t += 16) if (t <= at || t >= at + stall) times.push(t);
  return { change: 1000, loadFont: 1000 + ms, frames: times, tasks: task ? [{ start: at, end: at + stall }] : [] };
}

test('a page that draws passes on its first read', () => {
  assert.deepEqual(readProblems(read()), []);
  assert.equal(readsVerdict([read()]).ok, true);
});

test('one read with a gap of 100 ms passes when the second has none', () => {
  const slow = read({ stall: 100 });
  assert.match(readProblems(slow).join(), /1 frame gaps over 50 ms/);
  assert.equal(readsVerdict([slow, read()]).ok, true);
  assert.equal(readsVerdict([read({ stall: 100, task: true }), read()]).ok, true);
});

test('a page that blocks for 100 ms on every read fails, by its gaps or by its long tasks', () => {
  assert.equal(readsVerdict([read({ stall: 100 }), read({ stall: 100 })]).ok, false);
  const task = { ...read(), tasks: [{ start: 1100, end: 1200 }] };
  assert.equal(readsVerdict([task, task]).ok, false);
});

test('a second read clears the first only when it could have shown the fault', () => {
  const slow = read({ stall: 100 });
  assert.equal(readsVerdict([slow, read({ ms: 90 })]).ok, false);
  assert.equal(readsVerdict([slow, { change: null, loadFont: null, frames: [], tasks: [] }]).ok, false);
  // A first read that is short and clean still passes, and says that it proves less.
  assert.match(readsVerdict([read({ ms: 90 })]).says, /too short to prove/);
});
