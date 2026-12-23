// What stands in for a number of a designspace that is none, and what is kept (src/store/designspaceNumbers.js, #917).
// The places of the lines are in test/problemPlaces.test.js, and what a save then does in test/savedAsRead.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { readSources, writeSources } from '../src/store/ufo.js';
import { createSession } from '../src/agent/session.js';
import { compileVariable } from '../src/export/variable.js';

/** The sample font read from its files, with its designspace changed, and the designspace a save would write. @param {(text: string) => string} change */
function reread(change) {
  const { files, designspace } = writeSources(createSampleFont(), 'S');
  const before = files.get(designspace), after = change(before);
  assert.notEqual(after, before);
  files.set(designspace, after);
  const { font, report } = readSources(files, designspace);
  return { font, problems: report.problems, said: report.problems.map((p) => p.problem), saved: writeSources(font, 'S').files.get(designspace) };
}
/** @param {any} font */
const limits = ({ designspace: { axes: [a] } }) => [a.minimum, a.default, a.maximum];

/** Light, Medium and Bold, with an id and axes on n, which only the default master's file holds. */
const FAMILY = (() => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.tools.edit([{ op: 'addMaster', args: { name: 'Medium', location: { wght: 500 }, copy: 'interpolate' } }, { op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 400 } } }], { why: 'Test' });
  const font = structuredClone(s.font);
  Object.assign(font.glyphs.n, { id: 'gN', axes: [{ name: 'Fat', min: 0, max: 100 }] });
  return font;
})();
const NAMES = /** @type {Record<string, string>} */ ({ L: 'Light', M: 'Medium', B: 'Bold' });
/** The family's files with its sources listed in an order (LMB) and its designspace changed. @param {string} order @param {(text: string) => string} change */
function family(order, change) {
  const { files, designspace } = writeSources(FAMILY, 'S');
  const text = files.get(designspace), all = text.match(/ *<source [^]*?<\/source>\n/g);
  const listed = [...order].map((k) => all.find((/** @type {string} */ x) => x.includes(`stylename="${NAMES[k]}"`)));
  const sorted = text.replace(all.slice(0, 3).join(''), listed.join('')), after = change(sorted);
  assert.notEqual(after, sorted);
  files.set(designspace, after);
  return { files, designspace };
}
/** @param {string} name @param {string} dimension what stands for a master's */
const place = (name, dimension) => (/** @type {string} */ t) => t.replace(new RegExp(`(stylename="${name}">\\s*<location>\\s*)<dimension [^>]*/>`), `$1${dimension}`);
const at = (/** @type {string} */ v) => `<dimension name="Weight" xvalue="${v}"/>`;
const MAP = '<map input="100" output="300"/><map input="400" output="500"/><map input="900" output="700"/>';
const axis = (/** @type {string} */ attrs, inner = '') => (/** @type {string} */ t) => t.replace(/<axis [^>]*\/>/, `<axis tag="wght" name="Weight" ${attrs}>${inner}</axis>`);
const FULL = 'minimum="100" maximum="900" default="100"';

