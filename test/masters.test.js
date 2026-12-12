// Masters, axes and named instances (#66, #67): the operations, undo and redo,
// proposals, and the designspace round trip.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeLayer } from '../src/core/model.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createMemoryFS } from '../src/store/fs.js';
import { saveProject, loadProject } from '../src/store/project.js';
import { readSources, writeSources } from '../src/store/ufo.js';
import { exportTargets } from '../src/export/sources.js';
import { registry } from '../src/ops/index.js';
import { designspaceProblems } from '../src/core/designspace.js';

const metrics = { ascender: 750, capHeight: 700, xHeight: 500, baseline: 0, descender: -250 };
const rect = (x, y, w, h) => ({ closed: true, points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] });

/** One master, Regular at Width 100; an axis wdth from 25 to 100, no map. n has a stem and a treatment; a uses n as a component. */
function widthFont() {
  const n = makeLayer('n', 'Regular', 560, [rect(60, 0, 90, 500), rect(400, 0, 90, 480)]);
  n.treatments = [{ id: 't1', type: 'inkTrap', target: 'n3', params: { depth: 20 } }];
  n.anchors = [{ name: 'top', x: 280, y: 500 }];
  const a = makeLayer('a', 'Regular', 560, []);
  a.components = [{ id: 'c1', base: 'n', transform: [1, 0, 0, 1, 0, 0] }];
  return {
    familyName: 'Widths', unitsPerEm: 1000, rev: 0, defaultMaster: 'Regular',
    masters: [{ id: 'Regular', name: 'Regular', location: { wdth: 100 }, metrics: { ...metrics }, zones: { baseline: -12, xHeight: 12 } }],
    designspace: { axes: [{ id: 'axis1', tag: 'wdth', name: 'Width', minimum: 25, default: 100, maximum: 100, inner: '' }], instances: [], extra: [], extraSources: [] },
    glyphs: { n: { name: 'n', unicodes: [0x6e], layers: { Regular: n } }, a: { name: 'a', unicodes: [0x61], layers: { Regular: a } } },
  };
}

const layerOf = (s, g, m) => s.font.glyphs[g].layers[m];
const x = (layer, id) => layer.paths.flatMap((p) => p.points).find((p) => p.id === id).x;

test('duplicate a Width 100 master at 25: independent copy, same ids, only its x-height changes', () => {
  const s = createSession({ font: widthFont() });
  const r = s.tools.edit([{ op: 'addMaster', args: { name: 'Condensed', location: { wdth: 25 }, from: 'Regular' } }], { why: 'Add Condensed' });
  assert.equal(r.applied, true);
  assert.deepEqual(r.changes, ['masters', 'designspace']);
  assert.equal(r.results[0].master.id, 'Condensed');
  assert.equal(r.results[0].master.dir, 'Widths-Condensed.ufo');
  assert.deepEqual(s.font.masters.map((m) => [m.id, m.location.wdth]), [['Regular', 100], ['Condensed', 25]]);
  const donor = layerOf(s, 'n', 'Regular'), dup = layerOf(s, 'n', 'Condensed');
  // Same point ids (correspondence), separate arrays (nothing shared), treatments, anchors and components copied.
  assert.deepEqual(dup.paths.map((p) => p.points.map((q) => q.id)), donor.paths.map((p) => p.points.map((q) => q.id)));
  assert.notEqual(dup.paths, donor.paths);
  assert.notEqual(dup.paths[0].points, donor.paths[0].points);
  assert.deepEqual(dup.treatments, donor.treatments);
  assert.notEqual(dup.treatments, donor.treatments);
  assert.deepEqual(dup.anchors, donor.anchors);
  assert.deepEqual(layerOf(s, 'a', 'Condensed').components, layerOf(s, 'a', 'Regular').components);
  assert.equal(dup.masterId, 'Condensed');

  // Change only Condensed's x-height, then move a point there: Regular is untouched.
  s.tools.edit([{ op: 'setMaster', args: { master: 'Condensed', metrics: { xHeight: 520 } } }], { why: 'Taller x-height' });
  s.tools.edit([{ op: 'moveNodes', args: { ids: ['n3'], dx: -30, dy: 0 } }], { glyph: 'n', master: 'Condensed', why: 'Narrow' });
  assert.equal(s.font.masters[1].metrics.xHeight, 520);
  assert.equal(s.font.masters[0].metrics.xHeight, 500);
  assert.equal(x(layerOf(s, 'n', 'Condensed'), 'n3'), 120);
  assert.equal(x(layerOf(s, 'n', 'Regular'), 'n3'), 150);
  // A metric edit moves no artwork.
  assert.deepEqual(layerOf(s, 'n', 'Condensed').paths[1], layerOf(s, 'n', 'Regular').paths[1]);

  // Undo all three: one master again, no Condensed layers; redo brings them back.
  for (let i = 0; i < 3; i++) s.tools.history('undo');
  assert.deepEqual(s.font.masters.map((m) => m.id), ['Regular']);
  assert.equal(layerOf(s, 'n', 'Condensed'), undefined);
  for (let i = 0; i < 3; i++) s.tools.history('redo');
  assert.equal(s.font.masters[1].metrics.xHeight, 520);
  assert.equal(x(layerOf(s, 'n', 'Condensed'), 'n3'), 120);
});

