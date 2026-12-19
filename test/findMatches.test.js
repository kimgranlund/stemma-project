// The Find pane's match rows (src/ui/findMatches.js): what a find's rows say after the font has changed since (#576).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { makeLayer, segIdFor } from '../src/core/model.js';
import { runCommand } from '../src/agent/cli.js';
import { createMatchRows } from '../src/ui/findMatches.js';

const SHARP = 'all / all >> corner[sharp]';
/** A session, a find in it and the find's rows; read lists the glyphs the rows read again. */
async function found(selector, { font = createSampleFont(), glyph = 'n', name, setup = (/** @type {any} */ _t) => {} } = {}) {
  const t = createSession({ font, glyph });
  await setup(t);
  const { handle } = await t.tools.find(selector, { name });
  const matches = t.state.sets.matches(handle), read = [];
  const rowsFor = createMatchRows(() => t.font, { ...matches, of: (id) => { read.push(id); return matches.of(id); } });
  return { t, read, matches, handle, rows: (target = t.state.master) => rowsFor(target), edit: (op, glyph, args) => t.tools.edit([{ op, ...(glyph ? { glyph } : {}), args }], { why: op }) };
}
const says = (rows) => rows.map((r) => `${r.glyph}:${r.here.length} of ${r.count}`).join(' ');

test('match rows: one per glyph, with its matches in the layer in view', async () => {
  const { rows } = await found(SHARP);
  assert.equal(says(rows()), 'n:7 of 14 v:3 of 6');
  assert.deepEqual([...rows()[1].here].sort(), ['n4', 'n6', 'n8']);
});

test('match rows leave out a point deleted since the find, and undo brings it back', async () => {
  const { t, rows, edit } = await found(SHARP);
  await edit('deleteNodes', 'v', { ids: ['n4'] });
  assert.equal(says(rows()), 'n:7 of 14 v:2 of 4');
  assert.ok(!rows()[1].here.includes('n4'));
  t.tools.history('undo');
  assert.equal(says(rows()), 'n:7 of 14 v:3 of 6');
});

test('match rows follow a renamed glyph, and a deleted one has no row', async () => {
  const { rows, edit } = await found(SHARP);
  await edit('renameGlyph', null, { glyph: 'v', to: 'v.alt' });
  assert.equal(says(rows()), 'n:7 of 14 v.alt:3 of 6');
  await edit('deleteGlyph', null, { glyph: 'v.alt' });
  assert.equal(says(rows()), 'n:7 of 14');
});

test('match rows read again only the glyph an edit changed, and none for another master (P-005)', async () => {
  const { t, read, rows, edit } = await found(SHARP);
  rows();
  assert.equal(read.length, 2);
  await edit('moveNodes', 'v', { ids: ['n4'], dx: 0, dy: 4 });
  rows();
  assert.deepEqual(read.slice(2), [t.font.glyphs.v.id]);
  assert.equal(says(rows(t.font.masters[1].id)), 'n:7 of 14 v:3 of 6');
  assert.equal(read.length, 3);
});

test('match rows select segments, paths and components, and count ink junctions without selecting them', async () => {
  for (const selector of ['n / all >> segment', 'n / all >> path']) {
    const [r] = (await found(selector)).rows();
    assert.ok(r.here.length > 0 && r.count === 2 * r.here.length, selector);
  }
  const font = createSampleFont(), [{ id: master }] = font.masters, layer = font.glyphs.n.layers[master], path = layer.paths[0];
  font.glyphs.n.id = 'G';
  layer.components = [{ id: 'c1', base: 'v' }];
  const [node] = path.points, at = (id, ink = false) => ({ target: master, id, ink });
  const matches = { glyphIds: ['G'], current: () => true, of: () => [at('nx1x1', true), at(node.id), at('c1'), at('c2')] };
  assert.deepEqual(createMatchRows(() => font, matches)(master), [{ glyphId: 'G', glyph: 'n', count: 3, here: [node.id, 'c1'] }]);
});

