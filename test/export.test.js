// OTF and TTF export. The fonts are read back with opentype.js, a reader
// independent of Stemma's table writers, and compared with what fontmake 3.12.2
// built from the same sources (test/fixtures/export/expected.json, written by
// scripts/make-export-fixture.py).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

import { readSources } from '../src/store/ufo.js';
import { compileFonts, compileTarget } from '../src/export/compile.js';
import { exportTargets, resolveExportTarget } from '../src/export/sources.js';
import { flattenKerning } from '../src/core/kerning.js';
import { designModel } from '../src/core/variation.js';
import { cubicToQuadratic } from '../src/export/cu2qu.js';
import { readSfnt, checksum } from '../src/export/sfnt.js';
import { cubicSignedArea, cubicBBox, cubicAt } from '../src/core/geometry.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { makeLayer } from '../src/core/model.js';
import * as opentype from '../src/vendor/opentype/opentype.min.mjs';
import { hintsOf } from './fixtures/cffHints.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/export/', import.meta.url));
const VENDOR = fileURLToPath(new URL('../src/vendor/opentype/opentype.min.mjs', import.meta.url));

async function readDir(dir, prefix = '') {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await readDir(join(dir, e.name), p)));
    else out.push([p, new Uint8Array(await readFile(join(dir, e.name)))]);
  }
  return out;
}

let fixture = null;
async function loadFixture() {
  if (fixture) return fixture;
  const tree = new Map((await readDir(FIXTURE)).map(([p, d]) => [`src/${p}`, d]));
  const { font } = readSources(tree, 'src/Exp.designspace');
  const expected = JSON.parse(await readFile(join(FIXTURE, 'expected.json'), 'utf8'));
  fixture = { tree, font, expected, built: {} };
  for (const format of ['otf', 'ttf']) fixture.built[format] = await compileFonts(font, { format, tree, srcDir: 'src', now: Date.UTC(2026, 11, 11) });
  return fixture;
}

const P = (x, y) => ({ x, y });

/** Outline of a glyph as cubics (quadratics raised exactly), from opentype.js's path commands. */
function cubicsOf(glyph) {
  const out = [];
  let cur = null, start = null;
  for (const c of glyph.path.commands) {
    if (c.type === 'M') { cur = start = P(c.x, c.y); }
    else if (c.type === 'L') { out.push([cur, P(cur.x + (c.x - cur.x) / 3, cur.y + (c.y - cur.y) / 3), P(cur.x + (2 * (c.x - cur.x)) / 3, cur.y + (2 * (c.y - cur.y)) / 3), P(c.x, c.y)]); cur = P(c.x, c.y); }
    else if (c.type === 'C') { out.push([cur, P(c.x1, c.y1), P(c.x2, c.y2), P(c.x, c.y)]); cur = P(c.x, c.y); }
    else if (c.type === 'Q') { const e = P(c.x, c.y), q = P(c.x1, c.y1); out.push([cur, P(cur.x + (2 / 3) * (q.x - cur.x), cur.y + (2 / 3) * (q.y - cur.y)), P(e.x + (2 / 3) * (q.x - e.x), e.y + (2 / 3) * (q.y - e.y)), e]); cur = e; }
    else if (c.type === 'Z') { if (cur && start && (cur.x !== start.x || cur.y !== start.y)) out.push([cur, P(cur.x + (start.x - cur.x) / 3, cur.y + (start.y - cur.y) / 3), P(cur.x + (2 * (start.x - cur.x)) / 3, cur.y + (2 * (start.y - cur.y)) / 3), start]); cur = start; }
  }
  return out;
}

/** What a font says, in the shape expected.json uses (y up: opentype.js paths are y up from glyph.path). */
function describe(bytes) {
  const f = opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const order = [];
  const glyphs = {};
  for (let i = 0; i < f.glyphs.length; i++) {
    const g = f.glyphs.get(i);
    order.push(g.name);
    const cs = cubicsOf(g);
    let area = 0, b = null;
    for (const c of cs) {
      area += cubicSignedArea(c);
      const bb = cubicBBox(c);
      b = b ? { xMin: Math.min(b.xMin, bb.xMin), yMin: Math.min(b.yMin, bb.yMin), xMax: Math.max(b.xMax, bb.xMax), yMax: Math.max(b.yMax, bb.yMax) } : bb;
    }
    glyphs[g.name] = { advance: g.advanceWidth, lsb: g.leftSideBearing, area, bounds: b && [b.xMin, b.yMin, b.xMax, b.yMax], unicodes: g.unicodes };
  }
  const kerning = {};
  for (const a of order) for (const z of order) {
    const v = f.getKerningValue(f.glyphs.get(order.indexOf(a)), f.glyphs.get(order.indexOf(z)));
    if (v) kerning[`${a} ${z}`] = v;
  }
  return { font: f, order, glyphs, kerning };
}

// opentype.js gives path commands with y flipped for drawing; glyph.path is in font units, y up.

test('export: the vendored opentype.js is the file its README names', async () => {
  const hash = createHash('sha256').update(await readFile(VENDOR)).digest('hex');
  assert.equal(hash, 'd6e409f90df2012298ef579032a11a1061d237d99ad3b0a437462c87e647856a');
});

