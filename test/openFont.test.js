// Opening a compiled font (docs/design/opening-compiled-fonts.md, slice 1: a static CFF .otf).
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { compileFonts } from '../src/export/compile.js';
import { readOpenTypeFont, charstringContours, CHARSTRING_LIMITS, FontBudgetError, READ_LIMITS, pointBudget } from '../src/export/readFont.js';
import { readSfnt, writeSfnt } from '../src/export/sfnt.js';
import { readCff, writeCff, readIndex, readDict, writeIndex, dictEntry, concat, encodeCharString, CID_LIMITS } from '../src/export/cff.js';
import { cidCff, fdSelect3, square, callsSubr0, NOTDEF, twoFdCff, withCff } from './fixtures/cidFont.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { readFontFile } from '../src/store/fontFile.js';
import { setup } from './support/files.js';

/** Every point of every path of a layer, in path order, as "x,y" (on-curve and off-curve alike). */
const points = (layer) => layer.paths.map((p) => p.points.map((n) => `${n.x},${n.y}`).sort().join(' ')).sort();

/** How long a hostile-input test waits on the reader before it fails: these fonts are refused in milliseconds. */
const DEADLINE = 5000;
/** Options for a hostile-input test: node:test's timeout catches a test that waits forever. */
const HOSTILE = { timeout: 3 * DEADLINE };
const WORKER_MODULES = { readOpenTypeFont: 'readFont.js', charstringContours: 'readFont.js', readDict: 'cff.js' };
// readOpenTypeFont runs a second time in slices (src/core/slices.js, inSlices over readFontSteps), as the page reads a
// font (src/store/client.js), so every hostile case holds for the sliced reader too: the same refusal or the same font.
const WORKER = `const { parentPort, workerData: { url, slicesUrl, name, args } } = require('node:worker_threads');
import(url).then(async (m) => {
  let out, t = performance.now();
  try { out = { value: m[name](...args) }; } catch (err) { out = { error: String(err) }; }
  const times = [performance.now() - t];
  if (name === 'readOpenTypeFont') {
    const { inSlices } = await import(slicesUrl);
    t = performance.now();
    try { out.sliced = { value: await inSlices(m.readFontSteps(...args)) }; } catch (err) { out.sliced = { error: String(err) }; }
    times.push(performance.now() - t);
  }
  parentPort.postMessage({ ...out, times });
});`;
/** @type {number[]} The times, in ms, of inWorker's last reads: the reader's, then the sliced one's. */
let readTimes = [];
/**
 * An export of src/export/readFont.js or cff.js (WORKER_MODULES) run on args in a worker thread, stopped after DEADLINE ms. A
 * reader that loops forever blocks its thread, so node:test's timeout alone cannot stop it; a worker
 * can be terminated, and the test then fails fast. Resolves to the return value; rejects with the
 * error the reader threw, as "Error: message", or with a deadline error. readOpenTypeFont is also run
 * in slices, and must return or throw the same. Each read's own time, in ms, is left in readTimes.
 * @param {string} name @param {...any} args
 */
function inWorker(name, ...args) {
  readTimes = [];
  const url = new URL(`../src/export/${WORKER_MODULES[name]}`, import.meta.url).href;
  const slicesUrl = new URL('../src/core/slices.js', import.meta.url).href;
  return new Promise((resolve, reject) => {
    // A memory cap, so a reader that fills memory fails this test instead of the machine.
    const w = new Worker(WORKER, { eval: true, workerData: { url, slicesUrl, name, args }, resourceLimits: { maxOldGenerationSizeMb: 1024 } });
    const timer = setTimeout(() => { w.terminate(); reject(new Error(`${name} did not return within ${DEADLINE} ms`)); }, DEADLINE);
    const done = (fn) => (v) => { clearTimeout(timer); w.terminate(); fn(v); };
    w.once('message', done((m) => {
      const { sliced, times, ...once } = m;
      readTimes = times;
      if (name === 'readOpenTypeFont' && !isDeepStrictEqual(sliced, once)) return reject(new Error(`the sliced reader differs from the reader: ${JSON.stringify(sliced)?.slice(0, 200)}`)); // not the reader's own error, which a test's pattern would match
      return 'error' in once ? reject(new Error(once.error)) : resolve(once.value);
    }));
    w.once('error', done(reject));
  });
}

test('an exported .otf reads back with its names, code points, widths, metrics and outlines', async () => {
  const font = createSampleFont();
  const built = await compileFonts(font, { format: 'otf' });
  const light = built.fonts.find((f) => f.fileName.endsWith('-Light.otf'));
  const r = readOpenTypeFont(light.bytes);
  assert.equal(r.familyName, 'Stemma Test');
  assert.equal(r.styleName, 'Light');
  assert.equal(r.unitsPerEm, font.unitsPerEm);
  assert.equal(r.report.names, 'kept');
  const m = font.masters.find((x) => x.name === 'Light');
  assert.equal(r.metrics.xHeight, m.metrics.xHeight);
  assert.equal(r.metrics.capHeight, m.metrics.capHeight);
  const n = r.glyphs.find((g) => g.name === 'n');
  assert.deepEqual(n.unicodes, [0x6e]);
  assert.equal(n.width, font.glyphs.n.layers[m.id].width);
  assert.equal(n.contours.length, 1);
  assert.equal(r.glyphs[0].name, '.notdef', 'glyph order is kept');
});

test('a charstring with subroutines, a hint mask, flex and a width reads to the same contour as the plain one', () => {
  // Plain: width 500, rmoveto 100 0, rlineto 0 100, rrcurveto 50 0 50 50 0 50, endchar.
  const n = (v) => v + 139;
  const plain = Uint8Array.of(248, 136, n(100), n(0), 21, n(0), n(100), 5, n(50), n(0), n(50), n(50), n(0), n(50), 8, 14);
  // The same with a stem hint and a hint mask, the curve in a local subroutine (index 0, bias 107),
  // the line in a global one, and the width carried by hstemhm.
  const local = [Uint8Array.of(n(50), n(0), n(50), n(50), n(0), n(50), 8, 11)];
  const global = [Uint8Array.of(n(0), n(100), 5, 11)];
  const fancy = Uint8Array.of(248, 136, n(10), n(20), 18, 19, 0x80, n(100), n(0), 21, n(-107), 29, n(-107), 10, 14);
  const a = charstringContours(plain, [], []), b = charstringContours(fancy, global, local);
  assert.deepEqual(b, a);
  assert.deepEqual(a, [[{ x: 100, y: 0, type: 'line' }, { x: 100, y: 100, type: 'line' }, { x: 150, y: 100 }, { x: 200, y: 150 }, { x: 200, y: 200, type: 'curve' }]]);
  // flex (12 35) draws its two curves.
  const flex = Uint8Array.of(n(0), n(0), 21, n(10), n(0), n(10), n(10), n(0), n(10), n(10), n(0), n(10), n(-10), n(0), n(-10), n(50), 12, 35, 14);
  assert.equal(charstringContours(flex, [], [])[0].filter((p) => p.type === 'curve').length, 2);
});

test('open a font file: a new project with the glyphs, and what was not read in the report', async () => {
  const built = await compileFonts(createSampleFont(), { format: 'otf' });
  const bold = built.fonts.find((f) => f.fileName.endsWith('-Bold.otf'));
  const { session, files } = setup();
  const o = await files.openFont({ bytes: bold.bytes, name: 'StemmaTest-Bold.otf', discard: true });
  assert.equal(session.font.familyName, 'Stemma Test');
  assert.equal(session.font.masters.length, 1);
  assert.equal(session.font.masters[0].name, 'Bold');
  const source = createSampleFont();
  const sourceLayer = source.glyphs.o.layers[source.masters.find((m) => m.name === 'Bold').id];
  const opened = session.font.glyphs.o.layers[session.font.masters[0].id];
  assert.equal(opened.width, sourceLayer.width);
  assert.equal(opened.paths.length, sourceLayer.paths.length);
  for (const g of ['n', 'o', 'v']) {
    const want = source.glyphs[g].layers[source.masters.find((m) => m.name === 'Bold').id];
    assert.deepEqual(points(session.font.glyphs[g].layers[session.font.masters[0].id]), points(want), `${g}: every point comes back where it was`);
  }
  assert.ok(opened.paths.every((p) => p.points.every((nd) => typeof nd.id === 'string')), 'every point has a stable id');
  assert.ok(o.problems.some((p) => /hints are not kept/.test(p.problem)), 'the report says hints were dropped');
});

test('a TrueType font is refused with what Stemma opens so far', async () => {
  const built = await compileFonts(createSampleFont(), { format: 'ttf' });
  assert.throws(() => readOpenTypeFont(built.fonts[0].bytes), /TrueType outlines.*\.otf/);
});

// ---------------------------------------------------------------- the charstring interpreter, operator by operator
//
// Each case is a charstring written out by hand as Type 2 tokens (#5177) and assembled below. The
// points each must draw were taken from fontTools 4.69.1 (T2CharString.draw into a RecordingPen,
// 16 December 2026), not from Stemma's own reader, and written in UFO order: the start point typed by
// the segment that closes the contour.

