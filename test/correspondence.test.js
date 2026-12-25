import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { registry } from '../src/kernel/index.js';
import { runStepsOnGlyph } from '../src/core/compose.js';
import { correspondence } from '../src/core/correspondence.js';
import { glyphAt } from '../src/core/interpolate.js';
import { designAxes } from '../src/formats/designspace.js';
import { pathArea, makeLayer } from '../src/core/model.js';
import { checkCompatibility } from '../src/core/checks.js';

const rect = (pts, id = 'p1', prefix = 'n') => ({ id, closed: true, points: pts.map(([x, y], i) => ({ id: `${prefix}${i + 1}`, x, y, kind: 'node', nodeType: 'corner' })) });
const STEM = [[50, 0], [150, 0], [150, 500], [50, 500]]; // 100 x 500, counterclockwise from the lower left

/** The issue's G3 fixture: one 100 x 500 stem, Bold's copy starting two corners later. */
function stemFont(bold) {
  const font = createSampleFont();
  font.glyphs.stem = { name: 'stem', unicodes: [], layers: {
    'm-light': { glyph: 'stem', masterId: 'm-light', width: 200, paths: [rect(STEM)] },
    'm-bold': { glyph: 'stem', masterId: 'm-bold', width: 200, paths: bold },
  } };
  return font;
}
const midArea = (font) => pathArea(glyphAt(font, 'stem', { wght: 500 }, { axes: designAxes(font) }).layer.paths[0]);

test('landmarks: a two-corner rotation is found, and its one-master repair recovers the midpoint', () => {
  const rotated = [STEM[2], STEM[3], STEM[0], STEM[1]];
  const font = stemFont([rect(rotated)]);
  assert.ok(Math.abs(midArea(font)) < 1e-9, 'the negative control: the midpoint collapses before the repair');
  const r = correspondence(font, 'stem');
  const [f] = r.masters[0].findings;
  assert.equal(f.kind, 'start');
  assert.deepEqual(f.repair, [
    { op: 'setStartNode', args: { id: 'n3' }, glyph: 'stem', master: 'Bold', scope: 'this' },
    { op: 'renamePoints', args: { path: 'p1', map: { n3: 'n1', n4: 'n2', n1: 'n3', n2: 'n4' } }, glyph: 'stem', master: 'Bold', scope: 'this' },
  ]);
  assert.deepEqual(f.masters, ['Bold']);
  const light = JSON.stringify(font.glyphs.stem.layers['m-light']);
  const boldPts = font.glyphs.stem.layers['m-bold'].paths[0].points.map(({ x, y }) => `${x},${y}`).sort();
  const g = runStepsOnGlyph(registry, font.glyphs.stem, 'm-bold', f.repair.map(({ op, args }) => ({ op, args })), { allMasters: false }).glyph;
  font.glyphs.stem = g;
  assert.equal(JSON.stringify(g.layers['m-light']), light, 'the reference master is untouched');
  assert.deepEqual(g.layers['m-bold'].paths[0].points.map(({ x, y }) => `${x},${y}`).sort(), boldPts, 'Bold keeps its coordinates');
  assert.ok(Math.abs(midArea(font) - 50000) < 1e-6, `midpoint area is ${midArea(font)}`);
  assert.deepEqual(correspondence(font, 'stem').masters[0].findings, [], 'nothing left to repair');
  // The ids line up with Light's again: each id names the same corner in both masters (#65).
  const ids = (m) => g.layers[m].paths[0].points.map((q) => q.id);
  assert.deepEqual(ids('m-bold'), ids('m-light'));
  assert.deepEqual(g.layers['m-bold'].paths[0].points.map((q) => [q.id, q.x, q.y]), [['n1', 50, 0], ['n2', 150, 0], ['n3', 150, 500], ['n4', 50, 500]]);
});

