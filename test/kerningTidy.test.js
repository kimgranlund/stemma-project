// tidyKerning (Glyphs' Clean Up and Compress) and transformKerning from (Glyphs' copy and paste between masters).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { makeLayer } from '../src/core/model.js';
import { explainPair } from '../src/core/kerning.js';

const box = (font, name) => { font.glyphs[name] = { name, unicodes: [], layers: Object.fromEntries(font.masters.map((m) => [m.id, makeLayer(name, m.id, 500, [{ closed: true, points: [[50, 0], [450, 0], [450, 700], [50, 700]] }])])) }; };

/** The handbook's example: T and Tcaron in the right group @T, n, m and ncaron in the left group @n. */
function font(kerning, groups = { 'public.kern1.T': ['T', 'Tcaron'], 'public.kern2.n': ['n', 'm', 'ncaron'], 'public.kern2.empty': [] }) {
  const f = createSampleFont();
  for (const n of ['T', 'Tcaron', 'm', 'ncaron']) box(f, n);
  for (const m of f.masters) {
    m.groups = structuredClone(groups);
    m.kerning = structuredClone(kerning);
  }
  return f;
}
const light = (s) => s.font.masters.find((m) => m.name === 'Light');
const val = (s, a, b) => explainPair(light(s).kerning, light(s).groups, a, b).value;

test('tidyKerning without compress deletes only records on deleted glyphs and empty or missing groups', () => {
  const s = createSession({ font: font({ T: { m: -50, Q: -10, 'public.kern2.empty': -20 }, 'public.kern1.gone': { n: -5 } }) });
  const r = s.tools.edit({ op: 'tidyKerning', args: {} }, { why: 'Clean up' });
  assert.equal(r.applied, true);
  assert.deepEqual(light(s).kerning, { T: { m: -50 } });
  assert.deepEqual(r.kerning.masters, { Light: ['T Q: -10 → 0'] }, 'the session reports the glyph pair whose value changed; the group records covered none');
  assert.equal(s.font.masters.find((m) => m.name === 'Bold').kerning.T.Q, -10, 'other masters wait until named');
});

test('tidyKerning compress follows the handbook: T m, then @T m, then @T @n, keeping the real exception T ncaron', () => {
  const s = createSession({ font: font({ T: { m: -50, ncaron: -30 }, Tcaron: { n: -50 } }) });
  const pairs = [['T', 'm'], ['T', 'ncaron'], ['Tcaron', 'n']];
  const before = pairs.map(([a, b]) => val(s, a, b));
  s.tools.edit({ op: 'tidyKerning', args: { compress: true } }, { why: 'Compress 1' });
  assert.deepEqual(light(s).kerning, { 'public.kern1.T': { m: -50, ncaron: -30, n: -50 } });
  s.tools.edit({ op: 'tidyKerning', args: { compress: true } }, { why: 'Compress 2' });
  assert.deepEqual(light(s).kerning, { 'public.kern1.T': { 'public.kern2.n': -50, ncaron: -30 } });
  const third = JSON.stringify(light(s).kerning);
  s.tools.edit({ op: 'tidyKerning', args: { compress: true } }, { why: 'Compress 3' });
  assert.equal(JSON.stringify(light(s).kerning), third, 'a third pass has nothing left to do');
  assert.deepEqual(pairs.map(([a, b]) => val(s, a, b)), before, 'every pair that had a record keeps its value');
  assert.equal(val(s, 'Tcaron', 'ncaron'), -30, 'the exception now covers the group, as in Glyphs');
});

test('tidyKerning compress keeps a glyph record whose group fallback differs for another member', () => {
  // T @n -40 beats @T m -10 for T m. Dropping T @n would send T m to -10 and T n to 0, so it is a real record.
  const s = createSession({ font: font({ T: { 'public.kern2.n': -40 }, 'public.kern1.T': { m: -10 } }) });
  s.tools.edit({ op: 'tidyKerning', args: { compress: true } }, { why: 'Compress' });
  assert.equal(val(s, 'T', 'm'), -40);
  assert.equal(val(s, 'T', 'n'), -40);
  assert.equal(val(s, 'Tcaron', 'm'), -10);
});

