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
import { exportTargets, resolveExportTarget } from '../src/export/sources.js';
import { registry } from '../src/kernel/index.js';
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

test('scene show hides and shows parts of the glyph on the canvas, as Glyphs\' View menu does', async () => {
  const s = createSession({ font: widthFont() });
  const { VIEW_PARTS } = await import('../src/core/scenes.js');
  const { screenHelpers } = await import('../src/agent/screenView.js');
  const modes = () => screenHelpers(s.state).screenNow().modes;
  assert.deepEqual(VIEW_PARTS.map((p) => p.id), ['nodes', 'metrics', 'anchors', 'image', 'fill']);
  assert.deepEqual(await runCommand(s, 'scene show'), { hidden: [] }, 'everything shown at first, and with no part it reports');
  const before = s.font;
  assert.deepEqual(await runCommand(s, 'scene show metrics off'), { hidden: ['metrics'] });
  assert.deepEqual(await runCommand(s, 'scene show nodes off'), { hidden: ['nodes', 'metrics'] }, 'kept in the menu\'s order');
  assert.deepEqual(await runCommand(s, 'scene show nodes off'), { hidden: ['nodes', 'metrics'] }, 'hiding twice is the same');
  assert.ok(modes().includes('partsHidden'), 'the agent sees that parts are hidden');
  assert.deepEqual(await runCommand(s, 'scene show metrics on'), { hidden: ['nodes'] });
  await runCommand(s, 'scene show nodes on');
  assert.ok(!modes().includes('partsHidden'));
  assert.equal(s.font, before, 'a view change never changes the font');
  assert.equal(s.undoStack?.length ?? 0, 0);
  await assert.rejects(async () => runCommand(s, 'scene show metrics maybe'), /give a part and on or off/);
  await assert.rejects(async () => runCommand(s, 'scene show guides off'), /No view part "guides"; the parts are nodes, metrics/);
});

// #88: transfer a drawing between masters, and the separate x-height edit.
test('#88: a path-only transfer keeps the destination advance (right 468); a bearing-aware one gives 26/24 and 156', async () => {
  const { createSampleFont } = await import('../src/data/sampleFont.js');
  const make = () => {
    const font = createSampleFont();
    font.glyphs.i = { name: 'i', unicodes: [], layers: {
      'm-light': makeLayer('i', 'm-light', 156, [rect(26, 0, 106, 500)]),
      // Bold's ids differ from Light's (a box first), so a replace reuses ids for other points.
      'm-bold': makeLayer('i', 'm-bold', 600, [rect(0, 0, 10, 10), rect(100, 0, 400, 500)]),
    } };
    return createSession({ font, glyph: 'i', master: 'm-bold' });
  };
  const transfer = async (s, take, mode = 'replace') => {
    const r = await runCommand(s, `edit ${JSON.stringify([{ op: 'setLayerFrom', args: { from: 'Light', to: 'Bold', take, mode }, glyph: 'i', master: 'Bold', scope: 'this' }])} -- Bring Light's i into Bold`);
    if (r.proposal) await runCommand(s, `accept ${r.proposal}`);
    return s.font.glyphs.i.layers['m-bold'];
  };
  const side = (l) => { const xs = l.paths.flatMap((p) => p.points.map((q) => q.x)); return [Math.min(...xs), l.width - Math.max(...xs), l.width]; };

  const s1 = make();
  const light = JSON.stringify(s1.font.glyphs.i.layers['m-light']);
  const outlines = await transfer(s1, 'outlines');
  assert.deepEqual(side(outlines), [26, 468, 600], 'paths only: Bold keeps 600, so 468 is left on the right');
  assert.deepEqual(outlines.paths[0].points.map((q) => q.id), JSON.parse(light).paths[0].points.map((q) => q.id), 'replace keeps the donor ids, so the masters stay compatible');
  assert.equal(JSON.stringify(s1.font.glyphs.i.layers['m-light']), light, 'the donor is untouched');
  await runCommand(s1, 'undo');
  assert.deepEqual(side(s1.font.glyphs.i.layers['m-bold']), [0, 100, 600], 'undo restores the Bold drawing');

  const s2 = make();
  // An open proposal that moves Bold's n3 (the box corner) must not land on Light's n3 after the transfer.
  const held = await runCommand(s2, `edit ${JSON.stringify([{ op: 'moveNodes', args: { ids: ['n3'], dx: 7, dy: 7 }, glyph: 'i', master: 'Bold', scope: 'this' }])} --propose -- Nudge the box`);
  assert.ok(held.proposal, 'the nudge is held open');
  const epoch = s2.font.glyphs.i.layers['m-bold'].idEpoch;
  const r2 = await runCommand(s2, `edit ${JSON.stringify([{ op: 'setLayerFrom', args: { from: 'Light', to: 'Bold', take: 'bearings' }, glyph: 'i', master: 'Bold', scope: 'this' }])} -- Bring Light's i into Bold`);
  assert.ok(r2.warnings.some((w) => /^transferred: .*2 path\(s\), left 0, right 100, advance 600 → 1 path\(s\), left 26, right 24, advance 156/.test(w)), JSON.stringify(r2.warnings));
  await runCommand(s2, `accept ${r2.proposal}`);
  assert.deepEqual(side(s2.font.glyphs.i.layers['m-bold']), [26, 24, 156], 'bearings: 26 and 24 with advance 156');
  assert.notEqual(s2.font.glyphs.i.layers['m-bold'].idEpoch, epoch, 'ids now name other points');
  await assert.rejects(runCommand(s2, `accept ${held.proposal}`), /stale|ids/);
  assert.deepEqual(s2.font.glyphs.i.layers['m-bold'].paths[0].points.find((q) => q.id === 'n3'), { id: 'n3', x: 132, y: 0, kind: 'node', nodeType: 'corner' }, 'Light\'s n3 did not move');

  const s3 = make();
  const appended = await transfer(s3, 'outlines', 'append');
  assert.equal(appended.paths.length, 3, 'append keeps what was there');
  const ids = appended.paths.flatMap((p) => [p.id, ...p.points.map((q) => q.id)]);
  assert.equal(new Set(ids).size, ids.length, 'append gives fresh ids');

  // Refusals: a component the take would drop, and a treatment that would lose its node.
  const s4 = make();
  s4.font.glyphs.i.layers['m-light'].components = [{ id: 'c1', base: 'n', transform: [1, 0, 0, 1, 0, 0] }];
  await assert.rejects(transfer(s4, 'outlines'), /components \(n\)/);
  const s5 = make();
  s5.font.glyphs.i.layers['m-bold'].treatments = [{ id: 't1', type: 'inkTrap', target: { node: 'n99' } }];
  await assert.rejects(transfer(s5, 'bearings'), /treatment t1 on n99 would lose its target/);
  // An ending must still be an ending: Light's rect is closed.
  const s6 = make();
  s6.font.glyphs.i.layers['m-bold'].treatments = [{ id: 't2', type: 'serif', target: { ending: 's3' } }];
  await assert.rejects(transfer(s6, 'outlines'), /treatment t2 on s3/);
  // Smart layers are refused rather than left behind; an empty donor is refused rather than wiping.
  const s7 = make();
  s7.font.glyphs.i.smartLayers = { 'm-bold': [{ ...structuredClone(s7.font.glyphs.i.layers['m-bold']), smartId: 's1' }] };
  await assert.rejects(transfer(s7, 'outlines'), /smart layers/);
  const s8 = make();
  s8.font.glyphs.i.layers['m-light'].paths = [];
  await assert.rejects(transfer(s8, 'outlines'), /is empty/);
  // take "layer" brings anchors and treatments too.
  const s9 = make();
  s9.font.glyphs.i.layers['m-light'].anchors = [{ id: 'a9', name: 'top', x: 79, y: 500 }];
  const whole = await transfer(s9, 'layer');
  assert.deepEqual([whole.anchors.map((a) => [a.name, a.x]), side(whole)], [[['top', 79]], [26, 24, 156]]);
});

test('#88: moving the upper 16 points of n down 380 keeps the baseline corners; x-height 120 alone moves no outline', async () => {
  const { createSampleFont } = await import('../src/data/sampleFont.js');
  const s = createSession({ font: createSampleFont(), glyph: 'n', master: 'm-light' });
  const layer = () => s.font.glyphs.n.layers['m-light'];
  const base = layer().paths[0].points.filter((q) => q.y === 0).map((q) => q.id);
  const upper = layer().paths[0].points.filter((q) => q.y !== 0).map((q) => q.id);
  assert.equal(base.length, 4);
  assert.equal(upper.length, 16);
  const baseBefore = JSON.stringify(layer().paths[0].points.filter((q) => q.y === 0));
  await runCommand(s, `edit ${JSON.stringify([{ op: 'transformPoints', args: { ids: upper, matrix: [1, 0, 0, 1, 0, -380] } }])} -- Shorten Light's n to a 120 stem`);
  assert.equal(JSON.stringify(layer().paths[0].points.filter((q) => base.includes(q.id))), baseBefore, 'the four baseline corners stay');
  assert.equal(Math.max(...layer().paths[0].points.filter((q) => q.kind === 'node').map((q) => q.y)), 125, 'the shoulder top');
  assert.deepEqual(layer().paths[0].points.filter((q) => ['n20', 'n21'].includes(q.id)).map((q) => q.y), [120, 120], 'the upper stem ends at 120');
  const outline = JSON.stringify(s.font.glyphs);
  await runCommand(s, `edit ${JSON.stringify([{ op: 'setMaster', args: { master: 'Light', metrics: { xHeight: 120 } } }])} -- Light's x-height follows the short n`);
  assert.equal(s.font.masters.find((m) => m.name === 'Light').metrics.xHeight, 120);
  assert.equal(s.font.masters.find((m) => m.name === 'Bold').metrics.xHeight, 500, 'the other master keeps 500');
  assert.equal(JSON.stringify(s.font.glyphs), outline, 'a reference line edit moves no outline');
});

