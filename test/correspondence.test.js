import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { registry } from '../src/ops/index.js';
import { runStepsOnGlyph } from '../src/core/compose.js';
import { correspondence } from '../src/core/correspondence.js';
import { glyphAt } from '../src/core/interpolate.js';
import { designAxes } from '../src/formats/designspace.js';
import { pathArea } from '../src/core/model.js';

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
  assert.deepEqual(f.repair, [{ op: 'setStartNode', args: { id: 'n3' }, glyph: 'stem', master: 'Bold', scope: 'this' }]);
  assert.deepEqual(f.masters, ['Bold']);
  const light = JSON.stringify(font.glyphs.stem.layers['m-light']);
  const boldPts = font.glyphs.stem.layers['m-bold'].paths[0].points.map(({ x, y }) => `${x},${y}`).sort();
  const g = runStepsOnGlyph(registry, font.glyphs.stem, 'm-bold', f.repair.map(({ op, args }) => ({ op, args })), { allMasters: false }).glyph;
  font.glyphs.stem = g;
  assert.equal(JSON.stringify(g.layers['m-light']), light, 'the reference master is untouched');
  assert.deepEqual(g.layers['m-bold'].paths[0].points.map(({ x, y }) => `${x},${y}`).sort(), boldPts, 'Bold keeps its coordinates');
  assert.ok(Math.abs(midArea(font) - 50000) < 1e-6, `midpoint area is ${midArea(font)}`);
  assert.deepEqual(correspondence(font, 'stem').masters[0].findings, [], 'nothing left to repair');
});

test('landmarks: a reversed contour is repaired by reversePath and keeps its winding elsewhere', () => {
  const reversed = [STEM[0], STEM[3], STEM[2], STEM[1]]; // clockwise, same start
  const font = stemFont([rect(reversed)]);
  const [f] = correspondence(font, 'stem').masters[0].findings;
  assert.equal(f.kind, 'direction');
  assert.deepEqual(f.repair, [{ op: 'reversePath', args: { path: 'p1' }, glyph: 'stem', master: 'Bold', scope: 'this' }]);
  font.glyphs.stem = runStepsOnGlyph(registry, font.glyphs.stem, 'm-bold', f.repair.map(({ op, args }) => ({ op, args })), { allMasters: false }).glyph;
  assert.ok(Math.abs(midArea(font) - 50000) < 1e-6);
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
  assert.deepEqual(r.masters[0].findings[0].repair, [{ op: 'setStartNode', args: { id: 'n3' }, glyph: 'stem', master: 'Light', scope: 'this' }]);
  assert.deepEqual(r.masters[0].findings[0].masters, ['Light']);
  assert.equal(JSON.stringify(t.font), before, 'read-only');
});

test('landmarks: swapped paths are reported as an order mismatch without a repair', () => {
  const left = [[0, 0], [100, 0], [100, 500], [0, 500]], right = [[300, 0], [400, 0], [400, 500], [300, 500]];
  const font = createSampleFont();
  font.glyphs.ll = { name: 'll', layers: {
    'm-light': { glyph: 'll', masterId: 'm-light', width: 400, paths: [rect(left, 'p1', 'a'), rect(right, 'p2', 'b')] },
    'm-bold': { glyph: 'll', masterId: 'm-bold', width: 400, paths: [rect(right, 'p1', 'a'), rect(left, 'p2', 'b')] },
  } };
  const m = correspondence(font, 'll').masters[0];
  assert.deepEqual(m.order, ['p2', 'p1']);
  assert.deepEqual(m.findings.map((f) => [f.kind, f.repair]), [['order', null]]);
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
