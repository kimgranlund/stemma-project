// Anchored composites: recipes classified before building, and marks bound to
// anchors that follow a moved anchor live (src/agent/recipes.js,
// src/core/bindings.js). Issue #81, with its fixture: U top (300,700),
// dieresiscomb _top (100,0) and top (100,120), acutecomb _top (40,0).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/files.js';
import { componentPaths } from '../src/core/model.js';
import { liveGlyphs } from '../src/core/bindings.js';
import { runCommand } from '../src/agent/cli.js';

const L = 'm-light', B = 'm-bold';
const comps = (s, g, mid = L) => s.font.glyphs[g].layers[mid].components.map((c) => [c.base, c.transform[4], c.transform[5]]);
const anchorId = (s, g, name) => s.font.glyphs[g].layers[L].anchors.find((a) => a.name === name).id;

function fixture() {
  const c = setup();
  const s = c.session;
  s.tools.edit([
    { op: 'createGlyph', args: { char: 'U' } },
    { op: 'addRectangle', args: { x: 60, y: 0, width: 480, height: 700 } },
    { op: 'addAnchor', args: { name: 'top', x: 300, y: 700 } },
    { op: 'addAnchor', args: { name: 'bottom', x: { Light: 287, Bold: 291 }, y: -5 } },
    { op: 'createGlyph', args: { glyph: 'dieresiscomb', unicodes: ['U+0308'], category: 'Mark', width: 0 } },
    { op: 'addRectangle', args: { x: 40, y: 40, width: 40, height: 40 } },
    { op: 'addRectangle', args: { x: 120, y: 40, width: 40, height: 40 } },
    { op: 'addAnchor', args: { name: '_top', x: 100, y: 0 } },
    { op: 'addAnchor', args: { name: 'top', x: 100, y: 120 } },
    { op: 'createGlyph', args: { glyph: 'acutecomb', unicodes: ['U+0301'], category: 'Mark', width: 0 } },
    { op: 'addRectangle', args: { x: 20, y: 20, width: 40, height: 80 } },
    { op: 'addAnchor', args: { name: '_top', x: 40, y: 0 } },
    { op: 'createGlyph', args: { glyph: 'ringcomb', unicodes: ['U+030A'], category: 'Mark', width: 0 } },
  ], { why: 'Fixture' });
  return c;
}

const RECIPES = ['U+dieresiscomb=Udieresis', 'U+dieresiscomb+acutecomb=Udieresisacute', 'U+ringcomb=Uring'];

