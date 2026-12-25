// Variable font export. Our font is compared with what fontmake 3.12.2 built from
// the same sources (test/fixtures/export/expected-variable.json, written by
// scripts/make-variable-fixture.py): at every master, every instance and two
// locations between them, every glyph's advance, area and bounds (outlines read
// through opentype.js's gvar, avar and HVAR support, a reader independent of
// Stemma's writers) and every kerning pair and varied metric (read here, from
// the GPOS, GDEF and MVAR bytes).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readSources } from '../src/store/ufo.js';
import { compileVariable } from '../src/export/variable.js';
import { compileVariableFonts } from '../src/export/variableFonts.js';
import { packDeltas } from '../src/export/vartables.js';
import { designModel } from '../src/core/variation.js';
import { curvesToQuadratic } from '../src/export/cu2qu.js';
import { readSfnt, checksum } from '../src/export/sfnt.js';
import { cubicSignedArea, cubicBBox } from '../src/core/geometry.js';
import * as opentype from '../src/vendor/opentype/opentype.min.mjs';

const FIXTURE = fileURLToPath(new URL('./fixtures/export/', import.meta.url));
const NOW = Date.UTC(2026, 11, 11);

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
  const expected = JSON.parse(await readFile(join(FIXTURE, 'expected-variable.json'), 'utf8'));
  const built = await compileVariable(font, { tree, srcDir: 'src', now: NOW });
  fixture = { tree, font, expected, built };
  return fixture;
}

const P = (x, y) => ({ x, y });

/** A glyph's outline as cubics (lines and quadratics raised exactly), from opentype.js path commands in font units. */
function cubicsOf(commands) {
  const out = [];
  let cur = null, start = null;
  const line = (a, b) => [a, P(a.x + (b.x - a.x) / 3, a.y + (b.y - a.y) / 3), P(a.x + (2 * (b.x - a.x)) / 3, a.y + (2 * (b.y - a.y)) / 3), b];
  for (const c of commands) {
    if (c.type === 'M') { cur = start = P(c.x, c.y); }
    else if (c.type === 'L') { out.push(line(cur, P(c.x, c.y))); cur = P(c.x, c.y); }
    else if (c.type === 'C') { out.push([cur, P(c.x1, c.y1), P(c.x2, c.y2), P(c.x, c.y)]); cur = P(c.x, c.y); }
    else if (c.type === 'Q') { const e = P(c.x, c.y), q = P(c.x1, c.y1); out.push([cur, P(cur.x + (2 / 3) * (q.x - cur.x), cur.y + (2 / 3) * (q.y - cur.y)), P(e.x + (2 / 3) * (q.x - e.x), e.y + (2 / 3) * (q.y - e.y)), e]); cur = e; }
    else if (c.type === 'Z') { if (cur && (cur.x !== start.x || cur.y !== start.y)) out.push(line(cur, start)); cur = start; }
  }
  return out;
}

// ---------------------------------------------------------------- a small reader for what opentype.js does not vary

const u16 = (b, o) => (b[o] << 8) | b[o + 1];
const i16 = (b, o) => { const v = u16(b, o); return v & 0x8000 ? v - 0x10000 : v; };
const u32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
const f2 = (b, o) => i16(b, o) / 16384;
const tagAt = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

function readFvar(b) {
  const axisCount = u16(b, 8), instanceCount = u16(b, 12), instanceSize = u16(b, 14);
  const axes = [];
  for (let i = 0; i < axisCount; i++) {
    const o = 16 + i * 20;
    axes.push({ tag: tagAt(b, o), min: u32(b, o + 4) / 65536, default: u32(b, o + 8) / 65536, max: u32(b, o + 12) / 65536, nameID: u16(b, o + 18) });
  }
  const instances = [];
  for (let i = 0; i < instanceCount; i++) {
    const o = 16 + axisCount * 20 + i * instanceSize;
    instances.push({ nameID: u16(b, o), coords: Object.fromEntries(axes.map((a, k) => [a.tag, u32(b, o + 4 + k * 4) / 65536])) });
  }
  return { axes, instances };
}

function readAvar(b, axes) {
  const out = {};
  let o = 8;
  for (const a of axes) {
    const n = u16(b, o); o += 2;
    out[a.tag] = [];
    for (let i = 0; i < n; i++, o += 4) out[a.tag].push([f2(b, o), f2(b, o + 2)]);
  }
  return out;
}

/** User location -> normalized, through fvar and avar. */
function normalize(loc, fvar, avar) {
  return fvar.axes.map((a) => {
    const v = Math.max(a.min, Math.min(a.max, loc[a.tag] ?? a.default));
    let n = v < a.default ? (v - a.default) / (a.default - a.min) : v > a.default ? (v - a.default) / (a.max - a.default) : 0;
    const seg = avar?.[a.tag];
    if (seg) {
      for (let i = 1; i < seg.length; i++) {
        const [x0, y0] = seg[i - 1], [x1, y1] = seg[i];
        if (n <= x1) { n = y0 + ((n - x0) / (x1 - x0)) * (y1 - y0); break; }
      }
    }
    return Math.round(n * 16384) / 16384;
  });
}

/** An item variation store at offset o: (outer, inner, coords) -> the delta at those coordinates. */
function varStore(b, o) {
  const rl = o + u32(b, o + 2), dataCount = u16(b, o + 6);
  const axisCount = u16(b, rl), regionCount = u16(b, rl + 2);
  const regions = [];
  for (let r = 0; r < regionCount; r++) {
    regions.push(Array.from({ length: axisCount }, (_, a) => { const p = rl + 4 + (r * axisCount + a) * 6; return [f2(b, p), f2(b, p + 2), f2(b, p + 4)]; }));
  }
  const scalar = (reg, coords) => reg.reduce((s, [lo, peak, hi], a) => {
    const v = coords[a];
    if (peak === 0 || v === peak) return s;
    if (v <= lo || v >= hi) return 0;
    return s * (v < peak ? (v - lo) / (peak - lo) : (hi - v) / (hi - peak));
  }, 1);
  const data = Array.from({ length: dataCount }, (_, k) => o + u32(b, o + 8 + k * 4));
  return (outer, inner, coords) => {
    const d = data[outer];
    const words = u16(b, d + 2), n = u16(b, d + 4);
    const idx = Array.from({ length: n }, (_, i) => u16(b, d + 6 + i * 2));
    let p = d + 6 + n * 2 + inner * (words * 2 + (n - words));
    let total = 0;
    idx.forEach((r, i) => {
      const delta = i < words ? i16(b, p) : ((b[p] << 24) >> 24);
      p += i < words ? 2 : 1;
      total += delta * scalar(regions[r], coords);
    });
    return total;
  };
}