test('#88: an unscoped setLayerFrom in a three-master font changes only the destination, and only after review', async () => {
  const { createSampleFont } = await import('../src/data/sampleFont.js');
  const s = createSession({ font: createSampleFont(), glyph: 'n', master: 'm-light' });
  await runCommand(s, `edit ${JSON.stringify([{ op: 'addMaster', args: { name: 'Black', location: { wght: 900 }, from: 'Bold' } }])} -- A third master`);
  const black = s.font.masters.find((m) => m.name === 'Black').id;
  const snap = () => Object.fromEntries(Object.entries(s.font.glyphs.n.layers).map(([m, l]) => [m, JSON.stringify(l.paths) + l.width]));
  const before = snap();
  // The flat CLI spelling, with no scope: a proposal that names the destination, and nothing changes yet.
  const r = await runCommand(s, 'edit setLayerFrom from=Light to=Bold take=bearings -- Light\'s n into Bold');
  assert.ok(r.proposal, JSON.stringify(r));
  assert.match(r.reason, /replaces Bold's drawing with Light's/);
  assert.deepEqual(snap(), before, 'nothing is overwritten before accept');
  await runCommand(s, `accept ${r.proposal}`);
  const after = snap();
  assert.equal(after['m-bold'], before['m-light'], 'Bold now has Light\'s drawing and advance');
  assert.equal(after['m-light'], before['m-light']);
  assert.equal(after[black], before[black], 'Black is untouched');
  await assert.rejects(runCommand(s, 'edit setLayerFrom from=Light to=Light -- nothing'), /both Light/);
});

// #88: an edit to the designspace shows what moves, with proofs; names that rank places by height
// against what they measure are flagged for review, never renamed.
function heightsFont(names, { composite = false } = {}) {
  const font = {
    familyName: 'Heights', unitsPerEm: 1000, rev: 0, defaultMaster: 'Condensed',
    masters: [
      { id: 'Condensed', name: 'Condensed', location: { wdth: 25 }, metrics: { ...metrics } },
      { id: 'Wide', name: 'Wide', location: { wdth: 100 }, metrics: { ...metrics, xHeight: 120 } },
    ],
    designspace: { axes: [{ id: 'axis1', tag: 'wdth', name: 'Width', minimum: 25, default: 25, maximum: 100, inner: '' }], instances: names.map(([n, at], k) => ({ id: `instance${k + 1}`, name: n, familyName: 'Heights', styleName: n, location: { wdth: { user: at } }, extra: [] })), extra: [], extraSources: [] },
    glyphs: { i: { name: 'i', unicodes: [0x69], layers: {
      Condensed: makeLayer('i', 'Condensed', 156, [rect(26, 0, 106, 500)]),
      Wide: makeLayer('i', 'Wide', 156, [rect(26, 0, 106, 120)]),
    } } },
  };
  // j is i as a component, so its proof is i's ink.
  if (composite) font.glyphs.j = { name: 'j', unicodes: [0x6a], layers: Object.fromEntries(['Condensed', 'Wide'].map((m) => [m, { ...makeLayer('j', m, 156, []), components: [{ id: 'c1', base: 'i', transform: [1, 0, 0, 1, 0, 0] }] }])) };
  return createSession({ font, glyph: composite ? 'j' : 'i' });
}
const retag = [
  { op: 'setAxis', args: { axis: 'wdth', tag: 'HGHT', name: 'Height' } },
  { op: 'setLocations', args: { masters: { Wide: { HGHT: 25 }, Condensed: { HGHT: 100 } }, defaultMaster: 'Wide' } },
];

test('#88: the retag-and-swap edit previews tags, places, the default and proofs at each named place', async () => {
  const s = heightsFont([['SemiTall', 50], ['Medium', 75]]);
  const r = await runCommand(s, `edit ${JSON.stringify(retag)} -- Width as Height`);
  assert.ok(r.applied, JSON.stringify(r));
  const d = r.designspace;
  assert.deepEqual(d.axes, [{ id: 'axis1', before: { tag: 'wdth', name: 'Width' }, after: { tag: 'HGHT', name: 'Height' } }]);
  assert.deepEqual(d.places.map((p) => [p.name, p.before, p.after]), [
    ['Condensed', { wdth: 25 }, { HGHT: 100 }], ['Wide', { wdth: 100 }, { HGHT: 25 }],
    ['SemiTall', { wdth: 50 }, { HGHT: 50 }], ['Medium', { wdth: 75 }, { HGHT: 75 }],
  ]);
  assert.deepEqual(d.defaultMaster, { before: 'Condensed', after: 'Wide' });
  assert.deepEqual(d.proofs.map((p) => [p.name, p.default, Math.round(p.height), p.advance, p.baseline]), [
    ['Condensed', false, 500, 156, 0], ['Wide', true, 120, 156, 0], ['SemiTall', false, 247, 156, 0], ['Medium', false, 373, 156, 0],
  ]);
  assert.deepEqual(d.warnings, [], 'SemiTall at 50 is shorter than Medium, but "semitall" is not a size word');
  // A label-only edit still previews (the name), and an edit that moves nothing in the designspace has none.
  assert.deepEqual((await runCommand(s, `edit ${JSON.stringify([{ op: 'setAxis', args: { axis: 'HGHT', name: 'Height (draft)' } }])} -- Label`)).designspace.axes[0].after, { tag: 'HGHT', name: 'Height (draft)' });
  assert.equal((await runCommand(s, 'edit moveNodes ids=n2 dx=1 dy=0 -- Nudge')).designspace, undefined);
});

test('#88: Tall at 50 measuring shorter than Medium at 75 makes the retag a proposal with a warning, and renames nothing', async () => {
  const s = heightsFont([['Tall', 50], ['Medium', 75]]);
  const r = await runCommand(s, `edit ${JSON.stringify(retag)} -- Width as Height`);
  assert.ok(r.proposal, 'held for review');
  assert.match(r.reason, /review: Tall \(HGHT 50\) measures 246\.67 on i, shorter than Medium \(HGHT 75\) at 373\.33/);
  assert.ok(r.warnings.some((w) => /^sizeOrder: Tall .*Stemma does not rename them/.test(w)));
  assert.equal(s.font.designspace.axes[0].tag, 'wdth', 'nothing applied before accept');
  await runCommand(s, `accept ${r.proposal}`);
  assert.equal(s.font.designspace.axes[0].tag, 'HGHT');
  assert.deepEqual(s.font.designspace.instances.map((i) => i.name), ['Tall', 'Medium'], 'the names are left as they are');
});

test('#88: the retag preview reads as lines on the decision card', async () => {
  const { designspaceLines } = await import('../src/agent/designspacePreview.js');
  const s = heightsFont([['Tall', 50], ['Medium', 75]]);
  const r = await runCommand(s, `edit ${JSON.stringify(retag)} -- Width as Height`);
  const p = s.state.proposals.get(r.proposal);
  assert.deepEqual(designspaceLines(p.designspace), [
    'Axis Width (wdth) → Height (HGHT)',
    'Master Condensed: wdth 25 → HGHT 100', 'Master Wide: wdth 100 → HGHT 25',
    'Instance Tall: wdth 50 → HGHT 50', 'Instance Medium: wdth 75 → HGHT 75',
    'Default master: Condensed → Wide',
    'Proof of i (top of the ink, advance): Condensed 500, 156; Wide (default) 120, 156; Tall 246.67, 156; Medium 373.33, 156',
  ]);
  assert.ok(p.warnings.some((w) => w.code === 'sizeOrder'));
  assert.deepEqual(designspaceLines(null), []);
});

test('#88: names in the right order give no warning; a mismatch that was already there is warned about, not held again', async () => {
  const ok = heightsFont([['Medium', 50], ['Tall', 75]]);
  const r = await runCommand(ok, `edit ${JSON.stringify(retag)} -- Width as Height`);
  assert.ok(r.applied);
  assert.deepEqual(r.designspace.warnings, [], 'Medium below Tall measures below it');
  const s = heightsFont([['Tall', 50], ['Medium', 75]]);
  await runCommand(s, `accept ${(await runCommand(s, `edit ${JSON.stringify(retag)} -- Width as Height`)).proposal}`);
  const label = await runCommand(s, `edit ${JSON.stringify([{ op: 'setAxis', args: { axis: 'HGHT', name: 'Height (draft)' } }])} -- Label`);
  assert.ok(label.applied, 'the same mismatch does not hold a later edit');
  assert.ok(label.warnings.some((w) => /^sizeOrder: Tall/.test(w)), 'but it is still named');
  // Renaming is a way to make the mismatch too, and it is caught.
  const t = heightsFont([['Short', 50], ['Medium', 75]]);
  assert.ok((await runCommand(t, `edit ${JSON.stringify(retag)} -- Width as Height`)).applied);
  const renamed = await runCommand(t, `edit ${JSON.stringify([{ op: 'setInstance', args: { instance: 'Short', styleName: 'Tall' } }])} -- Rename`);
  assert.ok(renamed.proposal, JSON.stringify(renamed));
  assert.ok(renamed.designspace.places.some((p) => p.nameBefore === 'Short' && p.name === 'Tall'));
  // A width axis is not a height axis: the same names are not compared there.
  const w = heightsFont([['Tall', 50], ['Medium', 75]]);
  const wr = await runCommand(w, `edit ${JSON.stringify([{ op: 'setLocations', args: { masters: { Wide: { wdth: 25 }, Condensed: { wdth: 100 } }, defaultMaster: 'Wide' } }])} -- Swap on Width`);
  assert.ok(wr.applied);
  assert.deepEqual(wr.designspace.warnings, []);
});

