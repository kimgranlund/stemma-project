import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redrawScope, childController } from '../src/ui/redraw.js';

test('redrawScope: drawing a subtree again aborts its last signal, and the parent aborts the live one', () => {
  const parent = new AbortController();
  const scope = redrawScope(parent.signal);
  const key = {}, other = {};
  const a = scope(key), b = scope(other);
  const a2 = scope(key);
  assert.equal(a.aborted, true);
  assert.equal(a2.aborted, false);
  assert.equal(b.aborted, false);
  parent.abort();
  assert.equal(a2.aborted, true);
  assert.equal(b.aborted, true);
  assert.equal(scope({}).aborted, true, 'a scope asked for after the parent went is already aborted');
});

test('childController follows its parent and can abort alone', () => {
  const parent = new AbortController();
  const c1 = childController(parent.signal), c2 = childController(parent.signal);
  c1.abort();
  assert.equal(parent.signal.aborted, false);
  parent.abort();
  assert.equal(c2.signal.aborted, true);
  assert.equal(childController(parent.signal).signal.aborted, true);
  assert.equal(childController().signal.aborted, false);
});
