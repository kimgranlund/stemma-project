// Anchors: named attachment points per layer (src/ops/anchor.js), read from and
// written to .glif (src/store/glif.js), moved with the outline by the left
// sidebearing (src/ops/metrics.js). Issue #80.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/files.js';
import { readGlif, writeGlif } from '../src/store/glif.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { makeLayer } from '../src/core/model.js';

const L = 'm-light', B = 'm-bold';
const anchorsOf = (s, glyph, mid = L) => (s.font.glyphs[glyph].layers[mid].anchors ?? []).map((a) => [a.name, a.x, a.y]);
const byName = (s, glyph, name, mid = L) => s.font.glyphs[glyph].layers[mid].anchors.find((a) => a.name === name);

/** A U with a stem-sized box of ink from 60 to 540, a top at (300, 700) and a hand-tuned bottom. */
function withU() {
  const c = setup();
  const s = c.session;
  s.tools.edit([
    { op: 'createGlyph', args: { char: 'U' } },
    { op: 'addRectangle', args: { x: 60, y: 0, width: 480, height: 700 } },
    { op: 'addAnchor', args: { name: 'top', x: 300, y: 700 } },
    { op: 'addAnchor', args: { name: 'bottom', x: { Light: 287, Bold: 291 }, y: -5 } },
  ], { why: 'U' });
  return c;
}

test('addAnchor adds the same anchor, with one id, in every master', () => {
  const { session: s } = withU();
  assert.deepEqual(anchorsOf(s, 'U'), [['top', 300, 700], ['bottom', 287, -5]]);
  assert.deepEqual(anchorsOf(s, 'U', B), [['top', 300, 700], ['bottom', 291, -5]]);
  assert.equal(byName(s, 'U', 'top').id, byName(s, 'U', 'top', B).id);
  assert.match(byName(s, 'U', 'top').id, /^a\d+$/);
  assert.throws(() => s.tools.edit([{ op: 'addAnchor', glyph: 'U', args: { name: 'top', x: 0, y: 0 } }]), /already has an anchor named top/);
});

test('add missing anchors twice neither duplicates nor moves a hand-tuned anchor', () => {
  const { session: s } = withU();
  s.tools.edit([{ op: 'moveAnchor', glyph: 'U', args: { id: byName(s, 'U', 'bottom').id, dx: 3, dy: 0 } }], { why: 'Tune bottom' });
  const before = anchorsOf(s, 'U');
  s.tools.edit([{ op: 'addMissingAnchors', glyph: 'U', args: {} }], { why: 'Add missing' });
  s.tools.edit([{ op: 'addMissingAnchors', glyph: 'U', args: {} }], { why: 'Again' });
  assert.deepEqual(anchorsOf(s, 'U'), before);
  // On a glyph with none, it adds top at x-height for a lowercase letter and bottom on the baseline, centred on the ink.
  s.tools.edit([{ op: 'addMissingAnchors', glyph: 'n', args: {} }], { why: 'Anchors for n' });
  const n = anchorsOf(s, 'n');
  assert.deepEqual(n.map((a) => a[0]), ['top', 'bottom']);
  assert.equal(n[0][2], 500);
  assert.equal(n[1][2], 0);
  s.tools.edit([{ op: 'addMissingAnchors', glyph: 'n', args: {} }], { why: 'Again' });
  assert.deepEqual(anchorsOf(s, 'n'), n);
});

test('add missing anchors: a mark below the baseline attaches by _bottom, in every master alike; a spacing mark gets none (#601)', () => {
  const { session: s } = withU();
  /** A mark with a box of ink in each master, then its default anchors. @param {string} char @param {number[][]} inks [y, height] per master */
  const mark = (char, inks) => {
    const r = s.tools.edit([{ op: 'createGlyph', args: { char } }], { why: 'Mark' });
    const name = /** @type {any} */ (Object.values(s.font.glyphs)).find((/** @type {any} */ g) => g.unicodes?.includes(char.codePointAt(0)))?.name;
    assert.ok(name, JSON.stringify(r).slice(0, 200));
    const per = (/** @type {number} */ k) => ({ Light: inks[0][k], Bold: inks[1][k] });
    s.tools.edit([{ op: 'addRectangle', glyph: name, args: { x: 100, y: per(0), width: 80, height: per(1) } }], { why: 'Ink' });
    s.tools.edit([{ op: 'addMissingAnchors', glyph: name, args: {} }], { why: 'Anchors' });
    return [anchorsOf(s, name), anchorsOf(s, name, B)];
  };
  assert.deepEqual(mark('\u0327', [[-200, 200], [-220, 230]]), [[['_bottom', 140, 0], ['bottom', 140, -200]], [['_bottom', 140, 0], ['bottom', 140, -220]]], 'cedilla');
  assert.deepEqual(mark('\u0301', [[560, 120], [560, 140]]), [[['_top', 140, 500], ['top', 140, 680]], [['_top', 140, 500], ['top', 140, 700]]], 'acute');
  // Bold's ink rises over the baseline; the default master still decides for both.
  assert.deepEqual(mark('\u0323', [[-120, 80], [-40, 100]]).map((as) => as.map((/** @type {any[]} */ a) => a[0])), [['_bottom', 'bottom'], ['_bottom', 'bottom']], 'dot below');
  assert.deepEqual(mark('\u0903', [[0, 400], [0, 400]]), [[], []], 'visarga, a spacing mark');
});