test('match rows stay their find\'s when its name is given to another, and end when another font opens', async () => {
  const { t, rows, matches, edit } = await found(SHARP, { name: '$sharp' });
  await t.tools.find('n / all >> handle', { name: '$sharp' });
  await edit('moveNodes', 'v', { ids: ['n4'], dx: 0, dy: 4 });
  assert.equal(says(rows()), 'n:7 of 14 v:3 of 6');
  t.state.sets.clear(); // as opening a project does
  await t.tools.find('n / all >> handle', { name: '$sharp' });
  assert.equal(matches.current(), false);
});

/** One glyph s in Light and Bold, an open path n1 n2 n3, with an intermediate layer i1 of Light. */
function openPathFont() {
  const layer = (/** @type {string} */ m, /** @type {number} */ w) => makeLayer('s', m, w, [{ closed: false, points: [[100, 0], [100, 400], [w, 400]] }]);
  const metrics = { ascender: 750, capHeight: 700, xHeight: 500, baseline: 0, descender: -250 };
  return {
    familyName: 'Open', unitsPerEm: 1000, rev: 0, defaultMaster: 'm1',
    masters: [{ id: 'm1', name: 'Light', location: { wght: 300 }, metrics }, { id: 'm2', name: 'Bold', location: { wght: 700 }, metrics }],
    designspace: { axes: [{ id: 'axis1', tag: 'wght', name: 'Weight', minimum: 300, default: 300, maximum: 700, inner: '' }], instances: [], extra: [], extraSources: [], intermediates: [{ id: 'i1', name: '{500}', master: 'm1', location: { wght: 500 } }] },
    glyphs: { s: { name: 's', unicodes: [0x73], layers: { m1: layer('m1', 400), m2: layer('m2', 600) }, intermediates: { i1: layer('m1', 450) } } },
  };
}

test('match rows drop the segment an open path loses with its first node', async () => {
  const { t, rows, edit } = await found('s / all >> segment', { font: openPathFont(), glyph: 's' });
  const [first, second, last] = t.font.glyphs.s.layers.m1.paths[0].points.map((/** @type {{ id: string }} */ p) => p.id);
  assert.deepEqual(rows()[0].here, [segIdFor(second), segIdFor(last)]);
  await edit('deleteNodes', 's', { ids: [first] });
  assert.deepEqual(rows()[0].here, [segIdFor(last)]);
});

test('match rows found in an intermediate layer stay when its master is renamed or another is added', async () => {
  const { t, handle, rows, edit } = await found('s / @current >> node', { font: openPathFont(), glyph: 's', setup: (s) => s.canvas.setMaster('m1~i1') });
  assert.equal(says(rows('m1~i1')), 's:3 of 3');
  await edit('setMaster', null, { master: 'Light', name: 'Thin' });
  assert.equal(says(rows('m1~i1')), 's:3 of 3');
  assert.ok(t.state.sets.get(handle).ids.every((/** @type {string} */ a) => a.startsWith('s/Thin~i1/')), 'and the set prints the new name');
  await edit('addMaster', null, { name: 'Black', location: { wght: 900 } });
  assert.equal(says(rows('m1~i1')), 's:3 of 3');
});

test('match rows drop the matches of a master whose points were renumbered, and keep the other master\'s', async () => {
  const { t, rows } = await found('s / all >> node', { font: openPathFont(), glyph: 's' });
  assert.equal(says(rows('m1')), 's:3 of 6');
  const ids = t.font.glyphs.s.layers.m1.paths[0].points.map((/** @type {{ id: string }} */ p) => p.id);
  await t.tools.edit([{ op: 'renamePoints', glyph: 's', master: 'Light', scope: 'this', args: { map: { [ids[0]]: ids[1], [ids[1]]: ids[0] } } }], { why: 'Renumber' });
  await runCommand(t, 'accept'); // a renumbering always waits in Decisions
  // Every id is still in the layer, but in Light two of them now name other points.
  assert.deepEqual(t.font.glyphs.s.layers.m1.paths[0].points.map((/** @type {{ id: string }} */ p) => p.id), [ids[1], ids[0], ids[2]]);
  assert.equal(says(rows('m1')), 's:0 of 3');
  assert.equal(says(rows('m2')), 's:3 of 3');
});

test("match rows read a master whose name holds a '~'", async () => {
  const font = openPathFont();
  font.masters[0].name = 'Light~Text';
  const { rows } = await found('s / all >> node', { font, glyph: 's' });
  assert.equal(says(rows('m1')), 's:3 of 6');
});