const OPS = {
  hstem: [1], vstem: [3], vmoveto: [4], rlineto: [5], hlineto: [6], vlineto: [7], rrcurveto: [8], callsubr: [10], return: [11],
  endchar: [14], hstemhm: [18], hintmask: [19], cntrmask: [20], rmoveto: [21], hmoveto: [22], vstemhm: [23], rcurveline: [24],
  rlinecurve: [25], vvcurveto: [26], hhcurveto: [27], callgsubr: [29], vhcurveto: [30], hvcurveto: [31],
  hflex: [12, 34], flex: [12, 35], hflex1: [12, 36], flex1: [12, 37], abs: [12, 9],
};

/** Type 2 tokens -> bytes: integers in their shortest form, operator names, and { mask } bytes as they are. */
function asm(tokens) {
  const out = [];
  for (const t of tokens) {
    if (typeof t === 'string') out.push(...OPS[t]);
    else if (typeof t === 'object') out.push(...t.mask);
    else if (t >= -107 && t <= 107) out.push(t + 139);
    else if (t >= 108 && t <= 1131) out.push(((t - 108) >> 8) + 247, (t - 108) & 255);
    else if (t >= -1131 && t <= -108) out.push(((-t - 108) >> 8) + 251, (-t - 108) & 255);
    else out.push(28, (t >> 8) & 255, t & 255);
  }
  return Uint8Array.from(out);
}

const CASES = [
  { name: "rmoveto with a width, rlineto", cs: [500, 100, 50, 'rmoveto', 100, 0, 0, 100, -100, 0, 'rlineto', 'endchar'],
    want: [[{x: 100, y: 50, type: 'line'}, {x: 200, y: 50, type: 'line'}, {x: 200, y: 150, type: 'line'}, {x: 100, y: 150, type: 'line'}]] },
  { name: "hlineto, odd count", cs: [10, 10, 'rmoveto', 100, 50, -100, 'hlineto', 'endchar'],
    want: [[{x: 10, y: 10, type: 'line'}, {x: 110, y: 10, type: 'line'}, {x: 110, y: 60, type: 'line'}, {x: 10, y: 60, type: 'line'}]] },
  { name: "vlineto, even count", cs: [10, 10, 'rmoveto', 100, 50, -100, -50, 'vlineto', 'endchar'],
    want: [[{x: 10, y: 10, type: 'line'}, {x: 10, y: 110, type: 'line'}, {x: 60, y: 110, type: 'line'}, {x: 60, y: 10, type: 'line'}]] },
  { name: "rrcurveto, two curves", cs: [0, 0, 'rmoveto', 10, 20, 30, 40, 50, 60, 5, -10, 15, -20, 25, -30, 'rrcurveto', 'endchar'],
    want: [[{x: 0, y: 0, type: 'line'}, {x: 10, y: 20}, {x: 40, y: 60}, {x: 90, y: 120, type: 'curve'}, {x: 95, y: 110}, {x: 110, y: 90}, {x: 135, y: 60, type: 'curve'}]] },
  { name: "hhcurveto with an odd dy1", cs: [0, 0, 'rmoveto', 7, 10, 20, 30, 40, 50, 11, 12, 13, 'hhcurveto', 'endchar'],
    want: [[{x: 0, y: 0, type: 'line'}, {x: 10, y: 7}, {x: 30, y: 37}, {x: 70, y: 37, type: 'curve'}, {x: 120, y: 37}, {x: 131, y: 49}, {x: 144, y: 49, type: 'curve'}]] },
  { name: "hhcurveto, even", cs: [0, 0, 'rmoveto', 10, 20, 30, 40, 50, 11, 12, 13, 'hhcurveto', 'endchar'],
    want: [[{x: 0, y: 0, type: 'line'}, {x: 10, y: 0}, {x: 30, y: 30}, {x: 70, y: 30, type: 'curve'}, {x: 120, y: 30}, {x: 131, y: 42}, {x: 144, y: 42, type: 'curve'}]] },
  { name: "vvcurveto with a dx1", cs: [0, 0, 'rmoveto', 7, 10, 20, 30, 40, 50, 11, 12, 13, 'vvcurveto', 'endchar'],
    want: [[{x: 0, y: 0, type: 'line'}, {x: 7, y: 10}, {x: 27, y: 40}, {x: 27, y: 80, type: 'curve'}, {x: 27, y: 130}, {x: 38, y: 142}, {x: 38, y: 155, type: 'curve'}]] },
  { name: "hvcurveto with a fifth argument", cs: [0, 0, 'rmoveto', 10, 20, 30, 40, 9, 'hvcurveto', 'endchar'],
    want: [[{x: 0, y: 0, type: 'line'}, {x: 10, y: 0}, {x: 30, y: 30}, {x: 39, y: 70, type: 'curve'}]] },
  { name: "hvcurveto, two curves and a fifth argument", cs: [0, 0, 'rmoveto', 10, 20, 30, 40, 50, 60, 70, 80, 9, 'hvcurveto', 'endchar'],
    want: [[{x: 0, y: 0, type: 'line'}, {x: 10, y: 0}, {x: 30, y: 30}, {x: 30, y: 70, type: 'curve'}, {x: 30, y: 120}, {x: 90, y: 190}, {x: 170, y: 199, type: 'curve'}]] },
  { name: "vhcurveto with a fifth argument", cs: [0, 0, 'rmoveto', 10, 20, 30, 40, 9, 'vhcurveto', 'endchar'],
    want: [[{x: 0, y: 0, type: 'line'}, {x: 0, y: 10}, {x: 20, y: 40}, {x: 60, y: 49, type: 'curve'}]] },
  { name: "vhcurveto, three curves", cs: [0, 0, 'rmoveto', 10, 20, 30, 40, 50, 60, 70, 80, 15, 25, 35, 45, 'vhcurveto', 'endchar'],
    want: [[{x: 0, y: 0, type: 'line'}, {x: 0, y: 10}, {x: 20, y: 40}, {x: 60, y: 40, type: 'curve'}, {x: 110, y: 40}, {x: 170, y: 110}, {x: 170, y: 190, type: 'curve'}, {x: 170, y: 205}, {x: 195, y: 240}, {x: 240, y: 240, type: 'curve'}]] },
  { name: "rcurveline", cs: [0, 0, 'rmoveto', 10, 20, 30, 40, 50, 60, 5, -10, 15, -20, 25, -30, 70, 80, 'rcurveline', 'endchar'],
    want: [[{x: 0, y: 0, type: 'line'}, {x: 10, y: 20}, {x: 40, y: 60}, {x: 90, y: 120, type: 'curve'}, {x: 95, y: 110}, {x: 110, y: 90}, {x: 135, y: 60, type: 'curve'}, {x: 205, y: 140, type: 'line'}]] },
  { name: "rlinecurve", cs: [0, 0, 'rmoveto', 10, 20, 30, 40, 10, 20, 30, 40, 50, 60, 'rlinecurve', 'endchar'],
    want: [[{x: 0, y: 0, type: 'line'}, {x: 10, y: 20, type: 'line'}, {x: 40, y: 60, type: 'line'}, {x: 50, y: 80}, {x: 80, y: 120}, {x: 130, y: 180, type: 'curve'}]] },
  { name: "flex", cs: [0, 0, 'rmoveto', 10, 1, 20, 2, 30, 3, 40, -3, 50, -2, 60, -1, 50, 'flex', 'endchar'],
    want: [[{x: 0, y: 0, type: 'line'}, {x: 10, y: 1}, {x: 30, y: 3}, {x: 60, y: 6, type: 'curve'}, {x: 100, y: 3}, {x: 150, y: 1}, {x: 210, y: 0, type: 'curve'}]] },
  { name: "hflex", cs: [0, 0, 'rmoveto', 10, 20, 7, 30, 40, 50, 60, 'hflex', 'endchar'],
    want: [[{x: 0, y: 0, type: 'line'}, {x: 10, y: 0}, {x: 30, y: 7}, {x: 60, y: 7, type: 'curve'}, {x: 100, y: 7}, {x: 150, y: 0}, {x: 210, y: 0, type: 'curve'}]] },
  { name: "hflex1", cs: [0, 0, 'rmoveto', 10, 3, 20, 4, 30, 40, 50, -6, 60, 'hflex1', 'endchar'],
    want: [[{x: 0, y: 0, type: 'line'}, {x: 10, y: 3}, {x: 30, y: 7}, {x: 60, y: 7, type: 'curve'}, {x: 100, y: 7}, {x: 150, y: 1}, {x: 210, y: 0, type: 'curve'}]] },
  { name: "flex1, mostly horizontal", cs: [0, 0, 'rmoveto', 30, 2, 30, 4, 30, 6, 30, -4, 30, -3, 33, 'flex1', 'endchar'],
    want: [[{x: 0, y: 0, type: 'line'}, {x: 30, y: 2}, {x: 60, y: 6}, {x: 90, y: 12, type: 'curve'}, {x: 120, y: 8}, {x: 150, y: 5}, {x: 183, y: 0, type: 'curve'}]] },
  { name: "flex1, mostly vertical", cs: [0, 0, 'rmoveto', 2, 30, 4, 30, 6, 30, -4, 30, -3, 30, 33, 'flex1', 'endchar'],
    want: [[{x: 0, y: 0, type: 'line'}, {x: 2, y: 30}, {x: 6, y: 60}, {x: 12, y: 90, type: 'curve'}, {x: 8, y: 120}, {x: 5, y: 150}, {x: 0, y: 183, type: 'curve'}]] },
  { name: "hmoveto with a width", cs: [600, 70, 'hmoveto', 100, 100, -100, 'hlineto', 'endchar'],
    want: [[{x: 70, y: 0, type: 'line'}, {x: 170, y: 0, type: 'line'}, {x: 170, y: 100, type: 'line'}, {x: 70, y: 100, type: 'line'}]] },
  { name: "vmoveto with a width", cs: [600, 70, 'vmoveto', 100, 100, -100, 'hlineto', 'endchar'],
    want: [[{x: 0, y: 70, type: 'line'}, {x: 100, y: 70, type: 'line'}, {x: 100, y: 170, type: 'line'}, {x: 0, y: 170, type: 'line'}]] },
  { name: "hintmask after nine stems: two mask bytes", cs: [500, 10, 20, 30, 40, 50, 60, 70, 80, 'hstemhm', 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 'hintmask', { mask: [0xff, 0x80] }, 100, 50, 'rmoveto', 100, 100, -100, 'hlineto', 'cntrmask', { mask: [0x80, 0x80] }, 20, 'vlineto', 'endchar'],
    want: [[{x: 100, y: 50, type: 'line'}, {x: 200, y: 50, type: 'line'}, {x: 200, y: 150, type: 'line'}, {x: 100, y: 150, type: 'line'}, {x: 100, y: 170, type: 'line'}]] },
  { name: "a local and a global subroutine, bias 107", cs: [0, 0, 'rmoveto', -107, 'callsubr', -106, 'callgsubr', 'endchar'], subrs: [[100, 0, 'rlineto', 'return']], gsubrs: [[], [0, 100, 'rlineto', 'return']],
    want: [[{x: 0, y: 0, type: 'line'}, {x: 100, y: 0, type: 'line'}, {x: 100, y: 100, type: 'line'}]] },
  { name: "local and global subroutines, bias 1131", cs: [0, 0, 'rmoveto', 108, 'callsubr', 109, 'callgsubr', 'endchar'], subrs: [...Array(1239).fill(['return']), [100, 0, 'rlineto', 'return']], gsubrs: [...Array(1240).fill(['return']), [0, 100, 'rlineto', 'return']],
    want: [[{x: 0, y: 0, type: 'line'}, {x: 100, y: 0, type: 'line'}, {x: 100, y: 100, type: 'line'}]] },
];

