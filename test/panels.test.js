// The panel host (src/ui/panels/): every panel is a well-formed module, the
// saved layout accepts panel ids, and the Layers panel's markup is pure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PANELS } from '../src/ui/panels/index.js';
import { layersHtml } from '../src/ui/panels/layers.js';
import { readLayout, RAIL_ITEMS } from '../src/ui/layout.js';
import { createSampleFont } from '../src/data/sampleFont.js';

const store = (v) => ({ getItem: () => JSON.stringify(v), setItem() {} });

test('every panel has an id, label, icon, title and mount, and no id is taken twice', () => {
  const ids = PANELS.map((p) => p.id);
  assert.equal(new Set([...ids, ...RAIL_ITEMS]).size, ids.length + RAIL_ITEMS.length);
  for (const p of PANELS) {
    for (const k of ['id', 'label', 'icon', 'title']) assert.equal(typeof p[k], 'string', `${p.id}.${k}`);
    assert.equal(typeof p.mount, 'function');
  }
  assert.ok(ids.includes('layers'));
});

test('the saved layout keeps a panel rail only when that panel is registered', () => {
  assert.equal(readLayout(store({ rail: 'layers' }), [...RAIL_ITEMS, 'layers']).rail, 'layers');
  assert.equal(readLayout(store({ rail: 'layers' })).rail, 'glyphs', 'an unknown rail falls back to Glyphs');
  assert.equal(readLayout(store({ rail: null }), [...RAIL_ITEMS, 'layers']).rail, null);
});

test('the Layers panel lists masters, paths, treatments and endings for the glyph in view', () => {
  const font = createSampleFont();
  const html = layersHtml(font, 'n', 'm-bold');
  assert.match(html, /data-master="m-bold" aria-pressed="true">Bold/);
  assert.match(html, /data-master="m-light" aria-pressed="false">Light/);
  assert.match(html, /Paths in n/);
  assert.match(html, /<code>p\d+<\/code> \d+ nodes/);
  assert.match(html, /Not confirmed yet/);
  assert.match(layersHtml(font, 'n', 'nope'), /No layer in this master/);
});

test('the Alternates pane checks a draft as typed: pairs, review flags, refusals, and nothing to set when it matches the rule', async () => {
  const { draftModel, draftFromRule, parseNames, namesFromAddresses, alternatesBySuffix, addNames, feaCaltPath } = await import('../src/ui/panels/alternates.js');
  const { baseFont, withRule } = await import('./support/alternates.js');
  const font = baseFont('T');
  assert.deepEqual(parseNames(' B, C\n/Ccedilla '), ['B', 'C', 'Ccedilla']);
  const ok = draftModel(font, { defaults: 'B C', alternates: 'B.ss01 C.ss01', mode: 'class' });
  assert.equal(ok.canSet, true);
  assert.deepEqual(ok.step, { op: 'setAlternates', args: { defaults: ['B', 'C'], alternates: ['B.ss01', 'C.ss01'], mode: 'class' } });
  const swapped = draftModel(font, { defaults: 'C Ccedilla', alternates: 'Ccedilla.ss01 C.ss01', mode: 'class' });
  assert.deepEqual(swapped.pairs.map((p) => p.review), [true, true]);
  assert.equal(swapped.canSet, true, 'a flagged pairing can be sent; it arrives as a proposal');
  const bad = draftModel(font, { defaults: 'B C', alternates: 'B.ss01', mode: 'class' });
  assert.equal(bad.canSet, false);
  assert.match(bad.problems.join(' '), /same length/);
  assert.equal(draftModel(font, { defaults: '', alternates: '', mode: 'class' }).canSet, false);
  const ruled = withRule(font, ['B', 'C'], 'repeat');
  assert.deepEqual(draftFromRule(ruled), { defaults: 'B C', alternates: 'B.ss01 C.ss01', mode: 'repeat' });
  assert.equal(draftModel(ruled, draftFromRule(ruled)).canSet, false, 'the rule as it stands has nothing to set');
  assert.equal(draftModel(ruled, { ...draftFromRule(ruled), mode: 'class' }).canSet, true);
  assert.equal(draftModel(ruled, { defaults: 'C B', alternates: 'C.ss01 B.ss01', mode: 'repeat' }).same, true, 'the same pairs in another order are the same rule');
  assert.equal(draftModel(ruled, { defaults: 'C B', alternates: 'B.ss01 C.ss01', mode: 'repeat' }).same, false);
  // Capture: the glyphs of a find in the order found, once each, and alternates named by a suffix.
  assert.deepEqual(namesFromAddresses(['C/Regular/p1/n4', 'B/Regular', 'C/Bold/p1', 'O']), ['C', 'B', 'O']);
  assert.equal(alternatesBySuffix('B C', '.ss01'), 'B.ss01 C.ss01');
  assert.equal(alternatesBySuffix('B C', 'alt'), 'B.alt C.alt');
  assert.equal(alternatesBySuffix('B C', ' '), '');
  assert.deepEqual(namesFromAddresses(null), []);
  assert.equal(addNames('B C', ['C', 'D', 'D', 'B', 'E']), 'B C D E', 'each once, in order');
  // calt in the default master's features.fea: a warning, and Set stays open (the CLI can set the rule too).
  const dir = font.masters[0].ufo?.dir ?? null;
  const code = [{ ufo: dir, path: 'sources/T.ufo/features.fea', definesCalt: true }];
  const fea = draftModel(font, { defaults: 'B', alternates: 'B.ss01', mode: 'class' }, { featureCode: code });
  assert.equal(fea.feaCalt, 'sources/T.ufo/features.fea');
  assert.equal(fea.canSet, true);
  assert.equal(feaCaltPath(font, [{ ufo: 'Other.ufo', path: 'x', definesCalt: true }]), dir === 'Other.ufo' ? 'x' : null, 'another master\'s file is not the one export reads');
  assert.equal(feaCaltPath(font, [{ ufo: dir, path: 'x', definesCalt: false }]), null);
});
// ---------------------------------------------------------------- Samples and Italic (issues #86, #85)

