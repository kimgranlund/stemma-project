// Designspace rules (#189): GSUB feature variations in variable fonts and glyph swaps in static
// instances, checked against fontmake 3.12.2 (fontTools 4.69.1, ufo2ft 3.11.0) on the export
// fixture with three rules added (test/fixtures/export, built 12 December 2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readSources } from '../src/store/ufo.js';
import { compileVariable } from '../src/export/variable.js';
import { exportTargets, resolveExportTarget, swapRuleGlyphs } from '../src/export/sources.js';
import { overlayFeatureVariations } from '../src/export/featureVars.js';
import { readRules, ruleSwapsAt } from '../src/formats/designspace.js';
import { readSfnt } from '../src/export/sfnt.js';
import * as opentype from '../src/vendor/opentype/opentype.min.mjs';

const FIXTURE = fileURLToPath(new URL('./fixtures/export/', import.meta.url));
const NOW = Date.UTC(2026, 11, 11);

const RULES = `  <rules>
    <rule name="heavy">
      <conditionset>
        <condition name="Weight" minimum="140"/>
      </conditionset>
      <sub name="H" with="Hdup"/>
    </rule>
    <rule name="narrow">
      <conditionset>
        <condition name="Width" maximum="85"/>
      </conditionset>
      <sub name="O" with="q"/>
    </rule>
    <rule name="either">
      <conditionset>
        <condition name="Weight" maximum="60"/>
      </conditionset>
      <conditionset>
        <condition name="Weight" minimum="170" maximum="200"/>
        <condition name="Width" minimum="75" maximum="90"/>
      </conditionset>
      <sub name="H" with="Hmix"/>
      <sub name="smile" with="Hflip"/>
    </rule>
  </rules>
`;

/** fontmake's FeatureVariations for the fixture with RULES: [conditions [axis, min, max] in F2Dot14 units, lookups as [from, to] maps]. */
const FONTMAKE = [
  [[[1, -16384, -9830], [0, 12288, 16384]], [[['H', 'Hdup']], [['O', 'q']], [['H', 'Hmix'], ['smile', 'Hflip']]]],
  [[[1, -16384, -6554], [0, 12288, 16384]], [[['H', 'Hdup']], [['H', 'Hmix'], ['smile', 'Hflip']]]],
  [[[1, -16384, -9830], [0, -16384, -8192]], [[['O', 'q']], [['H', 'Hmix'], ['smile', 'Hflip']]]],
  [[[1, -16384, -9830], [0, 8192, 12288]], [[['H', 'Hdup']], [['O', 'q']]]],
  [[[1, -16384, -9830], [0, 8192, 16384]], [[['H', 'Hdup']], [['O', 'q']]]],
  [[[0, -16384, -8192]], [[['H', 'Hmix'], ['smile', 'Hflip']]]],
  [[[1, -16384, -9830]], [[['O', 'q']]]],
  [[[0, 8192, 16384]], [[['H', 'Hdup']]]],
];

async function readDir(dir, prefix = '') {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await readDir(join(dir, e.name), p)));
    else out.push([p, new Uint8Array(await readFile(join(dir, e.name)))]);
  }
  return out;
}

/** The export fixture, with RULES in its designspace when withRules. */
async function fixture(withRules = true) {
  const tree = new Map((await readDir(FIXTURE)).map(([p, d]) => [`src/${p}`, d]));
  if (withRules) {
    const ds = new TextDecoder().decode(tree.get('src/Exp.designspace')).replace('  </axes>\n', `  </axes>\n${RULES}`);
    tree.set('src/Exp.designspace', new TextEncoder().encode(ds));
  }
  return { tree, font: readSources(tree, 'src/Exp.designspace').font };
}

const u16 = (b, o) => (b[o] << 8) | b[o + 1];
const i16 = (b, o) => { const v = u16(b, o); return v & 0x8000 ? v - 0x10000 : v; };
const u32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
const tagAt = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

/** Coverage table -> glyph ids in coverage order. */
function coverage(b, o) {
  if (u16(b, o) === 1) return Array.from({ length: u16(b, o + 2) }, (_, i) => u16(b, o + 4 + i * 2));
  const out = [];
  for (let i = 0; i < u16(b, o + 2); i++) { const r = o + 4 + i * 6; for (let g = u16(b, r); g <= u16(b, r + 2); g++) out.push(g); }
  return out;
}

