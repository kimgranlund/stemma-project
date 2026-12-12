// Export guard for contours that collapse between masters (fixture G3, #58): the masters start a contour
// at different points, so it blends to nothing; static and variable export find it before writing bytes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeLayer } from '../src/core/model.js';
import { resolveExportTarget } from '../src/export/sources.js';
import { compileFonts } from '../src/export/compile.js';
import { compileVariable } from '../src/export/variable.js';

const RECT = [[0, 0], [100, 0], [100, 500], [0, 500]];
const metrics = { ascender: 750, descender: -250, xHeight: 500, capHeight: 700 };

/** Fixture G3: one stem I, the Narrow master's contour starting `shift` corners later. */
function g3(shift) {
  const narrow = [...RECT.slice(shift), ...RECT.slice(0, shift)];
  const space = (id, w) => makeLayer('space', id, w);
  return {
    familyName: 'Gthree', unitsPerEm: 1000, rev: 0,
    masters: [
      { id: 'a', name: 'Wide', location: { wdth: 100 }, metrics },
      { id: 'b', name: 'Narrow', location: { wdth: 25 }, metrics },
    ],
    glyphs: {
      I: { name: 'I', unicodes: [73], layers: { a: makeLayer('I', 'a', 600, [{ closed: true, points: RECT }]), b: makeLayer('I', 'b', 156, [{ closed: true, points: narrow }]) } },
      space: { name: 'space', unicodes: [32], layers: { a: space('a', 250), b: space('b', 200) } },
    },
    designspace: { extra: ['<instances><instance stylename="Mid"><location><dimension name="wdth" xvalue="62.5"/></location></instance></instances>'] },
  };
}
const mid = { kind: 'instance', styleName: 'Mid', location: { wdth: 62.5 } };
const area = (pts) => Math.abs(pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]; return s + p.x * q.y - q.x * p.y; }, 0) / 2);

test('G3: aligned starts keep the rectangle, a quarter turn halves it with a hint, a half turn is blocked', () => {
  const r0 = resolveExportTarget(g3(0), mid);
  assert.equal(area(r0.layers.I.paths[0].points), 50000);
  assert.deepEqual(r0.problems, []);
  assert.deepEqual(r0.hints, []);

  const r1 = resolveExportTarget(g3(1), mid);
  assert.equal(area(r1.layers.I.paths[0].points), 25000, 'the diamond stays, untouched');
  assert.deepEqual(r1.problems, []);
  assert.match(r1.hints[0], /I: contour p\d+ keeps 25000 of the 50000 square units .*start it at the same point/);

  const r2 = resolveExportTarget(g3(2), mid);
  assert.equal(r2.layers.I, undefined, 'no layer is built for the collapsed glyph');
  assert.equal(r2.problems.length, 1);
  assert.equal(r2.problems[0].collapse, true);
  assert.match(r2.problems[0].problem, /contour p\d+ collapses to no area here although every source has area \(50000, 50000\)/);
});

test('G3: static export blocks only the collapsed instance; the masters still build', async () => {
  const ok = await compileFonts(g3(0), { format: 'ttf' });
  assert.equal(ok.fonts.length, 3);
  const hint = await compileFonts(g3(1), { format: 'ttf' });
  assert.equal(hint.fonts.length, 3, 'a quarter turn is a hint, not a block');
  assert.ok(hint.notes.some((n) => /keeps 25000 of the 50000/.test(n)));
  const bad = await compileFonts(g3(2), { format: 'ttf' });
  assert.deepEqual(bad.fonts.map((f) => f.target.styleName).sort(), ['Narrow', 'Wide']);
  assert.equal(bad.failed.length, 1);
  assert.equal(bad.failed[0].font, 'Mid');
  assert.match(bad.failed[0].reason, /I \(contour p\d+ collapses to no area/);
});

test('G3: variable export samples the instances and master midpoints and refuses a collapse', async () => {
  const ok = await compileVariable(g3(0));
  assert.ok(ok.font.bytes.length > 0);
  await assert.rejects(compileVariable(g3(2)), /export variable: 2 contours collapse between the masters \(sampled 2 locations.*I Mid \(contour p\d+ collapses/);
  const hint = await compileVariable(g3(1));
  assert.ok(hint.notes.some((n) => /keeps 25000 of the 50000 .*\(Mid\)/.test(n)));
});

test('a space, and a missing handle, are not mistaken for a collapse', () => {
  const r = resolveExportTarget(g3(0), mid);
  assert.ok(r.layers.space, 'an empty glyph at every location exports');
  const font = g3(0);
  const curve = [[0, 0, 'node'], [50, -20, 'handle'], [100, 0, 'node'], [100, 500, 'node'], [0, 500, 'node']];
  font.glyphs.I.layers.b = makeLayer('I', 'b', 156, [{ closed: true, points: curve }]);
  const bad = resolveExportTarget(font, mid);
  assert.equal(bad.problems.length, 1);
  assert.notEqual(bad.problems[0].collapse, true);
  assert.match(bad.problems[0].problem, /path 1 differs between masters|handle/);
});
