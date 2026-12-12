// The Masters scene's inspector (GitHub issue #65): the read-only report, its CLI spelling,
// the guides the stage draws, and the pane's text. The repair itself is tested in correspondence.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { inspection, inspectionInView } from '../src/core/inspection.js';
import { inspectGuides, guideToSVG } from '../src/canvas/inspectGuides.js';
import { masterEntries } from '../src/core/scenes.js';
import { midpointLines, pointText } from '../src/ui/panels/masters.js';
import { escapeHtml } from '../src/core/html.js';

const rect = (pts, id = 'p1') => ({ id, closed: true, points: pts.map(([x, y], i) => ({ id: `n${i + 1}`, x, y, kind: 'node', nodeType: 'corner' })) });
const STEM = [[50, 0], [150, 0], [150, 500], [50, 500]];
const ROTATED = [STEM[2], STEM[3], STEM[0], STEM[1]];

/** The issue's G3 fixture: a 100 x 500 stem, Bold's copy starting two corners later. */
function stemFont(bold = [rect(ROTATED)]) {
  const font = createSampleFont();
  font.glyphs.stem = { name: 'stem', unicodes: [], layers: {
    'm-light': { glyph: 'stem', masterId: 'm-light', width: 200, paths: [rect(STEM)] },
    'm-bold': { glyph: 'stem', masterId: 'm-bold', width: 200, paths: bold },
  } };
  return font;
}

test('inspector: the rotated stem shows its collapse, the displaced corners and the pair of a selected node', () => {
  const r = inspection(stemFont(), 'stem', { current: 'm-bold', select: 'n3' });
  assert.equal(r.reference.name, 'Light');
  assert.equal(r.compare.name, 'Bold');
  assert.deepEqual(r.findings.map((f) => f.kind), ['start']);
  assert.deepEqual(Object.keys(r.displaced).sort(), ['n1', 'n2', 'n3', 'n4']);
  const [mid] = r.midpoint.paths;
  assert.equal(mid.area, 0, 'the actual midpoint collapses');
  assert.deepEqual(mid.areas, [50000, 50000]);
  assert.equal(mid.collapsed, true);
  // First nodes and direction: Bold starts at the upper right and runs left; Light at the lower left, running right.
  assert.deepEqual(r.sources['m-bold'][0].first, { id: 'n1', x: 150, y: 500 });
  assert.deepEqual(r.sources['m-bold'][0].heading, { dx: -1, dy: 0 });
  assert.deepEqual(r.sources['m-light'][0].heading, { dx: 1, dy: 0 });
  assert.deepEqual(r.sources['m-light'][0].segments.map((s) => s.type), ['line', 'line', 'line', 'line']);
  // n3 in Bold sits at the lower left, pairs by position with Light's upper right, and its shape fits Light's n1.
  assert.deepEqual(r.node.point, { address: 'stem/Bold/p1/n3', x: 50, y: 0 });
  assert.deepEqual(r.node.pairsWith, { address: 'stem/Light/p1/n3', x: 150, y: 500 });
  assert.deepEqual(r.node.fits, { address: 'stem/Light/p1/n1', x: 50, y: 0 });
  // From the reference's side: Light's n1 pairs with Bold's n1 (upper right); the corner that fits is Bold's n3.
  const back = inspection(stemFont(), 'stem', { current: 'm-light', select: 'n1' }).node;
  assert.deepEqual(back.pairsWith, { address: 'stem/Bold/p1/n1', x: 150, y: 500 });
  assert.deepEqual(back.fits, { address: 'stem/Bold/p1/n3', x: 50, y: 0 });
});

test('inspector: a compatible stem has no finding, no displaced point, and a full midpoint', () => {
  const r = inspection(stemFont([rect(STEM)]), 'stem', { current: 'm-light', select: 'n2' });
  assert.equal(r.compare.name, 'Bold', 'auto picks the other master when the reference is in view');
  assert.deepEqual(r.findings, []);
  assert.deepEqual(r.displaced, {});
  assert.equal(r.midpoint.paths[0].area, 50000);
  assert.equal(r.midpoint.paths[0].collapsed, false);
  assert.equal(r.node.fits, null);
});

