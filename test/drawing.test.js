// Drawing on the canvas (#74 to #77, #64a to c): the Pen's draft and the ops it
// commits, copy and paste of runs, a union of the selected paths only, the
// split corner pair, the Measure tool's slice, the tension slider's target and
// the compound fill of closed paths.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registry } from '../src/kernel/index.js';
import { makeLayer, segmentsOf, segmentCubic, pathDirection } from '../src/core/model.js';
import { tunni } from '../src/core/geometry.js';
import { runsAsSteps } from '../src/core/runs.js';
import { inkSlice, inkRuns } from '../src/measure/ink.js';
import { startDraft, addNode, dragNode, toStep } from '../src/canvas/penDraft.js';
import { selectedClosedPaths, tensionTarget } from '../src/canvas/selectionActions.js';
import { overlayMarkup } from '../src/canvas/overlay.js';
import { compoundFillD, drawOutline } from '../src/canvas/render.js';
import { createKeyed } from '../src/canvas/keyed.js';
import { pathToD } from '../src/core/svgpath.js';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { ovalLayer } from './helpers.js';

const apply = (layer, op, args) => registry.apply(layer, { op, args });
const rect = (x, y, w, h) => ({ closed: true, points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] });
const xy = (layer) => layer.paths.map((p) => p.points.map((q) => [q.id, q.x, q.y, q.kind]));
const H = () => makeLayer('H', 'm1', 450, [rect(0, 0, 160, 700), rect(290, 0, 160, 700), rect(70, 250, 300, 150)]);
/** An L whose inside corner (100, 100) is n5, counterclockwise. */
const ell = () => makeLayer('L', 'm1', 400, [{ closed: true, points: [[0, 0], [300, 0], [300, 100], [100, 100], [100, 500], [0, 500]] }]);

// ---------------------------------------------------------------- Pen (#74)

test('pen: four clicks and a click on the first node close a path without repeating it', () => {
  const d = startDraft({ glyph: 'n', master: 'm1', at: { x: 0, y: 0 } });
  for (const p of [{ x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]) addNode(d, p);
  d.closing = true;
  const step = toStep(d, { closed: true });
  assert.equal(step.op, 'addPath');
  const r = apply(makeLayer('n', 'm1', 200), step.op, step.args);
  const path = r.layer.paths[0];
  assert.equal(path.closed, true);
  assert.deepEqual(path.points.map((q) => [q.x, q.y]), [[0, 0], [100, 0], [100, 100], [0, 100]]);
});

test('pen: a drag makes a smooth node with both handles; Enter ends the path open with real end nodes', () => {
  const d = startDraft({ glyph: 'n', master: 'm1', at: { x: 0, y: 0 } });
  addNode(d, { x: 100, y: 100 });
  dragNode(d, { x: 150, y: 100 });
  addNode(d, { x: 200, y: 0 });
  const step = toStep(d);
  const path = apply(makeLayer('n', 'm1', 300), step.op, step.args).layer.paths[0];
  assert.equal(path.closed, false);
  const segs = segmentsOf(path);
  assert.deepEqual(segs.map((s) => s.type), ['cubic', 'cubic']);
  const mid = path.points.find((q) => q.kind === 'node' && q.x === 100);
  assert.equal(mid.nodeType, 'smooth');
  assert.deepEqual(path.points.filter((q) => q.kind === 'handle').map((q) => [q.x, q.y]), [[0, 0], [50, 100], [150, 100], [200, 0]]);
  assert.equal(path.points.at(0).kind, 'node');
  assert.equal(path.points.at(-1).kind, 'node');
});

test('pen: a single click is not a path, and a two-node close with no curve is refused', () => {
  const d = startDraft({ glyph: 'n', master: 'm1', at: { x: 0, y: 0 } });
  assert.match(toStep(d).error, /two nodes/);
  addNode(d, { x: 100, y: 0 });
  assert.match(toStep(d, { closed: true }).error, /three nodes/);
});

test('pen: resuming from either end keeps the path direction and adds one path step', () => {
  const base = makeLayer('n', 'm1', 300, [{ closed: false, points: [[0, 0], [100, 0]] }]);
  const [a, b] = [base.paths[0].points.at(0), base.paths[0].points.at(-1)];
  for (const [end, other] of [[b, a], [a, b]]) {
    const d = startDraft({ glyph: 'n', master: 'm1', at: end, resume: { id: end.id, x: end.x, y: end.y, other } });
    addNode(d, { x: end.x, y: 100 });
    const step = toStep(d);
    assert.equal(step.op, 'addPathPoints');
    const path = apply(base, step.op, step.args).layer.paths[0];
    assert.equal(path.points.length, 3);
    // The old segment still runs from n2 to n3.
    const ids = path.points.map((q) => q.id);
    assert.equal(ids.indexOf(b.id) - ids.indexOf(a.id), 1);
  }
});

test('pen: resuming and clicking the other end closes the path, with a curve when dragged', () => {
  const base = makeLayer('n', 'm1', 300, [{ closed: false, points: [[0, 0], [100, 0], [100, 100]] }]);
  const end = base.paths[0].points.at(-1), start = base.paths[0].points.at(0);
  const d = startDraft({ glyph: 'n', master: 'm1', at: end, resume: { id: end.id, x: end.x, y: end.y, other: start } });
  addNode(d, { x: 0, y: 100 });
  d.closing = true;
  dragNode(d, { x: 0, y: -50 });
  const step = toStep(d, { closed: true });
  const path = apply(base, step.op, step.args).layer.paths[0];
  assert.equal(path.closed, true);
  assert.deepEqual(segmentsOf(path).map((s) => s.type), ['line', 'line', 'line', 'cubic']);
  assert.equal(path.points.filter((q) => q.kind === 'node').length, 4);
});

test('addPathPoints refuses a lone handle, a handle end on an open path, nothing to add and a closed path', () => {
  const base = makeLayer('n', 'm1', 300, [{ closed: false, points: [[0, 0], [100, 0]] }, rect(200, 0, 50, 50)]);
  const end = base.paths[0].points.at(-1).id;
  assert.throws(() => apply(base, 'addPathPoints', { id: end, points: [[150, 0, 'o'], [200, 100]] }), /lone handle/);
  assert.throws(() => apply(base, 'addPathPoints', { id: end, points: [[150, 0], [150, 50, 'o'], [100, 50, 'o']] }), /end on handles/);
  assert.throws(() => apply(base, 'addPathPoints', { id: end, points: [] }), /no points/);
  assert.throws(() => apply(base, 'addPathPoints', { id: end, points: [], closed: true }), /three nodes/);
  assert.throws(() => apply(base, 'addPathPoints', { id: base.paths[1].points.at(0).id, points: [[0, 0]] }), /closed/);
});

test('pen in a session: one finished path is one undo step in every master, and replays from its step', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const before = Object.fromEntries(s.font.masters.map((m) => [m.id, s.font.glyphs.n.layers[m.id].paths.length]));
  const d = startDraft({ glyph: 'n', master: s.state.master, at: { x: 0, y: 600 } });
  for (const p of [{ x: 100, y: 600 }, { x: 100, y: 700 }]) addNode(d, p);
  const step = toStep(d, { closed: true });
  s.canvas.commitSteps([step], 'Draw path');
  for (const m of s.font.masters) assert.equal(s.font.glyphs.n.layers[m.id].paths.length, before[m.id] + 1);
  s.tools.history('undo');
  for (const m of s.font.masters) assert.equal(s.font.glyphs.n.layers[m.id].paths.length, before[m.id]);
  // The same step through the agent's edit draws the same path.
  const t = createSession({ font: createSampleFont(), glyph: 'n' });
  t.tools.edit([step], { why: 'replay' });
  s.tools.history('redo');
  const last = (x) => x.font.glyphs.n.layers[x.state.master].paths.at(-1).points.map((q) => [q.x, q.y, q.kind]);
  assert.deepEqual(last(t), last(s));
});