test('export: cu2qu keeps every quadratic within the error and ends on the cubic ends', () => {
  const cubics = [[[0, 0], [0, 100], [100, 100], [100, 0]], [[0, 0], [300, 0], [-200, 200], [100, 200]], [[0, 0], [10, 10], [20, 20], [30, 30]]];
  for (const c of cubics) {
    const q = cubicToQuadratic(c, 1);
    assert.deepEqual(q[0], c[0]); assert.deepEqual(q[q.length - 1], c[3]);
    // Sample the spline against the cubic at matching arc positions: every spline point lies within 1 unit of the cubic.
    const on = [q[0]];
    for (let i = 1; i < q.length - 2; i++) on.push([(q[i][0] + q[i + 1][0]) / 2, (q[i][1] + q[i + 1][1]) / 2]);
    on.push(q[q.length - 1]);
    for (let i = 0; i < on.length - 1; i++) {
      for (let t = 0; t <= 1; t += 0.1) {
        const a = on[i], c1 = q[i + 1], b = on[i + 1];
        const x = (1 - t) ** 2 * a[0] + 2 * (1 - t) * t * c1[0] + t * t * b[0], y = (1 - t) ** 2 * a[1] + 2 * (1 - t) * t * c1[1] + t * t * b[1];
        let best = Infinity;
        const C = c.map(([px, py]) => ({ x: px, y: py }));
        for (let s = 0; s <= 1; s += 0.0005) { const p = cubicAt(C, s); best = Math.min(best, Math.hypot(p.x - x, p.y - y)); }
        assert.ok(best <= 1.01, `spline point ${x},${y} is ${best} from the cubic`);
      }
    }
  }
});

test('export: the variation model matches fontTools on five masters and two axes', () => {
  // fontTools 4.69.1 VariationModel(...).getMasterScalars(normalizeLocation(loc, axes)), run in Python on 11 December 2026.
  const axes = [{ tag: 'wght', min: 40, default: 80, max: 200 }, { tag: 'wdth', min: 75, default: 100, max: 100 }];
  const masters = [{ wght: 80, wdth: 100 }, { wght: 140, wdth: 100 }, { wght: 200, wdth: 100 }, { wght: 80, wdth: 75 }, { wght: 200, wdth: 75 }];
  const model = designModel(masters, axes);
  const cases = [
    [{ wght: 110, wdth: 100 }, [0.5, 0.5, 0, 0, 0]],
    [{ wght: 160, wdth: 85 }, [-0.19999999999999996, 0.6666666666666667, -0.06666666666666671, 0.2, 0.39999999999999997]],
    [{ wght: 80, wdth: 75 }, [0, 0, 0, 1, 0]],
  ];
  for (const [loc, want] of cases) {
    const got = model.weights(loc);
    got.forEach((w, i) => assert.ok(Math.abs(w - want[i]) < 1e-9, `${JSON.stringify(loc)} master ${i}: ${w} != ${want[i]}`));
  }
});

test('export: kerning flattens by the UFO rules (exceptions win, an explicit zero stays zero)', () => {
  const groups = { 'public.kern1.H': ['H', 'Hdup'], 'public.kern2.O': ['O', 'q'] };
  const k = flattenKerning({ 'public.kern1.H': { 'public.kern2.O': -50, space: 10 }, H: { 'public.kern2.O': -20, O: 0 } }, groups);
  assert.equal(k.get('Hdup O'), -50);
  assert.equal(k.get('H q'), -20);
  assert.equal(k.get('H O'), 0);
  assert.equal(k.get('H space'), 10);
});

test('export: every master and instance builds, in both formats', async () => {
  const { built } = await loadFixture();
  for (const format of ['otf', 'ttf']) {
    assert.deepEqual(built[format].failed, []);
    assert.deepEqual(built[format].fonts.map((f) => f.fileName).sort(), ['Exp-Black', 'Exp-BlackCondensed', 'Exp-BoldSemiCondensed', 'Exp-Condensed', 'Exp-HeavyCondensed', 'Exp-Medium', 'Exp-Regular', 'Exp-SemiBold'].map((n) => `${n}.${format}`));
  }
});

test('export: table checksums and the whole-font checksum hold', async () => {
  const { built } = await loadFixture();
  for (const format of ['otf', 'ttf']) for (const f of built[format].fonts) {
    const { records, tables } = readSfnt(f.bytes);
    for (const r of records) {
      const data = r.tag === 'head' ? (() => { const d = tables.get('head').slice(); d.set([0, 0, 0, 0], 8); return d; })() : tables.get(r.tag);
      assert.equal(checksum(data), r.checksum, `${f.fileName} ${r.tag}`);
    }
    assert.equal(checksum(f.bytes), 0xb1b0afba, f.fileName);
  }
});

/** Our file for fontmake's file name ("Exp-Bold SemiCondensed.otf" -> "Exp-BoldSemiCondensed.otf"). */
const ours = (built, name) => {
  const format = name.endsWith('.otf') ? 'otf' : 'ttf';
  return built[format].fonts.find((f) => f.fileName === name.replace(/ /g, ''));
};

test('export: glyphs, widths, side bearings, bounds and areas match fontmake', async () => {
  const { built, expected } = await loadFixture();
  for (const [name, want] of Object.entries(expected)) {
    if (name === '_') continue;
    const got = describe(ours(built, name).bytes);
    assert.deepEqual(got.order, want.glyphOrder, `${name} glyph order`);
    for (const g of want.glyphOrder) {
      const w = want.glyphs[g], o = got.glyphs[g];
      const at = `${name} ${g}`;
      assert.equal(o.advance, w.advance, `${at} advance`);
      if (!w.bounds) { assert.equal(o.bounds, null, `${at} is empty`); continue; }
      // TrueType places the outline by the side bearing, so it must equal the outline's own xMin.
      assert.ok(Math.abs(o.lsb - w.lsb) <= 1, `${at} lsb ${o.lsb} vs ${w.lsb}`);
      for (let i = 0; i < 4; i++) assert.ok(Math.abs(o.bounds[i] - w.bounds[i]) <= 1.01, `${at} bounds ${o.bounds} vs ${w.bounds}`);
      // Within 0.5% of the area. fontmake keeps a mirrored component as a composite, whose area runs the other way.
      const mirrored = g === 'Hflip';
      const area = mirrored ? Math.abs(o.area) : o.area, ref = mirrored ? Math.abs(w.area) : w.area;
      assert.ok(Math.abs(area - ref) <= Math.abs(ref) * 0.005 + 2, `${at} area ${area} vs ${ref}`);
    }
  }
});

