// The Stemma half of the IUP fixture (scripts/make-iup-fixture.py runs it):
//   node scripts/make-iup-fixture.mjs OUTDIR
// writes into OUTDIR the variable fonts Stemma builds with every delta kept (iup: false) for the
// export fixture, the sample font and GlyphsUnitTestSans3, and cases.json, the synthetic cases:
// one glyph each (coords with the four phantom points, contour ends, and tuples of deltas on one
// axis) chosen for the paths real fonts rarely reach. The Python half reads both through
// fontTools 4.69.1 and writes what it keeps to test/fixtures/export/expected-iup.json.
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSources } from '../src/store/ufo.js';
import { compileVariable } from '../src/export/variable.js';
import { createSampleFont } from '../src/data/sampleFont.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const NOW = Date.UTC(2026, 11, 16);
const out = process.argv[2];
if (!out) { console.error('usage: node scripts/make-iup-fixture.mjs OUTDIR'); process.exit(2); }
await mkdir(out, { recursive: true });

async function readDir(dir, prefix = '') {
  const files = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) files.push(...(await readDir(join(dir, e.name), p)));
    else files.push([p, new Uint8Array(await readFile(join(dir, e.name)))]);
  }
  return files;
}

/** The fonts the fixture covers, each built with every delta kept. */
async function fixtureFonts() {
  const tree = new Map((await readDir(join(ROOT, 'test/fixtures/export'))).map(([p, d]) => [`src/${p}`, d]));
  const exp = readSources(tree, 'src/Exp.designspace').font;
  const { createProjectStore } = await import('../src/store/store.js');
  const { createMemoryFS } = await import('../src/store/fs.js');
  const store = createProjectStore(createMemoryFS());
  const g3 = await store.importGlyphs({ bytes: await readFile(join(ROOT, 'test/fixtures/glyphs/GlyphsUnitTestSans3.glyphs')), fileName: 'GlyphsUnitTestSans3.glyphs' });
  return [
    { id: 'export', font: exp, opts: { tree, srcDir: 'src' } },
    { id: 'sample', font: createSampleFont(), opts: {} },
    { id: 'GlyphsUnitTestSans3', font: g3.font, opts: {} },
  ];
}

// ---------------------------------------------------------------- synthetic cases

const phantoms = (adv = 500) => [[0, 0], [adv, 0], [0, 0], [0, 0]];
const zeros = (n) => Array.from({ length: n }, () => [0, 0]);
/** A circle-ish contour of n points, radius r, centred at (cx, cy). */
const ring = (n, r, cx = 300, cy = 300) => Array.from({ length: n }, (_, i) => [Math.round(cx + r * Math.cos((2 * Math.PI * i) / n)), Math.round(cy + r * Math.sin((2 * Math.PI * i) / n))]);
const peak = (p) => ({ wght: [Math.min(p, 0), p, Math.max(p, 0)] });

