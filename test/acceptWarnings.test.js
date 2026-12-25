// An accept that runs its steps again, since the font changed while it waited, says what they warn of now (#1040).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { namedWarnings, warningKeys } from '../src/agent/acceptWarnings.js';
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
  assert.match(r.warnings[0], /^incompatible: .* \(o\)$/);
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
  assert.match(r.warnings[0], /^outsideAxis: Height = 200 is outside part's range 0 to 100.* \(n\)$/);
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
  const r = s.tools.answer(question, { choice: 1 });
  assert.deepEqual(r.warnings, ['masterNotInSource: n has no Medium layer to restore; that layer is kept as it is']);
  // A click on the card sends the text alone.
  assert.match(r.text, /; I accepted \$p1\. New warnings, as it ran again on the font as it is now: masterNotInSource: n has no Medium layer/);
});

test('masters that do not match halfway through the steps and do at the end are not warned of', () => {
  const s = fresh(), all = { propose: true, glyph: 'n', allMasters: false };
  const path = s.font.glyphs.n.layers['m-light'].paths[0], p = s.tools.edit([{ op: 'deletePath', args: { path: path.id }, master: 'm-light' }, { op: 'deletePath', args: { path: s.font.glyphs.n.layers['m-bold'].paths[0].id }, master: 'm-bold' }], all);
  edit(s, 'setWidth', { width: 700 }, { glyph: 'n' });
  const r = s.tools.commit(p.proposal, { byPerson: true });
  assert.deepEqual([r.accepted, r.warnings], [['n'], undefined]);
});

test('an accept that lands nothing warns of nothing', () => {
  const s = fresh(), { 'm-light': light } = s.font.glyphs.n.layers;
  const p = edit(s, 'restoreGlyphs', { glyphs: { zz: { ...s.font.glyphs.n, id: undefined, name: 'zz', layers: { 'm-light': light } } } }, { propose: true });
  edit(s, 'renameGlyph', { glyph: 'v', to: 'zz' });
  const at = s.font, r = s.tools.commit(p.proposal, { byPerson: true });
  assert.deepEqual([r.accepted, r.stale, r.warnings, s.font === at], [[], ['zz'], undefined, true]);
});

test('an edit of several glyphs names the glyph of a warning, and an edit of one does not (#1041)', () => {
  const s = fresh(), widen = (/** @type {string} */ glyph) => ({ op: 'setWidth', args: { width: 640 }, glyph }), words = 'incompatible: Path 0 differs in point count or closure between m-light and m-bold';
  s.state.font = { ...s.font, glyphs: { ...s.font.glyphs, v: { ...s.font.glyphs.v, layers: s.font.glyphs.n.layers } } };
  unmatch(s, 'n');
  assert.deepEqual(s.tools.edit([widen('n')], { propose: true }).warnings, [words]);
  const p = s.tools.edit([widen('n'), widen('v')], { propose: true });
  assert.deepEqual(p.warnings, [`${words} (n)`]);
  assert.deepEqual(s.state.proposals.get(p.proposal).warnings.map((/** @type {any} */ w) => [w.code, `${w.code}: ${w.message}`]), [['incompatible', `${words} (n)`]]);
  // Accepted again on a changed font, it is known as one the proposal showed.
  s.tools.edit([widen('o')]);
  assert.ok(!('warnings' in s.tools.commit(p.proposal, { byPerson: true })));
  unmatch(s, 'v');
  assert.deepEqual(s.tools.edit([widen('n'), { ...widen('v'), args: { width: 650 } }, { ...widen('n'), args: { width: 650 } }]).warnings, [`${words} (n, v)`]);
  // One that names its glyph first is left as it is.
  assert.deepEqual(namedWarnings((ws) => ws, [{ code: 'a', message: 'n has no top', glyph: 'n' }, { code: 'a', message: 'no top', glyph: 'n' }, { code: 'a', message: 'no top', glyph: null }], false).map((w) => w.message), ['n has no top', 'no top (n)', 'no top (n)']);
});