// ---------------------------------------------------------------- copy and paste (#75)

test('copy: half an oval across its start node keeps both control pairs and pastes open', () => {
  const font = { masters: [{ id: 'm1', name: 'Regular' }], glyphs: {} };
  const o = { name: 'o', layers: { m1: ovalLayer() } };
  // n8 (300,500) to n11 (100,250) to n2 (300,0): the left half; n11 to n2 is the closing segment, across the start seam.
  const r = runsAsSteps(font, o, new Set(['n8', 'n11', 'n2']));
  assert.equal(r.steps.length, 1);
  const { points, closed } = r.steps[0].args;
  assert.equal(closed, false);
  assert.deepEqual(points.map((p) => p.slice(0, 2)), [[300, 500], [200, 500], [100, 400], [100, 250], [100, 100], [200, 0], [300, 0]]);
  const pasted = apply(makeLayer('x', 'm1', 600), 'addPath', r.steps[0].args).layer.paths[0];
  assert.deepEqual(segmentsOf(pasted).map((s) => s.type), ['cubic', 'cubic']);
  const src = ovalLayer().paths[0];
  assert.deepEqual(segmentCubic(pasted, segmentsOf(pasted)[1]).map((p) => [p.x, p.y]), segmentCubic(src, segmentsOf(src).find((s) => src.points[s.end].id === 'n2')).map((p) => [p.x, p.y]));
});

test('copy: a whole rectangle stays closed; separate runs stay separate; a lone handle or node is refused', () => {
  const font = { masters: [{ id: 'm1', name: 'Regular' }], glyphs: {} };
  const g = { name: 'H', layers: { m1: H() } };
  const ids = (k) => g.layers.m1.paths[k].points.map((q) => q.id);
  const whole = runsAsSteps(font, g, new Set(ids(0)));
  assert.equal(whole.steps.length, 1);
  assert.equal(whole.steps[0].args.closed, true);
  const [a, b] = [ids(0), ids(1)];
  const two = runsAsSteps(font, g, new Set([a[0], a[1], b[2], b[3]]));
  assert.equal(two.steps.length, 2);
  assert.ok(two.steps.every((st) => !st.args.closed && st.args.points.length === 2));
  const o = { name: 'o', layers: { m1: ovalLayer() } };
  assert.match(runsAsSteps(font, o, new Set(['h3'])).error, /handle without its segment/);
  assert.match(runsAsSteps(font, o, new Set(['n2'])).error, /no selected segment/);
});

