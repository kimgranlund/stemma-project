// Head components (src/treatments/headComponent.js): a _head glyph docked on an open path's end by its anchors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/agent/session.js';
import { makeLayer } from '../src/core/model.js';
import { skipExportGlyphs, treatedLayer } from '../src/export/sources.js';
import { saveProject, loadProject } from '../src/store/project.js';
import { createMemoryFS } from '../src/store/fs.js';

/** Two open paths (p1 straight up from (100, 100) to (100, 500); p4 a curve ending at (500, 400) going right) and a head drawn pointing up:
 * 80 wide and 80 tall in Light, 120 wide and 100 tall in Bold, so a test can tell which master's head was docked. */
function headFont() {
  const metrics = { ascender: 750, capHeight: 700, xHeight: 500, baseline: 0, descender: -250 };
  const masters = [{ id: 'm-light', name: 'Light', location: { wght: 300 }, metrics }, { id: 'm-bold', name: 'Bold', location: { wght: 700 }, metrics }];
  // specs: one list for every master, or a function of the master id.
  const glyph = (name, width, specs, anchors = []) => ({ name, layers: Object.fromEntries(masters.map((m) => [m.id, { ...makeLayer(name, m.id, width, typeof specs === 'function' ? specs(m.id) : specs), anchors: anchors.map((a, i) => ({ id: `a${i + 1}`, ...a })) }])) });
  const tri = (mid) => [mid === 'm-bold' ? { closed: true, points: [[-60, 0], [60, 0], [0, 100]] } : { closed: true, points: [[-40, 0], [40, 0], [0, 80]] }];
  // settings, as a real font has: the treatment env is then cached across edits, so the head's deps decide the redraw.
  return { familyName: 'Stemma Heads', unitsPerEm: 1000, masters, rev: 0, settings: {}, glyphs: {
    arrow: glyph('arrow', 600, [{ closed: false, points: [[100, 100], [100, 500]] }, { closed: false, points: [[300, 100], [300, 300, 'o'], [400, 400, 'o'], [500, 400]] }, { closed: false, points: [[200, 100], [200, 300], [250, 500]] }]),
    // origin at the head's base; direction below it, as the Glyphs tutorial draws it.
    '_head.arrow': glyph('_head.arrow', 0, tri, [{ name: 'origin', x: 0, y: 0 }, { name: 'direction', x: 0, y: -100 }]),
    '_head.bare': glyph('_head.bare', 0, tri),
  } };
}
const session = () => createSession({ font: headFont(), glyph: 'arrow' });
const live = (s, mid = 'm-light') => s.live(s.font.glyphs.arrow.layers[mid], mid);
/** The closed paths a head added, as rounded [x, y] lists. */
const heads = (s, mid) => live(s, mid).layer.paths.filter((p) => p.closed).map((p) => p.points.map((q) => [Math.round(q.x * 100) / 100 + 0, Math.round(q.y * 100) / 100 + 0]));
const has = (list, pts) => list.some((h) => JSON.stringify(h) === JSON.stringify(pts));

test('a head docks its origin on the end and points along the path, at either end, in every master', async () => {
  const s = session();
  const r = await s.tools.apply('headComponent', ['arrow/Light/p1/n3', 'arrow/Light/p1/n2'], { source: '_head.arrow' });
  assert.equal(r.ends, 2);
  assert.equal(r.undoLabel, 'Head component _head.arrow on 2 ends');
  // Each master docks its own head: Light's is 80 wide and 80 tall, Bold's 120 wide and 100 tall.
  const expected = {
    'm-light': [[[60, 500], [140, 500], [100, 580]], [[140, 100], [60, 100], [100, 20]]],
    'm-bold': [[[40, 500], [160, 500], [100, 600]], [[160, 100], [40, 100], [100, 0]]],
  };
  for (const [mid, [top, bottom]] of Object.entries(expected)) {
    const placed = heads(s, mid);
    assert.equal(placed.length, 2);
    // At the top end the path arrives going up: the head is not turned, its tip above the end.
    assert.ok(has(placed, top), `${mid}: ${JSON.stringify(placed)}`);
    // At the bottom end the path leaves going up, so the head turns round and points down.
    assert.ok(has(placed, bottom), `${mid}: ${JSON.stringify(placed)}`);
  }
  assert.equal(live(s).layer.paths.find((p) => p.id === 'p1').closed, false, 'the shaft stays an open path');
  // Stored by glyph id, reported by name; the head glyph is never exported.
  const t = s.font.glyphs.arrow.layers['m-light'].treatments[0];
  assert.equal(t.params.source, s.font.glyphs['_head.arrow'].id ?? '_head.arrow');
  assert.equal(live(s).applied[0].source, '_head.arrow');
  assert.ok(skipExportGlyphs(s.font).has('_head.arrow'));
});