/** The sample font with a mark glyph: ink is [y, height] by master id, or null for an empty layer. @param {Record<string, number[] | null>} ink @param {any} [fields] */
function withMark(ink, fields = {}) {
  const font = /** @type {any} */ (createSampleFont());
  const layers = Object.fromEntries(Object.entries(ink).map(([m, yh]) => [m, makeLayer('mk', m, 200, yh ? [{ closed: true, points: [[100, yh[0]], [180, yh[0]], [180, yh[0] + yh[1]], [100, yh[0] + yh[1]]] }] : [])]));
  font.glyphs.mk = { name: 'mk', unicodes: [], category: 'Mark', layers, ...fields };
  const s = createSession({ font, glyph: 'mk' });
  const run = () => s.tools.edit([{ op: 'addMissingAnchors', glyph: 'mk', args: {} }], { why: 'Anchors' });
  const names = (/** @type {string} */ m) => anchorsOf(s, 'mk', m).map((/** @type {any[]} */ a) => a[0]);
  return { s, run, names };
}

test('add missing anchors to a mark: one side for every layer, the file\'s subcategory first, and no second side (#601)', () => {
  // The default master is empty and Bold rises over the baseline: the first master with ink decides for the rest.
  const font = /** @type {any} */ (createSampleFont());
  assert.equal(font.masters[0].id, L);
  const empty = withMark({ [L]: null, [B]: [-120, 80] });
  empty.run();
  assert.deepEqual([empty.names(L), empty.names(B)], [[], ['_bottom', 'bottom']]);

  // A file's subcategory wins over the code point, both ways.
  const nonspacing = withMark({ [L]: [560, 100], [B]: [560, 100] }, { unicodes: [0x903], subCategory: 'Nonspacing' });
  nonspacing.run();
  assert.deepEqual(nonspacing.names(L), ['_top', 'top']);
  const spacing = withMark({ [L]: [-200, 200], [B]: [-200, 200] }, { unicodes: [0xb8], subCategory: 'Spacing' });
  spacing.run();
  assert.deepEqual(spacing.names(L), []);

  // A cedilla an earlier run gave _top keeps it and nothing is added, with a word on what to do.
  const old = withMark({ [L]: [-200, 200], [B]: [-200, 200] });
  old.s.tools.edit([{ op: 'addAnchor', glyph: 'mk', args: { name: '_top', x: 140, y: 500 } }], { why: 'Old' });
  const r = /** @type {any} */ (old.run());
  assert.deepEqual([old.names(L), old.names(B)], [['_top'], ['_top']]);
  assert.match(JSON.stringify(r.warnings), /attachesElsewhere.*delete _top and run/);
  old.s.tools.edit([{ op: 'addAnchor', glyph: 'mk', args: { name: 'top', x: 140, y: 600 } }], { why: 'Old' });
  assert.match(JSON.stringify(/** @type {any} */ (old.run()).warnings), /delete _top and top and run/, 'both anchors of the old pair');

  // An incoming anchor by any other name is the designer's: nothing is added and nothing said against it.
  for (const [name, y] of /** @type {[string, number][]} */ ([['_ogonek', -200], ['_top_1', -200], ['_center', 300], ['_topright', 560]])) {
    const m = withMark({ [L]: [y, 100], [B]: [y, 100] });
    m.s.tools.edit([{ op: 'addAnchor', glyph: 'mk', args: { name, x: 140, y: 0 } }], { why: 'Own' });
    const answer = /** @type {any} */ (m.run());
    assert.deepEqual([m.names(L), m.names(B)], [[name], [name]], name);
    assert.doesNotMatch(JSON.stringify(answer), /attachesElsewhere/, name);
  }

  // An intermediate layer of a composite mark takes its masters' side, though its base is drawn higher there.
  const f = /** @type {any} */ (createSampleFont());
  const box = (/** @type {string} */ g, /** @type {string} */ m, /** @type {number} */ y) => makeLayer(g, m, 200, [{ closed: true, points: [[100, y], [180, y], [180, y + 100], [100, y + 100]] }]);
  f.designspace = { ...f.designspace, intermediates: [{ id: 'i1', name: '{500}', master: L, location: { wght: 500 } }] };
  f.glyphs.base = { name: 'base', unicodes: [], category: 'Mark', layers: { [L]: box('base', L, -80), [B]: box('base', B, -80) }, intermediates: { i1: box('base', L, 20) } };
  const placed = (/** @type {string} */ m) => ({ ...makeLayer('mk', m, 200, []), components: [{ id: 'c1', base: 'base', transform: [1, 0, 0, 1, 0, 0] }] });
  f.glyphs.mk = { name: 'mk', unicodes: [], category: 'Mark', layers: { [L]: placed(L), [B]: placed(B) }, intermediates: { i1: placed(L) } };
  const s = createSession({ font: f, glyph: 'mk' });
  s.tools.edit([{ op: 'addMissingAnchors', glyph: 'mk', args: {} }], { why: 'Anchors', allMasters: true });
  const mk = s.font.glyphs.mk;
  assert.deepEqual([...Object.values(mk.layers), ...Object.values(mk.intermediates)].map((/** @type {any} */ l) => (l.anchors ?? []).map((/** @type {any} */ a) => a.name).join()), Array(3).fill('_bottom,bottom'));
});

