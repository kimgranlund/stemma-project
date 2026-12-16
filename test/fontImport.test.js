// Opening a compiled font without the glif round trip (docs/design/opening-compiled-fonts.md, decision
// of 16 December 2026): the import builds the model straight from the reader, writes each .glif once
// with the byte writer (src/store/glif.js, writeGlifBytes) and opens the project it saved from the model,
// so no .glif is parsed; the store worker then trusts what the import wrote. The must-hold: for every
// compiled font the tests build, the font, the report (assignedIds included) and the files equal those
// of the same font's UFO text imported the general way (importFiles), which is how importFont ran before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

import { compileFonts } from '../src/export/compile.js';
import { readOpenTypeFont } from '../src/export/readFont.js';
import { readSfnt, writeSfnt } from '../src/export/sfnt.js';
import { readCff, writeCff } from '../src/export/cff.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { readFontFile } from '../src/store/fontFile.js';
import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { glifReadCount } from '../src/store/glif.js';
import { craftedFont } from './fixtures/craftedFont.js';

const sample = (await compileFonts(createSampleFont(), { format: 'otf' })).fonts;
const byStyle = (s) => sample.find((f) => f.fileName.endsWith(`-${s}.otf`)).bytes;

/** The sample's Bold with one glyph's charstring or name changed (cff edited in place). */
function patchedCff(bytes, change) {
  const tables = Object.fromEntries(readSfnt(bytes).tables);
  const cff = readCff(tables['CFF ']);
  change(cff);
  tables['CFF '] = writeCff(cff);
  return writeSfnt(tables, 'OTTO');
}
/** The Bold with glyph o named `name` (bytes or text). */
function renamedO(name) {
  const bold = byStyle('Bold');
  const gid = readOpenTypeFont(bold).glyphs.findIndex((g) => g.name === 'o');
  return patchedCff(bold, (cff) => {
    cff.strings = [...cff.strings, typeof name === 'string' ? new TextEncoder().encode(name) : name];
    const sid = 391 + cff.strings.length - 1, charset = cff.charset.slice();
    charset[1 + (gid - 1) * 2] = sid >> 8; charset[2 + (gid - 1) * 2] = sid & 255;
    cff.charset = charset;
  });
}

/** Every compiled font the open tests build that opens as a project, by what it tests. */
async function fonts() {
  const bold = byStyle('Bold');
  const oGid = readOpenTypeFont(bold).glyphs.findIndex((g) => g.name === 'o');
  const wild = (k) => Array.from({ length: 16 }, (_, b) => ((k >> b) & 1 ? '*' : '?')).join('');
  return [
    ['the sample Light', byStyle('Light')],
    ['the sample Bold', bold],
    ['a glyph whose charstring underflows', patchedCff(bold, (cff) => { cff.charStrings[oGid] = Uint8Array.from([21, 14]); })],
    ['a glyph named __proto__', renamedO('__proto__')],
    ['a glyph name longer than OpenType allows', renamedO(new Uint8Array(300).fill(0x6f))],
    ['a glyph name to escape in XML', renamedO('a&b<c>"d\'e')],
    ['names that all make one file name', await craftedFont({ count: 300, contours: 1, segments: 2, names: wild })],
    ['20 glyphs with a fractional coordinate each', await craftedFont({ count: 21, contours: 2, segments: 6, fractional: true })],
    ['2,000 glyphs', await craftedFont({ count: 2001, contours: 2, segments: 4 })],
  ];
}

/** A store's whole file system, with the project id, glyph ids, the created time and the save token named, not given. */
async function snapshot(fs, r) {
  const names = new Map(Object.values(r.font.glyphs).map((g) => [g.id, `<id ${g.name}>`]));
  names.set(r.projectId, '<project>');
  const ids = new RegExp([...names.keys()].join('|'), 'g');
  const plain = (/** @type {string} */ t) => t.replace(ids, (m) => names.get(m)).replace(/"created": "[^"]*"/, '"created": "<time>"');
  const files = {};
  for (const p of await fs.list()) {
    const text = new TextDecoder().decode(await fs.read(p));
    files[plain(p)] = p.endsWith('cache/saved.json') ? '<token>' : plain(text);
  }
  const font = JSON.parse(JSON.stringify(r.font, (k, v) => (k === 'created' ? '<time>' : typeof v === 'string' && names.has(v) ? names.get(v) : v)));
  return { files, font, report: r.report };
}

test('a compiled font opens to the font, report and files that its UFO text opened to, for every font the open tests build', async () => {
  for (const [what, bytes] of await fonts()) {
    const was = createMemoryFS(), now = createMemoryFS();
    const { tree, report } = readFontFile(bytes);
    const before = await createProjectStore(was, { locks: null }).importFiles({ files: [...tree] });
    const after = await createProjectStore(now, { locks: null, remember: true }).importFont({ bytes });
    // importFont adds what the font file's reading found; the UFO text path is given the same.
    for (const p of report.problems) before.report.problems.push(p);
    before.report.fontFile = { flavor: report.flavor, names: report.names, notRead: report.notRead, glyphs: report.glyphs };
    const a = await snapshot(was, before), b = await snapshot(now, after);
    assert.ok(a.report.assignedIds > 0, `${what}: point ids were assigned`);
    assert.deepEqual(Object.keys(b.files), Object.keys(a.files), `${what}: the same files`);
    for (const p of Object.keys(a.files)) assert.equal(b.files[p], a.files[p], `${what}: ${p}`);
    assert.ok(isDeepStrictEqual(b.font, a.font), `${what}: the same font`);
    assert.deepEqual(b.report, a.report, `${what}: the same report`);
  }
});

test('opening a 210,000-point compiled font parses no .glif, and the first save writes, reads and lists nothing', async () => {
  const bytes = await craftedFont({ count: 2001 }); // 2,000 glyphs of 105 points
  const root = createMemoryFS();
  const store = createProjectStore(root, { locks: null, remember: true, deferCopy: true });
  const read = glifReadCount();
  const r = await store.importFont({ bytes });
  await store.settle();
  assert.equal(glifReadCount() - read, 0, 'no .glif was parsed');
  const points = Object.values(r.font.glyphs).reduce((n, g) => n + Object.values(g.layers).reduce((k, l) => k + l.paths.reduce((j, p) => j + p.points.length, 0), 0), 0);
  assert.ok(points >= 200000, `${points} points`);
  const glifs = (await root.list()).filter((p) => p.endsWith('.glif'));
  assert.equal(glifs.length, 2001, 'one .glif a glyph, and no second copy of the UFO');
  let lists = 0;
  const list = root.list.bind(root);
  root.list = (...a) => { lists++; return list(...a); };
  const s = await store.request('save', { font: r.font });
  assert.deepEqual([s.written, s.compared, lists], [[], 0, 0], 'the import\'s files are what the store remembers');
});