test('a mismatch that is new in one glyph is said though the proposal showed the same words for another', () => {
  for (const [was, since] of [['n', 'v'], ['v', 'n']]) {
    const s = fresh(), widen = (/** @type {string} */ glyph) => ({ op: 'setWidth', args: { width: 640 }, glyph });
    // The same drawing in both, so the words are the same.
    s.state.font = { ...s.font, glyphs: { ...s.font.glyphs, v: { ...s.font.glyphs.v, layers: s.font.glyphs.n.layers } } };
    unmatch(s, was);
    const p = s.tools.edit([widen('n'), widen('v')], { propose: true });
    assert.equal(p.warnings.length, 1);
    unmatch(s, since);
    assert.deepEqual(s.tools.commit(p.proposal, { byPerson: true }).warnings, [p.warnings[0].replace(`(${was})`, `(${since})`)]);
  }
});

test('a warning of a step is told apart by glyph too, and a glyph renamed since is known by its id', () => {
  const s = fresh(), off = (/** @type {string} */ glyph) => ({ op: 'setComponentValues', args: { id: s.font.glyphs[glyph].layers['m-light'].components[0].id, values: { Height: 200 } }, glyph });
  s.tools.edit([{ op: 'createGlyph', args: { glyph: 'part' } }, { op: 'createGlyph', args: { glyph: 'part2' } }, ...['part', 'part2'].map((glyph) => ({ op: 'addGlyphAxis', args: { glyph, name: 'Height', min: 0, max: 100 } }))]);
  for (const glyph of ['n', 'o']) edit(s, 'addComponent', { base: 'part' }, { glyph });
  const p = s.tools.edit([off('n'), off('o')], { propose: true });
  assert.equal(p.warnings.length, 1);
  edit(s, 'renameGlyph', { glyph: 'n', to: 'en' });
  const r = s.tools.commit(p.proposal, { byPerson: true });
  assert.deepEqual([r.accepted.sort(), r.warnings], [['en', 'o'], undefined]);
});

test('a glyph the edit makes, which has another id each time, is not warned of twice', () => {
  const s = fresh(), one = (/** @type {string} */ master) => ({ op: 'addPath', args: { points: [[0, 0], [50, 0], [50, 50]] }, glyph: 'q', master, allMasters: false });
  const p = s.tools.edit([{ op: 'createGlyph', args: { glyph: 'q' } }, one('m-light')], { propose: true, allMasters: false });
  assert.match(p.warnings.join(), /^incompatible: /);
  edit(s, 'setWidth', { width: 700 }, { glyph: 'o' });
  const r = s.tools.commit(p.proposal, { byPerson: true });
  assert.deepEqual([r.accepted, r.warnings], [['q'], undefined]);
});

test('several glyphs with one text are one warning that names them', () => {
  const s = fresh(), widen = (/** @type {string} */ glyph) => ({ op: 'setWidth', args: { width: 640 }, glyph });
  s.state.font = { ...s.font, glyphs: { ...s.font.glyphs, v: { ...s.font.glyphs.v, layers: s.font.glyphs.n.layers } } };
  const p = s.tools.edit([widen('n'), widen('v')], { propose: true });
  unmatch(s, 'n', 'v');
  const { warnings } = s.tools.commit(p.proposal, { byPerson: true });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], / \(n, v\)$/);
});

test('a composite whose mark can not follow any more is said, though it does not change', () => {
  const s = fresh(), box = { op: 'addRectangle', args: { x: 60, y: 0, width: 80, height: 70 } }, anchor = (/** @type {string} */ name, /** @type {number} */ x, /** @type {number} */ y) => ({ op: 'addAnchor', args: { name, x, y } });
  s.tools.edit([{ op: 'createGlyph', args: { char: 'U' } }, box, anchor('top', 300, 700), { op: 'createGlyph', args: { glyph: 'dieresiscomb', unicodes: ['U+0308'], category: 'Mark', width: 0 } }, box, anchor('_top', 100, 0)]);
  s.tools.recipes(['U+dieresiscomb=Udieresis'], { build: true });
  const idOf = (/** @type {string} */ g) => s.font.glyphs[g].layers['m-light'].anchors[0].id;
  const p = s.tools.edit([{ op: 'createGlyph', args: { glyph: 'q9' } }, { op: 'moveAnchor', args: { id: idOf('U'), dx: 30, dy: 0 }, glyph: 'U' }], { propose: true });
  assert.ok(Object.hasOwn(s.state.proposals.get(p.proposal).after, 'Udieresis'), 'the proposal shows it follow');
  s.tools.edit([{ op: 'deleteAnchor', args: { id: idOf('dieresiscomb') }, glyph: 'dieresiscomb' }]);
  const r = s.tools.commit(p.proposal, { byPerson: true });
  assert.ok(!r.accepted.includes('Udieresis'));
  assert.match(r.warnings.join('\n'), /^bindingUnresolved: Udieresis /m);
});