test('paste in a session: fresh ids in every master, the donor and its width unchanged, one undo step', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const donorBefore = JSON.stringify(s.font.glyphs.n);
  const path = s.layer.paths[0];
  const r = runsAsSteps(s.font, s.glyph, new Set(path.points.map((q) => q.id)), { dx: 10 });
  s.canvas.setGlyph('o');
  const widths = s.font.masters.map((m) => s.font.glyphs.o.layers[m.id].width);
  const counts = s.font.masters.map((m) => s.font.glyphs.o.layers[m.id].paths.length);
  s.canvas.commitSteps(r.steps, 'Paste from n');
  s.font.masters.forEach((m, i) => {
    const L = s.font.glyphs.o.layers[m.id];
    assert.equal(L.paths.length, counts[i] + 1);
    assert.equal(L.width, widths[i]);
    const donor = s.font.glyphs.n.layers[m.id].paths[0].points;
    const copy = L.paths.at(-1).points;
    assert.deepEqual(copy.map((q) => [q.x - 10, q.y]), donor.map((q) => [q.x, q.y]));
  });
  assert.equal(JSON.stringify(s.font.glyphs.n), donorBefore);
  s.tools.history('undo');
  s.font.masters.forEach((m, i) => assert.equal(s.font.glyphs.o.layers[m.id].paths.length, counts[i]));
});

// ---------------------------------------------------------------- union of the selection (#76)

test('union: only whole closed paths; partial, open, empty and stale selections never widen', () => {
  const L = H();
  const [, stemR, bar] = L.paths;
  const all = (p) => p.points.map((q) => q.id);
  assert.deepEqual(selectedClosedPaths(L, new Set([...all(stemR), ...all(bar)])), { paths: [stemR.id, bar.id] });
  assert.match(selectedClosedPaths(L, new Set()).error, /Select/);
  assert.match(selectedClosedPaths(L, new Set([...all(stemR), all(bar)[0]])).error, /partly selected/);
  assert.match(selectedClosedPaths(L, new Set([...all(stemR), 'n99'])).error, /no longer/);
  assert.match(selectedClosedPaths(L, new Set(all(stemR))).error, /two or more/);
  const open = makeLayer('x', 'm1', 300, [rect(0, 0, 100, 100), { closed: false, points: [[0, 0], [50, 50]] }]);
  assert.match(selectedClosedPaths(open, new Set(open.paths.flatMap(all))).error, /open/);
});

test('union of the bar and right stem: three paths become two and the left stem is byte-identical', () => {
  const L = H();
  const left = JSON.stringify(L.paths[0]);
  const r = apply(L, 'removeOverlap', { paths: [L.paths[1].id, L.paths[2].id] });
  assert.equal(r.layer.paths.length, 2);
  assert.equal(JSON.stringify(r.layer.paths[0]), left);
  // The left stem still stands on its own: moving the joined path leaves it put.
  const joined = r.layer.paths[1];
  const moved = apply(r.layer, 'transformPoints', { ids: joined.points.map((q) => q.id), matrix: [1, 0, 0, 1, 10, 0] });
  assert.equal(JSON.stringify(moved.layer.paths[0]), left);
});

test('union from the canvas is a proposal: nothing changes until it is accepted', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.tools.edit([{ op: 'addRectangle', args: { x: 0, y: 0, width: 100, height: 100 } }, { op: 'addRectangle', args: { x: 50, y: 50, width: 100, height: 100 } }], { why: 'two boxes' });
  const before = s.layer.paths.length;
  const ids = s.layer.paths.slice(-2).map((p) => p.id);
  const r = s.tools.edit([{ op: 'removeOverlap', args: { paths: ids } }], { why: 'Join', propose: true });
  assert.ok(r.proposal);
  assert.equal(s.layer.paths.length, before);
  s.tools.commit(r.proposal);
  assert.equal(s.layer.paths.length, before - 1);
  for (const m of s.font.masters) assert.equal(s.font.glyphs.n.layers[m.id].paths.length, before - 1);
});

/** The issue's H in two masters: left stem, right stem, bar; Bold is the same drawing 20 units wider per stem. */
function hFont() {
  const metrics = { ascender: 750, capHeight: 700, xHeight: 500, baseline: 0, descender: -250 };
  const masters = [{ id: 'm-light', name: 'Light', location: { wght: 300 }, metrics }, { id: 'm-bold', name: 'Bold', location: { wght: 700 }, metrics }];
  const H = { name: 'H', unicodes: [0x48], category: 'Letter', case: 'upper', layers: {
    'm-light': makeLayer('H', 'm-light', 450, [rect(0, 0, 160, 700), rect(290, 0, 160, 700), rect(70, 250, 300, 150)]),
    'm-bold': makeLayer('H', 'm-bold', 490, [rect(0, 0, 180, 700), rect(310, 0, 180, 700), rect(70, 250, 340, 150)]),
  } };
  return { familyName: 'Stemma H', unitsPerEm: 1000, masters, glyphs: { H }, rev: 0 };
}
const unionOf = (scope) => [{ op: 'removeOverlap', args: { paths: ['p6', 'p11'] }, ...(scope ? { scope } : {}) }];