for (const c of CASES) {
  test(`charstring: ${c.name} draws the points fontTools draws`, () => {
    const got = charstringContours(asm(c.cs), (c.gsubrs ?? []).map(asm), (c.subrs ?? []).map(asm));
    assert.deepEqual(got, c.want);
  });
}

test('charstring: endchar inside a subroutine ends the glyph; what follows the call is not drawn', () => {
  // #5177: endchar "must be the last operator in a character's outline". fontTools 4.69.1 goes on
  // drawing after it, so this case is written from the spec, not from fontTools.
  const got = charstringContours(asm([0, 0, 'rmoveto', 50, 50, 'rlineto', -107, 'callsubr', 100, 100, 'rlineto']), [], [asm([50, -50, 'rlineto', 'endchar'])]);
  assert.deepEqual(got, [[{ x: 0, y: 0, type: 'line' }, { x: 50, y: 50, type: 'line' }, { x: 100, y: 0, type: 'line' }]]);
});

test('charstring: subroutines nest ten deep, as #5177 allows, and no deeper', () => {
  // Subroutine k calls k + 1; the last draws a line. The glyph's call to subroutine 0 is the first of `calls`.
  const chain = (calls) => Array.from({ length: calls }, (_, k) => asm(k < calls - 1 ? [k + 1 - 107, 'callsubr', 'return'] : [10, 0, 'rlineto', 'return']));
  const glyph = asm([0, 0, 'rmoveto', -107, 'callsubr', 'endchar']);
  assert.deepEqual(charstringContours(glyph, [], chain(10)), [[{ x: 0, y: 0, type: 'line' }, { x: 10, y: 0, type: 'line' }]]);
  assert.throws(() => charstringContours(glyph, [], chain(11)), /nested more than 10 deep/);
  // return ends the subroutine: bytes after it are not run.
  assert.deepEqual(charstringContours(glyph, [], [asm([10, 0, 'rlineto', 'return', 50, 50, 'rlineto'])]), [[{ x: 0, y: 0, type: 'line' }, { x: 10, y: 0, type: 'line' }]]);
});

test('charstring: an accented glyph built with endchar (seac) is refused, with or without a width', () => {
  assert.throws(() => charstringContours(asm([0, 0, 65, 97, 'endchar']), [], []), /seac/);
  assert.throws(() => charstringContours(asm([500, 0, 0, 65, 97, 'endchar']), [], []), /seac/);
  assert.deepEqual(charstringContours(asm([500, 'endchar']), [], []), [], 'a width alone is an empty glyph');
});

test('charstring: too few numbers for an operator throw instead of drawing NaN', () => {
  for (const cs of [['rmoveto'], [5, 'hmoveto', 'rlineto'], [0, 0, 'rmoveto', 1, 2, 3, 'rrcurveto'], [0, 0, 'rmoveto', 1, 2, 3, 4, 5, 6, 'rcurveline'],
    [0, 0, 'rmoveto', 1, 2, 3, 4, 5, 6, 'rlinecurve'], [0, 0, 'rmoveto', 1, 2, 3, 'hhcurveto'], [0, 0, 'rmoveto', 1, 2, 3, 'vvcurveto'],
    [0, 0, 'rmoveto', 1, 2, 3, 'hvcurveto'], [0, 0, 'rmoveto', 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 'flex'], [0, 0, 'rmoveto', 1, 2, 3, 4, 5, 6, 'hflex'],
    [0, 0, 'rmoveto', 1, 2, 3, 4, 5, 6, 7, 8, 'hflex1'], [0, 0, 'rmoveto', 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 'flex1'], [0, 0, 'rmoveto', 'callsubr']]) {
    assert.throws(() => charstringContours(asm(cs), [], []), /of the \d+ numbers it takes/, cs.join(' '));
  }
});

test('charstring: the argument stack holds 48 numbers, not 49', () => {
  const pairs = (n) => Array.from({ length: n }, () => [1, 1]).flat();
  assert.equal(charstringContours(asm([0, 0, 'rmoveto', ...pairs(24), 'rlineto']), [], [])[0].length, 25);
  assert.throws(() => charstringContours(asm([0, 0, 'rmoveto', ...pairs(24), 1, 'rlineto']), [], []), /more than 48 numbers/);
});

test('charstring: an arithmetic operator, or a number cut off at the end, is refused', () => {
  assert.throws(() => charstringContours(asm([0, 0, 'rmoveto', -5, 'abs']), [], []), /operator 12 9/);
  assert.throws(() => charstringContours(Uint8Array.of(139, 139, 21, 247), [], []), /cut off/);
});

test('charstring: a subroutine fan-out bomb stops at the glyph budget instead of running for seconds', HOSTILE, async () => {
  // Subroutine k calls k + 1 eight times, ten levels down: 8^9 lines if run to the end.
  const subrs = Array.from({ length: 10 }, (_, k) => asm(k < 9 ? [...Array(8).fill([k + 1 - 107, 'callsubr']).flat(), 'return'] : [1, 1, 'rlineto', 'return']));
  const t = performance.now();
  await assert.rejects(inWorker('charstringContours', asm([0, 0, 'rmoveto', -107, 'callsubr', 'endchar']), [], subrs), new RegExp(`more than ${CHARSTRING_LIMITS.glyphOps} operations in one glyph`));
  assert.ok(performance.now() - t < 2000, 'it stops well before the bomb would');
  // The whole font's budget is shared across its glyphs: past it, the font is refused, not the glyph.
  const budget = { left: 50, total: 50 };
  const square = asm([0, 0, 'rmoveto', 10, 10, -10, 'hlineto', 'endchar']);
  for (let k = 0; k < 6; k++) charstringContours(square, [], [], budget);
  assert.throws(() => charstringContours(square, [], [], budget), FontBudgetError);
});

// ---------------------------------------------------------------- hostile and damaged fonts

let sample;
/** The sample font's Bold .otf, built once. */
async function sampleOtf() {
  sample ??= (await compileFonts(createSampleFont(), { format: 'otf' })).fonts.find((f) => f.fileName.endsWith('-Bold.otf')).bytes;
  return sample;
}
/** The font with some tables changed: change(tables) gets and edits a plain object of tag -> bytes. */
function patched(bytes, change) {
  const tables = Object.fromEntries(readSfnt(bytes).tables);
  change(tables);
  return writeSfnt(tables, 'OTTO');
}
/** A font whose CFF table is edited by change(cff) (readCff's shape). */
const patchedCff = (bytes, change) => patched(bytes, (t) => { const cff = readCff(t['CFF ']); change(cff); t['CFF '] = writeCff(cff); });