test('landmarks: a reversed contour is repaired by reversePath and keeps its winding elsewhere', () => {
  const reversed = [STEM[0], STEM[3], STEM[2], STEM[1]]; // clockwise, same start
  const font = stemFont([rect(reversed)]);
  const [f] = correspondence(font, 'stem').masters[0].findings;
  assert.equal(f.kind, 'direction');
  assert.deepEqual(f.repair, [
    { op: 'reversePath', args: { path: 'p1' }, glyph: 'stem', master: 'Bold', scope: 'this' },
    { op: 'renamePoints', args: { path: 'p1', map: { n4: 'n2', n2: 'n4' } }, glyph: 'stem', master: 'Bold', scope: 'this' },
  ]);
  font.glyphs.stem = runStepsOnGlyph(registry, font.glyphs.stem, 'm-bold', f.repair.map(({ op, args }) => ({ op, args })), { allMasters: false }).glyph;
  assert.ok(Math.abs(midArea(font) - 50000) < 1e-6);
});

test('landmarks: an open path that runs the other way in one master is reported and repaired there, as check sees it (#526)', () => {
  // An arm: a line, then a curve in the second case, whose node and handle pattern lines up only in reverse.
  const arm = [[0, 0], [300, 40], [320, 400]], hook = [[0, 0], [300, 0], [380, 0, 'o'], [420, 60, 'o'], [420, 200]];
  for (const points of [arm, hook]) {
    const bold = points.map(([x, y, ...k]) => [x * 1.1, y + 10, ...k]).reverse();
    const font = stemFont([{ closed: false, points }]);
    const g = font.glyphs.stem, light = 'm-light', heavy = 'm-bold';
    g.layers[light] = makeLayer('stem', light, 500, [{ closed: false, points }]);
    g.layers[heavy] = makeLayer('stem', heavy, 500, [{ closed: false, points: bold }]);
    assert.ok(checkCompatibility(g.layers).length, 'check reports it');
    const { findings } = correspondence(font, 'stem').masters[0];
    assert.equal(findings.length, 1);
    assert.deepEqual([findings[0].kind, findings[0].problem], ['direction', 'p1 runs the other way from p1']);
    assert.deepEqual(findings[0].repair.map((st) => st.op), ['reversePath', 'renamePoints'], 'an open path takes no new start');
    const fixed = { ...font, glyphs: { ...font.glyphs, stem: runStepsOnGlyph(registry, g, heavy, findings[0].repair.map(({ op, args }) => ({ op, args })), { allMasters: false }).glyph } };
    assert.deepEqual(checkCompatibility(fixed.glyphs.stem.layers), []);
    assert.deepEqual(correspondence(fixed, 'stem').masters[0].findings, []);
    assert.deepEqual(fixed.glyphs.stem.layers[heavy].paths[0].points.map((p) => p.id), g.layers[light].paths[0].points.map((p) => p.id));
    assert.deepEqual(fixed.glyphs.stem.layers[light], g.layers[light]);
  }
});

/** The stem glyph as one open path a master. @param {any[][]} light @param {any[][]} bold */
function openFont(light, bold) {
  const font = stemFont([]);
  font.glyphs.stem.layers = Object.fromEntries([['m-light', light], ['m-bold', bold]].map(([m, points]) => [m, makeLayer('stem', m, 500, [{ closed: false, points }])]));
  return font;
}
const boldFindings = (font, glyph = 'stem') => correspondence(font, glyph).masters[0].findings;

test('landmarks: an open path reversed in one master is found also where a node is a corner in one master only (#526, self-review)', () => {
  const arm = [[0, 0], [300, 40], [320, 400]];
  const font = openFont(arm, [...arm].reverse());
  font.glyphs.stem.layers['m-bold'].paths[0].points[1].nodeType = 'smooth';
  assert.deepEqual(boldFindings(font).map((f) => [f.kind, f.repair[0].op]), [['direction', 'reversePath']]);
});

