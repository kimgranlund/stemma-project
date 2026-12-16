// Scenes (src/core/scenes.js), text to glyphs (src/core/text.js) and the
// "scene" command, against a real session: no DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { SCENES, sceneById, lineEntries, masterEntries, entryAt, sceneBox, tableRows, readScenes, writeScenes, MASTER_GAP } from '../src/core/scenes.js';
import { textToGlyphs, namesForText, textForNames, copyNamesText, COPY_NAME_FORMATS } from '../src/core/text.js';
import { wrapRuns } from '../src/ui/sceneViews.js';

const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });
const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };

test('six scenes, three of them on the editing stage', () => {
  assert.deepEqual(SCENES.map((s) => s.label), ['Letter', 'Line', 'Masters', 'Proof', 'Grid', 'Table']);
  assert.deepEqual(SCENES.filter((s) => s.canvas).map((s) => s.id), ['letter', 'line', 'masters']);
  assert.equal(sceneById('Proof').id, 'proof');
  assert.equal(sceneById('nope'), null);
});

test('text maps to glyphs by code point, /name spells a glyph by name, and what the font lacks is kept as missing', () => {
  const font = createSampleFont();
  assert.deepEqual(textToGlyphs(font, 'no v'), [{ glyph: 'n' }, { glyph: 'o' }, { space: true }, { glyph: 'v' }]);
  assert.deepEqual(textToGlyphs(font, '/n/o x'), [{ glyph: 'n' }, { glyph: 'o' }, { missing: 'x' }]);
  assert.deepEqual(textToGlyphs(font, '/nope'), [{ missing: '/nope' }]);
  assert.deepEqual(textToGlyphs(font, 'n\no'), [{ glyph: 'n' }, { newline: true }, { glyph: 'o' }]);
  assert.deepEqual(namesForText(font, 'nonvon'), ['n', 'o', 'n', 'v', 'o', 'n']);
  assert.equal(textForNames(font, ['n', 'o', 'v']), 'nov');
});

test('a /name the font lacks is missing even when it names a property every object inherits', () => {
  const font = createSampleFont();
  assert.deepEqual(textToGlyphs(font, '/o/constructor/toString/__proto__'), [{ glyph: 'o' }, { missing: '/constructor' }, { missing: '/toString' }, { missing: '/__proto__' }]);
  assert.deepEqual(namesForText(font, '/constructor/hasOwnProperty'), []);
});

test('the Line scene lays the line out by advance width around the occurrence being edited', () => {
  const font = createSampleFont();
  const m = font.masters[0].id;
  const w = (n) => font.glyphs[n].layers[m].width;
  const names = ['n', 'o', 'n', 'v'];
  const at2 = lineEntries(font, names, 2, m);
  assert.deepEqual(at2.map((e) => [e.name, e.index, e.offset]), [['o', 1, -w('o')], ['n', 0, -w('o') - w('n')], ['v', 3, w('n')]]);
  // A click inside the o's advance box picks it; one above the ascender picks nothing.
  const metrics = font.masters[0].metrics;
  assert.equal(entryAt(at2, { x: -w('o') / 2, y: 300 }, metrics).name, 'o');
  assert.equal(entryAt(at2, { x: -w('o') / 2, y: 5000 }, metrics), null);
  assert.equal(entryAt(at2, { x: w('n') / 2 - 1000, y: 300 }, metrics)?.name ?? null, w('n') / 2 - 1000 < -w('o') ? 'n' : 'o');
  const box = sceneBox(at2, w('n'), metrics);
  assert.equal(box.xMin, -w('o') - w('n'));
  assert.equal(box.xMax, w('n') + w('v'));
});

test('the Masters scene puts every other master beside the current one, in master order', () => {
  const font = createSampleFont();
  const [light, bold] = font.masters;
  const fromLight = masterEntries(font, 'n', light.id);
  assert.deepEqual(fromLight.map((e) => [e.name, e.offset]), [[bold.name, font.glyphs.n.layers[light.id].width + MASTER_GAP]]);
  const fromBold = masterEntries(font, 'n', bold.id);
  assert.deepEqual(fromBold.map((e) => [e.name, e.offset]), [[light.name, -(font.glyphs.n.layers[light.id].width + MASTER_GAP)]]);
});

test('the Table scene has a row per glyph with widths, nodes and compatibility per master', () => {
  const rows = tableRows(createSampleFont());
  assert.deepEqual(rows.map((r) => r.name), ['n', 'o', 'v']);
  const n = rows[0];
  assert.deepEqual(n.unicodes, ['U+006E']);
  assert.equal(n.widths.length, 2);
  assert.equal(n.compatible, true);
  assert.equal(n.nodes[0], n.nodes[1]);
});