test('the plan classifies ready, empty, missing, cycle, custom and dotless recipes before anything is built', async () => {
  const { session: s } = fixture();
  const font = s.font;
  const r = s.tools.recipes([...RECIPES, 'U+gravecomb=Ugrave', 'Udieresis+U=U', 'i+acutecomb=iacute', 'n+acutecomb=n.x']);
  const by = Object.fromEntries(r.recipes.map((p) => [p.target, p.status]));
  assert.deepEqual(by, { Udieresis: 'ready', Udieresisacute: 'ready', Uring: 'empty', Ugrave: 'missing', U: 'cycle', iacute: 'missing', 'n.x': 'missingAnchor' });
  assert.equal(s.font, font, 'planning changes nothing');
  assert.deepEqual(r.recipes[1].ingredients, [{ glyph: 'U' }, { glyph: 'dieresiscomb', anchor: 'top' }, { glyph: 'acutecomb', anchor: 'top' }]);
  // Custom artwork is kept unless replace is asked for.
  s.tools.edit([{ op: 'createGlyph', args: { glyph: 'Udieresis' } }, { op: 'addRectangle', args: { x: 0, y: 0, width: 10, height: 10 } }], { why: 'Own drawing' });
  assert.equal(s.tools.recipes(['U+dieresiscomb=Udieresis']).recipes[0].status, 'custom');
  assert.equal(s.tools.recipes(['U+dieresiscomb=Udieresis'], { replace: true }).recipes[0].status, 'ready');
  // All of that artwork goes, what Bold alone has too, and what was attached to it.
  s.tools.edit([{ op: 'addRectangle', glyph: 'Udieresis', args: { x: 50, y: 0, width: 10, height: 10 }, master: 'Bold', allMasters: false }], { why: 'Bold only' });
  const node = s.font.glyphs.Udieresis.layers[B].paths[1].points[0].id;
  s.tools.edit([{ op: 'attachTreatment', glyph: 'Udieresis', args: { type: 'roundCorner', target: { node }, params: { radius: 2 } }, master: 'Bold', allMasters: false }], { why: 'Round' });
  const twice = s.tools.recipes(['U+dieresiscomb=Udieresis', 'U+ringcomb+dieresiscomb=Udieresis', 'U+dieresiscomb=Udieresis'], { replace: true }).recipes;
  assert.deepEqual([twice[0].status, 'detaches' in twice[0]], ['duplicate', false], 'one that is not built takes nothing off');
  const built = s.tools.recipes(['U+dieresiscomb=Udieresis'], { replace: true, build: true });
  assert.deepEqual([built.recipes[0].detaches, built.built, built.warnings], [['t1'], ['Udieresis'], []]);
  const shape = () => [L, B].map((m) => { const l = s.font.glyphs.Udieresis.layers[m]; return [l.components?.length ?? 0, l.paths.length, l.treatments?.length ?? 0]; });
  assert.deepEqual(shape(), [[2, 0, 0], [2, 0, 0]]);
  await runCommand(s, 'undo');
  assert.deepEqual(shape(), [[0, 1, 0], [0, 2, 1]], 'undo');
});

test('a drawing on an intermediate layer alone is the glyph\'s own, and is replaced only when asked', () => {
  const { session: s } = fixture();
  s.tools.edit([{ op: 'createGlyph', args: { glyph: 'Udieresis' } }, { op: 'addIntermediate', args: { glyph: 'Udieresis', master: 'Light', location: { wght: 500 }, copy: 'master' } }], { why: 'Empty' });
  assert.equal(s.tools.recipes(['U+dieresiscomb=Udieresis']).recipes[0].status, 'ready');
  s.tools.edit([{ op: 'addRectangle', glyph: 'Udieresis', args: { x: 0, y: 0, width: 10, height: 10 }, master: 'Light~i1', allMasters: false }], { why: 'Own drawing' });
  assert.equal(s.tools.recipes(['U+dieresiscomb=Udieresis']).recipes[0].status, 'custom');
  // The same under masters that are the composite already.
  s.tools.recipes(['U+dieresiscomb=Udieresis'], { replace: true, build: true });
  assert.equal(s.tools.recipes(['U+dieresiscomb=Udieresis']).recipes[0].status, 'ready');
  s.tools.edit([{ op: 'addRectangle', glyph: 'Udieresis', args: { x: 0, y: 0, width: 10, height: 10 }, master: 'Light~i1', allMasters: false }], { why: 'Own drawing' });
  assert.equal(s.tools.recipes(['U+dieresiscomb=Udieresis']).recipes[0].status, 'custom');
});

test('a dotless base is required under a top mark', () => {
  const { session: s } = fixture();
  s.tools.edit([{ op: 'createGlyph', args: { char: 'i' } }, { op: 'addRectangle', args: { x: 60, y: 0, width: 80, height: 500 } }, { op: 'addAnchor', args: { name: 'top', x: 100, y: 500 } }], { why: 'i' });
  assert.equal(s.tools.recipes(['i+acutecomb=iacute']).recipes[0].status, 'dotless');
});