test('#88: the preview gives user coordinates through an axis map, deleted places, and proofs that count components', async () => {
  const s = heightsFont([['Tall', 50], ['Medium', 75]], { composite: true });
  const r = await runCommand(s, `edit ${JSON.stringify(retag)} -- Width as Height`);
  assert.deepEqual(r.designspace.proofs.map((p) => [p.glyph, Math.round(p.height)]), [['j', 500], ['j', 120], ['j', 247], ['j', 373]]);
  assert.ok(r.proposal, 'the composite in view still finds the mismatch');
  await runCommand(s, `accept ${r.proposal}`);
  // A map: user 25 to 100 is design 0 to 1000. Places print in user coordinates.
  await runCommand(s, `edit ${JSON.stringify([{ op: 'setAxis', args: { axis: 'HGHT', map: [[25, 25], [50, 60], [100, 100]] } }])} -- Map`);
  const m = await runCommand(s, `edit ${JSON.stringify([{ op: 'setInstance', args: { instance: 'Tall', location: { HGHT: 40 } } }])} -- Move Tall`);
  const tall = m.designspace.places.find((p) => p.name === 'Tall');
  assert.deepEqual([tall.before, tall.after], [{ HGHT: 50 }, { HGHT: 40 }], 'the person\'s coordinates, not the design ones (60 and 46)');
  const d = await runCommand(s, `edit ${JSON.stringify([{ op: 'deleteInstance', args: { instance: 'Medium' } }])} -- Drop Medium`);
  const { designspaceLines } = await import('../src/agent/designspacePreview.js');
  assert.ok(designspaceLines(d.designspace).includes('Instance deleted: Medium (HGHT 75)'), designspaceLines(d.designspace).join(' | '));
});

test('#88: a held retag goes stale when the places it previewed change before accept', async () => {
  const s = heightsFont([['Tall', 50], ['Medium', 75]]);
  const r = await runCommand(s, `edit ${JSON.stringify(retag)} -- Width as Height`);
  assert.ok(r.proposal);
  await runCommand(s, `edit ${JSON.stringify([{ op: 'setInstance', args: { instance: 'Tall', location: { wdth: 30 } } }])} -- Move Tall`);
  await assert.rejects(runCommand(s, `accept ${r.proposal}`), /stale: the masters, instances or axes changed since its designspace preview/);
  assert.equal(s.font.designspace.axes[0].tag, 'wdth', 'nothing landed');
});

/** Light at 0, Medium and Bold together at 100, as a file can arrive (#922). @param {number} [bold] */
function twinFont(bold = 100) {
  const masters = [['Light', 0], ['Medium', 100], ['Bold', bold]].map(([name, wght]) => ({ id: name, name, location: { wght }, metrics: { ...metrics } }));
  return {
    familyName: 'Twins', unitsPerEm: 1000, rev: 0, defaultMaster: 'Light', masters,
    designspace: { axes: [{ id: 'axis1', tag: 'wght', name: 'Weight', minimum: 0, default: 0, maximum: 200, inner: '' }], instances: [{ id: 'inst1', name: 'Mid', familyName: 'Twins', styleName: 'Mid', location: { wght: { user: 50 } }, extra: [] }], extra: [], extraSources: [] },
    glyphs: { n: { name: 'n', unicodes: [0x6e], layers: { Light: makeLayer('n', 'Light', 300, [rect(50, 0, 100, 500)]), Medium: makeLayer('n', 'Medium', 340, [rect(50, 0, 140, 500)]), Bold: makeLayer('n', 'Bold', 400, [rect(50, 0, 200, 500)]) } } },
  };
}
const NOT_THEN = /^notProofed: Medium and Bold sat at the same location before this edit, so what n measured then could not be compared; the edit was applied$/;
const apart = [{ op: 'setMaster', args: { master: 'Bold', location: { wght: 200 } } }];

test('#922: an edit that moves two masters apart goes through from every door, and says what it could not work out', async () => {
  for (const steps of [apart, [{ op: 'setLocations', args: { masters: { Bold: { wght: 200 } } } }], [{ op: 'deleteMaster', args: { master: 'Bold' } }]]) {
    const s = createSession({ font: twinFont(), glyph: 'n' });
    const r = await runCommand(s, `edit ${JSON.stringify(steps)} -- Apart`);
    assert.ok(r.applied, JSON.stringify(r));
    assert.deepEqual(designspaceProblems(s.font), []);
    assert.equal(r.warnings.filter((w) => NOT_THEN.test(w)).length, 1, r.warnings.join(' | '));
    assert.equal(r.designspace.notProofed.length, 1);
    assert.ok(r.designspace.proofs.length && r.designspace.proofs.every((p) => p.height === 500), 'the font as it is now is proofed');
    await runCommand(s, 'undo');
    assert.equal(s.font.masters.find((m) => m.name === 'Bold').location.wght, 100);
  }
  // The Masters pane runs its edits through act, and shows the warnings.
  const pane = createSession({ font: twinFont(), glyph: 'n' });
  const p = pane.act('edit', { steps: apart, why: 'Change master Bold' });
  assert.ok(p.applied && p.warnings.some((w) => NOT_THEN.test(w)));
  const plan = await runCommand(createSession({ font: twinFont(), glyph: 'n' }), `edit ${JSON.stringify(apart)} --plan`);
  assert.match(plan.text ?? JSON.stringify(plan), /notProofed/);
  assert.doesNotMatch(JSON.stringify(plan), /was applied/);
  // Masters that were apart say nothing.
  const far = createSession({ font: twinFont(200), glyph: 'n' });
  const q = await runCommand(far, `edit ${JSON.stringify([{ op: 'setMaster', args: { master: 'Bold', location: { wght: 180 } } }])} -- Move`);
  assert.deepEqual([q.applied, q.warnings, q.designspace.notProofed], [true, [], undefined]);
});

test('#922: a proposal that moves two masters apart is accepted, also after another edit to the places', async () => {
  const s = createSession({ font: twinFont(), glyph: 'n' });
  const r = await runCommand(s, `edit ${JSON.stringify(apart)} --propose -- Apart`);
  assert.ok(r.proposal);
  assert.ok(s.state.proposals.get(r.proposal).warnings.some((w) => w.code === 'notProofed'), 'the decision card lists it');
  assert.doesNotMatch(JSON.stringify(r), /was applied/);
  // Deleting an instance neither joins nor parts the masters: it goes through, with no proof after it.
  const d = await runCommand(s, `edit ${JSON.stringify([{ op: 'deleteInstance', args: { instance: 'Mid' } }])} -- Drop Mid`);
  assert.ok(d.applied);
  assert.deepEqual(d.designspace.proofs, []);
  assert.match(d.designspace.notProofed[1], /^Medium and Bold sit at the same location after this edit, so there is no proof of n$/);
  await runCommand(s, `accept ${r.proposal}`);
  assert.equal(s.font.masters.find((m) => m.name === 'Bold').location.wght, 200);
  assert.equal(s.font.designspace.instances.length, 0);
});

test('#922: an edit that puts two masters, or a master and an intermediate layer, together is still refused', async () => {
  const s = createSession({ font: twinFont(200), glyph: 'n' });
  await assert.rejects(runCommand(s, `edit ${JSON.stringify([{ op: 'setMaster', args: { master: 'Bold', location: { wght: 100 } } }])}`), /masters Medium and Bold sit at the same location/);
  await runCommand(s, `edit ${JSON.stringify([{ op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 150 } } }])} -- Brace`);
  const font = s.font;
  await assert.rejects(runCommand(s, `edit ${JSON.stringify([{ op: 'setMaster', args: { master: 'Bold', location: { wght: 150 } } }])}`), /would put Bold and the intermediate layer \{150\} of Light at the same location, so n could not be drawn/);
  assert.equal(s.font, font, 'nothing changed');
});

/** heightsFont with the glyph in view, i, given a layer of each master at 60, as a .glyphs file can hold; with n, a copy of i without them. @param {boolean} withN */
function layersMeet(withN) {
  const { font } = heightsFont([['Medium', 50], ['Semi', 75]]);
  const { i } = font.glyphs;
  font.designspace.axes[0] = { ...font.designspace.axes[0], tag: 'HGHT', name: 'Height' };
  font.masters = font.masters.map((m, k) => ({ ...m, location: { HGHT: [100, 25][k] } }));
  font.defaultMaster = 'Wide';
  font.designspace.instances = font.designspace.instances.map((x) => ({ ...x, location: { HGHT: x.location.wdth } }));
  font.designspace.intermediates = ['Condensed', 'Wide'].map((master, k) => ({ id: `i${k + 1}`, master, name: '{60}', location: { HGHT: 60 } }));
  if (withN) font.glyphs.n = { name: 'n', unicodes: [0x6e], layers: Object.fromEntries(Object.entries(i.layers).map(([m, l]) => [m, { ...structuredClone(l), glyph: 'n' }])) };
  font.glyphs.i = { ...i, intermediates: { i1: { ...structuredClone(i.layers.Condensed) }, i2: { ...structuredClone(i.layers.Wide) } } };
  return createSession({ font, glyph: 'i' });
}