test('each glyph has its own warnings, whether the glyphs or the whole edit are run again, and part of a restore still warns', () => {
  for (const font of [false, true]) {
    const s = fresh(), off = (/** @type {string} */ glyph, /** @type {number} */ Height) => ({ op: 'setComponentValues', args: { id: s.font.glyphs[glyph].layers['m-light'].components[0].id, values: { Height } }, glyph });
    s.tools.edit([{ op: 'createGlyph', args: { glyph: 'part' } }, { op: 'addGlyphAxis', args: { glyph: 'part', name: 'Height', min: 0, max: 300 } }]);
    for (const glyph of ['n', 'o']) edit(s, 'addComponent', { base: 'part' }, { glyph });
    const p = s.tools.edit([...(font ? [{ op: 'createGlyph', args: { glyph: 'q' } }] : []), off('n', 200), off('o', 250)], { propose: true });
    edit(s, 'setGlyphAxis', { glyph: 'part', name: 'Height', max: 100 });
    for (const glyph of ['n', 'o']) edit(s, 'setWidth', { width: 700 }, { glyph });
    const { warnings } = s.tools.commit(p.proposal, { byPerson: true });
    assert.deepEqual(warnings.map((/** @type {string} */ w) => w.replace(/^outsideAxis: Height = (\d+) .*?( \([no]\))?$/, '$1$2')), font ? ['200', '250'] : ['200 (n)', '250 (o)']);
  }
  const s = fresh(), one = (/** @type {string} */ g) => ({ ...s.font.glyphs[g], layers: { 'm-light': { ...s.font.glyphs[g].layers['m-light'], width: 600 } } });
  const p = edit(s, 'restoreGlyphs', { glyphs: { n: one('n'), o: one('o') } }, { propose: true });
  edit(s, 'addMaster', { name: 'Medium', location: { wght: 500 }, copy: 'interpolate' });
  assert.match(s.tools.commit(p.proposal, { byPerson: true, glyphs: ['n'] }).warnings.join(), /masterNotInSource: n has no Medium layer/);
});

test('a mismatch that is new in a glyph the edit renames is said, whatever it showed for another', () => {
  for (const [was, since] of [['n', 'v'], ['v', 'n']]) {
    const s = fresh(), to = (/** @type {string} */ glyph) => ({ op: 'renameGlyph', args: { glyph, to: `${glyph}.alt` } });
    s.state.font = { ...s.font, glyphs: { ...s.font.glyphs, v: { ...s.font.glyphs.v, layers: s.font.glyphs.n.layers } } };
    unmatch(s, was);
    const p = s.tools.edit([to('n'), to('v')], { propose: true });
    assert.equal(p.warnings.length, 1);
    unmatch(s, since);
    assert.deepEqual(s.tools.commit(p.proposal, { byPerson: true }).warnings, [p.warnings[0].replace(`(${was}.alt)`, `(${since}.alt)`)]);
  }
  // Two that an edit makes are known by their names.
  const w = { code: 'incompatible', message: 'x' };
  assert.deepEqual(warningKeys(fresh().font, { q: { id: 'g1' }, r: { id: 'g2' } }, [{ ...w, glyph: 'q' }, { ...w, glyph: 'r' }]), ['q|incompatible: x', 'r|incompatible: x']);
});

