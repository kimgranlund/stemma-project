// One problem of each kind an open finds, made by changing the files of a saved project: for the tests of the save's
// notice (test/savedAsRead.test.js) and of the places of a problem (test/problemPlaces.test.js).
import { createMemoryFS } from '../../src/store/fs.js';
import { createProjectStore } from '../../src/store/store.js';
import { createSampleFont } from '../../src/data/sampleFont.js';
import { setup } from './files.js';

/** contents.plist listing glyphs that have no file: one problem each on opening. @param {string} text @param {string[]} names */
export const listing = (text, names) => text.replace(/<\/dict>\s*<\/plist>/, `${names.map((n) => `<key>${n}</key><string>${n}.glif</string>`).join('')}</dict></plist>`);

export const LIGHT = 'sources/StemmaTest-Light.ufo/';
export const PLIST = (/** @type {string} */ body) => `<?xml version="1.0"?><plist version="1.0"><dict>${body}</dict></plist>`;
const ID = /(<key>com\.stemma\.glyphId<\/key>\s*<string>)([^<]*)(<\/string>)/;
/** Add a layer to layercontents.plist. @param {string} text @param {string} name */
export const withLayer = (text, name) => text.replace(/<\/array>\s*<\/plist>/, `<array><string>${name}</string><string>glyphs.${name}</string></array></array></plist>`);
export const SMART = 'com.stemma.smart.1', DESIGNSPACE = 'sources/StemmaTest.designspace';
/** <instances> with one whose place is a word. */
const WIDE = '<instances><instance name="Wide" stylename="Wide"><location><dimension name="Weight" xvalue="wide"/></location></instance></instances></designspace>';
/** The designspace's lib with these entries of Stemma's. @param {string} xml */
const stemmaLib = (xml) => `<lib><dict><key>com.stemma.designspace</key><dict>${xml}</dict></dict></lib></designspace>`;
/**
 * One problem of each kind the project readers make: whether it is counted, and how the files are changed to make it.
 * @type {[string, boolean, Edits][]}
 */
