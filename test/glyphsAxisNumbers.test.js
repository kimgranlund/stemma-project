// A number of a .glyphs file that goes into the designspace and is none (docs/design/stemma-project-folder.md, 22 December
// 2026, #910): each place one can be, with what an open says, its place, and the axis and layers that come of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/files.js';
import { readGlyphs, designspaceText } from '../src/store/glyphsApp/readGlyphs.js';

/** @typedef {{ font?: string, light?: string, mid?: string, bold?: string, instances?: string, layer?: string, own?: string }} Parts */
/** @param {Parts} parts */
const glyphs3 = ({ font = '', light = '', mid = '', bold = '', instances = '', layer = '', own = '' }) => `{ .formatVersion = 3; familyName = T; unitsPerEm = 1000; axes = ({ name = Weight; tag = wght; }); ${font}
fontMaster = ({ id = m1; name = Light; axesValues = (0); ${light} }, ${mid && `{ id = m3; name = Mid; axesValues = (40); ${mid} }, `}{ id = m2; name = Bold; axesValues = (100); ${bold} }); instances = (${instances});
glyphs = ({ glyphname = B; layers = ({ layerId = m1; width = 1; shapes = ({ ref = A; }); }, { layerId = m2; width = 1; shapes = ({ ref = A; }); }); }, { glyphname = A; unicode = 65; layers = ({ layerId = m1; width = 1; ${own} }, { layerId = m2; width = 500; }${layer && `, { layerId = b1; associatedMasterId = m1; width = 300; ${layer} }`}); }); }`;
/** @param {string} name */
const glyphs2 = (name) => `{ familyName = T; unitsPerEm = 1000; fontMaster = ({ id = m1; weight = Light; weightValue = 0; }, { id = m2; weight = Bold; weightValue = 100; }); instances = ();
glyphs = ({ glyphname = A; unicode = 0041; layers = ({ layerId = m1; width = 1; }, { layerId = m2; width = 500; }, { layerId = b1; associatedMasterId = m1; width = 300; name = "${name}"; }); }); }`;
const at = (/** @type {string} */ v) => `customParameters = ({ name = "Axis Location"; value = ({ Axis = Weight; Location = ${v}; }); });`;
const noAt = (/** @type {string | number} */ v) => `customParameters = ({ name = weightClass; value = ${v}; }, { name = "Axis Location"; value = (); });`;
const origin = 'customParameters = ({ name = "Variable Font Origin"; value = m3; });';
const maps = (/** @type {string} */ v) => `customParameters = ({ name = "Axis Mappings"; value = { wght = { ${v} }; }; });`;
const ends = '{ name = L; weightClass = 300; axesValues = (0); }, { name = B; weightClass = 800; axesValues = (100); }';
const gone = 'the layer was left out with its drawing, which is still in the Glyphs file. Set it again there';
const NINES = '9'.repeat(400);

