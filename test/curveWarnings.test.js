// What an edit says when it slides the top of a round off its node, or bends a smooth node (src/agent/curveWarnings.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/agent/session.js';
import { layerBounds, segmentCubic, segmentsOf } from '../src/core/model.js';
import { cubicAt } from '../src/core/geometry.js';
import { createSampleFont } from '../src/data/sampleFont.js';

/** Edit the sample o, whose outer path in Bold has its top at n8 (300, 512) with handles 160 out. @param {any[]} steps @param {any} [opts] */
function edited(steps, opts = {}) {
  const s = createSession({ font: createSampleFont(), glyph: 'o' });
  const r = s.tools.edit(steps.map((st) => ({ glyph: 'o', ...st })), { why: 'Edit', master: 'Bold', allMasters: false, ...opts });
  return { s, warnings: r.warnings ?? r.proposal?.warnings ?? [], bounds: layerBounds(s.font.glyphs.o.layers['m-bold']) };
}
const tilt = (/** @type {number} */ dy, id = 'h9') => ({ op: 'moveHandle', args: { id, dx: 0, dy } });
const raise = (/** @type {any} */ args = {}) => ({ op: 'moveNodes', args: { ids: ['n8'], dx: 0, dy: 30, ...args } });

test('a tilted handle at the top of a round says how far the curve now passes its node', () => {
  const { warnings, bounds } = edited([tilt(-30)]);
  assert.deepEqual(warnings, ['extremeMoved: o (Bold): n8 was the top of its curve, which now reaches 4 units above it, as its handles are no longer level. Set them level to keep the height of the curve']);
  assert.equal(Math.round(bounds.yMax), 516);
  // The right side, by a handle that is no longer upright.
  assert.match(edited([{ op: 'moveHandle', args: { id: 'h6', dx: -40, dy: 0 } }]).warnings.join(), /^extremeMoved: o \(Bold\): n5 was the right side of its curve, which now reaches \d+ units to the right of it, .* no longer upright\. .* the width of the curve$/);
});

test('each side that slid is said on its own, with its own cure, and a node beside a stem is none', () => {
  const { warnings } = edited([tilt(-30), { op: 'moveHandle', args: { id: 'h6', dx: -40, dy: 0 } }]);
  assert.deepEqual(warnings.map((w) => w.match(/(n\d+) was the (.*) of its curve.* Set them (\w+)/)?.slice(1)), [['n5', 'right side', 'upright'], ['n8', 'top', 'level']]);
  // n10 on the n, where the arch meets the stem, is not the left side of a round; its handle was not touched.
  assert.match(edited([{ op: 'moveHandle', glyph: 'n', args: { id: 'h8', dx: 0, dy: -200 } }]).warnings.join('|'), /^extremeMoved: n \(Bold\): n7 was the top [^|]*height of the curve$/);
  // Two tops, one in each contour's copy, are one line.
  const s = createSession({ font: createSampleFont(), glyph: 'o' });
  const two = s.tools.edit([{ op: 'addPath', args: { points: [[0, 1000, 'corner'], [0, 1050, 'o'], [50, 1100, 'o'], [100, 1100, 'smooth'], [150, 1100, 'o'], [200, 1050, 'o'], [200, 1000, 'corner']] } }], { why: 'Second round' });
  assert.ok(two.applied);
  const P = s.font.glyphs.o.layers['m-bold'].paths.at(-1)?.points ?? [];
  const again = s.tools.edit([{ ...tilt(-30), glyph: 'o' }, { op: 'moveHandle', glyph: 'o', args: { id: P[2].id, dx: 0, dy: -30 } }], { why: 'Both tops', master: 'Bold', allMasters: false }).warnings;
  assert.match(again.join('|'), new RegExp(`^extremeMoved: o \\(Bold\\): (n8|${P[3].id}) was the top [^|]*No further, the same is so of (n8|${P[3].id})$`));
});

