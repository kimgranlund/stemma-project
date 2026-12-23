import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseXML, textOf } from '../src/formats/xml.js';
import { parsePlist, writePlist } from '../src/formats/plist.js';
import { readGlif, writeGlif, glyphFileName } from '../src/store/glif.js';
import { createMemoryFS } from '../src/store/fs.js';
import { saveProject, loadProject, recoverJournal } from '../src/store/project.js';
import { createProjectStore } from '../src/store/store.js';
import { zipTree, unzipTree } from '../src/store/zip.js';
import { ulid } from '../src/core/ids.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { makeCheckpoint, planRestore, snapshotGlyph, objectPath } from '../src/store/checkpoints.js';
import { ensureGlyphIds } from '../src/core/ids.js';
import { registry } from '../src/kernel/index.js';

const text = (fs, p) => new TextDecoder().decode(fs.files.get(p));
const geometry = (font) => JSON.stringify(Object.fromEntries(Object.entries(font.glyphs).map(([n, g]) => [n, Object.fromEntries(Object.entries(g.layers).map(([m, l]) => [m, { w: l.width, seq: l.seq, paths: l.paths }]))])));
const FIXTURE = fileURLToPath(new URL('./fixtures/external/', import.meta.url));

async function readDir(dir, prefix = '') {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await readDir(join(dir, e.name), p)));
    else out.push([p, new Uint8Array(await readFile(join(dir, e.name)))]);
  }
  return out;
}

// ---------------------------------------------------------------- xml and plist

test('xml: entities, CDATA, comments and the doctype', () => {
  const el = parseXML('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY y "z">]><!-- c --><a b="1 &amp; 2"><![CDATA[<raw>]]>&lt;&#65;&#x42;</a>');
  assert.equal(el.attrs.b, '1 & 2');
  assert.equal(textOf(el), '<raw><AB');
  assert.throws(() => parseXML('<a><b></a>'), /does not match/);
});

test('plist: round trip keeps types, whole reals, dates and data', () => {
  const v = { s: 'a < b & "c"', i: 3, r: 2.5, whole: { $real: 3 }, t: true, f: false, arr: [1, [], {}], d: { $date: '2026-12-11T00:00:00Z' }, b: { $data: 'AAEC' } };
  const back = parsePlist(writePlist(v));
  assert.deepEqual(back, v);
  assert.match(writePlist(v), /<real>3\.0<\/real>/);
});

// ---------------------------------------------------------------- glif

test('glif: a layer round trips with ids, node types and open paths', () => {
  const font = createSampleFont();
  const g = font.glyphs.n, layer = g.layers['m-light'];
  const xml = writeGlif({ ...g, id: 'G1' }, layer);
  assert.match(xml, /<contour identifier="p1">/);
  assert.match(xml, /identifier="n7"/);
  const r = readGlif(xml, 'm-light');
  assert.equal(r.assignedIds, 0);
  assert.deepEqual(r.layer.paths, layer.paths);
  assert.equal(r.layer.seq, layer.seq);
  assert.equal(r.glyphFields.id, 'G1');
  assert.equal(r.glyphFields.case, 'lower');

  const open = { glyph: 'x', masterId: 'm', width: 10, seq: 3, paths: [{ id: 'p1', closed: false, points: [{ id: 'n2', x: 0, y: 0, kind: 'node', nodeType: 'corner' }, { id: 'n3', x: 5, y: 5, kind: 'node', nodeType: 'corner' }] }] };
  const ox = writeGlif({ name: 'x', unicodes: [] }, open);
  assert.match(ox, /type="move"/);
  assert.deepEqual(readGlif(ox, 'm').layer.paths, open.paths);
});

test('glif: ids are assigned in point order, so compatible masters match; foreign ids are replaced', () => {
  const g = (dx) => `<glyph name="a" format="2"><advance width="500"/><outline><contour identifier="xyz"><point x="${dx}" y="0" type="line" identifier="abc"/><point x="100" y="0" type="line"/><point x="150" y="50"/><point x="150" y="100"/><point x="100" y="150" type="curve" smooth="yes"/></contour></outline></glyph>`;
  const a = readGlif(g(0), 'A').layer, b = readGlif(g(10), 'B').layer;
  assert.deepEqual(a.paths[0].points.map((p) => p.id), ['n2', 'n3', 'h4', 'h5', 'n6']);
  assert.equal(a.paths[0].id, 'p1');
  assert.deepEqual(a.paths[0].points.map((p) => p.id), b.paths[0].points.map((p) => p.id));
  assert.equal(a.seq, 6);
  assert.equal(a.paths[0].points[4].nodeType, 'smooth');
});

test('glif: components, anchors, guidelines, qcurves and unknown lib keys survive', () => {
  const src = `<glyph name="q" format="2"><advance width="300"/><guideline x="10" name="g"/><anchor x="1" y="2" name="top"/>
<outline><contour><point x="0" y="0" type="line"/><point x="100" y="100"/><point x="200" y="100"/><point x="300" y="0" type="qcurve"/></contour><component base="a" xOffset="5"/></outline>
<lib><dict><key>org.example</key><integer>7</integer></dict></lib></glyph>`;
  const r = readGlif(src, 'm');
  const out = writeGlif({ name: 'q', unicodes: [] }, r.layer);
  assert.match(out, /<guideline x="10" name="g"\/>/);
  assert.match(out, /<anchor x="1" y="2" name="top" identifier="a\d+"\/>/);
  assert.equal((out.match(/<anchor/g) ?? []).length, 1, 'the anchor is written once');
  assert.match(out, /<component base="a" xOffset="5" identifier="c\d+"\/>/);
  assert.deepEqual(readGlif(out, 'm').layer.components, r.layer.components);
  assert.deepEqual(r.layer.components.map((c) => [c.base, c.transform]), [['a', [1, 0, 0, 1, 5, 0]]]);
  assert.match(out, /type="qcurve"/);
  assert.match(out, /<key>org\.example<\/key>\s*<integer>7<\/integer>/);
  assert.deepEqual(readGlif(out, 'm').layer.paths, r.layer.paths);
});

test('glyph file names follow the UFO 3 convention', () => {
  const taken = new Set();
  assert.equal(glyphFileName('a', taken), 'a.glif');
  assert.equal(glyphFileName('A', taken), 'A_.glif');
  assert.equal(glyphFileName('A.alt', taken), 'A_.alt.glif');
  assert.equal(glyphFileName('con', taken), '_con.glif');
  assert.equal(glyphFileName('.notdef', taken), '_notdef.glif');
  assert.equal(glyphFileName('a/b', taken), 'a_b.glif');
  assert.equal(glyphFileName('a_', taken), 'a_000000000000001.glif'); // clashes with A_.glif, compared lower case
});

test('glyph file names: the clash counter resumes per base name and gives the names a scan from 1 gives', () => {
  // Review of PR #450, round 5: the counter restarted at 1 for every clash, so many names on one base were quadratic.
  const taken = new Set();
  assert.equal(glyphFileName('a*', taken), 'a_.glif');
  assert.equal(glyphFileName('a?', taken), 'a_000000000000001.glif');
  taken.add('a_000000000000002.glif'); // a name from an existing contents.plist, kept as it was
  assert.equal(glyphFileName('a:', taken), 'a_000000000000003.glif', 'a number taken meanwhile is skipped');
  assert.equal(glyphFileName('A', taken), 'A_000000000000004.glif', 'clashes compare lower case, so A_ shares the counter');
  assert.equal(glyphFileName('b*', taken), 'b_.glif');
  assert.equal(glyphFileName('b?', taken), 'b_000000000000001.glif', 'each base has its own counter');
  assert.equal(glyphFileName('a*', taken, '.svg'), 'a_.svg', 'and each suffix');
  assert.equal(glyphFileName('a|', new Set(['a_.glif'])), 'a_000000000000001.glif', 'a new set starts again at 1');
});

test('glif: treatment types and anatomy tags are stored as scheme:kebab ids and read back as code names', () => {
  const font = createSampleFont();
  const g = font.glyphs.n, base = g.layers['m-light'];
  const layer = { ...base, treatments: [{ id: 't1', type: 'inkTrap', target: 'n7', params: { depth: 12 } }, { id: 't2', type: 'madeUp', target: 'n8' }] };
  const glyph = { ...g, id: 'G1', anatomy: { endings: [{ segment: 's3', nodes: ['n2', 'n3'], part: 'serifPart' }, { segment: 's5', part: 'ending' }] } };
  const xml = writeGlif(glyph, layer);
  assert.match(xml, /<string>treatment:ink-trap<\/string>/);
  assert.match(xml, /<string>anatomy:serif-part<\/string>/);
  assert.doesNotMatch(xml, /<string>inkTrap<\/string>|<string>serifPart<\/string>/);
  assert.match(xml, /<string>madeUp<\/string>/, 'a type the vocabulary does not know is kept as written');
  const r = readGlif(xml, 'm-light');
  assert.deepEqual(r.layer.treatments, layer.treatments);
  assert.deepEqual(r.glyphFields.anatomy, glyph.anatomy);
});