/** What, the file, what is said (before and after "was X, which is ... hold, so"), where, the bad text, and the axis: its range and map. @type {[string, string, [string, string], string[], string, number[], string[]?][]} */
const PLACES = [
  ['the Axis Location of an outer master', glyphs3({ light: at('300'), bold: at('7OO') }), ['Bold: the Axis Location of Weight', "no master's Axis Location is used for Weight"], ['master', 'm2', 'Axis Location', 'Weight'], '7OO', [0, 0, 100]],
  ['the Axis Location of a master between two others', glyphs3({ light: at('300'), mid: at('5OO'), bold: at('900') }), ['Mid: the Axis Location of Weight', 'it was left out'], ['master', 'm3', 'Axis Location', 'Weight'], '5OO', [300, 300, 900], ['300', '0', '900', '100']],
  ['the Axis Location of the default master, between two others', glyphs3({ light: at('300'), mid: at('5OO'), bold: at('900'), font: origin }), ['Mid: the Axis Location of Weight', 'it was left out'], ['master', 'm3', 'Axis Location', 'Weight'], '5OO', [300, 540, 900], ['300', '0', '900', '100']],
  ['the weight class of an outer master, which stands for its Axis Location', glyphs3({ light: noAt(300), bold: noAt('7OO') }), ['Bold: its weightClass', "no master's Axis Location is used for Weight"], ['master', 'm2', 'weightClass'], '7OO', [0, 0, 100]],
  ['the weight class of a master between two others', glyphs3({ light: noAt(300), mid: noAt('5OO'), bold: noAt(900) }), ['Mid: its weightClass', 'it was left out'], ['master', 'm3', 'weightClass'], '5OO', [300, 300, 900], ['300', '0', '900', '100']],
  ['the weight class field of an instance', glyphs3({ instances: `${ends}, { name = I; axesValues = (50); weightClass = ${NINES}; }` }), ['the instance I: its weightClass', 'it was left out'], ['instance', '3', 'weightClass'], NINES, [300, 300, 800], ['300', '0', '800', '100']],
  ['the Axis Location of an instance whose class would place it', glyphs3({ instances: `${ends}, { name = I; axesValues = (50); weightClass = 400; ${at('5OO')} }` }), ['the instance I: the Axis Location of Weight', 'it was left out'], ['instance', '3', 'Axis Location', 'Weight'], '5OO', [300, 300, 800], ['300', '0', '800', '100']],
  ['an Axis Location past what fvar holds', glyphs3({ light: at('300'), bold: at('40000') }), ['Bold: the Axis Location of Weight', "no master's Axis Location is used for Weight"], ['master', 'm2', 'Axis Location', 'Weight'], '40000', [0, 0, 100]],
  ['the Axis Location of an instance', glyphs3({ light: at('300'), bold: at('700'), instances: `{ name = I; axesValues = (50); ${at('1e999')} }` }), ['the instance I: the Axis Location of Weight', 'it was left out'], ['instance', '1', 'Axis Location', 'Weight'], '1e999', [300, 300, 700], ['300', '0', '700', '100']],
  ['an inner pair of the Axis Mappings, its design value', glyphs3({ font: maps('300 = 0; 500 = 5O; 700 = 100;') }), ['the Axis Mappings of Weight: a value of the pair 500 = 5O', 'the pair was left out'], ['font', 'Axis Mappings', 'wght', '500'], '5O', [300, 300, 700], ['300', '0', '700', '100']],
  ['an inner pair of the Axis Mappings, its user value', glyphs3({ font: maps('300 = 0; 5OO = 50; 700 = 100;') }), ['the Axis Mappings of Weight: a value of the pair 5OO = 50', 'the pair was left out'], ['font', 'Axis Mappings', 'wght', '5OO'], '5OO', [300, 300, 700], ['300', '0', '700', '100']],
  ['an outer pair of the Axis Mappings', glyphs3({ font: maps('300 = 0; 500 = 50; 700 = 1OO;') }), ['the Axis Mappings of Weight: a value of the pair 700 = 1OO', 'Weight is read without its Axis Mappings'], ['font', 'Axis Mappings', 'wght', '700'], '1OO', [0, 0, 100]],
  ['the weight class of an instance', glyphs3({ instances: `${ends}, { name = I; axesValues = (50); customParameters = ({ name = weightClass; value = 5OO; }); }` }), ['the instance I: its weightClass', 'it was left out'], ['instance', '3', 'weightClass'], '5OO', [300, 300, 800], ['300', '0', '800', '100']],
  ['a brace layer', glyphs3({ layer: 'attr = { coordinates = (5O); };' }), ['A: a coordinate of the brace layer in Light', gone], ['glyph', 'A', 'layer', 'b1', 'coordinates', '1'], '5O', [0, 0, 100]],
  ['a brace layer in Glyphs 2', glyphs2('Light {1e999}'), ['A: a coordinate of the brace layer Light {1e999} in Light', gone], ['glyph', 'A', 'layer', 'b1', 'name', '1'], '1e999', [0, 0, 100]],
  ['a bracket layer of a glyph that another places', glyphs3({ layer: 'attr = { axisRules = ({ min = 20; max = 5O; }); };' }), ['A: a limit of the bracket layer in Light', gone], ['glyph', 'A', 'layer', 'b1', 'axisRules', '1', 'max'], '5O', [0, 0, 100]],
  ['a reverse bracket layer, where the master\'s layer has the range', glyphs3({ own: 'attr = { axisRules = ({ min = 5O; }); };', layer: 'attr = { axisRules = ({ }); };' }), ['A: a limit of the bracket layer in Light', gone], ['glyph', 'A', 'layer', 'm1', 'axisRules', '1', 'min'], '5O', [0, 0, 100]],
  ['a bracket layer in Glyphs 2', glyphs2(`Light [${NINES}]`), [`A: a limit of the bracket layer Light [${NINES}] in Light`, gone], ['glyph', 'A', 'layer', 'b1', 'name', '1'], NINES, [0, 0, 100]],
];