/** Kerning at normalized coords: PairPos format 1 x advances plus their VariationIndex deltas. */
function kerningAt(tables, order, coords) {
  const gpos = tables.get('GPOS'), gdef = tables.get('GDEF');
  if (!gpos) return {};
  const store = gdef && u16(gdef, 2) >= 3 && u32(gdef, 14) ? varStore(gdef, u32(gdef, 14)) : null;
  const out = {};
  const ll = u16(gpos, 8);
  for (let l = 0; l < u16(gpos, ll); l++) {
    const lk = ll + u16(gpos, ll + 2 + l * 2);
    const type = u16(gpos, lk);
    for (let s = 0; s < u16(gpos, lk + 4); s++) {
      let st = lk + u16(gpos, lk + 6 + s * 2);
      if (type === 9) st += u32(gpos, st + 4);
      assert.equal(u16(gpos, st), 1, 'PairPos format 1');
      const cov = st + u16(gpos, st + 2), vf1 = u16(gpos, st + 4);
      const firsts = Array.from({ length: u16(gpos, cov + 2) }, (_, i) => u16(gpos, cov + 4 + i * 2));
      firsts.forEach((g1, i) => {
        const ps = st + u16(gpos, st + 10 + i * 2);
        const rec = 2 + 2 + (vf1 & 0x40 ? 2 : 0);
        for (let r = 0; r < u16(gpos, ps); r++) {
          const at = ps + 2 + r * rec;
          let v = i16(gpos, at + 2);
          if (vf1 & 0x40) {
            const dev = u16(gpos, at + 4);
            if (dev) {
              const d = ps + dev; // from the start of the PairSet
              assert.equal(u16(gpos, d + 4), 0x8000, 'a VariationIndex table');
              v += store(u16(gpos, d), u16(gpos, d + 2), coords);
            }
          }
          v = Math.floor(v + 0.5);
          if (v) out[`${order[g1]} ${order[u16(gpos, at)]}`] = v;
        }
      });
    }
  }
  return out;
}

/** MVAR value deltas by tag at normalized coords. */
function mvarAt(tables, coords) {
  const b = tables.get('MVAR');
  if (!b) return {};
  const store = varStore(b, u16(b, 10));
  const out = {};
  for (let i = 0; i < u16(b, 8); i++) {
    const o = 12 + i * u16(b, 6);
    out[tagAt(b, o)] = store(u16(b, o + 4), u16(b, o + 6), coords);
  }
  return out;
}