test('glif: a font saved before format 2.0 (code names in the lib) still reads', () => {
  const font = createSampleFont();
  const g = font.glyphs.n, base = g.layers['m-light'];
  const glyph = { ...g, anatomy: { endings: [{ segment: 's3', part: 'terminal' }] } };
  const layer = { ...base, treatments: [{ id: 't1', type: 'inkTrap', target: 'n7' }] };
  const old = writeGlif(glyph, layer).replace('treatment:ink-trap', 'inkTrap').replace('anatomy:terminal', 'terminal');
  assert.match(old, /<string>inkTrap<\/string>/);
  const r = readGlif(old, 'm-light');
  assert.equal(r.layer.treatments[0].type, 'inkTrap');
  assert.equal(r.glyphFields.anatomy.endings[0].part, 'terminal');
});

test('a checkpoint recorded before format 2.0 still matches an unchanged glyph', async () => {
  const font = createSampleFont();
  ensureGlyphIds(font);
  font.glyphs.n.layers['m-light'].treatments = [{ id: 't1', type: 'inkTrap', target: 'n7' }];
  font.glyphs.n.anatomy = { endings: [{ segment: 's3', part: 'terminal' }] };
  const { checkpoint, files } = await makeCheckpoint(font, { name: 'old' });
  // Rewrite n's record as a 1.x checkpoint: hashes and objects of the code-name text.
  const snap = await snapshotGlyph(font, font.glyphs.n);
  assert.ok(snap['m-light'].legacyHash, 'a treated layer has a 1.x hash');
  const legacy = { ...files };
  const rec = checkpoint.glyphs[font.glyphs.n.id];
  for (const [m, s] of Object.entries(snap)) {
    const h = s.legacyHash ?? s.hash;
    rec.masters[m] = h;
    legacy[objectPath(h)] = s.legacyHash ? writeGlif(font.glyphs.n, font.glyphs.n.layers[m], { isDefault: m === font.masters[0].id, codeNames: true }) : s.text;
  }
  const read = async (paths) => new Map(paths.map((p) => [p, legacy[p]]));
  const plan = await planRestore(font, checkpoint, read);
  assert.deepEqual(plan.changed, []);
  rec.masters['m-light'] = 'f'.repeat(64);
  legacy[objectPath('f'.repeat(64))] = legacy[objectPath(snap['m-light'].legacyHash)];
  assert.deepEqual((await planRestore(font, checkpoint, read)).changed, ['n'], 'a hash that matches neither spelling still counts as changed');
});

test('restoring a checkpoint puts back glyphs that have taken each other\'s names since, and loses none', async () => {
  for (const to of [{ n: 'o', o: 'n' }, { n: 'o', o: 'v', v: 'n' }, { n: 'v', v: 'o', o: 'n' }, { n: 'o', o: 'x' }]) {
    const font = createSampleFont();
    ensureGlyphIds(font);
    const { checkpoint, files } = await makeCheckpoint(font, { name: 'before' });
    const was = Object.fromEntries(Object.values(font.glyphs).map((g) => [g.name, g.id]));
    const now = { ...font, glyphs: Object.fromEntries(Object.values(font.glyphs).map((g) => { const name = /** @type {Record<string, string>} */ (to)[g.name] ?? g.name; return [name, { ...g, name }]; })) };
    const plan = await planRestore(now, checkpoint, async (/** @type {string[]} */ paths) => new Map(paths.map((p) => [p, files[p]])));
    assert.deepEqual(plan.renamed, Object.fromEntries(Object.entries(to).map(([a, b]) => [b, a])));
    const { font: back } = registry.apply(now, { op: 'restoreGlyphs', args: plan.args });
    assert.deepEqual(Object.fromEntries(Object.values(back.glyphs).map((g) => [g.name, g.id])), was, JSON.stringify(to));
  }
});

test('restoring a checkpoint brings the system spec back, and clears one set since', async () => {
  const font = createSampleFont();
  ensureGlyphIds(font);
  const before = await makeCheckpoint(font, { name: 'before' });
  const objects = { ...before.files };
  const read = async (/** @type {string[]} */ paths) => new Map(paths.map((p) => [p, objects[p]]));
  font.settings = { ...font.settings, font: { ...(font.settings?.font ?? {}), system: { terminal: 'round' } } };
  const plan = await planRestore(font, before.checkpoint, read);
  assert.ok(plan.project && 'system' in plan.project && plan.project.system === null, 'a checkpoint with no spec clears the spec');
  const withSpec = await makeCheckpoint(font, { name: 'with spec' });
  Object.assign(objects, withSpec.files);
  font.settings.font.system = { terminal: 'butt' };
  assert.deepEqual((await planRestore(font, withSpec.checkpoint, read)).project.system, { terminal: 'round' });
});

// ---------------------------------------------------------------- project

test('save then load gives back the same font; a second save writes nothing', async () => {
  const fs = createMemoryFS();
  const font = createSampleFont();
  // A live treatment and an ending tag, so the stored-id conversion is part of the round trip.
  font.glyphs.n.layers['m-light'].treatments = [{ id: 't1', type: 'inkTrap', target: 'n7', params: { depth: 12 } }];
  font.glyphs.n.anatomy = { endings: [{ segment: 's3', part: 'serifPart' }] };
  const r = await saveProject(fs, font, { now: Date.parse('2026-12-11T16:34:00Z') });
  assert.equal(r.root, 'StemmaTest.stemma');
  assert.ok(fs.files.has('StemmaTest.stemma/sources/StemmaTest.designspace'));
  assert.ok(fs.files.has('StemmaTest.stemma/sources/StemmaTest-Bold.ufo/glyphs/n.glif'));
  assert.equal(text(fs, 'StemmaTest.stemma/.gitignore'), 'cache/\nvocab/\n');
  const manifest = JSON.parse(text(fs, 'StemmaTest.stemma/stemma.json'));
  assert.equal(manifest.format, 'stemma-project');
  assert.equal(manifest.formatVersion, '2.0');
  assert.match(manifest.id, /^[0-9A-Z]{26}$/);
  assert.equal(manifest.sources.designspace, 'sources/StemmaTest.designspace');
  assert.deepEqual(manifest.history, { commit: true, keepSessionsDays: 90 });
  assert.deepEqual(JSON.parse(text(fs, 'StemmaTest.stemma/settings/agent.json')).alwaysPropose, ['removeOverlap', 'export']);
  assert.equal(JSON.parse(text(fs, 'StemmaTest.stemma/settings/font.json')).sharpCornerTurn, 85);

  assert.match(text(fs, 'StemmaTest.stemma/sources/StemmaTest-Light.ufo/glyphs/n.glif'), /treatment:ink-trap/);
  const { font: back, report } = await loadProject(fs);
  assert.deepEqual(report.problems, []);
  assert.equal(report.migratedFrom, undefined);
  assert.deepEqual(back.glyphs.n.layers['m-light'].treatments, font.glyphs.n.layers['m-light'].treatments);
  assert.deepEqual(back.glyphs.n.anatomy, font.glyphs.n.anatomy);
  assert.equal(geometry(back), geometry(font));
  assert.deepEqual(back.masters.map((m) => [m.id, m.name, m.location.wght]), [['m-light', 'Light', 300], ['m-bold', 'Bold', 700]]);
  assert.deepEqual(back.masters[1].metrics, font.masters[1].metrics);
  assert.equal(back.unitsPerEm, 1000);
  assert.ok(Object.values(back.glyphs).every((g) => /^[0-9A-Z]{26}$/.test(g.id)));
  assert.equal(back.glyphs.o.case, 'lower');
  assert.equal(back.project.manifest.id, manifest.id);

  const again = await saveProject(fs, back);
  assert.deepEqual(again.written, []);
  assert.deepEqual(again.removed, []);
});

test('a one-master font still gets a designspace', async () => {
  const fs = createMemoryFS();
  const font = createSampleFont();
  font.masters = [{ ...font.masters[0], location: {} }];
  for (const g of Object.values(font.glyphs)) delete g.layers['m-bold'];
  await saveProject(fs, font);
  assert.match(text(fs, 'StemmaTest.stemma/sources/StemmaTest.designspace'), /<source filename="StemmaTest-Light.ufo"/);
  const { font: back } = await loadProject(fs);
  assert.equal(back.masters.length, 1);
});

test('a delete that fails at any file leaves the project in the list, and deleting it again finishes the job (#886)', async () => {
  const seed = createMemoryFS();
  const { projectId } = await createProjectStore(seed, { locks: null }).save({ font: createSampleFont() });
  const files = [...seed.files.keys()];
  for (const bad of files) {
    const fs = createMemoryFS(seed.files), store = createProjectStore(fs, { locks: null }), { rename } = fs;
    fs.rename = async (a, b) => { if (a === bad) throw new Error('disk'); return rename(a, b); };
    await assert.rejects(store.remove({ projectId }), /disk/);
    assert.deepEqual((await store.list()).map((p) => p.id), [projectId], bad);
    fs.rename = rename;
    await store.remove({ projectId });
    assert.deepEqual([await store.list(), await fs.list('projects'), (await fs.list('trash')).length], [[], [], files.length]);
  }
});

