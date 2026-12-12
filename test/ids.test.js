// Stable glyph ids: references made before a rename still point at the same glyph after it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { ensureGlyphIds, glyphIdOf, glyphNameOf, ulid } from '../src/core/ids.js';

const session = () => createSession({ font: createSampleFont(), glyph: 'n' });
const rename = (t, name, to) => t.edit([{ op: 'renameGlyph', args: { name, to } }], { why: `Rename ${name}` });

test('ulid: 26 Crockford characters, sorted by time', () => {
  const a = ulid(1000), b = ulid(2000);
  assert.match(a, /^[0-9A-HJKMNP-TV-Z]{26}$/);
  assert.ok(a.slice(0, 10) < b.slice(0, 10));
});

test('ensureGlyphIds gives each glyph an id once, in place', () => {
  const font = createSampleFont();
  const n = font.glyphs.n;
  assert.equal(ensureGlyphIds(font), Object.keys(font.glyphs).length);
  assert.equal(font.glyphs.n, n, 'the glyph record keeps its identity');
  const id = n.id;
  assert.equal(ensureGlyphIds(font), 0);
  assert.equal(font.glyphs.n.id, id);
  assert.equal(glyphIdOf(font, 'n'), id);
  assert.equal(glyphNameOf(font, id), 'n');
  assert.equal(glyphNameOf(font, 'nope'), null);
});

test('a session gives every glyph an id, and a rename keeps it', () => {
  const s = session();
  const id = s.font.glyphs.n.id;
  assert.ok(id);
  rename(s.tools, 'n', 'n.alt');
  assert.equal(s.font.glyphs['n.alt'].id, id);
  assert.equal(glyphNameOf(s.font, id), 'n.alt');
});

test('a glyph an edit creates gets an id, and keeps it through undo and redo', () => {
  const s = session();
  s.tools.edit([{ op: 'createGlyph', args: { char: 'K' } }], { why: 'New K' });
  const id = s.font.glyphs.K.id;
  assert.ok(id);
  s.tools.history('undo');
  assert.equal(s.font.glyphs.K, undefined);
  s.tools.history('redo');
  assert.equal(s.font.glyphs.K.id, id);
});

test('a result set made before a rename prints the new name and still inspects and measures', async () => {
  const s = session();
  const t = s.tools;
  const f = await t.find('n / all >> corner[concave]', { name: '$k' });
  assert.ok(f.count > 0);
  rename(t, 'n', 'n.alt');
  const set = s.state.sets.get('$k');
  assert.equal(set.ids.length, f.count);
  assert.ok(set.ids.every((a) => a.startsWith('n.alt/')), set.ids[0]);
  const ins = t.inspect('$k');
  assert.equal(ins.count, f.count);
  assert.ok(ins.items[0].address.startsWith('n.alt/'));
  const m = t.measure('turnAngle', '$k');
  assert.equal(m.glyph, 'n.alt');
});

test('the canvas highlight and the referents follow a rename', async () => {
  const s = session();
  const t = s.tools;
  await t.find('n / Light >> corner[concave]');
  rename(t, 'n', 'n.alt');
  assert.ok(s.state.highlight.length > 0);
  assert.ok(s.state.highlight.every((a) => a.startsWith('n.alt/')));
  assert.deepEqual(t.context().referents.these.glyphs, ['n.alt']);
});

test('a set drops matches whose glyph was deleted, and says how many', async () => {
  const s = session();
  const t = s.tools;
  const f = await t.find('n,o / Light >> node', { name: '$all' });
  const inO = s.state.sets.get('$all').ids.filter((a) => a.startsWith('o/')).length;
  t.edit([{ op: 'deleteGlyph', args: { name: 'o' } }], { why: 'Delete o' });
  const set = s.state.sets.get('$all');
  assert.equal(set.ids.length, f.count - inO);
  assert.equal(set.missing, inO);
});

test('an open proposal follows its glyph through a rename and commits to the new name', () => {
  const s = session();
  const t = s.tools;
  const before = s.font.glyphs.n.layers[s.font.masters[0].id].paths[0].points.find((p) => p.id === 'n2').x;
  const p = t.edit([{ op: 'moveNodes', args: { ids: ['n2'], dx: 10, dy: 0 } }], { why: 'Nudge n2', glyph: 'n', propose: true });
  rename(t, 'n', 'n.alt');
  const c = t.commit(p.proposal);
  assert.deepEqual(c.accepted, ['n.alt']);
  assert.deepEqual(c.stale, []);
  assert.equal(s.font.glyphs.n, undefined, 'the old name is not brought back');
  const x = s.font.glyphs['n.alt'].layers[s.font.masters[0].id].paths[0].points.find((q) => q.id === 'n2').x;
  assert.equal(x, before + 10);
});