test('a step warns without a name in an edit that makes, renames, deletes or replaces glyphs, since the name could be another\'s', () => {
  const off = (/** @type {any} */ s, /** @type {string} */ of, glyph = of) => ({ op: 'setComponentValues', args: { id: s.font.glyphs[of].layers['m-light'].components[0].id, values: { Height: 200 } }, glyph });
  const to = (/** @type {string} */ glyph, /** @type {string} */ name) => ({ op: 'renameGlyph', args: { glyph, to: name } });
  const make = { op: 'createGlyph', args: { glyph: 'q' } }, part = { op: 'addComponent', args: { base: 'part' }, glyph: 'q' }, value = (/** @type {number} */ Height) => ({ op: 'setComponentValues', args: { id: 'c1', values: { Height } }, glyph: 'q' });
  for (const steps of /** @type {((s: any) => any[])[]} */ ([
    (s) => [off(s, 'n'), to('n', 'en')],
    (s) => [to('n', 'tmp'), off(s, 'n', 'tmp'), to('o', 'n'), to('tmp', 'o')],
    (s) => [off(s, 'n'), to('n', 'tmp'), to('o', 'n'), to('tmp', 'o')],
    (s) => [to('n', 'x'), off(s, 'n', 'x'), to('x', 'y'), to('o', 'x')],
    (s) => [to('n', 'tmp'), to('o', 'n'), off(s, 'o', 'n'), to('n', 'o'), to('tmp', 'n')],
    (s) => [to('n', 'en'), off(s, 'n', 'en')],
    (s) => [off(s, 'n'), { op: 'deleteGlyph', args: { glyph: 'n' } }, { op: 'createGlyph', args: { glyph: 'n' } }],
    () => [make, part, value(200), to('q', 'r'), make],
    () => [make, part, value(200), { op: 'deleteGlyph', args: { glyph: 'q' } }, make],
    (s) => [to('n', 'tmp'), off(s, 'o'), to('o', 'z'), { op: 'restoreGlyphs', args: { glyphs: { n: s.font.glyphs.n, o: s.font.glyphs.o, tmp: null } } }],
    (s) => [{ op: 'restoreGlyphs', args: { glyphs: { n: { ...s.font.glyphs.o, id: 'other' } } } }, off(s, 'o', 'n'), { op: 'restoreGlyphs', args: { glyphs: { n: s.font.glyphs.n } } }],
  ])) {
    const s = fresh();
    s.tools.edit([{ op: 'createGlyph', args: { glyph: 'part' } }, { op: 'addGlyphAxis', args: { glyph: 'part', name: 'Height', min: 0, max: 300 } }]);
    for (const glyph of ['n', 'o']) edit(s, 'addComponent', { base: 'part' }, { glyph });
    const p = s.tools.edit(steps(s), { propose: true });
    edit(s, 'setGlyphAxis', { glyph: 'part', name: 'Height', max: 100 });
    const { warnings } = s.tools.commit(p.proposal, { byPerson: true });
    assert.equal(warnings?.length, 1);
    assert.match(warnings[0], /^outsideAxis: Height = 200 /);
    assert.match(warnings[0], /[^)]$/, String(steps));
  }
});

test('a mismatch in a glyph that takes the name another had is said of the name it lands with', () => {
  const s = fresh(), to = (/** @type {string} */ glyph, /** @type {string} */ name) => ({ op: 'renameGlyph', args: { glyph, to: name } });
  const p = s.tools.edit([to('n', 'tmp'), to('o', 'n'), to('tmp', 'o')], { propose: true });
  unmatch(s, 'o');
  const { warnings } = s.tools.commit(p.proposal, { byPerson: true });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^incompatible: .* \(n\)$/);
});

test('a mismatch shown of a glyph made under a name it took is not said again when the one that had it was renamed since', () => {
  const s = fresh();
  const p = s.tools.edit([{ op: 'deleteGlyph', args: { glyph: 'n' } }, { op: 'createGlyph', args: { glyph: 'n' } }, { op: 'addPath', args: { points: [[0, 0], [50, 0], [50, 50]] }, glyph: 'n', master: 'm-light', allMasters: false }], { propose: true, allMasters: false });
  assert.match(p.warnings.join(), /^incompatible: /);
  edit(s, 'renameGlyph', { glyph: 'n', to: 'm' });
  const r = s.tools.commit(p.proposal, { byPerson: true });
  assert.deepEqual([r.accepted.includes('n'), r.warnings], [true, undefined]);
});