for (const [what, source, [start, end], place, was, range, map] of PLACES) {
  test(`a Glyphs number that is none: ${what}`, async () => {
    const s = setup(), { problems } = await s.files.openGlyphs({ bytes: new TextEncoder().encode(source), name: 'T.glyphs', discard: true });
    const unread = problems.filter((/** @type {any} */ p) => p.places.some((/** @type {any} */ x) => x.kind === 'unread'));
    assert.deepEqual(unread.map((/** @type {any} */ p) => p.problem), [`${start} was ${was}, which is not a number a font can hold, so ${end}${end === gone ? '' : '. Set it again'}`]);
    assert.equal(unread[0].fix, end === gone ? 'Mend it in Glyphs and open the file again.' : 'Set it in Stemma, or mend it in Glyphs and open the file again.');
    const [{ kind, file, at: where, was: text, used }, ...more] = unread[0].places;
    assert.deepEqual([kind, file, where, text, used, more.length], ['unread', 'T.glyphs', place, was, undefined, 0]);
    const [axis] = s.session.font.designspace.axes;
    assert.deepEqual([[axis.minimum, axis.default, axis.maximum], axis.inner?.match(/\d+/g) ?? undefined], [range, map]);
    const path = (await s.rootFS.list()).find((/** @type {string} */ p) => p.endsWith('.designspace'));
    const written = new TextDecoder().decode(await s.rootFS.read(path));
    const numbers = [...written.matchAll(/ (?:minimum|maximum|default|input|output|xvalue)="([^"]*)"/g)].map((m) => m[1]);
    assert.ok(numbers.length >= 5);
    for (const n of numbers) assert.match(n, /^-?\d+(\.\d+)?$/);
    if (place[0] === 'glyph') {
      assert.deepEqual(Object.keys(s.session.font.glyphs).filter((n) => n.includes('BRACKET')), []);
      assert.doesNotMatch(written, /<rule|layer=/);
      assert.equal(s.session.font.glyphs.A.layers.m1.width, what.startsWith('a reverse') ? 300 : 1, 'the master keeps the drawing it should have');
    }
    await s.run('export variable');
  });
}

/** @param {string} source */
const open = async (source) => {
  const s = setup(), { problems } = await s.files.openGlyphs({ bytes: new TextEncoder().encode(source), name: 'T.glyphs', discard: true });
  const path = (await s.rootFS.list()).find((/** @type {string} */ p) => p.endsWith('.designspace'));
  const written = new TextDecoder().decode(await s.rootFS.read(path));
  assert.doesNotMatch(written, /"-?(NaN|Infinity)"/);
  return { s, written, font: s.session.font, unread: problems.filter((/** @type {any} */ p) => p.places.some((/** @type {any} */ x) => x.kind === 'unread')) };
};
/** @param {any[]} unread */
const said = (unread) => unread.map((p) => p.problem.split(', which')[0]);
/** @param {string} written */
const range = (written) => (/minimum="([^"]*)" maximum="([^"]*)" default="([^"]*)"/.exec(written) ?? []).slice(1).map(Number);

test('Axis Mappings with no pair at all are as none', async () => {
  const { written, unread } = await open(glyphs3({ font: maps('') }));
  assert.deepEqual([range(written), unread.length], [[0, 100, 0], 0]);
});

const SMART = 'partsSettings = ({ name = H; bottomValue = 0; topValue = 100; });';
for (const [what, source, places] of /** @type {[string, string, string[][]][]} */ ([
  ['a background layer', glyphs3({ layer: 'name = "x.background"; attr = { axisRules = ({ min = 5O; }); };' }), [['b1', 'axisRules', '1', 'min']]],
  ['a smart layer', glyphs3({ layer: 'partSelection = { H = 2; }; attr = { axisRules = ({ min = 5O; max = 6O; }); };' }).replace('unicode = 65;', `unicode = 65; ${SMART}`), [['b1', 'axisRules', '1', 'min'], ['b1', 'axisRules', '1', 'max']]],
])) {
  test(`a bad range on ${what} gives a composite none, and the layer is read as before`, async () => {
    const { s, font, unread, written } = await open(source);
    assert.deepEqual(unread.map((p) => p.places.map((/** @type {any} */ x) => x.at.slice(3))), [places]);
    assert.match(unread[0].problem, /^A: a limit of the range of the layer .*5O( and 6O)?, which .* so glyphs that use A get no bracket layer from it\. /);
    assert.deepEqual([Object.keys(font.glyphs), /<rule/.test(written)], [['B', 'A'], false]);
    if (what === 'a smart layer') assert.equal((await s.rootFS.list()).filter((/** @type {string} */ p) => /glyphs\.[^/]*\/A_?\.glif$/.test(p)).length, 1, 'its drawing is kept');
    await s.run('export variable');
  });
}

