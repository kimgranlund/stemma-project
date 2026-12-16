// A glyph's colour label, tags and note (src/core/glyphProperties.js): the op, the .glif and UFO round trips,
// and the .glyphs import and export.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registry } from '../src/kernel/index.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { readGlif, writeGlif } from '../src/store/glif.js';
import { snapshotGlyph } from '../src/store/checkpoints.js';
import { defaultMasterOf } from '../src/core/model.js';
import { readSources, writeSources } from '../src/store/ufo.js';
import { readGlyphs } from '../src/store/glyphsApp/readGlyphs.js';
import { writeGlyphs } from '../src/store/glyphsApp/writeGlyphs.js';
import { LABEL_COLORS, labelOfColor, labelOfGlyphsColor, markColorOfRgba, rgbaOfMarkColor } from '../src/core/glyphProperties.js';

const set = (font, args) => registry.apply(font, { op: 'setGlyphProperties', args });
const text = (files, re) => String([...files].find(([p]) => re.test(p))?.[1] ?? '');
/** A glif with a note and a public.markColor added, as glyphsLib writes them into every master's UFO. */
const withNoteAndMark = (glif, note, color) => {
  const key = `<key>public.markColor</key>\n\t\t\t<string>${color}</string>`;
  const t = String(glif).replace('<outline>', `<note>${note}</note>\n\t<outline>`);
  return t.includes('<dict>') ? t.replace('<dict>', `<dict>\n\t\t\t${key}`) : t.replace('</glyph>', `\t<lib>\n\t\t<dict>\n\t\t\t${key}\n\t\t</dict>\n\t</lib>\n</glyph>`);
};

test('the twelve label colours are glyphsLib\'s GLYPHS_COLORS (builder/constants.py, main branch, read 16 December 2026)', () => {
  assert.deepEqual(LABEL_COLORS, [
    '0.85,0.26,0.06,1', '0.99,0.62,0.11,1', '0.65,0.48,0.2,1', '0.97,1,0,1',
    '0.67,0.95,0.38,1', '0.04,0.57,0.04,1', '0,0.67,0.91,1', '0.18,0.16,0.78,1',
    '0.5,0.09,0.79,1', '0.98,0.36,0.67,1', '0.75,0.75,0.75,1', '0.25,0.25,0.25,1',
  ]);
});

test('setGlyphProperties sets, trims and clears a label, tags and a note, and refuses what it cannot set', () => {
  let font = createSampleFont();
  font = set(font, { glyph: 'n', label: 3, tags: [' review ', 'spacing', 'review', ''], note: 'Shoulder too heavy' }).font;
  assert.equal(font.glyphs.n.label, 3);
  assert.deepEqual(font.glyphs.n.tags, ['review', 'spacing'], 'trimmed, empty and repeated tags dropped, order kept');
  assert.equal(font.glyphs.n.note, 'Shoulder too heavy');
  font = set(font, { glyph: 'n', note: 'Lighter now\n\tline two' }).font;
  assert.equal(font.glyphs.n.label, 3, 'what is not given is left as it was');
  assert.equal(font.glyphs.n.note, 'Lighter now\n\tline two', 'a line break and a tab are allowed in a note');
  font = set(font, { glyph: 'n', label: null, tags: [], note: '' }).font;
  for (const k of ['label', 'tags', 'note']) assert.ok(!(k in font.glyphs.n), `${k} cleared`);
  assert.throws(() => set(font, { glyph: 'n' }), /give a label, tags or a note/);
  assert.throws(() => set(font, { glyph: 'n', label: 12 }));
  assert.throws(() => set(font, { glyph: 'nope', label: 1 }), /nope/);
  assert.throws(() => set(font, { glyph: 'n', tags: ['a,b'] }), /comma/);
  assert.throws(() => set(font, { glyph: 'n', tags: ['two\nlines'] }), /control character/);
  assert.throws(() => set(font, { glyph: 'n', note: 'bell \u0007' }), /control character/);
  assert.throws(() => set(font, { glyph: 'n', note: ' \n ' }), /only spaces/);
});