function parse(bytes) {
  return opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

/** What our font gives at one user location, in expected-variable.json's shape. */
function describeAt(bytes, loc) {
  const f = parse(bytes);
  const { tables } = readSfnt(bytes);
  const fvar = readFvar(tables.get('fvar'));
  const avar = tables.has('avar') ? readAvar(tables.get('avar'), fvar.axes) : null;
  const coords = normalize(loc, fvar, avar);
  const order = [], glyphs = {};
  // Advances through HVAR (implicit mapping: outer 0, inner glyph id), rounded as fontTools rounds;
  // opentype.js's own varied advance can land a unit lower on a half.
  const hvar = tables.get('HVAR');
  const advStore = varStore(hvar, u32(hvar, 4));
  for (let i = 0; i < f.glyphs.length; i++) {
    const g = f.glyphs.get(i);
    const advance = Math.floor(g.advanceWidth + advStore(0, i, coords) + 0.5); // before getTransform, which sets advanceWidth
    const t = f.variation.getTransform(g, loc);
    order.push(g.name);
    let area = 0, b = null;
    for (const c of cubicsOf(t.path.commands)) {
      area += cubicSignedArea(c);
      const bb = cubicBBox(c);
      b = b ? { xMin: Math.min(b.xMin, bb.xMin), yMin: Math.min(b.yMin, bb.yMin), xMax: Math.max(b.xMax, bb.xMax), yMax: Math.max(b.yMax, bb.yMax) } : bb;
    }
    assert.ok(Math.abs(advance - t.advanceWidth) <= 1, `${JSON.stringify(loc)} ${g.name}: opentype.js varies the advance to ${t.advanceWidth}, HVAR to ${advance}`);
    glyphs[g.name] = { advance, area, bounds: b && [b.xMin, b.yMin, b.xMax, b.yMax] };
  }
  const mv = mvarAt(tables, coords);
  const r = (v) => Math.floor(v + 0.5);
  const metrics = {
    strikeoutSize: r(f.tables.os2.yStrikeoutSize + (mv.strs ?? 0)), underlineThickness: r(f.tables.post.underlineThickness + (mv.unds ?? 0)),
    xHeight: r(f.tables.os2.sxHeight + (mv.xhgt ?? 0)), hheaAscender: r(f.tables.hhea.ascender + (mv.hasc ?? 0)),
  };
  return { order, glyphs, kerning: kerningAt(tables, order, coords), metrics, fvar, avar, tables };
}

function compareAt(bytes, want) {
  const got = describeAt(bytes, want.location);
  const where = JSON.stringify(want.location);
  assert.deepEqual(Object.keys(got.glyphs), Object.keys(want.glyphs).sort((a, b) => got.order.indexOf(a) - got.order.indexOf(b)), `${where}: glyphs`);
  for (const [name, w] of Object.entries(want.glyphs)) {
    const g = got.glyphs[name];
    assert.equal(g.advance, w.advance, `${where} ${name}: advance`);
    assert.equal(!!g.bounds, !!w.bounds, `${where} ${name}: has an outline`);
    if (!w.bounds) continue;
    // Both fonts round each master's points, then their deltas; a point can land a unit apart.
    g.bounds.forEach((v, i) => assert.ok(Math.abs(v - w.bounds[i]) <= 1.01, `${where} ${name}: bounds ${g.bounds} vs ${w.bounds}`));
    // fontmake keeps a mirrored component as a composite, whose area runs the other way.
    assert.ok(Math.abs(Math.abs(g.area) - Math.abs(w.area)) <= Math.max(3, Math.abs(w.area) * 0.005), `${where} ${name}: area ${g.area} vs ${w.area}`);
  }
  assert.deepEqual(got.kerning, want.kerning, `${where}: kerning`);
  assert.deepEqual(got.metrics, want.metrics, `${where}: metrics`);
}

// ---------------------------------------------------------------- tests

test('variable export: packed deltas decode back to the deltas, in zero, byte and word runs', () => {
  const decode = (b, n) => {
    const out = [];
    let o = 0;
    while (out.length < n) {
      const c = b[o++], count = (c & 0x3f) + 1;
      for (let i = 0; i < count; i++) {
        if (c & 0x80) out.push(0);
        else if (c & 0x40) { out.push(i16(b, o)); o += 2; }
        else out.push((b[o++] << 24) >> 24);
      }
    }
    assert.equal(o, b.length, 'no bytes left over');
    return out;
  };
  const cases = [[], [0], [1, -1, 0, 5], [300, -300, 2, 0, 0, 0, -129, 127, -128], Array.from({ length: 150 }, (_, i) => (i % 7 ? i * 3 - 200 : 0)), new Array(130).fill(0)];
  for (const c of cases) assert.deepEqual(decode(packDeltas(c), c.length), c);
});

test('variable export: deltas from the model add back up to every master', () => {
  const axes = [{ tag: 'wght', min: 40, default: 80, max: 200 }, { tag: 'wdth', min: 75, default: 100, max: 100 }];
  const locs = [{ wght: 80, wdth: 100 }, { wght: 140, wdth: 100 }, { wght: 200, wdth: 100 }, { wght: 80, wdth: 75 }, { wght: 200, wdth: 75 }];
  const m = designModel(locs, axes);
  const values = [100, 131, 177, 90, 150];
  const d = m.deltas(values, (v) => Math.floor(v + 0.5));
  locs.forEach((loc, i) => {
    const norm = { wght: loc.wght < 80 ? (loc.wght - 80) / 40 : (loc.wght - 80) / 120, wdth: (loc.wdth - 100) / 25 };
    const at = m.supports.reduce((s, sup, k) => {
      let sc = 1;
      for (const [axis, [lo, pk, hi]] of Object.entries(sup)) {
        const v = norm[axis] ?? 0;
        if (v === pk) continue;
        if (v <= lo || v >= hi) { sc = 0; break; }
        sc *= v < pk ? (v - lo) / (pk - lo) : (hi - v) / (hi - pk);
      }
      return s + sc * d[k];
    }, 0);
    assert.equal(at, values[i], `master ${i}`);
  });
});

test('variable export: compatible quadratics have the same points in every master and stay within the error', () => {
  const a = [[0, 0], [0, 300], [200, 500], [500, 500]], b = [[0, 0], [0, 100], [400, 500], [500, 500]];
  const [qa, qb] = curvesToQuadratic([a, b], 1);
  assert.equal(qa.length, qb.length);
  assert.ok(qa.length > 3, 'b needs more than one quadratic, so a gets as many');
  assert.deepEqual(qa[0], a[0]); assert.deepEqual(qa.at(-1), a[3]);
});

test('variable export: the fixture builds one font with the tables fontmake writes', async () => {
  const { built, expected } = await loadFixture();
  assert.equal(built.font.fileName, expected.fileName);
  const { tables, records } = readSfnt(built.font.bytes);
  assert.deepEqual([...tables.keys()].sort(), expected.tables);
  for (const r of records) if (r.tag !== 'head') assert.equal(r.checksum, checksum(tables.get(r.tag)), `${r.tag} checksum`);
  assert.equal(checksum(built.font.bytes), 0xb1b0afba, 'whole-font checksum');
  const f = parse(built.font.bytes);
  assert.deepEqual(Array.from({ length: f.glyphs.length }, (_, i) => f.glyphs.get(i).name), expected.glyphOrder);
  assert.ok(built.notes.some((n) => /Overlapping paths are kept/.test(n)));
  assert.ok(built.notes.some((n) => /skipExportGlyphs/.test(n)));
});

test('variable export: fvar axes and named instances, avar and STAT axes match fontmake; STAT values come from the instances', async () => {
  const { built, expected } = await loadFixture();
  const got = describeAt(built.font.bytes, {});
  const names = readNames(got.tables.get('name'));
  assert.deepEqual(got.fvar.axes.map((a) => ({ tag: a.tag, min: a.min, default: a.default, max: a.max, name: names[a.nameID] })), expected.axes);
  assert.deepEqual(got.fvar.instances.map((i) => ({ name: names[i.nameID], coords: i.coords })), expected.instances);
  const round4 = (s) => s.map(([a, b]) => [Math.round(a * 16384), Math.round(b * 16384)]);
  for (const [tag, seg] of Object.entries(expected.avar)) assert.deepEqual(round4(got.avar[tag]), round4(seg), `avar ${tag}`);
  const stat = got.tables.get('STAT');
  assert.equal(u16(stat, 2), 1, 'STAT 1.1');
  assert.deepEqual(Array.from({ length: u16(stat, 6) }, (_, i) => tagAt(stat, 20 + i * 8)), expected.stat.axes);
  assert.equal(u16(stat, 18), expected.stat.elidedFallbackNameID);
  // fontmake writes no axis values with no designspace labels (expected.stat.axisValues is 0); Stemma names
  // them from the named instances (Medium, Bold SemiCondensed, Heavy Condensed), with the defaults elidable.
  assert.equal(expected.stat.axisValues, 0);
  const at = u32(stat, 14);
  const values = Array.from({ length: u16(stat, 12) }, (_, i) => {
    const o = at + u16(stat, at + i * 2);
    const fixed = (p) => ((u16(stat, p) << 16) | u16(stat, p + 2)) / 65536;
    return [u16(stat, o), tagAt(stat, 20 + u16(stat, o + 2) * 8), u16(stat, o + 4), names[u16(stat, o + 6)], fixed(o + 8), ...(u16(stat, o) === 3 ? [fixed(o + 12)] : [])];
  });
  assert.deepEqual(values, [
    [3, 'wght', 2, 'Regular', 400, 700], [1, 'wght', 0, 'Medium', 500], [1, 'wght', 0, 'Bold', 700], [1, 'wght', 0, 'Heavy', 800],
    [1, 'wdth', 0, 'Condensed', 75], [1, 'wdth', 0, 'SemiCondensed', 85], [1, 'wdth', 2, 'Normal', 100],
  ]);
});

function readNames(b) {
  const n = u16(b, 2), so = u16(b, 4), out = {};
  for (let i = 0; i < n; i++) {
    const o = 6 + i * 12;
    const id = u16(b, o + 6), len = u16(b, o + 8), off = u16(b, o + 10);
    let s = '';
    for (let k = 0; k < len; k += 2) s += String.fromCharCode(u16(b, so + off + k));
    out[id] = s;
  }
  return out;
}

test('variable export: outlines, advances, kerning and metrics match fontmake at masters, instances and between', async () => {
  const { built, expected } = await loadFixture();
  for (const want of expected.locations) compareAt(built.font.bytes, want);
});

test('variable export: a negative control: without the axis map, the Medium instance comes out wrong', async () => {
  const { tree, expected } = await loadFixture();
  // The same sources with the wght <map> taken out: masters stay where they are, but user 500 lands elsewhere.
  const ds = new TextDecoder().decode(tree.get('src/Exp.designspace')).replace(/<map [^>]*\/>/g, '');
  const t2 = new Map(tree); t2.set('src/Exp.designspace', new TextEncoder().encode(ds));
  const { font } = readSources(t2, 'src/Exp.designspace');
  const wrong = await compileVariable(font, { tree: t2, srcDir: 'src', now: NOW });
  const medium = expected.locations.find((l) => l.location.wght === 500 && l.location.wdth === 100);
  assert.throws(() => compareAt(wrong.font.bytes, medium));
  // And a font missing its kerning deltas: compare kerning at the Black master against the default's values.
  const black = expected.locations.find((l) => l.location.wght === 900 && l.location.wdth === 100);
  const regular = expected.locations.find((l) => l.location.wght === 400 && l.location.wdth === 100);
  assert.notDeepEqual(black.kerning, regular.kerning, 'the fixture kerning varies, so the kerning check can fail');
});

test('variable export: a glyph missing from one master varies between the masters that have it', async () => {
  const { tree, font } = await loadFixture();
  const f2 = structuredClone(font);
  const semi = f2.masters.find((m) => m.name === 'SemiBold');
  delete f2.glyphs.O.layers[semi.id];
  const r = await compileVariable(f2, { tree, srcDir: 'src', now: NOW });
  assert.ok(r.notes.some((n) => /1 glyph is missing from some masters/.test(n)));
  // O at SemiBold's location now comes from Regular and Black alone, so it differs from the full font's O there.
  const full = describeAt((await loadFixture()).built.font.bytes, { wght: 600, wdth: 100 });
  const sparse = describeAt(r.font.bytes, { wght: 600, wdth: 100 });
  assert.notDeepEqual(sparse.glyphs.O.bounds, full.glyphs.O.bounds);
  // Every other glyph is unchanged, and O still matches at the masters it has.
  assert.deepEqual(sparse.glyphs.H, full.glyphs.H);
  const black = (await loadFixture()).expected.locations.find((l) => l.location.wght === 900 && l.location.wdth === 100);
  const gotBlack = describeAt(r.font.bytes, black.location);
  black.glyphs.O.bounds.forEach((v, i) => assert.ok(Math.abs(v - gotBlack.glyphs.O.bounds[i]) <= 1.01));
});

test('variable export: incompatible masters and a single master are refused with the reason', async () => {
  const { tree, font } = await loadFixture();
  const f2 = structuredClone(font);
  const black = f2.masters.find((m) => m.name === 'Black');
  f2.glyphs.H.layers[black.id].paths.pop();
  // H and the glyphs built from it with outlines of their own (decomposed) are listed, with the path counts.
  await assert.rejects(compileVariable(f2, { tree, srcDir: 'src', now: NOW }), /4 glyphs are not compatible between the masters: H \(3 \/ 3 \/ 2 \/ 3 \/ 3 closed paths in the masters\), Hflip/);
  const one = structuredClone(font);
  one.masters = one.masters.filter((m) => m.id === one.defaultMaster || m === one.masters[0]).slice(0, 1);
  await assert.rejects(compileVariable(one, { tree, srcDir: 'src', now: NOW }), /at least two masters/);
});

test('variable export: a path reversed in one master is refused, one started elsewhere is noted, each with the fix (#524)', async () => {
  const { tree, font } = await loadFixture();
  const { registry } = await import('../src/kernel/index.js');
  const names = font.masters.map((/** @type {any} */ m) => m.name);
  const others = (/** @type {string[]} */ odd) => names.filter((/** @type {string} */ n) => !odd.includes(n)).join(', ');
  /** The font exported with an op run on H's first path in some masters. @param {string[]} masters @param {string} op @param {(path: any) => any} args @param {any[]} [keep] */
  const withH = (masters, op, args, keep = font.masters) => {
    const f = structuredClone(font);
    for (const m of f.masters.filter((/** @type {any} */ x) => masters.includes(x.name))) {
      const l = f.glyphs.H.layers[m.id];
      f.glyphs.H.layers[m.id] = registry.get(op).fn(l, args(l.paths[0]), {}).layer;
    }
    f.masters = f.masters.filter((/** @type {any} */ m) => keep.some((k) => k.id === m.id));
    return compileVariable(f, { tree, srcDir: 'src', now: NOW });
  };
  /** @param {Promise<any>} run @param {string} text */
  const refused = (run, text) => assert.rejects(run, (/** @type {Error} */ e) => { assert.ok(e.message.includes(text), e.message); return true; });
  const reverse = (/** @type {any} */ p) => ({ path: p.id });
  const id = font.glyphs.H.layers[font.masters[0].id].paths[0].id;
  // The one odd master is named, also where it comes first and the rest are compared with it.
  for (const odd of ['Black', names[0]]) await refused(withH([odd], 'reversePath', reverse), `H (path ${id} runs the other way in ${odd} than in ${others([odd])}; reverse it there)`);
  // Hflip draws H through a component it decomposes: the component is named, not a path Hflip lacks.
  await refused(withH(['Black'], 'reversePath', reverse), `(path ${id} of its component H runs the other way in Black`);
  // A node more in one master is named as that, before any pairing.
  await refused(withH(['Black'], 'insertNode', (p) => ({ segment: `s${p.points[1].id.slice(1)}` })), 'H (path 1 has a line in one master where another has a curve, or more segments)');
  const second = (/** @type {any} */ p) => ({ id: p.points.filter((/** @type {any} */ q) => q.kind === 'node')[1].id });
  for (const odd of ['Black', names[0]]) {
    const { notes } = await withH([odd], 'setStartNode', second);
    assert.deepEqual(notes.filter((/** @type {string} */ n) => n.startsWith('H: ') && n.includes('another node')), [`H: path ${id} starts at another node in ${odd} than in ${others([odd])}, so it distorts between them; set its start node there.`]);
  }
  assert.ok(!(await loadFixture()).built.notes.some((/** @type {string} */ n) => /another node/.test(n)), 'no note where the starts agree');
});

test('variable export: with two masters, neither is said to be the wrong one (#524)', async () => {
  const { registry } = await import('../src/kernel/index.js');
  const { makeLayer } = await import('../src/core/model.js');
  const metrics = { ascender: 750, descender: -250, xHeight: 500, capHeight: 700 };
  const L = (/** @type {number} */ x) => [[0, 0], [x, 0], [x, 100], [100, 100], [100, 500], [0, 500]];
  const layer = (/** @type {string} */ m, /** @type {number} */ x) => makeLayer('L', m, x + 50, [{ closed: true, points: L(x) }]);
  const bold = layer('b', 400);
  const font = {
    familyName: 'Two', unitsPerEm: 1000, rev: 0,
    masters: [{ id: 'a', name: 'Light', location: { wght: 100 }, metrics }, { id: 'b', name: 'Bold', location: { wght: 900 }, metrics }],
    glyphs: { L: { name: 'L', unicodes: [76], layers: { a: layer('a', 300), b: registry.get('reversePath').fn(bold, { path: bold.paths[0].id }, {}).layer } } },
  };
  await assert.rejects(compileVariable(font), /L \(path p1 runs the other way in Bold than in Light; reverse it in one of them\)/);
});

test('variable export: a Glyphs file with smart components builds, drawn out at each master (GlyphsUnitTestSans3 h, m, n)', async () => {
  const { createProjectStore } = await import('../src/store/store.js');
  const { createMemoryFS } = await import('../src/store/fs.js');
  const GLYPHS = fileURLToPath(new URL('./fixtures/glyphs/', import.meta.url));
  const store = createProjectStore(createMemoryFS());
  const r = await store.importGlyphs({ bytes: await readFile(join(GLYPHS, 'GlyphsUnitTestSans3.glyphs')), fileName: 'GlyphsUnitTestSans3.glyphs' });
  const ref = JSON.parse(await readFile(join(GLYPHS, 'GlyphsUnitTestSans3.glyphs.glyphslib.json'), 'utf8'));
  const ex = await store.exportFile({ projectId: r.projectId, format: 'variable' });
  assert.equal(ex.fileName, 'GlyphsUnitTestSans-VF.ttf');
  // The instances' weight classes give the axis its map, as glyphsLib reads them: user 100 to 900, no design-values note.
  assert.ok(!ex.notes.some((n) => /weight axis has no axis map/.test(n)), ex.notes.join('\n'));
  const userAt = Object.fromEntries((r.font.designspace.axes[0].inner.match(/<map [^>]+>/g) ?? []).map((t) => [Number(/output="([^"]+)"/.exec(t)[1]), Number(/input="([^"]+)"/.exec(t)[1])]));
  assert.deepEqual(r.font.masters.map((m) => userAt[m.location.wght]), [100, 400, 900]);
  let compared = 0;
  for (const m of r.font.masters) {
    const got = describeAt(ex.bytes, { wght: userAt[m.location.wght] });
    for (const g of ['h', 'm', 'n']) {
      // glyphsLib's drawn-out contours, as cubics and lines: area and bounds against the variable font's at this master.
      const want = ref.masters[m.name].glyphs[g].contours;
      let area = 0, b = null;
      for (const c of want) {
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
          b = b ? [Math.min(b[0], bb.xMin), Math.min(b[1], bb.yMin), Math.max(b[2], bb.xMax), Math.max(b[3], bb.yMax)] : [bb.xMin, bb.yMin, bb.xMax, bb.yMax];
          off = [];
        }
      }
      const at = `${m.name} ${g}`;
      // TrueType outer contours run clockwise, so the area's sign flips.
      assert.ok(Math.abs(-got.glyphs[g].area - area) <= Math.abs(area) * 0.005 + 2, `${at} area ${-got.glyphs[g].area} vs glyphsLib ${area}`);
      got.glyphs[g].bounds.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= 1.01, `${at} bounds ${got.glyphs[g].bounds} vs ${b}`));
      compared++;
    }
  }
  assert.equal(compared, 9);
});