test('transformKerning from copies a master\'s pairs, scaled, overwriting or keeping what is there', () => {
  const s = createSession({ font: font({ T: { m: -50 } }) });
  const bold = () => s.font.masters.find((m) => m.name === 'Bold');
  s.tools.edit({ op: 'setKerningPair', args: { first: 'T', second: 'm', value: -80, masters: ['Bold'] } }, { why: 'Bold differs' });
  s.tools.edit({ op: 'setKerningPair', args: { first: 'T', second: 'n', value: -20 } }, { why: 'Light only' });
  s.tools.edit({ op: 'transformKerning', args: { factor: 1, from: 'Light', masters: ['Bold'], keep: true } }, { why: 'Paste, keep existing' });
  assert.deepEqual(bold().kerning.T, { m: -80, n: -20 });
  s.tools.edit({ op: 'transformKerning', args: { factor: 1.5, from: 'Light', masters: ['Bold'] } }, { why: 'Paste, overwrite' });
  assert.deepEqual(bold().kerning.T, { m: -75, n: -30 });
  assert.deepEqual(light(s).kerning.T, { m: -50, n: -20 }, 'the source is unchanged');
  assert.throws(() => s.tools.edit({ op: 'transformKerning', args: { factor: 1, from: 'Light', masters: ['Light'] } }, { why: 'into itself' }), /other than Light/);
});

test('tidyKerning compress leaves a glyph record in place when its group record would lose to a stronger one', () => {
  // Moved to @T m, T m -40 would lose to T @n -5 (glyph-group beats group-glyph), so it stays; T @n moves to @T @n.
  const s = createSession({ font: font({ T: { m: -40, 'public.kern2.n': -5 } }) });
  s.tools.edit({ op: 'tidyKerning', args: { compress: true } }, { why: 'Compress' });
  assert.deepEqual(light(s).kerning, { T: { m: -40 }, 'public.kern1.T': { 'public.kern2.n': -5 } });
  assert.equal(val(s, 'T', 'm'), -40);
  assert.equal(val(s, 'T', 'n'), -5);
});

test('tidyKerning compress does not widen a record over a pair that already had its own value', () => {
  // Moving T m to @T m would give Tcaron m -50, but Tcaron m already gets -20 from @T @n: keep T m.
  const s = createSession({ font: font({ T: { m: -50 }, 'public.kern1.T': { 'public.kern2.n': -20 } }) });
  s.tools.edit({ op: 'tidyKerning', args: { compress: true } }, { why: 'Compress' });
  assert.equal(val(s, 'Tcaron', 'm'), -20);
  assert.equal(val(s, 'T', 'm'), -50);
  assert.deepEqual(light(s).kerning, { T: { m: -50 }, 'public.kern1.T': { 'public.kern2.n': -20 } });
});

test('transformKerning from copies into a new master that has no kerning', () => {
  const f = font({ T: { m: -50 } });
  const bold = f.masters.find((m) => m.name === 'Bold');
  delete bold.kerning;
  bold.ufo = { ...bold.ufo, dir: 'Bold.ufo' }; // as an opened font has
  const s = createSession({ font: f });
  s.tools.edit({ op: 'addMaster', args: { name: 'Black', location: { wght: 900 }, from: 'Bold' } }, { why: 'add' });
  s.tools.edit({ op: 'transformKerning', args: { factor: 1, from: 'Light', masters: ['Black'] } }, { why: 'paste' });
  assert.deepEqual(s.font.masters.find((m) => m.name === 'Black').kerning, { T: { m: -50 } });
});

test('tidyKerning compress keeps an explicit zero exception (the Fable review repro)', () => {
  // @T = [T, Tcaron]; Tcaron m -50 and T m 0. The 0 is an exception: T m must stay 0, not take -50.
  const s = createSession({ font: font({ Tcaron: { m: -50 }, T: { m: 0 } }, { 'public.kern1.T': ['T', 'Tcaron'] }) });
  s.tools.edit({ op: 'tidyKerning', args: { compress: true } }, { why: 'Compress' });
  assert.equal(val(s, 'T', 'm'), 0);
  assert.equal(val(s, 'Tcaron', 'm'), -50);
  assert.ok(explainPair(light(s).kerning, light(s).groups, 'T', 'm').winner, 'T m still comes from a record, so a later pass cannot fill it');
  s.tools.edit({ op: 'tidyKerning', args: { compress: true } }, { why: 'Compress again' });
  assert.equal(val(s, 'T', 'm'), 0);
  assert.equal(val(s, 'Tcaron', 'm'), -50);
});

test('tidyKerning compress does not widen a record over a pair a group record sets to 0', () => {
  // @T @n 0 gives Tcaron m an explicit 0. Moving T m -50 to @T m would give Tcaron m -50, so T m stays.
  const s = createSession({ font: font({ T: { m: -50 }, 'public.kern1.T': { 'public.kern2.n': 0 } }) });
  s.tools.edit({ op: 'tidyKerning', args: { compress: true } }, { why: 'Compress' });
  assert.deepEqual(light(s).kerning, { T: { m: -50 }, 'public.kern1.T': { 'public.kern2.n': 0 } });
  assert.equal(val(s, 'T', 'm'), -50);
  assert.equal(val(s, 'Tcaron', 'm'), 0);
});