/** A cmap table of the given subtables, each { platform, encoding, bytes }. */
function cmapTable(subs) {
  const head = 4 + subs.length * 8;
  const total = head + subs.reduce((n, s) => n + s.bytes.length, 0);
  const out = new Uint8Array(total), v = new DataView(out.buffer);
  v.setUint16(2, subs.length);
  let at = head;
  subs.forEach((s, i) => { v.setUint16(4 + i * 8, s.platform); v.setUint16(6 + i * 8, s.encoding); v.setUint32(8 + i * 8, at); out.set(s.bytes, at); at += s.bytes.length; });
  return out;
}
/** A format 12 subtable of [start, end, first glyph id] groups. */
function format12(groups) {
  const out = new Uint8Array(16 + groups.length * 12), v = new DataView(out.buffer);
  v.setUint16(0, 12); v.setUint32(4, out.length); v.setUint32(12, groups.length);
  groups.forEach(([a, b, g], i) => { v.setUint32(16 + i * 12, a); v.setUint32(20 + i * 12, b); v.setUint32(24 + i * 12, g); });
  return out;
}
/** A format 4 subtable of [start, end, idDelta] segments (no range offsets), then the closing 0xFFFF segment. */
function format4(segments) {
  const segs = [...segments, [0xffff, 0xffff, 1]], n = segs.length;
  const out = new Uint8Array(16 + n * 8), v = new DataView(out.buffer);
  v.setUint16(0, 4); v.setUint16(2, out.length & 0xffff); v.setUint16(6, n * 2);
  segs.forEach(([a, b, d], i) => { v.setUint16(14 + i * 2, b); v.setUint16(16 + n * 2 + i * 2, a); v.setInt16(16 + n * 4 + i * 2, d); });
  return out;
}

test('cmap: format 12 is chosen over format 4, and glyph ids past the font are dropped', HOSTILE, async () => {
  const bytes = await sampleOtf();
  const names = readOpenTypeFont(bytes).glyphs.map((g) => g.name);
  const n = names.indexOf('n'), o = names.indexOf('o');
  const font = readOpenTypeFont(patched(bytes, (t) => {
    t.cmap = cmapTable([
      { platform: 3, encoding: 1, bytes: format4([[0x41, 0x41, n - 0x41], [0x43, 0x44, 9000 - 0x43]]) },
      { platform: 3, encoding: 10, bytes: format12([[0x41, 0x41, o], [0x42, 0x42, 9999]]) },
    ]);
  }));
  assert.deepEqual(font.glyphs[o].unicodes, [0x41], 'format 12 wins');
  assert.deepEqual(font.glyphs[n].unicodes, []);
  assert.ok(!font.glyphs.some((g) => g.unicodes.includes(0x42)), 'a glyph id the font does not have maps nothing');
  assert.ok(font.report.problems.includes('the cmap table maps 1 code point to glyphs the font does not have; they were left out'), font.report.problems.join('; '));
  // Format 4 alone: its two code points past the font are dropped and counted the same way.
  const four = readOpenTypeFont(patched(bytes, (t) => { t.cmap = cmapTable([{ platform: 3, encoding: 1, bytes: format4([[0x41, 0x41, n - 0x41], [0x43, 0x44, 9000 - 0x43]]) }]); }));
  assert.deepEqual(four.glyphs[n].unicodes, [0x41]);
  assert.ok(four.report.problems.includes('the cmap table maps 2 code points to glyphs the font does not have; they were left out'), four.report.problems.join('; '));
});

test('cmap: a group past U+10FFFF is clamped, and ranges that cover more than Unicode are refused at once', HOSTILE, async () => {
  const bytes = await sampleOtf();
  const font = readOpenTypeFont(patched(bytes, (t) => { t.cmap = cmapTable([{ platform: 3, encoding: 10, bytes: format12([[0x10fff0, 0xffffffff, 0]]) }]); }));
  const codes = font.glyphs.flatMap((g) => g.unicodes);
  assert.ok(codes.length && codes.every((c) => c <= 0x10ffff), 'no code point past U+10FFFF');
  assert.ok(font.report.problems.includes(`the cmap table maps ${16 - font.glyphs.length} code points to glyphs the font does not have; they were left out`), 'the 16 code points up to U+10FFFF, less the glyphs the font has');
  const t0 = performance.now();
  const twice = patched(bytes, (t) => { t.cmap = cmapTable([{ platform: 3, encoding: 10, bytes: format12([[0, 0xffffffff, 0], [0, 0xffffffff, 0]]) }]); });
  await assert.rejects(inWorker('readOpenTypeFont', twice), /maps more code points than there are/);
  const segs = patched(bytes, (t) => { t.cmap = cmapTable([{ platform: 3, encoding: 1, bytes: format4(Array.from({ length: 20000 }, () => [0, 0xfffe, 1])) }]); });
  await assert.rejects(inWorker('readOpenTypeFont', segs), /maps more code points than there are/);
  assert.ok(performance.now() - t0 < 2000, 'refused without walking every range');
});

test('CFF INDEX: items are views, not copies, and offsets that go down or run past the end are refused', HOSTILE, () => {
  const b = Uint8Array.of(0, 2, 1, 1, 3, 4, 0xaa, 0xbb, 0xcc);
  const { items, end } = readIndex(b, 0);
  assert.deepEqual(items.map((x) => [...x]), [[0xaa, 0xbb], [0xcc]]);
  assert.equal(end, 9);
  assert.equal(items[0].buffer, b.buffer, 'a view into the table');
  assert.throws(() => readIndex(Uint8Array.of(0, 2, 1, 1, 3, 2, 0xaa, 0xbb), 0), /do not start at 1 and go up/);
  assert.throws(() => readIndex(Uint8Array.of(0, 1, 1, 1, 200, 0xaa), 0), /runs past the end/);
  assert.throws(() => readIndex(Uint8Array.of(0, 1, 1, 2, 2, 0xaa), 0), /do not start at 1/);
  assert.throws(() => readIndex(Uint8Array.of(0xff, 0xff, 4, 0, 0, 0, 1), 0), /offsets run past the end/);
  assert.throws(() => readIndex(Uint8Array.of(0, 1, 7, 1, 2), 0), /offset size 7/);
});

test('a glyph whose charstring underflows the stack opens empty and is named in the report', HOSTILE, async () => {
  const bytes = await sampleOtf();
  const names = readOpenTypeFont(bytes).glyphs.map((g) => g.name);
  const bad = patchedCff(bytes, (cff) => { cff.charStrings[names.indexOf('o')] = asm(['rmoveto', 'endchar']); });
  const font = readOpenTypeFont(bad);
  const o = font.glyphs.find((g) => g.name === 'o');
  assert.deepEqual(o.contours, []);
  assert.ok(font.report.problems.some((p) => /^o: rmoveto with 0 of the 2 numbers it takes; opened empty$/.test(p)), font.report.problems.join('; '));
  assert.ok(font.glyphs.find((g) => g.name === 'n').contours.length, 'the other glyphs still open');
});

test('a font whose glyphs together run past the font budget is refused', HOSTILE, async () => {
  const bytes = await sampleOtf();
  const saved = { ...CHARSTRING_LIMITS };
  Object.assign(CHARSTRING_LIMITS, { fontOpsMin: 20, opsPerGlyph: 1 });
  try {
    assert.throws(() => readOpenTypeFont(bytes), /run more than 20 operations in all/);
  } finally { Object.assign(CHARSTRING_LIMITS, saved); }
  assert.ok(readOpenTypeFont(bytes).glyphs.length, 'and opens with the real budget');
});

test('a glyph named __proto__ is kept, under a name a project can hold, and the report says so', HOSTILE, async () => {
  const bytes = await sampleOtf();
  const names = readOpenTypeFont(bytes).glyphs.map((g) => g.name);
  const gid = names.indexOf('o');
  const renamed = patchedCff(bytes, (cff) => {
    cff.strings = [...cff.strings, new TextEncoder().encode('__proto__')];
    const sid = 391 + cff.strings.length - 1, charset = cff.charset.slice();
    charset[1 + (gid - 1) * 2] = sid >> 8; charset[2 + (gid - 1) * 2] = sid & 255;
    cff.charset = charset;
  });
  const { session, files } = setup();
  const o = await files.openFont({ bytes: renamed, name: 'Proto.otf', discard: true });
  assert.ok(Object.hasOwn(session.font.glyphs, '__proto__.1'), Object.keys(session.font.glyphs).join(' '));
  assert.equal(Object.keys(session.font.glyphs).length, names.length, 'no glyph is lost');
  assert.equal(session.font.glyphs['__proto__.1'].layers[session.font.masters[0].id].paths.length, readOpenTypeFont(bytes).glyphs[gid].contours.length, 'with its outline');
  assert.ok(o.problems.some((p) => /__proto__.*opened as __proto__\.1/.test(p.problem)), o.problems.map((p) => p.problem).join('; '));
});

test('a cut-short file, and a font with no horizontal metrics, are refused in words', HOSTILE, async () => {
  const bytes = await sampleOtf();
  const { tables } = readSfnt(bytes);
  const cutHmtx = patched(bytes, (t) => { t.hmtx = t.hmtx.subarray(0, 2); });
  assert.throws(() => readOpenTypeFont(cutHmtx), /hmtx table is shorter than the hhea table says/);
  const cutCmap = patched(bytes, (t) => { t.cmap = t.cmap.subarray(0, 12); });
  assert.throws(() => readOpenTypeFont(cutCmap), /^Error: The file is cut short or damaged/);
  const hhea = tables.get('hhea').slice();
  hhea[34] = 0; hhea[35] = 0;
  assert.throws(() => readOpenTypeFont(patched(bytes, (t) => { t.hhea = hhea; })), /numberOfHMetrics is 0/);
});

test('CFF DICT: a real number with no end nibble is refused instead of read forever', HOSTILE, async () => {
  // Byte 30 starts a real; its nibbles end at a nibble f. These have none before the DICT ends.
  await assert.rejects(inWorker('readDict', Uint8Array.of(30, 0x12, 0x34)), /real number that does not end/);
  const bytes = await sampleOtf();
  const bad = patchedCff(bytes, (cff) => { cff.privateDict = [...cff.privateDict, { op: -1, operands: [], raw: Uint8Array.of(30, 0x12, 0x34) }]; });
  await assert.rejects(inWorker('readOpenTypeFont', bad), /real number that does not end/);
});