test('the label, tags and note survive a .glif round trip, and only the source glif carries them', () => {
  const font = set(createSampleFont(), { glyph: 'n', label: 5, tags: ['review'], note: 'a < b & c' }).font;
  const g = font.glyphs.n, master = font.masters[0].id;
  const out = writeGlif(g, g.layers[master], { isDefault: true });
  assert.match(out, /<note>a &lt; b &amp; c<\/note>/);
  assert.match(out, /<string>0\.04,0\.57,0\.04,1<\/string>/);
  const back = readGlif(out, master);
  assert.equal(back.glyphFields.label, 5);
  assert.deepEqual(back.glyphFields.tags, ['review']);
  assert.equal(back.glyphFields.note, 'a < b & c');
  // The layer read keeps its copy (for a layer that is not the source); the source glif writes the glyph's note once.
  const twice = writeGlif({ ...g, note: 'new' }, back.layer, { isDefault: true });
  assert.deepEqual(twice.match(/<note>[^<]*<\/note>/g), ['<note>new</note>']);
  assert.doesNotMatch(writeGlif({ ...g, label: undefined }, back.layer, { isDefault: true }), /markColor/, 'a cleared label is not written from the copy');
  const other = writeGlif(g, g.layers[font.masters[1].id], { isDefault: false });
  assert.doesNotMatch(other, /<note>|markColor|com\.stemma\.tags/);
  // A mark colour that is not one of the twelve stays in the lib as it was.
  const odd = out.replace('0.04,0.57,0.04,1', '0.1,0.2,0.3,1');
  const r = readGlif(odd, master);
  assert.equal(r.glyphFields.label, undefined);
  assert.equal(labelOfColor('0.1,0.2,0.3,1'), null);
  assert.equal(writeGlif({ ...g, label: undefined }, r.layer, { isDefault: true }).includes('0.1,0.2,0.3,1'), true);
});

test('a UFO save keeps another master\'s own note and mark colour, and a glyph the default master lacks keeps its own', () => {
  const font = set(createSampleFont(), { glyph: 'n', label: 2, note: 'default note' }).font;
  const light = font.masters[0].id;
  const { files, designspace } = writeSources(font, 'sources');
  // Another master's glif with its own note and label, as glyphsLib writes into every master UFO.
  const boldPath = [...files.keys()].find((p) => /Bold\.ufo\/glyphs\/n\.glif$/.test(p));
  files.set(boldPath, withNoteAndMark(files.get(boldPath), 'bold note', '0.97,1,0,1'));
  // A glyph only the Bold master has, with a note and a label.
  const lightO = [...files.keys()].find((p) => /Light\.ufo\/glyphs\/o\.glif$/.test(p));
  const boldO = [...files.keys()].find((p) => /Bold\.ufo\/glyphs\/o\.glif$/.test(p));
  files.set(boldO, withNoteAndMark(files.get(boldO), 'only bold', '0.5,0.09,0.79,1'));
  files.delete(lightO);
  const lc = lightO.replace(/o\.glif$/, 'contents.plist');
  files.set(lc, String(files.get(lc)).replace(/\s*<key>o<\/key>\s*<string>o\.glif<\/string>/, ''));
  const back = readSources(files, designspace).font;
  assert.equal(back.glyphs.n.note, 'default note');
  assert.equal(back.glyphs.n.label, 2);
  assert.doesNotMatch(JSON.stringify(back.glyphs.n.layers[light]), /default note|markColor/, 'the source layer gives up its copies');
  assert.equal(back.glyphs.o.layers[light], undefined, 'o is absent from the default master');
  assert.deepEqual([back.glyphs.o.note, back.glyphs.o.label], ['only bold', 8]);
  const again = writeSources(back, 'sources').files;
  const boldN = text(again, /Bold\.ufo\/glyphs\/n\.glif$/), lightN = text(again, /Light\.ufo\/glyphs\/n\.glif$/);
  assert.match(boldN, /<note>bold note<\/note>/, 'the Bold master keeps its own note');
  assert.match(boldN, /0\.97,1,0,1/, 'and its own mark colour');
  assert.doesNotMatch(boldN, /default note/);
  assert.equal(lightN.match(/<note>/g)?.length, 1, 'the source glif writes the glyph\'s note once');
  assert.match(lightN, /<note>default note<\/note>/);
  const o = text(again, /Bold\.ufo\/glyphs\/o\.glif$/);
  assert.equal(o.match(/<note>only bold<\/note>/g)?.length, 1, 'a glyph the default master lacks keeps its note');
  assert.match(o, /0\.5,0\.09,0\.79,1/, 'and its label');
  // An edit to that glyph is saved too, since its first master's glif is its source.
  const edited = writeSources(set(back, { glyph: 'o', label: 0, note: 'edited' }).font, 'sources').files;
  const o2 = text(edited, /Bold\.ufo\/glyphs\/o\.glif$/);
  assert.match(o2, /<note>edited<\/note>/);
  assert.match(o2, /0\.85,0\.26,0\.06,1/);
  assert.doesNotMatch(o2, /only bold|0\.5,0\.09,0\.79,1/);
});

