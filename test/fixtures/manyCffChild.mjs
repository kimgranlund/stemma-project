// Run by test/manyGlyphs.test.js in a child `node --stack-size=400`: compiles a model font (test/fixtures/modelFont.js)
// of count - 1 glyphs and .notdef to a .otf, reads its CFF table's structure, has opentype.js parse the font, and prints
// one JSON line: whether it is CID-keyed, the Top DICT, charset and FDSelect bytes the test checks, the first and last
// glyphs' outlines as opentype.js reads them, and the notes. With a third argument, writes the font there too; with
// `autohint`, asks for hints instead and prints why the font was not built.
import { writeFileSync } from 'node:fs';
import { modelFont } from './modelFont.js';
import { compileFonts } from '../../src/export/compile.js';
import { readSfnt } from '../../src/export/sfnt.js';
import { readIndex, readDict } from '../../src/export/cff.js';
import { exportTargets } from '../../src/export/sources.js';
import { compareSample } from '../../src/export/proof.js';

const count = Number(process.argv[2]);
try {
  if (process.argv[3] === 'autohint') {
    const r = await compileFonts(modelFont(count - 1), { format: 'otf', masters: true, autohint: true });
    console.log(JSON.stringify({ ok: true, built: r.fonts.length, failed: r.failed.map((f) => f.reason) }));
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
