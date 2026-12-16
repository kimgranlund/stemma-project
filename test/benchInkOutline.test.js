// The ink-outline bench's backend flags (scripts/bench-ink-outline.mjs): --backend loads a backend from
// a module, and --compare fails a backend whose outlines differ from the JS backend's in geometry,
// including ones that keep every path (a moved path, reversed contours, points nudged, ids renamed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const bench = (...args) => spawnSync(process.execPath, ['scripts/bench-ink-outline.mjs', '--glyphs', '4', '--runs', '1', ...args], { encoding: 'utf8' });

test('the JS backend compares clean with itself', () => {
  const r = bench('--compare');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^backend js:/m);
  assert.match(r.stdout, /8 of 8 layers match/);
});

test('--backend loads a module and names it; --compare fails a moved path', () => {
  const r = bench('--backend', 'test/fixtures/bench/shifted.mjs', '--compare');
  assert.match(r.stdout, /^backend shifted:/m);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /worst: g\d+\/\w+, xor area/);
});

test('--compare fails reversed contours, which keep the xor area at zero', () => {
  const r = bench('--backend', 'test/fixtures/bench/reversed.mjs', '--compare');
  assert.match(r.stdout, /^backend reversed:/m);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /signed area off by [1-9]/);
});

test('--compare fails points moved too little for the xor to see, by id', () => {
  const r = bench('--backend', 'test/fixtures/bench/nudged.mjs', '--compare');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /largest point move 5\.0e-3 units/);
});

test('--compare fails the right outlines with the wrong ids', () => {
  const r = bench('--backend', 'test/fixtures/bench/renamed.mjs', '--compare');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /ids differ from js/);
});

test('a WebAssembly adapter without --modules says how to install it', () => {
  const r = bench('--backend', 'pathkit');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /needs --modules DIR/);
  assert.match(r.stderr, /npm i --no-save pathkit-wasm@1\.0\.0/);
});

test('--glyphs refuses a value that is not a whole number', () => {
  const r = spawnSync(process.execPath, ['scripts/bench-ink-outline.mjs', '--glyphs', 'many'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--glyphs takes a whole number/);
});