test('the left sidebearing moves anchors by the ink\'s displacement; the advance alone does not', () => {
  const { session: s } = withU();
  const r = s.tools.edit([{ op: 'setSidebearings', glyph: 'U', master: 'Light', args: { left: 72 } }], { why: 'Looser' });
  assert.deepEqual(anchorsOf(s, 'U'), [['top', 312, 700], ['bottom', 299, -5]]);
  assert.ok(!(r.warnings ?? []).some((w) => /anchor/i.test(w)), 'no warning about anchors left behind');
  assert.deepEqual(anchorsOf(s, 'U', B), [['top', 300, 700], ['bottom', 291, -5]], 'Bold is untouched');
  s.tools.edit([{ op: 'setWidth', glyph: 'U', master: 'Light', args: { width: 700 } }], { why: 'Wider' });
  assert.deepEqual(anchorsOf(s, 'U'), [['top', 312, 700], ['bottom', 299, -5]]);
});

test('rename keeps the id and position and refuses a name in use; delete then undo restores the same id', () => {
  const { session: s } = withU();
  const top = byName(s, 'U', 'top');
  s.tools.edit([{ op: 'renameAnchor', glyph: 'U', args: { id: top.id, name: 'top_1' } }], { why: 'Rename' });
  assert.deepEqual(s.font.glyphs.U.layers[L].anchors.find((a) => a.id === top.id), { ...top, name: 'top_1' });
  assert.equal(s.font.glyphs.U.layers[B].anchors.find((a) => a.id === top.id).name, 'top_1', 'renamed in every master');
  assert.throws(() => s.tools.edit([{ op: 'renameAnchor', glyph: 'U', args: { id: top.id, name: 'bottom' } }]), /already has an anchor named bottom/);
  s.tools.edit([{ op: 'deleteAnchor', glyph: 'U', args: { id: top.id } }], { why: 'Delete' });
  assert.equal(anchorsOf(s, 'U').length, 1);
  s.tools.history('undo');
  assert.equal(byName(s, 'U', 'top_1').id, top.id);
});

test('anchors survive save and reopen with ids, positions and unknown attributes', async () => {
  const c = withU();
  const top = byName(c.session, 'U', 'top');
  // A colour from another editor, and an attribute Stemma does not know.
  c.session.font.glyphs.U.layers[L].anchors[0].attrs = { color: '1,0,0,1', 'org.example': 'x' };
  await c.run('save');
  const d = setup({ rootFS: c.rootFS });
  await d.run(`open ${(await d.run('projects'))[0].id}`);
  const back = d.session.font.glyphs.U.layers[L].anchors;
  assert.deepEqual(back, c.session.font.glyphs.U.layers[L].anchors);
  assert.equal(back[0].id, top.id);
});

test('glif: an anchor is read once into the layer and written once', () => {
  const src = '<glyph name="a" format="2"><advance width="500"/><anchor x="250" y="500" name="top" color="0,0,1,1"/><outline><contour><point x="0" y="0" type="line"/><point x="10" y="0" type="line"/><point x="10" y="10" type="line"/></contour></outline></glyph>';
  const r = readGlif(src, 'm');
  assert.deepEqual(r.layer.anchors.map(({ name, x, y, attrs }) => ({ name, x, y, attrs })), [{ name: 'top', x: 250, y: 500, attrs: { color: '0,0,1,1' } }]);
  assert.equal(r.layer.ufoExtra, undefined, 'not kept as raw XML as well');
  const bare = readGlif(src.replace(/<anchor[^>]*>/, ''), 'm');
  assert.deepEqual(r.layer.paths, bare.layer.paths, 'point ids do not depend on anchors');
  const out = writeGlif({ name: 'a', unicodes: [] }, r.layer);
  assert.equal(out.match(/<anchor/g).length, 1);
  assert.deepEqual(readGlif(out, 'm').layer.anchors, r.layer.anchors);
});