test('export: TrueType outer contours run clockwise and CFF ones counter-clockwise', async () => {
  const { built } = await loadFixture();
  for (const format of ['otf', 'ttf']) {
    const d = describe(built[format].fonts.find((f) => f.fileName === `Exp-Regular.${format}`).bytes);
    for (const g of ['H', 'O', 'q', 'Hmix']) assert.equal(Math.sign(d.glyphs[g].area), format === 'ttf' ? -1 : 1, `${format} ${g}`);
  }
});

test('export: kerning, cmap, names and metrics match fontmake', async () => {
  const { built, expected } = await loadFixture();
  for (const [name, want] of Object.entries(expected)) {
    if (name === '_') continue;
    const got = describe(ours(built, name).bytes);
    assert.deepEqual(got.kerning, want.kerning, `${name} kerning`);
    const f = got.font;
    const cmap = {};
    for (const g of got.order) for (const u of got.glyphs[g].unicodes) cmap[u] = g;
    assert.deepEqual(cmap, Object.fromEntries(Object.entries(want.cmap).map(([k, v]) => [Number(k), v])), `${name} cmap`);
    const names = f.tables.name;
    const nameOf = (key) => names.windows?.[key]?.en ?? names[key]?.en;
    const ids = { 1: 'fontFamily', 2: 'fontSubfamily', 4: 'fullName', 6: 'postScriptName', 16: 'preferredFamily', 17: 'preferredSubfamily' };
    for (const [id, key] of Object.entries(ids)) assert.equal(nameOf(key), want.names[id], `${name} name ${id}`);
    const os2 = f.tables.os2;
    // Two deliberate differences. A master with no openTypeOS2WeightClass or WidthClass in its fontinfo gets the
    // classes of its own location (fontmake writes ufo2ft's static 400 and 5), so masters installed side by side
    // do not all claim Regular. And fsType is ufo2ft's default [2] (4) in every font; fontmake's instances came out 8.
    const master = !/Medium|SemiCondensed|Heavy/.test(name);
    if (master) {
      const t = exportTargets(fixture.font).targets.find((x) => `Exp-${x.styleName}` === name.replace(/\.\w+$/, ''));
      assert.equal(os2.usWeightClass, Math.round(t.userLocation.wght), `${name} usWeightClass`);
      assert.equal(os2.usWidthClass, t.userLocation.wdth === 75 ? 3 : 5, `${name} usWidthClass`);
    }
    assert.equal(os2.fsType, 4, `${name} fsType`);
    for (const k of [...(master ? [] : ['usWeightClass', 'usWidthClass']), 'fsSelection', 'sTypoAscender', 'sTypoDescender', 'sTypoLineGap', 'usWinAscent', 'usWinDescent', 'sxHeight', 'sCapHeight', 'achVendID', 'ulUnicodeRange1', 'ulUnicodeRange2', 'ulCodePageRange1', 'xAvgCharWidth', 'yStrikeoutSize', 'yStrikeoutPosition']) {
      assert.equal(os2[k], want.os2[k], `${name} OS/2 ${k}`);
    }
    const hhea = f.tables.hhea;
    assert.equal(hhea.ascender, want.hhea.ascent, `${name} hhea ascent`);
    assert.equal(hhea.descender, want.hhea.descent, `${name} hhea descent`);
    assert.equal(hhea.lineGap, want.hhea.lineGap);
    assert.equal(hhea.advanceWidthMax, want.hhea.advanceWidthMax, `${name} advanceWidthMax`);
    assert.equal(hhea.minLeftSideBearing, want.hhea.minLeftSideBearing, `${name} minLeftSideBearing`);
    assert.equal(hhea.minRightSideBearing, want.hhea.minRightSideBearing, `${name} minRightSideBearing`);
    assert.equal(hhea.xMaxExtent, want.hhea.xMaxExtent, `${name} xMaxExtent`);
    const head = f.tables.head;
    for (const k of ['unitsPerEm', 'macStyle', 'flags', 'xMin', 'yMin', 'xMax', 'yMax']) assert.ok(Math.abs(head[k] - want.head[k]) <= (k.length === 4 ? 1 : 0), `${name} head ${k} ${head[k]} vs ${want.head[k]}`);
    assert.ok(Math.abs(head.fontRevision - want.head.fontRevision) < 1e-4, `${name} fontRevision`);
    const post = f.tables.post;
    assert.equal(post.underlinePosition, want.post.underlinePosition, `${name} underlinePosition`);
    assert.equal(post.underlineThickness, want.post.underlineThickness, `${name} underlineThickness`);
  }
});

