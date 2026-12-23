// What stands in for a number of a designspace that is none, and what is kept (src/store/designspaceNumbers.js, #917).
// The places of the lines are in test/problemPlaces.test.js, and what a save then does in test/savedAsRead.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { readSources, writeSources } from '../src/store/ufo.js';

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

test('a place that is no number is not taken for the default master\'s, wherever it is listed', () => {
  // Light's own source gets the default's place too, but is listed after Bold: Bold first, with no place.
  const swap = (/** @type {string} */ t) => { const [light, bold] = t.match(/ *<source [^]*?<\/source>\n/g) ?? []; return t.replace(light + bold, bold.replace('700', 'NaN') + light); };
  const { font, said, saved } = reread(swap);
  assert.equal(font.defaultMaster, 'm-light');
  assert.deepEqual(font.masters.map((/** @type {any} */ m) => m.location.wght), [300, 300]);
  assert.deepEqual(said, ['Bold: its place on Weight was NaN, which is not a number a font can hold, and is now 300. Set it again in the Masters pane']);
  assert.doesNotMatch(saved, /NaN/);
  // With no other master there, it is the default master, also when it is not the first.
  const lightLost = (/** @type {string} */ t) => { const [light, bold] = t.match(/ *<source [^]*?<\/source>\n/g) ?? []; return t.replace(light + bold, bold + light.replace('300', 'NaN')); };
  assert.equal(reread(lightLost).font.defaultMaster, 'm-light');
});

test('an axis goes as far as its map, or its masters and other limits, and its default is its start', () => {
  const axis = (/** @type {string} */ attrs, inner = '') => (/** @type {string} */ t) => t.replace(/<axis [^>]*\/>/, `<axis tag="wght" name="Weight" ${attrs}>${inner}</axis>`);
  assert.deepEqual(limits(reread(axis('minimum="NaN" maximum="nan" default="250"')).font), [250, 250, 700]);
  const mapped = axis('minimum="x" maximum="" default="1OO"', '<map input="100" output="300"/><map input="900" output="700"/>');
  assert.deepEqual(limits(reread(mapped).font), [100, 100, 900]);
  // A limit the file does not have changes nothing in it, so it is not counted as changed.
  assert.deepEqual(reread(axis('maximum="7OO" default="300"')).problems.map((p) => [p.problem.split('. ')[0], p.altered]), [
    ['the Weight axis: its minimum was missing and is now 300', undefined],
    ['the Weight axis: its maximum was 7OO, which is not a number a font can hold, and is now 700', true],
  ]);
  // A list of values keeps the good ones, and is not said to have no minimum.
  const listed = reread(axis('values="300 5OO 700" default="300"'));
  assert.deepEqual([listed.font.designspace.axes[0].values, listed.said], [[300, 700], ['the Weight axis: its list of values was 300 5OO 700, which is not a number a font can hold, so 5OO was left out. Set it again in the Masters pane']]);
  const none = reread(axis('values="x" default="300"'));
  assert.deepEqual([none.font.designspace.axes[0].values, none.said.length], [[300], 1]);
  // A number too large for the writer, which multiplies by a million, would be written as Infinity.
  assert.doesNotMatch(reread(axis('minimum="300" maximum="1e305" default="300"')).saved, /Infinity/);
});

test('an instance\'s place and a rule\'s limit are said and stay as the file has them', () => {
  const instance = '<instance name="Wide" stylename="Wide"><location><dimension name="Weight" uservalue="wide"/></location></instance>';
  const rules = '<rules><rule name="R"><condition name="Weight" maximum="Infinity"/><sub name="n" with="o"/></rule></rules>';
  const { said, saved } = reread((t) => t.replace('</designspace>', `${rules}<instances>${instance}</instances></designspace>`));
  assert.ok(saved.includes(instance) && saved.includes(rules));
  assert.deepEqual(said, [
    'the rule R: the maximum of its condition on Weight was Infinity, which is not a number a font can hold, so the rule cannot be used. Set it in the file and open the font again',
    'the instance Wide: its place on Weight was wide, which is not a number a font can hold, so the instance has no place. Set it again in the Masters pane',
  ]);
});

test('an instance that follows a master, or that Stemma does not read, is not said to have no place', () => {
  const at = (/** @type {string} */ dimension) => `<instance name="A" stylename="A"><location><dimension name="Weight" ${dimension}/></location></instance>`;
  const lib = '<lib><dict><key>com.stemma.designspace</key><dict><key>links</key><dict><key>inst1</key><string>m-bold</string></dict></dict></dict></lib>';
  const said = (/** @type {string} */ xml) => reread((t) => t.replace('</designspace>', `${xml}</designspace>`)).said.length;
  assert.equal(said(`<instances>${at('xvalue="NaN"')}</instances>`), 1);
  assert.equal(said(`<instances>${at('xvalue="NaN"')}</instances>${lib}`), 0);
  assert.equal(said(`<instances>${at('xvalue="NaN" yvalue="3"')}</instances>`), 0);
});