test('inspector: paths it cannot blend stay listed with the reason', () => {
  const extra = [rect(STEM), rect([[300, 0], [400, 0], [400, 100]], 'p2')];
  const r = inspection(stemFont(extra), 'stem', { current: 'm-bold' });
  assert.deepEqual(r.midpoint.paths, []);
  assert.match(r.midpoint.omitted[0].reason, /1 path in Light, 2 in Bold/);
  assert.deepEqual(r.midpoint.omitted.map((o) => [o.master, o.path]), [['Light', 'p1'], ['Bold', 'p1'], ['Bold', 'p2']], 'a path only Bold draws is named too');
  const font = stemFont(extra);
  font.glyphs.stem.layers['m-light'] = { ...font.glyphs.stem.layers['m-light'], paths: [] };
  const empty = inspection(font, 'stem', { current: 'm-bold' });
  assert.deepEqual(empty.midpoint.omitted.map((o) => [o.master, o.path]), [['Bold', 'p1'], ['Bold', 'p2']]);
  const g = inspectGuides(empty, { inspect: { segments: false, landmarks: false }, master: 'm-bold', entries: masterEntries(font, 'stem', 'm-bold'), width: 200, widths: { 'm-light': 200, 'm-bold': 200 } });
  assert.equal(g.guides.filter((x) => x.cls === 'insp-omitted').length, 7, "Bold's paths drawn dashed in the midpoint's place when Light has none");
  assert.ok(g.labels.some((l) => l.text === '2 paths left out'));
  const fewer = inspection(stemFont([rect([[50, 0], [150, 0], [150, 500]])]), 'stem', { current: 'm-bold' });
  assert.match(fewer.midpoint.omitted[0].reason, /4 points in Light, 3 in Bold/);
  const lines = midpointLines(fewer);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].warn, true);
  assert.match(lines[0].text, /^p1 left out: 4 points/);
});

test('inspector: the CLI switches it, picks a source, and never changes the font', async () => {
  const font = stemFont();
  const s = createSession({ font, glyph: 'stem', master: 'm-bold' });
  const before = s.font;
  assert.equal(s.state.scene, 'letter');
  await runCommand(s, 'scene inspect segments off');
  assert.equal(s.state.scene, 'masters', 'any inspect switch that turns it on opens Masters');
  await runCommand(s, 'scene inspect off');
  s.canvas.setScene('letter');
  const on = await runCommand(s, 'scene inspect on');
  assert.equal(s.state.scene, 'masters');
  assert.equal(on.compare, 'Bold');
  assert.deepEqual(on.findings.map((f) => [f.kind, f.repair]), [['start', true]]);
  assert.equal(on.midpoint[0].collapsed, true);
  await assert.rejects(runCommand(s, 'scene inspect compare Light'), /default master/);
  await assert.rejects(runCommand(s, 'scene inspect compare Heavy'), /No master Heavy/);
  assert.equal((await runCommand(s, 'scene inspect compare Bold')).inspect.compare, 'Bold');
  assert.equal((await runCommand(s, 'scene inspect segments off')).inspect.segments, false);
  assert.equal((await runCommand(s, 'scene inspect segments on')).inspect.segments, true);
  assert.equal((await runCommand(s, 'scene inspect segments off')).inspect.segments, false);
  assert.equal((await runCommand(s, 'scene inspect landmarks off')).inspect.landmarks, false);
  await assert.rejects(runCommand(s, 'scene inspect landmarks maybe'), /on or off/);
  s.canvas.setSelection(['n3']);
  assert.equal((await runCommand(s, 'scene inspect')).node.fits.address, 'stem/Light/p1/n1');
  assert.equal(s.font, before, 'the font record is the same object: nothing was edited');
  assert.equal(s.state.undoStack.length, 0);
  assert.deepEqual(await runCommand(s, 'scene inspect off'), { inspect: null });
});

test('inspector: a comparison source that stops fitting falls back to auto', () => {
  const font = stemFont();
  const st = { glyph: 'stem', master: 'm-light', selection: new Set(), inspect: { compare: 'm-gone' } };
  assert.equal(inspectionInView(font, st).compare.name, 'Bold');
});