test('history: one index line per change, detail in the session file, old sessions dropped', async () => {
  const fs = createMemoryFS([['F.stemma/history/sessions/2026-01-01T0000Z_old.jsonl', '{}\n']]);
  const font = { ...createSampleFont(), familyName: 'F' };
  const now = Date.parse('2026-12-11T16:34:00Z');
  await saveProject(fs, font, { now, sessionId: 's1', history: [{ why: 'Add ink traps', glyphs: ['n', 'v'], masters: ['m-light', 'm-bold'], steps: [{ op: 'nudgeNodes' }] }] });
  await saveProject(fs, (await loadProject(fs)).font, { now, sessionId: 's1', history: [{ why: 'Undo', glyphs: ['n'], outcome: 'undone' }] });
  const index = text(fs, 'F.stemma/history/index.jsonl').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(index.length, 2);
  assert.equal(index[0].why, 'Add ink traps');
  assert.equal(index[0].glyphs, 2);
  assert.deepEqual(index[0].masters, ['Light', 'Bold']);
  assert.match(index[0].glyphIds[0], /^[0-9A-Z]{26}$/);
  assert.equal(index[1].outcome, 'undone');
  const session = text(fs, 'F.stemma/history/sessions/2026-12-11T1634Z_s1.jsonl').trim().split('\n');
  assert.equal(session.length, 2);
  assert.deepEqual(JSON.parse(session[0]).steps, [{ op: 'nudgeNodes' }]);
  assert.ok(!fs.files.has('F.stemma/history/sessions/2026-01-01T0000Z_old.jsonl'));
});

test('a deleted glyph loses its .glif; files Stemma does not own are kept', async () => {
  const fs = createMemoryFS();
  const font = createSampleFont();
  await saveProject(fs, font);
  fs.files.set('StemmaTest.stemma/notes.md', new TextEncoder().encode('mine'));
  const { font: back } = await loadProject(fs);
  delete back.glyphs.v;
  const r = await saveProject(fs, back);
  assert.ok(r.removed.includes('StemmaTest.stemma/sources/StemmaTest-Light.ufo/glyphs/v.glif'));
  assert.ok(!fs.files.has('StemmaTest.stemma/sources/StemmaTest-Bold.ufo/glyphs/v.glif'));
  assert.equal(text(fs, 'StemmaTest.stemma/notes.md'), 'mine');
});

test('settings and unknown manifest keys round trip', async () => {
  const fs = createMemoryFS();
  const font = createSampleFont();
  font.settings.font.sharpCornerTurn = 70;
  font.settings.font.treatments = { inkTrap: { depth: 18 } };
  await saveProject(fs, font);
  const m = JSON.parse(text(fs, 'StemmaTest.stemma/stemma.json'));
  fs.files.set('StemmaTest.stemma/stemma.json', new TextEncoder().encode(JSON.stringify({ ...m, formatVersion: '1.3', futureKey: 1 })));
  const { font: back } = await loadProject(fs);
  assert.equal(back.settings.font.sharpCornerTurn, 70);
  assert.deepEqual(back.settings.font.treatments, { inkTrap: { depth: 18 } });
  assert.deepEqual(JSON.parse(text(fs, 'StemmaTest.stemma/settings/treatments.json')), { 'treatment:ink-trap': { depth: 18 } });
  // A project saved before format 2.0 keyed its defaults by code name; it still reads.
  fs.files.set('StemmaTest.stemma/settings/treatments.json', new TextEncoder().encode(JSON.stringify({ inkTrap: { depth: 9 } })));
  assert.deepEqual((await loadProject(fs)).font.settings.font.treatments, { inkTrap: { depth: 9 } });
  fs.files.set('StemmaTest.stemma/settings/treatments.json', new TextEncoder().encode(JSON.stringify({ 'treatment:ink-trap': { depth: 7 }, inkTrap: { depth: 9 } })));
  const both = await loadProject(fs);
  assert.deepEqual(both.font.settings.font.treatments, { inkTrap: { depth: 7 } });
  assert.ok(both.report.problems.some((p) => p.file === 'settings/treatments.json'));
  fs.files.set('StemmaTest.stemma/settings/treatments.json', new TextEncoder().encode(JSON.stringify({ inkTrap: { depth: 9 } })));
  const saved = JSON.parse(text(fs, 'StemmaTest.stemma/stemma.json'));
  fs.files.set('StemmaTest.stemma/stemma.json', new TextEncoder().encode(JSON.stringify({ ...saved, formatVersion: '1.0' })));
  const old = await loadProject(fs);
  assert.equal(old.report.migratedFrom, '1.0');
  assert.equal(old.report.readOnly, false);
  await saveProject(fs, old.font);
  assert.equal(JSON.parse(text(fs, 'StemmaTest.stemma/stemma.json')).formatVersion, '2.0');
  assert.deepEqual(JSON.parse(text(fs, 'StemmaTest.stemma/settings/treatments.json')), { 'treatment:ink-trap': { depth: 9 } });
  assert.equal(JSON.parse(text(fs, 'StemmaTest.stemma/settings/font.json')).treatments, undefined);
  await saveProject(fs, back);
  const m2 = JSON.parse(text(fs, 'StemmaTest.stemma/stemma.json'));
  assert.equal(m2.futureKey, 1);
  assert.equal(m2.id, m.id);
});

test('a project from a newer major format opens read-only', async () => {
  const fs = createMemoryFS();
  await saveProject(fs, createSampleFont());
  const m = JSON.parse(text(fs, 'StemmaTest.stemma/stemma.json'));
  fs.files.set('StemmaTest.stemma/stemma.json', new TextEncoder().encode(JSON.stringify({ ...m, formatVersion: '3.0' })));
  const { font, report } = await loadProject(fs);
  assert.equal(report.readOnly, true);
  await assert.rejects(saveProject(fs, font), /read-only/);
});

// ---------------------------------------------------------------- crash safety

/** An fs that fails after `n` writes, to cut a save short. */
function failingAfter(fs, n) {
  let writes = 0, renames = 0;
  return {
    ...fs,
    async write(p, d) { if (++writes > n) throw new Error('power cut'); return fs.write(p, d); },
    async rename(a, b) { if (n === Infinity && ++renames > 1) throw new Error('power cut'); return fs.rename(a, b); },
  };
}

test('an interrupted save rolls back when not every temp file was written', async () => {
  const fs = createMemoryFS();
  await saveProject(fs, createSampleFont());
  const { font } = await loadProject(fs);
  const before = text(fs, 'StemmaTest.stemma/sources/StemmaTest-Light.ufo/glyphs/n.glif');
  font.glyphs.n.layers['m-light'].width = 999;
  font.glyphs.o.layers['m-light'].width = 999;
  await assert.rejects(saveProject(failingAfter(fs, 2), font), /power cut/);
  assert.ok([...fs.files.keys()].some((k) => k.endsWith('.stemma-tmp')));
  assert.equal(await recoverJournal(fs, 'StemmaTest.stemma'), 'rolled back');
  assert.ok(![...fs.files.keys()].some((k) => k.endsWith('.stemma-tmp')));
  assert.equal(text(fs, 'StemmaTest.stemma/sources/StemmaTest-Light.ufo/glyphs/n.glif'), before);
});

test('an interrupted save is finished on the next open once every temp file was written', async () => {
  const fs = createMemoryFS();
  await saveProject(fs, createSampleFont());
  const { font } = await loadProject(fs);
  for (const g of Object.values(font.glyphs)) g.layers['m-light'].width = 777;
  await assert.rejects(saveProject(failingAfter(fs, Infinity), font), /power cut/);
  const { font: back, report } = await loadProject(fs);
  assert.equal(report.recovered, 'finished');
  assert.ok(Object.values(back.glyphs).every((g) => g.layers['m-light'].width === 777));
});

// ---------------------------------------------------------------- deferred import copy (issue #190)

test('store: with deferCopy an import answers first, writes stemma.json last, and a failed copy leaves no project', async () => {
  const files = (await readDir(FIXTURE)).map(([p, d]) => [`Ext/${p}`, d]);
  const root = createMemoryFS();
  const order = [];
  const write = root.write.bind(root);
  root.write = async (p, d) => { order.push(p); return write(p, d); };
  const store = createProjectStore(root, { deferCopy: true });
  const r = await store.importFiles({ files });
  assert.deepEqual(Object.keys(r.font.glyphs), ['a', 'A', 'acomb', 'q']);
  await store.settle();
  assert.ok(order.length > 10);
  assert.match(order.at(-1), /stemma\.json$/, 'the manifest is written after every other file');
  assert.deepEqual((await store.list()).map((p) => p.id), [r.projectId]);
  const back = await store.load({ projectId: r.projectId });
  assert.equal(geometry(back.font), geometry(r.font));

  // A copy cut short before the manifest: settle() says so, list() shows no project, and every
  // request fails until retryCopy() has written every imported file, those save does not make too.
  const broken = createMemoryFS();
  let n = 0, failing = true;
  const bwrite = broken.write.bind(broken);
  broken.write = async (p, d) => { if (failing && ++n > 5) throw new Error('quota exceeded'); return bwrite(p, d); };
  const s2 = createProjectStore(broken, { deferCopy: true });
  const glyphsFile = await readFile(fileURLToPath(new URL('./fixtures/glyphs/GlyphsUnitTestSans3.glyphs', import.meta.url)));
  const r2 = await s2.importGlyphs({ bytes: glyphsFile, fileName: 'GlyphsUnitTestSans3.glyphs' });
  await assert.rejects(s2.settle(), /browser storage failed \(quota exceeded\).*writes it again before its next request/);
  assert.deepEqual(await s2.list(), []);
  await assert.rejects(s2.retryCopy(), /still not in browser storage \(quota exceeded\)/);
  failing = false;
  await s2.retryCopy();
  await s2.retryCopy(); // nothing left to write
  const copied = (await s2.list()).map((p) => p.id);
  assert.deepEqual(copied, [r2.projectId]);
  const stored = await broken.list(`projects/${r2.projectId}`);
  assert.equal(stored.filter((p) => p.endsWith("features.fea")).length, 3, 'features.fea, which save does not write, is in storage');
  await s2.save({ font: r2.font });
  assert.equal((await broken.list(`projects/${r2.projectId}`)).filter((p) => p.endsWith('features.fea')).length, 3);
});