test('the canvas draws each anchor as a diamond with its name; attaching anchors hollow, selected ones marked', async () => {
  const { anchorMarks } = await import('../src/canvas/render.js');
  const local = (x, y) => ({ x: x * 0.5, y: -y * 0.5 });
  const html = anchorMarks([{ id: 'a1', name: 'top', x: 300, y: 700 }, { id: 'a2', name: '_top', x: 100, y: 0 }], local, new Set(['a1']));
  assert.match(html, /<g class="anchor selected" data-id="a1"><path d="M150 -354.5L154.5 -350L150 -345.5L145.5 -350Z"\/><text x="157" y="-357">top<\/text>/);
  assert.match(html, /<g class="anchor attach" data-id="a2">/);
  assert.equal(anchorMarks(undefined, local), '');
});

test('mark cloud: the marks with _X sit on a selected anchor X, read from the font in the master in view', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const { runCommand } = await import('../src/agent/cli.js');
  const { createSampleFont } = await import('../src/data/sampleFont.js');
  const { markCloud } = await import('../src/core/markCloud.js');
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const r = await runCommand(s, 'edit [{"op":"addAnchor","args":{"name":"top","x":280,"y":560}},{"op":"addAnchor","args":{"name":"_top","x":10,"y":20},"glyph":"v"},{"op":"addAnchor","args":{"name":"_bottom","x":0,"y":0},"glyph":"o"}] -- Anchors');
  assert.ok(r.applied, JSON.stringify(r));
  const light = s.font.masters[0].id;
  const layer = s.font.glyphs.n.layers[light];
  const top = layer.anchors.find((a) => a.name === 'top');
  assert.deepEqual(markCloud(s.font, 'n', layer, light, []), [], 'nothing selected, no cloud');
  const cloud = markCloud(s.font, 'n', layer, light, [top.id]);
  assert.deepEqual(cloud.map((c) => [c.mark, c.anchor, c.dx, c.dy]), [['v', 'top', 270, 540]], 'v\'s _top lands on n\'s top; o attaches only at bottom');
  assert.equal(cloud[0].layer, s.font.glyphs.v.layers[light], 'the mark\'s own layer in that master');
});

test('mark cloud: an attaching, ligature, caret or cursive anchor draws none, though a glyph attaches to it', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const { runCommand } = await import('../src/agent/cli.js');
  const { createSampleFont } = await import('../src/data/sampleFont.js');
  const { markCloud } = await import('../src/core/markCloud.js');
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  // v holds an attaching anchor for each name n selects, so only the filter keeps them out of the cloud.
  const names = ['_top', 'top_1', 'caret_1', 'entry'];
  const ops = [
    ...names.map((name, i) => ({ op: 'addAnchor', args: { name, x: 100 + i, y: 500 } })),
    ...names.map((name) => ({ op: 'addAnchor', args: { name: `_${name}`, x: 0, y: 0 }, glyph: 'v' })),
  ];
  const r = await runCommand(s, `edit ${JSON.stringify(ops)} -- Anchors`);
  assert.ok(r.applied, JSON.stringify(r));
  const light = s.font.masters[0].id;
  const layer = s.font.glyphs.n.layers[light];
  for (const name of names) {
    const a = layer.anchors.find((x) => x.name === name);
    assert.deepEqual(markCloud(s.font, 'n', layer, light, [a.id]), [], `${name} draws no cloud`);
  }
});

test('mark cloud: the glyph in view is left out of its own cloud', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const { runCommand } = await import('../src/agent/cli.js');
  const { createSampleFont } = await import('../src/data/sampleFont.js');
  const { markCloud } = await import('../src/core/markCloud.js');
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  // n has both top and _top, as a mark that stacks (mkmk) does; v attaches to top too.
  const r = await runCommand(s, 'edit [{"op":"addAnchor","args":{"name":"top","x":280,"y":560}},{"op":"addAnchor","args":{"name":"_top","x":280,"y":0}},{"op":"addAnchor","args":{"name":"_top","x":10,"y":20},"glyph":"v"}] -- Anchors');
  assert.ok(r.applied, JSON.stringify(r));
  const light = s.font.masters[0].id;
  const layer = s.font.glyphs.n.layers[light];
  const top = layer.anchors.find((a) => a.name === 'top');
  assert.deepEqual(markCloud(s.font, 'n', layer, light, [top.id]).map((c) => c.mark), ['v']);
});