test('item variation store: past the per-table item limit, items go on into a second ItemVariationData', async () => {
  const { makeVarStore } = await import('../src/export/vartables.js');
  const { makeGDEF } = await import('../src/export/tables.js');
  const { readGDEFVariation } = await import('./support/gpos.js');
  const regions = [[[0, 1, 1]], [[-1, -1, 0]]];
  const rows = [[1, 0], [2, 0], [1, 0], [0, 300], [5, -7], [9, 9], [2, 0]];
  const store = makeVarStore(regions, rows, { maxItems: 3 });
  assert.deepEqual(store.index.map((x) => [x.outer, x.inner]), [[0, 0], [0, 1], [0, 0], [0, 2], [1, 0], [1, 1], [0, 1]], 'equal rows share an item; the fourth distinct row opens table 1');
  const gdef = makeGDEF(new Map(), store.bytes);
  for (const [loc, k] of [[1, 0], [-1, 1]]) {
    const at = readGDEFVariation(gdef, [loc]);
    assert.deepEqual(store.index.map((x) => at(x.outer, x.inner)), rows.map((r) => r[k]), `deltas read back at ${loc}`);
  }
  assert.throws(() => makeVarStore(regions, rows, { direct: true, maxItems: 3 }), /implicitly mapped/, 'HVAR\'s implicit mapping cannot split');
  // Each table lists only the regions its own items use.
  const three = [[[0, 1, 1]], [[-1, -1, 0]], [[0, 0.5, 1]]];
  const sparse = [[1, 0, 0], [2, 0, 0], [0, 0, 300], [0, 5, -200]];
  const split = makeVarStore(three, sparse, { maxItems: 2 });
  const sg = makeGDEF(new Map(), split.bytes);
  const sv = new DataView(sg.buffer, sg.byteOffset, sg.byteLength), st = sv.getUint32(14);
  assert.deepEqual([0, 1].map((k) => sv.getUint16(st + sv.getUint32(st + 8 + k * 4) + 4)), [1, 2], 'region counts per table');
  for (const loc of [1, -1, 0.5]) {
    const scal = three.map(([[lo, p, hi]]) => (loc < lo || loc > hi ? 0 : loc === p ? 1 : loc < p ? (loc - lo) / (p - lo) : (hi - loc) / (hi - p)));
    const at = readGDEFVariation(sg, [loc]);
    assert.deepEqual(split.index.map((x) => at(x.outer, x.inner)), sparse.map((r) => Math.round(r.reduce((a, d, i) => a + d * scal[i], 0))), `split deltas at ${loc}`);
  }
  assert.throws(() => makeVarStore(regions, rows, { maxItems: 0 }), /maxItems must be/);
  const one = makeVarStore(regions, rows);
  assert.ok(one.index.every((x) => x.outer === 0), 'under the limit everything stays in one table');
});