/**
 * The sample font with `count` glyphs: glyph 0 kept, every other glyph drawn by `charString` and named
 * by string id `sid` (charset format 0), with `strings` and `gsubrs` as the CFF's string INDEX and
 * global subroutines, and maxp and hmtx made to agree.
 */
function withGlyphs(bytes, count, { sid = 66, charString = Uint8Array.of(14), strings, gsubrs } = {}) {
  return patched(bytes, (t) => {
    const cff = readCff(t['CFF ']);
    cff.charStrings = [cff.charStrings[0], ...Array.from({ length: count - 1 }, () => charString)];
    const charset = new Uint8Array(1 + (count - 1) * 2);
    for (let k = 0; k < count - 1; k++) { charset[1 + k * 2] = sid >> 8; charset[2 + k * 2] = sid & 255; }
    cff.charset = charset;
    if (strings) cff.strings = strings;
    if (gsubrs) cff.gsubrs = gsubrs;
    t['CFF '] = writeCff(cff);
    const maxp = t.maxp.slice(); maxp[4] = count >> 8; maxp[5] = count & 255; t.maxp = maxp;
    const nhm = (t.hhea[34] << 8) | t.hhea[35];
    const hmtx = new Uint8Array(nhm * 4 + (count - nhm) * 2); hmtx.set(t.hmtx.subarray(0, nhm * 4)); t.hmtx = hmtx;
  });
}

test('20,000 glyphs that share one name each take the next free suffix, in time that grows with the count', HOSTILE, async () => {
  const count = 20000;
  const many = withGlyphs(await sampleOtf(), count); // SID 66 is "a"
  const t0 = performance.now();
  const font = await inWorker('readOpenTypeFont', many);
  const ms = performance.now() - t0;
  const names = font.glyphs.map((g) => g.name);
  assert.equal(new Set(names).size, count, 'every name is different');
  assert.deepEqual(names.slice(1, 4), ['a', 'a.1', 'a.2']);
  assert.equal(names[count - 1], `a.${count - 2}`);
  assert.ok(ms < 3000, `read in ${Math.round(ms)} ms`);
});

test('a glyph name longer than OpenType allows is shortened to 63 characters, and the report says so', HOSTILE, async () => {
  const bytes = await sampleOtf();
  const names = readOpenTypeFont(bytes).glyphs.map((g) => g.name);
  const gid = names.indexOf('o');
  const long = patchedCff(bytes, (cff) => {
    cff.strings = [...cff.strings, new Uint8Array(200000).fill(0x6f)];
    const sid = 391 + cff.strings.length - 1, charset = cff.charset.slice();
    charset[1 + (gid - 1) * 2] = sid >> 8; charset[2 + (gid - 1) * 2] = sid & 255;
    cff.charset = charset;
  });
  const font = await inWorker('readOpenTypeFont', long);
  assert.equal(READ_LIMITS.nameLength, 63);
  assert.equal(font.glyphs[gid].name, 'o'.repeat(63));
  assert.ok(font.report.problems.includes('1 glyph name was longer than the 63 characters OpenType allows and was shortened to 63'), font.report.problems.join('; '));
});

test('65,535 glyphs named by one 20,000-byte string open in seconds: the string is decoded once, and shortened', HOSTILE, async () => {
  // Review of PR #450, round 4: each glyph decoded the string again and kept its own copy, and the
  // .N suffixes and file names of 20,000-character names were built one by one (no return in 60 s).
  const count = 65535;
  const base = await sampleOtf();
  const strings = [...readCff(readSfnt(base).tables.get('CFF ')).strings];
  const font = withGlyphs(base, count, { strings: [...strings, new Uint8Array(20000).fill(0x61)], sid: 391 + strings.length });
  const t0 = performance.now();
  const r = await inWorker('readOpenTypeFont', font);
  const ms = performance.now() - t0;
  assert.equal(r.glyphs.length, count);
  assert.equal(r.glyphs[1].name, 'a'.repeat(63));
  assert.equal(r.glyphs[count - 1].name, `${'a'.repeat(63)}.${count - 2}`);
  assert.ok(r.report.problems.includes(`${count - 1} glyph names were longer than the 63 characters OpenType allows and were shortened to 63`), r.report.problems.slice(0, 3).join('; '));
  assert.ok(ms < DEADLINE, `read in ${Math.round(ms)} ms`);
});

test('a font of 8,000 glyphs opens as a project in time that grows with the count', HOSTILE, async () => {
  // Saving the new project looked, for each glyph file, through every file written: quadratic, 9.7 s
  // for 8,000 glyphs and about ten minutes for 65,535. It now takes about a second.
  const count = 8000;
  const base = await sampleOtf();
  const strings = [...readCff(readSfnt(base).tables.get('CFF ')).strings];
  const named = patched(withGlyphs(base, count), (t) => {
    const cff = readCff(t['CFF ']);
    cff.strings = [...strings, ...Array.from({ length: count }, (_, k) => new TextEncoder().encode(`g${k}`))];
    const charset = cff.charset.slice();
    for (let k = 0; k < count - 1; k++) { const sid = 391 + strings.length + k; charset[1 + k * 2] = sid >> 8; charset[2 + k * 2] = sid & 255; }
    cff.charset = charset;
    t['CFF '] = writeCff(cff);
  });
  const { session, files } = setup();
  const t0 = performance.now();
  await files.openFont({ bytes: named, name: 'Many.otf', discard: true });
  const ms = performance.now() - t0;
  assert.equal(Object.keys(session.font.glyphs).length, count);
  assert.ok(ms < 5000, `opened in ${Math.round(ms)} ms`);
});

test('16,000 glyph names that all make one file name get numbered file names, in time that grows with the count', async () => {
  // Review of PR #450, round 5: glyphFileName counted from 1 again for every glyph whose file name
  // clashed, so names that all become "________________" (16 of * and ?) were quadratic: 35.6 s here.
  const count = 16000;
  const wild = (k) => Array.from({ length: 16 }, (_, b) => ((k >> b) & 1 ? '*' : '?')).join('');
  const base = await sampleOtf();
  const strings = [...readCff(readSfnt(base).tables.get('CFF ')).strings];
  const named = patched(withGlyphs(base, count), (t) => {
    const cff = readCff(t['CFF ']);
    cff.strings = [...strings, ...Array.from({ length: count }, (_, k) => new TextEncoder().encode(wild(k)))];
    const charset = cff.charset.slice();
    for (let k = 0; k < count - 1; k++) { const sid = 391 + strings.length + k; charset[1 + k * 2] = sid >> 8; charset[2 + k * 2] = sid & 255; }
    cff.charset = charset;
    t['CFF '] = writeCff(cff);
  });
  const t0 = performance.now();
  const { tree } = readFontFile(named);
  const ms = performance.now() - t0;
  const files = [...tree.keys()].filter((p) => p.includes('/glyphs/') && p.endsWith('.glif')).map((p) => p.split('/').pop());
  assert.equal(new Set(files).size, count, 'every glyph has its own file');
  assert.ok(files.includes('________________.glif'));
  assert.ok(files.includes(`________________${String(count - 2).padStart(15, '0')}.glif`), 'the last clash takes the next number');
  assert.ok(ms < 3000, `read in ${Math.round(ms)} ms`);
});

/** A name table of records, each { platform, encoding, lang, id }, all over the same `length` bytes of string data ("FFFF…" in UTF-16BE). */
function nameTable(records, length) {
  const head = 6 + records.length * 12;
  const out = new Uint8Array(head + length), v = new DataView(out.buffer);
  v.setUint16(2, records.length); v.setUint16(4, head & 0xffff);
  records.forEach(({ platform, encoding, lang, id }, i) => {
    const r = 6 + i * 12;
    v.setUint16(r, platform); v.setUint16(r + 2, encoding); v.setUint16(r + 4, lang); v.setUint16(r + 6, id); v.setUint16(r + 8, length); v.setUint16(r + 10, 0);
  });
  for (let k = head; k + 1 < out.length; k += 2) { out[k] = 0; out[k + 1] = 0x46; }
  return out;
}

