import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { checkCompatibility } from '../src/core/checks.js';
import { findPoint } from '../src/core/model.js';
import { registry } from '../src/kernel/index.js';
import { serif, endingGeometry } from '../src/treatments/serif.js';
import { liveLayer, treatmentEnv } from '../src/treatments/index.js';
import { inkRuns } from '../src/measure/ink.js';
import { find } from '../src/select/selector.js';
import { readGlif, writeGlif } from '../src/store/glif.js';

const fresh = (glyph = 'n') => createSession({ font: createSampleFont(), glyph });
const live = (font, glyph, mid, list) => liveLayer({ ...font.glyphs[glyph].layers[mid], treatments: list }, treatmentEnv(font, mid));
const runs = (layer, y) => inkRuns(layer, { y }).map(([a, b]) => [Math.round(a * 10) / 10, Math.round(b * 10) / 10]);

test('ending geometry: the foot of a stem, its stroke width and outward direction', () => {
  const layer = createSampleFont().glyphs.n.layers['m-light'];
  const g = endingGeometry(layer, 's3');
  assert.equal(g.A.id, 'n2');
  assert.equal(g.B.id, 'n3');
  assert.equal(g.stem, 40);
  assert.deepEqual([g.n.x, g.n.y], [0, -1]); // the foot faces down
  assert.match(endingGeometry(layer, 's7').reason, /is a curve/);
  assert.match(endingGeometry(layer, 's4').reason, /not a stroke ending/);
  assert.match(endingGeometry(layer, 's99').reason, /not a segment/);
});

test('plan: resolves lengths against the stroke, and says why it cannot place a serif', () => {
  const font = createSampleFont();
  const layer = font.glyphs.n.layers['m-light'];
  const ok = serif.plan(layer, 's3', { extend: '0.75stem', thickness: '0.3stem' });
  assert.deepEqual([ok.ok, ok.extend, ok.thickness, ok.bracket, ok.a, ok.b], [true, 30, 12, 0, true, true]);
  assert.match(serif.plan(layer, 's3', { extend: 30, thickness: 600 }).reason, /too short for a serif/);
  assert.match(serif.plan(layer, 's3', { extend: 400, thickness: 10 }).reason, /run into other ink/);
  assert.match(serif.plan(layer, 's3', { extend: 30, thickness: 10, bracket: 40 }).reason, /bracket 40u is longer/);
  assert.match(serif.plan(layer, 's3', { extend: 30, thickness: 10, sides: 'above' }).reason, /horizontal ending; use sides left or right/);
  assert.deepEqual(['a', 'b'].map((k) => serif.plan(layer, 's3', { extend: 30, thickness: 10, sides: 'left' })[k]), [true, false]);
  assert.deepEqual(['a', 'b'].map((k) => serif.plan(layer, 's3', { extend: 30, thickness: 10, sides: 'right' })[k]), [false, true]);
});

test('a slab serif: the ending corners keep their ids and move out; the stem is untouched above it', () => {
  const font = createSampleFont();
  const r = live(font, 'n', 'm-light', [{ id: 't1', type: 'serif', target: { ending: 's3' }, params: { extend: 30, thickness: 12 } }]);
  assert.equal(r.skipped.length, 0);
  assert.equal(r.applied[0].added.length, 4);
  const at = (id) => { const p = findPoint(r.layer, id).point; return [p.x, p.y]; };
  assert.deepEqual(at('n2'), [50, 0]);
  assert.deepEqual(at('n3'), [150, 0]);
  assert.deepEqual(runs(r.layer, 6)[0], [50, 150]);
  assert.deepEqual(runs(r.layer, 20)[0], [80, 120]);
  // The base outline is unchanged: the serif is live.
  assert.equal(findPoint(font.glyphs.n.layers['m-light'], 'n2').point.x, 80);
});

test('a bracketed serif curves into the stem, with tangent joins', () => {
  const font = createSampleFont();
  const r = live(font, 'n', 'm-light', [{ id: 't1', type: 'serif', target: { ending: 's3' }, params: { extend: 30, thickness: 12, bracket: 20 } }]);
  const path = r.layer.paths[0];
  const tangents = path.points.filter((p) => p.nodeType === 'tangent' && !['n10', 'n13'].includes(p.id));
  assert.equal(tangents.length, 4);
  // Between the serif and the stem the ink is wider than the stem, narrowing as it rises.
  const w = (y) => { const [a, b] = runs(r.layer, y)[0]; return b - a; };
  assert.ok(w(14) > w(24) && w(24) > 40 && w(40) === 40, `${w(14)} ${w(24)} ${w(40)}`);
});

test('live serifs on every ending of the v, in both masters, stay compatible', () => {
  const font = createSampleFont();
  const list = [{ id: 't1', type: 'serif', target: { ending: 's5' }, params: { extend: '0.75stem', thickness: '0.3stem', bracket: '0.3stem' } },
    { id: 't2', type: 'serif', target: { ending: 's8' }, params: { extend: '0.75stem', thickness: '0.3stem', bracket: '0.3stem' } }];
  const light = live(font, 'v', 'm-light', list), bold = live(font, 'v', 'm-bold', list);
  assert.equal(light.applied.length, 2);
  assert.equal(bold.applied.length, 2);
  assert.deepEqual(checkCompatibility({ 'm-light': light.layer, 'm-bold': bold.layer }), []);
});

