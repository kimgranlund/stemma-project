// IUP optimisation of gvar deltas (src/export/iup.js), against fontTools 4.69.1: for the
// variable fonts of the export fixture, the sample font and GlyphsUnitTestSans3, and for synthetic
// cases, the points kept in every tuple and the bytes of every glyph's variation data must be the
// ones fontTools writes (test/fixtures/export/expected-iup.json, written by
// scripts/make-iup-fixture.py from Stemma's own fonts built with every delta, so contour ends and
// phantom points come from fontTools' reading). Then the property itself: what is left out comes
// back within half a unit.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readSources } from '../src/store/ufo.js';
import { compileVariable } from '../src/export/variable.js';
import { readSfnt } from '../src/export/sfnt.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { glyphVariationData, packPoints } from '../src/export/vartables.js';
import { iupDelta, iupDeltaOptimize, optimizeTuple } from '../src/export/iup.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));
const NOW = Date.UTC(2026, 11, 16);
const expected = JSON.parse(await readFile(join(FIXTURES, 'export/expected-iup.json'), 'utf8'));
const hex = (u8) => Buffer.from(u8).toString('hex');

async function readDir(dir, prefix = '') {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await readDir(join(dir, e.name), p)));
    else out.push([p, new Uint8Array(await readFile(join(dir, e.name)))]);
  }
  return out;
}

/** The fonts scripts/make-iup-fixture.mjs builds, by the same ids. */
async function fixtureFonts() {
  const tree = new Map((await readDir(join(FIXTURES, 'export'))).map(([p, d]) => [`src/${p}`, d]));
  const { createProjectStore } = await import('../src/store/store.js');
  const { createMemoryFS } = await import('../src/store/fs.js');
  const store = createProjectStore(createMemoryFS());
  const g3 = await store.importGlyphs({ bytes: await readFile(join(FIXTURES, 'glyphs/GlyphsUnitTestSans3.glyphs')), fileName: 'GlyphsUnitTestSans3.glyphs' });
  return [
    { id: 'export', font: readSources(tree, 'src/Exp.designspace').font, opts: { tree, srcDir: 'src' } },
    { id: 'sample', font: createSampleFont(), opts: {} },
    { id: 'GlyphsUnitTestSans3', font: g3.font, opts: {} },
  ];
}

/** Each glyph's variation data from a gvar table, short or long offsets, by glyph id. */
function gvarGlyphData(gvar) {
  const v = new DataView(gvar.buffer, gvar.byteOffset, gvar.byteLength);
  const count = v.getUint16(12), long = v.getUint16(14) & 1, dataAt = v.getUint32(16);
  const off = (i) => (long ? v.getUint32(20 + 4 * i) : 2 * v.getUint16(20 + 2 * i));
  return Array.from({ length: count }, (_, i) => gvar.slice(dataAt + off(i), dataAt + off(i + 1)));
}

const caseTuples = (c) => c.tuples.map((t) => ({ region: [t.region.wght], dx: t.deltas.map((d) => d[0]), dy: t.deltas.map((d) => d[1]) }));
const caseCoords = (c) => c.coords.map(([x, y]) => ({ x, y }));
const optimiseCase = (c, tol = expected.tolerance) => caseTuples(c).map((t) => optimizeTuple(t, caseCoords(c), c.ends, tol)).filter((t) => t !== null);

let fonts = null;
const builtFonts = async () => {
  fonts ??= await Promise.all((await fixtureFonts()).map(async (f) => {
    const on = (await compileVariable(f.font, { ...f.opts, now: NOW })).font;
    const off = (await compileVariable(f.font, { ...f.opts, now: NOW, iup: false })).font;
    return { id: f.id, on, off };
  }));
  return fonts;
};

test('iup: every synthetic case keeps the points fontTools 4.69.1 keeps and packs the same bytes', () => {
  assert.ok(expected.cases.length >= 12);
  for (const c of expected.cases) {
    if (c.fractional) {
      // gvar holds whole deltas, so this case checks the optimiser's rounding checks alone.
      const got = c.tuples.map((t) => iupDeltaOptimize(t.deltas.map(([x, y]) => ({ x, y })), caseCoords(c), c.ends, expected.tolerance));
      assert.deepEqual(got.map((o) => o.flatMap((d, i) => (d ? [i] : []))), c.kept, c.id);
      continue;
    }
    const got = optimiseCase(c);
    assert.deepEqual(got.map((t) => t.points ?? null), c.kept, `${c.id}: kept points`);
    assert.equal(hex(glyphVariationData(got)), c.data, `${c.id}: variation data`);
  }
});