test('landmarks: open paths drawn the same way are never offered a reversal (#526, self-review)', () => {
  // A line then a curve, and a curve then a line, both from left to right: the patterns line up only in reverse.
  const lineFirst = [[0, 0], [300, 0], [400, 60, 'o'], [500, 60, 'o'], [600, 0]], curveFirst = [[0, 0], [100, 60, 'o'], [200, 60, 'o'], [300, 0], [600, 0]];
  const [f, ...rest] = boldFindings(openFont(lineFirst, curveFirst));
  assert.deepEqual([f.kind, f.repair, rest.length], ['points', null, 0]);
  assert.match(f.why, /segment types differ/);
  assert.deepEqual(boldFindings(openFont(lineFirst, lineFirst.slice(0, 2))).map((x) => [x.kind, x.why]), [['points', 'point counts differ']]);
  const empty = openFont([], []);
  for (const l of Object.values(empty.glyphs.stem.layers)) l.paths = [{ id: 'p1', closed: false, points: [] }];
  assert.deepEqual(boldFindings(empty), [], 'a path with no points is nothing to pair');
});

test('landmarks: no reversal is offered for a path elsewhere in the order, nor for a profile drawn on another glyph (#526, self-review)', () => {
  // A on the left runs up, B on the right runs down; Bold holds them as B, A with A turned, and a third path that fits nothing.
  const at = (x, up) => ({ closed: false, points: (up ? [0, 100, 300] : [300, 100, 0]).map((y) => [x, y]) });
  const font = stemFont([]);
  const square = [[200, 0], [300, 0], [300, 300], [200, 300]];
  font.glyphs.stem.layers = {
    'm-light': makeLayer('stem', 'm-light', 600, [at(0, true), at(500, false), { closed: true, points: square }]),
    'm-bold': makeLayer('stem', 'm-bold', 600, [at(500, false), at(0, false), { closed: true, points: [...square, [200, 150]] }]),
  };
  const turned = boldFindings(font).filter((f) => f.kind === 'direction');
  assert.equal(turned.length, 1);
  assert.equal(turned[0].repair, null);
  assert.match(turned[0].why, /sits elsewhere in the path order/);
  const arm = [[0, 0], [300, 40], [320, 400]];
  for (const by of ['name', 'id']) {
    const profile = openFont(arm, [...arm].reverse());
    profile.glyphs.stem.id = 'g-stem';
    profile.glyphs.n.layers['m-bold'].treatments = [{ id: 't1', type: 'cornerComponent', target: { node: 'n1' }, params: { source: by === 'id' ? 'g-stem' : 'stem' } }];
    const [f] = boldFindings(profile);
    assert.deepEqual([f.kind, f.repair], ['direction', null]);
    assert.match(f.why, /stem is drawn at corners or line ends of n in Bold/);
  }
});

test('landmarks: tied candidates, differing point counts and open paths get no repair', () => {
  // A diamond against a square: each corner sits as near one neighbour as the other, so two starts tie.
  const font = createSampleFont();
  const sq = [[0, 0], [100, 0], [100, 100], [0, 100]];
  const diamond = [[50, 100], [0, 50], [50, 0], [100, 50]];
  font.glyphs.sq = { name: 'sq', layers: { 'm-light': { glyph: 'sq', masterId: 'm-light', width: 100, paths: [rect(sq)] }, 'm-bold': { glyph: 'sq', masterId: 'm-bold', width: 100, paths: [rect(diamond)] } } };
  const tied = correspondence(font, 'sq').masters[0].findings;
  assert.ok(tied.length && tied.every((f) => f.repair === null && /tied/.test(f.why)), JSON.stringify(tied));
  const short = stemFont([rect(STEM.slice(0, 3))]);
  assert.deepEqual(correspondence(short, 'stem').masters[0].findings.map((f) => [f.kind, f.repair]), [['points', null]]);
  const open = stemFont([{ ...rect(STEM), closed: false }]);
  assert.deepEqual(correspondence(open, 'stem').masters[0].findings.map((f) => [f.kind, f.repair]), [['paths', null]]);
});