test('export: TrueType keeps plain components as composites and decomposes mirrored and mixed ones', async () => {
  const { built } = await loadFixture();
  const f = built.ttf.fonts.find((x) => x.fileName === 'Exp-Regular.ttf');
  const { tables } = readSfnt(f.bytes);
  const glyf = tables.get('glyf'), loca = tables.get('loca');
  const dv = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength); // readSfnt's tables are views into the file
  const head = dv(tables.get('head'));
  const long = head.getInt16(50) === 1;
  const order = describe(f.bytes).order;
  const lv = dv(loca);
  const offset = (i) => (long ? lv.getUint32(i * 4) : lv.getUint16(i * 2) * 2);
  const contours = (name) => dv(glyf).getInt16(offset(order.indexOf(name)));
  assert.equal(contours('Hdup'), -1);
  assert.equal(contours('Hsmall'), -1);
  assert.ok(contours('Hflip') > 0, 'mirrored: decomposed');
  assert.ok(contours('Hmix') > 0, 'paths and components: decomposed');
  assert.ok(contours('Hskip') > 0, 'places a glyph that is not exported: decomposed');
});

test('export: a negative control: a wrong width, a wrong weight and a broken checksum are caught', async () => {
  const { built, expected, font, tree } = await loadFixture();
  // Width: shift one advance and the comparison sees it.
  const want = expected['Exp-Medium.ttf'];
  const got = describe(ours(built, 'Exp-Medium.ttf').bytes);
  assert.notEqual(got.glyphs.H.advance + 1, want.glyphs.H.advance);
  // Weights: the Medium instance built at the wrong location differs from fontmake's.
  const t = exportTargets(font).targets.find((x) => x.styleName === 'Medium');
  const wrong = await compileTarget(font, { ...t, location: { ...t.location, wght: t.location.wght + 6 } }, { format: 'ttf', tree, srcDir: 'src' });
  assert.notEqual(describe(wrong.bytes).glyphs.H.advance, want.glyphs.H.advance);
  // Checksum: flip one byte of a table.
  const bytes = ours(built, 'Exp-Medium.ttf').bytes.slice();
  const { records } = readSfnt(bytes);
  bytes[records.find((r) => r.tag === 'glyf').offset + 20] ^= 1;
  const { tables: t2, records: r2 } = readSfnt(bytes);
  assert.notEqual(checksum(t2.get('glyf')), r2.find((r) => r.tag === 'glyf').checksum);
});

test('export: instances read user and design coordinates through the axis map', async () => {
  const { font } = await loadFixture();
  const { targets } = exportTargets(font);
  const medium = targets.find((t) => t.styleName === 'Medium');
  assert.equal(medium.location.wght, 110); // user 500 between the 400 -> 80 and 600 -> 140 map points
  assert.equal(medium.userLocation.wght, 500);
  const bold = targets.find((t) => t.styleName === 'Bold SemiCondensed');
  assert.deepEqual(bold.location, { wght: 160, wdth: 85 });
  const r = resolveExportTarget(font, medium, {});
  assert.deepEqual(r.weights, { Regular: 0.5, SemiBold: 0.5 });
});

test('export: the sample font builds with its live ink traps drawn in, an open path left out and quadratic sources read as splines', async () => {
  const font = createSampleFont();
  const v = font.glyphs.v;
  const otf = await compileFonts(font, { format: 'otf' });
  assert.deepEqual(otf.failed, []);
  const d = describe(otf.fonts[0].bytes);
  assert.deepEqual(d.order, ['.notdef', ...Object.keys(font.glyphs)]);
  const treated = Object.values(v.layers).some((l) => l.treatments?.length);
  if (treated) {
    const plain = { ...font, glyphs: { ...font.glyphs, v: { ...v, layers: Object.fromEntries(Object.entries(v.layers).map(([k, l]) => [k, { ...l, treatments: [] }])) } } };
    const d2 = describe((await compileFonts(plain, { format: 'otf' })).fonts[0].bytes);
    assert.notEqual(d.glyphs.v.area, d2.glyphs.v.area, 'the trap cuts into the outline');
  }
  // An open path is dropped with a note; a two-off-curve TrueType spline keeps its true extent.
  const n = font.glyphs.n;
  const m0 = font.masters[0].id;
  const layer = n.layers[m0];
  const withOpen = { ...font, glyphs: { ...font.glyphs, n: { ...n, layers: { ...n.layers, [m0]: { ...layer, paths: [...layer.paths, { id: 'p99', closed: false, points: [{ id: 'n90', kind: 'node', x: 0, y: 0 }, { id: 'n91', kind: 'node', x: 10, y: 10 }] }] } } } } };
  const r = await compileFonts(withOpen, { format: 'ttf', only: font.masters[0].name });
  assert.ok(r.notes.some((x) => /open paths/.test(x)));
  const q = { id: 'pq', closed: true, points: [{ id: 'n1', kind: 'node', x: 0, y: 0 }, { id: 'h2', kind: 'handle', x: 100, y: 100 }, { id: 'h3', kind: 'handle', x: 200, y: 100 }, { id: 'n4', kind: 'node', x: 300, y: 0, ufoType: 'qcurve' }] };
  const withQ = { ...font, glyphs: { ...font.glyphs, n: { ...n, layers: { ...n.layers, [m0]: { ...layer, paths: [q] } } } } };
  const dq = describe((await compileFonts(withQ, { format: 'ttf', only: font.masters[0].name })).fonts[0].bytes);
  // The spline (0,0) (100,100) (200,100) (300,0) has an implied on-curve point at (150,100), its top; read as
  // one cubic with two handles it would peak at 75.
  assert.ok(Math.abs(dq.glyphs.n.bounds[3] - 100) <= 0.5, `yMax ${dq.glyphs.n.bounds[3]}`);
});

// ---------------------------------------------------------------- smart components