test('open, save, open, save: the default master, the glyphs\' ids and their axes stay, whatever number is none', () => {
  // The default master of each is the one main gave before #917, also after its own saves (compared on 23 December 2026).
  /** @type {[string, string, (text: string) => string][]} */
  const rows = [
    ...['7OO', '', 'NaN', '1e999'].flatMap((v) => /** @type {[string, string, any][]} */ ([
      ['BML', 'm-light', place('Bold', at(v))], ['MBL', 'm-light', place('Medium', at(v))], ['LMB', 'm-light', place('Light', at(v))], ['BML', 'm-bold', place('Light', at(v))],
    ])),
    ['BML', 'm-light', place('Bold', '<dimension name="Weight"/>')],
    ['BML', 'm-light', place('Bold', `${at('650')}${at('7OO')}`)],
    ['BML', 'm-bold', (t) => axis(FULL, MAP)(place('Light', at('3OO'))(t))], // with a map the default stays 300, where Light is put
    ['MLB', 'Medium', (t) => t.replace('default="300"', 'default="5OO"')],
    ['LMB', 'm-light', (t) => t.replace(' default="300"', '')],
    ['MLB', 'Medium', axis('minimum="100" maximum="900" default="4OO"', MAP.replace('"700"', '"800"'))],
    ['LMB', 'm-bold', axis('minimum="100" maximum="900" default="1OO"', MAP)], // past the last point is that point, so the master there
    ...['1OO', '4OO', '9OO'].map((v) => /** @type {[string, string, any]} */ (['LMB', 'm-light', axis(FULL, MAP.replace(v.replace(/O/g, '0'), v))])),
    ['LMB', 'm-light', (t) => t.replace('maximum="700"', 'maximum="7OO"')],
    ['LMB', 'm-light', (t) => t.replace('xvalue="400"', 'xvalue="4OO"')],
  ];
  for (const [k, [order, want, change]] of rows.entries()) {
    let { files, designspace } = family(order, change);
    const has = want === 'm-light' ? ['gN', 1] : [undefined, undefined];
    for (const round of [1, 2, 3, 4]) {
      const { font } = readSources(files, designspace);
      assert.deepEqual([font.defaultMaster, font.glyphs.n.id, font.glyphs.n.axes?.length], [want, ...has], `row ${k + 1}, open ${round}`);
      ({ files, designspace } = writeSources(font, 'S'));
    }
  }
});

test('a save names the default master only where its place does not tell', () => {
  const saved = (/** @type {{ files: any, designspace: string }} */ { files, designspace }) => writeSources(readSources(files, designspace).font, 'S').files.get(designspace);
  assert.match(saved(family('BML', place('Bold', at('7OO')))), /<key>defaultMaster<\/key>\s*<string>m-light<\/string>/);
  assert.doesNotMatch(saved(family('LMB', place('Bold', at('7OO')))), /defaultMaster/, 'the first there is it');
  // Mended, it is named no more.
  const { files, designspace } = family('BML', place('Bold', at('7OO')));
  const font = readSources(files, designspace).font;
  const once = readSources(writeSources(font, 'S').files, 'S/' + designspace.split('/').pop()).font;
  once.masters.find((/** @type {any} */ m) => m.id === 'm-bold').location.wght = 700;
  assert.doesNotMatch(writeSources(once, 'S').files.get(designspace), /defaultMaster/);
});

test('each line says a step that works, and the file is it while another fault is there', () => {
  const said = (/** @type {(text: string) => string} */ change) => { const { files, designspace } = family('LMB', change); return readSources(files, designspace).report.problems.map((p) => p.problem.replace(/, which is not a number a font can hold/, '')); };
  const FILE = 'Set it in the file and open the font again';
  assert.deepEqual(said(place('Bold', at('7OO'))), ['Bold: its place on Weight was 7OO, and is now 300. Set it again in the Masters pane']);
  assert.deepEqual(said((t) => place('Bold', at('7OO'))(place('Medium', at('5OO'))(t))), [`Medium: its place on Weight was 5OO, and is now 300. ${FILE}`, `Bold: its place on Weight was 7OO, and is now 300. ${FILE}`]);
  assert.deepEqual(said((t) => t.replace('xvalue="400"', 'xvalue="4OO"')), ['the layer {400} of StemmaTest-Light.ufo: its place on Weight was 4OO, and is now 300. Set it again in the Masters pane']);
  assert.deepEqual(said((t) => t.replace('default="300"', 'default="3OO"')), ['the Weight axis: its default was 3OO, and is now 300, the place of Light, the default master. It follows the default master, which the Masters pane sets']);
  assert.deepEqual(said(axis(FULL, MAP.replace('900', '9OO'))), ['the Weight axis: the input of pair 3 of its map was 9OO, so no variable font can be exported. Set the map again in the Masters pane']);
  assert.deepEqual(said((t) => axis(FULL, MAP.replace('900', '9OO'))(place('Bold', at('7OO'))(t))).map((x) => x.endsWith(FILE)), [true, true]);
  // A repeated dimension: the last is used, and each that is no number is said.
  assert.deepEqual(said(place('Bold', at('7OO') + at('650'))), [`Bold: its place on Weight was 7OO, so the last one the file has for that axis is used. ${FILE}`]);
  // By the axis's tag, as a dimension is read too.
  assert.deepEqual(said(place('Bold', at('7OO').replace('Weight', 'wght'))), ['Bold: its place on wght was 7OO, and is now 300. Set it again in the Masters pane']);
  const none = family('LMB', place('Bold', '<dimension name="Weight"/>'));
  assert.deepEqual(readSources(none.files, none.designspace).report.problems[0].places?.[0].at.slice(-2), ['dimension', 'xvalue']);
  assert.deepEqual(said(place('Bold', '<dimension name="Weight"/>')), ['Bold: its place on Weight was missing and is now 300. Set it again in the Masters pane']);
});

