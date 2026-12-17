// A font with 65,535 glyphs opens, saves and reloads on a small stack (issue #481). A call that spreads a
// per-glyph array (`Math.max(...)`, `push(...)`) needs one stack slot per glyph; a Chromium worker's stack
// is too small for 65,535, and Node's default is not, so the import runs in a child with a stack of 400 KB
// (Node's default is 984 KB). Decision of 17 December 2026 in docs/design/opening-compiled-fonts.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const child = fileURLToPath(new URL('./fixtures/manyGlyphsChild.mjs', import.meta.url));

test('a font of 65,535 glyphs imports, saves and reloads on a 400 KB stack', () => {
  const out = execFileSync(process.execPath, ['--stack-size=400', child, '65535'], { encoding: 'utf8', timeout: 240000, maxBuffer: 1 << 24 });
  const r = JSON.parse(out.trim().split('\n').at(-1));
  assert.equal(r.ok, true, r.error);
  assert.equal(r.glyphs, 65535);
  assert.equal(r.reloaded, 65535);
});

const feaChild = fileURLToPath(new URL('./fixtures/feaIncludeChild.mjs', import.meta.url));

test('an included feature file of 12,000 kerning pairs is read on a 400 KB stack', () => {
  const out = execFileSync(process.execPath, ['--stack-size=400', feaChild, '12000'], { encoding: 'utf8', timeout: 60000 });
  const r = JSON.parse(out.trim().split('\n').at(-1));
  assert.equal(r.ok, true, r.error);
});

test('a .ttf of 65,000 glyphs compiles on a 400 KB stack', () => {
  const out = execFileSync(process.execPath, ['--stack-size=400', child, '65000', 'export'], { encoding: 'utf8', timeout: 240000, maxBuffer: 1 << 24 });
  const r = JSON.parse(out.trim().split('\n').at(-1));
  assert.equal(r.ok, true, r.error);
  assert.equal(r.glyphs, 65000);
});

const cffChild = fileURLToPath(new URL('./fixtures/manyCffChild.mjs', import.meta.url));

test('a font of 65,535 glyphs compiles to a CID-keyed .otf on a 400 KB stack, and opentype.js reads it back', () => {
  const out = execFileSync(process.execPath, ['--stack-size=400', cffChild, '65535'], { encoding: 'utf8', timeout: 240000, maxBuffer: 1 << 24 });
  const r = JSON.parse(out.trim().split('\n').at(-1));
  assert.equal(r.ok, true, r.error);
  assert.equal(r.glyphs, 65535);
  assert.equal(r.top[0].op, 1230, 'ROS first: the CFF table is CID-keyed');
  assert.deepEqual(r.top.find((e) => e.op === 1234).operands, [65535], 'CIDCount');
  assert.deepEqual(r.charset, [2, 0, 1, 255, 253], 'charset format 2, one range from CID 1, nLeft 65,533');
  assert.deepEqual(r.fdSelect, [3, 0, 1, 0, 0, 0, 255, 255], 'FDSelect format 3, sentinel 65,535');
  assert.equal(r.parsed, 65535, 'opentype.js reads every glyph on the same stack');
  // modelFont's square in the first master, closed back to its start.
  const square = [['M', 50, 0], ['L', 450, 0], ['L', 450, 400], ['L', 50, 400], ['L', 50, 0], ['Z', null, null]];
  assert.deepEqual(r.first, square);
  assert.deepEqual(r.last, square);
  assert.equal(r.lastAdvance, 500);
  assert.ok(r.notes.some((n) => /65,535 glyphs/.test(n) && /CID-keyed/.test(n) && /64,600/.test(n) && /65,278/.test(n)), r.notes.join(' | '));
});

test('autohint refuses a CID-keyed .otf with the reason', () => {
  const out = execFileSync(process.execPath, ['--stack-size=400', cffChild, '64607', 'autohint'], { encoding: 'utf8', timeout: 240000, maxBuffer: 1 << 24 });
  const r = JSON.parse(out.trim().split('\n').at(-1));
  assert.equal(r.ok, true, r.error);
  assert.equal(r.built, 0);
  assert.match(r.failed.join(' | '), /autohint is not built yet for a CID-keyed \.otf \(64,607 glyphs/);
});