/** A Web Locks manager for one origin, in memory: exclusive locks, queued in order, and ifAvailable. */
function memoryLocks() {
  const tails = new Map();
  return {
    request(name, opts, cb) {
      if (typeof opts === 'function') { cb = opts; opts = {}; }
      if (opts.ifAvailable && tails.has(name)) return Promise.resolve().then(() => cb(null));
      const run = (tails.get(name) ?? Promise.resolve()).then(() => cb({ name }));
      const tail = run.catch(() => {}).then(() => { if (tails.get(name) === tail) tails.delete(name); });
      tails.set(name, tail);
      return run;
    },
  };
}

test('store: while a failed copy still fails, list, delete and free storage still run, and making room lets it finish', async () => {
  const root = createMemoryFS();
  const locks = memoryLocks();
  const tidy = createProjectStore(root, { locks });
  const other = await tidy.save({ font: createSampleFont() });
  const old = await tidy.save({ font: { ...createSampleFont(), familyName: 'Old' } });
  await tidy.remove({ projectId: old.projectId }); // in the trash: it still takes room
  // A folder with no manifest left by a closed tab, and one another tab is writing now (it holds the lock).
  const stale = ulid(), busy = ulid();
  await root.write(`projects/${stale}/Stale.stemma/sources/a.glif`, 'x');
  await root.write(`projects/${busy}/Busy.stemma/sources/a.glif`, 'x');
  let finishBusy;
  const busyHeld = new Promise((r) => { locks.request(`stemma-store:${busy}`, () => { r(); return new Promise((done) => { finishBusy = done; }); }); });
  await busyHeld;

  // Storage fills up part way through the copy: every later write fails until room is made.
  let full = true, n = 0;
  const write = root.write.bind(root);
  root.write = async (p, d) => { if (full && ++n > 5) throw new Error('quota exceeded'); return write(p, d); };
  const s = createProjectStore(root, { deferCopy: true, locks });
  const glyphsFile = await readFile(fileURLToPath(new URL('./fixtures/glyphs/GlyphsUnitTestSans3.glyphs', import.meta.url)));
  const r = await s.request('importGlyphs', { bytes: glyphsFile, fileName: 'GlyphsUnitTestSans3.glyphs' });
  await assert.rejects(s.settle(), /browser storage failed \(quota exceeded\).*delete projects you no longer need or free storage/);

  await assert.rejects(s.request('save', { font: r.font }), /still not in browser storage \(quota exceeded\).*delete NAME --permanently.*storage free/);
  await assert.rejects(s.request('load', { projectId: other.projectId }), /still not in browser storage/);
  await assert.rejects(s.request('nope'), /Unknown store method nope/);
  await assert.rejects(s.request('constructor'), /Unknown store method constructor/);
  assert.deepEqual((await s.request('list')).map((p) => p.id), [other.projectId]);

  const before = await s.request('storage');
  assert.equal(before.projects, 1);
  assert.equal(before.trash.entries, 1);
  assert.deepEqual(before.unfinished.map((u) => [u.id, u.own]).sort(), [[r.projectId, true], [stale, false], [busy, false]].sort());

  // Deleting for good and freeing storage need no writes, so they work while the disk is full.
  assert.deepEqual(await s.request('remove', { projectId: other.projectId, permanently: true }), { removed: other.projectId });
  const freed = await s.request('freeStorage');
  assert.equal(freed.trashEmptied, 1);
  assert.deepEqual(freed.removed, [stale]);
  assert.deepEqual(freed.kept.map((k) => k.id).sort(), [r.projectId, busy].sort(), 'the open font still to be written and the folder another tab is writing are kept');
  assert.deepEqual(await root.list('trash'), []);
  assert.deepEqual(await root.list(`projects/${stale}`), []);
  assert.ok((await root.list(`projects/${busy}`)).length, 'another tab\'s copy is left alone');
  finishBusy();

  // Room made: the next request writes the copy first, then runs.
  full = false;
  const saved = await s.request('save', { font: r.font });
  assert.equal(saved.projectId, r.projectId);
  assert.deepEqual((await s.request('list')).map((p) => p.id), [r.projectId]);
  assert.equal((await root.list(`projects/${r.projectId}`)).filter((p) => p.endsWith('features.fea')).length, 3, 'the imported files save does not write are in storage');
  // The copy's lock went with it: a freeStorage in another tab may now take the (finished) busy folder.
  assert.deepEqual((await createProjectStore(root, { locks }).freeStorage()).removed, [busy]);
});

test('store: deleting the opened font whose copy keeps failing stops the retries; without Web Locks unfinished folders are kept', async () => {
  const root = createMemoryFS();
  let full = true;
  const write = root.write.bind(root);
  root.write = async (p, d) => { if (full && /stemma\.json$/.test(p)) throw new Error('quota exceeded'); return write(p, d); };
  const s = createProjectStore(root, { deferCopy: true, locks: memoryLocks() });
  const glyphsFile = await readFile(fileURLToPath(new URL('./fixtures/glyphs/GlyphsUnitTestSans3.glyphs', import.meta.url)));
  const r = await s.request('importGlyphs', { bytes: glyphsFile, fileName: 'GlyphsUnitTestSans3.glyphs' });
  await assert.rejects(s.settle());
  assert.ok((await root.list(`projects/${r.projectId}`)).length > 0, 'part of the copy was written');
  await s.request('remove', { projectId: r.projectId, permanently: true });
  assert.deepEqual(await root.list(`projects/${r.projectId}`), []);
  // No copy is waiting now, so other requests run again.
  assert.deepEqual(await s.request('list'), []);
  await assert.rejects(s.request('remove', { projectId: '../trash' }), /not a project id/);

  // A store with no lock manager cannot tell another tab's copy from a stale one, so it keeps both.
  const orphan = ulid();
  full = false;
  await root.write(`projects/${orphan}/X.stemma/sources/a.glif`, 'x');
  const bare = createProjectStore(root, { locks: null });
  const freed = await bare.freeStorage();
  assert.deepEqual(freed.removed, []);
  assert.deepEqual(freed.kept, [{ id: orphan, why: 'this browser cannot tell whether another tab is writing it' }]);
});

// ---------------------------------------------------------------- UFOs from other tools

test('UFOs written by fontTools open, keep what Stemma does not model, and save back in place', async () => {
  const files = (await readDir(FIXTURE)).map(([p, d]) => [`Ext/${p}`, d]);
  const root = createMemoryFS();
  const store = createProjectStore(root);
  const r = await store.importFiles({ files });
  assert.equal(r.report.imported, true);
  assert.ok(r.report.assignedIds > 0);
  const font = r.font;
  assert.deepEqual(Object.keys(font.glyphs), ['a', 'A', 'acomb', 'q']);
  assert.equal(font.defaultMaster, 'master.Regular');
  assert.deepEqual(font.masters.map((m) => m.location.wght), [80, 150]);
  assert.equal(font.glyphs.A.case, 'upper');
  assert.equal(font.glyphs.a.layers['master.Regular'].paths[1].closed, false);
  // Ids match across masters because they were assigned in point order.
  assert.deepEqual(font.glyphs.a.layers['master.Bold'].paths[0].points.map((p) => p.id), font.glyphs.a.layers['master.Regular'].paths[0].points.map((p) => p.id));

  const proj = `projects/${r.projectId}/Ext.stemma`;
  const t = (p) => new TextDecoder().decode(root.files.get(`${proj}/${p}`));
  assert.match(t('sources/Ext-Regular.ufo/glyphs/acomb.glif'), /<component base="a"/);
  assert.match(t('sources/Ext-Regular.ufo/glyphs/a.glif'), /<anchor x="250" y="500" name="top" identifier="a\d+"\/>/);
  assert.match(t('sources/Ext-Regular.ufo/glyphs/a.glif'), /org\.example\.glyph/);
  assert.match(t('sources/Ext-Regular.ufo/glyphs/q.glif'), /type="qcurve"/);
  assert.match(t('sources/Ext-Regular.ufo/fontinfo.plist'), /openTypeOS2WeightClass/);
  assert.match(t('sources/Ext-Regular.ufo/layercontents.plist'), /public\.background/);
  assert.ok(root.files.has(`${proj}/sources/Ext-Regular.ufo/glyphs.public.background/a.glif`));
  const ds = t('sources/Ext.designspace');
  assert.match(ds, /<map input="400" output="80"\/>/);
  assert.match(ds, /minimum="400" maximum="700" default="400"/);
  assert.match(ds, /<instance familyname="Ext" stylename="Medium">/);
  assert.match(ds, /org\.example\.ds/);
});

// ---------------------------------------------------------------- zip and store

test('zip: round trip, deterministic bytes, paths outside the project refused', async () => {
  const tree = new Map([['A.stemma/stemma.json', '{"a":1}'], ['A.stemma/big.txt', 'x'.repeat(5000)], ['A.stemma/ü.txt', 'ü']]);
  const z1 = await zipTree(tree), z2 = await zipTree(tree);
  assert.deepEqual(z1, z2);
  assert.ok(z1.length < 2000, 'compressed');
  const back = await unzipTree(z1);
  assert.equal(new TextDecoder().decode(back.get('A.stemma/big.txt')), 'x'.repeat(5000));
  assert.equal(new TextDecoder().decode(back.get('A.stemma/ü.txt')), 'ü');
  await assert.rejects(unzipTree(await zipTree(new Map([['../evil', 'x']]))), /outside the project/);
});