test('the Samples panel lists samples, marks the one showing and offers to save the proof text', async () => {
  const { samplesHtml, compareHtml } = await import('../src/ui/panels/samples.js');
  const samples = [{ name: 'EVE', text: 'EVE', occurrence: 2, from: { kind: 'source' } }, { name: 'Ho', text: 'Ho', occurrence: null, from: { kind: 'build', digest: `sha256:${'ab'.repeat(32)}` } }];
  const html = samplesHtml({ samples, showing: { sample: 'EVE', occurrence: 2 }, proofText: 'HOH' });
  assert.match(html, /data-act="recall" aria-pressed="true">EVE/);
  assert.match(html, /data-act="recall" aria-pressed="false">Ho/);
  assert.match(html, /at E \(2\)/);
  assert.match(html, /from build abababab/);
  assert.match(html, /Back to the text before the recall/);
  assert.doesNotMatch(html, /<button type="submit" disabled/);
  assert.match(samplesHtml({ samples: [], showing: null, proofText: null }), /<button type="submit" disabled/, 'nothing to save without a proof text');
  assert.match(samplesHtml({ samples: [], showing: null, proofText: '<b>' }), /&lt;b&gt;/, 'the text is escaped');

  const r = {
    sample: 'EVE', text: 'AV', digest: `sha256:${'cd'.repeat(32)}`, identity: { known: true, superseded: false, stale: true, note: 'The font has changed.' },
    measured: 'advances', note: 'No shaping engine ran.', differences: 1, missingInBinary: [],
    runs: [{ char: 'A', differences: ['offset to the next glyph -40 in the source, -30 in the binary'] }, { char: 'V' }],
    active: { index: 1, char: 'V', gaps: [{ between: ['A', 'V'], at: [0, 1], source: -40, binary: -30 }] },
  };
  const c = compareHtml(r, 'stemma-build-cdcd');
  assert.match(c, /built before the last change/);
  assert.match(c, /1 character differ/);
  assert.match(c, /AV: -40 in the source, -30 in the binary <strong>differs/);
  assert.match(c, /font-family: 'stemma-build-cdcd'/);
});

