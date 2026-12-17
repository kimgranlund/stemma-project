// A font with 65,535 glyphs opens, saves and reloads on a small stack (issue #481). A call that spreads a
// per-glyph array (`Math.max(...)`, `push(...)`) needs one stack slot per glyph; a Chromium worker's stack
// is too small for 65,535, and Node's default is not, so the import runs in a child with a stack of 400 KB
// (Node's default is 984 KB). Decision of 17 December 2026 in docs/design/opening-compiled-fonts.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makePost, postNamesFit, customNameCount } from '../src/export/tables.js';
import { craftedFont } from './fixtures/craftedFont.js';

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

// A .ttf of 65,535 glyphs (issue #487): post 2.0 indexes names by a uint16 from 258, so it holds at most 65,278
// custom names; past that the table is 3.0 and the export says so. The font is built as a model
// (test/fixtures/modelFont.js): a compiled font cannot name that many glyphs (craftedFont refuses to).
const postChild = fileURLToPath(new URL('./fixtures/manyPostChild.mjs', import.meta.url));

for (const kind of ['static', 'variable']) {
  test(`a ${kind} .ttf of 65,535 glyphs compiles on a 400 KB stack, with post 3.0 and a note`, () => {
    const out = execFileSync(process.execPath, ['--stack-size=400', postChild, '65535', kind], { encoding: 'utf8', timeout: 240000, maxBuffer: 1 << 24 });
    const r = JSON.parse(out.trim().split('\n').at(-1));
    assert.equal(r.ok, true, r.error);
    assert.equal(r.glyphs, 65535);
    assert.equal(r.maxp, 65535);
    assert.equal(r.post, 3);
    assert.equal(r.parsed, 65535, 'opentype.js reads every glyph back');
    assert.equal(r.otPost, 3);
    assert.ok(r.lastPoints > 0, 'the last glyph has its outline');
    assert.ok(r.notes.some((n) => /65,278/.test(n) && /post format 3\.0/.test(n) && /uni4E00/.test(n)), r.notes.join(' | '));
    if (kind === 'static') {
      // A sample compare matches the two characters through the cmap and reports only the /name, which no glyph name can find.
      assert.equal(r.compare.namesCompared, false);
      assert.equal(r.compare.differences, 1, JSON.stringify(r.compare));
      assert.deepEqual(r.compare.missingInBinary, ['/uni4E02']);
      assert.match(r.compare.note, /no glyph names/);
    }
  });
}

test('post 2.0 holds 65,278 custom names and no more', () => {
  const info = { italicAngle: 0, underlinePosition: -100, underlineThickness: 50, isFixedPitch: false };
  const glyphs = (n) => [{ name: '.notdef' }, { name: 'space' }, ...Array.from({ length: n }, (_, i) => ({ name: `g${i}` }))];
  const version = (g) => new DataView(makePost(info, g, true).buffer).getUint32(0) / 65536;
  assert.equal(customNameCount(glyphs(5)), 5, '.notdef and space are Macintosh names');
  assert.equal(postNamesFit(glyphs(65278)), true);
  assert.equal(version(glyphs(65278)), 2);
  assert.equal(postNamesFit(glyphs(65279)), false);
  assert.equal(version(glyphs(65279)), 3);
  assert.equal(makePost(info, glyphs(3), true).length > makePost(info, glyphs(3), false).length, true, 'a small font keeps its names');
});

test('craftedFont refuses a count whose names a CFF font cannot hold', async () => {
  await assert.rejects(craftedFont({ count: 65000, contours: 1, segments: 1 }), /SIDs|strings/);
  await assert.rejects(craftedFont({ count: 65535, contours: 1, segments: 1 }), /SIDs|strings/);
  assert.ok((await craftedFont({ count: 64000, contours: 1, segments: 1 })).length > 0);
});
