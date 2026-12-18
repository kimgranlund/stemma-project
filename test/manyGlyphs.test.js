// A font with 65,535 glyphs opens, saves and reloads on a small stack (issue #481). A call that spreads a
// per-glyph array (`Math.max(...)`, `push(...)`) needs one stack slot per glyph; a Chromium worker's stack
// is too small for 65,535, and Node's default is not, so the import runs in a child with a stack of 400 KB
// (Node's default is 984 KB). Decision of 17 December 2026 in docs/design/opening-compiled-fonts.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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

test('Stemma\'s own CID-keyed .otf of 65,535 glyphs opens, saves and reloads on a 400 KB stack, named from cmap or by CID (#495)', () => {
  const out = execFileSync(process.execPath, ['--stack-size=400', child, '65535', 'cid'], { encoding: 'utf8', timeout: 240000, maxBuffer: 1 << 24 });
  const r = JSON.parse(out.trim().split('\n').at(-1));
  assert.equal(r.ok, true, r.error);
  assert.equal(r.glyphs, 65535);
  assert.equal(r.reloaded, 65535);
  // modelFont names U+4E00 on uniXXXX and past the BMP u1XXXX; the last glyph was left unencoded, so its CID names it.
  assert.deepEqual(r.names, ['uni4E00', 'uni4E01', 'u14DFC', 'cid65534']);
  assert.deepEqual(r.unicodes, [[0x4e00], []]);
  // modelFont's square in the first master, as the export's outline stage draws it.
  const square = [[[50, 0], [450, 0], [450, 400], [50, 400]]];
  assert.deepEqual(r.outlines, [square, square]);
  assert.deepEqual(r.widths, [500, 500]);
  assert.equal(r.cid, true);
  assert.ok(r.problems.some((p) => /carried no glyph names: it is CID-keyed/.test(p)), r.problems.join(' | '));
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

const cffChild = fileURLToPath(new URL('./fixtures/manyCffChild.mjs', import.meta.url));

test('a font of 65,535 glyphs compiles to a CID-keyed .otf on a 400 KB stack, and opentype.js reads it back', () => {
  const out = execFileSync(process.execPath, ['--stack-size=400', cffChild, '65535'], { encoding: 'utf8', timeout: 240000, maxBuffer: 1 << 24 });
  const r = JSON.parse(out.trim().split('\n').at(-1));
  assert.equal(r.ok, true, r.error);
  assert.equal(r.glyphs, 65535);
  assert.equal(r.top[0].op, 1230, 'ROS first: the CFF table is CID-keyed');
  assert.deepEqual(r.top.find((e) => e.op === 1234).operands, [65535], 'CIDCount');
  assert.deepEqual(r.charset, [2, 0, 1, 255, 253], 'charset format 2, one range from CID 1, nLeft 65,533');
  assert.deepEqual(r.fdSelect, [3, 0, 1, 0, 0, 0, 255, 255], 'FDSelect format 3, sentinel 65,535');
  assert.equal(r.parsed, 65535, 'opentype.js reads every glyph on the same stack');
  // A sample compare matches the two characters through the cmap and reports only the /name (Fable's review of #496).
  assert.equal(r.compare.namesCompared, false);
  assert.equal(r.compare.differences, 1, JSON.stringify(r.compare));
  assert.deepEqual(r.compare.missingInBinary, ['/cid00005'], 'a source glyph named cid00005 is not matched to the binary\'s glyph 5');
  assert.deepEqual(r.compare.glyphs, [null, null, null], 'opentype.js\'s made-up names are not shown as the binary\'s');
  // modelFont's square in the first master, closed back to its start.
  const square = [['M', 50, 0], ['L', 450, 0], ['L', 450, 400], ['L', 50, 400], ['L', 50, 0], ['Z', null, null]];
  assert.deepEqual(r.first, square);
  assert.deepEqual(r.last, square);
  assert.equal(r.lastAdvance, 500);
  assert.ok(r.notes.some((n) => /65,535 glyphs/.test(n) && /CID-keyed/.test(n) && /64,600/.test(n) && /65,278/.test(n)), r.notes.join(' | '));
});

const sampleRuns = new Map();
/** One child run per glyph count, shared by the tests below. @param {number} count */
const sampleRun = (count) => {
  if (sampleRuns.has(count)) return sampleRuns.get(count);
  const out = execFileSync(process.execPath, ['--stack-size=400', cffChild, String(count), 'autohint-sample'], { encoding: 'utf8', timeout: 240000, maxBuffer: 1 << 24 });
  const r = JSON.parse(out.trim().split('\n').at(-1));
  assert.equal(r.ok, true, r.error);
  sampleRuns.set(count, r);
  return r;
};

// Issue #494. OTS and fontTools are not installed here, so these stand in for them (Kim's choice, 18 December 2026):
// the Private and the stems against what fontTools read from the hinted sample font, structure rules that each fail a
// broken copy, and what opentype.js and Stemma's own reader read back.
test('autohint hints a CID-keyed .otf: its Font DICT Private and stems are what fontTools read from the hinted sample', async () => {
  const expected = JSON.parse(await readFile(new URL('./fixtures/export/autohint-expected.json', import.meta.url), 'utf8'));
  const cid = sampleRun(64607), named = sampleRun(64606);
  assert.equal(cid.cid, true);
  assert.equal(named.cid, false, 'one glyph fewer, the names fit and the font is name-keyed');
  assert.equal(cid.roundTrip, true, 'readCff then writeCff gives back the unhinted CID table byte for byte');
  const want = expected.stemma.Bold;
  const asDeltas = (list) => list.map((v, i, a) => (i ? v - a[i - 1] : v));
  assert.deepEqual(cid.priv, { 6: asDeltas(want.private.BlueValues), 7: asDeltas(want.private.OtherBlues), 10: [want.private.StdHW], 11: [want.private.StdVW], 1212: asDeltas(want.private.StemSnapH), 1213: asDeltas(want.private.StemSnapV) });
  // The sample's glyphs come first (gid 0 is .notdef): their programs up to the first moveto, as fontTools read them.
  ['.notdef', 'n', 'o', 'v'].forEach((name, gid) => assert.deepEqual(cid.progs[gid], want.glyphs[name], name));
  // The name-keyed build one glyph smaller: the same Private bytes and the same charstrings for every shared glyph.
  assert.deepEqual(cid.privBytes, named.privBytes);
  assert.equal(cid.charStrings, named.charStrings);
  assert.ok(cid.notes.some((n) => /CFF hints by Stemma's autohinter/.test(n)), cid.notes.join(' | '));
});

test('autohint on a CID-keyed .otf: every structure rule holds, and a copy broken against each rule fails it by name', () => {
  const r = sampleRun(64607);
  assert.deepEqual(r.lint, [], 'the hinted table');
  assert.deepEqual(r.lintOff, [], 'the unhinted table');
  const rule = {
    'private-size-0': 'private-empty', 'private-stale-offset': 'private-placed', 'private-one-operand': 'private-operands', 'private-outside': 'private-inside',
    'top-private': 'cid-top-private', 'stdhw-two-operands': 'one-operand', 'bluescale-two-operands': 'one-operand', 'blues-odd': 'blues-even', 'otherblues-odd': 'blues-even', 'stdvw-two-operands': 'one-operand', 'blueshift-two-operands': 'one-operand', 'bluefuzz-two-operands': 'one-operand', 'stemsnapv-empty': 'stemsnap-empty', 'fdselect-first-range-not-0': 'fdselect', 'no-endchar': 'endchar',
    'blues-descending': 'blues-ascending', 'stemsnap-empty': 'stemsnap-empty', 'order-and-13-stemsnaph': 'stemsnap-max',
    'ros-two-operands': 'ros-operands', 'ros-last': 'ros-first', 'ros-string-past-index': 'ros-strings', 'fdselect-sentinel': 'fdselect', 'fdselect-names-fd-1': 'fdselect',
    'vstem-before-hstem': 'hint-order', 'stem-after-moveto': 'hint-order', 'stem-odd-operands': 'stem-parity', 'stems-97': 'stem-count', 'stack-49': 'stack-depth',
  };
  assert.deepEqual(Object.keys(r.breaks).sort(), Object.keys(rule).sort());
  for (const [name, faults] of Object.entries(r.breaks)) assert.ok(faults.some((f) => f.startsWith(`${rule[name]}:`)), `${name}: ${faults.join(' | ')}`);
  assert.ok(r.breaks['order-and-13-stemsnaph'].some((f) => f.startsWith('private-order:')));
});

test('autohint on a CID-keyed .otf: opentype.js and readOpenTypeFont read the outlines and advances of the unhinted build', () => {
  const r = sampleRun(64607);
  // opentype.js reads no hint values from a CFF 1 Private, so this checks outlines and widths only.
  assert.deepEqual(r.opentype, { numGlyphs: 64607, privateDict: { subrs: 0, defaultWidthX: 0, nominalWidthX: 0 }, outlinesDiffer: 0, advancesDiffer: 0 });
  assert.equal(r.reopen.on.glyphs, 64607);
  assert.equal(r.reopen.on.cid, true);
  assert.equal(r.reopen.on.digest, r.reopen.off.digest, 'the hinted font reopens with the unhinted one\'s outlines');
});
