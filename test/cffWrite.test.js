// The CFF writer of the .otf export (src/export/cffWrite.js, issue #487). Name-keyed, its table is the one
// opentype.js 2.0.1 writes for the same glyphs, byte for byte: every .otf below is read back by opentype.js,
// written again by opentype.js as the export did until 17 December 2026, and compared. Past the names a
// CFF font can hold (string ids 391 to 64,999) it is CID-keyed, and its structure is checked byte by byte
// against Adobe Technical Note #5176 (4 December 2003), section 18, read 17 December 2026.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileFonts } from '../src/export/compile.js';
import { cffFromGlyphs } from '../src/export/cffWrite.js';
import { readSfnt } from '../src/export/sfnt.js';
import { readIndex, readDict } from '../src/export/cff.js';
import { readSources } from '../src/store/ufo.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import * as opentype from '../src/vendor/opentype/opentype.min.mjs';

const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));

/** The CFF table opentype.js writes for the glyphs and names it reads in `bytes`, as compile.js asked it to before #487. @param {Uint8Array} bytes */
function opentypeCff(bytes) {
  const f = opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const glyphs = [];
  for (let i = 0; i < f.numGlyphs; i++) {
    const g = f.glyphs.get(i);
    const path = new opentype.Path();
    path.commands = g.path.commands.map((c) => ({ ...c }));
    glyphs.push(new opentype.Glyph({ name: g.name, unicodes: [], advanceWidth: g.advanceWidth, path }));
  }
  const name = (k) => f.getEnglishName(k);
  const again = new opentype.Font({
    familyName: name('fontFamily'), styleName: name('fontSubfamily'), postScriptName: name('postScriptName'), version: name('version'),
    unitsPerEm: f.unitsPerEm, ascender: f.tables.os2.sTypoAscender, descender: f.tables.os2.sTypoDescender, glyphs,
  });
  return readSfnt(new Uint8Array(again.toArrayBuffer())).tables.get('CFF ');
}

const cffOf = (bytes) => readSfnt(bytes).tables.get('CFF ');

async function readTree(dir, prefix = '') {
  const { readdir } = await import('node:fs/promises');
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await readTree(join(dir, e.name), p)));
    else out.push([p, new Uint8Array(await readFile(join(dir, e.name)))]);
  }
  return out;
}

test('cff: the .otf export\'s CFF table is byte for byte what opentype.js writes for the same glyphs', async () => {
  const fonts = [];
  const tree = new Map((await readTree(join(FIXTURES, 'export'))).map(([p, d]) => [`src/${p}`, d]));
  const exp = readSources(tree, 'src/Exp.designspace').font;
  fonts.push(...(await compileFonts(exp, { format: 'otf', tree, srcDir: 'src' })).fonts);
  fonts.push(...(await compileFonts(createSampleFont(), { format: 'otf' })).fonts);
  // An em of 2048 units writes a FontMatrix of real numbers, zeros included.
  const big = createSampleFont();
  big.unitsPerEm = 2048;
  fonts.push(...(await compileFonts(big, { format: 'otf' })).fonts);
  const { createProjectStore } = await import('../src/store/store.js');
  const { createMemoryFS } = await import('../src/store/fs.js');
  const g3 = await createProjectStore(createMemoryFS()).importGlyphs({ bytes: await readFile(join(FIXTURES, 'glyphs/GlyphsUnitTestSans3.glyphs')), fileName: 'GlyphsUnitTestSans3.glyphs' });
  fonts.push(...(await compileFonts(g3.font, { format: 'otf', masters: true })).fonts);
  assert.equal(fonts.length, 15, `${fonts.length} fonts`);
  for (const f of fonts) assert.deepEqual(cffOf(f.bytes), opentypeCff(f.bytes), f.fileName);
});