test('a pair of a map that is no number stays in the file, and no variable font is built without it', async () => {
  for (const map of [...['100', '400', '900', '"300"', '"500"', '"700"'].map((v) => MAP.replace(v, v.replace(/00/, 'OO'))), MAP.replace(/output="/g, 'output="x')]) {
    let { files, designspace } = family('LMB', (t) => axis(FULL, map)(place('Bold', '')(t)));
    for (const round of [1, 2]) {
      const { font, report } = readSources(files, designspace);
      assert.ok(report.problems.length && report.problems.every((p) => !p.altered), `said at open ${round}`);
      await assert.rejects(compileVariable(font), map);
      // A place the file does not give is the default by the pairs that are left.
      assert.ok(font.masters.every((/** @type {any} */ m) => Number.isFinite(m.location.wght)), map);
      ({ files, designspace } = writeSources(font, 'S'));
      assert.ok(files.get(designspace).includes(`minimum="100" maximum="900" default="100">${map}</axis>`), map);
    }
  }
});

test('an axis goes as far as its map, or its masters and other limits, and its default is the default master\'s place', () => {
  assert.deepEqual(limits(reread(axis('minimum="NaN" maximum="nan" default="250"')).font), [250, 250, 700]);
  const mapped = axis('minimum="x" maximum="" default="1OO"', '<map input="100" output="300"/><map input="900" output="700"/>');
  assert.deepEqual(limits(reread(mapped).font), [100, 900, 900]);
  // A layer's place does not stretch it.
  const { files, designspace } = family('LMB', (t) => t.replace('xvalue="400"', 'xvalue="900"').replace('maximum="700"', 'maximum="7OO"'));
  assert.deepEqual(limits(readSources(files, designspace).font), [300, 300, 700]);
  // A limit the file does not have changes nothing in it, so it is not counted as changed.
  assert.deepEqual(reread(axis('maximum="7OO" default="300"')).problems.map((p) => [p.problem.split('. ')[0], p.altered]), [
    ['the Weight axis: its minimum was missing and is now 300', undefined],
    ['the Weight axis: its maximum was 7OO, which is not a number a font can hold, and is now 700', true],
  ]);
  // A list of values keeps the good ones, and is not said to have no minimum.
  const listed = reread(axis('values="300 5OO 700" default="300"'));
  assert.deepEqual([listed.font.designspace.axes[0].values, listed.said], [[300, 700], ['the Weight axis: its list of values was 300 5OO 700, which is not a number a font can hold, so 5OO was left out. Set it in the file and open the font again']]);
  const none = reread(axis('values="x" default="300"'));
  assert.deepEqual([none.font.designspace.axes[0].values, none.said.length], [[300], 1]);
  // A number too large for the writer, which multiplies by a million, would be written as Infinity.
  assert.doesNotMatch(reread(axis('minimum="300" maximum="1e305" default="300"')).saved, /Infinity/);
});

test('an instance\'s place and a rule\'s limit are said and stay as the file has them', async () => {
  const instance = '<instance name="Wide" stylename="Wide"><location><dimension name="Weight" uservalue="wide"/></location></instance>';
  const rules = '<rules><rule name="R"><condition name="Weight" maximum="7OO"/><sub name="n" with="o"/></rule></rules>';
  const { problems, said, saved } = reread((t) => t.replace('</designspace>', `${rules}<instances>${instance}</instances></designspace>`));
  assert.ok(saved.includes(instance) && saved.includes(rules));
  assert.deepEqual(said, [
    'the rule R: the maximum of its condition on Weight was 7OO, which is not a number a font can hold, so no variable font can be exported. Set it in the file and open the font again',
    'the instance Wide: its place on Weight was wide, which is not a number a font can hold, so the instance has no place. Set it in the file and open the font again, or set it with edit setInstance',
  ]);
  assert.ok(problems.every((p) => !p.altered), 'neither is a change to the file');
  for (const limit of ['maximum="7OO"', 'minimum="5OO"', 'maximum=""', 'minimum=""']) {
    await assert.rejects(compileVariable(reread((t) => t.replace('</designspace>', `${rules.replace('maximum="7OO"', limit)}</designspace>`)).font), /^Error: export variable: the rule R has a limit that is not a number/, limit);
  }
  // A dimension with no value gives no place, as before.
  assert.deepEqual(reread((t) => t.replace('</designspace>', `<instances>${instance.replace(' uservalue="wide"', '')}</instances></designspace>`)).said, []);
  // An infinite limit is open on that side, as one that is left out.
  assert.deepEqual(reread((t) => t.replace('</designspace>', `${rules.replace('7OO', 'Infinity')}</designspace>`)).said, []);
  // Empty text and a number no file can hold are no place either, as the line says.
  for (const v of ['', '1e305']) assert.ok(Number.isNaN(reread((t) => t.replace('</designspace>', `<instances>${instance.replace('wide', v)}</instances></designspace>`)).font.designspace.instances[0].location.wght.user), v);
});

test('an instance that follows a master, or that Stemma does not read, is not said to have no place', () => {
  const at = (/** @type {string} */ dimension) => `<instance name="A" stylename="A"><location><dimension name="Weight" ${dimension}/></location></instance>`;
  const lib = '<lib><dict><key>com.stemma.designspace</key><dict><key>links</key><dict><key>inst1</key><string>m-bold</string></dict></dict></dict></lib>';
  const said = (/** @type {string} */ xml) => reread((t) => t.replace('</designspace>', `${xml}</designspace>`)).said.length;
  assert.equal(said(`<instances>${at('xvalue="NaN"')}</instances>`), 1);
  assert.equal(said(`<instances>${at('xvalue="NaN"')}</instances>${lib}`), 0);
  assert.equal(said(`<instances>${at('xvalue="NaN" yvalue="3"')}</instances>`), 0);
});

test('a master with no place leaves the range of its axis as it is, saved and opened again', () => {
  for (const lost of [NaN, Infinity, -Infinity]) {
    const font = structuredClone(FAMILY);
    Object.assign(font.designspace.axes[0], { minimum: 200, maximum: 900 });
    const [light, bold] = ['m-light', 'm-bold'].map((id) => font.masters.find((/** @type {any} */ m) => m.id === id));
    bold.location.wght = lost;
    const back = () => { const { files, designspace } = writeSources(font, 'S'); return { ...readSources(files, designspace), text: files.get(designspace) }; };
    const { font: read, report } = back();
    assert.deepEqual(limits(read), [200, 300, 900], `Bold at ${lost}`);
    assert.deepEqual(report.problems.map((p) => p.places?.[0].was), [String(lost)], 'only its place is said');
    // Also when it is the default master's: the default stays.
    Object.assign(light.location, { wght: lost });
    bold.location.wght = 700;
    assert.match(back().text, /minimum="200" maximum="900" default="300"/);
  }
});

test('an instance with no place keeps its text through an edit and a copy as JSON', () => {
  for (const [key, v] of [['uservalue', 'wide'], ['xvalue', '1e999'], ['uservalue', '']]) {
    const dimension = `<dimension name="Weight" ${key}="${v}"/>`;
    const { font } = reread((t) => t.replace('</designspace>', `<instances><instance name="A" stylename="A"><location>${dimension}</location></instance></instances></designspace>`));
    const [{ src, ...edited }] = font.designspace.instances; // an edit drops the element as read (dropSource)
    assert.ok(src.includes(dimension));
    const copy = { ...font, designspace: { ...font.designspace, instances: [JSON.parse(JSON.stringify({ ...edited, styleName: 'B' }))] } };
    const saved = writeSources(copy, 'S').files.get('S/' + font.designspace.file);
    assert.match(saved, /stylename="B"/);
    assert.ok(saved.includes(dimension), saved.match(/<instance [^]*<\/instance>/)?.[0]);
  }
});