test('#76: a union in this master only: Light 3 → 2, Bold untouched, the left stem byte-identical, and the preview says so', () => {
  const s = createSession({ font: hFont(), glyph: 'H', master: 'm-light' });
  const light0 = s.font.glyphs.H.layers['m-light'], bold0 = s.font.glyphs.H.layers['m-bold'];
  const left = JSON.stringify(light0.paths[0]);
  const r = s.tools.edit(unionOf('this'), { why: 'Join the bar and right stem in Light', propose: true });
  assert.ok(r.proposal);
  assert.deepEqual(r.union, [{ glyph: 'H', inputs: ['p6', 'p11'], scope: 'this', masters: {
    // The bar still overlaps the left stem, which the union left out: that overlap survives.
    Light: { paths: [3, 2], changed: true, overlapsLeft: true },
    Bold: { paths: [3, 3], changed: false, overlapsLeft: true },
  } }]);
  assert.ok(r.warnings.some((w) => /^incompatible/.test(w)), 'the preview names the incompatibility');
  // Reject leaves both masters as they were.
  s.tools.commit(r.proposal, { reject: true });
  assert.equal(s.font.glyphs.H.layers['m-light'], light0);
  assert.equal(s.font.glyphs.H.layers['m-bold'], bold0);
  // Accept: Light has two paths with the left stem as it was; Bold keeps its three.
  const again = s.tools.edit(unionOf('this'), { why: 'Join the bar and right stem in Light', propose: true });
  s.tools.commit(again.proposal);
  const L = s.font.glyphs.H.layers['m-light'];
  assert.equal(L.paths.length, 2);
  assert.equal(JSON.stringify(L.paths[0]), left);
  assert.equal(s.font.glyphs.H.layers['m-bold'], bold0);
  // Move the joined result 10 units right: the left stem stays put.
  const joined = L.paths[1].points.map((q) => q.id);
  s.tools.edit([{ op: 'moveNodes', args: { ids: joined, dx: 10, dy: 0 } }], { why: 'Move the joined path' });
  assert.equal(JSON.stringify(s.font.glyphs.H.layers['m-light'].paths[0]), left);
  assert.ok(s.font.glyphs.H.layers['m-light'].paths[1].points.some((q) => q.x === 460 && q.y === 0), 'the joined path moved');
  // Undo the move, then the union: Light has its three editable pieces back.
  s.tools.history('undo');
  s.tools.history('undo');
  assert.equal(s.font.glyphs.H.layers['m-light'], light0);
});

test('#76: a union in every master updates the matching paths together and stays compatible', () => {
  const s = createSession({ font: hFont(), glyph: 'H', master: 'm-light' });
  const r = s.tools.edit(unionOf(), { why: 'Join the bar and right stem', propose: true });
  assert.deepEqual(Object.fromEntries(Object.entries(r.union[0].masters).map(([m, v]) => [m, v.paths])), { Light: [3, 2], Bold: [3, 2] });
  assert.equal(r.union[0].scope, 'all');
  assert.ok(!r.warnings.some((w) => /^incompatible/.test(w)));
  s.tools.commit(r.proposal);
  for (const m of ['m-light', 'm-bold']) assert.equal(s.font.glyphs.H.layers[m].paths.length, 2);
});

test('#76: a union whose paths changed after the preview needs a fresh one; an edit elsewhere does not', () => {
  const s = createSession({ font: hFont(), glyph: 'H', master: 'm-light' });
  const r = s.tools.edit(unionOf('this'), { why: 'Join', propose: true });
  s.tools.edit([{ op: 'moveNodes', args: { ids: ['n12'], dx: 5, dy: 0 } }], { why: 'Nudge the bar' });
  const before = s.font;
  assert.throws(() => s.tools.commit(r.proposal), (e) => e.code === 'stale-inputs' && /paths it joins in H changed since it was previewed/.test(e.message));
  assert.equal(s.font, before, 'nothing changed');
  s.tools.commit(r.proposal, { reject: true });
  // Negative control: moving the left stem (not an input) still rebases and accepts.
  const r2 = s.tools.edit(unionOf('this'), { why: 'Join', propose: true });
  s.tools.edit([{ op: 'moveNodes', args: { ids: ['n2'], dx: -5, dy: 0 } }], { why: 'Nudge the left stem' });
  s.tools.commit(r2.proposal);
  assert.equal(s.font.glyphs.H.layers['m-light'].paths.length, 2);
  assert.equal(s.font.glyphs.H.layers['m-light'].paths[0].points[0].x, -5);
});

test('#76: the stale-inputs refusal holds when the edit would be run again whole (a rename, a font op in the proposal)', () => {
  const renamed = createSession({ font: hFont(), glyph: 'H', master: 'm-light' });
  const r = renamed.tools.edit(unionOf('this'), { why: 'Join', propose: true });
  renamed.tools.edit([{ op: 'moveNodes', args: { ids: ['n12'], dx: 5, dy: 0 } }], { why: 'Nudge the bar' });
  renamed.tools.edit([{ op: 'renameGlyph', args: { glyph: 'H', to: 'Hh' } }], { why: 'Rename' });
  assert.throws(() => renamed.tools.commit(r.proposal), (e) => e.code === 'stale-inputs' && /in Hh changed/.test(e.message));
  const withFontOp = createSession({ font: hFont(), glyph: 'H', master: 'm-light' });
  const r2 = withFontOp.tools.edit([...unionOf('this'), { op: 'createGlyph', args: { glyph: 'X' } }], { why: 'Join and add X', propose: true });
  withFontOp.tools.edit([{ op: 'moveNodes', glyph: 'H', args: { ids: ['n12'], dx: 5, dy: 0 } }], { why: 'Nudge the bar' });
  assert.throws(() => withFontOp.tools.commit(r2.proposal), (e) => e.code === 'stale-inputs');
});

test('#76: the preview names the scope the edit resolves to, and a disjoint union reports no change', () => {
  const s = createSession({ font: hFont(), glyph: 'H', master: 'm-light' });
  const r = s.tools.edit([{ op: 'removeOverlap', args: { paths: ['p6', 'p11'] } }], { why: 'Join', propose: true, allMasters: false });
  assert.equal(r.union[0].scope, 'this');
  assert.deepEqual(r.union[0].masters.Bold, { paths: [3, 3], changed: false, overlapsLeft: true });
  s.tools.commit(r.proposal, { reject: true });
  const none = s.tools.edit([{ op: 'removeOverlap', args: { paths: ['p1', 'p6'] } }], { why: 'Join two stems that do not touch', propose: true });
  assert.equal(none.union[0].masters.Light.changed, false);
});