test('#922: where two layers of the glyph in view meet, the next glyph is measured, and with none a ranked name waits for review', async () => {
  // Medium at 50 measures 246.67 and the instance at 75 measures 373.33, so calling that one Short is the wrong way round (#88).
  const rename = `edit ${JSON.stringify([{ op: 'setInstance', args: { instance: 'Semi', styleName: 'Short' } }])} -- Rename`;
  const s = layersMeet(true);
  const r = await runCommand(s, rename);
  assert.ok(r.proposal, JSON.stringify(r));
  assert.match(r.reason, /^review: Medium \(HGHT 50\) measures 246\.67 on n, shorter than Short \(HGHT 75\) at 373\.33/);
  assert.deepEqual(r.designspace.notProofed, ['the intermediate layer {60} of Condensed and the intermediate layer {60} of Wide sit at the same location after this edit, so n is measured in place of i']);
  // The font was measured on n too, so a mismatch that was there does not hold the next edit.
  await runCommand(s, `accept ${r.proposal}`);
  assert.ok((await runCommand(s, `edit ${JSON.stringify([{ op: 'setAxis', args: { axis: 'HGHT', name: 'Height (draft)' } }])} -- Label`)).applied);

  const alone = layersMeet(false);
  const q = await runCommand(alone, rename);
  assert.ok(q.proposal, JSON.stringify(q));
  assert.match(q.reason, /^review: the names Medium and Short rank those places by height, and no glyph could be measured to check them: the intermediate layer \{60\} of Condensed and/);
  assert.equal(alone.font.designspace.instances[1].styleName, 'Semi', 'nothing applied');
  // Names that rank nothing have nothing to check.
  assert.ok((await runCommand(layersMeet(false), `edit ${JSON.stringify([{ op: 'setInstance', args: { instance: 'Semi', styleName: 'Half' } }])} -- Rename`)).applied);
});

test('#922: a name that disagrees with its height is held as new when the font before could not be measured; three at one place are named as a list', async () => {
  /** @param {[string, number, number][]} list name, place, ink height */
  const tower = (list) => {
    const font = twinFont();
    font.designspace.axes[0] = { ...font.designspace.axes[0], tag: 'HGHT', name: 'Height', maximum: 100 };
    font.designspace.instances = [];
    font.masters = list.map(([name, HGHT]) => ({ id: name, name, location: { HGHT }, metrics: { ...metrics } }));
    font.defaultMaster = list[0][0];
    font.glyphs.n.layers = Object.fromEntries(list.map(([name, , h]) => [name, makeLayer('n', name, 300, [rect(50, 0, 100, h)])]));
    return createSession({ font, glyph: 'n' });
  };
  const s = tower([['Low', 0, 500], ['Tall', 100, 120], ['High', 100, 120]]);
  const r = await runCommand(s, `edit ${JSON.stringify([{ op: 'setMaster', args: { master: 'High', location: { HGHT: 50 } } }])} -- Apart`);
  assert.ok(r.proposal, JSON.stringify(r));
  assert.match(r.reason, /^review: (Tall|High) \(HGHT \d+\) measures 120 on n, shorter than Low/);
  assert.match(r.designspace.notProofed[0], /^Tall and High sat at the same location before this edit/);
  // The list order of the masters does not matter to which pair an edit makes, and three are named together.
  const t = tower([['A', 0, 500], ['B', 100, 500], ['C', 100, 500], ['D', 100, 500]]);
  const u = await runCommand(t, `edit ${JSON.stringify([{ op: 'setLocations', args: { masters: { C: { HGHT: 40 }, D: { HGHT: 70 } } } }])} -- Apart`);
  assert.match(u.warnings[0], /^notProofed: B, C and D sat at the same location before this edit/);
});

test('#922: a refusal names the pair the edit made, not one that was there or one of another glyph', async () => {
  const { designspacePreview } = await import('../src/agent/designspacePreview.js');
  // Bold and Medium sit together already; the order the masters are listed in changes, and nothing is made.
  const font = twinFont();
  const turned = { ...font, masters: [...font.masters].reverse(), designspace: { ...font.designspace, instances: [] } };
  assert.doesNotThrow(() => designspacePreview(font, turned, 'n'));
  // i, with two layers at 60, gets its ink in this edit, so it is measured first after it and n was before it: its layers met already.
  const inked = layersMeet(true).font;
  const empty = { ...inked, glyphs: { ...inked.glyphs, i: { ...inked.glyphs.i, layers: Object.fromEntries(Object.entries(inked.glyphs.i.layers).map(([m, l]) => [m, { ...l, paths: [] }])) } } };
  const moved = { ...inked, designspace: { ...inked.designspace, instances: [] } };
  assert.equal(designspacePreview(empty, moved, 'i')?.proofs[0].glyph, 'n');
});

// #930: a step is refused for the faults it makes, never for one that was there, so each can be mended apart.

/** Light at 0 and the others where they are put, all drawing n. @param {[string, number][]} list @param {any} [axis] what the axis has instead */
function placedFont(list, axis = {}) {
  const font = twinFont(200);
  font.designspace.axes[0] = { ...font.designspace.axes[0], ...axis };
  font.masters = [['Light', 0], ...list].map(([name, wght]) => ({ id: name, name, location: { wght }, metrics: { ...metrics } }));
  font.glyphs.n.layers = Object.fromEntries(font.masters.map((m, k) => [m.id, makeLayer('n', m.id, 300 + k, [rect(50, 0, 100 + k, 500)])]));
  return font;
}
const move = (master, wght) => ({ op: 'setMaster', args: { master, location: { wght } } });
const editOf = (font, steps, opts = {}) => { const s = createSession({ font, glyph: 'n' }); return { s, r: s.tools.edit(steps, { why: 'Test', ...opts }) }; };
const SAT = 'sit at the same location';

/** A way to break twinFont(200) for each kind of fault, and what a refusal says of it. @type {Record<string, [(f: any) => void, RegExp]>} */
const BREAK = {
  'axis tag': [(f) => { f.designspace.axes.push({ ...f.designspace.axes[0], id: 'axis2', tag: 'weight', name: 'Bad' }); }, /axis tag "weight" is not/],
  'axis tag twice': [(f) => { f.designspace.axes.push({ ...f.designspace.axes[0], id: 'axis2' }); }, /two axes have the tag wght/],
  'axis number': [(f) => { f.designspace.axes[0].maximum = NaN; }, /maximum is NaN/],
  'axis order': [(f) => { f.designspace.axes[0].minimum = 300; }, /minimum 300, default 0 and maximum 200 are not in order/],
  'axis map': [(f) => { f.designspace.axes[0].inner = '<map input="0" output="0"/><map input="100" output="60"/><map input="200" output="50"/>'; }, /the map is not increasing at user 200/],
  'master name': [(f) => { f.masters[2].name = 'Medium'; }, /two masters are called Medium/],
  'master place': [(f) => { f.masters[2].location.wght = NaN; }, /master Bold: wght is NaN/],
  'master metric': [(f) => { f.masters[2].metrics.xHeight = NaN; }, /master Bold: xHeight is NaN/],
  'masters at one place': [(f) => { f.masters[2].location.wght = 100; }, /masters Medium and Bold sit at the same location/],
  'default master': [(f) => { f.defaultMaster = 'gone'; }, /the default master gone does not exist/],
  'axis default': [(f) => { f.designspace.axes[0].default = 10; }, /the default master Light sits at wght 0 \(design\), but the axis default is user 10/],
  'instance link': [(f) => { f.designspace.instances[0].linkedMaster = 'gone'; }, /instance Mid follows master gone/],
  'instance axis': [(f) => { f.designspace.instances[0].location.HGHT = { user: 5 }; }, /instance Mid sits on HGHT, which is not an axis/],
  'instance place': [(f) => { f.designspace.instances[0].location.wght = { user: NaN }; }, /instance Mid: wght is not a number/],
};
const broken = (kind) => { const f = twinFont(200); BREAK[kind][0](f); return f; };
const restoreTo = ({ masters, designspace, defaultMaster }) => [{ op: 'restoreProject', args: structuredClone({ masters, designspace, defaultMaster }) }];

test('#930: a step that leaves a fault alone goes through, and one that makes it is refused, for each kind', () => {
  for (const [kind, [, says]] of Object.entries(BREAK)) {
    const { s, r } = editOf(broken(kind), [{ op: 'setMaster', args: { master: 'Light', name: 'Thin' } }]);
    assert.ok(r.applied, `${kind}: ${JSON.stringify(r)}`);
    assert.equal(s.font.masters[0].name, 'Thin');
    assert.match(designspaceProblems(s.font).join('; '), kind === 'axis default' ? /the default master Thin sits/ : says, `${kind} is still there`);
    // A checkpoint can hold any of them. One the font does not have is refused, and one it has is not. NaN and
    // Infinity are refused as arguments, before any fault is looked for.
    const number = /NaN|not a number/.test(says.source);
    const fine = createSession({ font: twinFont(200), glyph: 'n' });
    const font = fine.font;
    assert.throws(() => fine.tools.edit(restoreTo(broken(kind)), { why: 'Restore' }), number ? /must be a finite number, got NaN/ : says, kind);
    assert.equal(fine.font, font, 'nothing changed');
    if (number) continue;
    const had = broken(kind);
    const back = editOf(had, restoreTo({ ...had, masters: had.masters.map((m) => ({ ...m, metrics: { ...m.metrics, capHeight: 690 } })) }));
    if (!back.r.applied) back.s.tools.commit(back.r.proposal);
    assert.equal(back.s.font.masters[1].metrics.capHeight, 690, kind);
  }
});