export const KINDS = [
  ['a glyph with no file', true, { [`${LIGHT}glyphs/contents.plist`]: (t) => listing(t, ['lost']) }],
  ['a smart layer\'s glyph with no file', true, { [`${LIGHT}glyphs.${SMART}/contents.plist`]: () => PLIST('<key>n</key><string>n.glif</string>'), [`${LIGHT}layercontents.plist`]: (t) => withLayer(t, SMART) }],
  ['a number in a glyph', true, { [`${LIGHT}glyphs/n.glif`]: (t) => t.replace(/<advance width="[^"]*"/, '<advance width="1e999"') }],
  ['a number in the kerning', true, { [`${LIGHT}kerning.plist`]: () => PLIST('<key>n</key><dict><key>o</key><real>1e999</real></dict>') }],
  ['a number in the lib', true, { [`${LIGHT}lib.plist`]: (t) => t.replace('<dict>', '<dict><key>x.y</key><real>1e999</real>') }],
  ['a number in the font info', true, { [`${LIGHT}fontinfo.plist`]: (t) => t.replace('<dict>', '<dict><key>italicAngle</key><real>1e999</real>') }],
  ['another units per em in a master', true, { 'sources/StemmaTest-Bold.ufo/fontinfo.plist': (t) => t.replace('<integer>1000<', '<integer>2048<') }],
  ['an axis with no number for its maximum', true, { [DESIGNSPACE]: (t) => t.replace(/maximum="[^"]*"/, 'maximum="7OO"') }],
  ['a master\'s place that is no number', true, { [DESIGNSPACE]: (t) => t.replace('xvalue="700"', 'xvalue="7OO"') }],
  ['an instance\'s place that is no number', false, { [DESIGNSPACE]: (t) => t.replace('</designspace>', WIDE) }],
  ['a default another program moved off the master a save named', true, { [DESIGNSPACE]: (t) => t.replace('default="300"', 'default="700"').replace('</designspace>', stemmaLib('<key>defaultMaster</key><string>m-light</string>')) }],
  ['a default master that is not there', true, { [DESIGNSPACE]: (t) => t.replace('</designspace>', stemmaLib('<key>defaultMaster</key><string>m-gone</string>')) }],
  ['the place of an instance that follows a master', true, { [DESIGNSPACE]: (t) => t.replace('</designspace>', WIDE).replace('</designspace>', stemmaLib('<key>links</key><dict><key>inst1</key><string>m-bold</string></dict>')) }],
  ['a UFO of format 2', true, { [`${LIGHT}metainfo.plist`]: (t) => t.replace('<integer>3', '<integer>2') }],
  ['an id two glyphs hold', true, { [`${LIGHT}glyphs/o.glif`]: (t, all) => t.replace(ID, `$1${ID.exec(all(`${LIGHT}glyphs/n.glif`))?.[2]}$3`) }],
  ['a treatment listed twice', true, { 'settings/treatments.json': () => '{"treatment:ink-trap":{"depth":4},"inkTrap":{"depth":2}}' }],
  ['proof samples that are not JSON', true, { 'proof/samples.json': () => '{bad' }],
  ['a glyph file nobody lists', false, { [`${LIGHT}glyphs/mine.glif`]: () => '<?xml version="1.0"?><glyph name="mine" format="2"/>' }],
  ['a glyph with no id', false, { [`${LIGHT}glyphs/o.glif`]: (t) => t.replace(ID, '') }],
  ['masters whose nodes differ', false, { [`${LIGHT}glyphs/o.glif`]: (t) => t.replace(/<point[^>]*\/>\s*(?=<\/contour>)/, '') }],
  ['build receipts that are not JSON', false, { 'proof/builds.json': () => '{bad' }],
  ['a reference record that is not JSON', false, { 'references/abc.json': () => '{bad' }],
  ['collection pins that are not JSON', false, { 'settings/collections.json': () => '{bad' }],
  ['a saved proposal that is not JSON', false, { 'proposals/x.json': () => '{bad' }],
  ['a skill that cannot be read', false, { 'skills/bad.md': () => 'oops' }],
  ['a manifest of another format', false, { 'stemma.json': (t) => t.replace(/"format": "[^"]*"/, '"format": "other"') }],
];

export const BOLD = LIGHT.replace('Light', 'Bold'), MEDIUM = LIGHT.replace('Light', 'Medium'), N = `${LIGHT}glyphs/n.glif`;
const NN = `${LIGHT}glyphs/nn.glif`;
export const width = (/** @type {string} */ t) => t.replace(/<advance width="[^"]*"/, '<advance width="1e999"');
export const units = (/** @type {string} */ to) => (/** @type {string} */ t) => t.replace('<integer>1000<', `<integer>${to}<`);
const noId = (/** @type {string} */ t) => t.replace(/<key>com\.stemma\.glyphId<\/key>\s*<string>[^<]*<\/string>/, '');
const unlist = (/** @type {string} */ t) => t.replace(/<key>o<\/key>\s*<string>o\.glif<\/string>/, '');
export const noLastPoint = (/** @type {string} */ t) => t.replace(/<point[^>]*\/>\s*(?=<\/contour>)/, '');
export const instance = (/** @type {string} */ name, file = '') => `<instance name="${name}" familyname="Stemma Test" stylename="${name}"${file && ` filename="${file}"`}><location><dimension name="Weight" xvalue="500"/></location></instance>`;
export const skill = (/** @type {string} */ name, /** @type {string[]} */ ...lines) => `---\nname: ${name}\ndescription: What it does\n${lines.join('\n')}\n---\n\nSteps.\n`;
export const bad = '<key>params</key><dict><key>depth</key><real>1e999</real></dict>';

const GLYPH_ID = /(<key>com\.stemma\.glyphId<\/key>\s*<string>)([^<]*)(<\/string>)/;
const idOfN = (/** @type {string} */ t, /** @type {(p: string) => string} */ all) => t.replace(GLYPH_ID, `$1${GLYPH_ID.exec(all(N))?.[2]}$3`);

/** More kinds, on richFont. @type {[string, Edits][]} */
export const MORE = [
  ['a component by its id and one with none, and an anchor', { [NN]: (t) => t.replaceAll('base="n"', 'base="n" xScale="1OO"').replace(' identifier="c2"', '').replace(/(<anchor[^>]*) y="[^"]*"/, '$1 y=""') }],
  ['two components with one id', { [NN]: (t) => t.replaceAll('base="n"', 'base="n" xScale="1OO"').replace('"c2"', '"c1"') }],
  ['points, a height and a code point', { [N]: (t) => { let k = 0; return t.replace(/<point x="[^"]*"/g, (m) => (k++ < 4 ? '<point x="1e999"' : m)).replace('identifier="n3"', '').replace('hex="006E"', 'hex="00G1"').replace('<advance ', '<advance height="tall" '); } }],
  ['treatments and a lib entry in a glyph', { [N]: (t) => t.replace(/<lib>\s*<dict>/, `$&<key>x.y</key><real>1e999</real><key>com.stemma.treatments</key><array><dict><key>id</key><string>t1</string>${bad}</dict><dict>${bad}</dict></array>`) }],
  ['a designspace as Stemma wrote one with no place for Bold', { [DESIGNSPACE]: (t) => t.replace('minimum="300" maximum="700"', 'minimum="NaN" maximum="Infinity"').replace('xvalue="700"', 'xvalue="NaN"') }],
  ['a layer\'s place, and axis limits that are empty or missing', { [DESIGNSPACE]: (t) => t.replace('minimum="300" maximum="700" default="300"', 'maximum="" default="300"').replace(/xvalue="500"(?=[^]*xvalue="500")/, 'xvalue="5e2"').replace(/xvalue="500"/, 'xvalue="5OO"') }],
  ['a map, and the limits of a rule', { [DESIGNSPACE]: (t) => t.replace(/(<axis [^>]*?)\/>/, '$1><map input="300" output="300"/><map input="5OO" output="1e999"/><map input="700" output="700"/></axis>')
    .replace('</axes>', '</axes><rules><rule name="R"><conditionset><condition name="Weight" minimum="NaN" maximum="700"/></conditionset><sub name="n" with="o"/></rule></rules>') }],
  ['a group', { [`${LIGHT}groups.plist`]: () => PLIST('<key>public.kern1.x</key><array><real>1OO</real></array>') }],
  ['units per em no font can have', { [`${LIGHT}fontinfo.plist`]: units('0') }],
  ['two masters of other units per em', { [`${MEDIUM}fontinfo.plist`]: units('500'), [`${BOLD}fontinfo.plist`]: units('2048') }],
  ['one file for two glyphs in two masters', { [`${LIGHT}glyphs/contents.plist`]: (t) => t.replace('>o.glif<', '>v.glif<'), [`${BOLD}glyphs/contents.plist`]: (t) => t.replace('>o.glif<', '>v.glif<') }],
  ['one file for three glyphs', { [`${LIGHT}glyphs/contents.plist`]: (t) => t.replace('>o.glif<', '>nn.glif<').replace('>v.glif<', '>nn.glif<') }],
  ['a glyph with no id that shares a file in another master only', { [`${LIGHT}glyphs/o.glif`]: noId, [`${BOLD}glyphs/contents.plist`]: (t) => t.replace('>o.glif<', '>n.glif<') }],
  ['a glyph with another\'s id in its own file that shares a file in another master only', { [`${LIGHT}glyphs/o.glif`]: idOfN, [`${BOLD}glyphs/contents.plist`]: (t) => t.replace('>o.glif<', '>n.glif<') }],
  ['a glyph with another\'s id whose file a third glyph shares', { [`${LIGHT}glyphs/o.glif`]: idOfN, [`${LIGHT}glyphs/contents.plist`]: (t) => t.replace('>v.glif<', '>o.glif<') }],
  ['two glyphs of one file with no id', { [N]: noId, [`${LIGHT}glyphs/contents.plist`]: (t) => t.replace('>o.glif<', '>n.glif<') }],
  ['a glyph only one master has, listed with another\'s file', { [`${LIGHT}glyphs/contents.plist`]: unlist, [`${MEDIUM}glyphs/contents.plist`]: unlist, [`${BOLD}glyphs/contents.plist`]: (t) => t.replace('>o.glif<', '>n.glif<') }],
  ['a list and a dictionary for the units per em', { [`${LIGHT}fontinfo.plist`]: (t) => t.replace('<integer>1000</integer>', '<array><real>1OO</real></array>'), [`${BOLD}fontinfo.plist`]: (t) => t.replace('<integer>1000</integer>', '<dict><key>a</key><integer>1</integer></dict>') }],
  ['two files nobody lists', { [`${LIGHT}glyphs/x1.glif`]: () => '<glyph/>', [`${LIGHT}glyphs/x2.glif`]: () => '<glyph/>' }],
  ['a newer format', { 'stemma.json': (t) => t.replace(/"formatVersion": "[^"]*"/, '"formatVersion": "9.0"') }],
  ['an intermediate layer\'s glyph with no file', { [`${LIGHT}glyphs.wght500/contents.plist`]: (t) => t.replace('<dict>', '<dict><key>o</key><string>gone.glif</string>') }],
  ['a number in a smart layer and in an intermediate one', { [`${LIGHT}glyphs.${SMART}/n.glif`]: width, [`${LIGHT}glyphs.wght500/n.glif`]: width }],
  ['smart layers of another shape in two masters', Object.fromEntries([LIGHT, MEDIUM].flatMap((ufo) => [
    [`${ufo}glyphs.${SMART}/contents.plist`, () => PLIST('<key>n</key><string>n.glif</string>')],
    [`${ufo}glyphs.${SMART}/n.glif`, (/** @type {string} */ t, /** @type {(p: string) => string} */ all) => `${noLastPoint(all(`${LIGHT}glyphs/n.glif`))}<!-- ${t.length} -->`],
    ...(ufo === LIGHT ? [] : [[`${ufo}layercontents.plist`, (/** @type {string} */ t) => withLayer(t, SMART)]]),
  ]))],
  ['two glyphs that list one missing file', { [`${LIGHT}glyphs/contents.plist`]: (t) => t.replace('>o.glif<', '>gone.glif<').replace('>v.glif<', '>gone.glif<') }],
  ['numbers with no text, a word or only spaces', {
    [`${LIGHT}fontinfo.plist`]: (t) => t.replace('<integer>1000<', '<integer><'),
    [`${LIGHT}kerning.plist`]: () => PLIST('<key>n</key><dict><key>o</key><real></real></dict>'),
    [`${LIGHT}lib.plist`]: (t) => t.replace('<dict>', '<dict><key>x.a</key><real></real><key>x.b</key><real>empty</real><key>x.c</key><real>  </real>'),
    [N]: (t) => t.replace(/<lib>\s*<dict>/, '$&<key>x.y</key><real></real>'),
  }],
  ['a manifest whose format is an object', { 'stemma.json': (t) => t.replace(/"format": "[^"]*"/, '"format": {"name": "x"}') }],
  ['a skill that is taken with its tags changed, and one with two bad tools', {
    'skills/fine.md': () => skill('fine', 'tags: [inkTrap, blorptangle, zimwaddle]', 'tools: [describe]'),
    'skills/wrong.md': () => skill('wrong', 'tags: [treatment:ink-trap]', 'tools: [hammer, saw]'),
  }],
  ['a smart layer of another shape', { [`${LIGHT}glyphs.${SMART}/n.glif`]: noLastPoint }],
  ['a glyph that differs in two masters', { [`${MEDIUM}glyphs/o.glif`]: noLastPoint, [`${BOLD}glyphs/o.glif`]: noLastPoint }],
  ['export names that clash, and one no disk can hold', { 'sources/StemmaTest.designspace': (t) => t.replace('</designspace>', `<instances>${instance('Book')}${instance('Book')}${instance('Text', 'con.ufo')}</instances></designspace>`) }],
  ['a skill, a proposal, pins and a reference the app does not take', { 'references/abc.json': () => '{}', 'settings/collections.json': () => '{}', 'proposals/x.json': () => '{"steps":[{"op":"setWidth","args":{"glyph":"gone","width":1}}]}', 'skills/a.md': () => 'oops' }],
];

/** Files of a project changed to make problems: path -> how. @typedef {Record<string, (text: string, all: (path: string) => string) => string>} Edits */

/** The sample font with what the kinds below need: a third master, a glyph of two components and an anchor, a smart layer, an intermediate layer. */
export function richFont() {
  const font = createSampleFont();
  font.designspace = { axes: [{ id: 'axis1', tag: 'wght', name: 'Weight', minimum: 300, default: 300, maximum: 700, inner: '' }], instances: [], intermediates: [{ id: 'i1', name: 'wght500', master: 'm-light', location: { wght: 500 } }] };
  font.masters.splice(1, 0, { ...structuredClone(font.masters[0]), id: 'm-medium', name: 'Medium', location: { wght: 500 } });
  for (const g of Object.values(font.glyphs)) g.layers['m-medium'] = { ...structuredClone(g.layers['m-light']), masterId: 'm-medium' };
  const component = (/** @type {string} */ id, /** @type {number} */ dx) => ({ id, base: 'n', transform: [1, 0, 0, 1, dx, 0] });
  font.glyphs.nn = { name: 'nn', unicodes: [], category: 'Letter', case: 'lower', layers: Object.fromEntries(font.masters.map((m) => [m.id, { glyph: 'nn', masterId: m.id, width: 1100, paths: [], components: [component('c1', 0), component('c2', 560)], anchors: [{ id: 'a3', name: 'top', x: 500, y: 700 }], seq: 3 }])) };
  const { n } = font.glyphs, light = n.layers['m-light'];
  n.axes = [{ name: 'Height', min: 0, max: 100 }];
  n.smartLayers = { 'm-light': [{ ...structuredClone(light), smartId: 's1', location: { Height: 0 } }] };
  n.intermediates = { i1: { ...structuredClone(light), masterId: 'm-light' } };
  return font;
}

/**
 * Open a project with files changed: the session it is in, what the open answered, and what the store's own report says.
 * @param {Edits} edits @param {any} [font]
 */
export async function openBroken(edits, font = createSampleFont()) {
  const s = setup({ font });
  await s.run('save');
  const id = /** @type {string} */ (s.files.projectId);
  const base = /** @type {string} */ ((await s.rootFS.list()).find((p) => p.includes(id) && p.endsWith('/stemma.json'))).slice(0, -'stemma.json'.length);
  /** @type {Record<string, string>} */
  const text = {};
  for (const p of await s.rootFS.list(base)) text[p.slice(base.length)] = new TextDecoder().decode(await s.rootFS.read(p));
  for (const [p, change] of Object.entries(edits)) {
    const now = change(text[p] ?? '', (q) => text[q]);
    if (now === text[p]) throw new Error(`${p} is as it was: ${text[p]}`);
    await s.rootFS.write(base + p, now);
  }
  await s.run('new Other --discard');
  const open = () => s.run(`open ${id} --discard`);
  return { ...s, id, base, open, opened: await open(), report: (await createProjectStore(createMemoryFS([...s.rootFS.files])).load({ projectId: id })).report }; // another store: this one holds the font as it was opened
}
