// The view state bridge (src/ui/viewState.js): the session stays synchronous and
// the source of truth; signals follow it one way, and effects rerun only for
// the roots they read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { createViewState, flush } from '../src/ui/viewState.js';

const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });

test('the session reads its own writes at once; the signals catch up when Solid flushes', () => {
  const s = fresh();
  const ui = createViewState(s);
  s.canvas.setGlyph('o');
  assert.equal(s.state.glyph, 'o');
  flush();
  assert.equal(ui.glyph(), 'o');
  ui.dispose();
});

test('an effect reruns only when a root it reads changes', () => {
  const s = fresh();
  const ui = createViewState(s);
  const seen = [];
  const stop = ui.effect(() => ui.glyph(), (g) => seen.push(g));
  flush();
  s.canvas.setSelection(['n1']);
  flush();
  s.canvas.setSelection(['n1']); // the same selection again: a new Set, the same ids
  flush();
  s.canvas.setGlyph('o');
  flush();
  assert.deepEqual(seen, ['n', 'o']);
  assert.deepEqual(ui.selection(), []); // setGlyph clears the selection
  stop();
  ui.dispose();
});

test('a commit replaces the font record, so font readers rerun; the selection is frozen', () => {
  const s = fresh();
  const ui = createViewState(s);
  let runs = 0;
  const stop = ui.effect(() => ui.font(), () => { runs++; });
  flush();
  const n = s.layer.paths[0].points.find((p) => p.kind === 'node').id;
  s.tools.edit([{ op: 'nudgeNodes', args: { ids: [n], dx: 10, dy: 0 } }], { why: 'test' });
  flush();
  assert.equal(runs, 2);
  s.canvas.setSelection([n]);
  flush();
  assert.ok(Object.isFrozen(ui.selection()));
  stop();
  ui.dispose();
});

test('after dispose the bridge stops following the session', () => {
  const s = fresh();
  const ui = createViewState(s);
  ui.dispose();
  s.canvas.setGlyph('o');
  flush();
  assert.equal(ui.glyph(), 'n');
});

test('the questions root changes when a question is asked and when it is answered', async () => {
  const s = fresh();
  const ui = createViewState(s);
  const seen = [];
  const stop = ui.effect(() => ui.questions(), (k) => seen.push(k));
  flush();
  s.tools.ask({ question: 'Which?', choices: ['A', 'B'] });
  flush();
  s.tools.answer(undefined, { choice: 1 });
  flush();
  assert.equal(seen.length, 3, seen.join(' / '));
  assert.notEqual(seen[1], seen[2]);
  stop();
  ui.dispose();
});
