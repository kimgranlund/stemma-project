// Mark and mkmk positioning in exported static fonts (src/export/marks.js,
// src/export/tables.js), with the fixture of issue #81 and no precomposed
// glyph, so only GPOS can stack the marks. Issue #82.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/files.js';
import { compileFonts } from '../src/export/compile.js';
import { readSfnt } from '../src/export/sfnt.js';
import { makeGPOS } from '../src/export/tables.js';
import { readGPOS, readGDEFClasses, placeMarks } from './support/gpos.js';

function fixture() {
  const { session: s } = setup();
  s.tools.edit([
    { op: 'createGlyph', args: { char: 'U' } },
    { op: 'addRectangle', args: { x: 60, y: 0, width: 480, height: 700 } },
    { op: 'addAnchor', args: { name: 'top', x: 300, y: 700 } },
    { op: 'addAnchor', args: { name: 'bottom', x: 300, y: 0 } },
    { op: 'createGlyph', args: { glyph: 'dieresiscomb', unicodes: ['U+0308'], category: 'Mark', width: 0 } },
    { op: 'addRectangle', args: { x: 40, y: 40, width: 120, height: 40 } },
    { op: 'addAnchor', args: { name: '_top', x: 100, y: 0 } },
    { op: 'addAnchor', args: { name: 'top', x: 100, y: 120 } },
    { op: 'createGlyph', args: { glyph: 'acutecomb', unicodes: ['U+0301'], category: 'Mark', width: 0 } },
    { op: 'addRectangle', args: { x: 20, y: 20, width: 40, height: 80 } },
    { op: 'addAnchor', args: { name: '_top', x: 40, y: 0 } },
    { op: 'createGlyph', args: { glyph: 'cedillacomb', unicodes: ['U+0327'], category: 'Mark', width: 0 } },
    { op: 'addRectangle', args: { x: 0, y: -100, width: 40, height: 80 } },
    { op: 'addAnchor', args: { name: '_bottom', x: 20, y: 10 } },
  ], { why: 'Fixture' });
  return s;
}

async function light(s, format) {
  const r = await compileFonts(s.font, { format, masters: true, now: Date.UTC(2026, 11, 12) });
  const f = r.fonts.find((x) => x.target.styleName === 'Light');
  const { tables } = readSfnt(f.bytes);
  return { f, tables, notes: r.notes };
}

/** Glyph ids by name from the order the compiler uses: .notdef first, then the font's order. */
const gidsOf = (s) => new Map(['.notdef', ...Object.keys(s.font.glyphs)].map((n, i) => [n, i]));

for (const format of ['otf', 'ttf']) {
  test(`${format}: U + U+0308 + U+0301 stacks at (200,700) and (260,820) through mark and mkmk`, async () => {
    const s = fixture();
    const { tables } = await light(s, format);
    const gpos = readGPOS(tables.get('GPOS'));
    assert.deepEqual(Object.keys(gpos.features), ['mark', 'mkmk']);
    assert.deepEqual(gpos.features.mark.map((i) => gpos.lookups[i].type), [4, 4], 'one mark-to-base lookup per chain (bottom, top)');
    assert.deepEqual(gpos.features.mkmk.map((i) => gpos.lookups[i].type), [6], 'mark-to-mark only where a mark has an outgoing anchor');
    const g = gidsOf(s);
    const classes = readGDEFClasses(tables.get('GDEF'));
    assert.equal(classes.get(g.get('dieresiscomb')), 3);
    assert.equal(classes.get(g.get('U')), 1);
    const seq = ['U', 'dieresiscomb', 'acutecomb'].map((n) => g.get(n));
    assert.equal(new Set(seq).size, 3, 'three distinct glyphs');
    const adv = new Map([[g.get('U'), 600], [g.get('dieresiscomb'), 0], [g.get('acutecomb'), 0]]);
    const [u, d, a] = placeMarks(gpos, classes, seq, adv);
    assert.deepEqual([d.x - u.x, d.y - u.y], [200, 700]);
    assert.deepEqual([a.x - u.x, a.y - u.y], [260, 820]);
    // Negative control: without mkmk the acute lands on U's top and the stack fails.
    const [u2, , a2] = placeMarks(gpos, classes, seq, adv, ['mark']);
    assert.notDeepEqual([a2.x - u2.x, a2.y - u2.y], [260, 820]);
    // The bottom chain is separate.
    const [u3, c3] = placeMarks(gpos, classes, [g.get('U'), g.get('cedillacomb')], adv.set(g.get('cedillacomb'), 0));
    assert.deepEqual([c3.x - u3.x, c3.y - u3.y], [280, -10]);
  });
}

