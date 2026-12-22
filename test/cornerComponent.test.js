// Corner components (#84): one designer-drawn open profile fitted live to corners of several glyphs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { findPoint } from '../src/core/model.js';
import { saveProject, loadProject } from '../src/store/project.js';
import { createMemoryFS } from '../src/store/fs.js';
import { skipExportGlyphs } from '../src/export/sources.js';
import { profileFont } from './helpers.js';

const session = () => createSession({ font: profileFont(), glyph: 'L' });
const live = (s, g, mid = 'm-light') => s.live(s.font.glyphs[g].layers[mid], mid);
const at = (s, g, id, mid) => { const p = findPoint(live(s, g, mid).layer, id).point; return [Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100]; };
/** The fitted profile's two ends: the corner's own node (the entry) and the last node added. */
const ends = (s, g, mid) => { const r = live(s, g, mid); const a = r.applied[0]; return [at(s, g, 'n2', mid), at(s, g, a.added[a.added.length - 1], mid)]; };
const moveProfile = (s, ids, dx, dy) => s.tools.edit([{ op: 'moveNodes', args: { ids, dx, dy } }], { glyph: '_corner.round', allMasters: true, why: 'Edit the profile' });

const shareRound = async (s) => {
  const f = await s.tools.apply('cornerComponent', ['F/Light/p1/n2'], { source: '_corner.round', scaleX: 1.5, scaleY: 1 });
  const l = await s.tools.apply('cornerComponent', ['L/Light/p1/n2'], { source: '_corner.round' });
  assert.equal(f.corners, 1);
  assert.equal(l.corners, 1);
};

test('one profile on F and L: each keeps its own scale, in every master', async () => {
  const s = session();
  await shareRound(s);
  for (const mid of ['m-light', 'm-bold']) {
    // The pivot sits on the corner (60, 0); the entry runs up the stem side, the exit along the baseline.
    assert.deepEqual(ends(s, 'L', mid), [[60, 40], [100, 0]]);
    assert.deepEqual(ends(s, 'F', mid), [[60, 40], [120, 0]]); // scaleX 1.5 in the profile's frame
  }
  // Stored by glyph id, so a rename keeps the link; reported by name.
  const t = s.font.glyphs.F.layers['m-light'].treatments[0];
  assert.equal(t.params.source, s.font.glyphs['_corner.round'].id);
  assert.equal(live(s, 'F').applied[0].source, '_corner.round');
});

test('editing the profile redraws every live host, F keeps 1.5, and an independent copy does not move', async () => {
  const s = session();
  await shareRound(s);
  await s.tools.apply('cornerComponent', ['L/Light/p1/n3'], { source: '_corner.copy', mirror: true });
  const copyBefore = live(s, 'L').layer.paths[0].points.filter((p) => p.x > 400).map((p) => [p.x, p.y]);
  const first = s.font.glyphs['_corner.round'].layers['m-light'].paths[0].points[0].id;
  moveProfile(s, [first], 0, 20); // entry from (0, 40) to (0, 60)
  assert.deepEqual(ends(s, 'L', 'm-light'), [[60, 60], [100, 0]]);
  assert.deepEqual(ends(s, 'F', 'm-light'), [[60, 60], [120, 0]]);
  assert.deepEqual(ends(s, 'F', 'm-bold'), [[60, 60], [120, 0]]);
  assert.deepEqual(live(s, 'L').layer.paths[0].points.filter((p) => p.x > 400).map((p) => [p.x, p.y]), copyBefore);
  // Undo puts the profile back, and the hosts follow.
  s.tools.history('undo');
  assert.deepEqual(ends(s, 'F', 'm-light'), [[60, 40], [120, 0]]);
});

test('a mirrored profile on an outside foot stays on the baseline; the join stays closed', async () => {
  const s = session();
  const r = await s.tools.apply('cornerComponent', ['L/Light/p1/n3'], { source: '_corner.copy', mirror: true });
  assert.equal(r.corners, 1);
  for (const mid of ['m-light', 'm-bold']) {
    const path = live(s, 'L', mid).layer.paths[0];
    assert.equal(path.closed, true);
    const nodes = path.points.filter((p) => p.kind === 'node');
    assert.ok(nodes.every((p) => p.y >= -1e-9 && Number.isFinite(p.x)));
    // The corner's own node became the entry, back along the baseline; the exit runs up the right side.
    assert.deepEqual(at(s, 'L', 'n3', mid), [420, 0]);
    assert.ok(nodes.some((p) => Math.abs(p.x - 460) < 1e-9 && Math.abs(p.y - 40) < 1e-9));
  }
});