/** Signed area and bounds of glyphsLib's drawn-out contours ([x, y, 'line'|'curve'|'qcurve'|null] points). */
function refShape(contours) {
  let area = 0, b = null;
  for (const c of contours) {
    const start = c.findIndex((p) => p[2] !== null);
    const pts = [...c.slice(start), ...c.slice(0, start)];
    let off = [];
    for (let i = 1; i <= pts.length; i++) {
      const p = pts[i % pts.length];
      if (p[2] === null) { off.push(p); continue; }
      const a = pts[(i - 1 - off.length + pts.length) % pts.length];
      const P0 = P(a[0], a[1]), P3 = P(p[0], p[1]);
      const cub = off.length === 2 ? [P0, P(off[0][0], off[0][1]), P(off[1][0], off[1][1]), P3] : [P0, P(P0.x + (P3.x - P0.x) / 3, P0.y + (P3.y - P0.y) / 3), P(P0.x + (2 * (P3.x - P0.x)) / 3, P0.y + (2 * (P3.y - P0.y)) / 3), P3];
      area += cubicSignedArea(cub);
      const bb = cubicBBox(cub);
      b = b ? { xMin: Math.min(b.xMin, bb.xMin), yMin: Math.min(b.yMin, bb.yMin), xMax: Math.max(b.xMax, bb.xMax), yMax: Math.max(b.yMax, bb.yMax) } : bb;
      off = [];
    }
  }
  return { area, bounds: b && [b.xMin, b.yMin, b.xMax, b.yMax] };
}

test('export: OTF and TTF draw smart components out at each placement\'s values (GlyphsUnitTestSans3 h, m, n)', async () => {
  const { createProjectStore } = await import('../src/store/store.js');
  const { createMemoryFS } = await import('../src/store/fs.js');
  const GLYPHS = fileURLToPath(new URL('./fixtures/glyphs/', import.meta.url));
  const store = createProjectStore(createMemoryFS());
  const r = await store.importGlyphs({ bytes: await readFile(join(GLYPHS, 'GlyphsUnitTestSans3.glyphs')), fileName: 'GlyphsUnitTestSans3.glyphs' });
  const ref = JSON.parse(await readFile(join(GLYPHS, 'GlyphsUnitTestSans3.glyphs.glyphslib.json'), 'utf8'));
  const font = r.font;
  const part = font.glyphs['_part.shoulder'];
  const flat = { ...font, glyphs: { ...font.glyphs, '_part.shoulder': { ...part, axes: [] } } };
  let compared = 0;
  for (const format of ['otf', 'ttf']) {
    // Overlaps kept, so the area is the sum of glyphsLib's contours.
    const built = await compileFonts(font, { format, masters: true, keepOverlaps: true });
    const plain = await compileFonts(flat, { format, masters: true, keepOverlaps: true });
    assert.deepEqual(built.failed, []);
    for (const m of font.masters) {
      const f = built.fonts.find((x) => x.target.styleName === m.name);
      const d = describe(f.bytes), dFlat = describe(plain.fonts.find((x) => x.target.styleName === m.name).bytes);
      for (const g of ['h', 'm', 'n']) {
        const want = refShape(ref.masters[m.name].glyphs[g].contours);
        const got = d.glyphs[g];
        const at = `${format} ${m.name} ${g}`;
        assert.ok(got.bounds, `${at} is not empty`);
        const area = format === 'ttf' ? -got.area : got.area;
        assert.ok(Math.abs(area - want.area) <= Math.abs(want.area) * 0.005 + 2, `${at} area ${area} vs glyphsLib ${want.area}`);
        for (let i = 0; i < 4; i++) assert.ok(Math.abs(got.bounds[i] - want.bounds[i]) <= 1.01, `${at} bounds ${got.bounds} vs ${want.bounds}`);
        // Negative control: the part's master shape, not interpolated, is a different outline.
        const fa = format === 'ttf' ? -dFlat.glyphs[g].area : dFlat.glyphs[g].area;
        if (g === 'h') assert.ok(Math.abs(fa - want.area) > 2 || dFlat.glyphs[g].bounds.some((v, i) => Math.abs(v - want.bounds[i]) > 1.01), `${at}: the master shape should not match`);
        compared++;
      }
    }
  }
  assert.equal(compared, 18);
});