// ---------------------------------------------------------------- split and join a corner (#77)

test('splitCorner keeps the closed silhouette; an edge then moves alone; joinCorner solves the new corner', () => {
  const L = ell();
  const r = apply(L, 'splitCorner', { id: 'n5', distance: 20 });
  const P = r.layer.paths[0];
  assert.equal(P.closed, true);
  assert.equal(pathDirection(P), pathDirection(L.paths[0]));
  for (const y of [50, 99, 101, 150, 400]) assert.deepEqual(inkRuns(r.layer, { y }), inkRuns(L, { y }), `y ${y}`);
  for (const x of [50, 99, 101, 200]) assert.deepEqual(inkRuns(r.layer, { x }), inkRuns(L, { x }), `x ${x}`);
  const twin = r.info.created[0];
  // Move the vertical edge 20 right: the horizontal edge stays.
  const m = apply(r.layer, 'moveNodes', { ids: [twin, 'n6'], dx: 20, dy: 0 });
  const j = apply(m.layer, 'joinCorner', { ids: ['n5', twin] });
  assert.deepEqual(j.layer.paths[0].points.map((q) => [q.id, q.x, q.y]), [['n2', 0, 0], ['n3', 300, 0], ['n4', 300, 100], ['n5', 120, 100], ['n6', 120, 500], ['n7', 0, 500]]);
  // Split then join with no edit in between is the identity.
  assert.deepEqual(xy(apply(r.layer, 'joinCorner', { ids: ['n5', twin] }).layer), xy(L));
});

test('splitCorner refuses convex, covered convex, parallel and too-long cuts; joinCorner refuses a plain edge', () => {
  assert.throws(() => apply(ell(), 'splitCorner', { id: 'n3', distance: 20 }), /inside \(concave\)/);
  const covered = makeLayer('S', 'm1', 300, [rect(0, 0, 100, 100), rect(50, 50, 150, 150)]);
  assert.throws(() => apply(covered, 'splitCorner', { id: 'n4', distance: 20 }), /inside \(concave\)/);
  const straight = makeLayer('S', 'm1', 300, [{ closed: true, points: [[0, 0], [100, 0], [200, 0], [200, 100], [0, 100]] }]);
  assert.throws(() => apply(straight, 'splitCorner', { id: 'n3', distance: 20 }), /parallel/);
  assert.throws(() => apply(ell(), 'splitCorner', { id: 'n5', distance: 250 }), /as long as an edge/);
  assert.throws(() => apply(ell(), 'splitCorner', { id: 'n5', distance: 150 }), /would cross/);
  const trapezoid = makeLayer('T', 'm1', 300, [{ closed: true, points: [[0, 0], [300, 0], [250, 200], [50, 200]] }]);
  assert.throws(() => apply(trapezoid, 'joinCorner', { ids: ['n4', 'n5'] }), /not a crossover/);
});

test('splitCorner works on a counter: the corners of a clockwise hole are inside corners of the ink', () => {
  const box = makeLayer('O', 'm1', 400, [rect(0, 0, 400, 400), { closed: true, points: [[100, 100], [100, 300], [300, 300], [300, 100]] }]);
  const hole = box.paths[1].points.at(0).id;
  const r = apply(box, 'splitCorner', { id: hole, distance: 20 });
  for (const y of [50, 99, 101, 150, 299, 301]) assert.deepEqual(inkRuns(r.layer, { y }), inkRuns(box, { y }), `y ${y}`);
});

test('pen: a dragged first node closed by a different drag becomes a corner, by its own drag stays smooth', () => {
  const draw = (closeAt) => {
    const d = startDraft({ glyph: 'n', master: 'm1', at: { x: 0, y: 0 } });
    dragNode(d, { x: 50, y: 0 });
    addNode(d, { x: 100, y: 100 }); addNode(d, { x: 0, y: 100 });
    d.closing = true;
    dragNode(d, closeAt);
    return toStep(d, { closed: true }).args.points[0][2];
  };
  assert.equal(draw({ x: 30, y: 30 }), 'corner');
  assert.equal(draw({ x: 0, y: 0.5 }) , 'corner');
  // The closing drag pulls the incoming handle along the first node's own line: smooth.
  assert.equal(draw({ x: 40, y: 0 }), 'smooth');
});

test('pen: resuming an end and clicking the other end closes it with a line', () => {
  const base = makeLayer('n', 'm1', 300, [{ closed: false, points: [[0, 0], [100, 0], [100, 100]] }]);
  const end = base.paths[0].points.at(-1), start = base.paths[0].points.at(0);
  const d = startDraft({ glyph: 'n', master: 'm1', at: end, resume: { id: end.id, x: end.x, y: end.y, other: start } });
  d.closing = true;
  const step = toStep(d, { closed: true });
  assert.equal(apply(base, step.op, step.args).layer.paths[0].closed, true);
});

test('paste survives a master rename between copy and paste', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const r = runsAsSteps(s.font, s.glyph, new Set(s.layer.paths[0].points.map((q) => q.id)));
  const m = s.font.masters[0];
  s.tools.edit([{ op: 'setMaster', args: { master: m.name, name: 'Thin' } }], { why: 'rename' });
  assert.equal(s.font.masters[0].name, 'Thin');
  assert.doesNotThrow(() => s.canvas.commitSteps(r.steps, 'Paste'));
});

