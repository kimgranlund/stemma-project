// A glyph's colour label, tags and note (src/core/glyphProperties.js): the op, the .glif round trip and the .glyphs import.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registry } from '../src/kernel/index.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { readGlif, writeGlif } from '../src/store/glif.js';
import { readGlyphs } from '../src/store/glyphsApp/readGlyphs.js';
import { LABEL_COLORS, labelOfColor } from '../src/core/glyphProperties.js';

const set = (font, args) => registry.apply(font, { op: 'setGlyphProperties', args });

test('setGlyphProperties sets, trims and clears a label, tags and a note, and refuses what it cannot set', () => {
  let font = createSampleFont();
  font = set(font, { glyph: 'n', label: 3, tags: [' review ', 'spacing', 'review', ''], note: 'Shoulder too heavy' }).font;
  assert.equal(font.glyphs.n.label, 3);
  assert.deepEqual(font.glyphs.n.tags, ['review', 'spacing'], 'trimmed, empty and repeated tags dropped, order kept');
  assert.equal(font.glyphs.n.note, 'Shoulder too heavy');
  font = set(font, { glyph: 'n', tags: ['kerning'] }).font;
  assert.equal(font.glyphs.n.label, 3, 'what is not given is left as it was');
  font = set(font, { glyph: 'n', label: null, tags: [], note: '' }).font;
  for (const k of ['label', 'tags', 'note']) assert.ok(!(k in font.glyphs.n), `${k} cleared`);
  assert.throws(() => set(font, { glyph: 'n' }), /give a label, tags or a note/);
  assert.throws(() => set(font, { glyph: 'n', label: 12 }));
  assert.throws(() => set(font, { glyph: 'nope', label: 1 }), /nope/);
});

test('the label, tags and note survive a .glif round trip, and only the default layer carries them', () => {
  const font = set(createSampleFont(), { glyph: 'n', label: 5, tags: ['review'], note: 'a < b & c' }).font;
  const g = font.glyphs.n, master = font.masters[0].id;
  const text = writeGlif(g, g.layers[master], { isDefault: true });
  assert.match(text, /<note>a &lt; b &amp; c<\/note>/);
  assert.match(text, new RegExp(`<string>${LABEL_COLORS[5].replace(/\./g, '\\.')}</string>`));
  const back = readGlif(text, master);
  assert.equal(back.glyphFields.label, 5);
  assert.deepEqual(back.glyphFields.tags, ['review']);
  assert.equal(back.glyphFields.note, 'a < b & c');
  assert.ok(!(back.layer.ufoExtra?.top ?? []).some((r) => r.includes('<note>')), 'the note is read, not kept as an unknown element');
  const other = writeGlif(g, g.layers[font.masters[1].id], { isDefault: false });
  assert.doesNotMatch(other, /<note>|markColor|com\.stemma\.tags/);
  // A mark colour that is not one of the twelve stays in the lib as it was.
  const odd = text.replace(LABEL_COLORS[5], '0.1,0.2,0.3,1');
  const r = readGlif(odd, master);
  assert.equal(r.glyphFields.label, undefined);
  assert.equal(labelOfColor('0.1,0.2,0.3,1'), null);
  assert.equal(writeGlif({ ...g, label: undefined }, r.layer, { isDefault: true }).includes('0.1,0.2,0.3,1'), true);
});

test('a .glyphs colour label becomes public.markColor, as glyphsLib writes it', async () => {
  const text = await readFile(new URL('./fixtures/glyphs/GlyphsUnitTestSans3.glyphs', import.meta.url), 'utf8');
  const { tree } = readGlyphs(text, { fileName: 'GlyphsUnitTestSans3.glyphs' });
  const glif = [...tree].find(([p, t]) => /glyphs\/a\.sc\.glif$/.test(p) && String(t).includes('markColor'));
  assert.ok(glif, 'the default master glif of a.sc carries a mark colour');
  assert.ok(String(glif[1]).includes(`<string>${LABEL_COLORS[10]}</string>`), 'label 10 is glyphsLib\'s GLYPHS_COLORS[10]');
});