test('iup: the cases reach the paths they are named for', () => {
  const byId = Object.fromEntries(expected.cases.map((c) => [c.id, c]));
  // The first kept point past 255: a word run in the point numbers.
  assert.deepEqual(byId['far-apart'].kept, [[300]]);
  assert.match(hex(packPoints([300])), /^0180012c$/);
  // Past 127 kept points: a two-byte count, and runs of at most 128.
  assert.ok(byId['many-kept'].kept[0].length > 128);
  assert.equal(packPoints(byId['many-kept'].kept[0])[0] & 0x80, 0x80);
  // An all-points tuple beside a shared optimised set carries the private all-points byte.
  assert.deepEqual(byId['all-points-private'].kept, [[0], [0], null]);
  // Two different sets used once each: the first is shared.
  assert.notDeepEqual(byId.tie.kept[0], byId.tie.kept[1]);
  // The shared set saves the most bytes: the larger set used twice, not the single point used three times.
  const shared = byId['shared-by-saving'];
  assert.equal(shared.kept.filter((k) => k?.length === 1).length, 3);
  assert.equal(Buffer.from(shared.data, 'hex')[4 + 2] & 0x20, 0x20, 'the first tuple carries its own point numbers');
  // Optimised but not smaller: every delta stays.
  assert.deepEqual(byId['one-point-moves'].kept, [null]);
});

test('iup: point numbers pack as fontTools packs them, at the edges of their encoding', () => {
  for (const p of expected.pointSets) assert.equal(hex(packPoints(p.points)), p.data, `${p.points.length} points from ${p.points[0]}`);
});

test('iup: the variable fonts write the glyph variation data fontTools writes from the same deltas', async () => {
  let glyphs = 0, optimised = 0;
  for (const f of await builtFonts()) {
    const want = expected.fonts[f.id];
    assert.ok(want, f.id);
    const data = gvarGlyphData(readSfnt(f.on.bytes).tables.get('gvar'));
    // The glyph order as fontTools read it from the post table.
    const order = want['.order'];
    // The whole table, byte for byte: shared tuples and short offsets as fontTools picks them.
    assert.equal(hex(readSfnt(f.on.bytes).tables.get('gvar')), want['.gvar'], `${f.id}: gvar`);
    assert.equal(order.length, data.length, f.id);
    order.forEach((name, gid) => {
      const w = want[name];
      if (!w) { assert.equal(data[gid].length, 0, `${f.id} ${name}: no variations`); return; }
      // Its bytes are held by the whole-table check above (they point to shared tuples); the
      // per-glyph data with every peak embedded is held by the synthetic cases' path below.
      assert.ok(data[gid].length > 0, `${f.id} ${name}: varies`);
      glyphs++;
      optimised += w.kept.filter((k) => k !== null).length;
    });
  }
  assert.ok(glyphs >= 20 && optimised >= 15, `${glyphs} glyphs, ${optimised} optimised tuples`);
});

test('iup: gvar is smaller with IUP than with every delta, and the rest of the font is the same', async () => {
  for (const f of await builtFonts()) {
    const on = readSfnt(f.on.bytes).tables, off = readSfnt(f.off.bytes).tables;
    if (f.id !== 'sample') assert.ok(on.get('gvar').length < off.get('gvar').length, `${f.id}: ${on.get('gvar').length} < ${off.get('gvar').length}`);
    for (const [tag, bytes] of on) if (tag !== 'gvar' && tag !== 'head') assert.deepEqual(bytes, off.get(tag), `${f.id} ${tag}`);
  }
});

/** A seeded generator, so the property cases are the same every run. */
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

test('iup: what is left out comes back within half a unit, per tuple, on 300 random glyphs', () => {
  const rand = rng(16122026);
  let left = 0;
  for (let k = 0; k < 300; k++) {
    const contours = Array.from({ length: 1 + Math.floor(rand() * 3) }, () => 1 + Math.floor(rand() * 30));
    const n = contours.reduce((a, b) => a + b, 0);
    const coords = [...Array.from({ length: n }, () => ({ x: Math.round(rand() * 1000), y: Math.round(rand() * 1000) })), { x: 0, y: 0 }, { x: 600, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }];
    let at = -1;
    const ends = contours.map((c) => (at += c));
    // Scaled about a point, plus a little noise: much of it interpolates, not all.
    const sx = rand() * 0.2 - 0.1, sy = rand() * 0.2 - 0.1, noise = rand() < 0.5 ? 0 : 3;
    const dx = coords.map((c, i) => (i < n ? Math.round(c.x * sx + (rand() - 0.5) * noise) : 0));
    const dy = coords.map((c, i) => (i < n ? Math.round(c.y * sy + (rand() - 0.5) * noise) : 0));
    const opt = iupDeltaOptimize(dx.map((x, i) => ({ x, y: dy[i] })), coords, ends, 0.5);
    const back = iupDelta(opt, coords, ends);
    back.forEach((d, i) => assert.ok(Math.hypot(d.x - dx[i], d.y - dy[i]) <= 0.5, `glyph ${k} point ${i}`));
    left += opt.filter((d) => d === null).length;
  }
  assert.ok(left > 1000, `${left} deltas left out`);
});

