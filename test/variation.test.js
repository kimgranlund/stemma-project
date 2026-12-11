// The VariationModel port against fontTools 4.69.1's own results (test/fixtures/variation, made by running fontTools).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { VariationModel, normalizeValue, supportScalar } from '../src/core/variation.js';

const ref = JSON.parse(await readFile(new URL('./fixtures/variation/fonttools-models.json', import.meta.url), 'utf8'));

test('variation: supports and interpolated values match fontTools', () => {
  assert.equal(ref.models.length, 5);
  for (const c of ref.models) {
    const m = new VariationModel(c.locs, { extrapolate: true });
    assert.deepEqual(m.supports, c.supports, JSON.stringify(c.locs));
    assert.ok(Math.abs(m.interpolateFromMasters(c.at, c.vals) - c.out) < 1e-9, `${JSON.stringify(c.locs)} at ${JSON.stringify(c.at)}`);
  }
});

test('variation: arrays interpolate per element; a master location gives that master back', () => {
  const m = new VariationModel([{}, { a: 1 }, { a: -1 }], { extrapolate: true });
  assert.deepEqual(m.interpolateFromMasters({ a: 1 }, [[0, 0], [10, 20], [-5, 1]]), [10, 20]);
  assert.deepEqual(m.interpolateFromMasters({}, [[0, 0], [10, 20], [-5, 1]]), [0, 0]);
  assert.throws(() => new VariationModel([{ a: 1 }]), /base master/);
  assert.throws(() => new VariationModel([{}, {}]), /unique/);
  assert.equal(supportScalar({ wght: 2.5 }, { wght: [0, 2, 4] }), 0.75);
});

test('variation: normalizeValue matches fontTools', () => {
  for (const [v, t, want] of ref.normalize) assert.ok(Math.abs(normalizeValue(v, t, true) - want) < 1e-12, `${v} in ${t}`);
});