test('a head follows a curved end and redraws when the head glyph changes', async () => {
  const s = session();
  await s.tools.apply('headComponent', ['arrow/Light/p4/n8'], { source: '_head.arrow' });
  // p4 arrives at (500, 400) going right, so the head turns a quarter clockwise: its tip lies 80 to the right.
  assert.deepEqual(heads(s, 'm-light')[0], [[500, 440], [500, 360], [580, 400]]);
  const tipId = s.font.glyphs['_head.arrow'].layers['m-light'].paths[0].points[2].id;
  await s.tools.edit([{ op: 'moveNodes', args: { ids: [tipId], dx: 0, dy: 20 } }], { glyph: '_head.arrow', allMasters: true, why: 'A longer head' });
  assert.deepEqual(heads(s, 'm-light')[0][2], [600, 400], 'the longer head redraws on the host');
});

test('a head made incompatible between masters after placing is skipped in every master, with the reason', async () => {
  const s = session();
  await s.tools.apply('headComponent', ['arrow/Light/p1/n3'], { source: '_head.arrow' });
  assert.equal(heads(s, 'm-light').length, 1);
  const seg = s.font.glyphs['_head.arrow'].layers['m-bold'].paths[0].points[1].id;
  await s.tools.edit([{ op: 'insertNode', args: { segment: seg } }], { glyph: '_head.arrow', master: 'm-bold', allMasters: false, why: 'An extra node in Bold only' });
  assert.equal(s.font.glyphs['_head.arrow'].layers['m-light'].paths[0].points.length, 3, 'Light keeps its three nodes');
  assert.equal(s.font.glyphs['_head.arrow'].layers['m-bold'].paths[0].points.length, 4);
  for (const mid of ['m-light', 'm-bold']) {
    assert.deepEqual(heads(s, mid), [], mid);
    assert.match(live(s, mid).skipped.map((k) => k.reason).join(' '), /differ between masters/);
  }
});

test('a head is refused, with the reason, where it cannot go', async () => {
  const s = session();
  await assert.rejects(s.tools.apply('headComponent', ['arrow/Light/p1/n3'], { source: '_head.bare' }), /needs the anchors origin and direction/);
  await assert.rejects(s.tools.apply('headComponent', ['arrow/Light/p1/n3'], { source: '_head.none' }), /no glyph _head.none/);
  // An end only: p9's middle node is skipped with its reason, and its end still gets a head.
  const ids = s.font.glyphs.arrow.layers['m-light'].paths[2].points.map((q) => q.id);
  const r = await s.tools.apply('headComponent', [`arrow/Light/p9/${ids[1]}`, `arrow/Light/p9/${ids[2]}`], { source: '_head.arrow' });
  assert.equal(r.ends, 1);
  assert.match(r.skipped.map((k) => k.reason).join(' '), /inside its open path, not at an end/);
});

test('baking a head is reviewed first and leaves ordinary closed paths that no longer follow the head', async () => {
  const s = session();
  await s.tools.apply('headComponent', ['arrow/Light/p1/n3'], { source: '_head.arrow' });
  const tid = s.font.glyphs.arrow.layers['m-light'].treatments[0].id;
  const b = s.tools.edit([{ op: 'bakeTreatments', args: { ids: [tid] } }], { glyph: 'arrow', allMasters: true, why: 'Bake the head' });
  assert.match(b.reason, /corner or head component detaches it/);
  s.tools.commit(b.proposal);
  for (const [mid, head] of [['m-light', [[60, 500], [140, 500], [100, 580]]], ['m-bold', [[40, 500], [160, 500], [100, 600]]]]) {
    const layer = s.font.glyphs.arrow.layers[mid];
    assert.equal(layer.treatments, undefined);
    assert.deepEqual(layer.paths.filter((p) => p.closed).map((p) => p.points.map((q) => [Math.round(q.x), Math.round(q.y)])), [head]);
  }
  const tipId = s.font.glyphs['_head.arrow'].layers['m-light'].paths[0].points[2].id;
  await s.tools.edit([{ op: 'moveNodes', args: { ids: [tipId], dx: 0, dy: 20 } }], { glyph: '_head.arrow', allMasters: true, why: 'A longer head' });
  assert.deepEqual(heads(s, 'm-light')[0][2], [100, 580], 'the baked head stays as it was');
});

test('export draws the head in; reopening keeps the link to the head glyph', async () => {
  const s = session();
  await s.tools.apply('headComponent', ['arrow/Light/p1/n3'], { source: '_head.arrow' });
  const skipped = [];
  const drawn = treatedLayer(s.font, s.font.glyphs.arrow.layers['m-bold'], 'm-bold', skipped);
  assert.deepEqual(skipped, []);
  assert.deepEqual(drawn.paths.filter((p) => p.closed).map((p) => p.points.map((q) => [Math.round(q.x), Math.round(q.y)])), [[[40, 500], [160, 500], [100, 600]]], 'the export layer carries Bold\'s head');
  const { compileFonts } = await import('../src/export/compile.js');
  const otf = await compileFonts(s.font, { format: 'otf' });
  assert.deepEqual(otf.failed, []);
  assert.equal(otf.fonts.length, 2);
  const fs = createMemoryFS();
  await saveProject(fs, s.font);
  const { font } = await loadProject(fs);
  const s2 = createSession({ font, glyph: 'arrow' });
  assert.ok(has(heads(s2, 'm-bold'), [[40, 500], [160, 500], [100, 600]]), JSON.stringify(heads(s2, 'm-bold')));
  assert.deepEqual([...skipExportGlyphs(font)], ['_head.arrow']);
});
