// Export cases that real families hit and the fixtures did not (GitHub #182 to #185, from the
// hands-on test of 12 December 2026 with Work Sans, Intel One Mono and Playfair 2): a NULL
// glyph at U+0000, a composite of an empty glyph (U+2800 placing an empty template), a
// component scaled by a value F2Dot14 cannot hold exactly, and a designspace that lists an
// instance on a master. One small designspace, built here as text, holds all four.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readSources } from '../src/store/ufo.js';
import { compileFonts } from '../src/export/compile.js';
import { compileVariable } from '../src/export/variable.js';
import { readSfnt } from '../src/export/sfnt.js';

const enc = (s) => new TextEncoder().encode(s);
const plist = (body) => `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n${body}\n</plist>\n`;
const dict = (o) => `<dict>${Object.entries(o).map(([k, v]) => `<key>${k}</key>${typeof v === 'number' ? `<integer>${v}</integer>` : `<string>${v}</string>`}`).join('')}</dict>`;
const glif = (name, { width = 500, unicode, contours = '', components = '' }) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<glyph name="${name}" format="2"><advance width="${width}"/>${unicode ? `<unicode hex="${unicode}"/>` : ''}<outline>${contours}${components}</outline></glyph>`;
const rect = (x, y, w, h) => `<contour><point x="${x}" y="${y}" type="line"/><point x="${x + w}" y="${y}" type="line"/><point x="${x + w}" y="${y + h}" type="line"/><point x="${x}" y="${y + h}" type="line"/></contour>`;
const fileOf = (n) => `${n.replace(/^\./, '_')}.glif`;

function ufo(dir, style, glyphs) {
  return [
    [`${dir}/metainfo.plist`, plist(dict({ creator: 'test', formatVersion: 3 }))],
    [`${dir}/fontinfo.plist`, plist(dict({ familyName: 'Probe', styleName: style, unitsPerEm: 1000, ascender: 750, descender: -250, xHeight: 500, capHeight: 700 }))],
    [`${dir}/layercontents.plist`, plist('<array><array><string>public.default</string><string>glyphs</string></array></array>')],
    [`${dir}/glyphs/contents.plist`, plist(dict(Object.fromEntries(Object.keys(glyphs).map((n) => [n, fileOf(n)]))))],
    ...Object.entries(glyphs).map(([n, g]) => [`${dir}/glyphs/${fileOf(n)}`, glif(n, g)]),
  ];
}

// bar starts at x 10: scaled by 0.85 that is 8.5, which rounds to 9, but the 0.8499755859375 a
// glyf table stores makes 8.49975, which rounds to 8. Plus the 31 offset, A's xMin is 39.
const glyphs = (w) => ({
  '.notdef': { contours: rect(50, 0, 400, 700) },
  NULL: { width: 0, unicode: '0000' },
  blank: { width: 600 },
  uni2800: { width: 600, unicode: '2800', components: '<component base="blank"/>' },
  bar: { contours: rect(10, 0, w, 600) },
  A: { unicode: '0041', components: '<component base="bar" xScale="0.85" xOffset="31"/>' },
});

const DS = `<?xml version='1.0' encoding='UTF-8'?>
<designspace format="4.1">
  <axes><axis tag="wght" name="Weight" minimum="300" maximum="700" default="300"/></axes>
  <sources>
    <source filename="Light.ufo" familyname="Probe" stylename="Light"><location><dimension name="Weight" xvalue="300"/></location></source>
    <source filename="Bold.ufo" familyname="Probe" stylename="Bold"><location><dimension name="Weight" xvalue="700"/></location></source>
  </sources>
  <instances>
    <instance familyname="Probe" stylename="Light"><location><dimension name="Weight" xvalue="300"/></location></instance>
    <instance familyname="Probe" stylename="Regular"><location><dimension name="Weight" xvalue="400"/></location></instance>
  </instances>