test('#930: every operation leaves the masters that were together alone, and is refused for what it makes itself', () => {
  const together = () => { const f = placedFont([['A', 100], ['B', 100], ['C', 100], ['D', 200]]); f.designspace.axes.push({ id: 'axis2', tag: 'wdth', name: 'Width', minimum: 50, default: 100, maximum: 100, inner: '' }); return f; };
  /** Each operation with arguments that make no fault, and with ones that do (null: none here). @type {[string, any, any, RegExp?][]} */
  const rows = [
    ['addMaster', { name: 'E', location: { wght: 150 } }, { name: 'E', location: { wght: 200 } }, /masters D and E sit/],
    ['deleteMaster', { master: 'C' }, null],
    ['setMaster', { master: 'C', location: { wght: 150 } }, { master: 'C', location: { wght: 200 } }, /masters C and D sit/],
    ['setDefaultMaster', { master: 'D' }, null],
    ['setLocations', { masters: { C: { wght: 120 }, D: { wght: 140 } } }, { masters: { A: { wght: 150 }, B: { wght: 150 } } }, /masters A and B sit/],
    ['addAxis', { tag: 'opsz', minimum: 8, default: 12, maximum: 72 }, { tag: 'opsz', minimum: 80, default: 12, maximum: 72 }, /axis opsz: minimum 80, default 12/],
    ['setAxis', { axis: 'wght', tag: 'HGHT' }, { axis: 'wght', maximum: -5 }, /default 0 and maximum -5 are not in order/],
    ['deleteAxis', { axis: 'wdth' }, null],
    ['addInstance', { styleName: 'Half', location: { wght: 60 } }, null],
    ['setInstance', { instance: 'Mid', location: { wght: 60 } }, null],
  ];
  for (const [op, args, bad, says] of rows) {
    const { s, r } = editOf(together(), [{ op, args }]);
    assert.ok(r.applied || r.proposal, `${op}: ${JSON.stringify(r)}`);
    if (!r.applied) s.tools.commit(r.proposal);
    assert.match(designspaceProblems(s.font).join('; '), /masters A and B sit/, op);
    if (!bad) continue;
    assert.throws(() => editOf(together(), [{ op, args: bad }]), (/** @type {Error} */ e) => {
      assert.match(e.message, /** @type {RegExp} */ (says), op);
      if (op !== 'setLocations') assert.doesNotMatch(e.message, /masters A and B sit/, `${op}: what was there is not in the refusal`);
      return true;
    });
  }
});

test('#930: three masters at one place, and two pairs, are mended one at a time, in one edit or several, by a proposal and from the pane', () => {
  const three = () => placedFont([['A', 100], ['B', 100], ['C', 100]]), pairs = () => placedFont([['A', 50], ['B', 50], ['C', 150], ['D', 150]]);
  /** @type {[() => any, any[]][]} */
  const mends = [
    [three, [move('B', 60), move('C', 140)]],
    [three, [{ op: 'deleteMaster', args: { master: 'A' } }, { op: 'deleteMaster', args: { master: 'C' } }]],
    [pairs, [move('B', 80), move('D', 200)]],
    [pairs, [{ op: 'deleteMaster', args: { master: 'D' } }, move('A', 20)]],
  ];
  for (const [font, steps] of mends) {
    const s = createSession({ font: font(), glyph: 'n' });
    for (const [k, step] of steps.entries()) {
      assert.ok(s.tools.edit([step], { why: 'Mend' }).applied);
      assert.equal(designspaceProblems(s.font).length, steps.length - 1 - k);
    }
    const one = editOf(font(), steps);
    assert.ok(one.r.applied);
    assert.deepEqual(designspaceProblems(one.s.font), []);
    const pane = createSession({ font: font(), glyph: 'n' });
    assert.ok(pane.act('edit', { steps: [steps[0]], why: 'Change a master' }).applied);
    const p = editOf(font(), [steps[0]], { propose: true });
    p.s.tools.commit(p.r.proposal);
    assert.equal(designspaceProblems(p.s.font).length, steps.length - 1);
  }
  // The refusal names each pair the step made, once, and not the pair that was there.
  assert.throws(() => editOf(placedFont([['A', 100], ['B', 100], ['C', 50]]), [move('C', 100)]), (/** @type {Error} */ e) => {
    assert.deepEqual(e.message.match(/masters \w and \w sit/g), ['masters A and C sit', 'masters B and C sit']);
    return true;
  });
  // Two limits out of order share a sentence, which is said once.
  assert.throws(() => editOf(twinFont(200), [{ op: 'setAxis', args: { axis: 'wght', minimum: 50, maximum: -5 } }]), (/** @type {Error} */ e) => e.message.split('are not in order').length === 2);
  // A map that stops short of a master cannot give the axis its place as the default.
  assert.throws(() => editOf(placedFont([['A', 200]], { inner: '<map input="0" output="0"/><map input="200" output="100"/>' }), [{ op: 'setDefaultMaster', args: { master: 'A' } }]), /the default master A sits at wght 200 \(design\)/);
});

test('#930: deleting a master or an axis, and an instance\'s place, are refused for what they make', () => {
  // A has no opsz, so it sits at the default. No axis record gives one, so that is the first master's that has it: D's 12,
  // and without D it is B's 14.
  const bare = placedFont([['D', 50], ['A', 100], ['B', 100]]);
  bare.masters[1].location.opsz = 12;
  bare.masters[3].location.opsz = 14;
  // A and B are apart only by a place on wdth that is not a number, and go together without that axis.
  const two = placedFont([['A', 100], ['B', 100]]);
  two.designspace.axes.push({ id: 'axis2', tag: 'wdth', name: 'Width', minimum: 50, default: 100, maximum: 100, inner: '' });
  two.masters[2].location.wdth = NaN;
  const inst = { location: { wght: 'x' } }, none = { location: { wght: null } };
  /** @type {[any, string, any, RegExp][]} */
  const rows = [
    [bare, 'deleteMaster', { master: 'D' }, /masters A and B sit at the same location/],
    [two, 'deleteAxis', { axis: 'wdth' }, /masters A and B sit at the same location/],
    ...[inst, none].flatMap((at) => /** @type {[any, string, any, RegExp][]} */ ([
      [twinFont(200), 'addInstance', { styleName: 'Half', ...at }, /instance Half: wght is not a number/],
      [twinFont(200), 'setInstance', { instance: 'Mid', ...at }, /instance Mid: wght is not a number/],
    ])),
  ];
  for (const [font, op, args, says] of rows) {
    const s = createSession({ font, glyph: 'n' });
    assert.throws(() => s.tools.edit([{ op, args }], { why: 'Test' }), (/** @type {Error} */ e) => /the designspace would be invalid: /.test(e.message) && says.test(e.message), op);
    assert.equal(s.font, font, 'nothing changed');
  }
  // An instance with no number on a tag that is no axis yet does not stop the axis (it was there).
  const stray = twinFont(200);
  stray.designspace.instances[0].location.opsz = { user: NaN };
  assert.ok(editOf(stray, [{ op: 'addAxis', args: { tag: 'opsz', minimum: 8, default: 12, maximum: 72 } }]).r.applied);
});

test('#930: a repeated id is refused until a step mends it, and what is left is then compared as ever', () => {
  const font = placedFont([['A', 100], ['B', 100]]);
  font.designspace.instances.push({ ...font.designspace.instances[0], styleName: 'Other' });
  assert.throws(() => editOf(font, [move('Light', 0)]), (/** @type {Error} */ e) => /two instances have the id inst1/.test(e.message) && e.message.includes(SAT));
  const { s, r } = editOf(font, [{ op: 'restoreProject', args: { masters: font.masters, designspace: { ...font.designspace, instances: [] } } }]);
  if (!r.applied) s.tools.commit(r.proposal);
  assert.deepEqual([s.font.designspace.instances.length, designspaceProblems(s.font).length], [0, 1]);
});

test('#930: a value that is not a number is said, not measured, and names no masters as together', () => {
  const nan = placedFont([['A', NaN], ['B', 100]]), limit = placedFont([['A', 100], ['B', 200]], { maximum: NaN, inner: '<map input="0" output="0"/><map input="200" output="200"/>' });
  for (const [font, says] of /** @type {[any, string][]} */ ([[nan, 'the place of A on wght'], [limit, 'a limit of the axis wght']])) {
    const { s, r } = editOf(font, [move('B', 150)]);
    assert.ok(r.applied, JSON.stringify(r));
    assert.deepEqual([r.designspace.proofs, r.designspace.notProofed], [[], [
      `${says} was not a number before this edit, so what n measured then could not be compared`, `${says} is not a number after this edit, so there is no proof of n`]]);
    const mend = s.tools.edit([font === nan ? move('A', 100) : { op: 'setAxis', args: { axis: 'wght', maximum: 200 } }], { why: 'Mend' });
    assert.ok(mend.applied && mend.designspace.proofs.every((p) => p.height === 500));
    assert.deepEqual(mend.designspace.notProofed, [`${says} was not a number before this edit, so what n measured then could not be compared`]);
    assert.deepEqual(designspaceProblems(s.font), []);
  }
  // An instance's own place: a line that says so, also where a map would give its last point, and the rest are measured.
  const inst = placedFont([['B', 200]], { inner: '<map input="0" output="0"/><map input="200" output="200"/>' });
  inst.designspace.instances[0].location.wght = { user: NaN };
  const { r } = editOf(inst, [move('B', 150)]);
  assert.ok(r.applied);
  assert.deepEqual(r.designspace.proofs.map((p) => p.height ?? p.problem), [500, 500, 'wght is not a number']);
  assert.ok(!r.designspace.notProofed);
  assert.ok(Number.isNaN(r.designspace.places.find((p) => p.name === 'Mid').after.wght));
  // While nothing can be measured, an edit that puts a master on an intermediate layer is still refused.
  const brace = createSession({ font: placedFont([['A', 100], ['B', 200]]), glyph: 'n' });
  brace.tools.edit([{ op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 150 } } }], { why: 'Brace' });
  const lost = structuredClone(brace.font);
  lost.designspace.axes[0].maximum = NaN;
  lost.masters[1].location.wght = NaN;
  assert.throws(() => editOf(lost, [move('B', 150)]), /would put B and the intermediate layer \{150\} of Light at the same location/);
});