test('.glyphs colours: a label, an RGBA list as glyphsLib writes and reads it, and anything else refused', () => {
  assert.equal(labelOfGlyphsColor(10), 10);
  assert.equal(labelOfGlyphsColor('3'), 3);
  for (const c of [[], '()', 12, -1, 1.5, '', undefined, [5]]) assert.equal(labelOfGlyphsColor(c), null, JSON.stringify(c));
  assert.equal(markColorOfRgba([255, 0, 128, 255]), '1,0,0.502,1');
  assert.equal(markColorOfRgba(['255', '0', '0', '255']), '1,0,0,1');
  for (const c of [[300, 0, 0, 1], [1, 2, 3], [1.5, 0, 0, 1], [-1, 0, 0, 1], 5]) assert.equal(markColorOfRgba(c), null, JSON.stringify(c));
  assert.deepEqual(rgbaOfMarkColor('1,0,0.502,1'), [255, 0, 128, 255]);
  assert.deepEqual(rgbaOfMarkColor('0.1, 0.2, 0.3, 1'), [26, 51, 77, 255]);
  for (const c of ['1,0,0', '2,0,0,1', 'red', '', undefined]) assert.equal(rgbaOfMarkColor(c), null, String(c));
});

test('a .glyphs colour label becomes public.markColor, as glyphsLib writes it', async () => {
  const src = await readFile(new URL('./fixtures/glyphs/GlyphsUnitTestSans3.glyphs', import.meta.url), 'utf8');
  const { tree } = readGlyphs(src, { fileName: 'GlyphsUnitTestSans3.glyphs' });
  const glif = [...tree].find(([p, t]) => /glyphs\/a\.sc\.glif$/.test(p) && String(t).includes('markColor'));
  assert.ok(glif, 'the default master glif of a.sc carries a mark colour');
  assert.ok(String(glif[1]).includes('<string>0.75,0.75,0.75,1</string>'), 'label 10 is glyphsLib\'s GLYPHS_COLORS[10]');
});

test('a label, a note, an RGBA colour and tags go out to a .glyphs file and come back', () => {
  let font = createSampleFont();
  font = set(font, { glyph: 'n', label: 7, note: 'line one\nline "two"', tags: ['review', 'spacing'] }).font;
  const def = font.defaultMaster ?? font.masters[0].id;
  font.glyphs.o.layers[def] = { ...font.glyphs.o.layers[def], lib: { 'public.markColor': '1,0,0.502,1' } };
  const { files, designspace } = writeSources(font, 'sources');
  const opened = readSources(files, designspace).font;
  const out = writeGlyphs(opened, files, 'sources');
  assert.ok(!out.notes?.some?.((n) => /tags/.test(n)), 'no note says tags are left behind');
  assert.match(out.text, /color = \(\s*255,\s*0,\s*128,\s*255\s*\);/, 'the RGBA colour goes out as glyphsLib\'s _to_glyphs_color list');
  const back = readGlyphs(out.text, { fileName: 'again.glyphs' });
  const glifs = [...back.tree].filter(([p]) => /\/glyphs\/n\.glif$/.test(p)).map(([, t]) => String(t));
  assert.equal(glifs.length, 2);
  assert.equal(glifs.filter((t) => t.includes('com.stemma.tags')).length, 1, 'only the default master\'s glif carries the glyph\'s fields');
  const again = readSources(back.tree, back.designspace).font;
  assert.equal(again.glyphs.n.label, 7);
  assert.equal(again.glyphs.n.note, 'line one\nline "two"');
  assert.deepEqual(again.glyphs.n.tags, ['review', 'spacing']);
  assert.equal(again.glyphs.o.label, undefined);
  const odef = again.glyphs.o.layers[again.defaultMaster];
  assert.equal(odef.lib?.['public.markColor'], '1,0,0.502,1', 'the RGBA colour comes back as the same mark colour');
  assert.equal(back.report.notImported?.['glyph tags'], undefined);
});

test('a checkpoint of a glyph the default master lacks writes its fields into its first layer', async () => {
  const font = set(createSampleFont(), { glyph: 'o', label: 4, note: 'only bold' }).font;
  const def = defaultMasterOf(font).id;
  const { [def]: _, ...rest } = font.glyphs.o.layers;
  font.glyphs.o = { ...font.glyphs.o, layers: rest };
  const snap = await snapshotGlyph(font, font.glyphs.o);
  const [first] = Object.keys(rest);
  assert.match(snap[first].text, /<note>only bold<\/note>/, 'the first layer is the source glif');
  assert.match(snap[first].text, new RegExp(LABEL_COLORS[4].replace(/\./g, '\\.')));
});

test('a .glyphs colour that is neither a label nor RGBA is listed as not imported and not brought in', async () => {
  const src = await readFile(new URL('./fixtures/glyphs/GlyphsUnitTestSans3.glyphs', import.meta.url), 'utf8');
  assert.equal(src.split('\ncolor = 10;').length, 2, 'the fixture has one glyph with label 10');
  const { tree, report } = readGlyphs(src.replace('\ncolor = 10;', '\ncolor = (1,2);'), { fileName: 'odd.glyphs' });
  assert.equal(report.notImported?.['glyph color that is neither a label nor an RGBA colour'], 1);
  assert.ok(![...tree].some(([p, t]) => /glyphs\/a\.sc\.glif$/.test(p) && String(t).includes('markColor')), 'no mark colour is written');
});