/** GSUB with FeatureVariations, read back: { version, features: [tag], lookups: [Map gid -> gid], records: [{ conditions, substitutions }] }. */
function readGSUB(bytes) {
  const t = readSfnt(bytes).tables.get('GSUB');
  const b = new Uint8Array(t.buffer, t.byteOffset, t.byteLength);
  const version = (u16(b, 0) << 16) | u16(b, 2);
  const fl = u16(b, 6), ll = u16(b, 8);
  const features = Array.from({ length: u16(b, fl) }, (_, i) => tagAt(b, fl + 2 + i * 6));
  const lookups = Array.from({ length: u16(b, ll) }, (_, i) => {
    const l = ll + u16(b, ll + 2 + i * 2);
    assert.equal(u16(b, l), 1, 'a rule lookup is a single substitution');
    const map = new Map();
    for (let k = 0; k < u16(b, l + 4); k++) {
      const st = l + u16(b, l + 6 + k * 2);
      const cov = coverage(b, st + u16(b, st + 2));
      if (u16(b, st) === 1) cov.forEach((g) => map.set(g, (g + i16(b, st + 4)) & 0xffff));
      else cov.forEach((g, j) => map.set(g, u16(b, st + 6 + j * 2)));
    }
    return map;
  });
  const fv = version === 0x10001 ? u32(b, 10) : 0;
  const records = !fv ? [] : Array.from({ length: u32(b, fv + 4) }, (_, i) => {
    const cs = fv + u32(b, fv + 8 + i * 8), fts = fv + u32(b, fv + 12 + i * 8);
    const conditions = Array.from({ length: u16(b, cs) }, (_, k) => { const c = cs + u32(b, cs + 2 + k * 4); return [u16(b, c + 2), i16(b, c + 4), i16(b, c + 6)]; });
    const substitutions = Array.from({ length: u16(b, fts + 4) }, (_, k) => {
      const r = fts + 6 + k * 6, f = fts + u32(b, r + 2);
      return { featureIndex: u16(b, r), lookups: Array.from({ length: u16(b, f + 2) }, (_, j) => u16(b, f + 4 + j * 2)) };
    });
    return { conditions, substitutions };
  });
  return { version, features, lookups, records };
}

test('rules: read from the designspace; rclt when processing is last, or the tags the lib names; a condition on no axis is reported', () => {
  const axes = [{ tag: 'wght', name: 'Weight', min: 40, default: 80, max: 200 }];
  const font = (extra) => ({ masters: [], designspace: { axes: [], extra } });
  const rule = '<rules processing="last"><rule name="r"><conditionset><condition name="Weight" minimum="100"/></conditionset><sub name="a" with="b"/></rule></rules>';
  const r = readRules(font([rule]), axes);
  assert.deepEqual(r.featureTags, ['rclt']);
  assert.deepEqual(r.rules, [{ name: 'r', conditionSets: [[{ tag: 'wght', min: 100, max: null }]], subs: [['a', 'b']] }]);
  const lib = '<lib><dict><key>com.github.fonttools.varLib.featureVarsFeatureTag</key><string>calt, rclt</string></dict></lib>';
  assert.deepEqual(readRules(font([rule, lib]), axes).featureTags, ['calt', 'rclt']);
  assert.deepEqual(readRules(font(['<rules><rule name="r"/></rules>']), axes).featureTags, ['rvrn']);
  const bad = readRules(font(['<rules><rule name="odd"><conditionset><condition name="Slant" minimum="1"/></conditionset><sub name="a" with="b"/></rule></rules>']), axes);
  assert.deepEqual(bad.rules, []);
  assert.match(bad.problems[0], /Rule odd has a condition on Slant, which is not an axis here/);
  // Swaps at a location: every matching rule in order, inclusive at both ends, open where a bound is missing.
  assert.deepEqual(ruleSwapsAt(r.rules, { wght: 100 }, new Set(['a'])), [['a', 'b']]);
  assert.deepEqual(ruleSwapsAt(r.rules, { wght: 99.9 }, new Set(['a'])), []);
  assert.deepEqual(ruleSwapsAt(r.rules, { wght: 150 }, new Set(['z'])), [], 'a glyph the font lacks is not swapped');
});

test('rules: the overlay is fontTools overlayFeatureVariations (its docstring example)', () => {
  const got = overlayFeatureVariations([
    [[{ wght: [0.5, 1.0] }], { dollar: 'dollar.rvrn' }],
    [[{ wght: [0.5, 1.0] }], { dollar: 'dollar.rvrn' }],
    [[{ wdth: [0.5, 1.0] }], { cent: 'cent.rvrn' }],
    [[{ wght: [0.5, 1.0], wdth: [-1, 1.0] }], { dollar: 'dollar.rvrn' }],
  ]);
  const sorted = (box) => Object.fromEntries(Object.entries(box).sort());
  assert.deepEqual(got.map(([box, subs]) => [sorted(box), subs]), [
    [{ wdth: [0.5, 1.0], wght: [0.5, 1.0] }, [{ dollar: 'dollar.rvrn' }, { cent: 'cent.rvrn' }]],
    [{ wdth: [0.5, 1.0] }, [{ cent: 'cent.rvrn' }]],
    [{ wght: [0.5, 1.0] }, [{ dollar: 'dollar.rvrn' }]],
  ]);
});