test('#930: a value at Infinity puts no masters together that are apart, on either side of the default', () => {
  for (const sign of [1, -1]) {
    const far = sign * Infinity;
    /** @type {[string, any][]} */
    const fonts = [
      ['a place', placedFont([['Low', -100 * sign], ['A', 100 * sign], ['B', far]], { minimum: -200, maximum: 200 })],
      ['a limit', placedFont([['Low', -100 * sign], ['A', 100 * sign], ['B', 200 * sign]], { minimum: -200, maximum: 200, [sign > 0 ? 'maximum' : 'minimum']: far })],
    ];
    for (const [what, font] of fonts) {
      const steps = [{ op: 'addMaster', args: { name: 'D', location: { wght: 50 * sign } } }, move('Low', 50 * sign), move('A', 150 * sign)];
      for (const step of steps) {
        const { r } = editOf(font, [step]);
        assert.ok(r.applied, `${what} at ${far}, ${step.op}: ${JSON.stringify(r)}`);
        assert.ok(!r.designspace.notProofed.some((/** @type {string} */ x) => x.includes('at the same location')), what);
      }
      // Two that are together are still refused.
      assert.throws(() => editOf(font, [move('Low', 100 * sign)]), /same location/, what);
    }
  }
  // With limits that are numbers, two layers past the end of the axis both count as its end, as when they are drawn.
  const brace = createSession({ font: placedFont([['A', 100]]), glyph: 'n' });
  for (const wght of [50, 60]) brace.tools.edit([{ op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght } } }], { why: 'Brace' });
  const past = structuredClone(brace.font);
  for (const [k, x] of past.designspace.intermediates.entries()) x.location.wght = 250 + 50 * k;
  assert.match(editOf(past, [move('A', 120)]).r.designspace.notProofed.join(), /the intermediate layer \{50\} of Light and the intermediate layer \{60\} of Light sit at the same location/);
});

test('#930: ranked names wait for review when a limit is not a number after the edit; when it was only before, what is measured decides', () => {
  /** @param {number} high the height of the master called Tall */
  const ranked = (high) => {
    const font = placedFont([['Tall', 100]], { tag: 'HGHT', name: 'Height', maximum: NaN });
    font.designspace.instances = [];
    font.masters = font.masters.map((m) => ({ ...m, name: m.id === 'Light' ? 'Low' : 'Tall', location: { HGHT: m.location.wght } }));
    font.glyphs.n.layers.Tall = makeLayer('n', 'Tall', 301, [rect(50, 0, 101, high)]);
    return font;
  };
  const step = [{ op: 'setMaster', args: { master: 'Tall', location: { HGHT: 90 } } }], mend = [{ op: 'setAxis', args: { axis: 'HGHT', maximum: 100 } }];
  assert.match(editOf(ranked(900), step).r.reason, /^review: the names Tall and Low rank those places by height, and no glyph could be measured to check them: a limit of the axis HGHT is not a number$/);
  assert.ok(editOf(ranked(900), mend).r.applied);
  // Another axis, whose default is what is not a number, does not hide that the two differ in height alone.
  const wide = ranked(900);
  wide.designspace.axes[0].maximum = 100;
  wide.designspace.axes.push({ id: 'axis2', tag: 'wdth', name: 'Width', minimum: 50, default: NaN, maximum: 100, inner: '' });
  assert.match(editOf(wide, step).r.reason, /rank those places by height, .*: a limit of the axis wdth is not a number$/);
  assert.match(editOf(ranked(120), mend).r.reason, /^review: Tall \(HGHT 100\) measures 120 on n, shorter than Low/);
});

test('#922: the glyph in view refuses for its own layers, though another could stand in, and one that blends on both sides is taken first', async () => {
  const { designspacePreview } = await import('../src/agent/designspacePreview.js');
  const { font } = layersMeet(true);
  // One layer at 60 on i, and Medium's master moved onto it: n would blend, and i is refused.
  const one = { ...font, glyphs: { ...font.glyphs, i: { ...font.glyphs.i, intermediates: { i2: font.glyphs.i.intermediates.i2 } } } };
  const onto = { ...one, masters: one.masters.map((m) => (m.id === 'Condensed' ? { ...m, location: { HGHT: 60 } } : m)) };
  assert.throws(() => designspacePreview(one, onto, 'i'), /would put Condensed and the intermediate layer \{60\} of Wide at the same location, so i could not be drawn/);
  // i's layers met before and are apart now: it blends only after, so n, which blends on both sides, is measured, and the two are compared.
  const apart = { ...font, designspace: { ...font.designspace, intermediates: font.designspace.intermediates.map((x) => (x.id === 'i2' ? { ...x, location: { HGHT: 70 } } : x)), instances: [] } };
  const d = designspacePreview(font, apart, 'i');
  assert.equal(d?.proofs[0].glyph, 'n');
  assert.equal(d.notProofed?.length, 1);
  // n has its ink only after the edit. Before it x comes first, and its layers meet, so i is measured.
  const { i, n } = font.glyphs;
  const named = { ...font, glyphs: { n, x: { ...i, name: 'x' }, i: { ...n, name: 'i' } }, designspace: { ...font.designspace, instances: font.designspace.instances.map((x, k) => (k ? { ...x, styleName: 'Short' } : x)) } };
  const blank = { ...named, glyphs: { ...named.glyphs, n: { ...n, layers: Object.fromEntries(Object.entries(n.layers).map(([m, l]) => [m, { ...l, paths: [] }])) } } };
  const label = { ...named, designspace: { ...named.designspace, axes: named.designspace.axes.map((a) => ({ ...a, name: 'Height (draft)' })) } };
  const e = designspacePreview(blank, label, 'n');
  assert.equal(e?.warnings.length, 1);
  assert.deepEqual(e.held, [], 'the mismatch was there before, measured on i');
});

/** Light 0 and Bold 200 with n and the named glyphs, each of these with a layer at 150. @param {string[]} [names] */
function bracedFont(names = ['o']) {
  const font = placedFont([['Bold', 200]]);
  for (const name of names) font.glyphs[name] = { ...structuredClone(font.glyphs.n), name, unicodes: [name.codePointAt(0)], layers: Object.fromEntries(Object.entries(font.glyphs.n.layers).map(([m, l]) => [m, { ...structuredClone(l), glyph: name }])) };
  const s = createSession({ font, glyph: 'n' });
  if (names.length) s.tools.edit(names.map((glyph) => ({ op: 'addIntermediate', args: { glyph, master: 'Light', location: { wght: 150 } } })), { why: 'Brace' });
  return s.font;
}

test('#930: a retag takes the intermediate layers of every glyph with it, in view or not, in one undo step, and deleting an axis drops their place on it', async () => {
  for (const view of ['n', 'o']) {
    const s = createSession({ font: bracedFont(['o', 'x']), glyph: view });
    const was = s.font.designspace;
    const drawn = async (tag) => (await runCommand(s, `interpolate o ${tag}=150`)).places[0].weights;
    assert.ok(s.tools.edit([{ op: 'setAxis', args: { axis: 'wght', tag: 'GRAD' } }], { why: 'Retag' }).applied);
    assert.deepEqual(s.font.designspace.intermediates.map((x) => x.location), [{ GRAD: 150 }]);
    assert.deepEqual(await drawn('GRAD'), { '{150}': 1 });
    await runCommand(s, 'undo');
    assert.deepEqual(s.font.designspace, was);
    assert.deepEqual(await drawn('wght'), { '{150}': 1 });
  }
  const s = createSession({ font: bracedFont(), glyph: 'n' });
  s.tools.edit([{ op: 'addAxis', args: { tag: 'wdth', minimum: 50, default: 100, maximum: 100 } }, { op: 'setIntermediate', args: { id: 'i1', location: { wdth: 80 } } }], { why: 'Widths' });
  assert.deepEqual(s.font.designspace.intermediates[0].location, { wght: 150, wdth: 80 });
  s.tools.edit([{ op: 'deleteAxis', args: { axis: 'wdth' } }], { why: 'No widths' });
  assert.deepEqual(s.font.designspace.intermediates[0].location, { wght: 150 });
});

test('#930: what the designspace keeps as text names an axis by its name, and follows a retag or a rename', async () => {
  const { readRules } = await import('../src/formats/designspace.js');
  const { variableFontPlan } = await import('../src/export/variableFonts.js');
  const make = () => {
    const font = bracedFont([]);
    font.designspace.axes[0].name = 'Wt & "x"';
    font.designspace.axes.push({ id: 'axis2', tag: 'wdth', name: 'Width', minimum: 50, default: 100, maximum: 100, inner: '' });
    font.designspace.extra = [
      '<rules><rule name="Width"><conditionset><condition name="Wt &amp; &quot;x&quot;" minimum="100"/><condition minimum="60" name=\'Width\'/></conditionset><conditionset><condition name="wght" minimum="150"/></conditionset><sub name="n" with="n"/></rule></rules>',
      '<variable-fonts><variable-font name="Width"><axis-subsets><axis-subset name="Wt &amp; &quot;x&quot;"/><axis-subset name="Width"/></axis-subsets></variable-font></variable-fonts>',
    ];
    font.designspace.extraSources = ['<source filename="Other.ufo" layer="z"><location><dimension name="Width" xvalue="100"/></location></source>'];
    font.designspace.instances.push({ id: 'inst2', styleName: 'Odd', attrs: {}, unsupported: 'uses a yvalue (anisotropic location)', src: '<instance stylename="Width"><location><dimension name="Width" xvalue="60" yvalue="70"/></location></instance>' });
    return font;
  };
  const conditions = (s) => { const r = readRules(s.font); assert.deepEqual(r.problems, []); return r.rules[0].conditionSets.map((set) => set.map((c) => c.tag)); };
  const s = createSession({ font: make(), glyph: 'n' });
  assert.deepEqual(conditions(s), [['wght', 'wdth'], ['wght']]);
  s.tools.edit([{ op: 'setAxis', args: { axis: 'wght', tag: 'GRAD', name: 'Grade <y>' } }, { op: 'setAxis', args: { axis: 'wdth', name: "W'dth" } }], { why: 'Rename' });
  assert.deepEqual(conditions(s), [['GRAD', 'wdth'], ['GRAD']]);
  assert.equal(readRules(s.font).rules[0].name, 'Width', 'a rule of that name keeps it');
  assert.deepEqual(variableFontPlan(s.font).fonts.map((f) => [f.name, f.problem, f.ranges.map((r) => r.tag)]), [['Width', undefined, ['GRAD', 'wdth']]]);
  assert.match(s.font.designspace.extraSources[0], /<dimension name="W&apos;dth" xvalue="100"\/>/);
  assert.equal(s.font.designspace.instances[1].src, '<instance stylename="Width"><location><dimension name="W&apos;dth" xvalue="60" yvalue="70"/></location></instance>');
  // A tag alone: a condition that names the axis by its tag follows, unless another axis is called that.
  const t = createSession({ font: make(), glyph: 'n' });
  t.tools.edit([{ op: 'setAxis', args: { axis: 'wdth', name: 'wght' } }, { op: 'setAxis', args: { axis: 'wght', tag: 'GRAD' } }], { why: 'Names' });
  assert.deepEqual(conditions(t), [['GRAD', 'wdth'], ['wdth']]);
});

