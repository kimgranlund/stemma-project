// The layout smoke's verdict on the tool bar's rows (scripts/smoke-bar.cjs): it says so when it could prove nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import smokeBar from '../scripts/smoke-bar.cjs';

const { barVerdict } = smokeBar;

test('one row passes, and two rows fail where one would fit', () => {
  assert.equal(barVerdict({ rows: 1, needs: 620, room: 624 }).verdict, 'ok');
  assert.equal(barVerdict({ rows: 2, needs: 620, room: 624 }).verdict, 'fail');
  assert.equal(barVerdict({ rows: 0, needs: 0, room: 624 }).verdict, 'fail');
});

test('two rows are skipped, with the reason, where the font needs more than the room', () => {
  const { verdict, says } = barVerdict({ rows: 2, needs: 632, room: 624 });
  assert.equal(verdict, 'skip');
  assert.match(says, /font/);
  assert.match(says, /632 px of 624/);
});
