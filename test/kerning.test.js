// Kerning groups and pairs in the session model (issue #73) and spacing links (issue #71).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { makeLayer, layerMetrics } from '../src/core/model.js';
import { explainPair, flattenKerning } from '../src/core/kerning.js';
import { createMemoryFS } from '../src/store/fs.js';
import { saveProject, loadProject } from '../src/store/project.js';
import { resolveExportTarget } from '../src/export/sources.js';

/** A box glyph in every master: outline from x0 to x1, advance width. */
function box(font, name, x0 = 50, x1 = 450, width = 500) {
  font.glyphs[name] = { name, unicodes: [], layers: Object.fromEntries(font.masters.map((m) => [m.id, makeLayer(name, m.id, width, [{ closed: true, points: [[x0, 0], [x1, 0], [x1, 700], [x0, 700]] }])])) };
}

/** The issue's fixtures: {T, Tcaron} x {o, odieresis} at -60; A W at -40 through W's left group V. */
function kernFont() {
  const font = createSampleFont();
  for (const n of ['T', 'Tcaron', 'odieresis', 'A', 'V', 'W']) box(font, n);
  for (const m of font.masters) {
    m.groups = { 'public.kern1.T': ['T', 'Tcaron'], 'public.kern2.o': ['o', 'odieresis'], 'public.kern2.V': ['V', 'W'], 'public.kern1.V': ['V', 'W'], 'public.other': ['A'] };
    m.kerning = { 'public.kern1.T': { 'public.kern2.o': -60 }, A: { 'public.kern2.V': -40 }, 'public.kern1.V': { A: -50 } };
  }
  return font;
}
const value = (s, a, b, m = 'Light') => s.tools.kerning([a, b], { master: m }).perMaster[m].value;

test('kerning: exceptions follow UFO precedence; an explicit zero suppresses inheritance and deleting it restores it', async () => {
  const s = createSession({ font: kernFont() });
  const r = s.tools.edit({ op: 'setKerningPair', args: { first: '@T', second: 'odieresis', value: -35 } }, { why: 'T group with ö' });
  assert.equal(r.applied, true);
  assert.deepEqual(r.kerning.masters, { Light: ['T odieresis: -60 → -35', 'Tcaron odieresis: -60 → -35'] });
  assert.equal(value(s, 'T', 'o'), -60, 'only pairs ending in ö change');
  await runCommand(s, 'edit setKerningPair first=T second=@o value=-45');
  assert.equal(value(s, 'T', 'odieresis'), -45);
  assert.equal(value(s, 'Tcaron', 'odieresis'), -35);
  await runCommand(s, 'edit setKerningPair first=T second=odieresis value=0');
  const e = s.tools.kerning(['T', 'odieresis'], { master: 'Light' }).perMaster.Light;
  assert.equal(e.value, 0);
  assert.equal(e.winner.scope, 'exact');
  assert.deepEqual(e.candidates.map((c) => c.value), [0, -45, -35, -60]);
  await runCommand(s, 'edit deleteKerningPair first=T second=odieresis');
  assert.equal(value(s, 'T', 'odieresis'), -45);
  assert.equal(value(s, 'T', 'odieresis', 'Bold'), -60, 'pair edits stay in the master being edited');
  // Negative control: the resolver and the export's flattening agree on every pair.
  for (const m of s.font.masters) {
    const flat = flattenKerning(m.kerning, m.groups);
    for (const [k, v] of flat) assert.equal(explainPair(m.kerning, m.groups, ...k.split(' ')).value, v, k);
  }
});

test('kerning: W leaves the V group with a preview of every master, then A W is tightened alone', async () => {
  const s = createSession({ font: kernFont() });
  assert.equal(value(s, 'A', 'W'), -40);
  const p = s.tools.edit({ op: 'setKerningGroup', args: { glyphs: ['W'], side: 'left', group: 'W' } }, { propose: true });
  assert.ok(p.proposal);
  assert.deepEqual(p.kerning.masters, { Light: ['A W: -40 → 0'], Bold: ['A W: -40 → 0'] });
  assert.equal(value(s, 'A', 'W'), -40, 'nothing changes before the accept');
  s.tools.commit(p.proposal);
  assert.equal(value(s, 'A', 'W'), 0);
  await runCommand(s, 'edit setKerningPair first=A second=W value=-30 masters=all');
  for (const m of ['Light', 'Bold']) {
    assert.equal(value(s, 'A', 'W', m), -30);
    assert.equal(value(s, 'A', 'V', m), -40);
    assert.equal(value(s, 'W', 'A', m), -50, 'W keeps its right group');
  }
  assert.equal(s.font.glyphs.W.layers['m-light'].width, 500, 'advances stay');
  assert.deepEqual(s.font.masters[0].groups['public.other'], ['A'], 'other groups stay');
  s.tools.history('undo');
  s.tools.history('undo');
  assert.equal(value(s, 'A', 'W'), -40, 'undo puts the group back');
  s.tools.history('redo');
  assert.equal(value(s, 'A', 'W'), 0);
});

