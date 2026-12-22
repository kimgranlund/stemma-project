// Offline pilot and frozen evaluation keys (#793).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditSplit, benchmark, crops, keys } from '../evals/references/numeral-benchmark.mjs';
import { isolation, match } from '../evals/references/numeral-isolation.mjs';
import { captures } from '../evals/references/numeral-pilot.mjs';

test('a split cannot separate family members, related releases or identical glyph rasters', () => {
  for (const held of [['F022'], ['F010'], ['F054']]) {
    assert.throws(() => auditSplit(captures, held), /crosses the split/);
  }
  const copy = structuredClone(captures);
  copy.F002.rasters[8] = copy.F001.rasters[8];
  assert.throws(() => auditSplit(copy, keys.held), /crosses the split/);
});

test('one-to-one box matching includes IoU 0.5 and can reassign an earlier match', () => {
  const left = [0, 0, 10, 10], both = [0, 0, 20, 10], right = [10, 0, 20, 10];
  assert.equal(match([left], [left, left]).length, 1);
  assert.equal(match([left, right], [both]).length, 1);
  assert.equal(match([left, right], [both, left]).length, 2);
  assert.equal(match([left], [[0, 0, 21, 10]]).length, 0);
});

test('wrong, unknown and stale readings lose credit even for matched boxes', async () => {
  const bad = structuredClone(crops);
  bad['F001-1-panel-1/g1'].a = '9';
  bad['F001-1-panel-1/g2'].a = '?';
  bad['F001-1-panel-1/g3'].box[0]++;
  const { clean } = await isolation({ F001: keys.sheets.F001 }, bad);
  assert.equal(clean.matched, 10);
  assert.equal(clean.correct, 7);
  assert.equal(clean.accuracy, 0.7);
});

test('offline pilot rebuild, immutable keys, two image strata and separate calibration controls', async () => {
  const { keyDigest, pin, collection, clean, degraded, ratios, fonts } = await benchmark();
  assert.equal(keyDigest, 'a5c0d16cc2a5d3744974c5c53348da6ca1d020ae36ea45a7813bea34c64fb6d3');
  assert.equal(pin.digest, 'sha256:6eeb8c132cdcd54e989d427b9e85d5bb3c0b7cf7657b6717efdac8db74706b92');
  assert.equal(collection.held, 210);
  assert.equal(collection.heldFamilies, 10);
  assert.deepEqual(collection.curledFamilies, ['Abril Fatface', 'Elsie', 'Ribeye']);
  assert.equal(clean.correct, 60);
  assert.equal(clean.failures.length, 0);
  assert.equal(degraded.matched, 59);
  assert.equal(degraded.correct, 57);
  assert.equal(degraded.failures.length, 8);
  assert.equal(ratios.eligible, 24);
  assert.ok(ratios.controls && ratios.median <= 0.05 && ratios.repeatMedian <= 0.05);
  assert.equal(fonts.probes, 81);
  assert.equal(fonts.median, null);
});