test('built stacks sit on the anchors; raising the outgoing dieresis anchor moves only the acute', () => {
  const { session: s } = fixture();
  const r = s.tools.recipes(RECIPES, { build: true });
  assert.deepEqual(r.built, ['Udieresis', 'Udieresisacute']);
  assert.equal(r.blocked, 1);
  assert.equal(s.font.glyphs.Uring, undefined, 'a blocked recipe is never built');
  assert.equal(s.tools.history().undo.length, 2, 'one undo step for the build');
  assert.deepEqual(comps(s, 'Udieresis'), [['U', 0, 0], ['dieresiscomb', 200, 700]]);
  assert.deepEqual(comps(s, 'Udieresisacute'), [['U', 0, 0], ['dieresiscomb', 200, 700], ['acutecomb', 260, 820]]);
  assert.deepEqual(s.font.glyphs.Udieresis.unicodes, [0xdc]);

  s.tools.edit([{ op: 'moveAnchor', glyph: 'dieresiscomb', master: 'Light', args: { id: anchorId(s, 'dieresiscomb', 'top'), dx: 12, dy: 0 } }], { why: 'Nudge top' });
  assert.deepEqual(comps(s, 'Udieresisacute'), [['U', 0, 0], ['dieresiscomb', 200, 700], ['acutecomb', 272, 820]]);
  assert.deepEqual(comps(s, 'Udieresis'), [['U', 0, 0], ['dieresiscomb', 200, 700]]);
  assert.deepEqual(comps(s, 'Udieresisacute', B), [['U', 0, 0], ['dieresiscomb', 200, 700], ['acutecomb', 260, 820]], 'Bold keeps its own');
  assert.equal(s.font.glyphs.U.layers[L].anchors.find((a) => a.name === 'bottom').x, 287, 'the custom bottom anchor is untouched');
  assert.equal(s.tools.history().undo.at(-1), 'Nudge top', 'the stacks moved in the same undo step');

  // Undo puts the acute back.
  s.tools.history('undo');
  assert.deepEqual(comps(s, 'Udieresisacute').at(-1), ['acutecomb', 260, 820]);
});

test('the base\'s advance flows to every bound host', () => {
  const { session: s } = fixture();
  s.tools.recipes(RECIPES, { build: true });
  s.tools.edit([{ op: 'setWidth', glyph: 'U', master: 'Light', args: { width: 640 } }], { why: 'Wider U' });
  assert.equal(s.font.glyphs.Udieresis.layers[L].width, 640);
  assert.equal(s.font.glyphs.Udieresisacute.layers[L].width, 640);
  // Moving U's top moves both stacks.
  s.tools.edit([{ op: 'moveAnchor', glyph: 'U', master: 'Light', args: { id: anchorId(s, 'U', 'top'), dx: 20, dy: 0 } }], { why: 'Top right' });
  assert.deepEqual(comps(s, 'Udieresis').at(-1), ['dieresiscomb', 220, 700]);
  assert.deepEqual(comps(s, 'Udieresisacute').at(-1), ['acutecomb', 280, 820]);
});

test('a manual placement keeps its offset while its source shape still changes it', () => {
  const { session: s } = fixture();
  s.tools.recipes(RECIPES, { build: true });
  const acute = s.font.glyphs.Udieresisacute.layers[L].components[2];
  assert.throws(() => s.tools.edit([{ op: 'moveComponent', glyph: 'Udieresisacute', args: { id: acute.id, dx: 5 } }]), /follows the top anchor/);
  s.tools.edit([{ op: 'setComponentBinding', glyph: 'Udieresisacute', args: { id: acute.id, mode: 'manual' } }], { why: 'Pin acute' });
  s.tools.edit([{ op: 'moveAnchor', glyph: 'dieresiscomb', master: 'Light', args: { id: anchorId(s, 'dieresiscomb', 'top'), dx: 12, dy: 0 } }], { why: 'Nudge top' });
  assert.deepEqual(comps(s, 'Udieresisacute').at(-1), ['acutecomb', 260, 820], 'frozen');
  assert.equal(s.font.glyphs.Udieresisacute.layers[L].components[2].bind.mode, 'manual');
  // It is still a reference: drawing in acutecomb changes the composite's ink.
  const ink = () => componentPaths(s.font.glyphs.Udieresisacute.layers[L], s.font).length;
  const n = ink();
  s.tools.edit([{ op: 'addRectangle', glyph: 'acutecomb', args: { x: 100, y: 100, width: 10, height: 10 } }], { why: 'More acute' });
  assert.equal(ink(), n + 1);
  // Back to live: it catches up.
  s.tools.edit([{ op: 'setComponentBinding', glyph: 'Udieresisacute', args: { id: acute.id, mode: 'live' } }], { why: 'Unpin' });
  assert.deepEqual(comps(s, 'Udieresisacute').at(-1), ['acutecomb', 272, 820]);
});