function cases() {
  const square = [[0, 0], [0, 100], [100, 100], [100, 0]];
  const c = [];
  const add = (id, contours, tuples, { composite = false, fractional = false } = {}) => {
    const coords = [...contours.flat(), ...phantoms()];
    let at = -1;
    const ends = composite ? contours.flat().map((_, i) => i) : contours.map((k) => (at += k.length));
    c.push({ id, ...(fractional ? { fractional } : {}), coords, ends, tuples: tuples.map(([region, deltas]) => ({ region, deltas: [...deltas, ...zeros(4)] })) });
  };
  add('all-equal', [square], [[peak(1), square.map(() => [10, 5])]]);
  add('scaled-square', [square], [[peak(1), [[0, 0], [0, 20], [20, 20], [20, 0]]]]);
  // One point of a ring moves: it and the points beside it are kept.
  const r24 = ring(24, 200);
  add('one-point-moves', [r24], [[peak(1), r24.map((_, i) => (i === 6 ? [7, 3] : [0, 0]))]]);
  add('coincident-coords', [[[0, 0], [0, 0], [50, 100], [100, 0], [100, 0]]], [[peak(1), [[0, 0], [5, 0], [10, 10], [20, 0], [20, 0]]]]);
  // A ring scaled about its centre: every point on the line through the extremes, so most interpolate.
  const r40 = ring(40, 200);
  add('ring-scaled', [r40], [[peak(1), r40.map(([x, y]) => [Math.round((x - 300) / 10), Math.round((y - 300) / 10)])]]);
  // A ring with a wave in its deltas: forced points all round, past the lookback of 8.
  const r200 = ring(200, 400);
  add('ring-wave', [r200], [[peak(1), r200.map((_, i) => [Math.round(12 * Math.sin(i / 3)), Math.round(9 * Math.cos(i / 5))])]]);
  // Word-sized deltas and two contours, two tuples sharing nothing.
  add('word-deltas', [square, ring(12, 80)], [
    [peak(1), [...square.map(([x, y]) => [x * 3, y * 4]), ...ring(12, 80).map(([x, y]) => [x * 2 - 300, 0])]],
    [peak(-1), [...square.map(() => [-400, 0]), ...ring(12, 80).map((_, i) => [i % 2 ? 300 : -300, i])]],
  ]);
  // Every point set used once: the first tuple's set is the shared one (a tie).
  const r48 = ring(48, 300);
  add('tie', [r48], [
    [peak(1), r48.map(([x, y]) => [Math.round((x - 300) / 10), Math.round((y - 300) / 10)])],
    [peak(-1), r48.map(([x, y]) => [Math.round((x - 100) / 8), Math.round((y - 500) / 12)])],
  ]);
  // An all-points tuple beside two optimised ones: the optimised set is shared, the all-points one private.
  add('all-points-private', [square], [
    [peak(1), square.map(() => [10, 5])],
    [{ wght: [0, 0.5, 1] }, square.map(() => [10, 5])],
    [peak(-1), [[1, 9], [8, -3], [-6, 2], [4, 7]]],
  ]);
  // A composite: one one-point contour per component.
  add('composite', [[[0, 0]], [[300, 0]], [[0, 500]]], [[peak(1), [[0, 0], [40, 0], [0, 0]]]], { composite: true });
  // 140 kept points of a wave beside a large scaled ring: a two-byte point count, a run split at 128.
  const w140 = ring(140, 200, 900, 300), r400 = ring(400, 600, 300, 900);
  add('many-kept', [w140, r400], [[peak(1), [
    ...w140.map((_, i) => [Math.round(12 * Math.sin(i / 2)), Math.round(9 * Math.cos(i / 3))]),
    ...r400.map(([x, y]) => [Math.round((x - 300) / 10), Math.round((y - 900) / 10)]),
  ]]]);
  // A contour that does not move before one that does: the first kept point is past 255, a word run.
  const still = ring(300, 450);
  add('far-apart', [still, square], [[peak(1), [...still.map(() => [0, 0]), ...square.map(() => [10, 5])]]]);
  // A small point set used three times beside a larger one used twice: the shared set is the one
  // that saves the most bytes, not the one used most.
  const scaled = r48.map(([x, y]) => [Math.round((x - 300) / 10), Math.round((y - 300) / 10)]);
  add('shared-by-saving', [r48], [
    [peak(1), r48.map(() => [10, 5])],
    [{ wght: [0, 0.5, 1] }, r48.map(() => [4, 2])],
    [{ wght: [0, 0.25, 0.5] }, r48.map(() => [2, 1])],
    [peak(-1), scaled],
    [{ wght: [-1, -0.5, 0] }, scaled],
  ]);
  // A delta at the edge of a 64-delta run: a single zero that lands on the split stays a byte.
  const r80 = ring(80, 300);
  add('zero-on-split', [r80], [[peak(1), r80.map((_, i) => (i === 64 ? [0, 0] : [i % 2 ? 5 : -5, i % 3 ? 3 : -3]))]]);
  // Fractional coordinates and deltas: the rounding checks of fontTools 4.69.1 (gvar itself holds whole
  // deltas only, so this case checks the optimiser alone).
  add('fractional', [[[0, 0], [0.5, 100.5], [100.4, 99.6], [100, 0.5], [50.5, -20.5]]], [[peak(1), [[0, 0], [0.5, 10.5], [10.5, 10.4], [10, 0.5], [5.5, -1.5]]]], { fractional: true });
  // Deltas within 0.5 that round to more than 0.5: not negligible after rounding.
  add('fractional-negligible', [square], [[peak(1), [[0.5, 0], [0.3, 0.2], [0, 0.4], [0.5, 0]]]], { fractional: true });
  return c;
}

const fonts = await fixtureFonts();
for (const f of fonts) {
  const { font } = await compileVariable(f.font, { ...f.opts, now: NOW, iup: false });
  await writeFile(join(out, `${f.id}.ttf`), font.bytes);
}
await writeFile(join(out, 'cases.json'), JSON.stringify(cases()));
console.log(`wrote ${fonts.length} fonts and the synthetic cases to ${out}`);