test('variable export: designspace rules become the rvrn feature variations fontmake builds, record for record', async () => {
  const { tree, font } = await fixture();
  const built = await compileVariable(font, { tree, srcDir: 'src', now: NOW });
  assert.ok(built.notes.some((n) => /3 designspace rules became glyph swaps by location \(rvrn feature variations\)/.test(n)));
  const g = readGSUB(built.font.bytes);
  const names = opentype.parse(built.font.bytes.buffer.slice(built.font.bytes.byteOffset, built.font.bytes.byteOffset + built.font.bytes.byteLength)).glyphs;
  const name = (gid) => names.get(gid).name;
  assert.equal(g.version, 0x10001);
  assert.ok(g.features.includes('rvrn'));
  const rvrn = g.features.indexOf('rvrn');
  const got = g.records.map((r) => {
    assert.deepEqual(r.substitutions.map((s) => s.featureIndex), [rvrn]);
    return [r.conditions, r.substitutions[0].lookups.map((i) => [...g.lookups[i]].map(([a, b]) => [name(a), name(b)]).sort())];
  });
  assert.deepEqual(got, FONTMAKE);
  // Negative control: without the rules, no feature variations.
  const plain = await fixture(false);
  const none = await compileVariable(plain.font, { tree: plain.tree, srcDir: 'src', now: NOW });
  const t = readSfnt(none.font.bytes).tables.get('GSUB');
  assert.ok(!t || readGSUB(none.font.bytes).version === 0x10000);
});

test('static instances: rules swap the drawings at the instance location, as fontmake -i does, chained in rule order', async () => {
  const { tree, font } = await fixture();
  const plain = (await fixture(false)).font;
  const { targets } = exportTargets(font);
  const at = (f, style) => resolveExportTarget(f, exportTargets(f).targets.find((t) => t.styleName === style), { tree, srcDir: 'src' });
  const box = (l) => JSON.stringify([l.width, l.paths.length, l.paths.flatMap((p) => p.points.map((q) => [Math.round(q.x), Math.round(q.y)]))]);
  // Bold SemiCondensed (wght 160, wdth 85): heavy and narrow hold, either does not.
  const r = at(font, 'Bold SemiCondensed'), base = at(plain, 'Bold SemiCondensed');
  assert.deepEqual(r.swaps, [['H', 'Hdup'], ['O', 'q']]);
  assert.equal(box(r.layers.H), box(base.layers.Hdup));
  assert.equal(box(r.layers.Hdup), box(base.layers.H));
  assert.equal(box(r.layers.O), box(base.layers.q));
  // Heavy Condensed (wght 180, wdth 75): all three; H takes Hdup's drawing, then Hmix's.
  const h = at(font, 'Heavy Condensed'), hb = at(plain, 'Heavy Condensed');
  assert.deepEqual(h.swaps, [['H', 'Hdup'], ['O', 'q'], ['H', 'Hmix'], ['smile', 'Hflip']]);
  assert.equal(box(h.layers.H), box(hb.layers.Hmix));
  assert.equal(box(h.layers.Hmix), box(hb.layers.Hdup));
  assert.equal(box(h.layers.Hdup), box(hb.layers.H));
  // Medium (wght 100 design): nothing swaps; masters never do.
  assert.deepEqual(at(font, 'Medium').swaps, []);
  assert.equal(targets.filter((t) => t.kind === 'master').map((t) => resolveExportTarget(font, t, { tree, srcDir: 'src' }).swaps).filter(Boolean).length, 0);
});

test('static instances: a swap remaps components and kerning so composites keep their look, as ufo2ft swap_glyph_names does', () => {
  const L = (paths, components = [], width = 500) => ({ paths, components, width, anchors: [] });
  const layers = { a: L([{ id: 'p1' }]), b: L([{ id: 'p2' }], [], 600), c: L([], [{ base: 'a' }, { base: 'b' }]) };
  const kern = new Map([['a b', -10], ['c a', 5]]);
  const r = swapRuleGlyphs(layers, kern, [['a', 'b'], ['a', 'zz']]);
  assert.deepEqual([r.layers.a.paths[0].id, r.layers.a.width, r.layers.b.paths[0].id, r.layers.b.width], ['p2', 600, 'p1', 500]);
  assert.deepEqual(r.layers.c.components.map((c) => c.base), ['b', 'a'], 'c still places the drawings it placed');
  assert.deepEqual([...r.kerning], [['b a', -10], ['c b', 5]], 'kerning follows the drawings');
  assert.deepEqual(r.missing, ['zz']);
});