test('without the dieresis top, the acute falls to the next anchor down the stack; with no _top it stays, with a warning', () => {
  const { session: s } = fixture();
  s.tools.recipes(RECIPES, { build: true });
  s.tools.edit([{ op: 'deleteAnchor', glyph: 'dieresiscomb', args: { id: anchorId(s, 'dieresiscomb', 'top') } }], { why: 'Drop top' });
  assert.deepEqual(comps(s, 'Udieresisacute').at(-1), ['acutecomb', 260, 700], 'on U\'s top, the nearest earlier top');
  const r = s.tools.edit([{ op: 'deleteAnchor', glyph: 'acutecomb', args: { id: anchorId(s, 'acutecomb', '_top') } }], { why: 'Drop _top' });
  assert.deepEqual(comps(s, 'Udieresisacute').at(-1), ['acutecomb', 260, 700]);
  assert.ok(JSON.stringify(r.warnings).includes('no _top anchor'), JSON.stringify(r.warnings));
});

test('old placements without a binding are never moved by anchors', () => {
  const { session: s } = fixture();
  s.tools.edit([{ op: 'createGlyph', args: { glyph: 'Uold' } }, { op: 'addComponent', args: { base: 'U', useWidth: true } }, { op: 'addComponent', args: { base: 'dieresiscomb', x: 150, y: 650 } }], { why: 'Old' });
  s.tools.recipes(RECIPES, { build: true });
  s.tools.edit([{ op: 'moveAnchor', glyph: 'U', master: 'Light', args: { id: anchorId(s, 'U', 'top'), dx: 20, dy: 0 } }], { why: 'Top right' });
  assert.deepEqual(comps(s, 'Uold'), [['U', 0, 0], ['dieresiscomb', 150, 650]]);
});

test('binding modes and resolved offsets survive save and reopen; a rejected build leaves the font as it was', async () => {
  const c = fixture();
  c.session.tools.recipes(RECIPES, { build: true });
  const acute = c.session.font.glyphs.Udieresisacute.layers[L].components[2];
  c.session.tools.edit([{ op: 'setComponentBinding', glyph: 'Udieresisacute', args: { id: acute.id, mode: 'manual' } }], { why: 'Pin acute' });
  await c.run('save');
  const d = setup({ rootFS: c.rootFS });
  await d.run(`open ${(await d.run('projects'))[0].id}`);
  assert.deepEqual(d.session.font.glyphs.Udieresisacute.layers[L].components, c.session.font.glyphs.Udieresisacute.layers[L].components);
  assert.deepEqual(d.session.font.glyphs.Udieresisacute.layers[L].components.map((x) => x.bind?.mode), ['live', 'live', 'manual']);
  // Still live after the reopen.
  d.session.tools.edit([{ op: 'moveAnchor', glyph: 'U', master: 'Light', args: { id: anchorId(d.session, 'U', 'top'), dx: 0, dy: 10 } }], { why: 'Up' });
  assert.deepEqual(comps(d.session, 'Udieresis').at(-1), ['dieresiscomb', 200, 710]);

  const e = fixture();
  const font = e.session.font;
  const p = e.session.tools.recipes(RECIPES, { build: true, propose: true });
  e.session.tools.commit(p.proposal, { reject: true });
  assert.equal(e.session.font, font);
});

