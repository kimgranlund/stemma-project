// The layout smoke's verdict on the tool bar's rows (scripts/smoke-bar.cjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import smokeBar from '../scripts/smoke-bar.cjs';

const { barVerdict } = smokeBar;

test('one row passes, and two rows fail where one would fit', () => {
  assert.equal(barVerdict({ rows: 1, needs: 620, room: 624 }).verdict, 'ok');
  assert.equal(barVerdict({ rows: 2, needs: 620, room: 624 }).verdict, 'fail');
  assert.equal(barVerdict({ rows: 0, needs: 0, room: 624 }).verdict, 'fail');
});

test('a wide interface font still needs a single row', () => {
  assert.equal(barVerdict({ rows: 1, needs: 632, room: 624 }).verdict, 'ok');
  const { verdict, says } = barVerdict({ rows: 2, needs: 632, room: 624 });
  assert.equal(verdict, 'fail');
  assert.match(says, /632 px of 624/);
});