test('variable export: a synthetic font with 72,900 varying kerning pairs splits GDEF\'s store and every pair reads back at each master', async () => {
  const { setup } = await import('./support/files.js');
  const { readGDEFVariation, readKernPairs } = await import('./support/gpos.js');
  const { session: s } = setup();
  s.font.settings.agent.reviewThreshold.glyphs = 1e6;
  const N = 270;
  s.tools.edit(Array.from({ length: N }, (_, i) => ({ op: 'createGlyph', args: { glyph: `g${i}`, width: 500 } })), { why: 'Glyphs' });
  // A third master: with two, one region allows at most 65,535 distinct non-zero rows, so the limit can't be passed.
  s.tools.edit([{ op: 'addMaster', args: { name: 'Medium', location: { wght: 500 }, from: 'Light', copy: 'outlines' } }], { why: 'Medium' });
  const font = structuredClone(s.font);
  const [L, B, M] = font.masters;
  const value = { [L.id]: () => -10 };
  value[B.id] = (k) => -10 - (k % 30000);
  value[M.id] = (k) => -10 - Math.floor(k / 30000) * 7 - Math.floor((k % 30000) / 2);
  for (const m of font.masters) {
    m.kerning = {};
    for (let i = 0; i < N; i++) { m.kerning[`g${i}`] = {}; for (let j = 0; j < N; j++) m.kerning[`g${i}`][`g${j}`] = value[m.id](i * N + j + 1); }
  }
  assert.equal(L.id, 'm-light');
  const v = await compileVariable(font, { now: NOW });
  assert.equal(v.font.kernPairs, N * N);
  const { tables } = readSfnt(v.font.bytes);
  const gdef = tables.get('GDEF');
  const dv = new DataView(gdef.buffer, gdef.byteOffset, gdef.byteLength);
  const store = dv.getUint32(14);
  assert.equal(dv.getUint16(store + 6), 2, 'two ItemVariationData tables');
  assert.equal(dv.getUint16(store + dv.getUint32(store + 8)), 65535, 'the first is full');
  const gid = new Map(['.notdef', ...Object.keys(font.glyphs)].map((n, i) => [n, i]));
  for (const m of font.masters) {
    const norm = { 300: 0, 500: 0.5, 700: 1 }[m.location.wght];
    const kern = readKernPairs(tables.get('GPOS'), readGDEFVariation(gdef, [norm]));
    let bad = 0;
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) if (kern.get(`${gid.get(`g${i}`)} ${gid.get(`g${j}`)}`) !== value[m.id](i * N + j + 1)) bad++;
    assert.equal(bad, 0, `${m.name}: every pair`);
  }
});