test('the curve is judged as it lands on the font\'s grid, and a node beside a quadratic is not judged', () => {
  const go = (/** @type {any} */ step, grid = 10) => createSession({ font: /** @type {any} */ ({ ...createSampleFont(), settings: { font: { rounding: { enabled: true, grid } } } }), glyph: 'o' }).tools.edit([{ glyph: 'o', ...step }], { why: 'Edit', master: 'Bold', allMasters: false }).warnings;
  assert.deepEqual(go(raise({ dy: 12, preserveCurvature: true })), []);
  assert.match(go(tilt(-100)).join(), /^extremeMoved: o \(Bold\): n8 was the top/);
  // It passes by 19 as asked, less than a step of the grid, and by 22 as it lands.
  assert.match(go(tilt(-90), 20).join(), /which now reaches 22 units above it/);
  const q = createSession({ font: createSampleFont(), glyph: 'o' });
  q.tools.edit([{ op: 'addPath', args: { points: [[0, 0, 'corner'], [50, 50, 'o'], [100, 100, 'smooth'], [150, 150, 'o'], [200, 150, 'o'], [250, 100, 'corner'], [300, -50, 'corner']] } }], { why: 'Quadratic' });
  const last = q.font.glyphs.o.layers['m-bold'].paths.at(-1)?.points ?? [];
  assert.deepEqual(q.tools.edit([{ op: 'moveNodes', glyph: 'o', args: { ids: [last[0].id], dx: 60, dy: -60, keepHandles: false } }], { why: 'Move', master: 'Bold', allMasters: false }).warnings, []);
});

test('a node moved past its neighbour is another shape, tilted handles or not, and a long list of nodes is cut', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await s.tools.draw('i');
  const dot = s.font.glyphs.i.layers['m-light'].paths[1].points, bottom = dot.filter((p) => p.kind === 'node').sort((p, q) => p.y - q.y)[0];
  /** Raise the bottom of the dot, whose sides are 25 above it. @param {number} dy */
  const said = (dy) => {
    const c = createSession({ font: s.font, glyph: 'i' });
    return c.tools.edit([{ op: 'moveNodes', glyph: 'i', args: { ids: [bottom.id], dx: 0, dy, preserveCurvature: true } }], { why: 'Raise', master: 'Light', allMasters: false }).warnings.join('|');
  };
  for (const dy of [40, 60, 80]) assert.doesNotMatch(said(dy), /extremeMoved/, `${dy}`);
  const all = s.font.glyphs.o.layers['m-bold'].paths.flatMap((p) => p.points.filter((q) => q.kind === 'node'));
  assert.equal(all.length, 8);
  const many = s.tools.edit(all.map((n, i) => ({ op: 'moveNodes', glyph: 'o', args: { ids: [n.id], dx: i * 7, dy: 30, keepHandles: false } })), { why: 'Every node', master: 'Bold', allMasters: false }).warnings.join('|');
  assert.match(many, /the curve was smooth at n\d+, n\d+, n\d+ and 5 more and now has a corner/);
});

test('the cure works: with the handles set level the curve is back inside its node, however far the node was moved', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'o' });
  await s.tools.draw('u');
  let said = 0;
  for (const glyph of ['n', 'o', 'u']) for (const n of s.font.glyphs[glyph].layers['m-bold'].paths.flatMap((p) => p.points)) for (const d of [-200, -60, -30, 30, 60, 80]) {
    if (n.kind !== 'node') continue;
    const c = createSession({ font: s.font, glyph });
    const edit = (/** @type {any[]} */ steps) => c.tools.edit(steps.map((st) => ({ glyph, ...st })), { why: 'Edit', master: 'Bold', allMasters: false }).warnings;
    for (const w of edit([{ op: 'moveNodes', args: { ids: [n.id], dx: 0, dy: d, preserveCurvature: true } }])) {
      const [, id, side] = w.match(/^extremeMoved: .*?: (n\d+) was the (top|bottom) /) ?? [];
      if (!id) continue;
      said++;
      const P = c.font.glyphs[glyph].layers['m-bold'].paths.find((p) => p.points.some((q) => q.id === id))?.points ?? [], i = P.findIndex((q) => q.id === id);
      const own = [P[(i || P.length) - 1], P[(i + 1) % P.length]];
      edit([{ op: 'moveNodes', args: { ids: [own[0].id], dx: 0, dy: P[i].y - own[0].y } }]);
      edit([{ op: 'moveNodes', args: { ids: [own[1].id], dx: 0, dy: P[i].y - own[1].y } }]);
      const path = /** @type {any} */ (c.font.glyphs[glyph].layers['m-bold'].paths.find((p) => p.points.some((q) => q.id === id)));
      const node = path.points[i], at = node.y * (side === 'top' ? 1 : -1);
      for (const seg of segmentsOf(path)) {
        if (seg.type !== 'cubic' || (seg.start !== i && seg.end !== i)) continue;
        for (let t = 0; t <= 1; t += 0.02) assert.ok(cubicAt(/** @type {any} */ (segmentCubic(path, seg)), t).y * (side === 'top' ? 1 : -1) <= at + 1, `${glyph} ${n.id} ${d}: ${w}`);
      }
    }
  }
  assert.ok(said > 3, `${said} were said`);
});