test('store: save, list, zip out, zip in, and the copy opens with the same id', async () => {
  const store = createProjectStore(createMemoryFS());
  const saved = await store.save({ font: createSampleFont() });
  assert.deepEqual((await store.list()).map((p) => p.id), [saved.projectId]);
  const { bytes, fileName } = await store.exportZip({ projectId: saved.projectId });
  assert.equal(fileName, 'StemmaTest.stemma.zip');
  const entries = [...(await unzipTree(bytes)).keys()];
  assert.ok(entries.every((p) => p.startsWith('StemmaTest.stemma/') && !p.includes('/cache/')));

  const other = createProjectStore(createMemoryFS());
  const opened = await other.importZip({ bytes });
  assert.equal(opened.projectId, saved.projectId);
  assert.equal(geometry(opened.font), geometry((await store.load({ projectId: saved.projectId })).font));
});

test('store: a picked .stemma folder imports; linked sync skips files changed on disk', async () => {
  const store = createProjectStore(createMemoryFS());
  const { projectId } = await store.save({ font: createSampleFont() });
  const disk = createMemoryFS();
  const first = await store.syncLinked({ projectId, linkedFS: disk });
  assert.ok(first.written.includes('stemma.json'));
  assert.deepEqual(first.conflicts, []);

  // Someone edits n.glif in another editor; Stemma changes it too.
  const p = 'sources/StemmaTest-Light.ufo/glyphs/n.glif';
  disk.files.set(p, new TextEncoder().encode(text(disk, p).replace('width="560"', 'width="561"')));
  const { font } = await store.load({ projectId });
  font.glyphs.n.layers['m-light'].width = 570;
  font.glyphs.o.layers['m-light'].width = 570;
  await store.save({ font });
  const second = await store.syncLinked({ projectId, linkedFS: disk });
  assert.deepEqual(second.conflicts, [p]);
  assert.ok(second.written.includes('sources/StemmaTest-Light.ufo/glyphs/o.glif'));
  assert.match(text(disk, p), /width="561"/);

  // Opening the folder itself (no parent folder in the paths) gives a project inside Name.stemma/.
  const fresh = createProjectStore(createMemoryFS());
  const r = await fresh.importFiles({ files: [...disk.files] });
  assert.equal(r.font.project.dir, 'StemmaTest.stemma');
});

test('session.loadFont swaps the font and clears undo; layer data from the UFO survives edits', async () => {
  const files = (await readDir(FIXTURE)).map(([p, d]) => [`Ext/${p}`, d]);
  const { font } = await createProjectStore(createMemoryFS()).importFiles({ files });
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.tools.edit([{ op: 'nudgeNodes', args: { ids: ['n/Light/p1/n2'], dx: 5, dy: 0 } }]);
  s.loadFont(font, { glyph: 'a' });
  assert.deepEqual(s.tools.history().undo, []);
  assert.equal(s.state.glyph, 'a');
  s.tools.edit([{ op: 'nudgeNodes', args: { ids: ['n3'], dx: 5, dy: 0 } }]);
  const layer = s.font.glyphs.a.layers['master.Regular'];
  assert.equal(layer.paths[0].points[1].x, 205);
  assert.deepEqual(layer.anchors.map((a) => [a.name, a.x, a.y]), [['top', 250, 500]], 'anchors kept through an edit');
  assert.equal(layer.lib['org.example.glyph'], 7);
  assert.match(s.font.glyphs.a.id, /^[0-9A-Z]{26}$/);
});

test('ulid: 26 Crockford characters, time first', () => {
  assert.equal(ulid(1469918176385).slice(0, 10), '01ARYZ6S41');
  assert.match(ulid(), /^[0-9A-HJKMNP-TV-Z]{26}$/);
});

test('store: a .stemma folder opened linked takes saves back; only files changed on disk since are held', async () => {
  // Make a project on "disk".
  const disk = createMemoryFS();
  await saveProject(disk, createSampleFont());
  const picked = [...disk.files].filter(([p]) => p.startsWith('StemmaTest.stemma/')).map(([p, d]) => [p.slice('StemmaTest.stemma/'.length), d]);
  const pickedFS = createMemoryFS(picked);

  const store = createProjectStore(createMemoryFS());
  const { projectId, font } = await store.importFiles({ files: picked, linked: true });
  font.glyphs.n.layers['m-light'].paths[0].points[0].x += 3;
  await store.save({ font });
  const first = await store.syncLinked({ projectId, linkedFS: pickedFS });
  assert.deepEqual(first.conflicts, []);
  assert.ok(first.written.includes('sources/StemmaTest-Light.ufo/glyphs/n.glif'));
  assert.match(text(pickedFS, 'sources/StemmaTest-Light.ufo/glyphs/n.glif'), /x="83" y="0"/);

  // Another editor changes o.glif on disk; Stemma changes o and v. Only o is held back.
  const o = 'sources/StemmaTest-Light.ufo/glyphs/o.glif';
  pickedFS.files.set(o, new TextEncoder().encode(text(pickedFS, o).replace('width="560"', 'width="565"')));
  const { font: f2 } = await store.load({ projectId });
  f2.glyphs.o.layers['m-light'].width = 570;
  f2.glyphs.v.layers['m-light'].width = 570;
  await store.save({ font: f2 });
  const second = await store.syncLinked({ projectId, linkedFS: pickedFS });
  assert.deepEqual(second.conflicts, [o]);
  assert.ok(second.written.includes('sources/StemmaTest-Light.ufo/glyphs/v.glif'));
  assert.match(text(pickedFS, o), /width="565"/);
});

test('glif: a smooth first node of an open path keeps its type', () => {
  const layer = { glyph: 'x', masterId: 'm', width: 10, seq: 3, paths: [{ id: 'p1', closed: false, points: [{ id: 'n2', x: 0, y: 0, kind: 'node', nodeType: 'smooth' }, { id: 'n3', x: 5, y: 5, kind: 'node', nodeType: 'corner' }] }] };
  const xml = writeGlif({ name: 'x', unicodes: [] }, layer);
  assert.match(xml, /type="move" smooth="yes"/);
  assert.deepEqual(readGlif(xml, 'm').layer.paths, layer.paths);
});

test('designspace: other children of a source element are kept', async () => {
  const fs = createMemoryFS();
  await saveProject(fs, createSampleFont());
  const p = 'StemmaTest.stemma/sources/StemmaTest.designspace';
  fs.files.set(p, new TextEncoder().encode(text(fs, p).replace('</location>\n    </source>', '</location>\n      <lib><dict><key>org.example.src</key><string>x</string></dict></lib>\n    </source>')));
  const { font } = await loadProject(fs);
  font.glyphs.n.layers['m-light'].width = 561;
  await saveProject(fs, font);
  assert.match(text(fs, p), /<lib><dict><key>org\.example\.src<\/key><string>x<\/string><\/dict><\/lib>\s*<\/source>/);
});

test('live treatments save per layer and come back live', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'v' });
  await s.tools.apply('inkTrap', ['n6'], { depth: 15, aperture: 12 });
  const before = s.font.glyphs.v;
  assert.ok(before.layers['m-light'].treatments?.length && before.layers['m-bold'].treatments?.length, 'ink traps attached in both masters');
  const fs = createMemoryFS();
  await saveProject(fs, s.font);
  for (const m of ['Light', 'Bold']) assert.match(text(fs, `StemmaTest.stemma/sources/StemmaTest-${m}.ufo/glyphs/v.glif`), /<key>com\.stemma\.treatments<\/key>/);
  const { font } = await loadProject(fs);
  for (const mid of ['m-light', 'm-bold']) assert.deepEqual(font.glyphs.v.layers[mid].treatments, before.layers[mid].treatments);
  const s2 = createSession({ font, glyph: 'v' });
  for (const mid of ['m-light', 'm-bold']) {
    const a = s.live(before.layers[mid], mid), b = s2.live(font.glyphs.v.layers[mid], mid);
    assert.equal(b.applied.length, 1);
    assert.deepEqual(b.layer.paths, a.layer.paths);
  }
});

test('vocab/ stays out of git: an older .gitignore gets the line once, and other lines are kept', async () => {
  const fs = createMemoryFS();
  await fs.write('StemmaTest.stemma/.gitignore', 'cache/\nnotes/\n');
  const font = createSampleFont();
  await saveProject(fs, font, { now: Date.parse('2026-12-11T16:34:00Z') });
  assert.equal(text(fs, 'StemmaTest.stemma/.gitignore'), 'cache/\nnotes/\nvocab/\n');
  const { font: back } = await loadProject(fs);
  const again = await saveProject(fs, back);
  assert.equal(text(fs, 'StemmaTest.stemma/.gitignore'), 'cache/\nnotes/\nvocab/\n');
  assert.deepEqual(again.written, []);
});