test('kerning: a group edit stops when the masters\' memberships differ', async () => {
  const font = kernFont();
  font.masters[1].groups = { ...font.masters[1].groups, 'public.kern2.V': ['V'] };
  const s = createSession({ font });
  const before = s.font;
  assert.throws(() => s.tools.edit({ op: 'setKerningGroup', args: { glyphs: ['W'], side: 'left', group: 'W' } }), /masters' kerning groups differ.*Light.*Bold/);
  assert.equal(s.font, before);
  assert.equal(s.tools.kerning().groupsDiffer, true);
});

test('kerning: renaming a glyph renames it in groups and pairs; save, reopen and export read the model', async () => {
  const s = createSession({ font: kernFont() });
  await runCommand(s, 'edit setKerningPair first=@T second=odieresis value=-35');
  await runCommand(s, 'edit renameGlyph name=odieresis to=odieresis.alt');
  assert.ok(s.font.masters[0].groups['public.kern2.o'].includes('odieresis.alt'));
  assert.equal(value(s, 'Tcaron', 'odieresis.alt'), -35);
  const fs = createMemoryFS();
  await saveProject(fs, s.font);
  const { font } = await loadProject(fs);
  assert.deepEqual(font.masters[0].kerning, s.font.masters[0].kerning);
  assert.deepEqual(font.masters[1].groups, s.font.masters[1].groups);
  const light = resolveExportTarget(font, { kind: 'master', id: 'm-light' });
  assert.equal(light.kerning.get('T odieresis.alt'), -35);
  assert.equal(light.kerning.get('T o'), -60);
});

// ---------------------------------------------------------------- spacing links

function spacingFont() {
  const font = createSampleFont();
  box(font, 'H', 60, 440, 500); // 60 / 60
  box(font, 'O', 30, 470, 500); // 30 / 30
  box(font, 'V', 10, 490, 500); // 10 / 10
  box(font, 'W', 20, 780, 800); // 20 / 20
  return font;
}
const sb = (s, g, m = 'm-light') => { const x = layerMetrics(s.font.glyphs[g].layers[m], s.font); return [x.left, x.right]; };

test('spacing links: O borrows half of H, refresh runs in dependency order as one undo step, a master override survives', async () => {
  const s = createSession({ font: spacingFont() });
  await runCommand(s, 'edit setMetricsKey glyph=H side=right key.glyph=H key.side=left -- H mirrors');
  await runCommand(s, 'edit setMetricsKey glyph=O side=left key.glyph=H key.factor=0.5 -- O borrows half of H');
  await runCommand(s, 'edit setMetricsKey glyph=O side=right key.glyph=O key.side=left');
  await runCommand(s, 'edit setMetricsKey glyph=O side=left key.value=36 master=Bold');
  await runCommand(s, 'edit setMetricsKey glyph=W side=left key.glyph=V key.offset=10');
  await runCommand(s, 'edit setMetricsKey glyph=W side=right key.glyph=V key.offset=10');
  let st = await runCommand(s, 'spacing --master Light');
  assert.equal(st.stale.length, 0);
  await runCommand(s, 'edit setSidebearings left=80 --glyph H');
  st = s.tools.spacing({ master: 'Light' });
  assert.deepEqual(st.stale.map((f) => `${f.glyph}/${f.side}`).sort(), ['H/right', 'O/left', 'O/right']);
  assert.deepEqual(st.stale.find((f) => f.glyph === 'O' && f.side === 'left').chain, ['H/left']);
  const bold = s.tools.spacing({ master: 'Bold' });
  assert.equal(bold.overridden.length, 1);
  const undoDepth = s.tools.history().undo.length;
  const r = await runCommand(s, 'spacing refresh -- Refresh after H');
  assert.equal(r.refreshed, true);
  assert.deepEqual(r.order.slice(0, 2), ['H/Light', 'O/Light']);
  assert.deepEqual(sb(s, 'H'), [80, 80]);
  assert.deepEqual(sb(s, 'O'), [40, 40]);
  assert.equal(sb(s, 'O', 'm-bold')[0], 36, 'the Bold override stays');
  assert.deepEqual(sb(s, 'W'), [20, 20]);
  assert.equal(s.tools.history().undo.length, undoDepth + 1, 'one undo step');
  assert.equal(s.tools.spacing({}).stale.length, 0);
  assert.equal((await runCommand(s, 'spacing refresh')).refreshed, false, 'a second refresh changes nothing');
  s.tools.history('undo');
  assert.deepEqual(sb(s, 'O'), [30, 30]);
});

test('spacing links: W keeps its V-based spacing through a kerning group change', async () => {
  const font = spacingFont();
  for (const m of font.masters) m.groups = { 'public.kern2.V': ['V', 'W'] };
  const s = createSession({ font });
  await runCommand(s, 'edit setMetricsKey glyph=W side=left key.glyph=V key.offset=10');
  await runCommand(s, 'edit setKerningGroup glyphs=W side=left group=W');
  assert.equal(s.tools.spacing({}).stale.length, 0);
  assert.deepEqual(sb(s, 'W'), [20, 20]);
});

test('spacing links: loops and bad arithmetic are refused, and an imported loop blocks the whole refresh', async () => {
  const s = createSession({ font: spacingFont() });
  await runCommand(s, 'edit setMetricsKey glyph=O side=right key.glyph=O key.side=left');
  await assert.rejects(runCommand(s, 'edit setMetricsKey glyph=O side=left key.glyph=O key.side=right'), /loop/);
  await assert.rejects(runCommand(s, 'edit setMetricsKey glyph=O side=left key.glyph=H key.factor=0'), /factor of 0/);
  // A loop that came in with the file: the refresh changes nothing, not even the fields it could do.
  await runCommand(s, 'edit setMetricsKey glyph=H side=left key.value=90');
  const o = s.font.glyphs.O;
  s.font.glyphs.O = { ...o, metricsKeys: { left: { glyph: o.id, side: 'right' }, right: { glyph: o.id, side: 'left' } } };
  const before = s.font.glyphs.H;
  const r = s.tools.spacing({ action: 'refresh' });
  assert.equal(r.refreshed, false);
  assert.ok(r.blocked.some((b) => /cycle/.test(b.reason)));
  assert.equal(s.font.glyphs.H, before);
});

test('spacing links: saved in the glyph lib, refreshed again after reopening with no drift', async () => {
  const s = createSession({ font: spacingFont() });
  await runCommand(s, 'edit setMetricsKey glyph=O side=left key.glyph=H key.factor=0.5');
  await runCommand(s, 'edit setMetricsKey glyph=O side=left key.value=36 master=Bold');
  await runCommand(s, 'spacing refresh');
  const fs = createMemoryFS();
  await saveProject(fs, s.font);
  const { font } = await loadProject(fs);
  assert.deepEqual(font.glyphs.O.metricsKeys, s.font.glyphs.O.metricsKeys);
  assert.deepEqual(font.glyphs.O.layers['m-bold'].metricsKeys, { left: { value: 36 } });
  const s2 = createSession({ font });
  assert.equal(s2.tools.spacing({}).stale.length, 0);
  assert.equal(s2.tools.spacing({ action: 'refresh' }).refreshed, false);
});

test('kerning explain (#72a): all four levels, absent differs from a stored zero, reverse pairs inherit nothing', async () => {
  const font = kernFont();
  for (const m of font.masters) {
    m.kerning = { 'public.kern1.T': { 'public.kern2.o': -60, odieresis: -35 }, T: { 'public.kern2.o': -45, odieresis: 0 } };
  }
  const s = createSession({ font });
  const before = s.font;
  const e = (await runCommand(s, 'kerning T odieresis --master Bold')).perMaster.Bold;
  assert.equal(e.value, 0);
  assert.equal(e.stored, true);
  assert.equal(e.winner.scope, 'exact');
  assert.deepEqual(e.candidates.map((c) => [c.scope, c.first, c.second, c.value]), [
    ['exact', 'T', 'odieresis', 0], ['glyphGroup', 'T', 'public.kern2.o', -45], ['groupGlyph', 'public.kern1.T', 'odieresis', -35], ['groupGroup', 'public.kern1.T', 'public.kern2.o', -60]]);
  assert.equal(value(s, 'T', 'o'), -45);
  assert.equal(value(s, 'Tcaron', 'odieresis'), -35);
  assert.equal(value(s, 'Tcaron', 'o'), -60);
  // Reverse order inherits nothing: no record applies, so stored is false, unlike T odieresis's stored 0.
  const rev = s.tools.kerning(['odieresis', 'T'], { master: 'Light' }).perMaster.Light;
  assert.equal(rev.value, 0);
  assert.equal(rev.stored, false);
  assert.equal(rev.winner, null);
  assert.match(rev.candidates[3].missing, /odieresis has no right group; T has no left group/);
  assert.equal(s.font, before, 'the query changes nothing');
  // Negative control: in a copy without the exact zero, the trace reveals -45, and it agrees with the export's flattening.
  const m = { ...font.masters[0], kerning: { ...font.masters[0].kerning, T: { 'public.kern2.o': -45 } } };
  assert.equal(explainPair(m.kerning, m.groups, 'T', 'odieresis').value, -45);
  assert.equal(flattenKerning(m.kerning, m.groups).get('T odieresis'), -45);
  for (const [k, v] of flattenKerning(font.masters[0].kerning, font.masters[0].groups)) assert.equal(explainPair(font.masters[0].kerning, font.masters[0].groups, ...k.split(' ')).value, v, k);
});