test('raising a round with its handles says nothing; the two ways that bend a smooth node say so', () => {
  assert.deepEqual(edited([raise()]).warnings, []);
  assert.match(edited([raise({ keepHandles: false })]).warnings.join('|'), /^smoothNodeBent: o \(Bold\): the curve was smooth at n8 and now has a corner there, of 21 degrees/);
  assert.match(edited([raise({ preserveCurvature: true })]).warnings.join('|'), /^smoothNodeBent: o \(Bold\): the curve was smooth at (n5, n11|n11, n5) and now has a corner there, of up to 3 degrees/);
});

test('an edit that keeps the top, or moves every extreme on purpose, says nothing', () => {
  const quiet = {
    'a handle made shorter': [{ op: 'moveHandle', args: { id: 'h9', dx: 30, dy: 0 } }],
    'a tilt that passes the node by less than a unit': [tilt(-10)],
    'a rise that bends the side nodes by less than a unit': [raise({ dy: 3, preserveCurvature: true })],
    'a rise that bends them by less than a degree': [raise({ dy: 7, preserveCurvature: true })],
    'a neighbour\'s handle pulled past the top, whose own stay level': [{ op: 'moveHandle', args: { id: 'h6', dx: 0, dy: 300 } }],
    'a neighbour moved past the top, whose handles stay level': [{ op: 'moveNodes', args: { ids: ['n5'], dx: 0, dy: 320 } }],
    'a slant': [{ op: 'transformPoints', args: { matrix: [1, 0, 0.2, 1, 0, 0] } }],
    'a slant and a tilt in one edit': [{ op: 'transformPoints', args: { matrix: [1, 0, 0.2, 1, 0, 0] } }, tilt(-30)],
    'a new tension': [{ op: 'setTension', args: { segments: ['s8'], tension: 0.75 } }],
  };
  for (const [what, steps] of Object.entries(quiet)) assert.deepEqual(edited(steps).warnings, [], what);
  const s = createSession({ font: createSampleFont(), glyph: 'o' });
  s.tools.edit([{ op: 'setNodeType', glyph: 'o', args: { ids: ['n8'], type: 'corner' } }], { why: 'Corner' });
  assert.deepEqual(s.tools.edit([{ ...tilt(-30), glyph: 'o' }], { why: 'Tilt a corner', master: 'Bold', allMasters: false }).warnings, [], 'a corner has no side to keep');
});

test('each master is named, a proposal shows the warning, and a curve already past its node is not blamed on the edit', () => {
  const both = edited([tilt(-40)], { allMasters: true }).warnings;
  assert.deepEqual(both.map((w) => w.match(/o \((\w+)\)/)?.[1]), ['Light', 'Bold']);
  const s = createSession({ font: createSampleFont(), glyph: 'o' });
  const step = (/** @type {number} */ dy) => [{ ...tilt(dy), glyph: 'o' }];
  const shown = s.tools.edit(step(-30), { why: 'Tilt', master: 'Bold', allMasters: false, propose: true });
  assert.match(JSON.stringify(shown), /extremeMoved/);
  s.tools.edit(step(-30), { why: 'Tilt', master: 'Bold', allMasters: false });
  assert.deepEqual(s.tools.edit(step(-10), { why: 'More', master: 'Bold', allMasters: false }).warnings, []);
});

test('only what the edit did to a glyph it moved points in is said', () => {
  // A slant of another glyph in the same edit does not hide it, and an edit that also changes the font is not judged.
  assert.equal(edited([tilt(-30), { op: 'transformPoints', glyph: 'n', args: { matrix: [1, 0, 0.2, 1, 0, 0] } }]).warnings.length, 1);
  const renamed = createSession({ font: createSampleFont(), glyph: 'n' });
  assert.deepEqual(renamed.tools.edit([{ op: 'renameGlyph', args: { glyph: 'o', to: 'o.alt' } }, { ...tilt(-30), glyph: 'o.alt' }], { why: 'Rename', master: 'Bold', allMasters: false }).warnings, []);
  const beside = createSession({ font: createSampleFont(), glyph: 'n' });
  assert.deepEqual(beside.tools.edit([{ op: 'renameGlyph', args: { glyph: 'v', to: 'v.alt' } }, { ...tilt(-30), glyph: 'o' }], { why: 'Rename another', master: 'Bold', allMasters: false }).warnings, []);
  // A node bent by an edit before is not said again.
  const s = createSession({ font: createSampleFont(), glyph: 'o' });
  const edit = (/** @type {any} */ step) => s.tools.edit([{ glyph: 'o', ...step }], { why: 'Edit', master: 'Bold', allMasters: false }).warnings;
  assert.equal(edit(raise({ keepHandles: false })).length, 1);
  assert.deepEqual(edit({ op: 'nudgeNodes', args: { ids: ['n2'], dx: 0, dy: -10 } }), []);
});
