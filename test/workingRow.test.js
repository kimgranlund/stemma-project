// The chat's working row: it shows at once, says what is known, counts the time and goes with the turn (#1092).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkingRow, workingPhase, workingTime } from '../src/agent/workingRow.js';

function stand({ scrollTop = 900 } = {}) {
  const words = { textContent: '' }, time = { textContent: '' }, stopper = new AbortController();
  const row = { hidden: true, querySelector: (/** @type {string} */ s) => (s.includes('words') ? words : time) };
  // The row takes 20 px from the feed while it shows.
  const log = { scrollHeight: 1000, scrollTop, get clientHeight() { return row.hidden ? 100 : 80; } };
  let at = 0, tick = /** @type {(() => void) | null} */ (null);
  const working = createWorkingRow(/** @type {any} */ ({ row, log, signal: stopper.signal, now: () => at, every: (/** @type {() => void} */ run) => { tick = run; return 0; }, clear: () => { tick = null; } }));
  return { row, log, words, time, working, stopper, ticking: () => tick !== null, wait: (/** @type {number} */ ms) => { at += ms; tick?.(); } };
}

test('the row shows on sending, follows the turn and goes when it ends', () => {
  const s = stand();
  s.working.start();
  assert.deepEqual([s.row.hidden, s.words.textContent, s.time.textContent], [false, 'Sent, waiting for the agent', '']);
  s.wait(4900);
  assert.equal(s.time.textContent, '', 'a short wait has no clock');
  s.wait(200);
  assert.deepEqual([s.words.textContent, s.time.textContent], ['Sent, waiting for the agent', '5 s'], 'waiting is all that is known until the first event');
  for (const [ev, says] of [[{ type: 'step', label: 'x' }, 'Working'], [{ type: 'delta', text: 'x' }, 'Replying'], [{ type: 'tool' }, 'Working'], [{ type: 'step', status: 'failed' }, 'Trying again'], [{ type: 'usage' }, 'Working']]) {
    s.working.event(/** @type {any} */ (ev));
    assert.equal(s.words.textContent, says);
  }
  s.working.stop();
  assert.deepEqual([s.row.hidden, s.ticking()], [true, false]);
  s.working.event({ type: 'delta' });
  assert.equal(s.row.hidden, true, 'a late event does not bring it back');
  s.working.start();
  assert.deepEqual([s.words.textContent, s.time.textContent], ['Sent, waiting for the agent', ''], 'the next turn starts its own clock');
});

test('a reply that goes quiet is work again, and one that goes on is not', () => {
  const s = stand();
  s.working.start();
  for (let i = 0; i < 4; i++) { s.working.event({ type: 'delta' }); s.wait(1000); assert.equal(s.words.textContent, 'Replying'); }
  s.wait(600);
  assert.equal(s.words.textContent, 'Working');
});

test('a feed at its end stays there when the row comes and goes, and one scrolled up does not move', () => {
  const end = stand({ scrollTop: 900 });
  end.working.start();
  assert.equal(end.log.scrollTop, 1000, 'set to the end; a browser caps it');
  for (const scrollTop of [300, 850]) {
    const up = stand({ scrollTop });
    up.working.start(); up.working.stop();
    assert.equal(up.log.scrollTop, scrollTop);
  }
});

test('a chat that is taken down ends its row, and a page without one still chats', () => {
  const s = stand();
  s.working.start(); s.stopper.abort();
  assert.deepEqual([s.row.hidden, s.ticking()], [true, false]);
  s.working.start();
  assert.deepEqual([s.row.hidden, s.ticking()], [true, false]);
  const none = createWorkingRow(/** @type {any} */ ({ row: null, log: {}, every: () => 0, clear() {} }));
  none.start(); none.event({ type: 'delta' }); none.stop();
});

test('time and phases', () => {
  assert.deepEqual([0, 4999, 5000, 59999, 60000, 125000].map(workingTime), ['', '', '5 s', '59 s', '1 min 0 s', '2 min 5 s']);
  assert.equal(workingPhase({ type: 'step', skill: 'ink-traps' }), null, 'a skill opened by the message is no sign from the model');
  assert.equal(workingPhase({ type: 'complete' }), null);
  assert.equal(workingPhase({ type: 'error' }), null);
});