test('moving the outgoing dieresis anchor +12 moves only the second mark', async () => {
  const s = fixture();
  const id = s.font.glyphs.dieresiscomb.layers['m-light'].anchors.find((a) => a.name === 'top').id;
  s.tools.edit([{ op: 'moveAnchor', glyph: 'dieresiscomb', master: 'Light', args: { id, dx: 12, dy: 0 } }], { why: 'Nudge' });
  const { tables } = await light(s, 'otf');
  const gpos = readGPOS(tables.get('GPOS')), classes = readGDEFClasses(tables.get('GDEF'));
  const g = gidsOf(s);
  const seq = ['U', 'dieresiscomb', 'acutecomb'].map((n) => g.get(n));
  const [u, d, a] = placeMarks(gpos, classes, seq, new Map(seq.map((x, i) => [x, i ? 0 : 600])));
  assert.deepEqual([d.x - u.x, d.y - u.y], [200, 700]);
  assert.deepEqual([a.x - u.x, a.y - u.y], [272, 820]);
});

test('kerning stays the first lookup beside the mark lookups; a font without anchors gets no GDEF', async () => {
  const pairs = new Map([[1, new Map([[2, -20]])]]);
  const marks = { base: [{ name: 'top', marks: [[3, 100, 0]], bases: [[1, 300, 700]] }], mark: [{ name: 'top', marks: [[3, 100, 0]], bases: [] }] };
  const gpos = readGPOS(makeGPOS(pairs, marks));
  assert.deepEqual(gpos.features, { kern: [0], mark: [1] }, 'an empty mkmk is left out');
  assert.deepEqual(gpos.lookups.map((l) => l.type), [2, 4]);
  assert.deepEqual(readGPOS(makeGPOS(pairs)).features, { kern: [0] }, 'kerning alone is as before');
  const plain = setup().session;
  const r = await compileFonts(plain.font, { format: 'otf', masters: true });
  assert.equal(readSfnt(r.fonts[0].bytes).tables.get('GDEF'), undefined);
});

test('a mark with no matching base anchor, and ligature anchors, are reported', async () => {
  const s = fixture();
  s.tools.edit([
    { op: 'createGlyph', args: { glyph: 'hookcomb', category: 'Mark', width: 0 } },
    { op: 'addRectangle', args: { x: 0, y: 0, width: 10, height: 10 } },
    { op: 'addAnchor', args: { name: '_topright', x: 0, y: 0 } },
    { op: 'addAnchor', args: { name: '_top_1', x: 0, y: 0 } },
  ], { why: 'Odd mark' });
  const { notes } = await light(s, 'otf');
  assert.ok(notes.some((n) => /_topright have nothing to attach to/.test(n)), notes.join(' | '));
  assert.ok(notes.some((n) => /_top_1 are not attachment chains/.test(n)), notes.join(' | '));
});

test('variable: mark and mkmk anchors vary with the masters, through device tables into GDEF\'s store', async () => {
  const s = fixture();
  const L = 'm-light', B = 'm-bold';
  const aid = (g, name) => s.font.glyphs[g].layers[B].anchors.find((a) => a.name === name).id;
  // In Bold: U's top 30 right and 40 up; dieresiscomb's outgoing top 20 higher.
  s.tools.edit([
    { op: 'moveAnchor', glyph: 'U', master: 'Bold', args: { id: aid('U', 'top'), dx: 30, dy: 40 } },
    { op: 'moveAnchor', glyph: 'dieresiscomb', master: 'Bold', args: { id: aid('dieresiscomb', 'top'), dx: 0, dy: 20 } },
    // Varying kerning goes first in the shared store, so the anchors' indices start after it.
    { op: 'setKerningPair', args: { first: 'U', second: 'U', value: -50, masters: ['Light'] } },
    { op: 'setKerningPair', args: { first: 'U', second: 'U', value: -80, masters: ['Bold'] } },
  ], { why: 'Bold anchors' });
  const { compileVariable } = await import('../src/export/variable.js');
  const { readGDEFVariation } = await import('./support/gpos.js');
  const v = await compileVariable(s.font, { now: Date.UTC(2026, 11, 12) });
  const { tables } = readSfnt(v.font.bytes);
  const gdef = tables.get('GDEF');
  const classes = readGDEFClasses(gdef);
  const g = gidsOf(s);
  const seq = ['U', 'dieresiscomb', 'acutecomb'].map((n) => g.get(n));
  assert.equal(classes.get(g.get('dieresiscomb')), 3);
  const adv = new Map(seq.map((x, i) => [x, i ? 0 : 600]));
  const at = (loc) => {
    const [u, d, a] = placeMarks(readGPOS(tables.get('GPOS'), readGDEFVariation(gdef, [loc])), classes, seq, adv);
    return [[d.x - u.x, d.y - u.y], [a.x - u.x, a.y - u.y]];
  };
  const light = [[200, 700], [260, 820]], bold = [[230, 740], [290, 880]];
  assert.equal(s.font.masters[0].id, L, 'Light is the default master of the fixture');
  assert.deepEqual(at(0), light, 'the default master');
  assert.deepEqual(at(1), bold, 'the Bold master');
  assert.deepEqual(at(0.5), [[215, 720], [275, 850]], 'halfway');
  assert.equal(v.font.kernPairs, 1, 'the kerning pair shares the store');
  // Negative control: read without the variations, Bold would sit where Light does.
  const [u, d] = placeMarks(readGPOS(tables.get('GPOS')), classes, seq, adv);
  assert.deepEqual([d.x - u.x, d.y - u.y], light[0]);
});