// #88 part 2: a Width family turned into a separate Height experiment. The copy gets its own name
// and folder, takes one drawing into both masters, shortens one, retags wdth to HGHT and swaps the
// endpoints in one edit; the variable binary is then read back independently at HGHT 25, 62.5, 100.
test('#88: Width to Height in a project copy: one-edit retag and swap, HGHT 25/62.5/100 give stem tops 120/310/500 on 156', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const { runCommand } = await import('../src/agent/cli.js');
  const { makeLayer } = await import('../src/core/model.js');
  const { createMemoryFS } = await import('../src/store/fs.js');
  const { saveProject, loadProject } = await import('../src/store/project.js');
  const metrics = { ascender: 750, capHeight: 700, xHeight: 500, baseline: 0, descender: -250 };
  const rect = (x, y, w, h) => ({ closed: true, points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] });
  const widths = {
    familyName: 'Widths', unitsPerEm: 1000, rev: 0, defaultMaster: 'Condensed',
    masters: [
      { id: 'Condensed', name: 'Condensed', location: { wdth: 25 }, metrics: { ...metrics } },
      { id: 'Wide', name: 'Wide', location: { wdth: 100 }, metrics: { ...metrics } },
    ],
    designspace: { axes: [{ id: 'axis1', tag: 'wdth', name: 'Width', minimum: 25, default: 25, maximum: 100, inner: '' }], instances: [
      { name: 'SemiCondensed', familyName: 'Widths', styleName: 'SemiCondensed', location: { wdth: { user: 50 } }, extra: [] },
      { name: 'Medium', familyName: 'Widths', styleName: 'Medium', location: { wdth: { user: 75 } }, extra: [] },
    ], extra: [], extraSources: [] },
    glyphs: { i: { name: 'i', unicodes: [0x69], layers: {
      Condensed: makeLayer('i', 'Condensed', 156, [rect(26, 0, 106, 500)]),
      Wide: makeLayer('i', 'Wide', 600, [rect(100, 0, 400, 500)]),
    } } },
  };
  const fs = createMemoryFS();
  await saveProject(fs, widths, { now: NOW });
  const originalFiles = new Map(await Promise.all((await fs.list()).map(async (p) => [p, Buffer.from(await fs.read(p)).toString('base64')])));

  // The copy: its own family name, so its own folder; the original is never relinked.
  const s = createSession({ font: (await loadProject(fs)).font, master: 'Wide' });
  // There is no copy command yet (listed in the decision): unlinking the loaded font stands in for it,
  // and setFamilyName then gives the copy its own folder name and its instances their family.
  delete s.font.project;
  const edit = (steps, why, opts = '') => runCommand(s, `edit ${JSON.stringify(steps)}${opts} -- ${why}`);
  await edit([{ op: 'setFamilyName', args: { familyName: 'Heights' } }], 'A separate Height experiment');
  // Both masters take the narrow drawing with its bearings, then Wide's stem top comes down 380.
  const t = await edit([{ op: 'setLayerFrom', args: { from: 'Condensed', to: 'Wide', take: 'bearings' }, glyph: 'i' }], 'Narrow drawing in Wide too');
  await runCommand(s, `accept ${t.proposal}`);
  await edit([{ op: 'transformPoints', args: { ids: ['n4', 'n5'], matrix: [1, 0, 0, 1, 0, -380] }, glyph: 'i', master: 'Wide' }], 'Short stem');
  await edit([{ op: 'setMaster', args: { master: 'Wide', metrics: { xHeight: 120 } } }], 'Short x-height');
  const geometry = JSON.stringify(s.font.glyphs);

  // Negative control: before the retag and swap, the low end of the axis is still the tall drawing.
  const unswapped = (await compileVariable(s.font, { now: NOW })).font.bytes;
  assert.equal(Math.round(describeAt(unswapped, { wdth: 25 }).glyphs.i.bounds[3]), 500);
  // A label-only draft leaves geometry and the old tag alone.
  await edit([{ op: 'setAxis', args: { axis: 'wdth', name: 'Height (draft)' } }], 'Label only');
  assert.equal(s.font.designspace.axes[0].name, 'Height (draft)');
  assert.deepEqual(readFvar(readSfnt((await compileVariable(s.font, { now: NOW })).font.bytes).tables.get('fvar')).axes.map((a) => a.tag), ['wdth'], 'the draft still exports the old tag');
  assert.equal(s.font.designspace.axes[0].tag, 'wdth');
  assert.equal(JSON.stringify(s.font.glyphs), geometry);
  await runCommand(s, 'undo');
  // A partial edit that puts Wide on Condensed's position is refused; the atomic swap is not.
  await assert.rejects(edit([{ op: 'setMaster', args: { master: 'Wide', location: { wdth: 25 } } }], 'Half a swap'), /same location/);
  assert.deepEqual(s.font.masters.map((m) => m.location), [{ wdth: 25 }, { wdth: 100 }], 'the refused half swap changed nothing');
  const r = await edit([
    { op: 'setAxis', args: { axis: 'wdth', tag: 'HGHT', name: 'Height' } },
    { op: 'setLocations', args: { masters: { Wide: { HGHT: 25 }, Condensed: { HGHT: 100 } }, defaultMaster: 'Wide' } },
  ], 'Retag Width as Height and swap the ends');
  assert.ok(r.applied, JSON.stringify(r));
  assert.deepEqual(s.font.masters.map((m) => [m.name, m.location]), [['Condensed', { HGHT: 100 }], ['Wide', { HGHT: 25 }]]);
  assert.deepEqual(s.font.designspace.instances.map((i) => [i.name, i.location]), [['SemiCondensed', { HGHT: { user: 50 } }], ['Medium', { HGHT: { user: 75 } }]], 'named targets stay at 50 and 75');
  assert.equal(JSON.stringify(s.font.glyphs), geometry, 'the retag moves no outline');
  // Undo takes back the tag and the swap together.
  const done = JSON.stringify([s.font.designspace, s.font.masters, s.font.defaultMaster]);
  await runCommand(s, 'undo');
  assert.deepEqual([s.font.designspace.axes[0].tag, s.font.designspace.axes[0].name, s.font.masters.map((m) => m.location.wdth), s.font.defaultMaster, s.font.designspace.instances.map((i) => Object.keys(i.location))], ['wdth', 'Width', [25, 100], 'Condensed', [['wdth'], ['wdth']]]);
  await runCommand(s, 'redo');
  assert.equal(JSON.stringify([s.font.designspace, s.font.masters, s.font.defaultMaster]), done, 'redo brings back the tag, the swap and the default together');

  // Save the copy beside the original, reopen it, and export both.
  await saveProject(fs, s.font, { now: NOW });
  const dirs = [...new Set((await fs.list()).map((p) => p.split('/')[0]))].sort();
  assert.deepEqual(dirs, ['Heights.stemma', 'Widths.stemma']);
  for (const [p, b64] of originalFiles) assert.equal(Buffer.from(await fs.read(p)).toString('base64'), b64, `the original keeps ${p} byte for byte`);
  const sub = (dir) => ({ list: async () => (await fs.list()).filter((p) => p.startsWith(`${dir}/`)), read: (p) => fs.read(p), write: (p, d) => fs.write(p, d), remove: (p) => fs.remove(p) });
  const heights = (await loadProject(sub('Heights.stemma'))).font;
  const original = (await loadProject(sub('Widths.stemma'))).font;
  assert.deepEqual(heights.designspace.axes.map((a) => a.tag), ['HGHT']);
  assert.ok(!JSON.stringify(heights.designspace).includes('wdth') && !JSON.stringify(heights.masters).includes('wdth'), 'no wdth mapping remains');
  assert.deepEqual(heights.designspace.instances.map((i) => [i.name, i.location]), [['SemiCondensed', { HGHT: { user: 50 } }], ['Medium', { HGHT: { user: 75 } }]]);

  const bytes = (await compileVariable(heights, { now: NOW })).font.bytes;
  const fvar = readFvar(readSfnt(bytes).tables.get('fvar'));
  assert.deepEqual(fvar.axes.map((a) => [a.tag, a.min, a.default, a.max]), [['HGHT', 25, 25, 100]]);
  assert.deepEqual(fvar.instances.map((i) => i.coords), [{ HGHT: 50 }, { HGHT: 75 }], 'the named targets stay at 50 and 75 in the binary');
  assert.deepEqual(heights.designspace.instances.map((i) => i.familyName), ['Heights', 'Heights'], 'the copy\'s instances name its own family');
  for (const [h, top] of [[25, 120], [62.5, 310], [100, 500]]) {
    const g = describeAt(bytes, { HGHT: h }).glyphs.i;
    assert.ok(Math.abs(g.bounds[3] - top) <= 1, `HGHT ${h}: stem top ${g.bounds[3]}, want ${top}`);
    assert.equal(g.advance, 156, `HGHT ${h}: advance`);
    assert.ok(Math.abs(g.bounds[1]) < 1e-9, `HGHT ${h}: baseline corners fixed`);
  }
  const wfvar = readFvar(readSfnt((await compileVariable(original, { now: NOW })).font.bytes).tables.get('fvar'));
  assert.deepEqual(wfvar.axes.map((a) => a.tag), ['wdth'], 'the original still exports as Width');
  const wide = describeAt((await compileVariable(original, { now: NOW })).font.bytes, { wdth: 100 }).glyphs.i;
  assert.deepEqual([wide.advance, Math.round(wide.bounds[3])], [600, 500], 'and its Wide drawing is the wide one');
  assert.deepEqual(original.designspace.instances.map((i) => i.familyName), ['Widths', 'Widths']);
});