test('an empty master has every glyph slot, with the donor widths and no outlines', () => {
  const s = createSession({ font: widthFont() });
  const r = s.tools.edit([{ op: 'addMaster', args: { name: 'Draft', location: { wdth: 50 }, copy: 'empty' } }]);
  assert.equal(r.applied, true);
  for (const g of ['n', 'a']) {
    const l = layerOf(s, g, 'Draft');
    assert.equal(l.paths.length, 0);
    assert.equal(l.width, 560);
  }
  assert.deepEqual(s.font.masters[1].ufo.fontinfo, {});
  assert.equal(s.font.masters[1].ufo.copyFrom, undefined);
});

test('refusals change nothing: same name, same location, unknown axis, default master, broken origin', () => {
  const s = createSession({ font: widthFont() });
  const before = s.font;
  const fails = [
    [{ op: 'addMaster', args: { name: 'Regular', location: { wdth: 25 } } }, /already called Regular/],
    [{ op: 'addMaster', args: { name: 'Twin', location: { wdth: 100 } } }, /same location/],
    [{ op: 'addMaster', args: { name: 'Tall', location: { HGHT: 10 } } }, /HGHT is not an axis/],
    [{ op: 'deleteMaster', args: { master: 'Regular' } }, /at least one master/],
    [{ op: 'setAxis', args: { axis: 'wdth', default: 50 } }, /axis default is user 50/],
    [{ op: 'setAxis', args: { axis: 'wdth', map: [[50, 30], [100, 20]] } }, /increase in both columns/],
    [{ op: 'addAxis', args: { tag: 'wdth', minimum: 0, default: 0, maximum: 1 } }, /already a wdth axis/],
  ];
  for (const [step, re] of fails) assert.throws(() => s.tools.edit([step]), re);
  assert.equal(s.font, before);
  assert.deepEqual(s.tools.history().undo, []);
  s.tools.edit([{ op: 'addMaster', args: { name: 'Condensed', location: { wdth: 25 } } }]);
  assert.throws(() => s.tools.edit([{ op: 'deleteMaster', args: { master: 'Regular' } }]), /default master; make another master the default first/);
});

test('swap the endpoints and the default in one step; linked instances follow, fixed ones stay; undo restores all', () => {
  const s = createSession({ font: widthFont() });
  s.tools.edit([
    { op: 'setAxis', args: { axis: 'wdth', minimum: 50, map: [[50, 25], [100, 100]] } },
    { op: 'addMaster', args: { name: 'Condensed', location: { wdth: 25 } } },
    { op: 'addInstance', args: { styleName: 'Condensed', location: { wdth: 50 } } },
    { op: 'addInstance', args: { styleName: 'SemiCondensed', location: { wdth: 75 } } },
    { op: 'addInstance', args: { styleName: 'Narrow end', linkedMaster: 'Condensed' } },
    { op: 'addInstance', args: { styleName: 'Wide end', linkedMaster: 'Regular' } },
  ], { why: 'Set up the width axis' });
  assert.deepEqual(designspaceProblems(s.font), []);
  // The instance called Condensed sits at user 50 = design 25, the master Condensed at design 25: different ids.
  const ctx = s.tools.context().designspace;
  assert.deepEqual(ctx.instances.map((i) => [i.id, i.styleName, i.design.wdth]), [['inst1', 'Condensed', 25], ['inst2', 'SemiCondensed', 62.5], ['inst3', 'Narrow end', 25], ['inst4', 'Wide end', 100]]);
  assert.deepEqual(ctx.masters.map((m) => m.id), ['Regular', 'Condensed']);
  const set = s.font;

  // Reverse both endpoints, and make Condensed (now at 100) the default: one step.
  const r = s.tools.edit([{ op: 'setLocations', args: { masters: { Regular: { wdth: 25 }, Condensed: { wdth: 100 } }, defaultMaster: 'Condensed' } }], { why: 'Swap the ends' });
  assert.equal(r.applied, true);
  const after = s.tools.context().designspace;
  assert.equal(after.defaultMaster, 'Condensed');
  assert.deepEqual(after.instances.map((i) => i.design.wdth), [25, 62.5, 100, 25]);
  // A swap one master at a time fails on the duplicate location halfway.
  s.tools.history('undo');
  for (const k of ['masters', 'defaultMaster', 'designspace']) assert.equal(s.font[k], set[k]);
  assert.throws(() => s.tools.edit([{ op: 'setMaster', args: { master: 'Regular', location: { wdth: 25 } } }]), /same location/);
});

