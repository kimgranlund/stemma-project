// The CFF writer (src/export/cff.js, #87). Charstrings are compared with bytes fontTools 4.69.1
// compiled from programs written out by hand (fontTools.misc.psCharStrings.T2CharString, run on
// 15 December 2026), an encoder independent of Stemma's; whole tables are read back by opentype.js.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { charString, cffTable, checkHints, maskBytes, privateDictBytes, STEM_LIMIT } from '../src/export/cff.js';
import * as opentype from '../src/vendor/opentype/opentype.min.mjs';

const hex = (bytes) => Buffer.from(bytes).toString('hex');
const P = (x, y) => ({ x, y });
const line = (a, b) => ({ type: 'line', pts: [a, b] });
const rect = (x, y, w, h) => [line(P(x, y), P(x + w, y)), line(P(x + w, y), P(x + w, y + h)), line(P(x + w, y + h), P(x, y + h)), line(P(x, y + h), P(x, y))];

// What fontTools compiled, and the program it compiled from.
const FONTTOOLS = {
  // [500, 0, 700, 'hstem', 50, 100, 'vstem', 50, 0, 'rmoveto', 100, 0, 'rlineto', 0, 700, 'rlineto', -100, 0, 'rlineto', 0, -700, 'rlineto', 'endchar']
  stems: 'f8888bf95001bdef03bd8b15ef8b058bf95005278b058bfd50050e',
  // [500, 21, -21, 700, -20, 'hstem', 50, 0, 'rmoveto', 100, 0, 'rlineto', 0, 700, 'rlineto', -100, 0, 'rlineto', 'endchar']
  ghosts: 'f888a076f9507701bd8b15ef8b058bf95005278b050e',
  // [600, 0, 20, 80, 20 (x5), 'hstemhm', the same (x5), 'vstemhm', 'hintmask', 0xaa 0x80, 0, 0, 'rmoveto', 20, 0, 'rlineto', 'hintmask', 0x55 0x40, 0, 20, 'rlineto', 'endchar']
  masks: 'f8ec8b9fdb9fdb9fdb9fdb9f128b9fdb9fdb9fdb9fdb9f1713aa808b8b159f8b051355408b9f050e',
  // [520, 0, 90, 'vstem', 10, 300, 'rmoveto', 0, 100, 50, 50, 100, 0, 'rrcurveto', 'endchar']
  curve: 'f89c8be50395f7c0158befbdbdef8b080e',
  // [250, 'endchar']
  empty: 'f78e0e',
};

test('cff: stems, ghosts and widths encode as fontTools encodes them', () => {
  assert.equal(hex(charString({ name: 'I', advance: 500, cubic: [rect(50, 0, 100, 700)], hints: { h: [[0, 700]], v: [[50, 150]] } })), FONTTOOLS.stems);
  // A bottom ghost at 0 is [21, 0] and a top ghost at 700 is [700, 680]; the second stem starts from the first's top edge, 0.
  const ghost = [line(P(50, 0), P(150, 0)), line(P(150, 0), P(150, 700)), line(P(150, 700), P(50, 700))];
  assert.equal(hex(charString({ name: 'g', advance: 500, cubic: [ghost], hints: { h: [[21, 0], [700, 680]] } })), FONTTOOLS.ghosts);
  assert.equal(hex(charString({ name: 'space', advance: 250 })), FONTTOOLS.empty);
});

test('cff: hint masks are ceil(stems / 8) bytes, h stems first, the first stem in the high bit', () => {
  const five = [[0, 20], [100, 120], [200, 220], [300, 320], [400, 420]];
  const hints = { h: five, v: five, masks: [{ before: 0, h: [0, 2, 4], v: [1, 3] }, { before: 2, h: [1, 3], v: [0, 2, 4] }] };
  const glyph = { name: 'm', advance: 600, cubic: [[line(P(0, 0), P(20, 0)), line(P(20, 0), P(20, 20))]], hints };
  assert.equal(hex(charString(glyph)), FONTTOOLS.masks);
  assert.deepEqual(maskBytes({ h: [0], v: [] }, 9, 0), [0x80, 0]);
  assert.deepEqual(maskBytes({ h: [], v: [0] }, 8, 1), [0, 0x80]);
});

test('cff: a curve with a vstem and its width matches fontTools', () => {
  const bytes = charString({ name: 'c', advance: 520, cubic: [[{ type: 'cubic', pts: [P(10, 300), P(10, 400), P(60, 450), P(160, 450)] }]], hints: { v: [[0, 90]] } });
  assert.equal(hex(bytes), FONTTOOLS.curve);
});

test('cff: hints a rasterizer would misread are refused, naming the glyph', () => {
  assert.throws(() => checkHints('H', { h: [[0, 100], [50, 150]] }), /H: h stems 0 100 and 50 150 overlap and there is no hint replacement/);
  assert.throws(() => checkHints('H', { h: [[100, 200], [0, 50]] }), /not sorted/);
  assert.throws(() => checkHints('H', { h: [[0, 50]], masks: [{ before: 1, h: [0] }] }), /first hint mask/);
  assert.throws(() => checkHints('H', { h: [[0, 50], [40, 90]], masks: [{ before: 0, h: [0, 1] }] }), /overlap in one hint mask/);
  assert.throws(() => checkHints('H', { v: [[10, 0]] }), /negative width that is not a ghost/);
  assert.throws(() => checkHints('H', { h: Array.from({ length: STEM_LIMIT + 1 }, (_, i) => [i * 10, i * 10 + 5]) }), /more than 22/);
  // Overlapping stems are fine in different masks, and a ghost counts as its edge only.
  checkHints('H', { h: [[0, 100], [50, 150]], masks: [{ before: 0, h: [0] }, { before: 1, h: [1] }] });
  checkHints('H', { h: [[0, 100], [221, 200]] });
  assert.throws(() => checkHints('H', { h: [[0, 100], [121, 100]] }), /overlap/);
  assert.throws(() => charString({ name: 'H', advance: 1, cubic: [rect(0, 0, 10, 10)], hints: { h: [[0, 10]], masks: [{ before: 0, h: [0] }, { before: 9, h: [0] }] } }), /after the last path element/);
});