test('iup: negative controls: a tolerance of 0 keeps other points, and leaving out a kept point breaks the outline', () => {
  const c = expected.cases.find((x) => x.id === 'ring-scaled');
  assert.notDeepEqual(optimiseCase(c, 0).map((t) => t.points ?? null), c.kept);
  // The scaled square keeps two opposite corners; without either, the square does not come back.
  const sq = expected.cases.find((x) => x.id === 'scaled-square');
  const deltas = sq.tuples[0].deltas.map(([x, y]) => ({ x, y }));
  const opt = iupDeltaOptimize(deltas, caseCoords(sq), sq.ends, 0.5);
  for (const i of sq.kept[0]) {
    const broken = opt.map((d, j) => (j === i ? null : d));
    const back = iupDelta(broken, caseCoords(sq), sq.ends);
    assert.ok(back.some((d, j) => Math.hypot(d.x - deltas[j].x, d.y - deltas[j].y) > 0.5), `without point ${i}`);
  }
});

test('iup: the default master need not be first: the masters in another order give the same font', async () => {
  // Every other fixture lists its default master first, so a bug that read masters[0] as the
  // default would pass them all. The export fixture's default is Regular; listed last, the font
  // and its gvar must not change by a byte.
  const [exp] = await fixtureFonts();
  const { defaultMasterOf } = await import('../src/core/model.js');
  const last = structuredClone(exp.font);
  last.masters.reverse();
  assert.equal(defaultMasterOf(last).id, exp.font.defaultMaster);
  assert.notEqual(last.masters[0].id, exp.font.defaultMaster, 'the default master is not first');
  const built = (await builtFonts()).find((f) => f.id === 'export').on;
  const reordered = (await compileVariable(last, { ...exp.opts, now: NOW })).font;
  assert.equal(hex(readSfnt(reordered.bytes).tables.get('gvar')), expected.fonts.export['.gvar']);
  assert.deepEqual(reordered.bytes, built.bytes);
});

test('gvar: shared tuples are the peaks used more than once, by count then bytes; at most 4,096; offsets go long past 0x1FFFE', async () => {
  const { makeGvar, sharedTuples } = await import('../src/export/vartables.js');
  const t = (peak, n = 4) => ({ region: [[Math.min(peak, 0), peak, Math.max(peak, 0)]], dx: Array(n).fill(1), dy: Array(n).fill(2) });
  // 1.0 three times, -1.0 twice, 0.5 twice, 0.25 once: 1.0 first, then the tie by bytes (0x2000 < 0xc000).
  const glyphs = [[t(1), t(-1)], [t(1), t(0.5)], [t(1), t(-1), t(0.5), t(0.25)]];
  assert.deepEqual(sharedTuples(glyphs), ['4000', '2000', 'c000']);
  const g = makeGvar(1, glyphs);
  const v = new DataView(g.buffer, g.byteOffset);
  assert.equal(v.getUint16(6), 3, 'shared tuple count');
  assert.equal(v.getUint16(14) & 1, 0, 'short offsets');
  // The cap: 4,600 peaks, each used twice, first seen in descending byte order. fontTools keeps the
  // first 4,096 seen (Counter.most_common keeps first-seen order on ties), then orders them by bytes.
  const many = Array.from({ length: 4600 }, (_, i) => (4600 - i) / 16384);
  const capped = sharedTuples([many.map((p) => t(p, 1)), many.map((p) => t(p, 1))]);
  const hex4 = (p) => Math.round(p * 16384).toString(16).padStart(4, '0');
  assert.deepEqual(capped, many.slice(0, 4096).map(hex4).sort());
  // At the boundary: two glyphs of 16,000 word deltas and a filler of byte deltas make the glyph
  // data exactly 0x1FFFE bytes (the last offset that fits halved in 16 bits: short) or 0x20000 (long).
  const deltas = (n, v) => ({ region: [[0, 1, 1]], dx: Array(n).fill(v), dy: Array(n).fill(v) });
  const atBoundary = (filler) => {
    const g = makeGvar(1, [[deltas(16000, 1000)], [deltas(16000, 1000)], [deltas(filler, 1)]]);
    const gv = new DataView(g.buffer, g.byteOffset);
    return { gv, dataLength: g.length - gv.getUint32(16) };
  };
  const short = atBoundary(1004), long = atBoundary(1005);
  assert.equal(short.dataLength, 0x1fffe);
  assert.equal(short.gv.getUint16(14) & 1, 0, 'short offsets at 0x1FFFE');
  assert.equal(short.gv.getUint16(20 + 2 * 3), 0xffff, 'the last offset, halved');
  assert.equal(long.dataLength, 0x20000);
  assert.equal(long.gv.getUint16(14) & 1, 1, 'long offsets at 0x20000');
  assert.equal(long.gv.getUint32(20 + 4 * 3), 0x20000, 'the last offset is the data length');
});