test('#930: no name in the designspace\'s text is rewritten to one that reads as another axis; one that cannot follow is a problem that is listed', async () => {
  const { readRules } = await import('../src/formats/designspace.js');
  const { variableFontPlan } = await import('../src/export/variableFonts.js');
  const AXES = /** @type {Record<string, any>} */ ({ wght: { id: 'axis1', tag: 'wght', name: 'Weight', minimum: 0, default: 0, maximum: 200, inner: '' }, wdth: { id: 'axis2', tag: 'wdth', name: 'Width', minimum: 50, default: 100, maximum: 100, inner: '' } });
  /** The order of the axes, a name one has, the name in the text, the step, the axis a rule then reads (null: none), and the axes the variable font then varies along (null: listed as a problem). @type {[string[], Record<string, string>, string, any, string | null, string[] | null][]} */
  const rows = [
    [['wdth', 'wght'], {}, 'Weight', { axis: 'wght', name: 'Width' }, null, null],
    // An axis with its registered name takes the new tag as its name, and wght is called GRAD already.
    [['wght', 'wdth'], { wght: 'GRAD' }, 'wdth', { axis: 'wdth', tag: 'GRAD' }, null, null],
    // One with a name of its own keeps it, and the rule then names it by that. (The variable font never named it.)
    [['wght', 'wdth'], { wght: 'GRAD', wdth: 'Set' }, 'wdth', { axis: 'wdth', tag: 'GRAD' }, 'GRAD', null],
    // A rule reads the first of two axes with one name, so there the name follows. A variable font would vary along both.
    [['wght', 'wdth'], {}, 'Weight', { axis: 'wght', name: 'Width' }, 'wght', null],
    // A variable font names an axis by its name alone, a rule by its tag too.
    [['wght', 'wdth'], {}, 'wght', { axis: 'wght', tag: 'GRAD' }, 'GRAD', null],
    [['wght', 'wdth'], {}, 'Weight', { axis: 'wght', tag: 'GRAD', name: 'Grade' }, 'GRAD', ['GRAD']],
  ];
  for (const [k, [order, names, name, args, tag, along]] of rows.entries()) {
    const font = bracedFont([]);
    font.designspace.axes = order.map((t) => ({ ...AXES[t], name: names[t] ?? AXES[t].name }));
    font.designspace.extra = [`<rules><rule name="R"><conditionset><condition name="${name}" minimum="60"/></conditionset><sub name="n" with="n"/></rule></rules>`,
      `<variable-fonts><variable-font name="V"><axis-subsets><axis-subset name="${name}"/></axis-subsets></variable-font></variable-fonts>`];
    const { s, r } = editOf(font, [{ op: 'setAxis', args }]);
    assert.ok(r.applied, `row ${k + 1}`);
    const { rules, problems } = readRules(s.font);
    if (tag) assert.equal(s.font.designspace.axes.find((/** @type {any} */ a) => a.tag === tag).id, AXES[args.axis].id);
    assert.deepEqual([rules[0]?.conditionSets[0][0].tag ?? null, problems.length], [tag, tag ? 0 : 1], `row ${k + 1}`);
    const [vf] = variableFontPlan(s.font).fonts;
    assert.deepEqual(vf.problem ? null : vf.ranges.map((x) => x.tag), along, `row ${k + 1}: ${vf.problem}`);
    if (tag === null) assert.ok(s.font.designspace.extra.every((/** @type {string} */ x) => x.includes(`"${name}"`)), 'left as it was');
  }
  // A place reads as the first axis with the name or the tag: here wght, though wdth is called that.
  const font = bracedFont([]);
  font.designspace.axes = [AXES.wght, { ...AXES.wdth, name: 'wght' }];
  font.designspace.extraSources = ['<source filename="Other.ufo" layer="z"><location><dimension name="wght" xvalue="100"/></location></source>'];
  assert.match(editOf(font, [{ op: 'setAxis', args: { axis: 'wght', tag: 'GRAD', name: 'Grade' } }]).s.font.designspace.extraSources[0], /<dimension name="Grade" /);
});

test('#930: a master moved onto an intermediate layer of a glyph that is not in view is refused, naming the glyphs; one that was there is not', () => {
  const onto = [move('Bold', 150)];
  const said = (names) => { try { editOf(bracedFont(names), onto); } catch (e) { return /** @type {Error} */ (e).message; } return null; };
  assert.equal(said(['o']), 'This edit would put Bold and the intermediate layer {150} of Light at the same location, so o could not be drawn between the masters. Give one of them another place.');
  assert.match(said(['o', 'x', 'i']) ?? '', /so o, x and i could not be drawn/);
  assert.match(said([...'abcdef']) ?? '', /so a, b, c, d, e and 1 more glyph could not be drawn/);
  assert.match(said([...'abcdefg']) ?? '', /so a, b, c, d, e and 2 more glyphs could not be drawn/);
  // Also where no glyph can be measured, and where an axis that kept them apart goes.
  const blank = bracedFont();
  for (const g of Object.values(blank.glyphs)) g.layers = Object.fromEntries(Object.entries(g.layers).map(([m, l]) => [m, { ...l, paths: [] }]));
  assert.throws(() => editOf(blank, onto), /so o could not be drawn/);
  // A new master may take the place of a layer: it goes through and says what is left to do.
  const add = [{ op: 'addMaster', args: { name: 'Mid', location: { wght: 150 }, copy: 'interpolate' } }];
  const { r } = editOf(bracedFont(['o', 'x']), add);
  assert.ok(r.applied);
  assert.deepEqual(r.designspace.notProofed, ['Mid and the intermediate layer {150} of Light sit at the same location after this edit, so o and x cannot be drawn between the masters, and no instance or variable font can be exported, until one of the two is moved or deleted']);
  assert.ok(r.warnings.some((w) => /^notProofed: Mid and the intermediate layer/.test(w)));
  assert.equal(editOf(bracedFont(['o', 'x']), [...add, { op: 'deleteIntermediate', args: { id: 'i1' } }]).r.designspace.notProofed, undefined);
  // With the glyph in view too, since that is how a layer is made a master (#934).
  const taken = createSession({ font: bracedFont(), glyph: 'o' }).tools.edit(add, { why: 'Mid' });
  assert.ok(taken.applied);
  assert.match(taken.designspace.notProofed[0], /^Mid and the intermediate layer \{150\} of Light sit at the same location after this edit, so o cannot be drawn between the masters, and no instance or variable font can be exported, until one of the two is moved or deleted$/);
  assert.ok(taken.warnings.some((w) => /^notProofed: Mid and the intermediate layer/.test(w)));
  const seenAdd = createSession({ font: bracedFont(), glyph: 'o' });
  assert.ok(seenAdd.tools.edit([...add, { op: 'deleteIntermediate', args: { id: 'i1' } }], { why: 'Mid' }).applied);
  // Without the axis that keeps a layer and a master apart neither can get another place on it.
  const wide = createSession({ font: bracedFont(), glyph: 'n' });
  wide.tools.edit([{ op: 'addAxis', args: { tag: 'wdth', minimum: 50, default: 100, maximum: 100 } }, { op: 'setIntermediate', args: { id: 'i1', location: { wght: 200, wdth: 80 } } }], { why: 'Widths' });
  assert.throws(() => wide.tools.edit([{ op: 'deleteAxis', args: { axis: 'wdth' } }], { why: 'No widths' }), /would put Bold and the intermediate layer .* so o could not be drawn between the masters\. Move or delete one of them first\.$/);
  // It sat there when the font was opened: an edit that leaves it goes through.
  const there = structuredClone(bracedFont());
  there.masters[1].location.wght = 150;
  assert.ok(editOf(there, [{ op: 'setMaster', args: { master: 'Bold', name: 'Heavy' } }]).r.applied);
  assert.ok(editOf(there, [move('Bold', 200)]).r.applied);
  // Where nothing has ink a new master is still told of.
  assert.match(editOf(blank, add).r.designspace.notProofed[0], /so o cannot be drawn/);
});

/** Light at wght 300 and Bold at 700, with one compatible glyph, one that is not, kerning and anchors. */
function weightFont() {
  const light = makeLayer('n', 'Light', 560, [rect(80, 0, 40, 500)]);
  light.anchors = [{ id: 'a1', name: 'top', x: 280, y: 500 }];
  light.treatments = [{ id: 't1', type: 'inkTrap', target: 'n3', params: { depth: 20 } }];
  const bold = makeLayer('n', 'Bold', 600, [rect(50, 0, 110, 520)]);
  bold.anchors = [{ id: 'a1', name: 'top', x: 300, y: 520 }];
  const oL = makeLayer('o', 'Light', 560, [rect(50, 0, 460, 500)]);
  const oB = makeLayer('o', 'Bold', 600, [rect(40, 0, 520, 500), rect(200, 100, 200, 300)]);
  return {
    familyName: 'Weights', unitsPerEm: 1000, rev: 0, defaultMaster: 'Light',
    masters: [
      { id: 'Light', name: 'Light', location: { wght: 300 }, metrics: { ...metrics }, kerning: { n: { o: -10 } } },
      { id: 'Bold', name: 'Bold', location: { wght: 700 }, metrics: { ...metrics, xHeight: 520 }, kerning: { n: { o: -30 }, o: { n: -8 } } },
    ],
    designspace: { axes: [{ id: 'axis1', tag: 'wght', name: 'Weight', minimum: 300, default: 300, maximum: 700, inner: '' }], instances: [], extra: [], extraSources: [] },
    glyphs: { n: { name: 'n', unicodes: [0x6e], layers: { Light: light, Bold: bold } }, o: { name: 'o', unicodes: [0x6f], layers: { Light: oL, Bold: oB } } },
  };
}