test('name: 65,535 records over one 64 KB string are read in milliseconds, decoding only the names used', HOSTILE, async () => {
  // Review of PR #450, round 4: every record was decoded before its id or rank was looked at (22 s).
  const records = Array.from({ length: 65535 }, (_, i) => ({ platform: 3, encoding: 1, lang: 0x409, id: i % 3 ? 1 : 5 }));
  const font = patched(await sampleOtf(), (t) => { t.name = nameTable(records, 65534); });
  const t0 = performance.now();
  const r = await inWorker('readOpenTypeFont', font);
  const ms = performance.now() - t0;
  // storageOffset is 16 bits, so with this many records the string data overlaps the records; the
  // name read is noise, but it is one 65,534-byte name, read once.
  assert.equal(r.familyName.length, 32767);
  assert.ok(ms < 2000, `read in ${Math.round(ms)} ms`);
  // The rank still decides, in either record order: the Windows English record (UTF-16, "FF") wins
  // over the Mac Roman one over the same bytes (read one byte a character, "\0F\0F").
  // Only ids 1, 2, 16 and 17 are decoded: 65,535 records each of its own id, over the same string,
  // decode four, not 65,535 (round 5: dropping the id filter passed every test).
  const distinct = Array.from({ length: 65535 }, (_, i) => ({ platform: 3, encoding: 1, lang: 0x409, id: i }));
  const ids = patched(await sampleOtf(), (t) => { t.name = nameTable(distinct, 65534); });
  const t1 = performance.now();
  const byId = await inWorker('readOpenTypeFont', ids);
  const idMs = performance.now() - t1;
  assert.equal(byId.familyName.length, 32767, 'the typographic family, id 16');
  assert.ok(idMs < 2000, `read in ${Math.round(idMs)} ms`);
  const mac = { platform: 1, encoding: 0, lang: 0, id: 1 }, win = { platform: 3, encoding: 1, lang: 0x409, id: 1 };
  const ranked = patched(await sampleOtf(), (t) => { t.name = nameTable([mac, win], 4); });
  const reversed = patched(await sampleOtf(), (t) => { t.name = nameTable([win, mac], 4); });
  assert.equal(readOpenTypeFont(reversed).familyName, 'FF', 'a Mac record after it does not replace it');
  assert.equal(readOpenTypeFont(ranked).familyName, 'FF', 'Windows English beats Mac Roman');
});

/** The sample font with `extra` more directory records, each over the whole file, after its real tables. */
function withDirectory(bytes, extra) {
  const { tables } = readSfnt(bytes);
  const tags = [...tables.keys()], n = tags.length + extra;
  const dir = 12 + n * 16;
  let size = dir;
  const at = tags.map((tag) => { const a = size; size += (tables.get(tag).length + 3) & ~3; return a; });
  const out = new Uint8Array(size), v = new DataView(out.buffer);
  v.setUint32(0, 0x4f54544f); v.setUint16(4, n);
  const record = (i, tag, offset, length) => {
    for (let k = 0; k < 4; k++) out[12 + i * 16 + k] = tag.charCodeAt(k);
    v.setUint32(12 + i * 16 + 8, offset); v.setUint32(12 + i * 16 + 12, length);
  };
  tags.forEach((tag, i) => { record(i, tag, at[i], tables.get(tag).length); out.set(tables.get(tag), at[i]); });
  for (let e = 0; e < extra; e++) record(tags.length + e, `X${String.fromCharCode(33 + (e >> 12) % 90, 33 + (e >> 6) % 64, 33 + e % 64)}`, 0, size);
  return out;
}

test('sfnt: 65,000 directory records over the whole file cost a view each, not a copy, and a record past the end is refused', HOSTILE, async () => {
  // Review of PR #450, round 4: each record copied its table (65,535 whole-file records: out of memory).
  const big = withDirectory(await sampleOtf(), 65000);
  const t0 = performance.now();
  const r = await inWorker('readOpenTypeFont', big);
  assert.equal(r.glyphs.length, readOpenTypeFont(await sampleOtf()).glyphs.length);
  assert.ok(performance.now() - t0 < 3000);
  const { tables } = readSfnt(big);
  assert.equal(tables.get('CFF ').buffer, big.buffer, 'tables are views into the file');
  const past = big.slice(0, 12 + 16 * 3);
  new DataView(past.buffer).setUint16(4, 3);
  new DataView(past.buffer).setUint32(12 + 8, 0); new DataView(past.buffer).setUint32(12 + 12, past.length + 1);
  assert.throws(() => readSfnt(past), /table runs past the end of the file/);
  assert.throws(() => readSfnt(big.slice(0, 1000)), /lists \d+ tables but the file ends before it does/);
});

/** A font whose 20,000 glyphs draw about 18,000 points each. */
async function pointBomb() {
  // Each glyph calls a subroutine fan-out of 6 x 8 x 8 hlineto runs of 47 lines: about 18,000 points
  // a glyph, within the glyph's operation budget, from a 3-byte charstring.
  const run = [...Array.from({ length: 47 }, (_, k) => (k % 2 ? -10 : 10)), 'hlineto'];
  const leaf = asm([...run, 'return']);
  const eight = (callee) => asm([...Array.from({ length: 8 }, () => [callee - 107, 'callgsubr']).flat(), 'return']);
  const gsubrs = [leaf, eight(0), eight(1)];
  const glyph = asm([0, 0, 'rmoveto', ...Array.from({ length: 6 }, () => [2 - 107, 'callgsubr']).flat(), 'endchar']);
  return withGlyphs(await sampleOtf(), 20000, { charString: glyph, gsubrs });
}

test('a font whose outlines draw more points than its size allows is refused fast, before it fills memory', HOSTILE, async () => {
  const font = await pointBomb();
  await assert.rejects(inWorker('readOpenTypeFont', font), new RegExp(`draw more than ${pointBudget(font.length)} points in all, more than a font of its size holds`));
  // Each read is timed alone, the reader's and the sliced one's (Fable's review of PR #480, note 6).
  assert.equal(readTimes.length, 2);
  for (const ms of readTimes) assert.ok(ms < 2000, `refused in ${readTimes.map(Math.round).join(' and ')} ms`);
});

test('CFF: a name-keyed font whose Private DICT claims megabytes is refused at once (#528)', HOSTILE, async () => {
  // Every byte an operator: 4 MB took 1.8 s and 1.2 GB, and the font still opened.
  const font = patchedCff(await sampleOtf(), (cff) => { cff.privateDict = [{ op: 21, operands: [], raw: new Uint8Array(4_000_000).fill(21) }]; });
  await assert.rejects(inWorker('readOpenTypeFont', font), /a DICT takes 4000000 bytes, more than the 65536 Stemma reads/);
  for (const ms of readTimes) assert.ok(ms < 500, `refused in ${readTimes.map(Math.round).join(' and ')} ms`);
});

test('CFF: a DICT is read up to its limits and refused one past them (#528)', () => {
  assert.equal(readDict(new Uint8Array(65_536).fill(21)).length, 65_536);
  assert.throws(() => readDict(new Uint8Array(65_537).fill(21)), /a DICT takes 65537 bytes/);
  const operands = (/** @type {number} */ n) => Uint8Array.of(...new Array(n).fill(139), 6);
  assert.equal(readDict(operands(48))[0].operands.length, 48);
  assert.throws(() => readDict(operands(49)), /more than the 48 operands it may take/);
});

test('a font refused by the 2-million ceiling is called too large, not built to harm (#527)', HOSTILE, async () => {
  const font = await pointBomb();
  const large = new Uint8Array(1_100_000); // the file's size allows 2.2 million points, so the ceiling refuses it
  large.set(font);
  assert.ok(font.length < large.length);
  assert.throws(() => readOpenTypeFont(large), (/** @type {Error} */ e) => {
    assert.ok(e instanceof FontBudgetError);
    assert.match(e.message, /more than 2000000 points in all, the most Stemma opens in one font so far\. Open a version of it with fewer glyphs/);
    assert.doesNotMatch(e.message, /built to|its size/);
    return true;
  });
});

test('the point budget is two points a byte, from 250,000 to 2 million, pinned to its numbers', () => {
  // Review of PR #450, round 5: the refusal test above takes its number from pointBudget, so a changed
  // rate or ceiling passed it; these are the numbers the design doc states.
  assert.equal(pointBudget(0), 250_000);
  assert.equal(pointBudget(500_000), 1_000_000);
  assert.equal(pointBudget(1e9), 2_000_000);
});

test('every curve spends three points of the budget, and the budget is refused one point short', () => {
  // Review of PR #450, round 5: with curveTo spending nothing, every test still passed.
  const curves = 50;
  const cs = asm([0, 0, 'rmoveto', ...Array.from({ length: curves }, () => [10, 0, 10, 10, 0, 10, 'rrcurveto']).flat(), 'endchar']);
  const budget = (points) => ({ left: CHARSTRING_LIMITS.fontOpsMin, total: CHARSTRING_LIMITS.fontOpsMin, points, pointsTotal: points });
  const need = 1 + 3 * curves;
  const exact = budget(need);
  assert.equal(charstringContours(cs, [], [], exact)[0].length, need, 'the move and three points a curve');
  assert.equal(exact.points, 0, 'the move and every curve were spent');
  assert.throws(() => charstringContours(cs, [], [], budget(need - 1)), FontBudgetError);
});

/** The font with its CFF charset replaced by `charset` bytes appended at the very end of the CFF table. */
function withCharsetAtEnd(bytes, charset) {
  return patched(bytes, (t) => {
    const cff = t['CFF '], raw = readCff(cff).topDict.find((e) => e.op === 15).raw; // charset, written in the 5-byte form
    let at = -1;
    for (let i = 0; i + raw.length <= cff.length && at < 0; i++) if (raw.every((v, k) => cff[i + k] === v)) at = i;
    const out = new Uint8Array(cff.length + charset.length);
    out.set(cff); out.set(charset, cff.length);
    new DataView(out.buffer).setInt32(at + 1, cff.length);
    t['CFF '] = out;
  });
}