test('landmarks: the sample font is compatible, and the tool, CLI and font agree', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  for (const g of ['n', 'o', 'v']) assert.equal((await runCommand(s, `landmarks ${g}`)).count, 0, g);
  const font = stemFont([rect([STEM[2], STEM[3], STEM[0], STEM[1]])]);
  const t = createSession({ font, glyph: 'stem' });
  const before = JSON.stringify(t.font);
  const r = await runCommand(t, 'landmarks stem --reference Bold');
  assert.equal(r.reference, 'Bold');
  assert.deepEqual(r.masters[0].findings[0].repair.map((st) => [st.op, st.master, st.scope]), [['setStartNode', 'Light', 'this'], ['renamePoints', 'Light', 'this']]);
  assert.deepEqual(r.masters[0].findings[0].repair[0].args, { id: 'n3' });
  assert.deepEqual(r.masters[0].findings[0].masters, ['Light']);
  assert.equal(JSON.stringify(t.font), before, 'read-only');
});

test('landmarks: swapped paths with ids that are not point ids are reported as an order mismatch without a repair', () => {
  const left = [[0, 0], [100, 0], [100, 500], [0, 500]], right = [[300, 0], [400, 0], [400, 500], [300, 500]];
  const font = createSampleFont();
  font.glyphs.ll = { name: 'll', layers: {
    'm-light': { glyph: 'll', masterId: 'm-light', width: 400, paths: [rect(left, 'p1', 'a'), rect(right, 'p2', 'b')] },
    'm-bold': { glyph: 'll', masterId: 'm-bold', width: 400, paths: [rect(right, 'p1', 'a'), rect(left, 'p2', 'b')] },
  } };
  const m = correspondence(font, 'll').masters[0];
  assert.deepEqual(m.order, ['p2', 'p1']);
  assert.deepEqual(m.findings.map((f) => [f.kind, f.repair]), [['order', null]]);
  assert.match(m.findings[0].why, /cannot take the id/);
});

test('landmarks: the repair goes through edit as a one-master proposal, and undo restores the start', async () => {
  const font = stemFont([rect([STEM[2], STEM[3], STEM[0], STEM[1]])]);
  const s = createSession({ font, glyph: 'stem' });
  const light = JSON.stringify(s.font.glyphs.stem.layers['m-light']);
  const report = await runCommand(s, 'landmarks stem');
  assert.equal(report.repairs.length, 1);
  // The CLI line the report gives is the edit a transcript replays.
  const proposed = await runCommand(s, report.cli[0]);
  assert.ok(proposed.proposal, 'a one-master structural edit is always a proposal');
  assert.match(proposed.reason, /one master only/);
  assert.ok(Math.abs(midArea(s.font)) < 1e-9, 'nothing changes before accept');
  await runCommand(s, `accept ${proposed.proposal}`);
  assert.ok(Math.abs(midArea(s.font) - 50000) < 1e-6, `midpoint area is ${midArea(s.font)}`);
  assert.equal(JSON.stringify(s.font.glyphs.stem.layers['m-light']), light, 'Light is untouched');
  assert.equal((await runCommand(s, 'landmarks stem')).count, 0);
  await runCommand(s, 'undo');
  assert.equal(s.font.glyphs.stem.layers['m-bold'].paths[0].points[0].id, 'n1', 'undo puts the old start back');
  assert.ok(Math.abs(midArea(s.font)) < 1e-9);
});

// Rule C3: renamePoints is pure, so two fresh sessions replaying the same transcript end with equal
// fonts, including the id epoch, which the saved .glif holds (#1034).
test('#65: two fresh sessions running the same repair and rename give equal fonts', async () => {
  const { writeGlif } = await import('../src/store/glif.js');
  const replay = async () => {
    const s = createSession({ font: stemFont([rect([STEM[2], STEM[3], STEM[0], STEM[1]])]), glyph: 'stem' });
    const report = await runCommand(s, 'landmarks stem');
    await runCommand(s, `accept ${(await runCommand(s, report.cli[0])).proposal}`);
    return s.font;
  };
  const a = await replay(), b = await replay();
  const bold = (f) => f.glyphs.stem.layers['m-bold'];
  assert.ok(bold(a).idEpoch, 'the rename set an id epoch');
  // Glyph ids are fresh ULIDs per font, so they are left out; everything the ops wrote must match.
  const body = (f) => JSON.stringify(Object.values(f.glyphs).map(({ id, ...g }) => g));
  assert.equal(body(a), body(b));
  const glif = writeGlif(a.glyphs.stem, bold(a), { isDefault: false });
  assert.ok(glif.includes(`<string>${bold(a).idEpoch}</string>`), 'the epoch is saved');
  assert.ok(!writeGlif(a.glyphs.stem, a.glyphs.stem.layers['m-light'], { isDefault: false }).includes('idEpoch'), 'Light was not renamed');
});