test('an interrupted family rename recovers to one name in every UFO and the designspace (issue #60)', async () => {
  const names = (fs) => [...fs.files.keys()].filter((k) => /fontinfo\.plist$|\.designspace$/.test(k) && !k.endsWith('.stemma-tmp'))
    .map((k) => (/familyname="([^"]*)"/.exec(text(fs, k)) ?? /<key>familyName<\/key>\s*<string>([^<]*)</.exec(text(fs, k)))?.[1]);
  for (const [cut, outcome, expected] of [[2, 'rolled back', 'Stemma Test'], [Infinity, 'finished', 'Stemma Sans']]) {
    const fs = createMemoryFS();
    await saveProject(fs, createSampleFont());
    const { font } = await loadProject(fs);
    await assert.rejects(saveProject(failingAfter(fs, cut), { ...font, familyName: 'Stemma Sans' }), /power cut/);
    const { font: back, report } = await loadProject(fs);
    assert.equal(report.recovered, outcome);
    assert.equal(back.familyName, expected);
    const all = names(fs);
    assert.ok(all.length >= 3, 'two fontinfo files and the designspace');
    assert.deepEqual(new Set(all), new Set([expected]), `${outcome}: one name everywhere`);
  }
});

// ---------------------------------------------------------------- numbers a font cannot hold (#737)

/** The sample font as plain UFO sources, one file changed. @param {RegExp} file @param {(text: string) => string} change */
async function sampleSources(file, change) {
  const fs = createMemoryFS();
  await saveProject(fs, createSampleFont());
  const files = [...fs.files].filter(([p]) => p.includes('/sources/')).map(([p]) => /** @type {[string, string]} */ ([p.slice(p.indexOf('/sources/') + 1), text(fs, p)]));
  const hit = files.find(([p]) => file.test(p));
  assert.ok(hit, String(file));
  const was = hit[1];
  hit[1] = change(was);
  assert.notEqual(hit[1], was, `${file} was changed`);
  return files;
}
const notFinite = (/** @type {any} */ font) => JSON.stringify(font, (_k, v) => (typeof v === 'number' && !Number.isFinite(v) ? 'NOT FINITE' : v)).includes('NOT FINITE');
const lightN = /Light\.ufo\/glyphs\/n\.glif$/;