test('export: usWeightClass for a wght axis with and without a map (GlyphsUnitTestSans3: masters at 17, 90, 220)', async () => {
  const { createProjectStore } = await import('../src/store/store.js');
  const { createMemoryFS } = await import('../src/store/fs.js');
  const { weightRule, weightClassFromName } = await import('../src/export/compile.js');
  const GLYPHS = fileURLToPath(new URL('./fixtures/glyphs/', import.meta.url));
  const store = createProjectStore(createMemoryFS());
  const r = await store.importGlyphs({ bytes: await readFile(join(GLYPHS, 'GlyphsUnitTestSans3.glyphs')), fileName: 'GlyphsUnitTestSans3.glyphs' });
  const weightOf = (f) => { const os2 = readSfnt(f.bytes).tables.get('OS/2'); return new DataView(os2.buffer, os2.byteOffset, os2.byteLength).getUint16(4); };
  // As glyphsLib reads it, the instances' weight classes map the axis (100 -> 17 ... 900 -> 220), so each master gets its user value.
  const mapped = await compileFonts(r.font, { format: 'otf', masters: true });
  assert.deepEqual(Object.fromEntries(mapped.fonts.map((f) => [f.target.styleName, weightOf(f)])), { Light: 100, Regular: 400, Bold: 900 });
  // With the map taken out, the design values (17 to 220) are not weight classes, so the style names give them.
  const font = structuredClone(r.font);
  for (const a of font.designspace.axes) a.inner = '';
  font.designspace.axes[0].minimum = 17; font.designspace.axes[0].maximum = 220; font.designspace.axes[0].default = 90;
  const want = { Light: 300, Regular: 400, Bold: 700 };
  for (const format of ['otf', 'ttf']) {
    const built = await compileFonts(font, { format, masters: true });
    assert.deepEqual(built.failed, []);
    for (const f of built.fonts) {
      const w = weightOf(f);
      assert.equal(w, want[f.target.styleName], `${format} ${f.target.styleName} usWeightClass`);
      // Negative control: the master's design wght (17, 90, 220) is not what was written.
      assert.notEqual(w, font.masters.find((m) => m.name === f.target.styleName).location.wght);
    }
    assert.ok(built.notes.some((n) => /weight class comes from each style name/.test(n) && /17 to 220/.test(n)), 'the notes say which rule applied');
  }
  // The other two rules: a map gives user values; unmapped values that read as weight classes are kept.
  assert.equal(weightRule([{ tag: 'wght', inner: '<map input="400" output="90"/>', min: 17, max: 220, default: 90 }]).kind, 'map');
  assert.equal(weightRule([{ tag: 'wght', inner: '', min: 100, max: 900, default: 400 }]).kind, 'values');
  assert.equal(weightRule([{ tag: 'wght', inner: '', min: 100, max: 900, default: 120 }]).kind, 'names');
  assert.equal(weightRule([{ tag: 'wdth', inner: '', min: 75, max: 100, default: 100 }]).kind, 'none');
  assert.deepEqual(['Extra Light', 'SemiBold', 'Bold Italic', 'Black', 'Web'].map(weightClassFromName), [200, 600, 700, 900, 400]);
});

// ---------------------------------------------------------------- CFF autohinting (issue #87)

/** Stems of one direction as encoded bands (ghosts with their 20- or 21-unit band): sorted and none overlapping. */
function stemsInOrder(stems) {
  return stems.every((s, i) => i === 0 || s[0] > stems[i - 1][1]);
}

async function hintedSample({ zones = true, lib = null } = {}) {
  const font = createSampleFont();
  if (zones) for (const m of font.masters) m.zones = { baseline: -12, xHeight: 12, capHeight: 12, ascender: 12, descender: -12 };
  if (lib) Object.values(font.glyphs.n.layers)[0].lib = lib;
  return font;
}

test('autohint: the sample font gets the stems and Private DICT fontTools reads in the fixture, and the same font without autohint has none', async () => {
  const expected = JSON.parse(await readFile(join(FIXTURE, 'autohint-expected.json'), 'utf8'));
  const font = await hintedSample();
  const on = await compileFonts(font, { format: 'otf', masters: true, autohint: true, now: Date.UTC(2026, 11, 15) });
  const off = await compileFonts(font, { format: 'otf', masters: true, now: Date.UTC(2026, 11, 15) });
  assert.deepEqual(on.failed, []);
  for (const f of on.fonts) {
    const master = f.target.styleName;
    const want = expected.stemma[master];
    const got = hintsOf(f.bytes);
    // fontTools' program up to the first moveto: width, hstem operands, vstem operands, every number.
    for (const [name, prog] of Object.entries(want.glyphs)) assert.deepEqual(got.glyphs[name].prog, prog, `${master} ${name}`);
    const asDeltas = (list) => list.map((v, i, a) => (i ? v - a[i - 1] : v));
    // fontTools reads delta-encoded arrays back as absolute values; the raw DICT holds the deltas.
    assert.deepEqual(got.priv[6], asDeltas(want.private.BlueValues), 'BlueValues');
    assert.deepEqual(got.priv[7], asDeltas(want.private.OtherBlues), 'OtherBlues');
    assert.deepEqual(got.priv[1212], asDeltas(want.private.StemSnapH), 'StemSnapH');
    assert.deepEqual(got.priv[1213], asDeltas(want.private.StemSnapV), 'StemSnapV');
    assert.deepEqual(want.private.StemSnapH, want.private.StemSnapH.slice().sort((a, b) => a - b));
    assert.deepEqual(got.priv[11], [want.private.StdVW]);
    assert.deepEqual(got.priv[10], [want.private.StdHW]);
    assert.equal(got.priv[1209], undefined, 'zones of 12 units keep the default BlueScale');
    assert.deepEqual(Object.keys(got.priv).map(Number).sort((a, b) => a - b), [6, 7, 10, 11, 1212, 1213]);
    // The ghosts: a bottom ghost on the baseline and a top ghost at the x-height in v.
    assert.deepEqual(got.glyphs.v.h, [[0, 0], [500, 500]]);
    assert.deepEqual(got.glyphs.o.h.length, 2);
  }
  // o's stems are where its drawing puts them: the outer and inner extremes of the bowl.
  const bold = hintsOf(on.fonts.find((f) => f.target.styleName === 'Bold').bytes).glyphs.o;
  assert.deepEqual(bold.h, [[-12, 95], [405, 512]]);
  assert.deepEqual(bold.v, [[40, 160], [440, 560]]);
  // The negative control: without autohint no glyph has a hint operator and the Private DICT is empty.
  for (const f of off.fonts) {
    const got = hintsOf(f.bytes);
    for (const g of Object.values(got.glyphs)) assert.ok(!g.ops.some((o) => [1, 3, 18, 19, 20, 23].includes(o)));
    assert.deepEqual(got.priv, {});
  }
});