test('the follows-anchor flag is cached per font and carried across edits, so it drops when the last live placement goes', () => {
  const { session: s } = fixture();
  assert.equal(liveGlyphs(s.font).size, 0);
  s.tools.recipes(RECIPES, { build: true });
  assert.deepEqual([...liveGlyphs(s.font)].sort(), ['Udieresis', 'Udieresisacute']);
  assert.equal(liveGlyphs(s.font), liveGlyphs(s.font), 'the same set for the same font');
  const ids = s.font.glyphs.Udieresis.layers[L].components.map((c) => c.id);
  s.tools.edit(ids.map((id) => ({ op: 'setComponentBinding', glyph: 'Udieresis', args: { id, mode: 'manual' } })), { why: 'Freeze' });
  assert.deepEqual([...liveGlyphs(s.font)], ['Udieresisacute']);
  s.tools.edit([{ op: 'deleteGlyph', args: { glyph: 'Udieresisacute' } }], { why: 'Drop' });
  assert.equal(liveGlyphs(s.font).size, 0);
  // With nothing live, a moved anchor changes only its own glyph.
  const before = s.font.glyphs.Udieresis;
  s.tools.edit([{ op: 'moveAnchor', glyph: 'U', master: 'Light', args: { id: anchorId(s, 'U', 'top'), dx: 20, dy: 0 } }], { why: 'Top right' });
  assert.equal(s.font.glyphs.Udieresis, before);
});

test('two lines that build the same glyph are both blocked, and a build builds only the rest', () => {
  const { session: s } = fixture();
  const r = s.tools.recipes(['U+dieresiscomb=Q', 'U+acutecomb=Q', 'U+dieresiscomb=Udieresis'], { build: true });
  assert.deepEqual(r.recipes.map((p) => p.status), ['duplicate', 'duplicate', 'ready']);
  assert.deepEqual(r.built, ['Udieresis']);
  assert.equal(s.font.glyphs.Q, undefined);
});

/** The fixture's font with both stacks built and an intermediate layer in U: one font, so two sessions on it can be compared, ids and all. */
const built = (() => {
  const { session: s } = fixture();
  s.tools.edit([{ op: 'addIntermediate', args: { glyph: 'U', master: 'Light', location: { wght: 500 } } }], { why: 'Brace' });
  s.tools.recipes(RECIPES, { build: true });
  return s.font;
})();
/** A session on it with a glyph in view. half: the dieresis attaches half a unit off the grid. */
function stacks(glyph = 'U', { half = false } = {}) {
  const s = setup().session, font = structuredClone(built);
  if (half) font.glyphs.dieresiscomb.layers[L].anchors.find((a) => a.name === '_top').x = 100.5;
  s.loadFont(font);
  s.canvas.setGlyph(glyph);
  return s;
}
const drawn = (s) => JSON.stringify(s.font.glyphs);
const idIn = (s, name) => s.layer.anchors.find((a) => a.name === name).id;

test('a gesture leaves the font as the same edit does, with the glyphs that follow in its one undo step (issue #970)', () => {
  const move = (name, dx, dy) => (s) => [{ op: 'moveAnchor', args: { id: idIn(s, name), dx, dy } }];
  const both = ['Udieresis', 'Udieresisacute'];
  /** @type {[string, string, (s: any) => any[], string[], { all?: boolean, master?: string, half?: boolean }?][]} */
  const cases = [
    ['a drag', 'U', move('top', 20, 30), both],
    ['a drag off the grid', 'U', move('top', 10.8, 0.4), both, { half: true }],
    ['a drag in all masters', 'U', move('top', 20, 30), both, { all: true }],
    ['a drag in Bold', 'U', move('top', 20, 30), both, { master: B }],
    ['a drag in an intermediate layer', 'U', move('top', 20, 30), [], { master: `${L}~i1` }],
    ['a drag in an intermediate layer, all masters', 'U', move('top', 20, 30), both, { all: true, master: `${L}~i1` }],
    ['an accent on an accent', 'dieresiscomb', move('top', 12, 5), ['Udieresisacute']],
    ['the anchor the mark attaches by', 'dieresiscomb', move('_top', 12, 5), both],
    ['an anchor nothing follows', 'U', move('bottom', 12, 5), []],
    ['a width', 'U', () => [{ op: 'setWidth', args: { width: 640 } }], both],
    ['an anchor deleted', 'dieresiscomb', (s) => [{ op: 'deleteAnchor', args: { id: idIn(s, 'top') } }], ['Udieresisacute']],
    ['an anchor renamed', 'dieresiscomb', (s) => [{ op: 'renameAnchor', args: { id: idIn(s, 'top'), name: 'above' } }], ['Udieresisacute']],
  ];
  for (const [what, glyph, stepsFor, follow, { all = false, master = L, half = false } = {}] of cases) {
    const [gesture, edit] = [stacks(glyph, { half }), stacks(glyph, { half })];
    for (const s of [gesture, edit]) { s.canvas.setMaster(master); s.canvas.setAllMasters(all); }
    const before = drawn(gesture), steps = stepsFor(gesture);
    gesture.canvas.commitSteps(steps, 'Move');
    edit.tools.edit(steps, { why: 'Move', ...(all ? { allMasters: true } : {}) });
    const after = drawn(gesture);
    assert.notEqual(after, before, what);
    assert.equal(after, drawn(edit), `${what}: as edit has it`);
    const step = (s) => Object.keys(s.state.undoStack.at(-1).glyphs).sort();
    assert.deepEqual(step(gesture), [glyph, ...follow].sort(), what);
    assert.deepEqual(step(gesture), step(edit), `${what}: the step names what edit's does`);
    assert.equal(gesture.state.undoStack.length, 1, what);
    gesture.tools.history('undo');
    assert.equal(drawn(gesture), before, `${what}: one undo`);
    gesture.tools.history('redo');
    assert.equal(drawn(gesture), after, `${what}: redo`);
  }
});