test('two bad numbers of one layer are two places, and one past the last axis changes nothing', async () => {
  const two = await open(glyphs3({ layer: 'attr = { axisRules = ({ min = 2O; max = 5O; }); };' }));
  assert.deepEqual(two.unread.map((p) => [p.problem.split(', so')[0], ...p.places.map((/** @type {any} */ x) => [x.at.slice(5).join(' '), x.was])]), [['A: a limit of the bracket layer in Light was 2O and 5O, which are not numbers a font can hold', ['1 min', '2O'], ['1 max', '5O']]]);
  const brace = await open(glyphs3({ layer: 'attr = { coordinates = (50, x); };' }));
  assert.deepEqual([brace.unread.length, brace.written.match(/layer="[^"]*"/g)], [0, ['layer="{50, x}"']]);
  const bracket = await open(glyphs3({ layer: 'attr = { axisRules = ({ min = 20; }, { min = x; }); };' }));
  assert.match(bracket.written, /<condition name="Weight" minimum="20" maximum="100"\/>/);
  assert.ok(bracket.font.glyphs['B.BRACKET.varAlt01'], 'a composite takes it');
});

test('a text where a list of values or of parameters should be does not stop the open', async () => {
  const master = await open(glyphs3({}).replace('axesValues = (100)', 'axesValues = abc'));
  assert.deepEqual([said(master.unread), master.unread[0].places[0].used, range(master.written)], [['Bold: the Weight value was abc'], 100, [0, 100, 0]]);
  assert.deepEqual(said((await open(glyphs3({ instances: '{ name = I; axesValues = abc; }' }))).unread), ['the instance I: the Weight value was abc']);
  const one = await open(glyphs3({}).replace('axesValues = (100)', 'axesValues = 100'));
  assert.deepEqual([one.unread.length, range(one.written)], [0, [0, 1, 0]], 'as before: the first digit');
  for (const parts of [{ bold: 'customParameters = abc;' }, { font: 'customParameters = abc;' }, { instances: '{ name = I; axesValues = (50); customParameters = { a = 1; }; }' }]) {
    const { report } = readGlyphs(glyphs3(parts));
    assert.deepEqual([report.unreadable.length, Object.keys(report.notImported).filter((k) => k.endsWith('custom parameters that are no list')).length], [0, 1]);
  }
});

test('a design value is judged by what the font takes from it', async () => {
  const mapped = await open(glyphs3({ light: at('300'), bold: at('700') }).replace('axesValues = (100)', 'axesValues = (40000)'));
  assert.deepEqual([mapped.unread.length, range(mapped.written), /xvalue="40000"/.test(mapped.written)], [0, [300, 700, 300], true], 'the map gives the font 300 to 700');
  for (const v of ['32768', '-32769', '1e303']) {
    const { written, unread } = await open(glyphs3({}).replace('axesValues = (100)', `axesValues = ("${v}")`));
    assert.deepEqual([said(unread), range(written)], [[`Bold: the Weight value was ${v}`], [0, 100, 0]]);
  }
  const most = await open(glyphs3({}).replace('axesValues = (100)', 'axesValues = (32767.9)').replace('axesValues = (0)', 'axesValues = (-32768)'));
  assert.deepEqual([most.unread.length, range(most.written)], [0, [-32768, 32767.9, -32768]]);
  assert.deepEqual(said((await open(glyphs3({ light: at('300'), bold: at('700') }).replace('axesValues = (100)', 'axesValues = (1e303)'))).unread), ['Bold: the Weight value was 1e303'], 'no file can hold it');
});

test('a bad class is no harm where an Axis Location is used, or where no master has one', async () => {
  const inst = await open(glyphs3({ light: at('300'), bold: at('700'), instances: '{ name = I; axesValues = (50); customParameters = ({ name = weightClass; value = 5OO; }, { name = "Axis Location"; value = ({ Axis = Weight; Location = 650; }); }); }' }));
  assert.deepEqual([said(inst.unread), /<map input="650" output="50"\/>/.test(inst.written)], [['the instance I: its weightClass was 5OO'], true]);
  const { report } = readGlyphs(glyphs3({ bold: 'customParameters = ({ name = weightClass; value = 7OO; });' }));
  assert.deepEqual([report.unreadable, report.notImported], [[], { 'master custom parameter weightClass': 1 }]);
});

test('a map that reaches the masters only past what fvar holds is not used', async () => {
  const inst = (/** @type {string} */ name, /** @type {string} */ design, /** @type {number} */ user) => `{ name = ${name}; axesValues = (${design}); customParameters = ({ name = "Axis Location"; value = ({ Axis = Foo; Location = ${user}; }); }); }`;
  const { written, unread } = await open(glyphs3({ instances: `${inst('I', '20', 1)}, ${inst('J', '20.001', 9000)}` }).replace('{ name = Weight; tag = wght; }', '{ name = Foo; tag = FOOO; }'));
  assert.deepEqual([range(written), unread.length], [[0, 100, 0], 0]);
});

test('a key of the file is never one of the marks the check leaves, and is counted as not imported', () => {
  const { report, tree } = readGlyphs(glyphs3({ font: '_noMapping = 1; _own = 1;', light: `_noLocation = { a = 1; }; ${at('300')}`, bold: `_own = 1; ${at('700')}` }));
  assert.deepEqual(Object.keys(report.notImported).filter((k) => k.includes('_')).sort(), ['font _noMapping', 'font _own', 'master _noLocation', 'master _own']);
  assert.deepEqual(range(tree.get('T.designspace')), [300, 700, 300]);
  const axis = readGlyphs(glyphs3({}).replace('axesValues = (100)', 'axesValues = (1OO)').replace('tag = wght;', 'tag = wght; missing = 7; master = own;'));
  assert.deepEqual(axis.report.unreadable.map((p) => [p.places?.[0].at.join(' '), p.places?.[0].used]), [['master m2 axesValues 1', 100]]);
});

test('a line about a bad number has words for a list, a dictionary and an axis with no name', async () => {
  const { unread } = await open(glyphs3({ instances: '{ name = I; axesValues = ({ a = 1; }); }, { name = J; axesValues = ((1,2)); }' }).replace('name = Weight; tag', 'tag'));
  assert.deepEqual(said(unread), ['the instance I: the wght value was a dictionary', 'the instance J: the wght value was a list']);
  assert.deepEqual(said((await open(glyphs3({ instances: '{ name = I; weightClass = { a = 1; }; axesValues = (50); }' }).replace('unicode = 65', 'unicode = ({ a = 1; })'))).unread), ['the instance I: its weightClass was a dictionary', 'A: a code point was a dictionary']);
});

test('a number the readers missed is mended when the designspace is written, and said', () => {
  /** @type {any[]} */
  const lines = [];
  const parts = {
    axes: [{ name: 'Weight', tag: 'wght', min: 300, max: Infinity, default: NaN, map: [[300, 0], [NaN, 50], [700, 100]] }, { name: 'Width', tag: 'wdth', min: NaN, max: 200, default: 100, map: null }],
    masters: [{ id: 'm1', name: 'Light', location: { Weight: 0, Width: 100 } }, { id: 'm2', name: 'Bold', location: { Weight: 100, Width: NaN } }],
    instances: [{ styleName: 'I', location: { Weight: 1e303, Width: 100 } }], braceSources: [{ name: '{50}', master: 'm1', location: { Weight: undefined, Width: 100 } }],
    rules: [{ name: 'bad', box: { Weight: [NaN, 100] }, subs: [] }, { name: 'good', box: { Weight: [20, 100] }, subs: [] }],
  };
  const write = (/** @type {any} */ p) => designspaceText({ last: false, tag: null, ...p }, null, (what, places, left) => lines.push([what, places[0].at.join(' '), places[0].was, places[0].used ?? left]));
  const written = write(parts);
  const once = lines.splice(0);
  assert.equal(written, write({
    axes: [{ name: 'Weight', tag: 'wght', min: 300, max: 700, default: 300, map: [[300, 0], [700, 100]] }, { name: 'Width', tag: 'wdth', min: 100, max: 200, default: 100, map: null }],
    masters: [{ id: 'm1', name: 'Light', location: { Weight: 0, Width: 100 } }, { id: 'm2', name: 'Bold', location: { Weight: 100, Width: 100 } }],
    instances: [{ styleName: 'I', location: { Weight: 0, Width: 100 } }], braceSources: [{ name: '{50}', master: 'm1', location: { Weight: 0, Width: 100 } }], rules: [parts.rules[1]],
  }));
  assert.deepEqual(lines, [], 'nothing is said of a sound one');
  assert.deepEqual(once, [
    ['the map of Weight: a value', 'axis Weight map NaN', 'NaN', 'the pair was left out'], ['the Weight axis: its max', 'axis Weight max', 'Infinity', 700], ['the Weight axis: its default', 'axis Weight default', 'NaN', 300],
    ['the Width axis: its min', 'axis Width min', 'NaN', 100], ['Bold: its place on Width', 'master m2 location Width', 'NaN', 100],
    ['the instance I: its place on Weight', 'instance 1 location Weight', '1e+303', 0], ['the layer {50}: its place on Weight', 'layer m1 {50} location Weight', 'undefined', 0], ['the rule bad: a limit', 'rule bad', 'NaN', 'the rule was left out'],
  ]);
});