test('designspace round trip: ids, user-space instances mapped once, links, zones and unrelated XML survive', async () => {
  const s = createSession({ font: widthFont() });
  s.font.designspace.extra = ['<rules>\n    <rule name="dollar"><conditionset><condition name="Width" minimum="25" maximum="60"/></conditionset><sub name="dollar" with="dollar.nostroke"/></rule>\n  </rules>'];
  s.tools.edit([
    { op: 'setAxis', args: { axis: 'wdth', minimum: 50, map: [[50, 25], [100, 100]] } },
    { op: 'addMaster', args: { name: 'Condensed', location: { wdth: 25 } } },
    { op: 'addInstance', args: { styleName: 'Condensed', location: { wdth: 50 } } },
    { op: 'addInstance', args: { styleName: 'Wide end', linkedMaster: 'Regular' } },
    { op: 'deleteInstance', args: { instance: 'Condensed' } },
    { op: 'addInstance', args: { styleName: 'Condensed', location: { wdth: 50 } } },
  ]);
  const fs = createMemoryFS();
  await saveProject(fs, s.font, { now: Date.parse('2026-12-12T01:00:00Z') });
  const ds = new TextDecoder().decode(fs.files.get('Widths.stemma/sources/Widths.designspace'));
  assert.match(ds, /<dimension name="Width" uservalue="50"\/>/);
  assert.match(ds, /<rules>[\s\S]*dollar\.nostroke/);
  assert.match(ds, /<key>com\.stemma\.designspace<\/key>/);
  assert.ok(ds.indexOf('<rules>') < ds.indexOf('<instances>'));
  const info = new TextDecoder().decode(fs.files.get('Widths.stemma/sources/Widths-Regular.ufo/fontinfo.plist'));
  assert.match(info, /postscriptBlueValues/);

  const { font } = await loadProject(fs);
  assert.deepEqual(font.designspace.instances.map((i) => [i.id, i.styleName, i.linkedMaster ?? null]), [['inst2', 'Wide end', 'Regular'], ['inst3', 'Condensed', null]]);
  assert.deepEqual(font.designspace.instances[1].location.wdth, { user: 50 });
  assert.deepEqual(font.masters[0].zones, { baseline: -12, xHeight: 12 });
  assert.equal(font.masters[1].ufo.dir, 'Widths-Condensed.ufo');
  // Mapped once: user 50 is design 25, not mapped again to something else.
  const t = exportTargets(font).targets.find((x) => x.styleName === 'Condensed' && x.kind === 'instance');
  assert.deepEqual([t.location.wdth, t.userLocation.wdth], [25, 50]);
  // A second save writes the designspace exactly as before.
  const again = await saveProject(fs, font);
  assert.ok(!again.written.some((p) => p.endsWith('.designspace')));
});

test('user 50 mapped to design 200 round trips without being mapped twice; an untouched instance is kept byte for byte', () => {
  const ds = `<?xml version="1.0" encoding="UTF-8"?>
<designspace format="5.0">
  <axes>
    <axis tag="HGHT" name="Height" minimum="50" maximum="100" default="50">
      <map input="50" output="200"/>
      <map input="100" output="400"/>
    </axis>
  </axes>
  <sources>
    <source filename="A.ufo" name="Low"><location><dimension name="Height" xvalue="200"/></location></source>
  </sources>
  <instances>
    <instance stylename="Low" familyname="T"   ><location><dimension name="Height" uservalue="50"/></location></instance>
    <instance filename="x.ufo" location="Extra Light"/>
  </instances>
</designspace>
`;
  const ufo = (dir) => [[`${dir}/metainfo.plist`, '<plist version="1.0"><dict><key>formatVersion</key><integer>3</integer></dict></plist>'],
    [`${dir}/fontinfo.plist`, '<plist version="1.0"><dict><key>familyName</key><string>T</string></dict></plist>'],
    [`${dir}/glyphs/contents.plist`, '<plist version="1.0"><dict/></plist>']];
  const tree = new Map([['T.designspace', ds], ...ufo('A.ufo')]);
  const { font } = readSources(tree, 'T.designspace');
  assert.deepEqual(font.designspace.instances[0].location, { HGHT: { user: 50 } });
  assert.match(font.designspace.instances[1].unsupported, /location label/);
  const out = writeSources(font, '').files.get('T.designspace');
  assert.ok(out.includes('<instance stylename="Low" familyname="T"   ><location><dimension name="Height" uservalue="50"/></location></instance>'));
  assert.ok(out.includes('<instance filename="x.ufo" location="Extra Light"/>'));
  const t = exportTargets(font).targets.find((x) => x.kind === 'instance');
  assert.deepEqual([t.location.HGHT, t.userLocation.HGHT], [200, 50]);
  // The label instance is kept, never edited.
  const s = createSession({ font });
  assert.throws(() => s.tools.edit([{ op: 'setInstance', args: { instance: 'inst2', styleName: 'X' } }]), /keeps as written/);
});

