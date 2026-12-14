// The counter and stem detectors (src/measure/anatomy.js) against the prototype's
// geom.counters and geom.stems, through test/fixtures/prototype/detectors.json: the
// prototype's test shapes and its editor letters H O n o. Then on our own sample font.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { counters, stems, anatomyOf } from '../src/measure/anatomy.js';
import { pathRoles } from '../src/core/model.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { loadFixture, layerFromContours } from './support/prototype.js';

const { cases, source } = loadFixture('detectors');
const close = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
/** geom.py options -> ours. italic_angle is positive leaning right there, negative in UFO. */
const ours = (o) => ({ ...(o.horizontal ? { horizontal: true } : {}), ...('italic_angle' in o ? { italicAngle: -o.italic_angle } : {}) });
const key = (s) => `${s.direction} ${s.width.toFixed(6)} ${s.pieces} ${s.overlap.toFixed(6)}`;
const ends = (side) => [side.a, side.b].map((p) => `${(+p.x).toFixed(6)},${(+p.y).toFixed(6)}`).join(' ');
const refEnds = (side) => side.map((p) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`).join(' ');

test(`the detector snapshot comes from the prototype (${source.commit.slice(0, 7)})`, () => {
  assert.ok(cases.length >= 15);
});

for (const c of cases) {
  const layer = layerFromContours(c.contours, c.name);
  const id = (i) => layer.paths[i].id;

  test(`${c.name}: counters match geom.counters`, () => {
    const got = counters(layer);
    assert.deepEqual(got.found.map((f) => [f.path, f.enclosing]), c.counters.found.map((f) => [id(f.contour), id(f.enclosing)]));
    got.found.forEach((f, k) => assert.ok(close(f.area, c.counters.found[k].area, 1e-3), `area ${f.area} vs ${c.counters.found[k].area}`));
    // The reasons name contours by index there and paths by id here, and say "path" for the prototype's "contour".
    const reason = (r) => r.reason.replace(/(?:contour |counter )(\d+)/g, (m, n) => m.replace(n, id(+n)).replace('contour ', '')).replace(/^open contour$/, 'open path');
    assert.deepEqual(got.reports.map((r) => [r.path, r.reason]), c.counters.reports.map((r) => [id(r.contour), reason(r)]));
  });

  for (const run of c.stems) {
    test(`${c.name}: stems ${JSON.stringify(run.options)} match geom.stems`, () => {
      const got = stems(layer, ours(run.options));
      assert.deepEqual(got.map(key).sort(), run.stems.map(key).sort());
      // Same sides: compare the end points of both sides of each stem.
      const g = got.map((s) => `${s.direction} ${ends(s.a)} | ${ends(s.b)}`).sort();
      const r = run.stems.map((s) => `${s.direction} ${refEnds(s.a)} | ${refEnds(s.b)}`).sort();
      assert.deepEqual(g, r);
    });
  }
}

test('pathRoles agrees with the counter detector on the prototype letters', () => {
  for (const c of cases.filter((x) => x.name.startsWith('letter-') || x.name === 'o')) {
    const layer = layerFromContours(c.contours);
    const roles = pathRoles(layer);
    const found = new Set(counters(layer).found.map((f) => f.path));
    layer.paths.forEach((p, i) => assert.equal(roles[i] === 'counter', found.has(p.id), `${c.name} ${p.id}`));
  }
});

test('stems name their sides by stable node ids', () => {
  const H = cases.find((x) => x.name === 'H');
  const layer = layerFromContours(H.contours);
  const ids = new Set(layer.paths.flatMap((p) => p.points.map((q) => q.id)));
  for (const s of stems(layer)) for (const side of [s.a, s.b]) {
    assert.ok(ids.has(side.from) && ids.has(side.to), JSON.stringify(side));
    assert.equal(side.path, layer.paths[0].id);
  }
});

test('the sample font: n has two vertical stems per master, o one counter, v diagonal stems', () => {
  const font = createSampleFont();
  for (const [mid, layer] of Object.entries(font.glyphs.n.layers)) {
    const st = stems(layer, { upm: font.unitsPerEm }).filter((s) => s.direction === 'vertical');
    assert.equal(st.length, 2, `n ${mid}: ${JSON.stringify(st.map((s) => s.width))}`);
    assert.ok(close(st[0].width, st[1].width, 1), `n ${mid} stems differ: ${st[0].width} ${st[1].width}`);
  }
  const light = font.glyphs.n.layers['m-light'], bold = font.glyphs.n.layers['m-bold'];
  assert.ok(stems(bold)[0].width > stems(light)[0].width, 'Bold stems are wider than Light');
  for (const layer of Object.values(font.glyphs.o.layers)) {
    const { found } = counters(layer);
    assert.equal(found.length, 1);
    assert.ok(found[0].area < 0, 'our counters run clockwise, so their area is negative');
  }
  for (const layer of Object.values(font.glyphs.v.layers)) {
    assert.ok(stems(layer).some((s) => s.direction === 'diagonal'), 'v has diagonal strokes');
  }
});

test('anatomyOf caches per layer and options', () => {
  const layer = createSampleFont().glyphs.n.layers['m-light'];
  assert.equal(anatomyOf(layer), anatomyOf(layer));
  assert.notEqual(anatomyOf(layer), anatomyOf(layer, { horizontal: true }));
});

test('endings: square stroke ends are inferred from geometry, not from tags', async () => {
  const { createSampleFont } = await import('../src/data/sampleFont.js');
  const { createSession } = await import('../src/agent/session.js');
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const n = s.tools.anatomy('n').perMaster;
  // The foot of each stem and the top of the first stem, in both masters.
  assert.deepEqual(n.Light.endings.map((e) => e.segment), ['n/Light/p1/s3', 'n/Light/p1/s12', 'n/Light/p1/s21']);
  assert.deepEqual(n.Bold.endings.map((e) => e.length), [110, 110, 110]);
  assert.ok(n.Light.endings.every((e) => e.confirmed === false && e.direction === 'horizontal'));
  // An o has no endings; the v's vertex at the baseline is not one (its sides converge), its two tops are.
  assert.deepEqual(s.tools.anatomy('o').perMaster.Light.endings, []);
  assert.deepEqual(s.tools.anatomy('v').perMaster.Light.endings.map((e) => e.segment), ['v/Light/p1/s5', 'v/Light/p1/s8']);
});

test('a tapered stem pairs only with taper, read across its axis (#316)', async () => {
  const { makeLayer } = await import('../src/core/model.js');
  // Sides converging by about 5.7 degrees: 100 wide at the foot, 30 at the top, 700 tall.
  const layer = makeLayer('I', 'm', 300, [{ closed: true, points: [[90, 0], [190, 0], [155, 700], [125, 700]] }]);
  assert.deepEqual(stems(layer), [], 'the prototype detector needs antiparallel sides');
  const [st, ...more] = stems(layer, { taper: 6 });
  assert.equal(more.length, 0);
  assert.equal(st.direction, 'vertical');
  assert.ok(Math.abs(st.width - 65) < 0.5, `width at the middle, ${st.width}`);
  assert.ok(Math.abs(st.taper - 5.7) < 0.1, `taper ${st.taper}`);
  // A taper wider than the option is still refused.
  assert.deepEqual(stems(layer, { taper: 3 }), []);
});

test('with taper on, the pieces of one tapered stem cut by a crossbar group as one stem (PR 317 review)', async () => {
  const { makeLayer } = await import('../src/core/model.js');
  // A tapered stem whose inner side is cut by a crossbar: the two inner pieces lie on one line
  // but meet the outer side at different widths.
  const layer = makeLayer('H', 'm', 500, [{ closed: true, points: [[100, 0], [200, 0], [185, 300], [400, 300], [400, 400], [180, 400], [165, 700], [135, 700]] }]);
  const got = stems(layer, { taper: 6 });
  assert.equal(got.length, 1, JSON.stringify(got.map((s) => s.width)));
  assert.equal(got[0].pieces, 2);
  assert.equal(got[0].direction, 'vertical');
});

test('the anatomy tool passes taper and flatTol from the CLI and the session (#316 follow-up)', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const { runCommand } = await import('../src/agent/cli.js');
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await runCommand(s, 'edit createGlyph glyph=I width=300 -- New I');
  await runCommand(s, 'edit [{"op":"addPath","glyph":"I","args":{"points":[[90,0],[190,0],[155,700],[125,700]],"closed":true},"allMasters":true}] -- Tapered stem');
  assert.deepEqual((await runCommand(s, 'anatomy I')).perMaster.Light.stems, []);
  const [st] = (await runCommand(s, 'anatomy I --taper 6')).perMaster.Light.stems;
  assert.equal(st.width, 65);
  assert.equal(st.taper, 5.7);
  assert.equal(s.tools.anatomy('I', { taper: 6 }).perMaster.Bold.stems.length, 1);
  // A stem found without taper reports none.
  assert.ok(s.tools.anatomy('n').perMaster.Light.stems.every((x) => !('taper' in x)));
  await runCommand(s, 'edit createGlyph glyph=l width=400 -- New l');
  await runCommand(s, 'edit [{"op":"addPath","glyph":"l","args":{"points":[[100,0],[200,0],[205,233,"o"],[205,467,"o"],[200,700],[100,700],[95,467,"o"],[95,233,"o"]],"closed":true},"allMasters":true}] -- Traced stem');
  assert.equal(s.tools.anatomy('l').perMaster.Light.stems.length, 0);
  assert.equal((await runCommand(s, 'anatomy l --flat-tol 6')).perMaster.Light.stems[0].width, 100);
  assert.throws(() => s.tools.anatomy('I', { taper: -1 }), /taper is a number from 0 to 45/);
  // The options change which stems are listed, never which endings are (review of PR 337).
  const ends = (r) => r.perMaster.Light.endings.map((e) => e.segment);
  assert.deepEqual(ends(s.tools.anatomy('I', { taper: 6 })), ends(s.tools.anatomy('I')));
  assert.deepEqual(ends(s.tools.anatomy('I')), ['I/Light/p1/s3', 'I/Light/p1/s5']);
  assert.throws(() => s.tools.anatomy('I', { tag: true, taper: 6 }), /call anatomy with tag alone/);
  await assert.rejects(async () => runCommand(s, 'anatomy I --taper'), /--taper takes a number/);
  await assert.rejects(async () => runCommand(s, 'anatomy --taper I'), /not "I"/);
  await assert.rejects(async () => runCommand(s, 'anatomy I --flat-tol abc'), /not "abc"/);
  assert.throws(() => s.tools.anatomy('I', { flatTol: Number.NaN }), /flatTol is a number from 0 to 100 \(font units\), not NaN/);
});
