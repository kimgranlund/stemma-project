// A number of a .glyphs file that goes into the designspace and is none (docs/design/stemma-project-folder.md, 22 December
// 2026, #910): each place one can be, with what an open says, its place, and the axis and layers that come of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/files.js';

/** @typedef {{ font?: string, light?: string, mid?: string, bold?: string, instances?: string, layer?: string, own?: string }} Parts */
/** @param {Parts} parts */
const glyphs3 = ({ font = '', light = '', mid = '', bold = '', instances = '', layer = '', own = '' }) => `{ .formatVersion = 3; familyName = T; unitsPerEm = 1000; axes = ({ name = Weight; tag = wght; }); ${font}
fontMaster = ({ id = m1; name = Light; axesValues = (0); ${light} }, ${mid && `{ id = m3; name = Mid; axesValues = (40); ${mid} }, `}{ id = m2; name = Bold; axesValues = (100); ${bold} }); instances = (${instances});
glyphs = ({ glyphname = B; layers = ({ layerId = m1; width = 1; shapes = ({ ref = A; }); }, { layerId = m2; width = 1; shapes = ({ ref = A; }); }); }, { glyphname = A; unicode = 65; layers = ({ layerId = m1; width = 1; ${own} }, { layerId = m2; width = 500; }${layer && `, { layerId = b1; associatedMasterId = m1; width = 300; ${layer} }`}); }); }`;
/** @param {string} name */
const glyphs2 = (name) => `{ familyName = T; unitsPerEm = 1000; fontMaster = ({ id = m1; weight = Light; weightValue = 0; }, { id = m2; weight = Bold; weightValue = 100; }); instances = ();
glyphs = ({ glyphname = A; unicode = 0041; layers = ({ layerId = m1; width = 1; }, { layerId = m2; width = 500; }, { layerId = b1; associatedMasterId = m1; width = 300; name = "${name}"; }); }); }`;
const at = (/** @type {string} */ v) => `customParameters = ({ name = "Axis Location"; value = ({ Axis = Weight; Location = ${v}; }); });`;
const maps = (/** @type {string} */ v) => `customParameters = ({ name = "Axis Mappings"; value = { wght = { ${v} }; }; });`;
const ends = '{ name = L; weightClass = 300; axesValues = (0); }, { name = B; weightClass = 800; axesValues = (100); }';
const gone = 'the layer was left out with its drawing, which is still in the Glyphs file';
const NINES = '9'.repeat(400);

/** What, the file, what is said (before and after "was X, which is ... hold, so"), where, the bad text, and the axis: its range and map. @type {[string, string, [string, string], string[], string, number[], string[]?][]} */
const PLACES = [
  ['the Axis Location of an outer master', glyphs3({ light: at('300'), bold: at('7OO') }), ['Bold: the Axis Location of Weight', "no master's Axis Location is used for Weight"], ['master', 'm2', 'Axis Location', 'Weight'], '7OO', [0, 0, 100]],
  ['the Axis Location of a master between two others', glyphs3({ light: at('300'), mid: at('5OO'), bold: at('900') }), ['Mid: the Axis Location of Weight', 'it was left out'], ['master', 'm3', 'Axis Location', 'Weight'], '5OO', [300, 300, 900], ['300', '0', '900', '100']],
  ['the Axis Location of an instance', glyphs3({ light: at('300'), bold: at('700'), instances: `{ name = I; axesValues = (50); ${at('1e999')} }` }), ['the instance I: the Axis Location of Weight', 'it was left out'], ['instance', '1', 'Axis Location', 'Weight'], '1e999', [300, 300, 700], ['300', '0', '700', '100']],
  ['an inner pair of the Axis Mappings, its design value', glyphs3({ font: maps('300 = 0; 500 = 5O; 700 = 100;') }), ['the Axis Mappings of Weight: a value of the pair 500 = 5O', 'the pair was left out'], ['font', 'Axis Mappings', 'wght', '500'], '5O', [300, 300, 700], ['300', '0', '700', '100']],
  ['an inner pair of the Axis Mappings, its user value', glyphs3({ font: maps('300 = 0; 5OO = 50; 700 = 100;') }), ['the Axis Mappings of Weight: a value of the pair 5OO = 50', 'the pair was left out'], ['font', 'Axis Mappings', 'wght', '5OO'], '5OO', [300, 300, 700], ['300', '0', '700', '100']],
  ['an outer pair of the Axis Mappings', glyphs3({ font: maps('300 = 0; 500 = 50; 700 = 1OO;') }), ['the Axis Mappings of Weight: a value of the pair 700 = 1OO', 'Weight is read without its Axis Mappings'], ['font', 'Axis Mappings', 'wght', '700'], '1OO', [0, 0, 100]],
  ['the weight class of an instance', glyphs3({ instances: `${ends}, { name = I; axesValues = (50); customParameters = ({ name = weightClass; value = 5OO; }); }` }), ['the instance I: its weightClass', 'it was left out'], ['instance', '3', 'weightClass'], '5OO', [300, 300, 800], ['300', '0', '800', '100']],
  ['a brace layer', glyphs3({ layer: 'attr = { coordinates = (5O); };' }), ['A: a coordinate of the brace layer in Light', gone], ['glyph', 'A', 'layer', 'b1', 'coordinates'], '5O', [0, 0, 100]],
  ['a brace layer in Glyphs 2', glyphs2('Light {1e999}'), ['A: a coordinate of the brace layer Light {1e999} in Light', gone], ['glyph', 'A', 'layer', 'b1', 'coordinates'], '1e999', [0, 0, 100]],
  ['a bracket layer of a glyph that another places', glyphs3({ layer: 'attr = { axisRules = ({ min = 20; max = 5O; }); };' }), ['A: a limit of the bracket layer in Light', gone], ['glyph', 'A', 'layer', 'b1', 'axisRules'], '5O', [0, 0, 100]],
  ['a reverse bracket layer, where the master\'s layer has the range', glyphs3({ own: 'attr = { axisRules = ({ min = 5O; }); };', layer: 'attr = { axisRules = ({ }); };' }), ['A: a limit of the bracket layer in Light', gone], ['glyph', 'A', 'layer', 'm1', 'axisRules'], '5O', [0, 0, 100]],
  ['a bracket layer in Glyphs 2', glyphs2(`Light [${NINES}]`), [`A: a limit of the bracket layer Light [${NINES}] in Light`, gone], ['glyph', 'A', 'layer', 'b1', 'axisRules'], NINES, [0, 0, 100]],
];

for (const [what, source, [start, end], place, was, range, map] of PLACES) {
  test(`a Glyphs number that is none: ${what}`, async () => {
    const s = setup(), { problems } = await s.files.openGlyphs({ bytes: new TextEncoder().encode(source), name: 'T.glyphs', discard: true });
    const unread = problems.filter((/** @type {any} */ p) => p.places.some((/** @type {any} */ x) => x.kind === 'unread'));
    assert.deepEqual(unread.map((/** @type {any} */ p) => p.problem), [`${start} was ${was}, which is not a number a font can hold, so ${end}. Set it again`]);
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

test('Axis Mappings with no pair at all are as none', async () => {
  const s = setup();
  await s.files.openGlyphs({ bytes: new TextEncoder().encode(glyphs3({ font: maps('') })), name: 'T.glyphs', discard: true });
  const [axis] = s.session.font.designspace.axes;
  assert.deepEqual([axis.minimum, axis.default, axis.maximum], [0, 0, 100]);
});