test('retag a custom axis: masters and instances follow; the axis keeps its id', () => {
  const s = createSession({ font: widthFont() });
  s.tools.edit([
    { op: 'addAxis', args: { tag: 'hght', name: 'Height', minimum: 0, default: 0, maximum: 100 } },
    { op: 'addInstance', args: { styleName: 'Tall', location: { wdth: 100, hght: 100 } } },
  ]);
  assert.ok(s.tools.context().designspace.axes.some((a) => a.id === 'axis2' && a.tag === 'hght'));
  const r = s.tools.edit([{ op: 'setAxis', args: { axis: 'axis2', tag: 'HGHT' } }]);
  assert.equal(r.applied, true);
  assert.equal(s.font.masters[0].location.HGHT, 0);
  assert.equal(s.font.masters[0].location.hght, undefined);
  assert.deepEqual(s.font.designspace.instances[0].location.HGHT, { user: 100 });
  assert.equal(s.font.designspace.axes.find((a) => a.id === 'axis2').tag, 'HGHT');
  // A lowercase custom tag is advice, not a failure.
  const w = s.tools.edit([{ op: 'addAxis', args: { tag: 'curv', minimum: 0, default: 0, maximum: 1 } }]);
  assert.ok(w.warnings.some((t) => /lowercase/.test(t)));
});

test('a master proposal is accepted whole and re-runs when the masters changed meanwhile', () => {
  const s = createSession({ font: widthFont() });
  const p = s.tools.edit([{ op: 'addMaster', args: { name: 'Condensed', location: { wdth: 25 } } }], { propose: true });
  assert.ok(p.proposal);
  assert.equal(s.font.masters.length, 1);
  assert.deepEqual(s.tools.context().proposals[0].changes, ['masters', 'designspace']);
  assert.throws(() => s.tools.commit(p.proposal, { glyphs: ['n'] }), /accept or reject it whole/);
  s.tools.edit([{ op: 'setMaster', args: { master: 'Regular', name: 'Normal' } }]);
  const c = s.tools.commit(p.proposal);
  assert.deepEqual(c.stale, []);
  assert.deepEqual(s.font.masters.map((m) => m.name), ['Normal', 'Condensed']);
  // A proposal whose re-run fails is stale and changes nothing.
  const q = s.tools.edit([{ op: 'addMaster', args: { name: 'Half', location: { wdth: 50 } } }], { propose: true });
  s.tools.edit([{ op: 'addMaster', args: { name: 'Other', location: { wdth: 50 } } }]);
  const before = s.font;
  assert.deepEqual(s.tools.commit(q.proposal).stale, ['n', 'a', '(masters)', '(designspace)']);
  assert.equal(s.font, before);
});

test('the CLI spells master and instance edits; layer steps can name a master added in the same edit', async () => {
  const s = createSession({ font: widthFont() });
  const r = await runCommand(s, 'edit addMaster name=Condensed location.wdth=25 from=Regular -- Add Condensed');
  assert.equal(r.applied, true);
  await runCommand(s, 'edit setMaster master=Condensed metrics.xHeight=520 zones.xHeight=14');
  assert.deepEqual([s.font.masters[1].metrics.xHeight, s.font.masters[1].zones.xHeight], [520, 14]);
  await runCommand(s, 'edit addInstance styleName=Condensed location.wdth=50');
  assert.equal(s.font.designspace.instances[0].styleName, 'Condensed');
  assert.equal((await runCommand(s, 'undo')).undo !== undefined, true);
  s.tools.edit([
    { op: 'addMaster', args: { name: 'Mid', location: { wdth: 60 } } },
    { op: 'moveNodes', glyph: 'n', master: 'Mid', args: { ids: ['n3'], dx: -10, dy: 0 } },
  ]);
  assert.equal(x(layerOf(s, 'n', 'Mid'), 'n3'), 140);
  assert.equal(x(layerOf(s, 'n', 'Regular'), 'n3'), 150);
  assert.ok(registry.get('addMaster').inverse === 'deleteMaster');
});