test('the saved scene is checked: an unknown scene falls back to Letter', () => {
  const st = memory();
  assert.deepEqual(readScenes(st), { scene: 'letter', proofText: null, lineText: null, split: null, focus: 'main', proofFeatures: { calt: true } });
  writeScenes(st, { scene: 'proof', proofText: 'nonvon', lineText: 'von', split: 'grid', focus: 'split', proofFeatures: { calt: false } });
  assert.deepEqual(readScenes(st), { scene: 'proof', proofText: 'nonvon', lineText: 'von', split: 'grid', focus: 'split', proofFeatures: { calt: false } });
  st.setItem('stemma.scenes.v1', JSON.stringify({ scene: 'line', split: 'masters', focus: 'split' }));
  assert.deepEqual([readScenes(st).split, readScenes(st).focus], ['masters', 'split'], 'an editing scene can be the split half: a second editing canvas');
  st.setItem('stemma.scenes.v1', JSON.stringify({ scene: 'line', split: 'console', focus: 'split' }));
  assert.deepEqual([readScenes(st).split, readScenes(st).focus], [null, 'main'], 'an unknown split is none');
  st.setItem('stemma.scenes.v1', JSON.stringify({ scene: 'console' }));
  assert.equal(readScenes(st).scene, 'letter');
  st.setItem('stemma.scenes.v1', '{not json');
  assert.equal(readScenes(st).scene, 'letter');
});

test('the scene command switches scenes, sets the text line and the proof text, and refuses what it cannot do', async () => {
  const session = fresh();
  assert.equal((await runCommand(session, 'scene')).scene, 'letter');
  const r = await runCommand(session, 'scene line vno');
  assert.equal(r.scene, 'line');
  assert.deepEqual(r.inView, ['v', 'n', 'o']);
  await runCommand(session, 'scene line ov');
  assert.equal(session.state.glyph, 'o', 'a line without the glyph in view edits its first glyph');
  const p = await runCommand(session, 'scene proof "nonvon von"');
  assert.equal(p.proofText, 'nonvon von');
  await runCommand(session, 'scene Masters');
  assert.equal(session.state.scene, 'masters');
  await assert.rejects(() => runCommand(session, 'scene console'), /Unknown scene "console"/);
  await assert.rejects(() => runCommand(session, 'scene grid abc'), /takes no text/);
  await assert.rejects(() => runCommand(session, 'scene line xyz'), /no glyph in this font/);
});

test('a proof wraps at spaces, and breaks a word only when it is wider than the line', () => {
  const runs = textToGlyphs(createSampleFont(), 'nn oo vv');
  const lines = wrapRuns(runs, (r) => (r.space ? 1 : 2), 9);
  assert.deepEqual(lines.map((l) => l.map((r) => r.glyph ?? '_').join('')), ['nn_oo', 'vv']);
  const long = wrapRuns(textToGlyphs(createSampleFont(), 'nnnnnn'), () => 2, 5);
  assert.deepEqual(long.map((l) => l.length), [2, 2, 2]);
});

test('split: the split half shows any scene, and the scene buttons change the focused half', async () => {
  const session = fresh();
  await runCommand(session, 'scene split proof');
  assert.deepEqual([session.state.scene, session.state.split, session.state.focus], ['letter', 'proof', 'main']);
  await runCommand(session, 'scene line');
  assert.equal(session.state.scene, 'line', 'with the main half focused, a scene changes the main half');
  await runCommand(session, 'scene focus split');
  await runCommand(session, 'scene table');
  assert.deepEqual([session.state.scene, session.state.split], ['line', 'table'], 'with the split half focused, a scene changes the split half');
  await runCommand(session, 'scene masters');
  assert.deepEqual([session.state.scene, session.state.split], ['line', 'masters'], 'an editing scene can show in the split half too');
  assert.throws(() => session.canvas.setSplit('console'), /not "console"; as in "scene split masters"/);
  await runCommand(session, 'scene split off');
  assert.deepEqual([session.state.split, session.state.focus], [null, 'main']);
  await assert.rejects(() => runCommand(session, 'scene focus split'), /there is no split/);
  await assert.rejects(() => runCommand(session, 'scene split'), /give a scene \(letter, line, masters, proof, grid or table\) or off/);
});

// ---------------------------------------------------------------- occurrences (#63)
import { lineOccurrence } from '../src/core/text.js';