test('a gesture says once that a placement can no longer follow, not at every one after it (issue #970)', () => {
  const s = stacks('acutecomb');
  const { warnings } = s.canvas.commitSteps([{ op: 'deleteAnchor', args: { id: idIn(s, '_top') } }], 'Delete anchor');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].message, /^Udieresisacute c\d+: acutecomb has no _top anchor; it stays where it is$/);
  s.canvas.setGlyph('U');
  const move = [{ op: 'moveAnchor', args: { id: idIn(s, 'top'), dx: 5, dy: 0 } }];
  assert.deepEqual(s.canvas.commitSteps(move, 'Move anchor').warnings, []);
  assert.match(JSON.stringify(s.tools.edit(move, { why: 'Move' }).warnings), /no _top anchor/);
  // A second one is said, though the first still stands.
  s.canvas.setGlyph('dieresiscomb');
  const more = s.canvas.commitSteps([{ op: 'deleteAnchor', args: { id: idIn(s, '_top') } }], 'Delete anchor').warnings;
  assert.deepEqual(more.map((w) => w.message.split(' ')[0]).sort(), ['Udieresis', 'Udieresisacute']);
  assert.ok(more.every((w) => /dieresiscomb has no _top/.test(w.message)), JSON.stringify(more));
});

test('a gesture stays on the glyph in view: a step that names another is run there, a font operation is refused (issue #970)', async () => {
  const s = stacks(), id = idIn(s, 'top');
  s.canvas.commitSteps([{ op: 'moveAnchor', glyph: 'dieresiscomb', args: { id, dx: 20, dy: 0 } }], 'Move anchor');
  assert.equal(s.layer.anchors.find((a) => a.id === id).x, 320);
  const font = s.font;
  await assert.rejects(runCommand(s, 'gesture [{"op":"deleteGlyph","args":{"glyph":"n"}}] -- Drop'), /deleteGlyph works on the font/);
  assert.equal(s.font, font);
});

test('a script line of a gesture moves the accents again on replay (issue #970)', async () => {
  const s = stacks(), t = stacks();
  s.canvas.commitSteps([{ op: 'moveAnchor', args: { id: idIn(s, 'top'), dx: 20, dy: 30 } }], 'Move anchor');
  const line = s.scriptText().split('\n').find((x) => x.startsWith('gesture '));
  await runCommand(t, line, { record: false });
  assert.equal(drawn(t), drawn(s));
  assert.deepEqual(comps(t, 'Udieresisacute').at(-1), ['acutecomb', 280, 850]);
});