// ---------------------------------------------------------------- overshoot zones (#78)
import { zoneHits, checkZones } from '../src/core/checks.js';
import { createSampleFont } from '../src/data/sampleFont.js';

const zoneLayer = (ys) => ({ paths: [{ id: 'p1', points: ys.map((y, i) => ({ id: `n${i + 1}`, kind: 'node', x: i * 10, y })).concat([{ id: 'h9', kind: 'offcurve', x: 0, y: 717 }]) }] });

test('zones: cap 700 +16 takes 700 on the line, 716 inside and 717 outside; baseline -16 takes -16 inside and -17 outside', () => {
  const master = { metrics: { capHeight: 700 }, zones: { capHeight: 16, baseline: -16 } };
  const hits = zoneHits(zoneLayer([700, 716, 717, -16, -17, 0, 350, 690]), master);
  const by = Object.fromEntries(hits.map((h) => [h.y, [h.metric, h.place, h.off]]));
  assert.deepEqual(by[700], ['capHeight', 'on', 0]);
  assert.deepEqual(by[716], ['capHeight', 'inside', 0]);
  assert.deepEqual(by[717], ['capHeight', 'outside', 1]);
  assert.deepEqual(by[0], ['baseline', 'on', 0], 'a master with no baseline metric has its baseline at 0');
  assert.deepEqual(by[-16], ['baseline', 'inside', 0]);
  assert.deepEqual(by[-17], ['baseline', 'outside', 1]);
  assert.deepEqual(by[690], ['capHeight', 'outside', 10], 'below the line, on the side away from the zone, is outside');
  assert.equal(by[350], undefined, 'a node far from every zone is not listed');
  assert.ok(!hits.some((h) => h.id === 'h9'), 'handles are not listed');
  assert.deepEqual(checkZones(zoneLayer([717]), master).map((w) => [w.code, w.ids[0]]), [['outsideZone', 'n1']]);
  assert.deepEqual(zoneHits(zoneLayer([700]), { metrics: { capHeight: 700 } }), [], 'no zones, nothing listed');
});

test('zones: between two close zones a node belongs to the one it is in, and check reports only overshoots past an edge', () => {
  const master = { metrics: { capHeight: 700, ascender: 720 }, zones: { capHeight: 16, ascender: 12, baseline: -12 } };
  const by = Object.fromEntries(zoneHits(zoneLayer([712, 716, 733, 8, 716.004]), master).map((h) => [h.y, [h.metric, h.place]]));
  assert.deepEqual(by[712], ['capHeight', 'inside']);
  assert.deepEqual(by[716], ['capHeight', 'inside']);
  assert.deepEqual(by[716.004], ['capHeight', 'inside'], 'within the shared tolerance is inside, never "0 units outside"');
  assert.deepEqual(by[733], ['ascender', 'outside']);
  assert.deepEqual(by[8], ['baseline', 'outside'], 'the pane lists a node on the other side of the line');
  assert.deepEqual(checkZones(zoneLayer([8, 733]), master).map((w) => w.ids[0]), ['n2'], 'check leaves the other side of the line to the pane');
});

test('zones: check on named glyphs or the whole font reports overshoots too', async () => {
  const s = createSession({ font: createSampleFont() });
  await runCommand(s, 'edit setMaster master=Light zones.xHeight=4 -- zone');
  const r = await s.tools.check('n');
  assert.deepEqual(r.warnings.filter((w) => w.code === 'outsideZone').map((w) => [w.glyph, w.master]), [['n', 'Light']]);
});

test('scene zones turns the zones overlay on and off, as the Zones pane switch does', async () => {
  const s = createSession({ font: widthFont() });
  assert.deepEqual(await runCommand(s, 'scene zones'), { showZones: false }, 'off by default, and with no on or off it reports');
  const before = s.font;
  const scene = s.state.scene;
  assert.deepEqual(await runCommand(s, 'scene zones on'), { showZones: true });
  assert.equal(s.state.showZones, true);
  assert.equal(s.state.scene, scene, 'it is a switch, not a scene');
  assert.deepEqual(await runCommand(s, 'scene zones off'), { showZones: false });
  assert.equal(s.font, before, 'the switch never changes the font');
  await assert.rejects(async () => runCommand(s, 'scene zones maybe'), /give on or off/);
});