test('cff: the Private DICT writes zones and stems as fontTools does', () => {
  // fontTools 4.69.1 PrivateDict compiler, same values (BlueScale apart): BlueValues and the snaps as deltas, in the spec's order.
  const values = { BlueValues: [-15, 0, 500, 515], OtherBlues: [-260, -250], BlueFuzz: 0, StdHW: 60, StdVW: 88, StemSnapH: [60, 64], StemSnapV: [88, 92] };
  assert.equal(hex(privateDictBytes(values)), '7c9af8889a06fb989507' + '8b0c0b' + 'c70ae30bc78f0c0ce38f0c0d');
  // A real is written as nibbles of its decimal form: 0.0375 is 0 . 0 3 7 5 and the end nibble
  // (fontTools writes the same number as 375E-4, 1e 37 5c 4f).
  assert.equal(hex(privateDictBytes({ BlueScale: 0.0375 })), '1e0a0375ff0c09');
});

test('cff: a hinted font reads back with the same outlines, widths and names', () => {
  const glyphs = [
    { name: '.notdef', advance: 500, cubic: [rect(50, 0, 400, 700)], hints: { h: [[0, 700]], v: [[50, 450]] } },
    { name: 'H', advance: 600, cubic: [rect(50, 0, 80, 700), rect(470, 0, 80, 700), rect(130, 330, 340, 60)], hints: { h: [[21, 0], [330, 390], [700, 680]], v: [[50, 130], [470, 550]] } },
    { name: 'E', advance: 560, cubic: [rect(50, 0, 80, 700), rect(130, 0, 380, 60), rect(130, 320, 300, 60), rect(130, 640, 380, 60)],
      hints: { h: [[0, 60], [30, 60], [320, 380], [640, 700]], v: [[50, 130]], masks: [{ before: 0, h: [0, 2, 3], v: [0] }, { before: 5, h: [1, 2, 3], v: [0] }] } },
    { name: 'space', advance: 250 },
  ];
  const bytes = cffTable({ psName: 'Probe-Regular', version: 'Version 1.000', fullName: 'Probe Regular', familyName: 'Probe', weight: 'Regular', fontBBox: [50, 0, 550, 700], unitsPerEm: 1000, privateDict: { BlueValues: [-15, 0, 700, 715] }, glyphs });
  // Wrap it in the smallest font opentype.js reads: CFF plus the tables its parser needs, from a plain font.
  const plain = new opentype.Font({ familyName: 'Probe', styleName: 'Regular', unitsPerEm: 1000, ascender: 800, descender: -200, glyphs: glyphs.map((g) => new opentype.Glyph({ name: g.name, advanceWidth: g.advance, path: new opentype.Path() })) });
  const parsed = opentype.parse(swapCff(plain.toArrayBuffer(), bytes));
  for (const g of glyphs) {
    const got = parsed.glyphs.get(glyphs.indexOf(g));
    assert.equal(got.name, g.name);
    assert.equal(got.advanceWidth, g.advance, `${g.name} width`);
    const want = (g.cubic ?? []).flatMap((c) => [`M${c[0].pts[0].x},${c[0].pts[0].y}`, ...c.map((s) => `L${s.pts[1].x},${s.pts[1].y}`), 'Z']);
    assert.deepEqual(got.path.commands.map((c) => (c.type === 'Z' ? 'Z' : `${c.type}${c.x},${c.y}`)), want, `${g.name} outline`);
  }
  assert.equal(parsed.tables.cff.topDict.private[0] > 0, true, 'the Private DICT is written');
});

/** The font with its CFF table replaced (offsets and lengths rewritten; checksums are not checked by opentype.js). */
function swapCff(buffer, cff) {
  const src = new DataView(buffer);
  const n = src.getUint16(4);
  const recs = [];
  for (let i = 0; i < n; i++) { const at = 12 + 16 * i; recs.push({ tag: String.fromCharCode(...new Uint8Array(buffer, at, 4)), offset: src.getUint32(at + 8), length: src.getUint32(at + 12) }); }
  const datas = recs.map((r) => (r.tag === 'CFF ' ? cff : new Uint8Array(buffer, r.offset, r.length)));
  let at = 12 + 16 * n;
  const offsets = datas.map((d) => { const o = at; at += (d.length + 3) & ~3; return o; });
  const out = new Uint8Array(at);
  out.set(new Uint8Array(buffer, 0, 12));
  const dv = new DataView(out.buffer);
  recs.forEach((r, i) => {
    const h = 12 + 16 * i;
    out.set(new Uint8Array(buffer, h, 8), h);
    dv.setUint32(h + 8, offsets[i]); dv.setUint32(h + 12, datas[i].length);
    out.set(datas[i], offsets[i]);
  });
  return out.buffer;
}