test('autohint: advances, cmap and every outline stay as they were; only CFF changes, and the build is deterministic', async () => {
  const font = await hintedSample();
  const now = Date.UTC(2026, 11, 15);
  const on = await compileFonts(font, { format: 'otf', masters: true, autohint: true, now });
  const again = await compileFonts(font, { format: 'otf', masters: true, autohint: true, now });
  const off = await compileFonts(font, { format: 'otf', masters: true, now });
  for (let i = 0; i < on.fonts.length; i++) {
    const a = readSfnt(on.fonts[i].bytes).tables, b = readSfnt(off.fonts[i].bytes).tables;
    for (const t of ['hmtx', 'cmap', 'hhea', 'OS/2', 'name', 'post', 'maxp']) assert.deepEqual(a.get(t), b.get(t), t);
    assert.notDeepEqual(a.get('CFF '), b.get('CFF '));
    const [dOn, dOff] = [describe(on.fonts[i].bytes), describe(off.fonts[i].bytes)];
    assert.deepEqual(dOn.order, dOff.order);
    assert.deepEqual(dOn.glyphs, dOff.glyphs);
    assert.deepEqual(on.fonts[i].bytes, again.fonts[i].bytes);
    assert.equal(on.fonts[i].hinted, true);
  }
});

test('autohint: every glyph of the five-master fixture gets stems sorted and apart, as Type 2 asks without hint replacement; the order check fails an overlap', async () => {
  const { tree } = await loadFixture();
  const { font } = readSources(tree, 'src/Exp.designspace');
  for (const m of font.masters) m.zones = { baseline: -15, xHeight: 15, capHeight: 15, ascender: 15, descender: -15 };
  const r = await compileFonts(font, { format: 'otf', tree, srcDir: 'src', autohint: true, now: Date.UTC(2026, 11, 15) });
  assert.deepEqual(r.failed, []);
  assert.ok(r.fonts.length >= 5);
  let stems = 0;
  for (const f of r.fonts) {
    for (const [name, g] of Object.entries(hintsOf(f.bytes).glyphs)) {
      assert.ok(stemsInOrder(g.hb) && stemsInOrder(g.vb), `${f.fileName} ${name}`);
      stems += g.h.length + g.v.length;
    }
    // StemSnapH and StemSnapV are delta lists of ascending widths: every delta after the first is positive.
    const priv = hintsOf(f.bytes).priv;
    for (const op of [1212, 1213]) assert.ok(priv[op].length > 1 && priv[op].slice(1).every((d) => d > 0), `${f.fileName} ${op}: ${priv[op]}`);
  }
  assert.ok(stems > 20, `${stems} stems`);
  // The check bites: overlapping or unsorted stems fail it.
  assert.equal(stemsInOrder([[0, 100], [90, 150]]), false);
  assert.equal(stemsInOrder([[200, 250], [0, 100]]), false);
  // A bottom ghost at 0 is the band 0..21: it overlaps a 0..10 stem, though its edge sorts first.
  assert.equal(stemsInOrder([[0, 10], [0, 21]]), false);
});