test('tidyKerning compress skips a master where a glyph is in two groups on one side, and says so', () => {
  const groups = { 'public.kern1.T': ['T', 'Tcaron'], 'public.kern1.T2': ['T'], 'public.kern2.n': ['n', 'm', 'ncaron'] };
  const s = createSession({ font: font({ T: { m: -50, Q: -10 } }, groups) });
  const r = s.tools.edit({ op: 'tidyKerning', args: { compress: true } }, { why: 'Compress' });
  assert.deepEqual(light(s).kerning, { T: { m: -50 } }, 'Clean Up still runs; nothing moves to an arbitrary group');
  assert.ok((r.warnings ?? []).some((w) => /Light not compressed: T is in T and T2/.test(w)), JSON.stringify(r.warnings));
});

test('transformKerning from skips a pair on a group the target master lacks, and names it', () => {
  const s = createSession({ font: font({ T: { m: -50 }, 'public.kern1.T': { 'public.kern2.n': -20 } }) });
  const bold = s.font.masters.find((m) => m.name === 'Bold');
  delete bold.groups['public.kern2.n'];
  bold.kerning = {};
  const r = s.tools.edit({ op: 'transformKerning', args: { factor: 1, from: 'Light', masters: ['Bold'] } }, { why: 'Paste' });
  assert.deepEqual(s.font.masters.find((m) => m.name === 'Bold').kerning, { T: { m: -50 } });
  assert.ok((r.warnings ?? []).some((w) => /1 pair not copied to Bold, which lacks their kerning groups: public\.kern1\.T public\.kern2\.n/.test(w)), JSON.stringify(r.warnings));
});

test('transformKerning never writes -0, scaling or copying', () => {
  const s = createSession({ font: font({ T: { m: -1, ncaron: 0 } }) });
  s.tools.edit({ op: 'transformKerning', args: { factor: 0.4 } }, { why: 'Scale' });
  assert.ok(Object.is(light(s).kerning.T.m, 0), 'scaled -1 by 0.4 is 0, not -0');
  s.tools.edit({ op: 'setKerningPair', args: { first: 'T', second: 'm', value: -1 } }, { why: 'Back' });
  s.tools.edit({ op: 'transformKerning', args: { factor: 0.4, from: 'Light', masters: ['Bold'] } }, { why: 'Copy' });
  assert.ok(Object.is(s.font.masters.find((m) => m.name === 'Bold').kerning.T.m, 0), 'copied -1 scaled by 0.4 is 0, not -0');
});

test('tidyKerning compress writes a moved -0 as 0', () => {
  const s = createSession({ font: font({ T: { m: -0 } }, { 'public.kern1.T': ['T', 'Tcaron'] }) });
  s.tools.edit({ op: 'tidyKerning', args: { compress: true } }, { why: 'Compress' });
  assert.deepEqual(light(s).kerning, { 'public.kern1.T': { m: 0 } }, 'T m 0 is an exception with no fallback, so it moves to its group');
  assert.ok(Object.is(light(s).kerning['public.kern1.T'].m, 0), 'written as 0, not -0');
});

test('an edit that adds a master with its kerning carries no count of changed pairs, and scaling them counts them (#747)', () => {
  const s = createSession({ font: font({ T: { m: -50 } }) });
  const edit = (/** @type {any[]} */ steps) => { const r = s.tools.edit(steps, { why: 'Condensed' }); return r.proposal ? s.tools.commit(r.proposal) : r; };
  const added = edit([{ op: 'addAxis', args: { tag: 'wdth', minimum: 80, default: 100, maximum: 100 } }, { op: 'addMaster', args: { name: 'Condensed', location: { wdth: 80 }, from: 'Light' } }]);
  assert.deepEqual(s.font.masters.find((/** @type {any} */ m) => m.name === 'Condensed').kerning, { T: { m: -50 } });
  assert.ok(!('kerning' in added) || added.kerning == null, JSON.stringify(added.kerning));
  assert.deepEqual(edit([{ op: 'transformKerning', args: { factor: 0.8, masters: ['Condensed'] } }]).kerning.masters, { Condensed: ['T m: -50 → -40'] });
});