</designspace>`;

function probe() {
  const tree = new Map([['src/Probe.designspace', DS], ...ufo('src/Light.ufo', 'Light', glyphs(101)), ...ufo('src/Bold.ufo', 'Bold', glyphs(201))].map(([k, v]) => [k, enc(v)]));
  return { tree, font: readSources(tree, 'src/Probe.designspace').font };
}

// ---------------------------------------------------------------- reading back

const u16 = (b, o) => (b[o] << 8) | b[o + 1];
const i16 = (b, o) => { const v = u16(b, o); return v & 0x8000 ? v - 0x10000 : v; };
const u32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];

/** Per glyph id: lsb, and the glyf header when the glyph has outline data. */
function readGlyphs(bytes) {
  const t = readSfnt(bytes).tables;
  const n = u16(t.get('maxp'), 4);
  const hm = t.get('hmtx'), numH = u16(t.get('hhea'), 34);
  const glyf = t.get('glyf'), loca = t.get('loca'), long = i16(t.get('head'), 50) === 1;
  return Array.from({ length: n }, (_, g) => {
    const rec = { lsb: g < numH ? i16(hm, g * 4 + 2) : i16(hm, numH * 4 + (g - numH) * 2) };
    const at = long ? u32(loca, g * 4) : u16(loca, g * 2) * 2, end = long ? u32(loca, g * 4 + 4) : u16(loca, g * 2 + 2) * 2;
    if (end > at) rec.header = { contours: i16(glyf, at), xMin: i16(glyf, at + 2), yMin: i16(glyf, at + 4), xMax: i16(glyf, at + 6), yMax: i16(glyf, at + 8) };
    return rec;
  });
}

/** A glyph by its code point. */
const glyphAt = (bytes, cp) => readGlyphs(bytes)[readCmap(bytes).get(cp)];

/** cmap format 4, code point -> glyph id. */
function readCmap(bytes) {
  const c = readSfnt(bytes).tables.get('cmap');
  const map = new Map();
  for (let i = 0; i < u16(c, 2); i++) {
    const off = u32(c, 4 + i * 8 + 4), format = u16(c, off);
    if (format === 4) {
      const seg = u16(c, off + 6) / 2, ends = off + 14, starts = ends + seg * 2 + 2, deltas = starts + seg * 2, ranges = deltas + seg * 2;
      for (let s = 0; s < seg; s++) {
        const end = u16(c, ends + s * 2), start = u16(c, starts + s * 2), delta = i16(c, deltas + s * 2), ro = u16(c, ranges + s * 2);
        for (let cp = start; cp <= end && cp !== 0xffff; cp++) {
          const gid = ro ? u16(c, ranges + s * 2 + ro + (cp - start) * 2) : (cp + delta) & 0xffff;
          if (gid) map.set(cp, gid);
        }
      }
    }
  }
  return map;
}

// ---------------------------------------------------------------- tests

test('export (real fonts): every target builds in OTF and TTF, with a NULL glyph at U+0000 and an empty composite', async () => {
  const { tree, font } = probe();
  for (const format of ['otf', 'ttf']) {
    const r = await compileFonts(font, { format, tree, srcDir: 'src' });
    assert.deepEqual(r.failed, [], `${format}: nothing fails`);
    assert.deepEqual(r.fonts.map((f) => f.fileName).sort(), [`Probe-Bold.${format}`, `Probe-Light.${format}`, `Probe-Regular.${format}`]);
    for (const f of r.fonts) {
      const cmap = readCmap(f.bytes);
      assert.ok(cmap.has(0x0000), `${f.fileName}: U+0000 is mapped (opentype.js refuses it on a glyph not named .null, and only the CFF table comes from it)`);
      assert.ok(cmap.has(0x2800) && cmap.has(0x41), `${f.fileName}: U+2800 and A are mapped`);
    }
  }
});

test('export (real fonts): a composite of empty glyphs gets a 0, 0, 0, 0 box, as fontTools writes it', async () => {
  const { tree, font } = probe();
  const ttf = (await compileFonts(font, { format: 'ttf', tree, srcDir: 'src', only: 'Regular' })).fonts[0];
  const vf = (await compileVariable(font, { tree, srcDir: 'src' })).font;
  for (const [what, bytes] of [['static', ttf.bytes], ['variable', vf.bytes]]) {
    const g = glyphAt(bytes, 0x2800);
    assert.deepEqual(g.header, { contours: -1, xMin: 0, yMin: 0, xMax: 0, yMax: 0 }, `${what}: uni2800 stays a composite with an empty box`);
    assert.equal(g.lsb, 0);
    // fontTools counts that box when it recalculates hhea (as fontmake's output has it): every
    // other glyph starts at x 10 or more, so the smallest left side bearing is uni2800's 0.
    assert.equal(i16(readSfnt(bytes).tables.get('hhea'), 12), 0, `${what}: hhea minLeftSideBearing`);
  }
});

test('export (real fonts): a scaled component\'s bounds come from the F2Dot14 scale the font stores', async () => {
  const { tree, font } = probe();
  const r = await compileFonts(font, { format: 'ttf', tree, srcDir: 'src', masters: true });
  const vf = (await compileVariable(font, { tree, srcDir: 'src' })).font;
  const light = r.fonts.find((f) => f.target.styleName === 'Light');
  for (const [what, bytes] of [['static Light', light.bytes], ['variable', vf.bytes]]) {
    const A = glyphAt(bytes, 0x41);
    assert.equal(A.header.contours, -1, `${what}: A is a composite`);
    // 0.8499755859375 × 10 + 31 = 39.49975 -> 39; the exact 0.85 would give 39.5 -> 40.
    assert.equal(A.header.xMin, 39, `${what}: xMin from the stored scale`);
    assert.equal(A.lsb, A.header.xMin, `${what}: lsb equals xMin`);
  }
});

test('export (real fonts): an instance on a master with the master\'s name builds once; --masters and --only still reach the master', async () => {
  const { tree, font } = probe();
  const all = await compileFonts(font, { format: 'otf', tree, srcDir: 'src' });
  const light = all.fonts.filter((f) => f.target.styleName === 'Light');
  assert.equal(light.length, 1);
  assert.equal(light[0].target.kind, 'instance', 'the instance, as fontmake -i builds it');
  assert.ok(all.notes.some((n) => /^Light: built once, from the instance/.test(n)), 'a note says so');
  const masters = await compileFonts(font, { format: 'otf', tree, srcDir: 'src', masters: true });
  assert.deepEqual(masters.fonts.map((f) => `${f.target.kind} ${f.target.styleName}`).sort(), ['master Bold', 'master Light']);
  assert.ok(!masters.notes.some((n) => /built once/.test(n)));
  const byId = await compileFonts(font, { format: 'otf', tree, srcDir: 'src', only: font.masters.find((m) => m.name === 'Light').id });
  assert.equal(byId.fonts[0].target.kind, 'master');
});

test('export (real fonts): an instance on a master with a family of its own is a different font, and both build', async () => {
  const { tree } = probe();
  const ds = new TextDecoder().decode(tree.get('src/Probe.designspace')).replace('<instance familyname="Probe" stylename="Light">', '<instance familyname="Probe Caption" stylename="Light">');
  tree.set('src/Probe.designspace', new TextEncoder().encode(ds));
  const font = readSources(tree, 'src/Probe.designspace').font;
  const r = await compileFonts(font, { format: 'otf', tree, srcDir: 'src' });
  assert.deepEqual(r.fonts.map((f) => f.fileName).sort(), ['Probe-Bold.otf', 'Probe-Light.otf', 'ProbeCaption-Light.otf', 'Probe-Regular.otf'].sort());
  assert.ok(!r.notes.some((n) => /built once/.test(n)));
});
