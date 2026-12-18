// Run by test/manyGlyphs.test.js in a child `node --stack-size=400`: compiles a model font (test/fixtures/modelFont.js)
// of count - 1 glyphs and .notdef to a .otf, reads its CFF table's structure, has opentype.js parse the font, and prints
// one JSON line: whether it is CID-keyed, the Top DICT, charset and FDSelect bytes the test checks, the first and last
// glyphs' outlines as opentype.js reads them, and the notes. With a third argument, writes the font there too.
// `<count> autohint-sample [path]` builds the Bold master of modelFont's sample opt-in, hinted and not (issue #494), and
// prints what test/manyGlyphs.test.js checks: the cff round trip, the hints and Private as test/fixtures/cffHints.js
// reads them, the structure rules (test/fixtures/cffLint.js) on the clean table and on one broken copy per rule, what
// opentype.js and readOpenTypeFont read back, and digests to compare with the run one glyph smaller; with a path,
// writes the hinted font there (for OTS and fontTools where they are installed).
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { modelFont } from './modelFont.js';
import { compileFonts } from '../../src/export/compile.js';
import { readSfnt } from '../../src/export/sfnt.js';
import { readIndex, readDict, readCff, writeCff, writeIndex, dictEntry, concat, encodeCharString } from '../../src/export/cff.js';
import { readOpenTypeFont } from '../../src/export/readFont.js';
import { hintsOf } from './cffHints.js';
import { cffLint, cffLayout } from './cffLint.js';
import { exportTargets } from '../../src/export/sources.js';
import { compareSample } from '../../src/export/proof.js';

const count = Number(process.argv[2]);
try {
  if (process.argv[3] === 'autohint-sample') {
    console.log(JSON.stringify(await autohintSample(count, process.argv[4])));
    process.exit(0);
  }
  const t0 = performance.now();
  const font = modelFont(count - 1);
  // One glyph named as opentype.js names CID glyphs, at another glyph id and with another advance: a /name must not find glyph 5.
  const rename = (g) => ({ ...g, name: 'cid00005', layers: Object.fromEntries(Object.entries(g.layers).map(([id, l]) => [id, { ...l, glyph: 'cid00005', width: 700 }])) });
  font.glyphs = Object.fromEntries(Object.entries(font.glyphs).map(([k, g]) => (k === 'uni4E64' ? ['cid00005', rename(g)] : [k, g])));
  const r = await compileFonts(font, { format: 'otf', masters: true });
  const ms = Math.round(performance.now() - t0);
  if (!r.fonts.length) throw new Error(r.failed.map((f) => f.reason).join('; '));
  const bytes = r.fonts[0].bytes;
  if (process.argv[3]) writeFileSync(process.argv[3], bytes);
  const cff = readSfnt(bytes).tables.get('CFF ');
  const names = readIndex(cff, cff[2]);
  const tops = readIndex(cff, names.end);
  const top = readDict(tops.items[0]).map((e) => ({ op: e.op, operands: e.operands }));
  const at = (op) => top.find((e) => e.op === op)?.operands[0];
  const slice = (op, n) => (at(op) == null ? null : [...cff.subarray(at(op), at(op) + n)]);
  const opentype = await import('../../src/vendor/opentype/opentype.min.mjs');
  const parsed = opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
  // A sample compare: two characters by the cmap and one /name (a CID-keyed font has no names to find it by).
  const target = exportTargets(font).targets.find((x) => x.id === r.fonts[0].target.id);
  const c = await compareSample({ font, target, text: '\u4E00\u4E01/cid00005', bytes });
  const compare = { glyphs: c.runs.map((x) => x.binary.glyph), differences: c.differences, missingInBinary: c.missingInBinary, namesCompared: c.namesCompared ?? true, note: c.note };
  const outline = (gid) => parsed.glyphs.get(gid).path.commands.map((c) => [c.type, c.x, c.y]);
  console.log(JSON.stringify({
    ok: true, ms, glyphs: r.fonts[0].glyphs, size: bytes.length, top, charset: slice(15, 5), fdSelect: slice(1237, 8),
    parsed: parsed.numGlyphs, first: outline(1), last: outline(count - 1), lastAdvance: parsed.glyphs.get(count - 1).advanceWidth, notes: r.notes, compare,
  }));
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: String(err?.stack ?? err).split('\n').slice(0, 4).join(' | ') }));
}

