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

test('kerning: transformKerning scales every record in the masters named, rounded, and leaves the groups and other masters', async () => {
  const s = createSession({ font: kernFont() });
  const groups = JSON.stringify(s.font.masters[0].groups);
  const r = s.tools.edit({ op: 'transformKerning', args: { factor: 0.8, masters: ['Light'] } }, { why: 'Condensed kerning' });
  assert.equal(r.applied, true);
  assert.equal(value(s, 'T', 'o'), -48);
  assert.equal(value(s, 'A', 'W'), -32);
  assert.equal(value(s, 'W', 'A'), -40);
  assert.equal(value(s, 'T', 'o', 'Bold'), -60, 'Bold keeps its values');
  assert.equal(JSON.stringify(s.font.masters[0].groups), groups);
  await runCommand(s, 'edit transformKerning factor=1.25');
  assert.equal(value(s, 'T', 'o'), -60, 'the master being edited by default');
  // Half units round away from zero, so negative pairs do not drift looser.
  s.tools.edit({ op: 'setKerningPair', args: { first: 'T', second: 'o', value: -25, masters: ['Light'] } }, { why: 'half' });
  s.tools.edit({ op: 'transformKerning', args: { factor: 0.5, masters: ['Light'] } }, { why: 'half' });
  assert.equal(value(s, 'T', 'o'), -13);
});

test('kerning: transformKerning says that a new master with no kerning has none to scale', () => {
  const font = kernFont();
  delete font.masters[1].kerning;
  font.masters[1].ufo = { ...font.masters[1].ufo, dir: 'Bold.ufo' }; // as an opened font has
  const s = createSession({ font });
  s.tools.edit({ op: 'addMaster', args: { name: 'Black', location: { wght: 900 }, from: font.masters[1].name } }, { why: 'add' });
  const r = s.tools.edit({ op: 'transformKerning', args: { factor: 0.8, masters: ['Black'] } }, { why: 'scale' });
  assert.match(JSON.stringify(r.warnings), /Black has no kerning to scale/);
});