/** Light and Bold with kerning of their own, a width axis, and the steps that add a Condensed master as copy says. */
const condensed = (/** @type {string} */ copy) => {
  const f = font({ T: { m: -50 }, 'public.kern1.T': { 'public.kern2.n': -20 } });
  f.masters[1].kerning = { T: { m: -90 } };
  return { s: createSession({ font: f }), add: [{ op: 'addAxis', args: { tag: 'wdth', minimum: 80, default: 100, maximum: 100 } }, { op: 'addMaster', args: { name: 'Condensed', location: { wdth: 80, wght: 550 }, from: 'Light', copy } }] };
};
const scale = { op: 'transformKerning', args: { factor: 0.8, masters: ['Condensed'] } };

test('an edit that adds a master and changes its kerning counts the pairs against the master as it was added (#747)', () => {
  /** What an edit reports of kerning, held or not. @param {string} copy @param {any[]} steps */
  const reported = (copy, steps) => { const { s, add } = condensed(copy); return s.tools.edit([...add, ...steps], { why: 'Condensed' }).kerning; };
  for (const copy of ['outlines', 'interpolate', 'empty']) {
    assert.equal(reported(copy, []), undefined, `${copy}: a master added alone changes no pair`);
    assert.equal(reported(copy, [{ op: 'setFamilyName', args: { familyName: 'Other' } }]), undefined, `${copy}: nor with another step after it`);
  }
  assert.equal(reported('outlines', [{ ...scale, args: { ...scale.args, factor: 1 } }]), undefined, 'scaled by 1, no pair differs, and no count of 0 is given');
  const copied = reported('outlines', [scale]);
  assert.deepEqual(Object.keys(copied.masters), ['Condensed']);
  assert.ok(copied.masters.Condensed.includes('T m: -50 → -40'), JSON.stringify(copied));
  assert.equal(copied.pairs, 6, 'T and Tcaron with n, m and ncaron');
  // Bold has -90 where Light has -50: a blended master is compared with its blend, not with Light.
  const { s, add } = condensed('interpolate');
  const alone = s.tools.edit(add, { why: 'Blend' });
  if (alone.proposal) s.tools.commit(alone.proposal);
  const blended = s.font.masters.find((/** @type {any} */ m) => m.name === 'Condensed').kerning.T.m;
  assert.notEqual(blended, -50);
  assert.ok(reported('interpolate', [scale]).masters.Condensed.some((/** @type {string} */ l) => l.startsWith(`T m: ${blended} → `)));
  const pasted = reported('empty', [{ op: 'transformKerning', args: { factor: 1, from: 'Light', masters: ['Condensed'] } }]);
  assert.deepEqual(pasted.masters, { Condensed: ['T m: 0 → -50'] }, 'an empty master starts with no pair');
});

test('an edit runs each addMaster once, however many it adds, and compares each master with itself (#747)', () => {
  const { s, add } = condensed('outlines');
  const [axis, first] = add;
  const more = [90, 85].map((wdth) => ({ op: 'addMaster', args: { ...first.args, name: `W${wdth}`, location: { wdth, wght: 550 } } }));
  const def = s.registry.get('addMaster'), was = def.fn;
  let runs = 0;
  def.fn = (/** @type {any[]} */ ...args) => { runs++; return was(...args); };
  const r = s.tools.edit([axis, first, ...more, scale, { op: 'transformKerning', args: { factor: 0.5, masters: ['W85'] } }], { why: 'Widths', plan: true });
  def.fn = was;
  assert.equal(runs, 3);
  assert.deepEqual(Object.keys(r.kerning.masters).sort(), ['Condensed', 'W85']);
  assert.ok(r.kerning.masters.Condensed.includes('T m: -50 → -40') && r.kerning.masters.W85.includes('T m: -50 → -25'), JSON.stringify(r.kerning));
});

test('the pairs an added master changes count against the review threshold, and the ones it only copied do not (#747)', () => {
  const run = (/** @type {any[]} */ steps) => {
    const { s, add } = condensed('outlines');
    s.tools.edit([['n', 'o'], ['o', 'n']].map(([first, second]) => ({ op: 'setKerningPair', args: { first, second, value: -30 } })), { why: 'Two pairs more' });
    // As many glyphs as the new master draws, and one fewer than the pairs it has.
    const glyphs = Object.keys(s.font.glyphs).length;
    assert.equal(glyphs, 7);
    s.state.font = { ...s.font, settings: { ...s.font.settings, agent: { reviewThreshold: { glyphs } } } };
    return s.asCaller('agent', () => s.tools.edit([...add, ...steps], { why: 'Condensed' }));
  };
  assert.equal(run([]).applied, true, 'copied pairs are not counted');
  const held = run([scale]);
  assert.equal(held.kerning.pairs, 8);
  assert.match(held.reason ?? 'applied', /8 kerning pairs/);
});