test('occurrence: index 1 and 3 of "vovo" stay apart through a master switch and a replay, and the agent sees the same one', async () => {
  const s = createSession({ font: createSampleFont() });
  const rev = s.font.rev, undo = s.state.undoStack.length;
  let r = await runCommand(s, 'scene line "vovo" --at 3');
  assert.deepEqual([r.occurrence.index, r.occurrence.glyph, r.occurrence.nth, r.occurrence.of], [3, 'o', 2, 2]);
  s.canvas.setMaster('m-bold');
  assert.equal(s.occurrence().index, 3, 'a master switch keeps the occurrence');
  assert.deepEqual(s.tools.context().occurrence, s.occurrence(), 'the agent reports the occurrence the canvas edits');
  s.canvas.setOccurrence(1);
  assert.equal(s.occurrence().index, 1, 'same glyph, other occurrence');
  assert.equal(s.font.rev, rev); assert.equal(s.state.undoStack.length, undo, 'viewing leaves history clean');
  // Replay: the same commands on a fresh session land on the same occurrence.
  const t = createSession({ font: createSampleFont() });
  await runCommand(t, 'scene line "vovo" --at 3');
  await runCommand(t, 'scene line --at 1');
  assert.equal(t.occurrence().index, 1);
  s.canvas.setGlyph('n');
  assert.equal(s.occurrence().index, s.glyphsInView().indexOf('n'), 'choosing a glyph goes back to its first occurrence');
  assert.deepEqual([s.occurrence().left, s.occurrence().right, s.occurrence().appended], [null, null, true], 'a glyph shown after the line is no pair');
  // --at is checked before anything changes, and is read only outside the text's quotes.
  await assert.rejects(runCommand(s, 'scene line "nn" --at 9'), /No occurrence 9: "nn" spells 2 glyphs/);
  assert.deepEqual(s.state.line, ['v', 'o', 'v', 'o'], 'a refused --at leaves the line as it was');
  await assert.rejects(runCommand(s, 'scene line "vovo" --at'), /--at takes an occurrence counted from 0/);
  r = await runCommand(s, 'scene line "vo --at o"');
  assert.equal(s.state.lineText, 'vo --at o');
  r = await runCommand(s, 'scene Line "vovo" --at 1');
  assert.equal(r.occurrence.index, 1, 'the scene name is read in any case');
  await assert.rejects(runCommand(s, 'scene line --at 40'), /No occurrence 40: the line has/);
  await assert.rejects(runCommand(s, 'scene proof "no" --at 1'), /--at picks an occurrence in the line/);
});

test('occurrence: a space, a line break or a missing character is a boundary, never a pair, and /name keeps its span', () => {
  const font = createSampleFont();
  const text = 'no K/v\nn';
  const names = namesForText(font, text);
  assert.deepEqual(names, ['n', 'o', 'v', 'n']);
  const at = (i) => lineOccurrence(font, names, text, i);
  assert.deepEqual([at(1).left, at(1).right], ['n', null], 'a space after o');
  assert.deepEqual([at(2).left, at(2).right, at(2).span], [null, null, [4, 6]], 'K is missing before /v, and a line break follows it');
  assert.deepEqual([at(0).left, at(1).left], [null, 'n']);
  assert.equal(lineOccurrence(font, names, null, 2).left, 'o', 'without the text, neighbours are the adjacent names');
  assert.equal(at(9), null);
  const astral = 'o\u{1D400}v';
  const occ = lineOccurrence(font, namesForText(font, astral), astral, 1);
  assert.deepEqual([occ.glyph, occ.left, occ.span], ['v', null, [3, 4]], 'a supplementary character the font lacks keeps its two-unit span and breaks the pair');
});

test('copy glyph names: the six formats of Glyphs\' Copy Glyph Names, and slashed text reads back as the same glyphs', () => {
  const font = createSampleFont();
  font.glyphs['n.sc'] = { ...font.glyphs.n, name: 'n.sc', unicodes: [] };
  const names = ['n', 'o', 'v', 'n.sc'];
  const as = (f) => copyNamesText(font, names, f);
  assert.deepEqual(COPY_NAME_FORMATS.map(([k]) => k), ['space', 'lines', 'comma', 'slash', 'python', 'unicode']);
  assert.equal(as('space').text, 'n o v n.sc');
  assert.equal(as('lines').text, 'n\no\nv\nn.sc');
  assert.equal(as('comma').text, 'n, o, v, n.sc, ', 'a comma and a space after each name, the last too');
  assert.equal(as('slash').text, '/n/o/v/n.sc');
  assert.deepEqual(textToGlyphs(font, as('slash').text).map((e) => e.glyph), names, 'slashed names paste into a Line or Proof text');
  assert.equal(as('python').text, '"n",\n"o",\n"v",\n"n.sc",', 'each name in double quotes, followed by a comma, one per line');
  assert.deepEqual(as('unicode'), { text: '006E\n006F\n0076\n- # n.sc', left: 1 }, 'n.sc has no value: written as "- # n.sc" and counted');
  const odd = 'a"b\\c';
  assert.equal(copyNamesText({ glyphs: { [odd]: {} } }, [odd], 'python').text, '"a\\"b\\\\c",', 'a double quote and a backslash are escaped');
  const many = { glyphs: { langle: { unicodes: [0x27e8, 0x3008] }, bold: { unicodes: [0x1d400] }, tab: { unicodes: [0x9] } } };
  assert.deepEqual(copyNamesText(many, ['langle', 'bold', 'tab'], 'unicode'), { text: '27E8, 3008\n1D400\n0009', left: 0 },
    'several values on one line joined by ", "; a value above FFFF in full; at least four digits');
  assert.equal(copyNamesText(font, ['n', 'gone'], 'space').text, 'n', 'a name not in the font is left out');
  assert.throws(() => copyNamesText(font, names, 'xml'), /the formats are space, lines, comma, slash, python, unicode/);
});