test('the Italic panel shows a form per upright, and its fields become the same derive call as the CLI', async () => {
  const { italicHtml, recipeInput } = await import('../src/ui/panels/italic.js');
  const { setup } = await import('./support/files.js');
  const { session, run } = setup();
  await run('derive set Light --angle 9 --swap n=o');
  const list = session.files.derive({ action: 'list' });
  assert.deepEqual(list.uprights.map((u) => u.styleName), ['Light', 'Bold']);
  const html = italicHtml(list);
  assert.match(html, /<strong>Light<\/strong>.*Builds <strong>Light Italic<\/strong>/s);
  assert.match(html, /name="swaps" size="16" value="n=o"/);
  assert.match(html, /<strong>Bold<\/strong>.*No italic/s);

  const input = recipeInput('m-bold', { angle: '12', styleName: ' ', swaps: 'o=v , ', enabled: 'on' });
  assert.deepEqual(input, { action: 'set', target: 'm-bold', angle: '12', enabled: true, swaps: ['o=v'] });
  const set = session.files.derive(input);
  assert.equal(set.builds.styleName, 'Bold Italic');
  assert.equal(set.recipe.angle, 12);
  const p = session.files.derive({ action: 'preview', target: 'm-bold', glyph: 'n' });
  assert.match(p.svg.upright, /^<svg[^>]*><path[^>]*fill="currentColor"[^>]*d="M/);
  assert.notEqual(p.svg.upright, p.svg.derived, 'the derived drawing is slanted');
  assert.match(italicHtml({ ...session.files.derive({ action: 'list' }), preview: p }), /n from Bold at 12°/);
});

test('the Italic panel turns a recipe off and on again, and escapes what the person typed', async () => {
  const { italicHtml, recipeInput } = await import('../src/ui/panels/italic.js');
  const { setup } = await import('./support/files.js');
  const { session } = setup();
  const f = session.files;
  f.derive(recipeInput('m-light', { angle: '9', styleName: 'Lean "<i>"' }));
  let html = italicHtml(f.derive({ action: 'list' }));
  assert.match(html, /Off: the recipe is kept/, 'an unchecked Build it box keeps the recipe and builds nothing');
  assert.match(html, /<input name="enabled" type="checkbox" >/);
  assert.match(html, /value="Lean &quot;&lt;i&gt;&quot;"/);
  assert.doesNotMatch(html, /<i>/);
  f.derive(recipeInput('m-light', { angle: '9', styleName: 'Light Italic', enabled: 'on' }));
  html = italicHtml(f.derive({ action: 'list' }));
  assert.match(html, /Builds <strong>Light Italic<\/strong>/, 'checking the box builds it again');
  assert.match(html, /<input name="enabled" type="checkbox" checked>/);
});

test('the Recipes panel classifies each line and draws a ready one on its anchors, without changing the font', async () => {
  const { setup } = await import('./support/files.js');
  const { recipesHtml, recipePreview } = await import('../src/ui/panels/recipes.js');
  const { planRecipes } = await import('../src/agent/recipes.js');
  const { session: s } = setup();
  s.tools.edit([
    { op: 'createGlyph', args: { char: 'U' } },
    { op: 'addRectangle', args: { x: 60, y: 0, width: 480, height: 700 } },
    { op: 'addAnchor', args: { name: 'top', x: 300, y: 700 } },
    { op: 'createGlyph', args: { name: 'dieresiscomb', unicodes: ['U+0308'], category: 'Mark', width: 0 } },
    { op: 'addRectangle', args: { x: 40, y: 40, width: 40, height: 40 } },
    { op: 'addAnchor', args: { name: '_top', x: 100, y: 0 } },
    { op: 'addAnchor', args: { name: 'top', x: 100, y: 120 } },
    { op: 'createGlyph', args: { name: 'acutecomb', unicodes: ['U+0301'], category: 'Mark', width: 0 } },
    { op: 'addRectangle', args: { x: 20, y: 20, width: 40, height: 80 } },
    { op: 'addAnchor', args: { name: '_top', x: 40, y: 0 } },
  ], { why: 'Fixture' });
  const font = s.font;
  const [plan] = planRecipes(font, ['U+dieresiscomb+acutecomb=Udieresisacute']);
  const view = recipePreview(font, plan, 'm-light');
  // dieresiscomb at (200,700): its square from (240,740); acutecomb at (260,820): its bar from (280,840) to (320,920).
  assert.equal(view.width, s.font.glyphs.U.layers['m-light'].width);
  assert.match(view.d, /M240 740/);
  assert.match(view.d, /280 840/);
  assert.equal(view.box[3], 920);
  const html = recipesHtml(font, 'U+dieresiscomb+acutecomb=Udieresisacute\nU+ringcomb=Uring', 'm-light');
  assert.match(html, /class="recipe ready".*Ready/);
  assert.match(html, /class="recipe blocked".*Missing glyph/);
  assert.match(html, /1 of 2 ready/);
  assert.equal((html.match(/<svg/g) ?? []).length, 1, 'only the ready recipe is drawn');
  assert.equal(s.font, font, 'previewing changes nothing');
  assert.equal(s.font.glyphs.Udieresisacute, undefined);
  assert.match(recipesHtml(font, '', 'm-light'), /One recipe per line/);
  const twice = recipesHtml(font, 'U+dieresiscomb=Q\nU+acutecomb=Q', 'm-light');
  assert.equal((twice.match(/Built twice/g) ?? []).length, 2, 'two lines building one glyph are both blocked');
  assert.match(twice, /Build 0 ready/);
});