// #65: the repair renames the repaired master's point ids to the reference's, so a saved project
// lines up by id again, and ids that were held before (a selection, an open proposal) are let go.
test('#65: repair and rename as one accepted edit; Light byte-identical; reopen with no id warning; an all-master move moves the same corner', async () => {
  const { writeSources, readSources } = await import('../src/store/ufo.js');
  const font = stemFont([rect([STEM[2], STEM[3], STEM[0], STEM[1]])]);
  const s = createSession({ font, glyph: 'stem', master: 'm-bold' });
  const light = JSON.stringify(s.font.glyphs.stem.layers['m-light']);
  // Before: the saved project reports the id order problem for this glyph.
  const reopen = (f = s.font) => { const w = writeSources(f, 'src'); return readSources(w.files, w.designspace); };
  const report = await runCommand(s, 'landmarks stem');
  // Negative control: the repair without the rename (as before #65) saves ids in another order than Light's.
  const startOnly = report.repairs[0].steps.filter((st) => st.op !== 'renamePoints').map(({ op, args }) => ({ op, args }));
  const unrenamed = { ...s.font, glyphs: { ...s.font.glyphs, stem: runStepsOnGlyph(registry, s.font.glyphs.stem, 'm-bold', startOnly, { allMasters: false }).glyph } };
  assert.ok(reopen(unrenamed).report.problems.some((p) => p.glyph === 'stem' && /node ids differ/.test(p.problem)), 'negative control: without the rename, reopening reports the id order');
  s.canvas.setSelection(['n1']);
  const other = s.tools.edit([{ op: 'moveNodes', glyph: 'stem', args: { ids: ['n2'], dx: 5, dy: 0 } }], { why: 'An edit made before the repair', propose: true });
  const proposed = await runCommand(s, report.cli[0]);
  await runCommand(s, `accept ${proposed.proposal}`);
  assert.ok(Math.abs(midArea(s.font) - 50000) < 1e-6);
  assert.equal(JSON.stringify(s.font.glyphs.stem.layers['m-light']), light, 'Light is byte-identical');
  const bold = s.font.glyphs.stem.layers['m-bold'].paths[0];
  assert.deepEqual(bold.points.map((q) => [q.id, q.x, q.y]), [['n1', 50, 0], ['n2', 150, 0], ['n3', 150, 500], ['n4', 50, 500]], 'Bold keeps its coordinates and winding, with Light\'s ids');
  // Held ids are let go: the selection named the corner n1 was before; the open proposal is stale.
  assert.equal(s.state.selection.size, 0, 'the selection is cleared');
  assert.throws(() => s.tools.commit(other.proposal), (e) => e.code === 'stale-ids');
  s.tools.commit(other.proposal, { reject: true });
  // Save and reopen: no id order warning for this glyph.
  const after = reopen();
  assert.deepEqual(after.report.problems.filter((p) => p.glyph === 'stem'), []);
  // The lower-left corner, moved in every master, is the same corner in both.
  s.tools.edit([{ op: 'moveNodes', glyph: 'stem', args: { ids: ['n1'], dx: -10, dy: 0 }, allMasters: true }], { why: 'Move the lower left out' });
  for (const m of ['m-light', 'm-bold']) assert.deepEqual(s.font.glyphs.stem.layers[m].paths[0].points.find((q) => q.id === 'n1'), { id: 'n1', x: 40, y: 0, kind: 'node', nodeType: 'corner' }, m);
  // Separate undo: first the move, then the repair (the old start and ids).
  await runCommand(s, 'undo');
  assert.equal(s.font.glyphs.stem.layers['m-bold'].paths[0].points[0].x, 50);
  await runCommand(s, 'undo');
  assert.deepEqual(s.font.glyphs.stem.layers['m-bold'].paths[0].points.map((q) => [q.id, q.x, q.y])[0], ['n1', 150, 500], 'the old start and ids are back');
  assert.ok(Math.abs(midArea(s.font)) < 1e-9);
});