test('kerning: a blended master says what became of the kerning only where a master it blends has some', () => {
  const said = (/** @type {number[]} */ without) => {
    const font = kernFont();
    for (const [i, m] of font.masters.entries()) { m.ufo = { ...m.ufo, dir: `${m.name}.ufo` }; if (without.includes(i)) { delete m.kerning; delete m.groups; } }
    const s = createSession({ font }), [a, b] = font.masters;
    const r = s.tools.edit({ op: 'addMaster', args: { name: 'Mid', location: { wght: (a.location.wght + b.location.wght) / 2 }, from: a.name, copy: 'interpolate' } }, { why: 'blend' });
    return (r.warnings ?? []).filter((/** @type {string} */ w) => w.startsWith('kerningCopied')).join();
  };
  assert.equal(said([0, 1]), '');
  assert.match(said([1]), /copied from Light, not blended/);
  assert.match(said([0]), /left out, as Light has none, not blended/);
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
  await runCommand(s, 'edit renameGlyph glyph=odieresis to=odieresis.alt');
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

// ---------------------------------------------------------------- picking a gap in Proof (#72b)

import { proofLines, proofGapReadout } from '../src/ui/sceneViews.js';
import { kerningModel, kerningListModel, kernPairSteps, parseKernValue, drawnRows, PAIR_SORTS } from '../src/ui/panels/kerning.js';
import { runKerning } from '../src/core/kerning.js';
import { textToGlyphs } from '../src/core/text.js';
import { proofRunsOf } from '../src/core/scenes.js';

test('Proof: kerning moves the following origins and the gap target exactly once; off draws without it and keeps the data', async () => {
  const s = createSession({ font: kernFont(), glyph: 'T' });
  const m = s.font.masters[0];
  const runs = textToGlyphs(s.font, 'TöT ö').map((r, index) => ({ ...r, index }));
  const kern = runKerning(m, runs);
  assert.deepEqual(kern, [-60, 0, 0, 0, 0], 'T ö kerns; ö T, T space and space ö do not (reverse order and spaces inherit nothing)');
  const [line] = proofLines(s.font, runs, m.id, kern, 1, 10000);
  assert.deepEqual(line.map((e) => e.x), [0, 440, 940, 1440, 1690], 'ö starts at 500 − 60; nothing after it moves twice');
  assert.equal(line[0].gapX, 440, 'the gap target sits at the kerned origin');
  assert.equal(line[2].gapX, null, 'no gap between a glyph and a space');
  const [plain] = proofLines(s.font, runs, m.id, runs.map(() => 0), 1, 10000);
  assert.deepEqual(plain.map((e) => e.x), [0, 500, 1000, 1500, 1750]);
  // A pair split across lines is not kerned at the line's end.
  const wrapped = proofLines(s.font, runs.slice(0, 2), m.id, kern, 1, 600);
  assert.equal(wrapped.length, 2);
  assert.equal(wrapped[0][0].adv, 500);
  const before = s.font;
  assert.equal((await runCommand(s, 'gap kerning off')).proofKerning, false);
  assert.equal(s.font, before, 'the switch leaves the font alone');
});

test('Proof: a picked gap explains its pair, survives a redraw, is dropped with a new text, and the agent sees it', async () => {
  const font = kernFont();
  for (const m of font.masters) m.kerning = { 'public.kern1.T': { 'public.kern2.o': -60, odieresis: -35 }, T: { 'public.kern2.o': -45, odieresis: 0 } };
  const s = createSession({ font, glyph: 'T' });
  await runCommand(s, 'scene proof /T/odieresis  /Tcaron/odieresis');
  await assert.rejects(runCommand(s, 'gap 2'), /No gap 2 between two letters.*0 \(T odieresis\), 3 \(Tcaron odieresis\)/);
  const r = await runCommand(s, 'gap 3');
  assert.deepEqual(r.proofGap, { index: 3, pair: ['Tcaron', 'odieresis'] });
  assert.equal(r.perMaster.Light.value, -35);
  assert.equal(r.perMaster.Light.winner.scope, 'groupGlyph');
  assert.deepEqual(s.tools.context().proofGap.pair, ['Tcaron', 'odieresis']);
  s.canvas.setGlyph('o'); // a redraw that is not a new text keeps the gap
  assert.equal(s.state.proofGap.index, 3);
  assert.match(proofGapReadout(s.font, 'T', 'odieresis', 'm-light'), /T \| odieresis<\/strong> in Light: 0 · from the exception \(glyph pair\) T odieresis/);
  assert.match(proofGapReadout(s.font, 'odieresis', 'T', 'm-light'), /not kerned · no kerning record applies/);
  const model = kerningModel(s.font, s.state.proofGap);
  const light = model?.masters.find((m) => m.title.startsWith('Light'));
  assert.equal(light?.title, 'Light: −35');
  assert.deepEqual(light?.candidates.find((c) => c.win), { scope: 'Group, glyph', pair: '@T odieresis', value: '−35', missing: null, win: true });
  assert.equal(kerningModel(s.font, null), null, 'no gap: the pane asks for one');
  await runCommand(s, 'scene proof oT');
  assert.equal(s.state.proofGap, null, 'a new text drops the gap');
  assert.equal(s.tools.context().proofGap, undefined);
});

test('Proof: a gap in the default text is dropped when the glyphs in view move under it; a rename keeps it; the gap command is strict', async () => {
  const font = createSampleFont();
  for (const m of font.masters) m.kerning = { v: { n: -20 } };
  const s = createSession({ font, glyph: 'n' });
  await runCommand(s, 'scene proof');
  assert.deepEqual(proofRunsOf(s.font, null, s.glyphsInView()).slice(0, 2).map((r) => r.glyph), ['v', 'n'], 'the default text starts with the glyphs in view');
  const r = await runCommand(s, 'gap 0');
  assert.deepEqual(r.proofGap.pair, ['v', 'n']);
  assert.equal(r.perMaster.Light.value, -20);
  await runCommand(s, 'edit renameGlyph glyph=n to=n.alt');
  assert.deepEqual(s.canvas.proofGap()?.pair, ['v', 'n.alt'], 'a rename keeps the gap, under the new name');
  assert.deepEqual(s.tools.context().proofGap.pair, ['v', 'n.alt']);
  assert.equal(kerningModel(s.font, s.state.proofGap)?.pair, 'v | n.alt');
  s.canvas.setGlyph('v'); // the glyphs in view lead the default text, so the runs shift
  assert.equal(s.state.proofGap, null, 'a gap the text moved away from is dropped, not left pointing at another pair');
  await runCommand(s, 'scene proof vo');
  await runCommand(s, 'gap 0');
  await assert.rejects(runCommand(s, 'gap 0 junk'), /gap <n> \| gap off/);
  await assert.rejects(runCommand(s, 'gap kerning maybe'), /gap <n> \| gap off/);
  assert.equal((await runCommand(s, 'gap Off')).proofGap, null);
  assert.equal((await runCommand(s, 'gap kerning OFF')).proofKerning, false);
});

test('Proof: the gap check reuses the proof runs until the font, the text or the glyphs in view change', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await runCommand(s, 'scene proof');
  await runCommand(s, 'gap 0');
  const runs = s.proofRuns();
  s.canvas.clearHighlight(); s.canvas.setAllMasters(true); // emits that change none of them
  assert.equal(s.proofRuns(), runs, 'the same runs, not rebuilt');
  assert.deepEqual(s.canvas.proofGap().pair, ['v', 'n']);
  s.canvas.setGlyph('v');
  assert.notEqual(s.proofRuns(), runs, 'a different glyph in view rebuilds the default text');
  assert.equal(s.state.proofGap, null);
  await runCommand(s, 'scene proof vo');
  const typed = s.proofRuns();
  s.canvas.setGlyph('o');
  assert.equal(s.proofRuns(), typed, 'a typed text does not depend on the glyph in view');
  await runCommand(s, 'gap 0');
  await runCommand(s, 'edit renameGlyph glyph=o to=o.alt');
  assert.notEqual(s.proofRuns(), typed, 'an edit makes a new font, so the runs are rebuilt');
  assert.deepEqual(s.canvas.proofGap().pair, ['v', 'o.alt'], 'the o keeps its unicode, so the typed o is still that glyph');
});


test('Kerning pane list: every pair of the master in view, searchable and sortable, and its edits are one undo step each', async () => {
  const s = createSession({ font: createSampleFont() });
  await runCommand(s, 'edit setKerningGroup glyphs=o side=left group=O -- Group o');
  for (const [a, b, v] of [['n', 'o', -20], ['v', 'o', -40], ['o', 'v', -35], ['n', '@O', -10]]) await runCommand(s, `edit setKerningPair first=${a} second=${b} value=${v} -- Kern`);
  const light = s.font.masters[0].id, bold = s.font.masters[1].id;
  const pairs = (opts) => kerningListModel(s.font, light, opts).rows.map((r) => `${r.left} ${r.right} ${r.shown}`);
  assert.deepEqual(PAIR_SORTS, ['left', 'right', 'value']);
  assert.deepEqual(pairs(), ['n @O −10', 'n o −20', 'o v −35', 'v o −40'], 'by left, then right; a group shows as @name');
  assert.deepEqual(pairs({ sort: 'right' }), ['n @O −10', 'n o −20', 'v o −40', 'o v −35']);
  assert.deepEqual(pairs({ sort: 'value' }), ['v o −40', 'o v −35', 'n o −20', 'n @O −10'], 'the tightest pair first');
  assert.deepEqual(pairs({ query: 'V' }), ['o v −35', 'v o −40'], 'either side, any case');
  assert.deepEqual(pairs({ query: '@o' }), ['n @O −10'], 'a group by @name');
  assert.equal(kerningListModel(s.font, light).total, 4);
  assert.equal(kerningListModel(s.font, bold).total, 0, 'pairs are per master');
  // What the pane's field and Delete button run (the same functions the pane calls): the ops for the master in view,
  // by id, one undo step each; another master's pairs stay as they were.
  await runCommand(s, 'edit setKerningPair first=n second=o value=-60 masters=["Bold"] -- Kern Bold');
  const boldPairs = () => kerningListModel(s.font, bold).rows.map((r) => `${r.left} ${r.right} ${r.shown}`);
  const row = kerningListModel(s.font, light, { query: '@O' }).rows[0];
  assert.deepEqual(kernPairSteps(row, light, -15), [{ op: 'setKerningPair', args: { first: 'n', second: 'public.kern2.O', masters: [light], value: -15 } }]);
  s.act('edit', { steps: kernPairSteps(row, light, -15), why: 'Kern n @O' });
  assert.deepEqual(pairs({ query: '@O' }), ['n @O −15']);
  s.act('edit', { steps: kernPairSteps(kerningListModel(s.font, light, { query: 'n o' }).rows[0] ?? { first: 'n', second: 'o' }, light, -22), why: 'Kern n o' });
  assert.deepEqual(boldPairs(), ['n o −60'], 'the field writes the master in view only');
  assert.equal(kerningListModel(s.font, light).rows.find((r) => r.first === 'n' && r.second === 'o')?.value, -22);
  s.act('edit', { steps: kernPairSteps({ first: 'n', second: 'o' }, light), why: 'Delete kerning n o' });
  assert.deepEqual(boldPairs(), ['n o −60'], 'Delete removes the pair from the master in view only');
  s.act('edit', { steps: kernPairSteps(row, light), why: 'Delete kerning n @O' });
  assert.deepEqual(pairs({ query: '@O' }), []);
  // The field writes nothing for an empty or non-number entry (the pane then shows the stored value again).
  for (const t of ['', '  ', 'abc', '1e999', 'NaN']) assert.equal(parseKernValue(t), null, JSON.stringify(t));
  assert.equal(parseKernValue(' -15 '), -15);
  assert.equal(parseKernValue('−12.5'), -12.5, 'a typographic minus and a fraction are kept');
  assert.equal(parseKernValue('0'), 0, 'a typed 0 is a value');
  await runCommand(s, 'undo');
  assert.deepEqual(pairs({ query: '@O' }), ['n @O −15']);
});

test('the Kerning pane draws a page of pairs, and as far as the pair that last had focus (#556)', () => {
  const keys = Array.from({ length: 10 }, (_, i) => `k${i}`);
  assert.deepEqual(drawnRows(keys, 3, null), ['k0', 'k1', 'k2']);
  assert.deepEqual(drawnRows(keys, 3, 'k1'), ['k0', 'k1', 'k2'], 'a pair already drawn adds nothing');
  assert.equal(drawnRows(keys, 3, 'k6').at(-1), 'k6', 'an edit the sort moves down the list keeps its row');
  assert.deepEqual(drawnRows(keys, 3, 'gone'), ['k0', 'k1', 'k2'], 'a deleted pair holds nothing');
  assert.deepEqual(drawnRows(keys, 100, null), keys);
});