test('splitCorner that fails in one master changes no master', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.tools.edit([{ op: 'addPath', args: { points: [[1000, 0], [1300, 0], [1300, 100], [1100, 100], [1100, 500], [1000, 500]] } }], { why: 'L, clear of the n' });
  const id = s.layer.paths.at(-1).points.find((q) => q.x === 1100 && q.y === 100).id;
  // Make Bold's foot too short for a 50-unit cut: its right end moves 170 left there only.
  const bold = s.font.masters.find((m) => m.id !== s.state.master);
  const foot = s.layer.paths.at(-1).points.filter((q) => q.x === 1300).map((q) => q.id);
  s.tools.edit([{ op: 'moveNodes', master: bold.name, args: { ids: foot, dx: -170, dy: 0 } }], { why: 'shorter foot' });
  assert.doesNotThrow(() => registry.apply(s.layer, { op: 'splitCorner', args: { id, distance: 50 } }), 'the cut is fine in this master alone');
  const before = JSON.stringify(s.font.glyphs.n.layers);
  assert.throws(() => s.tools.edit([{ op: 'splitCorner', args: { id, distance: 50 } }], { why: 'split' }), /as long as an edge/);
  assert.equal(JSON.stringify(s.font.glyphs.n.layers), before);
});

// ---------------------------------------------------------------- Measure and tension (#64b, #64c)

test('measure: the H reads 160, gap 130, 160 at y 120; one 450 run at y 300; 150 at x 200', () => {
  const sl = inkSlice(H(), { y: 120 });
  assert.deepEqual(sl.runs.map((r) => r.width), [160, 160]);
  assert.deepEqual(sl.gaps.map((g) => g.width), [130]);
  assert.deepEqual(inkSlice(H(), { y: 300 }).runs.map((r) => r.width), [450]);
  const v = inkSlice(H(), { x: 200 });
  assert.equal(v.axis, 'x');
  assert.deepEqual(v.runs.map((r) => r.width), [150]);
});

test('measure overlay labels sit in screen space at any zoom, with the widths in font units', () => {
  const items = [{ kind: 'label', p: { x: 80, y: 120 }, text: '160', cls: 'probe-label' }, { kind: 'line', a: { x: 0, y: 120 }, b: { x: 160, y: 120 }, cls: 'probe-run' }];
  for (const z of [0.5, 2]) {
    const svg = overlayMarkup(items, (x, y) => ({ x: x * z, y: -y * z }));
    assert.match(svg, />160</);
    assert.match(svg, new RegExp(`x2="${160 * z}"`));
  }
});

test('tension: one handle resolves to its curve; setTension 0.65 sets both; parallel handles give a reason', () => {
  const L = ovalLayer();
  const t = tensionTarget(L, new Set(['h3']));
  assert.equal(t.segment, 's5');
  const r = apply(L, 'setTension', { segments: ['s5'], tension: 0.65 });
  const after = tensionTarget(r.layer, new Set(['h4']));
  assert.ok(Math.abs(after.tensions[0] - 0.65) < 1e-6 && Math.abs(after.tensions[1] - 0.65) < 1e-6);
  // The nodes stay put.
  assert.deepEqual(r.layer.paths[0].points.filter((q) => q.kind === 'node').map((q) => [q.x, q.y]), L.paths[0].points.filter((q) => q.kind === 'node').map((q) => [q.x, q.y]));
  const flat = makeLayer('f', 'm1', 300, [{ closed: false, points: [[0, 0], [50, 0, 'o'], [100, 0, 'o'], [150, 0]] }]);
  const seg = segmentsOf(flat.paths[0])[0];
  assert.equal(tunni(segmentCubic(flat.paths[0], seg)), null);
  assert.match(tensionTarget(flat, new Set([flat.paths[0].points[1].id])).error, /no Tunni point/);
  assert.equal(tensionTarget(L, new Set(['n2', 'n8'])), null);
});

// ---------------------------------------------------------------- anchors on the canvas

test('anchors: hit an anchor; dragging is one moveAnchor step in this master, and the anchor stays selected', async () => {
  const { hitAnchor } = await import('../src/canvas/hittest.js');
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.tools.edit([{ op: 'addAnchor', args: { name: 'top', x: 250, y: 700 } }], { why: 'anchor' });
  const a = s.layer.anchors.find((x) => x.name === 'top');
  assert.equal(hitAnchor(s.layer, { x: 253, y: 702 }, 6).id, a.id);
  assert.equal(hitAnchor(s.layer, { x: 300, y: 702 }, 6), null);
  const other = s.font.masters.find((m) => m.id !== s.state.master);
  const otherBefore = JSON.stringify(s.font.glyphs.n.layers[other.id].anchors);
  s.canvas.setSelection([a.id]);
  s.canvas.commitSteps([{ op: 'moveAnchor', args: { id: a.id, dx: 10, dy: -5 } }], 'Move anchor');
  const moved = s.layer.anchors.find((x) => x.id === a.id);
  assert.deepEqual([moved.x, moved.y], [260, 695]);
  assert.equal(JSON.stringify(s.font.glyphs.n.layers[other.id].anchors), otherBefore);
  assert.ok(s.state.selection.has(a.id));
  s.tools.history('undo');
  assert.deepEqual(((l) => [l.x, l.y])(s.layer.anchors.find((x) => x.id === a.id)), [250, 700]);
});

