import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { vocab } from '../src/vocab/index.js';

test('the vocabulary validates', () => {
  const out = execFileSync(process.execPath, ['scripts/validate-vocab.mjs'], { encoding: 'utf8' });
  assert.match(out, /Vocabulary OK/);
  assert.equal(vocab.collisions.length, 0);
});

test('the lexicon resolves alternative labels to one concept', () => {
  for (const w of ['ink-bleed well', 'Ink trap', 'light traps', 'notch']) assert.equal(vocab.resolve(w), 'inkTrap', w);
  assert.equal(vocab.resolve('BCPs'), 'handle');
  assert.equal(vocab.resolve('off-curve'), 'handle');
  assert.equal(vocab.resolve('inside corners'), 'concaveCorner');
  assert.equal(vocab.resolve('G2'), 'superSmoothNode');
  assert.equal(vocab.resolve('source'), 'master');
});

test('unknown words are queued for review instead of guessed', () => {
  assert.equal(vocab.resolve('splorch'), null);
  assert.ok(vocab.unknown.includes('splorch'));
});

test('the taxonomy answers branch questions', () => {
  assert.ok(vocab.isA('inkTrap', 'cornerTreatment'));
  assert.ok(vocab.isA('superSmoothNode', 'smoothNode'));
  assert.ok(vocab.branch('corner').includes('concaveCorner'));
  assert.ok(!vocab.isA('counter', 'counterContour'));
});

test('controlled vocabularies give the enums tool schemas use', () => {
  assert.deepEqual(vocab.enumOf('nodeType'), ['corner', 'smooth', 'tangent', 'g2']);
  assert.deepEqual(vocab.enumOf('segmentType'), ['line', 'cubic', 'quadratic']);
});

test('the corner angle convention is recorded with the turnAngle concept', () => {
  const c = vocab.get('turnAngle');
  assert.equal(c.unit, 'degree');
  assert.match(c.scopeNote, /turn of at least 80/);
  assert.match(vocab.get('sharp').scopeNote, /parameters from the request/);
});

test('the glossary is compact enough to load every session', () => {
  const g = vocab.glossary();
  assert.ok(g.includes('inkTrap: ink trap'));
  assert.ok(g.length < 40000);
});