test('CFF charset: one that ends before it names every glyph is refused, in each of formats 0, 1 and 2', HOSTILE, async () => {
  const bytes = await sampleOtf();
  assert.ok(readOpenTypeFont(bytes).glyphs.length > 2, 'the sample has glyphs past the one these charsets name');
  // Each names glyph 1 (SID 66, "a") and then ends with the table.
  const cut = { 0: [0, 0, 66], 1: [1, 0, 66, 0], 2: [2, 0, 66, 0, 0] };
  for (const [format, charset] of Object.entries(cut)) {
    const font = withCharsetAtEnd(bytes, charset);
    await assert.rejects(inWorker('readOpenTypeFont', font), /The CFF charset ends before it names all \d+ glyphs/, `format ${format}`);
    // The autohinter's reader (src/export/cff.js) measures the charset the same way and refuses it too.
    assert.throws(() => readCff(readSfnt(font).tables.get('CFF ')), /charset ends before it covers every glyph/, `format ${format}, readCff`);
  }
  // A whole charset at the same place still reads: the refusal is about the length, not the place.
  const names = readOpenTypeFont(bytes).glyphs.map((g) => g.name);
  const whole = withCharsetAtEnd(bytes, [...readCff(readSfnt(bytes).tables.get('CFF ')).charset]);
  assert.deepEqual(readOpenTypeFont(whole).glyphs.map((g) => g.name), names);
});

// ---------------------------------------------------------------- CID-keyed fonts (#495)
//
// CIDFonts' CFF tables built by hand (test/fixtures/cidFont.js), dropped into craftedFont's .otf.

const side = (glyph) => (glyph.contours.length ? Math.max(...glyph.contours[0].map((q) => q.x)) : 0);