test('autohint: a font without zones, hints drawn by hand, or a TrueType export is refused with what to do next; other fonts still build', async () => {
  const none = await compileFonts(await hintedSample({ zones: false }), { format: 'otf', masters: true, autohint: true });
  assert.equal(none.fonts.length, 0);
  assert.match(none.failed[0].reason, /no overshoot zones.*setMaster.*Export without autohint/);
  const manual = await compileFonts(await hintedSample({ lib: { 'public.postscript.hints': { formatVersion: '1' } } }), { format: 'otf', masters: true, autohint: true });
  assert.ok(manual.failed.length >= 1);
  assert.match(manual.failed[0].reason, /hints drawn by hand \(n\).*Export without autohint/);
  await assert.rejects(compileFonts(await hintedSample(), { format: 'ttf', autohint: true }), /export otf only.*#44/);
  // One master with zones builds hinted; the other fails with its reason, and nothing else changes.
  const mixed = await hintedSample();
  delete mixed.masters[1].zones;
  const r = await compileFonts(mixed, { format: 'otf', masters: true, autohint: true });
  assert.deepEqual(r.fonts.map((f) => f.target.styleName), [mixed.masters[0].name]);
  assert.deepEqual(r.failed.map((f) => f.font), [mixed.masters[1].name]);
});

test('autohint: zones are preflighted (a shared line is one zone, overlapping zones join), and an instance measures its own stems while a master keeps its own StdVW', async () => {
  const font = await hintedSample();
  for (const m of font.masters) m.metrics = { ...m.metrics, ascender: 705 };
  const r = await compileFonts(font, { format: 'otf', masters: true, autohint: true });
  assert.deepEqual(r.failed, []);
  assert.deepEqual(hintsOf(r.fonts[0].bytes).priv[6], [-12, 12, 500, 12, 188, 17], 'cap height 700..712 and ascender 705..717 join as 700..717');
  const same = await hintedSample();
  for (const m of same.masters) m.metrics = { ...m.metrics, ascender: 700 };
  assert.deepEqual(hintsOf((await compileFonts(same, { format: 'otf', masters: true, autohint: true })).fonts[0].bytes).priv[6], [-12, 12, 500, 12, 188, 12]);

  const { tree } = await loadFixture();
  const exp = readSources(tree, 'src/Exp.designspace').font;
  for (const m of exp.masters) m.zones = { baseline: -15, xHeight: 15, capHeight: 15, ascender: 15, descender: -15 };
  const regular = exp.masters.find((m) => m.name === 'Regular');
  regular.ufo = { ...regular.ufo, fontinfo: { ...(regular.ufo?.fontinfo ?? {}), postscriptStdVW: ['80'] } };
  const built = await compileFonts(exp, { format: 'otf', tree, srcDir: 'src', autohint: true });
  const stdVW = Object.fromEntries(built.fonts.map((f) => [f.target.styleName, hintsOf(f.bytes).priv[11][0]]));
  assert.equal(stdVW.Regular, 80, 'a master keeps the StdVW its font info gives, read as a number');
  assert.notEqual(stdVW.Medium, 80, 'an instance measures its own stems');
});

test('autohint: a stem on a zone edge takes no ghost there, so the two never overlap', async () => {
  const font = await hintedSample();
  // A bar 10 units tall on the baseline: a stem 0..10 whose bottom edge sits in the baseline zone.
  const bar = [[50, 0], [350, 0], [350, 10], [50, 10]];
  font.glyphs.underscore = { name: 'underscore', unicodes: [0x5f], category: 'Punctuation', layers: Object.fromEntries(font.masters.map((m) => [m.id, makeLayer('underscore', m.id, 400, [{ closed: true, points: bar }])])) };
  const r = await compileFonts(font, { format: 'otf', masters: true, autohint: true });
  for (const f of r.fonts) {
    const g = hintsOf(f.bytes).glyphs.underscore;
    assert.deepEqual(g.h, [[0, 10]], `${f.fileName}: the stem, and no bottom ghost at 0`);
    assert.ok(stemsInOrder(g.hb));
  }
});

test('an export says which components are left out and which loop, in the glyphs its fonts hold', async () => {
  const { brokenPlacementNotes } = await import('../src/store/fileExport.js');
  const t = [1, 0, 0, 1, 0, 0];
  const place = (/** @type {any} */ font, /** @type {string} */ host, /** @type {string} */ base, masters = ['m-light', 'm-bold']) => {
    for (const m of masters) font.glyphs[host].layers[m] = { ...font.glyphs[host].layers[m], components: [...(font.glyphs[host].layers[m].components ?? []), { id: `c9${base}`, base, transform: t }] };
  };
  const whole = /** @type {any} */ (createSampleFont());
  place(whole, 'v', 'o');
  assert.deepEqual(brokenPlacementNotes(whole), [], 'a component that draws needs no note');

  const font = /** @type {any} */ (createSampleFont());
  place(font, 'v', 'ghost');
  place(font, 'o', 'gone', ['m-bold']);
  const missing = 'Components left out, because the glyph they place is not in the font or not in that master: ';
  assert.deepEqual(brokenPlacementNotes(font), [`${missing}o places gone (Bold); v places ghost (Light, Bold).`]);

  // A glyph the fonts leave out counts only where an exported one places it.
  const skips = (/** @type {any} */ f) => { f.designspace = { ...f.designspace, extra: ['<lib><dict><key>public.skipExportGlyphs</key><array><string>v</string></array></dict></lib>'] }; return f; };
  const hidden = skips(createSampleFont());
  place(hidden, 'v', 'ghost');
  assert.deepEqual(brokenPlacementNotes(hidden), []);
  place(hidden, 'n', 'v');
  assert.deepEqual(brokenPlacementNotes(hidden), [`${missing}v places ghost (Light, Bold).`]);

  const loop = /** @type {any} */ (createSampleFont());
  place(loop, 'v', 'v');
  assert.deepEqual(brokenPlacementNotes(loop), ['Components that lead back to their own glyph, so it comes out empty or with its shapes repeated, or the build stops: v places v (Light, Bold).']);

  // What the note says of a loop, in real builds: repeated outlines, or with none an empty glyph or a stop.
  const { compileVariable } = await import('../src/export/variable.js');
  const build = (/** @type {'otf' | 'ttf'} */ format) => compileFonts(loop, { format, masters: true });
  const size = async () => opentype.parse((await build('otf')).fonts[0].bytes.slice().buffer).charToGlyph('v').path.commands.length;
  const repeated = await size();
  assert.ok(repeated > 0);
  assert.equal((await build('ttf')).failed.length, 0);
  for (const l of Object.values(loop.glyphs.v.layers)) /** @type {any} */ (l).paths = [];
  assert.equal(await size(), 0);
  assert.match((await build('ttf')).failed[0].reason, /^v places itself through its components \(v → v\)/);
  await assert.rejects(compileVariable(loop, {}), /v places itself through its components \(v → v\)/);

  const many = /** @type {any} */ (createSampleFont());
  for (let i = 0; i < 7; i++) place(many, 'n', `gone${i}`);
  assert.match(brokenPlacementNotes(many)[0], /n places gone4 \(Light, Bold\); and 2 more, which check all lists\.$/);

  // Every font format says it, before anything is written; a UFO keeps the placement, so it does not.
  const { createSession } = await import('../src/agent/session.js');
  const { exportTools } = await import('../src/store/fileExport.js');
  const session = createSession({ font, glyph: 'v' });
  const tools = exportTools(/** @type {any} */ ({ store: {}, session, download() {}, now: () => 0, saved: { dirty: () => false, save: async () => ({}) }, proof: {}, projectId: () => 'x' }));
  for (const [format, says] of /** @type {[string, boolean][]} */ ([['otf', true], ['ttf', true], ['variable', true], ['ufo', false], ['zip', false]])) {
    const r = /** @type {any} */ (await tools.exportFont({ format, propose: true }));
    assert.equal(r.notes.some((/** @type {string} */ n) => n.startsWith(missing)), says, format);
  }
});