test('variable export: an axis value fvar cannot hold is refused with the axis and the value, never written as another number (#923)', async () => {
  const { createSampleFont } = await import('../src/data/sampleFont.js');
  const { createSession } = await import('../src/agent/session.js'), { runCommand } = await import('../src/agent/cli.js');
  const font = createSampleFont();
  font.designspace = { axes: [{ id: 'axis1', tag: 'wght', name: 'Weight', minimum: 300, default: 300, maximum: 700, inner: '' }], instances: [], extra: [], extraSources: [] };
  const s = createSession({ font });
  const edit = (op, args) => runCommand(s, `edit ${JSON.stringify([{ op, args }])} -- Far`);
  // Minimum, default and maximum as signed 16.16, which readFvar does not read.
  const fvar = async () => {
    const b = readSfnt((await compileVariable(s.font, { now: NOW })).font.bytes).tables.get('fvar'), v = new DataView(b.buffer, b.byteOffset);
    return [4, 8, 12].map((o) => v.getInt32(v.getUint16(4) + o) / 65536);
  };
  const [, def] = await fvar();
  const to = async (wght) => { await edit('setMaster', { master: 'Bold', location: { wght } }); };
  await to(40000);
  await assert.rejects(compileVariable(s.font, { now: NOW }), /the Weight axis \(wght\) has the user value 40000 \(the place of Bold\), which a variable font cannot hold: .* rounded to 1\/65536, from -32768 to 32767\.99998\. Move Bold in the Masters pane, or give/);
  // One of several variable fonts is reported as every other fault of one is, and the wrapped font is not among the built.
  await edit('setAxis', { axis: 'wght', maximum: 40000 });
  // Far takes in Bold at 40000; Near stops at 700, where Mid is, and is still written.
  const three = createSession({ font: s.font });
  await runCommand(three, `edit ${JSON.stringify([{ op: 'addMaster', args: { name: 'Mid', from: 'Bold', location: { wght: 700 } } }])} -- Mid`);
  const described = { ...three.font, designspace: { ...three.font.designspace, extra: [...(three.font.designspace.extra ?? []), '<variable-fonts><variable-font name="Far"><axis-subsets><axis-subset name="Weight"/></axis-subsets></variable-font><variable-font name="Near"><axis-subsets><axis-subset name="Weight" usermaximum="700"/></axis-subsets></variable-font></variable-fonts>'] } };
  const several = await compileVariableFonts(described);
  assert.deepEqual(several.fonts.map((f) => f.vf.name), ['Near']);
  assert.deepEqual(several.failed.map((f) => f.font), ['Far']);
  assert.match(several.failed[0].reason, /^the Weight axis \(wght\) has the user value 40000 \(its maximum, the place of Bold\), which .* Change the axis's maximum and move Bold in/);
  await edit('setAxis', { axis: 'wght', maximum: 700 });
  // The ends of 16.16: 32768 is one too many, and so is a value that rounds to it.
  for (const v of [32768, 32767.999999]) { await to(v); await assert.rejects(compileVariable(s.font, { now: NOW }), (/** @type {Error} */ e) => e.message.includes(`has the user value ${v} (the place of Bold), which`), String(v)); }
  await to(32767.5);
  assert.deepEqual(await fvar(), [def, def, 32767.5]);
  // The low end, set on the axis itself.
  await edit('setAxis', { axis: 'wght', minimum: -32769 });
  await assert.rejects(compileVariable(s.font, { now: NOW }), /user value -32769 \(its minimum\), which .* Change the axis's minimum in the Masters pane/);
  await edit('setAxis', { axis: 'wght', minimum: -32768 });
  assert.deepEqual(await fvar(), [-32768, def, 32767.5]);
  // A design value that large is fine behind a map whose user values fit.
  await edit('setAxis', { axis: 'wght', minimum: def, maximum: 900, map: [[def, def], [900, 40000]] });
  await to(40000);
  assert.deepEqual(await fvar(), [def, def, 900]);
});

/** The sample font with its Weight axis changed. @param {any} [axis] @param {any[]} [instances] */
async function weighted(axis = {}, instances = []) {
  const { createSampleFont } = await import('../src/data/sampleFont.js');
  const font = createSampleFont();
  font.designspace = { axes: [{ id: 'axis1', tag: 'wght', name: 'Weight', minimum: 300, default: 300, maximum: 700, inner: '', ...axis }], instances, extra: [], extraSources: [] };
  return font;
}

test('variable export: an axis with no minimum or maximum, and a place that is no number, are said for what they are (#928)', async () => {
  const { createSession } = await import('../src/agent/session.js'), { runCommand } = await import('../src/agent/cli.js');
  const says = async (font, text) => {
    await assert.rejects(compileVariable(font, { now: NOW }), { message: `export variable: ${text}` });
    // One of several variable fonts says the same.
    const several = await compileVariableFonts({ ...font, designspace: { ...font.designspace, extra: ['<variable-fonts><variable-font name="One"><axis-subsets><axis-subset name="Weight"/></axis-subsets></variable-font></variable-fonts>'] } });
    assert.equal(`${several.failed[0].reason}${several.failed[0].reason.endsWith('.') ? '' : '.'}`, text);
  };
  const none = (what) => `the Weight axis (wght) has ${what}, or one that is not a number. Set it in the Masters pane.`;
  // As the reader gives a missing attribute or a word (NaN), 1e999 (Infinity), and a record made without one.
  for (const bad of [NaN, Infinity, undefined]) await says(await weighted({ maximum: bad }), none('no maximum'));
  await says(await weighted({ minimum: NaN }), none('no minimum'));
  await says(await weighted({ minimum: NaN, maximum: NaN }), none('no minimum and no maximum'));
  // With no default either, the pane is refused. The advice given instead is an edit that is taken, and the font exports after it.
  for (const [bad, said] of /** @type {[any, string][]} */ ([[{ minimum: NaN, default: NaN, maximum: NaN }, 'no minimum and no default and no maximum'], [{ default: NaN, maximum: NaN }, 'no default and no maximum']])) {
    const font = await weighted(bad);
    const { message } = await compileVariable(font, { now: NOW }).then(() => assert.fail(), (e) => e);
    assert.ok(message.includes(`has ${said}, or one`), message);
    const session = createSession({ font });
    await runCommand(session, message.slice(message.indexOf('edit setAxis'), -1));
    assert.deepEqual((await compileVariable(session.font, { now: NOW })).font.axes.length, 1);
  }
  // Every edit is refused while a second thing is no number.
  const two = await weighted({ maximum: NaN }, [{ id: 'inst1', styleName: 'Wide', attrs: {}, extra: [], location: { wght: { user: NaN } } }]);
  await says(two, 'the Weight axis (wght) has no maximum, or one that is not a number. More than this is not a number, so set them in the designspace file and open the font again.');
  const lost = await weighted();
  lost.masters[1] = { ...lost.masters[1], location: { wght: NaN } };
  await says(lost, 'the place of Bold on the Weight axis (wght) is not a number. Set it in the Masters pane.');
  lost.designspace.axes[0].maximum = NaN;
  await says(lost, 'the place of Bold on the Weight axis (wght) is not a number. More than this is not a number, so set them in the designspace file and open the font again.');
  // The default counts where no master gives it: Light has no place of its own here.
  const far = await weighted({ default: 40000 });
  far.masters[0] = { ...far.masters[0], location: {} };
  await assert.rejects(compileVariable(far, { now: NOW }), /has the user value 40000 \(its default\), which .* Give Light, the default master, a place on it in the Masters pane/);
  // With a place there, it is the master that is to move; with no default either, there is none to say.
  far.masters[0].location = { wght: 40000 };
  await assert.rejects(compileVariable(far, { now: NOW }), /\(its default, the place of Light\), which .*32767\.99998\. Move Light in the Masters pane/);
  far.masters[0].location = {};
  far.designspace.axes[0].default = NaN;
  await assert.rejects(compileVariable(far, { now: NOW }), /has no default, or one that is not a number\. .* edit setAxis axis=wght default=300 -- /);
});

test('export: an instance whose place is text is left out and named, and the rest is written, static and variable (#928)', async () => {
  const { compileFonts } = await import('../src/export/compile.js');
  const instances = [['Wide', NaN], ['Mid', 500]].map(([styleName, user], k) => ({ id: `inst${k + 1}`, styleName, attrs: {}, extra: [], location: { wght: { user } } }));
  const note = 'Instance Wide has a place on Weight (wght) that is not a number, so it is not exported.';
  // A map would give the place its last point, 700.
  for (const inner of ['', '<map input="300" output="300"/><map input="700" output="700"/>']) {
    const font = await weighted({ inner }, instances);
    const v = await compileVariable(font, { now: NOW });
    assert.deepEqual(v.font.instances.map((i) => i.styleName ?? i), ['Mid']);
    assert.ok(v.notes.includes(note));
    const st = await compileFonts(font, { format: 'ttf', now: NOW });
    assert.deepEqual([st.failed, st.fonts.map((f) => f.target.styleName).includes('Mid'), st.fonts.map((f) => f.target.styleName).includes('Wide'), st.notes.includes(note)], [[], true, false, true]);
    const several = await compileVariableFonts({ ...font, designspace: { ...font.designspace, extra: ['<variable-fonts><variable-font name="One"><axis-subsets><axis-subset name="Weight"/></axis-subsets></variable-font></variable-fonts>'] } });
    assert.ok(several.fonts.length === 1 && several.notes.includes(note));
    // Naming it says why it is not there.
    await assert.rejects(compileFonts(font, { format: 'ttf', only: 'wide', now: NOW }), { message: `export: ${note}` });
  }
});

test('export: a font version or an italic angle past what a font holds is refused, static and variable, never written as another number (#928)', async () => {
  const { compileFonts } = await import('../src/export/compile.js');
  const withInfo = async (info) => { const font = await weighted(); font.masters = font.masters.map((m) => ({ ...m, ufo: { ...m.ufo, fontinfo: { ...m.ufo?.fontinfo, ...info } } })); return font; };
  const cases = /** @type {[any, RegExp][]} */ ([
    [{ versionMajor: 40000, versionMinor: 0 }, /^(export variable: )?the version 40000\.000 in the font info (of Light )?cannot be written: a font holds it rounded to 1\/65536, from -32768 to 32767\.99998/],
    [{ italicAngle: -40000 }, /^(export variable: )?the italic angle -40000 in the font info (of Light )?cannot be written/],
  ]);
  for (const [info, says] of cases) {
    const font = await withInfo(info);
    await assert.rejects(compileVariable(font, { now: NOW }), (/** @type {Error} */ e) => says.test(e.message));
    const st = await compileFonts(font, { format: 'otf', masters: true, now: NOW });
    assert.equal(st.fonts.length, 0);
    for (const f of st.failed) assert.match(f.reason, says);
  }
  const { font } = await compileVariable(await withInfo({ versionMajor: 32767, versionMinor: 0, italicAngle: -12 }), { now: NOW });
  const t = readSfnt(font.bytes).tables, at = (tag) => { const b = t.get(tag); return new DataView(b.buffer, b.byteOffset).getInt32(4) / 65536; };
  assert.deepEqual([at('head'), at('post')], [32767, -12]);
  // The variable font's own font info is named when the number is from there.
  const own = await withInfo({});
  own.designspace.extra = ['<lib><dict><key>public.fontInfo</key><dict><key>versionMajor</key><integer>40000</integer></dict></dict></lib>'];
  await assert.rejects(compileVariable(own, { now: NOW }), /the version 40000\.000 in the variable font's own font info \(public\.fontInfo\) cannot be written/);
  own.designspace.extra = [own.designspace.extra[0].replace('versionMajor', 'italicAngle')];
  await assert.rejects(compileVariable(own, { now: NOW }), /the italic angle 40000 in the variable font's own font info \(public\.fontInfo\) cannot be written/);
});

test('export: a font version that is no number is written as 0 and named in the notes, static and variable (#928)', async () => {
  const { compileFonts } = await import('../src/export/compile.js');
  const revision = (bytes) => { const b = readSfnt(bytes).tables.get('head'); return new DataView(b.buffer, b.byteOffset).getInt32(4); };
  for (const [info, said] of /** @type {[any, string][]} */ ([[{ versionMajor: 'two' }, 'two.000'], [{ versionMajor: 1.5 }, '1.5.000'], [{ versionMajor: 1, versionMinor: 0.5 }, '1.0.5'], [{ versionMajor: 1, versionMinor: -1 }, '1.0-1']])) {
    const font = await weighted();
    font.masters = font.masters.map((m) => ({ ...m, ufo: { ...m.ufo, fontinfo: { ...m.ufo?.fontinfo, ...info } } }));
    const v = await compileVariable(font, { now: NOW }), st = await compileFonts(font, { format: 'ttf', masters: true, now: NOW });
    const note = (where) => `The version ${said} in ${where} is not a number a font can hold, so the font revision is written as 0.`;
    assert.ok(v.notes.includes(note('the font info of Light')) && st.notes.includes(note('the font info')), v.notes.join('\n'));
    assert.deepEqual([st.failed.length, ...[v.font, ...st.fonts].map((f) => revision(f.bytes))], [0, 0, 0, 0]);
  }
});

test('export: an instance placed past any number is only said to be left out, and one that follows a master has the master\'s place (#928)', async () => {
  const at = (user, more = {}) => ({ id: 'inst1', styleName: 'Wide', attrs: {}, extra: [], location: { wght: { user } }, ...more });
  const said = async (instance) => { const r = await compileVariable(await weighted({}, [instance]), { now: NOW }); return [r.font.instances, r.notes.filter((n) => n.includes('Instance Wide'))]; };
  assert.deepEqual(await said(at(Infinity)), [[], ['Instance Wide has a place on Weight (wght) that is not a number, so it is not exported.']]);
  assert.deepEqual((await said(at(900)))[1].map((n) => n.slice(0, 35)), ['Instance Wide sits outside its axes']);
  assert.deepEqual(await said(at(NaN, { linkedMaster: 'm-bold' })), [['Wide'], []]);
});

test('export: a component loop is named the whole way round, static and variable, and a glyph met by two ways is none (#1090)', async () => {
  const { compileFonts } = await import('../src/export/compile.js');
  const { createSampleFont } = await import('../src/data/sampleFont.js');
  /** The sample font with m, which places the drawn l, and with each glyph given placing only those named. @param {Record<string, string[]>} placing */
  const font = (placing) => {
    const f = structuredClone(createSampleFont());
    for (const name of ['m', 'l']) f.glyphs[name] = { ...structuredClone(f.glyphs.o), name, unicodes: [] };
    for (const [name, bases] of Object.entries({ m: ['l'], ...placing })) for (const l of Object.values(f.glyphs[name].layers)) Object.assign(l, { paths: [], components: bases.map((base, i) => ({ id: `c${i}`, base, transform: [1, 0, 0, 1, 0, 0] })) });
    return f;
  };
  // The loop is met from n, and o places the sound m before it: neither is part of the way round.
  const loop = font({ n: ['o'], o: ['m', 'v'], v: ['o'] }), said = /^o places itself through its components \(o → v → o\), so it has no outline\. Remove one of these placements\.$/;
  await assert.rejects(compileVariable(loop, { now: NOW }), (/** @type {Error} */ e) => said.test(e.message));
  const st = await compileFonts(loop, { format: 'ttf', masters: true, now: NOW });
  assert.equal(st.failed.length, 2);
  for (const f of st.failed) assert.match(f.reason, said);
  assert.ok((await compileVariable(font({ n: ['o', 'v'], o: ['m'], v: ['m'] }), { now: NOW })).font.bytes.length, 'n meets m by two ways');
});
