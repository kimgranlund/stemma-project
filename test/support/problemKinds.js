// One problem of each kind an open finds, made by changing the files of a saved project: for the tests of the save's
// notice (test/savedAsRead.test.js) and of the places of a problem (test/problemPlaces.test.js).
import { createSampleFont } from '../../src/data/sampleFont.js';
import { setup } from './files.js';

/** contents.plist listing glyphs that have no file: one problem each on opening. @param {string} text @param {string[]} names */
export const listing = (text, names) => text.replace(/<\/dict>\s*<\/plist>/, `${names.map((n) => `<key>${n}</key><string>${n}.glif</string>`).join('')}</dict></plist>`);

export const LIGHT = 'sources/StemmaTest-Light.ufo/';
export const PLIST = (/** @type {string} */ body) => `<?xml version="1.0"?><plist version="1.0"><dict>${body}</dict></plist>`;
const ID = /(<key>com\.stemma\.glyphId<\/key>\s*<string>)([^<]*)(<\/string>)/;
/** Add a layer to layercontents.plist. @param {string} text @param {string} name */
export const withLayer = (text, name) => text.replace(/<\/array>\s*<\/plist>/, `<array><string>${name}</string><string>glyphs.${name}</string></array></array></plist>`);
export const SMART = 'com.stemma.smart.1';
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
  return { ...s, id, base, open, opened: await open(), report: (await s.store.load({ projectId: id })).report };
}