test('#65: a junction treatment on the path, a clash with another path\'s ids or a tie keeps the report read-only', () => {
  const font = stemFont([rect([STEM[2], STEM[3], STEM[0], STEM[1]])]);
  font.glyphs.stem.layers['m-bold'].treatments = [{ id: 't1', type: 'inkTrap', target: { junction: 'nx3x9' }, params: {} }];
  const [f] = correspondence(font, 'stem').masters[0].findings;
  assert.equal(f.repair, null);
  assert.match(f.why, /treatment t1 sits at junction nx3x9/);
  // Another path in Bold already holds an id the rename would give.
  const clash = stemFont([rect([STEM[2], STEM[3], STEM[0], STEM[1]], 'p1', 'm'), rect([[300, 0], [400, 0], [400, 100], [300, 100]], 'p2')]);
  clash.glyphs.stem.layers['m-light'].paths.push(rect([[300, 0], [400, 0], [400, 100], [300, 100]], 'p2', 'k'));
  const g = correspondence(clash, 'stem').masters[0].findings.find((x) => x.path === 'p1');
  assert.equal(g.repair, null);
  assert.match(g.why, /used by another path/);
});

test('#65: a reversed repair with a stroke ending or junction treatment on the path, or smart layers, stays read-only', () => {
  const reversed = [STEM[0], STEM[3], STEM[2], STEM[1]];
  const end = stemFont([rect(reversed)]);
  end.glyphs.stem.layers['m-bold'].treatments = [{ id: 't1', type: 'serif', target: { ending: 's2' }, params: {} }];
  const [f] = correspondence(end, 'stem').masters[0].findings;
  assert.equal(f.repair, null);
  assert.match(f.why, /reversing p1 changes which segment that names/);
  // A node target follows its node through a reversal, so it does not block.
  const node = stemFont([rect(reversed)]);
  node.glyphs.stem.layers['m-bold'].treatments = [{ id: 't1', type: 'inkTrap', target: { node: 'n2' }, params: {} }];
  assert.ok(correspondence(node, 'stem').masters[0].findings[0].repair);
  const smart = stemFont([rect([STEM[2], STEM[3], STEM[0], STEM[1]])]);
  smart.glyphs.stem.smartLayers = { 'm-bold': [{ glyph: 'stem', masterId: 'm-bold', smartId: 'wide', paths: [] }] };
  assert.match(correspondence(smart, 'stem').masters[0].findings[0].why, /smart layers/);
});

test('#65: after a rename, a find highlight and a result set made before it are let go; a later rename is never mistaken for an undone one', async () => {
  const font = stemFont([rect([STEM[2], STEM[3], STEM[0], STEM[1]])]);
  const s = createSession({ font, glyph: 'stem', master: 'm-bold' });
  const found = await s.tools.find('stem / Bold >> node');
  assert.ok(found.count > 0 && s.state.highlight);
  const repair = (await runCommand(s, 'landmarks stem')).cli[0];
  const p = await runCommand(s, repair);
  await runCommand(s, `accept ${p.proposal}`);
  assert.equal(s.state.highlight, null, 'the highlight is dropped with no selection held before');
  const set = s.state.sets.get(found.handle);
  assert.equal(set.ids.length, 0, 'the result set no longer names the renamed points');
  // Propose at the repaired ids, undo the repair, rename differently, accept: refused, not landed elsewhere.
  const moved = s.tools.edit([{ op: 'moveNodes', glyph: 'stem', args: { ids: ['n1'], dx: -10, dy: 0 } }], { why: 'Move the lower left', propose: true });
  await runCommand(s, 'undo');
  s.tools.edit([{ op: 'renamePoints', glyph: 'stem', args: { path: 'p1', map: { n1: 'n2', n2: 'n1' } } }], { why: 'Another renaming' });
  await runCommand(s, 'accept');
  assert.throws(() => s.tools.commit(moved.proposal), (e) => e.code === 'stale-ids');
});