/** `count` glyphs with no outline: .notdef, then names(k). */
const emptyGlyphs = (count, names = (k) => `uni${(0x4E00 + k).toString(16).toUpperCase()}`) => [{ name: '.notdef', advance: 500 }, ...Array.from({ length: count - 1 }, (_, k) => ({ name: names(k), advance: 500 }))];
const INFO = { names: { 1: 'Probe', 2: 'Bold', 5: 'Version 1.000' }, psName: 'Probe-Bold', upm: 1000, typoAscender: 800 };

test('cff: names fit a name-keyed font up to string id 64,999, and the Top DICT\'s own strings count', () => {
  // Four Top DICT strings (version, full name, family, weight) and 64,605 names: SIDs 391 to 64,999.
  const fits = cffFromGlyphs(emptyGlyphs(64606), INFO);
  assert.equal(fits.cid, false);
  assert.equal(fits.strings, 64609);
  const top = topDictOf(fits.bytes);
  assert.equal(top[0].op, 0, 'a name-keyed Top DICT starts with version');
  const charset = fits.bytes.subarray(top.find((e) => e.op === 15).operands[0]);
  assert.equal((charset[1 + 2 * 64604] << 8) | charset[2 + 2 * 64604], 64999, 'the last glyph takes SID 64,999');
  assert.equal(cffFromGlyphs(emptyGlyphs(64607), INFO).cid, true, 'one more name is CID-keyed');
  // A glyph named as a standard string (A, space) still takes a custom string, as opentype.js gives it.
  assert.equal(cffFromGlyphs(emptyGlyphs(64607, (k) => (k === 0 ? 'A' : k === 1 ? 'space' : `g${k}`)), INFO).cid, true);
  // A style named as the family shares its string, so one more glyph fits.
  const same = { ...INFO, names: { ...INFO.names, 2: 'Probe' } };
  assert.equal(cffFromGlyphs(emptyGlyphs(64607), same).cid, false);
  assert.equal(cffFromGlyphs(emptyGlyphs(64608), same).cid, true);
});

/** The Top DICT's entries. @param {Uint8Array} b */
function topDictOf(b) {
  const names = readIndex(b, b[2]);
  return readDict(readIndex(b, names.end).items[0]);
}

test('cff: past the names, a complete CIDFont: ROS first, CIDCount, one Font DICT, FDSelect 3 and an identity charset', () => {
  const count = 65535;
  const { bytes, cid } = cffFromGlyphs(emptyGlyphs(count), INFO);
  assert.equal(cid, true);
  const top = topDictOf(bytes);
  const op = (o) => top.find((e) => e.op === o)?.operands;
  assert.equal(top[0].op, 1230, 'ROS is the first operator');
  const strings = readIndex(bytes, readIndex(bytes, readIndex(bytes, bytes[2]).end).end).items.map((s) => new TextDecoder().decode(s));
  assert.deepEqual([strings[op(1230)[0] - 391], strings[op(1230)[1] - 391], op(1230)[2]], ['Adobe', 'Identity', 0]);
  assert.deepEqual(op(1234), [count], 'CIDCount');
  assert.equal(op(18), undefined, 'no Private DICT in the Top DICT of a CIDFont');
  assert.equal(op(16), undefined, 'no Encoding');
  // charset format 2, one range from CID 1, nLeft = count - 2.
  assert.deepEqual([...bytes.subarray(op(15)[0], op(15)[0] + 5)], [2, 0, 1, (count - 2) >> 8, (count - 2) & 255]);
  // FDSelect format 3: one range (glyph 0, Font DICT 0), then the sentinel, the glyph count.
  assert.deepEqual([...bytes.subarray(op(1237)[0], op(1237)[0] + 8)], [3, 0, 1, 0, 0, 0, count >> 8, count & 255]);
  const fds = readIndex(bytes, op(1236)[0]).items;
  assert.equal(fds.length, 1);
  const fd = readDict(fds[0]);
  assert.deepEqual(fd.map((e) => e.op), [1238, 18], 'the Font DICT has FontName and Private');
  const [privSize, privAt] = fd[1].operands;
  assert.ok(privAt + privSize <= bytes.length);
  assert.equal(readIndex(bytes, op(17)[0]).items.length, count, 'CharStrings');
});