// ---------------------------------------------------------------- bounds, resize, corner key (#64, #77)

test('bounds: points and ink boxes differ when a handle reaches past the curve', async () => {
  const { selectionBounds } = await import('../src/canvas/selectionActions.js');
  const L = makeLayer('b', 'm1', 300, [{ closed: false, points: [[0, 0], [0, 200, 'o'], [100, 200, 'o'], [100, 0]] }]);
  const b = selectionBounds(L, new Set(L.paths[0].points.map((q) => q.id)));
  assert.equal(b.points.yMax, 200);
  assert.ok(Math.abs(b.ink.yMax - 150) < 1e-6, `ink top ${b.ink.yMax}`);
  assert.equal(selectionBounds(L, new Set([L.paths[0].points[0].id])), null);
});

test('resize: around a pivot by one transformPoints step; a zero span refuses another size and keeps its own', async () => {
  const { resizeStep } = await import('../src/canvas/selectionActions.js');
  const L = H();
  const stem = new Set(L.paths[0].points.map((q) => q.id));
  const step = resizeStep(L, stem, { width: 80, pivot: 'bottomLeft' });
  const r = apply(L, step.op, step.args);
  assert.deepEqual(r.layer.paths[0].points.map((q) => [q.x, q.y]), [[0, 0], [80, 0], [80, 700], [0, 700]]);
  assert.equal(JSON.stringify(r.layer.paths[1]), JSON.stringify(L.paths[1]));
  const c = apply(L, ...((st) => [st.op, st.args])(resizeStep(L, stem, { height: 350, pivot: 'center' })));
  assert.deepEqual(c.layer.paths[0].points.map((q) => q.y), [175, 175, 525, 525]);
  const edge = new Set(L.paths[0].points.filter((q) => q.x === 0).map((q) => q.id));
  assert.match(resizeStep(L, edge, { width: 50 }).error, /no width/);
  assert.deepEqual(resizeStep(L, edge, { width: 0 }).args.matrix.slice(0, 4), [1, 0, 0, 1], 'keeping a zero span is a no-op');
  assert.equal(resizeStep(L, stem, { width: 0 }).error, 'width must be more than 0');
  const same = resizeStep(L, edge, { height: 350, pivot: 'bottom' });
  assert.deepEqual(same.args.matrix.slice(0, 4), [1, 0, 0, 0.5]);
  assert.match(resizeStep(L, stem, { width: 50, pivot: 'middle' }).error, /pivot must be/);
});

test('corner key: one node splits, the crossover pair rejoins, anything else explains', async () => {
  const { cornerAction } = await import('../src/canvas/selectionActions.js');
  const L = ell();
  const split = cornerAction(L, new Set(['n5']));
  assert.deepEqual(split, { op: 'splitCorner', args: { id: 'n5', distance: 20 } });
  const r = apply(L, split.op, split.args);
  const twin = r.info.created[0];
  const join = cornerAction(r.layer, new Set([twin, 'n5']));
  assert.deepEqual(join, { op: 'joinCorner', args: { ids: ['n5', twin] } });
  assert.deepEqual(xy(apply(r.layer, join.op, join.args).layer), xy(L));
  assert.match(cornerAction(L, new Set(['n2', 'n5'])).error, /not neighbours/);
  assert.equal(cornerAction(L, new Set()), null);
});

test('resize brings the handles of selected nodes, and with all masters each master scales around its own pivot', async () => {
  const { resizeStep, resizeSteps } = await import('../src/canvas/selectionActions.js');
  const O = ovalLayer();
  const st = resizeStep(O, new Set(['n2', 'n5', 'n8', 'n11']), { width: 200, pivot: 'center' });
  assert.equal(st.args.ids.length, 12, 'the eight handles come with their nodes');
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const ids = new Set(s.layer.paths[0].points.map((q) => q.id));
  const [light, bold] = s.font.masters.map((m) => m.id);
  const box = (mid) => { const xs = s.font.glyphs.n.layers[mid].paths[0].points.map((q) => q.x); return [Math.min(...xs), Math.max(...xs)]; };
  const [l0, b0] = [box(light), box(bold)];
  const r = resizeSteps(s.font, s.glyph, ids, { width: (l0[1] - l0[0]) / 2, pivot: 'left' }, [light, bold]);
  s.canvas.commitSteps(r.steps, 'Set width of selection');
  const [l1, b1] = [box(light), box(bold)];
  assert.ok(Math.abs(l1[0] - l0[0]) < 1e-6 && Math.abs((l1[1] - l1[0]) - (l0[1] - l0[0]) / 2) < 1e-6, 'Light: half as wide, left edge kept');
  assert.ok(Math.abs(b1[0] - b0[0]) < 1e-6 && Math.abs((b1[1] - b1[0]) - (b0[1] - b0[0]) / 2) < 1e-6, 'Bold: half its own width, its own left edge kept');
  s.tools.history('undo');
  assert.deepEqual([box(light), box(bold)], [l0, b0]);
});

// ---------------------------------------------------------------- Compound fill (#64a)