test('inspector guides: first nodes, arrows and order on both sources, displaced rings on the comparison, and the midpoint after the masters', () => {
  const font = stemFont();
  const r = inspection(font, 'stem', { current: 'm-bold' });
  const entries = masterEntries(font, 'stem', 'm-bold');
  const widths = { 'm-light': 200, 'm-bold': 200 };
  const g = inspectGuides(r, { inspect: { segments: true, landmarks: true }, master: 'm-bold', entries, width: 200, metrics: { descender: -200 }, widths });
  const light = entries.find((e) => e.master === 'm-light').offset;
  const firsts = g.guides.filter((x) => x.cls === 'insp-first');
  assert.deepEqual(firsts.map((x) => [x.x, x.y]).sort(), [[150, 500], [50 + light, 0]].sort(), 'Bold in view at 0, Light at its offset');
  assert.equal(g.guides.filter((x) => x.shape === 'arrow').length, 2);
  assert.equal(g.guides.filter((x) => x.cls === 'insp-displaced').length, 4);
  assert.equal(g.guides.filter((x) => x.cls.startsWith('insp-seg')).length, 8);
  assert.equal(g.context.length, 1);
  assert.match(g.context[0].cls, /midpoint collapsed/);
  assert.ok(g.box.xMin > 200, 'the midpoint sits after the last master, outside every entry a click switches to');
  assert.ok(g.labels.some((l) => l.text === 'collapses here'));
  // Each switch on its own.
  const quiet = inspectGuides(r, { inspect: { segments: false, landmarks: true }, master: 'm-bold', entries, width: 200, widths });
  assert.equal(quiet.guides.filter((x) => x.cls.startsWith('insp-seg')).length, 0);
  assert.equal(quiet.guides.filter((x) => x.cls === 'insp-displaced').length, 4);
  const noMarks = inspectGuides(r, { inspect: { segments: true, landmarks: false }, master: 'm-bold', entries, width: 200, widths });
  assert.equal(noMarks.guides.filter((x) => x.cls === 'insp-displaced').length, 0);
  assert.equal(noMarks.guides.filter((x) => x.cls.startsWith('insp-seg')).length, 8);
  // Rings keep their screen size: 7 px at any zoom.
  assert.match(guideToSVG(firsts[0], 2, escapeHtml), /r="3.5"/);
  assert.match(guideToSVG(firsts[0], 0.5, escapeHtml), /r="14"/);
  assert.equal(pointText({ address: 'stem/Bold/p1/n3', x: 50, y: 0 }), 'stem/Bold/p1/n3 (50, 0)');
});

test('inspector guides: a quadratic run draws as curves through implied on-curve points', () => {
  const q = { id: 'p1', closed: true, points: [
    { id: 'n1', x: 0, y: 0, kind: 'node', nodeType: 'corner' }, { id: 'h1', x: 0, y: 100, kind: 'handle' }, { id: 'h2', x: 50, y: 150, kind: 'handle' }, { id: 'h3', x: 100, y: 100, kind: 'handle' },
    { id: 'n2', x: 100, y: 0, kind: 'node', nodeType: 'corner' },
  ] };
  const font = stemFont();
  font.glyphs.q = { name: 'q', unicodes: [], layers: { 'm-light': { glyph: 'q', masterId: 'm-light', width: 200, paths: [q] }, 'm-bold': { glyph: 'q', masterId: 'm-bold', width: 200, paths: [q] } } };
  const r = inspection(font, 'q', { current: 'm-light' });
  const g = inspectGuides(r, { inspect: { segments: true, landmarks: false }, master: 'm-light', entries: masterEntries(font, 'q', 'm-light'), width: 200, widths: { 'm-light': 200, 'm-bold': 200 } });
  const quad = g.guides.find((x) => x.cls === 'insp-seg insp-quadratic' && x.d.startsWith('M0 0'));
  assert.equal(quad.d, 'M0 0Q0 100 25 125Q50 150 75 125Q100 100 100 0');
});