test('#196: a master interpolated at 400 draws the 3:1 blend with the masters\' ids; an incompatible glyph gets the donor\'s drawing and a warning', () => {
  const s = createSession({ font: weightFont() });
  const r = s.tools.edit([{ op: 'addMaster', args: { name: 'Regular', location: { wght: 400 }, copy: 'interpolate' } }], { why: 'Add Regular' });
  assert.equal(r.applied, true);
  assert.deepEqual(r.results[0].blendedFrom, { Light: 0.75, Bold: 0.25 });
  const n = layerOf(s, 'n', 'Regular'), l = layerOf(s, 'n', 'Light');
  assert.equal(n.width, 570);
  assert.deepEqual(n.paths[0].points.map((p) => [p.id, p.x, p.y]), l.paths[0].points.map((p, i) => [p.id, 0.75 * p.x + 0.25 * layerOf(s, 'n', 'Bold').paths[0].points[i].x, 0.75 * p.y + 0.25 * layerOf(s, 'n', 'Bold').paths[0].points[i].y]));
  assert.deepEqual(n.anchors.map((a) => [a.name, a.x, a.y]), [['top', 285, 505]]);
  assert.deepEqual(n.treatments, l.treatments);
  const regular = s.font.masters.find((m) => m.id === 'Regular');
  assert.equal(regular.metrics.xHeight, 505);
  assert.deepEqual(regular.kerning, { n: { o: -15 }, o: { n: -2 } });
  assert.deepEqual(layerOf(s, 'o', 'Regular').paths.map((p) => p.points.length), [4]);
  assert.match(JSON.stringify(r.warnings), /not blended in Regular: o \(path counts differ between masters; it has Light's drawing\)/);
  assert.deepEqual(layerOf(s, 'n', 'Light'), l);
});

test('#196: interpolate refuses a location outside the axis and changes nothing', () => {
  const s = createSession({ font: weightFont() });
  const before = s.font;
  assert.throws(() => s.tools.edit([{ op: 'addMaster', args: { name: 'Black', location: { wght: 900 }, copy: 'interpolate' } }]), /wght 900 is outside the axis \(300 to 700/);
  assert.equal(s.font, before);
});

/** Light 300, Regular 500 and Bold 700; Regular holds its kerning in groups with a Bold exception. */
function threeMasterFont() {
  const f = weightFont();
  f.masters.splice(1, 0, { id: 'Regular', name: 'Regular', location: { wght: 500 }, metrics: { ...metrics } });
  const groups = { 'public.kern1.H': ['n'], 'public.kern2.O': ['o'] };
  for (const m of f.masters) { m.groups = groups; m.kerning = { 'public.kern1.H': { 'public.kern2.O': -50 } }; }
  f.masters[2].kerning = { 'public.kern1.H': { 'public.kern2.O': -50 }, n: { o: -10 } };
  const reg = makeLayer('n', 'Regular', 580, [rect(65, 0, 75, 510)]);
  reg.anchors = [{ id: 'a1', name: 'top', x: 290, y: 510 }];
  reg.seq = 40;
  f.glyphs.n.layers.Regular = reg;
  f.glyphs.o.layers.Regular = makeLayer('o', 'Regular', 580, [rect(45, 0, 490, 500)]);
  // q has no Bold layer; y has only a Bold one.
  f.glyphs.q = { name: 'q', unicodes: [0x71], layers: { Light: makeLayer('q', 'Light', 500, [rect(0, 0, 50, 500)]), Regular: makeLayer('q', 'Regular', 520, [rect(0, 0, 90, 500)]) } };
  f.glyphs.y = { name: 'y', unicodes: [0x79], layers: { Bold: makeLayer('y', 'Bold', 500, [rect(0, 0, 50, 500)]) } };
  return f;
}

/** The new master as export draws it, beside an instance at its location in the font without it. */
function againstInstance(font, id) {
  const m = font.masters.find((x) => x.id === id);
  const without = { ...font, masters: font.masters.filter((x) => x.id !== id), glyphs: Object.fromEntries(Object.entries(font.glyphs).map(([n, g]) => { const { [id]: _drop, ...layers } = g.layers; const { [id]: _s, ...smartLayers } = g.smartLayers ?? {}; return [n, { ...g, layers, ...(g.smartLayers ? { smartLayers } : {}) }]; })) };
  return { inst: resolveExportTarget(without, { kind: 'instance', location: m.location }), mast: resolveExportTarget(font, { kind: 'master', id }) };
}
const pointsOf = (l) => l.paths.flatMap((p) => p.points.map((q) => [Math.round(q.x * 100) / 100, Math.round(q.y * 100) / 100]));

test('#196: from a master the blend does not use: Bold\'s treatments go nowhere, ids and seq stay past every source, kerning falls back to groups, missing glyphs are named right', () => {
  const s = createSession({ font: threeMasterFont() });
  const r = s.tools.edit([{ op: 'addMaster', args: { name: 'Book', location: { wght: 400 }, from: 'Bold', copy: 'interpolate' } }], { why: 'Add Book' });
  assert.deepEqual(r.results[0].blendedFrom, { Light: 0.5, Regular: 0.5 });
  const n = layerOf(s, 'n', 'Book');
  assert.equal(n.seq, 40);
  assert.deepEqual(n.anchors.map((a) => [a.id, a.name, a.x, a.y]), [['a1', 'top', 285, 505]]);
  const q = layerOf(s, 'q', 'Book');
  assert.equal(q.width, 510);
  assert.ok(q.seq >= Math.max(layerOf(s, 'q', 'Light').seq, layerOf(s, 'q', 'Regular').seq));
  assert.deepEqual(r.results[0].missing, []);
  assert.match(JSON.stringify(r.warnings), /y \(missing in a master the location needs; it has Bold's drawing\)/);
  const book = s.font.masters.find((m) => m.id === 'Book');
  // Light and Regular both fall back to the group's -50 for n o, so the blend is -50; Bold's -10 exception plays no part.
  const { inst, mast } = againstInstance(s.font, 'Book');
  assert.equal(mast.kerning.get('n o'), inst.kerning.get('n o'));
  assert.equal(book.kerning['public.kern1.H']['public.kern2.O'], -50);
  for (const g of ['n', 'q']) assert.deepEqual(pointsOf(mast.layers[g]), pointsOf(inst.layers[g]), g);
});

test('#196: a group kern with an exception in one master blends against the other master\'s group value', () => {
  const s = createSession({ font: threeMasterFont() });
  s.tools.edit([{ op: 'addMaster', args: { name: 'SemiBold', location: { wght: 600 }, copy: 'interpolate' } }], { why: 'Add SemiBold' });
  const { inst, mast } = againstInstance(s.font, 'SemiBold');
  assert.equal(inst.kerning.get('n o'), -30);
  assert.equal(mast.kerning.get('n o'), -30);
});

test('#196: undo removes the blended master exactly and redo brings back the same font', () => {
  const s = createSession({ font: threeMasterFont() });
  const before = s.font;
  s.tools.edit([{ op: 'addMaster', args: { name: 'Book', location: { wght: 400 }, copy: 'interpolate' } }], { why: 'Add Book' });
  const noRev = (f) => JSON.stringify({ ...f, rev: 0 });
  const after = noRev(s.font);
  s.tools.history('undo');
  assert.equal(noRev(s.font), noRev(before));
  s.tools.history('redo');
  assert.equal(noRev(s.font), after);
});

test('#196: on GlyphsUnitTestSans3, a master between two others draws every glyph, smart parts included, as the instance there does', async () => {
  const { createProjectStore } = await import('../src/store/store.js');
  const { readFile } = await import('node:fs/promises');
  const store = createProjectStore(createMemoryFS());
  const r = await store.importGlyphs({ bytes: await readFile(new URL('./fixtures/glyphs/GlyphsUnitTestSans3.glyphs', import.meta.url)), fileName: 'GlyphsUnitTestSans3.glyphs' });
  const ms = [...r.font.masters].sort((a, b) => a.location.wght - b.location.wght);
  for (const [lo, hi, from] of [[ms[0], ms[1], undefined], [ms[1], ms[2], ms[0].name]]) {
    const s = createSession({ font: r.font });
    const res = s.tools.edit([{ op: 'addMaster', args: { name: 'Mid', location: { wght: (lo.location.wght + hi.location.wght) / 2 }, copy: 'interpolate', ...(from ? { from } : {}) } }], { why: 'Mid' });
    assert.equal(res.applied, true);
    const { inst, mast } = againstInstance(s.font, 'Mid');
    const names = Object.keys(inst.layers);
    assert.ok(names.length >= 10);
    for (const g of names) {
      const a = pointsOf(mast.layers[g]), b = pointsOf(inst.layers[g]);
      assert.equal(a.length, b.length, g);
      assert.ok(a.every(([x, y], k) => Math.abs(x - b[k][0]) < 0.01 && Math.abs(y - b[k][1]) < 0.01), `${g} from ${from ?? 'default'}`);
      assert.ok(Math.abs(mast.layers[g].width - inst.layers[g].width) < 0.01, `${g} width`);
    }
  }
});
