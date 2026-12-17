// Run by test/manyGlyphs.test.js in a child `node --stack-size=400`: compiles a model font (test/fixtures/modelFont.js)
// of count - 1 glyphs and .notdef to a .ttf (or, with 'variable', a variable .ttf) and prints one JSON line: the table versions, the counts and the notes.
import { modelFont } from './modelFont.js';
import { compileFonts } from '../../src/export/compile.js';
import { compileVariable } from '../../src/export/variable.js';
import { readSfnt } from '../../src/export/sfnt.js';
import { exportTargets } from '../../src/export/sources.js';
import { compareSample } from '../../src/export/proof.js';

const count = Number(process.argv[2]);
try {
  const variable = process.argv[3] === 'variable';
  const font = modelFont(count - 1);
  const r = variable ? await compileVariable(font) : await compileFonts(font, { format: 'ttf', masters: true });
  if (variable) r.fonts = [r.font];
  if (!r.fonts.length) throw new Error(r.failed.map((f) => f.reason).join('; '));
  const bytes = r.fonts[0].bytes;
  const t = Object.fromEntries(readSfnt(bytes).tables);
  const v = new DataView(t.post.buffer, t.post.byteOffset);
  const opentype = await import('../../src/vendor/opentype/opentype.min.mjs');
  const parsed = opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
  const last = parsed.glyphs.get(count - 1);
  // A sample compare of the static build: two characters by the cmap and one /name (the binary has no names to find it by).
  let compare = null;
  if (!variable) {
    const target = exportTargets(font).targets.find((x) => x.id === r.fonts[0].target.id);
    const c = await compareSample({ font, target, text: '\u4E00\u4E01/uni4E02', bytes });
    compare = { differences: c.differences, missingInBinary: c.missingInBinary, namesCompared: c.namesCompared ?? true, note: c.note };
  }
  console.log(JSON.stringify({ ok: true, glyphs: r.fonts[0].glyphs, post: v.getUint32(0) / 65536, maxp: new DataView(t.maxp.buffer, t.maxp.byteOffset).getUint16(4), parsed: parsed.numGlyphs, lastPoints: last.getPath().commands.length, otPost: parsed.tables.post.version, notes: r.notes, compare }));
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: String(err?.stack ?? err).split('\n').slice(0, 4).join(' | ') }));
}
