// The Find pane's match rows (src/ui/findMatches.js): what a find's rows say after the font has changed since (#576).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { createMatchRows } from '../src/ui/findMatches.js';

const SHARP = 'all / all >> corner[sharp]';
/** A session, a find in it and the find's rows; read counts the glyphs the rows read again. */
async function found(selector, font = createSampleFont()) {
  const t = createSession({ font, glyph: 'n' });
  const { handle } = await t.tools.find(selector);
  const sets = t.state.sets, read = [];
  const rowsFor = createMatchRows({ fontOf: () => t.font, handle, sets: { glyphIds: (h) => sets.glyphIds(h), idsOfGlyph: (h, id) => { read.push(id); return sets.idsOfGlyph(h, id); } } });
  return { t, read, rows: (target = t.state.master) => rowsFor(target), edit: (op, glyph, args) => t.tools.edit([{ op, ...(glyph ? { glyph } : {}), args }], { why: op }) };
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
  const font = createSampleFont(), [{ id: master, name }] = font.masters, layer = font.glyphs.n.layers[master], path = layer.paths[0];
  font.glyphs.n.id = 'G';
  layer.components = [{ id: 'c1', base: 'v' }];
  const sets = { glyphIds: () => ['G'], idsOfGlyph: () => [`n/${name}/ink/nx1x1`, `n/${name}/${path.id}/${path.points[0].id}`, `n/${name}/c1`, `n/${name}/c2`] };
  assert.deepEqual(createMatchRows({ fontOf: () => font, sets, handle: '$c1' })(master), [{ glyphId: 'G', glyph: 'n', count: 3, here: [path.points[0].id, 'c1'] }]);
});