test('fill: closed paths fill together as one nonzero compound path; open paths never fill', () => {
  // Two nested rectangles running the same way, and an open stroke.
  const layer = makeLayer('o', 'm1', 400, [rect(0, 0, 400, 500), rect(100, 100, 200, 300), { closed: false, points: [[0, 600], [400, 600]] }]);
  const [outer, inner, open] = layer.paths;
  assert.equal(pathDirection(outer), pathDirection(inner));
  const d = compoundFillD(layer.paths);
  assert.equal(d, pathToD(outer) + pathToD(inner));
  assert.ok(!d.includes(pathToD(open)));
  // Nonzero over the compound path: same direction means no counter, one run across.
  assert.deepEqual(inkRuns(layer, { y: 250 }), [[0, 400]]);
  const fixed = apply(layer, 'correctDirection', {}).layer;
  assert.notEqual(pathDirection(fixed.paths[0]), pathDirection(fixed.paths[1]));
  assert.equal(compoundFillD(fixed.paths), pathToD(fixed.paths[0]) + pathToD(fixed.paths[1]));
  assert.deepEqual(inkRuns(fixed, { y: 250 }), [[0, 100], [300, 400]]);
  // A missing inner path never makes a hole.
  const solid = makeLayer('o', 'm1', 400, [rect(0, 0, 400, 500)]);
  assert.deepEqual(inkRuns(solid, { y: 250 }), [[0, 400]]);
  assert.equal(compoundFillD([open]), '');
});

test('fill: the compound fill keeps one element under the strokes across live and not-live frames', () => {
  const group = () => {
    const g = { children: [], ownerDocument: null, appendChild(el) { this.children.push(el); } };
    g.ownerDocument = { createElementNS: (_ns, tag) => ({ tag, attrs: {}, setAttribute(k, v) { this.attrs[k] = String(v); }, remove() { g.children.splice(g.children.indexOf(this), 1); } }) };
    return g;
  };
  const gl = group(), go = group();
  const KL = createKeyed(gl), KO = createKeyed(go);
  const layer = makeLayer('o', 'm1', 400, [rect(0, 0, 400, 500), rect(100, 100, 200, 300), { closed: false, points: [[0, 600], [400, 600]] }]);
  const live = { paths: [layer.paths[0]] };
  drawOutline(KL, KO, layer, live, pathToD);
  const fill = gl.children[0];
  assert.equal(fill.attrs.class, 'outline live');
  assert.equal(fill.attrs.d, pathToD(layer.paths[0]));
  drawOutline(KL, KO, layer, null, pathToD);
  assert.equal(gl.children.length, 1);
  assert.equal(gl.children[0], fill, 'the same element, first in #outline, after leaving live');
  assert.equal(fill.attrs.class, 'outline-fill');
  assert.equal(fill.attrs.d, compoundFillD(layer.paths));
  assert.ok(go.children.every((el) => el.attrs['data-path'] && el.attrs.class.startsWith('outline')), 'every child of #outline itself is a stroke');
  // One path replaced (an edit): the fill is rebuilt; the same paths again write nothing.
  const moved = apply(layer, 'moveNodes', { ids: [layer.paths[1].points[0].id], dx: 10, dy: 0 }).layer;
  drawOutline(KL, KO, moved, null, pathToD);
  assert.equal(fill.attrs.d, compoundFillD(moved.paths));
  assert.equal(drawOutline(KL, KO, moved, null, pathToD), 0);
});

test('zones overlay (#78): bands for each zone with a line, and marks only for nodes inside (dot) or outside (ring) a zone', async () => {
  const { zoneMarks } = await import('../src/canvas/render.js');
  const { zonesOf } = await import('../src/core/checks.js');
  const master = { metrics: { capHeight: 700, xHeight: 500 }, zones: { capHeight: 16, baseline: -16, ascender: 12, bogus: 9 } };
  // ascender has no line in this master, and bogus is not a metric: neither draws.
  assert.deepEqual(zonesOf(master), [{ metric: 'capHeight', line: 700, zone: 16 }, { metric: 'baseline', line: 0, zone: -16 }]);
  const layer = makeLayer('H', 'm1', 600, [{ closed: true, points: [[10, 700], [20, 716], [30, 717], [40, -16], [50, -17], [60, 300]] }]);
  const marks = zoneMarks(layer, master).map((h) => [h.x, h.y, h.place, h.metric]);
  assert.deepEqual(marks, [[20, 716, 'inside', 'capHeight'], [30, 717, 'outside', 'capHeight'], [40, -16, 'inside', 'baseline'], [50, -17, 'outside', 'baseline']]);
  assert.deepEqual(zoneMarks(layer, { metrics: master.metrics }), [], 'a master with no zones marks nothing');
});

test("pen modifiers follow Glyphs' Draw tool: Option moves only the outgoing handle, Cmd only its length, Space the node", () => {
  const d = startDraft({ glyph: 'n', master: 'm1', at: { x: 0, y: 0 } });
  addNode(d, { x: 100, y: 0 });
  dragNode(d, { x: 150, y: 0 });
  const n = d.nodes[1];
  assert.deepEqual([n.in, n.out, n.smooth], [{ x: 50, y: 0 }, { x: 150, y: 0 }, true]);
  dragNode(d, { x: 100, y: 50 }, { alt: true });
  assert.deepEqual([n.in, n.out, n.smooth], [{ x: 50, y: 0 }, { x: 100, y: 50 }, false]);
  dragNode(d, { x: 140, y: 120 }, { cmd: true });
  // Same angle (straight up), new length: the pointer projected onto the handle's line.
  assert.deepEqual([n.in, n.out], [{ x: 50, y: 0 }, { x: 100, y: 120 }]);
  dragNode(d, { x: 0, y: 0 }, { move: { dx: 10, dy: -5 } });
  assert.deepEqual([n.x, n.y, n.in, n.out], [110, -5, { x: 60, y: -5 }, { x: 110, y: 115 }]);
});
