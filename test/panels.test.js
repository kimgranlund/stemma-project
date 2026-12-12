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

test('the Cuts panel model: rows for placed and free corners, explicit and inherited params, mixed values, per master', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const { treatmentsModel, parseParam } = await import('../src/ui/panels/treatments.js');
  const { teeFont } = await import('./helpers.js');
  const s = createSession({ font: teeFont(), glyph: 'T' });
  await s.tools.apply('inkTrap', ['nx4x8'], { shape: 'round', depth: 15 });
  const schemas = { inkTrap: s.tools.describe('inkTrap').params.properties };
  // Nothing picked: one placed row and one free corner, no params.
  const none = treatmentsModel(s.tools.cuts('T'), null, schemas);
  assert.deepEqual(none.rows.map((r) => [r.id, r.where]), [['t1', 'nx4x8'], [null, 'nx2x8']]);
  assert.deepEqual(none.params, []);
  // t1 picked: depth and shape are set here, aperture comes from the font default.
  const one = treatmentsModel(s.tools.cuts('T'), s.tools.tune(['t1']), schemas);
  const p = Object.fromEntries(one.params.map((x) => [x.name, x]));
  assert.equal(p.depth.value, '15');
  assert.equal(p.depth.explicit, 'all');
  assert.equal(p.aperture.explicit, 'none');
  assert.equal(p.aperture.inherited, '0.35stem');
  assert.deepEqual(p.shape.choices, ['notch', 'round', 'slot']);
  assert.deepEqual(one.masters.map((m) => [m.name, m.drawn]), [['Light', true], ['Bold', true]]);
  assert.match(one.masters[1].facts, /depth 15, aperture 38\.5, stem 110/);
  // Two placements that disagree on depth: mixed, and "set on some" where only one overrides.
  await s.tools.apply('inkTrap', ['nx2x8'], { depth: 25 });
  const two = treatmentsModel(s.tools.cuts('T'), s.tools.tune(['t1', 't2']), schemas);
  const q = Object.fromEntries(two.params.map((x) => [x.name, x]));
  assert.equal(q.depth.mixed, true);
  assert.equal(q.shape.explicit, 'some');
  assert.deepEqual(two.picked, ['t1', 't2']);
  // Field text back to values.
  assert.equal(parseParam('40'), 40);
  assert.equal(parseParam('0.5stem'), '0.5stem');
  assert.deepEqual(parseParam('{"Light": 20, "Bold": 40}'), { Light: 20, Bold: 40 });
  assert.throws(() => parseParam('{Light: 20}'), /not valid JSON/);
});

test('tune with nothing to set only reports, and changes nothing', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const { teeFont } = await import('./helpers.js');
  const s = createSession({ font: teeFont(), glyph: 'T' });
  await s.tools.apply('inkTrap', ['nx4x8'], { depth: 15 });
  const before = s.font.glyphs.T, undo = s.state.undoStack.length;
  const r = s.tools.tune(['t1']);
  assert.equal(r.inspect, true);
  assert.equal(r.placements[0].explicit.depth, 15);
  assert.equal(s.font.glyphs.T, before);
  assert.equal(s.state.undoStack.length, undo);
});