test('handedness: an outside-corner profile on an inside corner is refused until mirrored', async () => {
  const s = session();
  const no = await s.tools.apply('cornerComponent', ['L/Light/p1/n5'], { source: '_corner.round' });
  assert.equal(no.corners, 0);
  assert.match(no.skipped[0].reason, /other hand.*set mirror: true/);
  const yes = await s.tools.apply('cornerComponent', ['L/Light/p1/n5'], { source: '_corner.round', mirror: true });
  assert.equal(yes.corners, 1);
  assert.equal(live(s, 'L').layer.paths[0].closed, true);
});

test('refused inputs name the source, host and master, and leave the host as it was', async () => {
  const s = session();
  const before = s.font.glyphs.L;
  const rev = await s.tools.apply('cornerComponent', ['L/Light/p1/n2'], { source: '_corner.round', reverse: true });
  assert.equal(rev.corners, 0);
  assert.match(rev.skipped[0].reason, /Light: profile _corner.round/);
  const long = await s.tools.apply('cornerComponent', ['L/Light/p1/n2'], { source: '_corner.round', scaleX: 12 });
  assert.match(long.skipped[0].reason, /reaches 480u along the outgoing side, which is 400u long/);
  assert.equal(s.font.glyphs.L, before);
  // A closed path, two paths, a missing glyph and incompatible masters fail before anything runs.
  s.tools.edit([{ op: 'closePath', args: { path: 'p1' } }], { glyph: '_corner.round', allMasters: true, why: 'Close it' });
  await assert.rejects(() => s.tools.apply('cornerComponent', ['n2'], { source: '_corner.round' }), /_corner.round needs exactly one open path in Light; it has 1 path, closed/);
  await assert.rejects(() => s.tools.apply('cornerComponent', ['n2'], { source: '_corner.none' }), /no glyph _corner.none/);
  await assert.rejects(() => s.tools.apply('cornerComponent', ['n2'], { source: 'L' }), /exactly one open path/);
});

test('a profile that carries corner components itself is refused (no recursive references)', async () => {
  const s = session();
  const id = s.font.glyphs['_corner.round'].id;
  s.tools.edit([{ op: 'attachTreatment', args: { type: 'cornerComponent', target: { node: 'n2' }, params: { source: id } } }], { glyph: '_corner.copy', allMasters: true, why: 'Nest' });
  const r = await s.tools.apply('cornerComponent', ['L/Light/p1/n2'], { source: '_corner.copy' });
  assert.match(r.skipped[0].reason, /carries corner components itself/);
});

test('baking one host is reviewed first; afterwards only the live host follows the profile', async () => {
  const s = session();
  await shareRound(s);
  const tid = s.font.glyphs.L.layers['m-light'].treatments[0].id;
  const b = s.tools.edit([{ op: 'bakeTreatments', args: { ids: [tid] } }], { glyph: 'L', allMasters: true, why: 'Bake L' });
  assert.match(b.reason, /detaches it from its profile/);
  s.tools.commit(b.proposal);
  assert.equal(s.font.glyphs.L.layers['m-light'].treatments, undefined);
  const bakedL = JSON.stringify(s.font.glyphs.L.layers['m-light'].paths);
  const first = s.font.glyphs['_corner.round'].layers['m-light'].paths[0].points[0].id;
  moveProfile(s, [first], 0, 20);
  assert.equal(JSON.stringify(live(s, 'L').layer.paths), bakedL);
  assert.deepEqual(ends(s, 'F', 'm-light'), [[60, 60], [120, 0]]);
});

test('reopen keeps the link; the profile glyph is never exported', async () => {
  const s = session();
  await shareRound(s);
  const fs = createMemoryFS();
  await saveProject(fs, s.font);
  const { font } = await loadProject(fs);
  const s2 = createSession({ font, glyph: 'F' });
  assert.deepEqual(ends(s2, 'F', 'm-bold'), [[60, 40], [120, 0]]);
  assert.deepEqual([...skipExportGlyphs(font)], ['_corner.round']);
});

test('CLI: apply cornerComponent with a source and scales', async () => {
  const s = session();
  const r = await runCommand(s, "apply cornerComponent '@current / all >> corner[convex]' --source _corner.round --scaleY 1.5");
  // Every outside corner: the two at the ends of the 120-unit foot share it (60 + 40 units).
  assert.equal(r.corners, 5);
  assert.equal(r.params.source, '_corner.round');
  assert.deepEqual(at(s, 'L', 'n2', 'm-light'), [60, 60]);
});

