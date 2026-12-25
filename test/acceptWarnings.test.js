// An accept that runs its steps again, since the font changed while it waited, says what they warn of now (#1040).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { decisionReply } from '../src/ui/decisions.js';

const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });
/** @param {any} s @param {string} op @param {any} args @param {any} [opts] */
const edit = (s, op, args, opts) => s.tools.edit([{ op, args }], opts);
/** A restore of n that waits, holding only its Light layer. @param {any} s */
const partOf = (s) => {
  const { 'm-light': light } = s.font.glyphs.n.layers;
  return edit(s, 'restoreGlyphs', { glyphs: { n: { ...s.font.glyphs.n, layers: { 'm-light': { ...light, width: 600 } } } } }, { propose: true });
};

test('a warning the proposal did not show is in the accept, and one it showed is not said twice', () => {
  const s = fresh(), p = partOf(s);
  assert.equal(p.warnings.length, 1);
  assert.match(p.warnings[0], /^masterNotInSource: n has no Bold layer to restore/);
  edit(s, 'addMaster', { name: 'Medium', location: { wght: 500 }, copy: 'interpolate' });
  const r = s.tools.commit(p.proposal, { byPerson: true });
  assert.deepEqual([r.accepted, r.stale], [['n'], []]);
  assert.deepEqual(r.warnings, ['masterNotInSource: n has no Medium layer to restore; that layer is kept as it is']);
  assert.match(decisionReply({ id: p.proposal, why: 'Back', kind: 'edit', confirm: false }, 'accept', r), /applied to n\. New warnings, as it ran again on the font as it is now: masterNotInSource: n has no Medium layer/);
});

test('an accept of what the proposal showed has no warnings of its own', () => {
  const s = fresh(), p = partOf(s);
  assert.ok(!('warnings' in s.tools.commit(p.proposal, { byPerson: true })));
  const w = edit(s, 'setWidth', { width: 640 }, { propose: true, glyph: 'n' });
  edit(s, 'setWidth', { width: 555 }, { glyph: 'o' });
  assert.ok(!('warnings' in s.tools.commit(w.proposal, { byPerson: true })));
});

/** Take a node out of Bold's last path of each glyph, so its masters no longer match. @param {any} s @param {string[]} names */
function unmatch(s, ...names) {
  const glyphs = { ...s.font.glyphs };
  for (const name of names) {
    const g = glyphs[name], bold = g.layers['m-bold'], path = bold.paths.at(-1), node = path.points.filter((/** @type {any} */ x) => x.kind === 'node')[1];
    glyphs[name] = { ...g, layers: { ...g.layers, 'm-bold': { ...bold, paths: [...bold.paths.slice(0, -1), { ...path, points: path.points.filter((/** @type {any} */ x) => x !== node) }] } } };
  }
  s.state.font = { ...s.font, glyphs };
}

test('masters that no longer match in a glyph edited since are said, and only of the glyphs that land', () => {
  const s = fresh(), widen = (/** @type {string} */ glyph) => ({ op: 'setWidth', args: { width: 640 }, glyph });
  const p = s.tools.edit([widen('n'), widen('o')], { propose: true });
  assert.deepEqual(p.warnings, []);
  unmatch(s, 'n', 'o');
  const r = s.tools.commit(p.proposal, { byPerson: true, glyphs: ['o'] });
  assert.deepEqual(r.accepted, ['o']);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /^incompatible: /);
});

test('a step that warns of its glyph is heard when that glyph is run again, not for one left out', () => {
  const s = fresh(), off = (/** @type {string} */ glyph) => ({ op: 'setComponentValues', args: { id: s.font.glyphs[glyph].layers['m-light'].components[0].id, values: { Height: 200 } }, glyph });
  s.tools.edit([{ op: 'createGlyph', args: { glyph: 'part' } }, { op: 'addGlyphAxis', args: { glyph: 'part', name: 'Height', min: 0, max: 300 } }]);
  for (const glyph of ['n', 'o']) edit(s, 'addComponent', { base: 'part' }, { glyph });
  const p = s.tools.edit([off('n'), off('o')], { propose: true });
  assert.deepEqual(p.warnings, []);
  // The part's range is made smaller, and both glyphs changed, so each is run again.
  edit(s, 'setGlyphAxis', { glyph: 'part', name: 'Height', max: 100 });
  for (const glyph of ['n', 'o']) edit(s, 'setWidth', { width: 700 }, { glyph });
  const r = s.tools.commit(p.proposal, { byPerson: true, glyphs: ['n'] });
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /^outsideAxis: Height = 200 is outside part's range 0 to 100/);
});

test('of a proposal that also changes the font, the warnings of a glyph left out are not given', () => {
  const s = fresh(), off = (/** @type {string} */ glyph) => ({ op: 'setComponentValues', args: { id: s.font.glyphs[glyph].layers['m-light'].components[0].id, values: { Height: glyph === 'n' ? 200 : 250 } }, glyph });
  s.tools.edit([{ op: 'createGlyph', args: { glyph: 'part' } }, { op: 'addGlyphAxis', args: { glyph: 'part', name: 'Height', min: 0, max: 300 } }]);
  for (const glyph of ['n', 'o']) edit(s, 'addComponent', { base: 'part' }, { glyph });
  const p = s.tools.edit([{ op: 'createGlyph', args: { glyph: 'q' } }, off('n'), off('o')], { propose: true });
  edit(s, 'setGlyphAxis', { glyph: 'part', name: 'Height', max: 100 });
  const r = s.tools.commit(p.proposal, { byPerson: true, glyphs: ['q', 'n'] });
  assert.deepEqual(r.warnings.map((/** @type {string} */ w) => w.slice(0, 26)), ['outsideAxis: Height = 200 ']);
});

test('the answer to a question whose variant was picked passes the warnings on', () => {
  const s = fresh(), p = partOf(s), other = edit(s, 'setWidth', { width: 640 }, { propose: true, glyph: 'v' });
  const { question } = s.tools.ask({ question: 'Which?', variants: [p.proposal, other.proposal] });
  edit(s, 'addMaster', { name: 'Medium', location: { wght: 500 }, copy: 'interpolate' });
  assert.deepEqual(s.tools.answer(question, { choice: 1 }).warnings, ['masterNotInSource: n has no Medium layer to restore; that layer is kept as it is']);
});

test('masters that do not match halfway through the steps and do at the end are not warned of', () => {
  const s = fresh(), all = { propose: true, glyph: 'n', allMasters: false };
  const path = s.font.glyphs.n.layers['m-light'].paths[0], p = s.tools.edit([{ op: 'deletePath', args: { path: path.id }, master: 'm-light' }, { op: 'deletePath', args: { path: s.font.glyphs.n.layers['m-bold'].paths[0].id }, master: 'm-bold' }], all);
  edit(s, 'setWidth', { width: 700 }, { glyph: 'n' });
  const r = s.tools.commit(p.proposal, { byPerson: true });
  assert.deepEqual([r.accepted, r.warnings], [['n'], undefined]);
});
