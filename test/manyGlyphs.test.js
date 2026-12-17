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