test('tagEndings is a font operation that checks every master', () => {
  const font = createSampleFont();
  const r = registry.apply(font, { op: 'tagEndings', args: { glyph: 'n', endings: [{ segment: 's3' }, { segment: 'n/Light/p1/s12', part: 'serifPart' }] } });
  assert.deepEqual(r.font.glyphs.n.anatomy.endings, [
    { segment: 's3', nodes: ['n2', 'n3'], part: 'terminal' },
    { segment: 's12', nodes: ['n11', 'n12'], part: 'serifPart' },
  ]);
  assert.equal(font.glyphs.n.anatomy, undefined);
  assert.throws(() => registry.apply(font, { op: 'tagEndings', args: { glyph: 'n', endings: [{ segment: 's7' }] } }), /is a curve/);
  assert.throws(() => registry.apply(font, { op: 'tagEndings', args: { glyph: 'n', endings: [{ segment: 's3' }, { segment: 's3' }] } }), /listed twice/);
  assert.throws(() => registry.apply(font, { op: 'tagEndings', args: { glyph: 'n', endings: [{ segment: 'n4' }] } }), /not a segment id/);
});

test('selectors read the glyph\'s ending tags: segments for "ending", nodes for a point tag', () => {
  const font = createSampleFont();
  assert.equal(find(font, 'n / all >> ending').count, 0);
  const tagged = registry.apply(font, { op: 'tagEndings', args: { glyph: 'n', endings: [{ segment: 's3' }, { segment: 's12' }] } }).font;
  assert.deepEqual(find(tagged, 'n / Light >> ending').ids, ['n/Light/p1/s3', 'n/Light/p1/s12']);
  assert.equal(find(tagged, 'n / all >> terminal').count, 4);
  assert.deepEqual(find(tagged, 'n / Light >> node[ending]').ids, ['n/Light/p1/n2', 'n/Light/p1/n3', 'n/Light/p1/n11', 'n/Light/p1/n12']);
});

test('tags are proposals only the person accepts; the agent can reject them', async () => {
  const s = fresh();
  const p = s.tools.anatomy('n', { tag: true });
  assert.equal(p.proposal, '$p1');
  assert.deepEqual(p.endings, ['s3', 's12', 's21']);
  assert.throws(() => s.tools.commit('$p1'), /designer confirms/);
  assert.equal(s.font.glyphs.n.anatomy, undefined);
  const r = s.tools.commit('$p1', { byPerson: true });
  assert.deepEqual(r.accepted, ['n']);
  assert.equal(s.font.glyphs.n.anatomy.endings.length, 3);
  const a = s.tools.anatomy('n');
  assert.equal(a.perMaster.Light.endings.every((e) => e.confirmed), true);
  assert.deepEqual(a.endingTags.map((e) => e.segment), ['s3', 's12', 's21']);
  s.tools.history('undo');
  assert.equal(s.font.glyphs.n.anatomy, undefined);
  // The agent may reject a tag proposal.
  s.tools.anatomy('n', { tag: true });
  assert.deepEqual(s.tools.commit(undefined, { reject: true }), { rejected: '$p2' });
});

test('apply serif on an untagged glyph proposes the tags with the serifs; accept confirms both', async () => {
  const s = fresh();
  const r = await s.tools.apply('serif');
  assert.equal(r.serifs, 2);
  assert.deepEqual(r.tagged, ['n']);
  assert.match(r.skipped[0].reason, /^Bold: the serif at n20 would run into other ink/);
  assert.equal(s.font.glyphs.n.layers['m-light'].treatments, undefined);
  await runCommand(s, 'accept');
  assert.deepEqual(s.font.glyphs.n.anatomy.endings.map((e) => e.segment), ['s3', 's12', 's21']);
  assert.deepEqual(s.font.glyphs.n.layers['m-light'].treatments.map((t) => t.target), [{ ending: 's3' }, { ending: 's12' }]);
  // Confirmed now: the next serif edit applies directly with undo.
  const again = await s.tools.apply('serif', 'n / all >> ending', { sides: 'left' });
  assert.equal(again.applied, true);
  assert.equal(again.serifs, 3);
  assert.deepEqual(again.tagged, []);
});

test('the CLI\'s commit cannot confirm tags, so a replayed transcript never does', async () => {
  const s = fresh();
  await runCommand(s, 'anatomy n --tag');
  await assert.rejects(runCommand(s, 'commit'), /designer confirms/);
  const r = await runCommand(s, 'accept $p1');
  assert.deepEqual(r.accepted, ['n']);
});

test('ending tags round-trip through the glif lib', () => {
  const font = createSampleFont();
  const g = registry.apply(font, { op: 'tagEndings', args: { glyph: 'n', endings: [{ segment: 's3' }] } }).font.glyphs.n;
  const xml = writeGlif(g, g.layers['m-light']);
  assert.match(xml, /com\.stemma\.anatomy/);
  assert.deepEqual(readGlif(xml, 'm-light').glyphFields.anatomy, g.anatomy);
});