test('a corner component applies to a glyph with an intermediate layer, and the dry run judges that layer with its own kept treatments (#700)', async () => {
  const s = session();
  s.tools.edit([{ op: 'addIntermediate', args: { glyph: 'L', master: 'Light', location: { wght: 500 } } }], { why: 'Test' });
  // The intermediate layer finds the profile by its master, in the dry run as live.
  const r = /** @type {any} */ (await s.tools.apply('cornerComponent', ['L/Light/p1/n2'], { source: '_corner.round' }));
  assert.equal(r.corners, 1, JSON.stringify(r.skipped));
  assert.equal(s.live(s.font.glyphs.L.intermediates.i1, 'm-light~i1').applied.length, 1);
  // A corner cut on the intermediate layer alone takes the corner there, so a second cut is refused there by name.
  s.tools.edit([{ op: 'attachTreatment', args: { id: 't9', type: 'roundCorner', target: { node: 'n3' }, params: { radius: 10 } }, allMasters: false }], { glyph: 'L', master: 'm-light~i1', why: 'Test' });
  assert.deepEqual(Object.values(s.font.glyphs.L.layers).map((l) => (l.treatments ?? []).length), [1, 1], 'kept on the intermediate layer alone');
  const again = /** @type {any} */ (await s.tools.apply('chamfer', ['L/Light/p1/n3'], { length: 20 }));
  assert.equal(again.applied, false);
  assert.match(again.skipped[0].reason, /^Light~i1: n3 was already cut by t9/);
});

test('a bake is refused only when what it bakes draws from a profile that holds a number that is not finite (#737)', async () => {
  for (const bad of [NaN, Infinity]) {
    const s = session();
    await s.tools.apply('cornerComponent', ['L/Light/p1/n2'], { source: '_corner.round' });
    await s.tools.apply('cornerComponent', ['L/Light/p1/n3'], { source: '_corner.copy', mirror: true });
    const trap = s.font.glyphs.F.layers['m-light'].paths[0].points.find((/** @type {any} */ p) => p.id === 'n2');
    s.tools.edit([{ op: 'attachTreatment', args: { type: 'roundCorner', target: { node: trap.id }, params: { radius: 10 } } }], { glyph: 'F', allMasters: true, why: 'Round F' });
    const profile = s.font.glyphs['_corner.round'].layers['m-bold'].paths[0].points[0];
    const was = profile.x;
    profile.x = bad;
    // F reads no profile, and L's other corner reads a sound one.
    await runCommand(s, 'edit bakeTreatments --glyph F -- Bake F');
    assert.equal(s.font.glyphs.F.layers['m-light'].treatments, undefined);
    const [round, copy] = s.font.glyphs.L.layers['m-light'].treatments.map((/** @type {any} */ t) => t.id);
    const plan = s.tools.edit([{ op: 'bakeTreatments', args: { ids: [copy] } }], { glyph: 'L', allMasters: true, why: 'Bake the sound one' });
    assert.equal(s.state.proposals.get(plan.proposal).steps[0].args.env, undefined, 'the step holds nothing of the font');
    // The corner that reads the bad one is refused in every master, though only Bold holds the number.
    const before = JSON.stringify(s.font);
    const message = new RegExp(`cannot bake ${round}, which draws from _corner\\.round: _corner\\.round\\.Bold\\.paths\\[0\\]\\.points\\[0\\]\\.x must be a finite number, got ${bad}`);
    await assert.rejects(async () => runCommand(s, 'edit bakeTreatments --glyph L -- Bake L'), message);
    await assert.rejects(async () => runCommand(s, `edit bakeTreatments ids=${round} --glyph L -- Bake one`), message);
    assert.equal(JSON.stringify(s.font), before);
    // Mended, it bakes.
    profile.x = was;
    assert.ok((/** @type {any} */ (await runCommand(s, 'edit bakeTreatments --glyph L -- Bake L'))).proposal);
  }
});

test('a held corner component follows its profile through a rename, and goes stale where another glyph has its name (#731)', () => {
  const profile = '_corner.round', rename = (/** @type {string} */ glyph, /** @type {string} */ to) => ({ op: 'renameGlyph', args: { glyph, to } });
  const attach = { op: 'attachTreatment', glyph: 'L', args: { type: 'cornerComponent', target: { node: 'n2' }, params: { source: profile } } };
  const landed = (/** @type {any[]} */ since) => {
    const s = session(), { id } = s.font.glyphs[profile], p = s.tools.edit([attach], { propose: true }).proposal;
    for (const e of since) s.tools.edit([e], { why: 'Meanwhile' });
    const { stale } = s.tools.commit(p), t = s.font.glyphs.L.layers['m-light'].treatments?.[0];
    return [stale, t ? (s.font.glyphs[t.params.source]?.id ?? t.params.source) === id : null];
  };
  assert.deepEqual(landed([rename(profile, '_corner.x')]), [[], true]);
  assert.deepEqual(landed([rename(profile, '_t'), rename('_corner.copy', profile), rename('_t', '_corner.copy')]), [[], true]);
  assert.deepEqual(landed([{ op: 'deleteGlyph', args: { glyph: profile } }, rename('_corner.copy', profile)]), [['L'], null]);
});