/** The hinted and unhinted Bold of modelFont(count - 1, { sample: true }), checked as #494's plan (revision 2) says. */
async function autohintSample(count, path) {
  const font = modelFont(count - 1, { sample: true });
  const build = async (autohint) => {
    const r = await compileFonts(font, { format: 'otf', masters: true, only: 'Bold', autohint, now: Date.UTC(2026, 11, 18) });
    if (!r.fonts.length) throw new Error(r.failed.map((f) => f.reason).join('; '));
    return { bytes: r.fonts[0].bytes, notes: r.notes };
  };
  const on = await build(true), off = await build(false);
  if (path) writeFileSync(path, on.bytes);
  const cffOn = readSfnt(on.bytes).tables.get('CFF '), cffOff = readSfnt(off.bytes).tables.get('CFF ');
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const digest = (parts) => { const h = createHash('sha256'); for (const p of parts) h.update(p); return h.digest('hex'); };
  const hints = hintsOf(on.bytes, { names: false });
  // The table's own bytes, sliced by the offsets cffHints.js read.
  const privBytes = [...hints.table.subarray(hints.privAt, hints.privAt + hints.privSize)];
  // One broken copy per rule, of the CID-keyed table only. The FDArray and the Private are the table's last two parts, so a break of the Font DICT
  // rewrites that tail; the others go through writeCff with one entry changed.
  const brokenCopies = () => {
    const L = cffLayout(cffOn);
    const head = cffOn.subarray(0, L.fdArrayAt), priv = cffOn.subarray(hints.privAt);
    const fontName = dictEntry(1238, L.get(L.fontDicts[0], 1238));
    const tail = (entry) => { const len = writeIndex([concat([fontName, entry(0)])]).length; return concat([head, writeIndex([concat([fontName, entry(head.length + len)])]), priv]); };
    const edit = (fn) => { const cff = readCff(cffOn); fn(cff); return writeCff(cff); };
    const setPriv = (cff, op, operands) => { cff.privateDict = cff.privateDict.map((e) => (e.op === op ? { op, operands, raw: dictEntry(op, operands) } : e)); };
    const setTop = (cff, op, operands) => { cff.topDict = cff.topDict.map((e) => (e.op === op ? { op, operands, raw: dictEntry(op, operands) } : e)); };
    const glyph1 = (tokens) => (cff) => { cff.charStrings = cff.charStrings.map((cs, gid) => (gid === 1 ? encodeCharString(tokens) : cs)); };
    const privOps = (cff) => Object.fromEntries(cff.privateDict.map((e) => [e.op, e.operands]));
    const breaks = {
      'private-size-0': tail((at) => dictEntry(18, [0, at], { long: [false, true] })),
      'private-stale-offset': tail((at) => dictEntry(18, [priv.length, at - 3], { long: [false, true] })),
      'private-one-operand': tail((at) => dictEntry(18, [at], { long: [true] })),
      'private-outside': tail((at) => dictEntry(18, [priv.length, at + 64], { long: [false, true] })),
      'top-private': edit((cff) => { cff.topDict = [...cff.topDict, { op: 18, operands: [priv.length, 0], raw: dictEntry(18, [priv.length, 0], { long: [false, true] }) }]; }),
      'stdhw-two-operands': edit((cff) => setPriv(cff, 10, [40, 50])),
      'bluescale-two-operands': edit((cff) => { cff.privateDict.push({ op: 1209, operands: [0, 0], raw: dictEntry(1209, [0, 0]) }); }),
      'blues-odd': edit((cff) => setPriv(cff, 6, privOps(cff)[6].slice(0, -1))),
      'otherblues-odd': edit((cff) => setPriv(cff, 7, privOps(cff)[7].slice(0, -1))),
      'stdvw-two-operands': edit((cff) => setPriv(cff, 11, [40, 50])),
      'blueshift-two-operands': edit((cff) => { cff.privateDict.push({ op: 1210, operands: [7, 7], raw: dictEntry(1210, [7, 7]) }); }),
      'bluefuzz-two-operands': edit((cff) => { cff.privateDict.push({ op: 1211, operands: [1, 1], raw: dictEntry(1211, [1, 1]) }); }),
      'stemsnapv-empty': edit((cff) => setPriv(cff, 1213, [])),
      'blues-descending': edit((cff) => setPriv(cff, 6, privOps(cff)[6].map((v, i) => (i === 2 ? -v : v)))),
      'stemsnap-empty': edit((cff) => setPriv(cff, 1212, [])),
      'order-and-13-stemsnaph': edit((cff) => { setPriv(cff, 1212, Array.from({ length: 13 }, () => 1)); cff.privateDict.reverse(); }),
      'ros-two-operands': edit((cff) => setTop(cff, 1230, L.get(L.top, 1230).slice(0, 2))),
      'ros-last': edit((cff) => { cff.topDict = [...cff.topDict.slice(1), cff.topDict[0]]; }),
      'ros-string-past-index': edit((cff) => setTop(cff, 1230, [9999, ...L.get(L.top, 1230).slice(1)])),
      'fdselect-sentinel': edit((cff) => { if (cff.cid) { cff.cid.fdSelect = cff.cid.fdSelect.slice(); cff.cid.fdSelect[cff.cid.fdSelect.length - 1] ^= 1; } }),
      'fdselect-first-range-not-0': edit((cff) => { if (cff.cid) { cff.cid.fdSelect = cff.cid.fdSelect.slice(); cff.cid.fdSelect[4] = 1; } }),
      'fdselect-names-fd-1': edit((cff) => { if (cff.cid) { cff.cid.fdSelect = cff.cid.fdSelect.slice(); cff.cid.fdSelect[5] = 1; } }),
      'vstem-before-hstem': edit(glyph1([10, 20, { op: 3 }, 10, 20, { op: 1 }, 0, 0, { op: 21 }, { op: 14 }])),
      'stem-after-moveto': edit(glyph1([0, 0, { op: 21 }, 10, 20, { op: 1 }, { op: 14 }])),
      'stem-odd-operands': edit(glyph1([10, 20, { op: 1 }, 5, 10, 20, { op: 3 }, 0, 0, { op: 21 }, { op: 14 }])),
      'stems-97': edit(glyph1([...[0, 1, 2, 3].flatMap(() => [...Array.from({ length: 48 }, () => 1), { op: 1 }]), 1, 1, { op: 1 }, { op: 14 }])),
      'no-endchar': edit(glyph1([10, 20, { op: 1 }, 0, 0, { op: 21 }, 10, 0, { op: 5 }])),
      'stack-49': edit(glyph1([...Array.from({ length: 49 }, () => 0), { op: 21 }, { op: 14 }])),
    };
    return breaks;
  };
  // opentype.js: every outline, the Font DICT's Private found, and the advance read after the path equal to hmtx's.
  const opentype = await import('../../src/vendor/opentype/opentype.min.mjs');
  const parse = (bytes) => opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
  const pOn = parse(on.bytes), pOff = parse(off.bytes);
  let outlinesDiffer = 0, advancesDiffer = 0;
  for (let gid = 0; gid < pOn.numGlyphs; gid++) {
    const a = pOn.glyphs.get(gid), b = pOff.glyphs.get(gid);
    const hmtx = a.advanceWidth;
    if (JSON.stringify(a.path.commands) !== JSON.stringify(b.path.commands)) outlinesDiffer++;
    if (a.advanceWidth !== hmtx || a.advanceWidth !== b.advanceWidth) advancesDiffer++;
  }
  // readOpenTypeFont opens the hinted font with the unhinted one's outlines (it reads no hints and no Private).
  const outlines = (bytes) => { const r = readOpenTypeFont(bytes); return { glyphs: r.glyphs.length, cid: !!r.report?.cid, digest: digest(r.glyphs.map((g) => JSON.stringify([g.width, g.contours]))) }; };
  return {
    ok: true, cid: hints.cid, notes: on.notes,
    roundTrip: same(writeCff(readCff(cffOff)), cffOff),
    priv: hints.priv, privBytes, progs: hints.byGid.slice(0, 4).map((g) => g.prog),
    lint: cffLint(cffOn, { hinted: true }), lintOff: cffLint(cffOff),
    breaks: !hints.cid ? null : Object.fromEntries(Object.entries(brokenCopies()).map(([k, t]) => [k, cffLint(t, { hinted: true })])),
    opentype: { numGlyphs: pOn.numGlyphs, privateDict: (pOn.tables.cff.topDict._fdArray?.[0] ?? pOn.tables.cff.topDict)._privateDict ?? null, outlinesDiffer, advancesDiffer },
    reopen: { on: outlines(on.bytes), off: outlines(off.bytes) },
    // The first 64,606 glyphs' charstrings: the run one glyph smaller (name-keyed) has the same.
    charStrings: digest(hints.charStrings.slice(0, 64606)),
  };
}