test('a UFO number that cannot be read is said by glyph and place, and the rest of the font opens as it was', async () => {
  const sound = (await createProjectStore(createMemoryFS()).importFiles({ files: await sampleSources(lightN, (t) => t + '\n') })).font;
  for (const [change, words] of /** @type {[(t: string) => string, RegExp][]} */ ([
    [(t) => t.replace(/<point x="[^"]*"/, '<point x="1e999"'), /^in Light had a number that cannot be read: the x of point n\d+ was 1e999 and is now 0\. Set it again in n$/],
    [(t) => t.replace(/<point x="[^"]*"/, '<point x="1OO"'), /the x of point n\d+ was 1OO and is now 0/],
    [(t) => t.replace(/<point x="[^"]*"/, '<point'), /the x of point n\d+ was missing and is now 0/],
    [(t) => t.replace(/<advance width="[^"]*"/, '<advance width="-1e999"'), /the width was -1e999 and is now 0/],
    [(t) => t.replace('<outline>', '<anchor name="top" x="1" y="nan"/><outline>'), /the y of anchor top was nan and is now 0/],
    [(t) => t.replace(/(<point x="[^"]*") y="[^"]*"/, '$1 y="1e999"'), /the y of point n\d+ was 1e999 and is now 0/],
    [(t) => t.replace(/<advance /, '<advance height="1e999" '), /the height was 1e999 and is now 0/],
    [(t) => t.replace('<outline>', '<anchor x="1e999" y="1" identifier="a90"/><outline>'), /the x of anchor a90 was 1e999 and is now 0/],
    [(t) => t.replace(/<unicode hex="[^"]*"/, '<unicode hex=""'), /a code point was empty and was left out/],
    [(t) => { let k = 0; return t.replace(/<point x="[^"]*"/g, (m) => (k++ < 5 ? '<point x="1e999"' : m)); }, /^in Light had numbers that cannot be read: (the x of point \w+ was 1e999 and is now 0; ){3}and 2 more\. Set them again in n$/],
    [(t) => t.replace('<outline>', '<outline><component base="o" xScale="1e999"/>'), /the xScale of component o was 1e999 and is now 1/],
    [(t) => t.replace(/<unicode hex="[^"]*"/, '<unicode hex="zz"'), /a code point was zz and was left out/],
    [(t) => t.replace('</glyph>', '<lib><dict><key>com.stemma.treatments</key><array><dict><key>id</key><string>t1</string><key>params</key><dict><key>depth</key><real>1e999</real></dict></dict></array></dict></lib></glyph>'), /treatment t1 was 1e999 and was left out/],
  ])) {
    const r = await createProjectStore(createMemoryFS()).importFiles({ files: await sampleSources(lightN, (t) => change(t.replace(/\t<lib>[\s\S]*<\/lib>\n/, ''))) });
    const said = r.report.problems.filter((/** @type {any} */ p) => p.glyph === 'n' && /cannot be read/.test(p.problem));
    assert.equal(said.length, 1, String(words));
    assert.match(said[0].problem, words);
    assert.ok(!notFinite(r.font), String(words));
    assert.deepEqual(r.font.glyphs.o.layers, sound.glyphs.o.layers);
    assert.deepEqual(r.font.glyphs.n.layers['m-bold'].paths, sound.glyphs.n.layers['m-bold'].paths);
  }
});

test('a UFO font info value or kerning pair that cannot be read is left out and named', async () => {
  const info = await createProjectStore(createMemoryFS()).importFiles({ files: await sampleSources(/Light\.ufo\/fontinfo\.plist$/, (t) => t.replace(/(<key>xHeight<\/key>\s*)<integer>\d+<\/integer>/, '$1<real>1e999</real>')) });
  assert.ok(info.report.problems.some((/** @type {any} */ p) => /^Light: the font info xHeight was 1e999/.test(p.problem)));
  assert.ok(!notFinite(info.font));
  const files = await sampleSources(lightN, (t) => t + '\n');
  files.push([files.map(([p]) => p).filter((p) => lightN.test(p))[0].replace('glyphs/n.glif', 'kerning.plist'), writePlist({ n: { o: -10, v: 5.5 } }).replace('5.5', '1e999')]);
  const kern = await createProjectStore(createMemoryFS()).importFiles({ files });
  assert.ok(kern.report.problems.some((/** @type {any} */ p) => /^Light: the kerning of n and v was 1e999/.test(p.problem)));
  assert.deepEqual(kern.font.masters[0].kerning, { n: { o: -10 } });
});

test('text that only starts like a number is left out with its own words, by an open, and a save drops it (#872)', async () => {
  const real = (/** @type {string} */ key, /** @type {string} */ v, tag = 'real') => (/** @type {string} */ t) => t.replace('<dict>', `<dict><key>${key}</key><${tag}>${v}</${tag}>`);
  const hex = (/** @type {string} */ v) => (/** @type {string} */ t) => t.replace(/<unicode hex="[^"]*"/, `<unicode hex="${v}"`);
  const info = /Light\.ufo\/fontinfo\.plist$/, lib = /Light\.ufo\/lib\.plist$/;
  for (const [file, change, words] of /** @type {[RegExp, (t: string) => string, RegExp][]} */ ([
    [info, (t) => t.replace(/(<key>xHeight<\/key>\s*)<integer>\d+<\/integer>/, '$1<real>1OO</real>'), /^Light: the font info xHeight was 1OO, which is not a number a font can hold, so it was left out\. Set it again$/],
    [info, real('postscriptUnderlinePosition', '12 units', 'integer'), /the font info postscriptUnderlinePosition was 12 units,/],
    [info, real('italicAngle', '1,5'), /italicAngle was 1,5,/],
    [info, real('italicAngle', '1 0'), /italicAngle was 1 0,/],
    [info, real('italicAngle', ''), /italicAngle was empty,/],
    [lib, real('com.example.a', '0x10', 'integer'), /the lib entry com\.example\.a was 0x10,/],
    [lib, real('com.example.a', '<!-- -->1e'), /the lib entry com\.example\.a was 1e,/],
    [lightN, hex('00G1'), /^in Light had a number that cannot be read: a code point was 00G1 and was left out\. Set it again in n$/],
    [lightN, hex('4l'), /a code point was 4l and was left out/],
    [lightN, hex('-41'), /a code point was -41 and was left out/],
    [lightN, hex('110000'), /a code point was 110000 and was left out/],
    [lightN, (t) => t.replace(/<point x="[^"]*"/, '<point x=""'), /the x of point n\d+ was empty and is now 0/],
    [lightN, (t) => t.replace('<outline>', '<outline><component base="o" xScale=" "/>'), /the xScale of component o was {3}and is now 1/],
    [lightN, (t) => t.replace(/<\/dict>\s*<\/lib>/, '<key>com.example.b</key><integer>1OO</integer></dict></lib>'), /the lib entry com\.example\.b was 1OO and was left out/],
  ])) {
    const fs = createMemoryFS(), font = createSampleFont();
    ensureGlyphIds(font);
    await saveProject(fs, font);
    const path = [...fs.files.keys()].find((p) => file.test(p)) ?? '';
    const was = text(fs, path);
    fs.files.set(path, new TextEncoder().encode(change(was)));
    assert.notEqual(text(fs, path), was);
    const { font: opened, report } = await loadProject(fs);
    assert.equal(report.problems.length, 1, `${words}: ${JSON.stringify(report.problems)}`);
    assert.match(report.problems[0].problem, words);
    assert.equal(report.problems[0].altered, true);
    assert.deepEqual(structuredClone(opened), opened, 'plain data, with nothing left of the text');
    assert.ok(!notFinite(opened));
    if (file === lightN && /code point/.test(String(words))) assert.deepEqual(opened.glyphs.n.unicodes, []);
    await saveProject(fs, opened);
    assert.deepEqual((await loadProject(fs)).report.problems, [], String(words));
  }
  // Files the sample has none of, and the format.
  for (const [name, body, words] of /** @type {[string, string, RegExp][]} */ ([
    ['kerning.plist', '<key>n</key><dict><key>o</key><real>1OO</real><key>v</key><integer>-10</integer></dict>', /^Light: the kerning of n and o was 1OO,/],
    ['groups.plist', '<key>odd</key><array><integer>1OO</integer></array>', /^Light: the group odd was 1OO,/],
    ['metainfo.plist', '<key>formatVersion</key><integer>3x</integer>', /^UFO format 3x; Stemma reads UFO 3$/],
  ])) {
    const fs = createMemoryFS(), font = createSampleFont();
    ensureGlyphIds(font);
    await saveProject(fs, font);
    const dir = [...fs.files.keys()].find((p) => info.test(p))?.replace('fontinfo.plist', '');
    fs.files.set(`${dir}${name}`, new TextEncoder().encode(`<plist version="1.0"><dict>${body}</dict></plist>`));
    const { font: opened, report } = await loadProject(fs);
    assert.equal(report.problems.length, 1, JSON.stringify(report.problems));
    assert.match(report.problems[0].problem, words);
    assert.deepEqual(structuredClone(opened), opened);
    if (name === 'kerning.plist') assert.deepEqual(opened.masters[0].kerning, { n: { v: -10 } });
    await saveProject(fs, opened);
    assert.deepEqual((await loadProject(fs)).report.problems, []);
  }
});

test('numbers a plist and a .glif may hold read as before (#872)', () => {
  const read = (/** @type {string} */ xml) => parsePlist(`<plist version="1.0">${xml}</plist>`);
  for (const [t, v] of /** @type {[string, any][]} */ ([
    ['1.5', 1.5], [' \n\t1.5\r\n ', 1.5], ['+1.5', 1.5], ['-.5', -0.5], ['1.5e2', { $real: 150 }], ['15E-1', 1.5], ['1.25e+1', 12.5], ['5.', { $real: 5 }], ['007', { $real: 7 }], ['1<!-- a comment -->.5', 1.5],
  ])) assert.deepEqual(read(`<real>${t}</real>`), v, t);
  for (const [t, v] of /** @type {[string, number][]} */ ([['12', 12], ['\n 12 ', 12], ['+12', 12], ['-12', -12], ['012', 12], ['12.0', 12], ['12.9', 12], ['-12.9', -12]])) assert.equal(read(`<integer>${t}</integer>`), v, t);
  // parseInt read 1 here; the text says 1,000.
  assert.equal(read('<integer>1e3</integer>'), 1000);
  assert.ok(Number.isNaN(read('<real>1OO</real>')), 'a caller that does not ask for the text gets NaN');
  assert.equal(read('<real>1e999</real>'), Infinity);
  for (const [t, cp] of /** @type {[string, number][]} */ ([['0041', 0x41], ['41', 0x41], ['00e9', 0xe9], ['1f600', 0x1f600], ['01F600', 0x1f600], ['10FFFF', 0x10ffff], [' 0041\n', 0x41], ['0x0041', 0x41], ['+41', 0x41], ['0', 0], ['D800', 0xd800]])) {
    assert.deepEqual(readGlif(`<glyph name="a" format="2"><unicode hex="${t}"/></glyph>`, null).unicodes, [cp], t);
  }
});

test('a long run of digits that is no number is read at once (#872)', () => {
  const started = performance.now();
  for (const text of ['1'.repeat(300_000) + 'x', '1'.repeat(300_000) + '.x', '1.' + '1'.repeat(300_000) + 'x', '1e' + '1'.repeat(300_000) + 'x']) assert.ok(Number.isNaN(parsePlist(`<plist version="1.0"><integer>${text}</integer></plist>`)));
  assert.ok(performance.now() - started < 2000, 'the pattern tries every split of the digits'); // the old pattern took over three minutes here
});

test('a designspace lib rewritten with Stemma\'s ids keeps the text of a number it cannot read (#872)', async () => {
  const fs = createMemoryFS(), font = createSampleFont();
  ensureGlyphIds(font);
  font.designspace = { axes: [{ id: 'weight', tag: 'wght', name: 'Weight', minimum: 300, default: 300, maximum: 700, inner: '' }], instances: [], extra: ['<lib><dict><key>com.example.a</key><real>1OO</real><key>com.example.b</key><integer>2&lt;</integer></dict></lib>'] };
  await saveProject(fs, font);
  const written = text(fs, [...fs.files.keys()].find((p) => p.endsWith('.designspace')) ?? '');
  assert.match(written, /com\.stemma\.designspace/);
  assert.match(written, /<real>1OO<\/real>[\s\S]*<integer>2&lt;<\/integer>/);
});

test('a project saved with such a number opens again, says so, and is sound once saved', async () => {
  const fs = createMemoryFS(), font = createSampleFont();
  ensureGlyphIds(font);
  font.glyphs.n.layers['m-light'].paths[0].points[0].x = Infinity;
  await saveProject(fs, font);
  const { font: opened, report } = await loadProject(fs);
  assert.match(report.problems.map((/** @type {any} */ p) => p.problem).join('\n'), /the x of point n\d+ was Infinity and is now 0/);
  await saveProject(fs, opened);
  assert.deepEqual((await loadProject(fs)).report.problems, []);
});

test('a number that cannot be read in the UFO lib, a smart layer or an intermediate layer is said with its place', async () => {
  const open = async (/** @type {RegExp} */ file, /** @type {(t: string) => string} */ change) => {
    const fs = createMemoryFS(), font = createSampleFont(), { n } = font.glyphs, light = n.layers['m-light'];
    ensureGlyphIds(font);
    font.designspace = { axes: [{ id: 'axis1', tag: 'wght', name: 'Weight', minimum: 300, default: 300, maximum: 700, inner: '' }], instances: [], intermediates: [{ id: 'i1', name: '{500}', master: 'm-light', location: { wght: 500 } }] };
    font.glyphs.n = { ...n, axes: [{ name: 'Height', min: 0, max: 100 }], smartLayers: { 'm-light': [{ ...structuredClone(light), smartId: 's1', location: { Height: 0 } }] }, intermediates: { i1: { ...structuredClone(light), masterId: 'm-light' } } };
    await saveProject(fs, font);
    const path = [...fs.files.keys()].find((p) => file.test(p));
    assert.ok(path, `${file}: ${[...fs.files.keys()].join(' ')}`);
    const was = text(fs, path), now = change(was);
    assert.notEqual(now, was);
    fs.files.set(path, new TextEncoder().encode(now));
    const r = await loadProject(fs);
    assert.ok(!notFinite(r.font));
    return r.report.problems.map((/** @type {any} */ p) => p.problem);
  };
  const x = (/** @type {string} */ t) => t.replace(/<point x="[^"]*"/, '<point x="1e999"');
  assert.match((await open(/smart\.1\/n\.glif$/, x)).join('\n'), /^in Light smart layer 1 had a number that cannot be read: the x of point n\d+ was 1e999 and is now 0\. Set it again in n$/m);
  assert.match((await open(/\{500\}[^/]*\/n\.glif$/, x)).join('\n'), /^in Light \{500\} had a number that cannot be read: the x of point n\d+ was 1e999/m);
  assert.deepEqual(await open(/Light\.ufo\/lib\.plist$/, (t) => t.replace('<dict>', '<dict><key>com.example.grid</key><array><integer>5</integer><real>-1e999</real></array>')), ['Light: the lib entry com.example.grid was -1e999, which is not a number a font can hold, so it was left out. Set it again']);
});

/**
 * The sample font (Light and Bold) as somebody else's UFOs, with these texts put in a master's fontinfo.plist, or a key left out (null).
 * @param {Record<'Light' | 'Bold', Record<string, string | null>>} info
 */
async function sourcesWith(info) {
  const fs = createMemoryFS();
  await saveProject(fs, createSampleFont());
  const root = 'StemmaTest.stemma/sources/';
  const tree = new Map([...fs.files].filter(([p]) => p.startsWith(root)).map(([p, d]) => [p.slice(root.length), d]));
  for (const [master, values] of Object.entries(info)) {
    const path = `StemmaTest-${master}.ufo/fontinfo.plist`;
    let t = new TextDecoder().decode(tree.get(path));
    for (const [key, value] of Object.entries(values)) {
      const was = t;
      t = t.replace(new RegExp(`(\\s*<key>${key}</key>)\\s*<(\\w+)>[^<]*</\\2>`), value == null ? '' : `$1${value}`);
      assert.notEqual(t, was, key);
    }
    tree.set(path, new TextEncoder().encode(t));
  }
  return tree;
}
/** @param {any} fs @param {string} master */
const infoOf = (fs, master) => parsePlist(text(fs, `StemmaTest.stemma/sources/StemmaTest-${master}.ufo/fontinfo.plist`));

test('a save leaves a master its own styleName when the designspace names the master otherwise; a rename writes the new name (#872)', async () => {
  const fs = createMemoryFS([...await sourcesWith({ Light: { styleName: '<string>Leicht</string>' }, Bold: {} })]);
  const { font } = await loadProject(fs);
  assert.deepEqual(font.masters.map((m) => m.name), ['Light', 'Bold']);
  await saveProject(fs, font);
  assert.deepEqual(['Light', 'Bold'].map((m) => infoOf(fs, m).styleName), ['Leicht', 'Bold']);

  // The project opened again still has both names; an edit elsewhere in the master leaves them.
  const s = createSession({ font: (await loadProject(fs)).font });
  assert.equal(s.font.masters[0].name, 'Light');
  s.tools.edit([{ op: 'setMaster', args: { master: 'Light', metrics: { xHeight: 481 } } }], { why: 'Lower' });
  await saveProject(fs, s.font);
  assert.deepEqual([infoOf(fs, 'Light').styleName, infoOf(fs, 'Light').xHeight], ['Leicht', 481]);

  s.tools.edit([{ op: 'setMaster', args: { master: 'Light', name: 'Thin' } }], { why: 'Rename' });
  await saveProject(fs, s.font);
  assert.equal(infoOf(fs, 'Light').styleName, 'Thin');
  s.tools.history('undo');
  await saveProject(fs, s.font);
  assert.equal(infoOf(fs, 'Light').styleName, 'Leicht', 'the rename undone');
});

test('masters that differ in units per em are named on opening, the default master\'s value is used, and nothing is scaled (#872)', async () => {
  const fs = createMemoryFS([...await sourcesWith({ Light: {}, Bold: { unitsPerEm: '<integer>2048</integer>' } })]);
  const { font, report } = await loadProject(fs);
  assert.equal(font.defaultMaster, 'm-light');
  assert.equal(font.unitsPerEm, 1000);
  const said = report.problems.filter((p) => p.problem.includes('units per em'));
  assert.deepEqual(said, [{
    problem: 'The masters differ in units per em: 1000 in Light; 2048 in Bold. The font now uses 1000 (Light), and a save writes it in every master. Nothing was scaled: scale a master drawn to another size in its own app, and open the font again',
    fix: 'The next save writes 1000 in every master.', altered: true,
    places: [{ kind: 'units-differ', file: 'StemmaTest-Bold.ufo/fontinfo.plist', at: ['unitsPerEm'], was: '2048', used: 1000, master: 'm-bold' }],
  }]);
  assert.equal(geometry(font), geometry(createSampleFont()));
  await saveProject(fs, font);
  assert.deepEqual(['Light', 'Bold'].map((m) => infoOf(fs, m).unitsPerEm), [1000, 1000]);
  assert.deepEqual((await loadProject(fs)).report.problems, [], 'saved, they agree');

  // The import reads the folder twice, the second time as its own save left it: the line is said all the same.
  const { report: imported } = await createProjectStore(createMemoryFS()).importFiles({ files: [...await sourcesWith({ Light: {}, Bold: { unitsPerEm: '<integer>2048</integer>' } })] });
  assert.equal(imported.problems.filter((p) => p.problem.includes('units per em')).length, 1);
});

test('a master without units per em is no disagreement: the others\' value is used, and a save writes it there (#872)', async () => {
  for (const [light, bold, used] of [[null, '2048', 2048], ['2048', null, 2048], [null, null, 1000]]) {
    const value = (/** @type {string | null} */ v) => ({ unitsPerEm: v && `<integer>${v}</integer>` });
    const fs = createMemoryFS([...await sourcesWith({ Light: value(light), Bold: value(bold) })]);
    const { font, report } = await loadProject(fs);
    assert.equal(font.unitsPerEm, used);
    assert.deepEqual(report.problems, []);
    await saveProject(fs, font);
    assert.deepEqual(['Light', 'Bold'].map((m) => infoOf(fs, m).unitsPerEm), [used, used]);
  }
});

test('when the default master gives no units per em and the others differ, the first that does is used; a long list is cut short (#872)', async () => {
  const s = createSession({ font: createSampleFont() });
  for (const [name, wght] of [['A', 400], ['B', 450], ['C', 500], ['D', 550], ['E', 600]]) s.tools.edit([{ op: 'addMaster', args: { name, location: { wght }, from: 'Light' } }], { why: 'Add' });
  const fs = createMemoryFS();
  await saveProject(fs, s.font);
  const units = { Light: null, Bold: 2048, A: 2048, B: 2048, C: 1000, D: 500, E: 250 };
  for (const [name, v] of Object.entries(units)) {
    const path = `StemmaTest.stemma/sources/StemmaTest-${name}.ufo/fontinfo.plist`;
    await fs.write(path, text(fs, path).replace(/<key>unitsPerEm<\/key>\s*<integer>1000<\/integer>/, v == null ? '' : `<key>unitsPerEm</key><integer>${v}</integer>`));
  }
  const { font, report } = await loadProject(fs);
  assert.equal(font.defaultMaster, 'm-light');
  assert.equal(font.unitsPerEm, 2048);
  assert.match(report.problems[0].problem, /: 2048 in Bold, A and 1 more; 1000 in C; 500 in D; and 1 more\. The font now uses 2048 \(Bold\),/);
});

test('the default master\'s units per em are used wherever the designspace lists it (#872)', async () => {
  const tree = await sourcesWith({ Light: {}, Bold: { unitsPerEm: '<integer>2048</integer>' } });
  const ds = new TextDecoder().decode(tree.get('StemmaTest.designspace'));
  const [light, bold] = /** @type {string[]} */ (ds.match(/<source [\s\S]*?<\/source>/g));
  tree.set('StemmaTest.designspace', new TextEncoder().encode(ds.replace(light, '@').replace(bold, light).replace('@', bold)));
  const { font, report } = await loadProject(createMemoryFS([...tree]));
  assert.deepEqual([font.masters.map((m) => m.name), font.defaultMaster, font.unitsPerEm], [['Bold', 'Light'], 'm-light', 1000]);
  assert.match(report.problems[0].problem, /: 1000 in Light; 2048 in Bold\. The font now uses 1000 \(Light\),/);
});

test('units per em that are no number above zero count as none, and the open says what was there (#872)', async () => {
  const bad = [
    ['<string>1000</string>', 'the text "1000"'], ['<string></string>', 'an empty text'], ['<true/>', 'true'], ['<array><integer>1000</integer></array>', 'a list'],
    ['<dict><key>a</key><integer>1</integer></dict>', 'a dictionary'], ['<date>2026-12-22T00:00:00Z</date>', 'a date'], ['<data>AAAA</data>', 'data'],
    ['<integer>1OO</integer>', '1OO'], ['<real>1e999</real>', '1e999'], ['<integer></integer>', 'empty'], ['<integer>0</integer>', '0'], ['<real>0</real>', '0'], ['<integer>-1000</integer>', '-1000'],
  ];
  const line = (/** @type {string} */ master, /** @type {string} */ said, /** @type {string} */ now) => `${master}: the font info unitsPerEm was ${said}, which is not a number a font can hold, so it was left out. ${now}, and a save writes it here. To use another, set it in the file and open the font again`;
  const units = '<integer>2048</integer>';
  for (const [xml, said] of bad) {
    // In the default master, in the other one, and in both.
    for (const [light, bold, used, lines] of /** @type {[string, string, number, string[]][]} */ ([
      [xml, units, 2048, [line('Light', said, 'The font now uses 2048 (Bold)')]],
      [units, xml, 2048, [line('Bold', said, 'The font now uses 2048 (Light)')]],
      [xml, xml, 1000, ['Light', 'Bold'].map((m) => line(m, said, 'No master has one that can be used, so the font now uses 1000'))],
    ])) {
      const fs = createMemoryFS([...await sourcesWith({ Light: { unitsPerEm: light }, Bold: { unitsPerEm: bold } })]);
      const { font, report } = await loadProject(fs);
      assert.equal(font.unitsPerEm, used, xml);
      assert.deepEqual(report.problems.map((p) => p.problem), lines);
      for (const p of report.problems) assert.deepEqual([p.fix, p.altered], [`The next save writes ${used} in the file.`, true]);
      await saveProject(fs, font);
      assert.deepEqual(['Light', 'Bold'].map((m) => infoOf(fs, m).unitsPerEm), [used, used], 'the fix is true');
      assert.deepEqual((await loadProject(fs)).report.problems, []);
    }
  }
});

test('a fraction is a sound units per em, and is saved as it was (#872)', async () => {
  const value = { unitsPerEm: '<real>1000.5</real>' };
  const fs = createMemoryFS([...await sourcesWith({ Light: value, Bold: value })]);
  const { font, report } = await loadProject(fs);
  assert.deepEqual([font.unitsPerEm, report.problems], [1000.5, []]);
  await saveProject(fs, font);
  assert.deepEqual(['Light', 'Bold'].map((m) => infoOf(fs, m).unitsPerEm), [1000.5, 1000.5]);
});

test('two masters of one name are told apart by their UFOs when their units per em differ (#872)', async () => {
  const tree = await sourcesWith({ Light: {}, Bold: { unitsPerEm: '<integer>2048</integer>' } });
  tree.set('StemmaTest.designspace', new TextEncoder().encode(new TextDecoder().decode(tree.get('StemmaTest.designspace')).replace('stylename="Bold"', 'stylename="Light"')));
  const { report } = await loadProject(createMemoryFS([...tree]));
  assert.match(report.problems[0].problem, /: 1000 in StemmaTest-Light\.ufo; 2048 in StemmaTest-Bold\.ufo\. The font now uses 1000 \(StemmaTest-Light\.ufo\),/);
});