test('readCff (the autohinter\'s reader) takes a one-Font-DICT CIDFont and refuses the rest with what to do (#494)', () => {
  const glyphs = [NOTDEF, ...Array.from({ length: 11 }, () => encodeCharString([0, 0, { op: 21 }, 10, 0, { op: 5 }, { op: 14 }]))];
  const one = cidCff({ charStrings: glyphs, fdSelect: fdSelect3([[0, 0]], 12), fds: [{ priv: dictEntry(10, [40]) }] });
  const cff = readCff(one);
  assert.equal(cff.cid?.fds.length, 1);
  assert.deepEqual(cff.privateDict.map((e) => [e.op, e.operands]), [[10, [40]]], 'the Font DICT\'s Private is the one privateDict');
  // Written back in cffWrite's form (the Private's size in its short form; the 64,607-glyph build is byte for byte,
  // test/manyGlyphs.test.js), it reads the same.
  const again = readCff(writeCff(cff));
  assert.deepEqual(again.privateDict.map((e) => [e.op, e.operands]), [[10, [40]]]);
  assert.deepEqual(again.charStrings, cff.charStrings);
  assert.deepEqual(again.cid?.fdSelect, cff.cid?.fdSelect);
  const two = cidCff({ charStrings: glyphs, fdSelect: fdSelect3([[0, 0], [6, 1]], 12), fds: [{}, {}] });
  assert.throws(() => readCff(two), /a CIDFont with 2 Font DICTs, where Stemma writes one \(readCff reads only the CIDFont Stemma writes; export without --autohint/);
  const noPrivate = writeCff({ ...cff, cid: { ...cff.cid, fds: [{ dict: cff.cid.fds[0].dict.filter((e) => e.op !== 18) }] } });
  assert.throws(() => readCff(noPrivate), /a CIDFont whose Font DICT has no Private DICT, so hints would have nowhere to go \(readCff reads only/);
  const topPrivate = cidCff({ charStrings: glyphs, fdSelect: fdSelect3([[0, 0]], 12), fds: [{}], top: (at) => [
    dictEntry(1230, [391, 392, 0]), dictEntry(15, [at.charset], { long: [true] }), dictEntry(17, [at.cs], { long: [true] }),
    dictEntry(1236, [at.fdArray], { long: [true] }), dictEntry(1237, [at.fdSelect], { long: [true] }), dictEntry(18, [0, 0]),
  ] });
  assert.throws(() => readCff(topPrivate), /a Private DICT in its Top DICT, where only Font DICTs hold one \(readCff reads only the CIDFont Stemma writes; export without --autohint/);
  const subrs = cidCff({ charStrings: glyphs, fdSelect: fdSelect3([[0, 0]], 12), fds: [{ subrs: [square(10)] }] });
  assert.throws(() => readCff(subrs), /local Subrs are not handled \(.*export without --autohint/);
});

test('a CID-keyed font opens each glyph through its own Font DICT\'s subroutines, FDSelect format 3 and 0, at every range boundary', HOSTILE, async () => {
  // Three ranges or more over two Font DICTs: glyphs 0-2 in FD 0, 3-4 in FD 1, 5-8 in FD 0, 9-11 in FD 1.
  const fdOf = [0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 1];
  const want = fdOf.map((fd, g) => (g === 0 ? 0 : fd === 0 ? 100 : 200));
  for (const [format, sel] of [[3, fdSelect3([[0, 0], [3, 1], [5, 0], [9, 1]], 12)], [0, Uint8Array.from([0, ...fdOf])]]) {
    const font = await inWorker('readOpenTypeFont', await withCff(twoFdCff(fdOf, sel)));
    assert.deepEqual(font.glyphs.map(side), want, `format ${format}: each glyph draws its own Font DICT's subroutine 0`);
    assert.equal(font.report.cid, true);
    assert.equal(font.report.names, 'from cmap');
    assert.deepEqual(font.report.problems, [], `format ${format}`);
  }
});

test('a CID-keyed font names its glyphs from cmap, u plus five digits past the BMP, or cidNNNNN, and opening it says so', async () => {
  const fdOf = Array(12).fill(0);
  const bytes = await withCff(twoFdCff(fdOf, fdSelect3([[0, 0]], 12)));
  // craftedFont maps U+4E00.. to glyphs 1..11; take the code points off glyph 11, and send glyph 10 past the BMP.
  const cmapped = patched(bytes, (t) => { t.cmap = cmapTable([{ platform: 3, encoding: 10, bytes: format12([[0x4e00, 0x4e08, 1], [0x1f600, 0x1f600, 10]]) }]); });
  const font = readOpenTypeFont(cmapped);
  assert.deepEqual(font.glyphs.map((g) => g.name), ['.notdef', ...Array.from({ length: 9 }, (_, i) => `uni${(0x4e00 + i).toString(16).toUpperCase()}`), 'u1F600', 'cid00011']);
  const opened = await readFontFile(cmapped, 'Cid.otf');
  assert.equal(opened.report.cid, true);
  const note = opened.report.problems.find((p) => /carried no glyph names/.test(p.problem));
  assert.ok(note, JSON.stringify(opened.report.problems));
  assert.match(note.problem, /CID-keyed/);
  assert.doesNotMatch(note.fix, /Redraw/);
});

test('a glyph that opens empty is named in the report by the name it opened under, from cmap, not by its CID', async () => {
  const charStrings = Array.from({ length: 12 }, (_, g) => (g === 0 ? NOTDEF : g === 3 ? Uint8Array.of(21, 14) : callsSubr0(107)));
  const font = readOpenTypeFont(await withCff(cidCff({ charStrings, fdSelect: fdSelect3([[0, 0]], 12), fds: [{ subrs: [square(100)] }] })));
  const name = font.glyphs[3].name;
  assert.match(name, /^uni[0-9A-F]{4}$/, 'glyph 3 has a code point, so cmap names it');
  assert.ok(font.report.problems.some((p) => p.startsWith(`${name}: `) && p.endsWith('opened empty')), font.report.problems.join(' | '));
  assert.ok(!font.report.problems.some((p) => /^cid/.test(p)));
});

test('a name-keyed font without names calls a glyph past the BMP u plus its digits, not uni', () => {
  // The AGL specification, section 2: uni takes four hex digits; u takes four to six.
  return sampleOtf().then((b) => {
    const font = readOpenTypeFont(patchedCff(patched(b, (t) => { t.cmap = cmapTable([{ platform: 3, encoding: 10, bytes: format12([[0x1f600, 0x1f600, 1]]) }]); }), (cff) => { cff.topDict = cff.topDict.filter((e) => e.op !== 15); cff.charset = null; }));
    assert.equal(font.glyphs[1].name, 'u1F600');
  });
});

test('a CID-keyed font is refused, with the reason, when its FDSelect or FDArray is damaged', HOSTILE, async () => {
  const fdOf = [0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 1];
  const good = [[0, 0], [3, 1], [5, 0], [9, 1]];
  const cases = [
    ['format 3, a range past the glyphs', fdSelect3([[0, 0], [3, 1], [13, 0]], 12), /do not go strictly up|ends at glyph/],
    ['format 3, a sentinel short of the glyphs', fdSelect3(good, 11), /ends at glyph 11, but the font has 12/],
    ['format 3, first range not at 0', fdSelect3([[1, 0], [3, 1]], 12), /first range does not start at glyph 0/],
    ['format 3, ranges not going up', fdSelect3([[0, 0], [5, 1], [3, 0]], 12), /do not go strictly up/],
    ['format 3, no ranges', fdSelect3([], 12), /has no ranges/],
    ['format 3, a Font DICT past the FDArray', fdSelect3([[0, 0], [3, 2]], 12), /names Font DICT 2, but the FDArray holds 2/],
    ['format 0, a Font DICT past the FDArray', Uint8Array.from([0, ...fdOf.map((f, g) => (g === 7 ? 5 : f))]), /names Font DICT 5/],
    ['format 1', Uint8Array.from([1, 0, 0]), /FDSelect format 1 is not one of 0 and 3/],
  ];
  for (const [what, sel, why] of cases) await assert.rejects(inWorker('readOpenTypeFont', await withCff(twoFdCff(fdOf, sel))), why, what);
  // Cut short, in each format: a copy of the FDSelect goes at the table's end, the Top DICT points at it, and the
  // table is cut inside it, so everything else still reads and only the FDSelect is short.
  const atEnd = (sel, keep) => {
    const t = twoFdCff(fdOf, fdSelect3(good, 12));
    const topBytes = readIndex(t, readIndex(t, t[2]).end).items[0];
    const was = dictEntry(1237, [readDict(topBytes).find((e) => e.op === 1237).operands[0]], { long: [true] });
    const out = concat([t, sel.subarray(0, keep)]);
    const i = topBytes.findIndex((_, k) => was.every((v, j) => topBytes[k + j] === v));
    out.set(dictEntry(1237, [t.length], { long: [true] }), topBytes.byteOffset - t.byteOffset + i);
    return out;
  };
  const f0 = Uint8Array.from([0, ...fdOf]), f3 = fdSelect3(good, 12);
  assert.equal(side((await inWorker('readOpenTypeFont', await withCff(atEnd(f3, f3.length)))).glyphs[3]), 200, 'whole, at the end, it reads');
  for (const [what, sel, keep] of [['format 0, four glyphs short', f0, f0.length - 4], ['format 3 without its sentinel', f3, f3.length - 2], ['format 3, only the format byte', f3, 1], ['at the very end', f3, 0]]) {
    await assert.rejects(inWorker('readOpenTypeFont', await withCff(atEnd(sel, keep))), /the FDSelect ends before it covers every glyph/, what);
  }
  // ROS with no FDArray, no FDSelect, an empty FDArray, a predefined charset.
  const top = (drop) => (at) => [dictEntry(1230, [391, 392, 0]), dictEntry(15, [at.charset], { long: [true] }), dictEntry(17, [at.cs], { long: [true] }), ...(drop === 'fdArray' ? [] : [dictEntry(1236, [at.fdArray], { long: [true] })]), ...(drop === 'fdSelect' ? [] : [dictEntry(1237, [at.fdSelect], { long: [true] })])];
  const spec = { charStrings: fdOf.map((f, g) => (g ? callsSubr0(1131) : NOTDEF)), fdSelect: fdSelect3([[0, 0]], 12), fds: [{ subrs: [square(100), ...Array(1299).fill(square(7))] }] };
  await assert.rejects(inWorker('readOpenTypeFont', await withCff(cidCff({ ...spec, top: top('fdArray') }))), /CIDFont \(ROS\) with no FDArray/);
  await assert.rejects(inWorker('readOpenTypeFont', await withCff(cidCff({ ...spec, top: top('fdSelect') }))), /CIDFont with no FDSelect/);
  await assert.rejects(inWorker('readOpenTypeFont', await withCff(cidCff({ ...spec, fds: [] }))), /holds 0 Font DICTs/);
  await assert.rejects(inWorker('readOpenTypeFont', await withCff(cidCff({ ...spec, charset: null }))), /no charset of its own/);
});

test('a CID-keyed font\'s Font DICTs are read within their bounds, whatever their count claims', HOSTILE, async () => {
  const n = 12, sel = fdSelect3([[0, 0]], n);
  // 65,535 subroutines take the bias 32,768 (TN 5177, section 4.7).
  const charStrings = Array.from({ length: n }, (_, g) => (g ? callsSubr0(32768) : NOTDEF));
  const full = Array(65535).fill(encodeCharString([{ op: 11 }]));
  full[0] = square(100);
  // Four full Subrs INDEXes (262,140 subroutines, the bound) open; one more subroutine is refused.
  const four = Array.from({ length: 4 }, () => ({ subrs: full }));
  const font = await inWorker('readOpenTypeFont', await withCff(cidCff({ charStrings, fdSelect: sel, fds: four })));
  assert.equal(side(font.glyphs[1]), 100);
  await assert.rejects(inWorker('readOpenTypeFont', await withCff(cidCff({ charStrings, fdSelect: sel, fds: [...four, { subrs: [square(1)] }] }))), new RegExp(`more than ${CID_LIMITS.localSubrs} local subroutines`));
  // 256 Font DICTs sharing one full Subrs INDEX (one Private DICT, read once) open; 257 are refused.
  const shared = (count) => {
    const one = cidCff({ charStrings, fdSelect: sel, fds: [{ subrs: full }] });
    const top = readDict(readIndex(one, readIndex(one, one[2]).end).items[0]);
    const fdAt = top.find((e) => e.op === 1236).operands[0];
    const fd = readIndex(one, fdAt).items[0];
    const many = writeIndex(Array(count).fill(fd));
    // The FDArray is rewritten with count copies of the same Font DICT; its Private keeps its offset only if the
    // FDArray keeps its size, so the copies go at the table's end and the Top DICT points there.
    const out = concat([one, many]);
    const topBytes = readIndex(one, readIndex(one, one[2]).end).items[0];
    const was = dictEntry(1236, [fdAt], { long: [true] });
    const now = dictEntry(1236, [one.length], { long: [true] });
    const i = topBytes.findIndex((_, k) => was.every((v, j) => topBytes[k + j] === v));
    out.set(now, topBytes.byteOffset - one.byteOffset + i);
    return out;
  };
  const many = await inWorker('readOpenTypeFont', await withCff(shared(256)));
  assert.equal(side(many.glyphs[1]), 100);
  await assert.rejects(inWorker('readOpenTypeFont', await withCff(shared(257))), /holds 257 Font DICTs; a CIDFont has 1 to 256/);
  // Private DICTs past 64 KB in all are refused, read once each however many Font DICTs point at them.
  const bigPriv = concat([new Uint8Array(CID_LIMITS.privateBytes + 1).fill(139), Uint8Array.of(20)]); // 0 0 0 ... defaultWidthX
  await assert.rejects(inWorker('readOpenTypeFont', await withCff(cidCff({ charStrings: charStrings.map(() => NOTDEF), fdSelect: sel, fds: [{ priv: bigPriv }] }))), /Private DICTs take more than/);
  // A Private operator with no operands, or one, is refused: read as undefined it would switch the Private bound off.
  const plain = { charStrings: charStrings.map(() => NOTDEF), fdSelect: sel };
  await assert.rejects(inWorker('readOpenTypeFont', await withCff(cidCff({ ...plain, fds: [{ dict: [Uint8Array.of(18)] }] }))), /a Private DICT's size is undefined, not a whole number of bytes/);
  await assert.rejects(inWorker('readOpenTypeFont', await withCff(cidCff({ ...plain, fds: [{ dict: [Uint8Array.of(139 + 5, 18)] }] }))), /a Private DICT's offset is undefined/);
  // Font DICTs past 64 KB in all are refused: 21,600 three-byte entries (0 FontName) open, 22,000 do not.
  const padded = (k) => [{ dict: [concat(Array(k).fill(Uint8Array.of(139, 12, 38)))] }];
  assert.equal((await inWorker('readOpenTypeFont', await withCff(cidCff({ ...plain, fds: padded(21600) })))).glyphs.length, n);
  await assert.rejects(inWorker('readOpenTypeFont', await withCff(cidCff({ ...plain, fds: padded(22000) }))), /the Font DICTs take \d+ bytes, more than the 65536/);
});

test('a CID-keyed font: an offset that is not a whole number, an FDArray with no ROS, and a Font DICT that scales its glyphs', HOSTILE, async () => {
  const n = 12, sel = fdSelect3([[0, 0]], n), charStrings = Array.from({ length: n }, (_, g) => (g ? callsSubr0(107) : NOTDEF));
  const fds = [{ subrs: [square(100)] }];
  const topWith = ({ ros = true, fdArrayShift = 0 } = {}) => (at) => [...(ros ? [dictEntry(1230, [391, 392, 0])] : []), dictEntry(15, [at.charset], { long: [true] }), dictEntry(17, [at.cs], { long: [true] }), dictEntry(1236, [fdArrayShift ? 7.5 : at.fdArray], { long: [!fdArrayShift] }), dictEntry(1237, [at.fdSelect], { long: [true] })];
  await assert.rejects(inWorker('readOpenTypeFont', await withCff(cidCff({ charStrings, fdSelect: sel, fds, top: topWith({ fdArrayShift: 0.5 }) }))), /the FDArray offset is 7.5, not a whole number of bytes/);
  await assert.rejects(inWorker('readOpenTypeFont', await withCff(cidCff({ charStrings, fdSelect: sel, fds, top: topWith({ ros: false }) }))), /an FDArray in a font with no ROS/);
  // craftedFont's font has 1,000 units per em: a FontMatrix of 1/1000 is the default, one of 1/500 scales the glyphs.
  const scaled = (m) => cidCff({ charStrings, fdSelect: sel, fds: [{ subrs: [square(100)], dict: [dictEntry(1207, m)] }] });
  const same = await inWorker('readOpenTypeFont', await withCff(scaled([0.001, 0, 0, 0.001, 0, 0])));
  assert.ok(!same.report.problems.some((p) => /FontMatrix/.test(p)), same.report.problems.join(' | '));
  const half = await inWorker('readOpenTypeFont', await withCff(scaled([0.002, 0, 0, 0.002, 0, 0])));
  assert.ok(half.report.problems.some((p) => /a Font DICT scales its glyphs with its own FontMatrix; the outlines were read unscaled/.test(p)), half.report.problems.join(' | '));
  assert.equal(side(half.glyphs[1]), 100, 'read unscaled');
});
