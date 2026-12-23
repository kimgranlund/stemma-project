// The places of what an open found (docs/design/triage.md, step 1 of #872): every maker of a problem gives them, they
// hold ids and not names, their ids are the same at every open, and nothing an open answers shows them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { problemIds } from '../src/core/problemIds.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { compileFonts } from '../src/export/compile.js';
import { readCff, writeCff } from '../src/export/cff.js';
import { readSfnt, writeSfnt } from '../src/export/sfnt.js';
import { createMemoryFS } from '../src/store/fs.js';
import { saveProject } from '../src/store/project.js';
import { createProjectStore } from '../src/store/store.js';
import { setup } from './support/files.js';
import { KINDS, LIGHT, PLIST, SMART, openBroken, richFont, withLayer } from './support/problemKinds.js';

/** @typedef {import('../src/core/problemIds.js').ProblemPlace} ProblemPlace */
/** @typedef {import('../src/store/openingReport.js').OpeningProblem} OpeningProblem */

const BOLD = LIGHT.replace('Light', 'Bold'), MEDIUM = LIGHT.replace('Light', 'Medium'), N = `${LIGHT}glyphs/n.glif`, NN = `${LIGHT}glyphs/nn.glif`;
const width = (/** @type {string} */ t) => t.replace(/<advance width="[^"]*"/, '<advance width="1e999"');
const units = (/** @type {string} */ to) => (/** @type {string} */ t) => t.replace('<integer>1000<', `<integer>${to}<`);
const noId = (/** @type {string} */ t) => t.replace(/<key>com\.stemma\.glyphId<\/key>\s*<string>[^<]*<\/string>/, '');
const unlist = (/** @type {string} */ t) => t.replace(/<key>o<\/key>\s*<string>o\.glif<\/string>/, '');
const noLastPoint = (/** @type {string} */ t) => t.replace(/<point[^>]*\/>\s*(?=<\/contour>)/, '');
const instance = (/** @type {string} */ name, file = '') => `<instance name="${name}" familyname="Stemma Test" stylename="${name}"${file && ` filename="${file}"`}><location><dimension name="Weight" xvalue="500"/></location></instance>`;
const skill = (/** @type {string} */ name, /** @type {string[]} */ ...lines) => `---\nname: ${name}\ndescription: What it does\n${lines.join('\n')}\n---\n\nSteps.\n`;
const bad = '<key>params</key><dict><key>depth</key><real>1e999</real></dict>';

const GLYPH_ID = /(<key>com\.stemma\.glyphId<\/key>\s*<string>)([^<]*)(<\/string>)/;
const idOfN = (/** @type {string} */ t, /** @type {(p: string) => string} */ all) => t.replace(GLYPH_ID, `$1${GLYPH_ID.exec(all(N))?.[2]}$3`);

/** More kinds, on richFont. @type {[string, import('./support/problemKinds.js').Edits][]} */
const MORE = [
  ['a component by its id and one with none, and an anchor', { [NN]: (t) => t.replaceAll('base="n"', 'base="n" xScale="1OO"').replace(' identifier="c2"', '').replace(/(<anchor[^>]*) y="[^"]*"/, '$1 y=""') }],
  ['two components with one id', { [NN]: (t) => t.replaceAll('base="n"', 'base="n" xScale="1OO"').replace('"c2"', '"c1"') }],
  ['points, a height and a code point', { [N]: (t) => { let k = 0; return t.replace(/<point x="[^"]*"/g, (m) => (k++ < 4 ? '<point x="1e999"' : m)).replace('identifier="n3"', '').replace('hex="006E"', 'hex="00G1"').replace('<advance ', '<advance height="tall" '); } }],
  ['treatments and a lib entry in a glyph', { [N]: (t) => t.replace(/<lib>\s*<dict>/, `$&<key>x.y</key><real>1e999</real><key>com.stemma.treatments</key><array><dict><key>id</key><string>t1</string>${bad}</dict><dict>${bad}</dict></array>`) }],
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

/** @type {Record<string, string[]>} */
const EXPECTED = {
  'a glyph with no file': ['missing | Light glyphs/lost.glif | lost |  | m-light'],
  'a smart layer\'s glyph with no file': ['missing | Light glyphs.com.stemma.smart.1/n.glif | n |  | n m-light'],
  'a number in a glyph': ['unread | Light glyphs/n.glif | advance width | "1e999" > 0 | n m-light'],
  'a number in the kerning': ['unread | Light kerning.plist | n o | "1e999" > undefined | m-light'],
  'a number in the lib': ['unread | Light lib.plist | x.y | "1e999" > undefined | m-light'],
  'a number in the font info': ['unread | Light fontinfo.plist | italicAngle | "1e999" > undefined | m-light'],
  'another units per em in a master': ['units-differ | Bold fontinfo.plist | unitsPerEm | "2048" > 1000 | m-bold'],
  'a UFO of format 2': ['format | Light metainfo.plist | formatVersion | "2" > undefined | m-light'],
  'an id two glyphs hold': ['repeated-glyph-id | Light glyphs/o.glif | lib com.stemma.glyphId | "ULID" > ULID | o m-light'],
  'a treatment listed twice': ['listed-twice | settings/treatments.json | inkTrap |  |'],
  'proof samples that are not JSON': ['not-json | proof/samples.json |  |  |'],
  'a glyph file nobody lists': ['unlisted | Light glyphs/mine.glif |  |  | m-light'],
  'a glyph with no id': ['no-glyph-id | Light glyphs/o.glif | lib com.stemma.glyphId |  | o m-light'],
  'masters whose nodes differ': ['masters-differ | Bold glyphs/o.glif | point ids o |  | o m-bold'],
  'build receipts that are not JSON': ['not-json | proof/builds.json |  |  |'],
  'a reference record that is not JSON': ['not-json | references/abc.json |  |  |'],
  'collection pins that are not JSON': ['not-json | settings/collections.json |  |  |'],
  'a saved proposal that is not JSON': ['not-json | proposals/x.json |  |  |'],
  'a skill that cannot be read': ['refused | skills/bad.md |  |  |'],
  'a manifest of another format': ['format | stemma.json | format | "other" > undefined |'],
  'a component by its id and one with none, and an anchor': [
    'unread | Light glyphs/nn.glif | component id c1 xScale | "1OO" > 1 | nn m-light c1',
    'unread | Light glyphs/nn.glif | component place 2 xScale | "1OO" > 1 | nn m-light c4',
    'unread | Light glyphs/nn.glif | anchor id a3 y | "" > 0 | nn m-light a3',
  ],
  'two components with one id': [
    'unread | Light glyphs/nn.glif | component id c1 xScale | "1OO" > 1 | nn m-light c1',
    'unread | Light glyphs/nn.glif | component place 2 xScale | "1OO" > 1 | nn m-light c4',
  ],
  'points, a height and a code point': [
    'unread | Light glyphs/n.glif | unicode place 1 hex | "00G1" > undefined | n m-light',
    'unread | Light glyphs/n.glif | advance height | "tall" > 0 | n m-light',
    'unread | Light glyphs/n.glif | point id n2 x | "1e999" > 0 | n m-light n2',
    'unread | Light glyphs/n.glif | point place 2 x | "1e999" > 0 | n m-light n22',
    'unread | Light glyphs/n.glif | point id n4 x | "1e999" > 0 | n m-light n4',
    'unread | Light glyphs/n.glif | point id h5 x | "1e999" > 0 | n m-light h5',
    'masters-differ | Medium glyphs/n.glif | point ids n |  | n m-medium',
    'masters-differ | Bold glyphs/n.glif | point ids n |  | n m-bold',
  ],
  'treatments and a lib entry in a glyph': [
    'unread | Light glyphs/n.glif | lib com.stemma.treatments id t1 | "1e999" > undefined | n m-light',
    'unread | Light glyphs/n.glif | lib com.stemma.treatments place 2 | "1e999" > undefined | n m-light',
    'unread | Light glyphs/n.glif | lib x.y | "1e999" > undefined | n m-light',
  ],
  'a group': ['unread | Light groups.plist | public.kern1.x | "1OO" > undefined | m-light'],
  'units per em no font can have': ['unread | Light fontinfo.plist | unitsPerEm | "0" > 1000 | m-light'],
  'two masters of other units per em': [
    'units-differ | Medium fontinfo.plist | unitsPerEm | "500" > 1000 | m-medium',
    'units-differ | Bold fontinfo.plist | unitsPerEm | "2048" > 1000 | m-bold',
  ],
  'one file for two glyphs in two masters': [
    'shared-file | Light glyphs/contents.plist | v | "v.glif" > undefined | v m-light',
    'shared-file | Bold glyphs/contents.plist | v | "v.glif" > undefined | v m-bold',
    'masters-differ | Medium glyphs/o.glif | point ids o |  | o m-medium',
    'unlisted | Bold glyphs/o.glif |  |  | m-bold',
    'unlisted | Light glyphs/o.glif |  |  | m-light',
  ],
  'one file for three glyphs': [
    'shared-file | Light glyphs/contents.plist | v | "nn.glif" > undefined | v m-light',
    'shared-file | Light glyphs/contents.plist | nn | "nn.glif" > undefined | nn m-light',
    'masters-differ | Medium glyphs/o.glif | point ids o |  | o m-medium',
    'masters-differ | Bold glyphs/o.glif | point ids o |  | o m-bold',
    'masters-differ | Medium glyphs/v.glif | point ids v |  | v m-medium',
    'masters-differ | Bold glyphs/v.glif | point ids v |  | v m-bold',
    'unlisted | Light glyphs/o.glif |  |  | m-light',
    'unlisted | Light glyphs/v.glif |  |  | m-light',
  ],
  'a glyph with no id that shares a file in another master only': [
    'shared-file | Bold glyphs/contents.plist | o | "n.glif" > undefined | o m-bold',
    'masters-differ | Bold glyphs/n.glif | point ids o |  | o m-bold',
    'unlisted | Bold glyphs/o.glif |  |  | m-bold',
    'no-glyph-id | Light glyphs/o.glif | lib com.stemma.glyphId |  | o m-light',
  ],
  'a glyph with another\'s id in its own file that shares a file in another master only': [
    'shared-file | Bold glyphs/contents.plist | o | "n.glif" > undefined | o m-bold',
    'masters-differ | Bold glyphs/n.glif | point ids o |  | o m-bold',
    'unlisted | Bold glyphs/o.glif |  |  | m-bold',
    'repeated-glyph-id | Light glyphs/o.glif | lib com.stemma.glyphId | "ULID" > ULID | o m-light',
  ],
  'a glyph with another\'s id whose file a third glyph shares': [
    'shared-file | Light glyphs/contents.plist | v | "o.glif" > undefined | v m-light',
    'masters-differ | Medium glyphs/v.glif | point ids v |  | v m-medium',
    'masters-differ | Bold glyphs/v.glif | point ids v |  | v m-bold',
    'unlisted | Light glyphs/v.glif |  |  | m-light',
    'repeated-glyph-id | Light glyphs/o.glif | lib com.stemma.glyphId | "ULID" > ULID | o m-light',
  ],
  'two glyphs of one file with no id': [
    'shared-file | Light glyphs/contents.plist | o | "n.glif" > undefined | o m-light',
    'masters-differ | Medium glyphs/o.glif | point ids o |  | o m-medium',
    'masters-differ | Bold glyphs/o.glif | point ids o |  | o m-bold',
    'unlisted | Light glyphs/o.glif |  |  | m-light',
    'no-glyph-id | Light glyphs/n.glif | lib com.stemma.glyphId |  | n m-light',
  ],
  'a glyph only one master has, listed with another\'s file': [
    'shared-file | Bold glyphs/contents.plist | o | "n.glif" > undefined | o m-bold',
    'unlisted | Bold glyphs/o.glif |  |  | m-bold',
    'unlisted | Light glyphs/o.glif |  |  | m-light',
    'unlisted | Medium glyphs/o.glif |  |  | m-medium',
    'no-glyph-id | Bold glyphs/n.glif | lib com.stemma.glyphId |  | o m-bold',
  ],
  'a list and a dictionary for the units per em': [
    'unread | Light fontinfo.plist | unitsPerEm | "<array>\\n\\t<real>1OO</real>\\n</array>" > 1000 | m-light',
    'unread | Bold fontinfo.plist | unitsPerEm | "<dict>\\n\\t<key>a</key>\\n\\t<integer>1</integer>\\n</dict>" > 1000 | m-bold',
  ],
  'two files nobody lists': [
    'unlisted | Light glyphs/x1.glif |  |  | m-light',
    'unlisted | Light glyphs/x2.glif |  |  | m-light',
  ],
  'a newer format': ['format | stemma.json | formatVersion | "9.0" > undefined |'],
  'an intermediate layer\'s glyph with no file': ['missing | Light glyphs.wght500/gone.glif | o |  | o m-light'],
  'a number in a smart layer and in an intermediate one': [
    'unread | Light glyphs.com.stemma.smart.1/n.glif | advance width | "1e999" > 0 | n m-light',
    'unread | Light glyphs.wght500/n.glif | advance width | "1e999" > 0 | n m-light',
  ],
  'smart layers of another shape in two masters': [
    'masters-differ | Light glyphs/n.glif | smart layers n |  | n m-light',
    'masters-differ | Medium glyphs/n.glif | smart layers n |  | n m-medium',
  ],
  'two glyphs that list one missing file': [
    'missing | Light glyphs/gone.glif | o |  | o m-light',
    'missing | Light glyphs/gone.glif | v |  | v m-light',
    'unlisted | Light glyphs/o.glif |  |  | m-light',
    'unlisted | Light glyphs/v.glif |  |  | m-light',
    'no-glyph-id | Medium glyphs/o.glif | lib com.stemma.glyphId |  | o m-medium',
    'no-glyph-id | Medium glyphs/v.glif | lib com.stemma.glyphId |  | v m-medium',
  ],
  'numbers with no text, a word or only spaces': [
    'unread | Light lib.plist | x.a | "" > undefined | m-light',
    'unread | Light lib.plist | x.b | "empty" > undefined | m-light',
    'unread | Light lib.plist | x.c | "  " > undefined | m-light',
    'unread | Light glyphs/n.glif | lib x.y | "" > undefined | n m-light',
    'unread | Light kerning.plist | n o | "" > undefined | m-light',
    'unread | Light fontinfo.plist | unitsPerEm | "" > 1000 | m-light',
  ],
  'a manifest whose format is an object': ['format | stemma.json | format | "{\\"name\\":\\"x\\"}" > undefined |'],
  'a skill that is taken with its tags changed, and one with two bad tools': [
    'refused | skills/wrong.md | tools hammer |  |',
    'refused | skills/wrong.md | tools saw |  |',
    'changed | skills/fine.md | tags inkTrap |  |',
    'left-out | skills/fine.md | tags blorptangle |  |',
    'left-out | skills/fine.md | tags zimwaddle |  |',
  ],
  'a smart layer of another shape': ['masters-differ | Light glyphs/n.glif | smart layers n |  | n m-light'],
  'a glyph that differs in two masters': [
    'masters-differ | Medium glyphs/o.glif | point ids o |  | o m-medium',
    'masters-differ | Bold glyphs/o.glif | point ids o |  | o m-bold',
  ],
  'export names that clash, and one no disk can hold': [
    'export-name | sources/StemmaTest.designspace | instance:Book instance:Book:2 |  |',
    'export-name | sources/StemmaTest.designspace | instance:Text | "con.ufo" > undefined |',
  ],
  'a skill, a proposal, pins and a reference the app does not take': [
    'refused | skills/a.md |  |  |',
    'refused | proposals/x.json |  |  |',
    'refused | settings/collections.json |  |  |',
    'refused | references/abc.json |  |  |',
  ],
};

/** A place in one line: kind, file, at, the old text and the value used, then the glyph by its name in this font, the master and the element. @param {any} font @param {ProblemPlace} place */
function line(font, { kind, file, at, was, used, glyph, master, point, anchor, component }) {
  const name = glyph === undefined ? '' : /** @type {any} */ (Object.values(font.glyphs).find((/** @type {any} */ g) => g.id === glyph))?.name ?? `NO GLYPH HAS THE ID ${glyph}`;
  const change = was === undefined && used === undefined ? '' : `${JSON.stringify(was)} > ${used}`;
  return [kind, file.replace(/^sources\/StemmaTest-(\w+)\.ufo\//, '$1 '), at.join(' '), change, [name, master, point ?? anchor ?? component].filter(Boolean).join(' ')].join(' | ').replace(/\b[0-9A-Z]{26}\b/g, 'ULID').trimEnd();
}
/** @param {OpeningProblem[]} problems @returns {ProblemPlace[]} */
const placesOf = (problems) => problems.flatMap((p) => p.places ?? assert.fail(`no places: ${JSON.stringify(p)}`));

for (const [what, edits, font] of [...KINDS.map(([what, , edits]) => /** @type {const} */ ([what, edits, createSampleFont])), ...MORE.map(([what, edits]) => /** @type {const} */ ([what, edits, richFont]))]) {
  test(`places: ${what}`, async () => {
    const { session, open, opened, report, rootFS, id } = await openBroken(edits, font());
    const places = placesOf(opened.problems);
    assert.deepEqual(places.map((p) => line(session.font, p)), EXPECTED[what]);
    for (const p of opened.problems) assert.ok(p.places?.length, p.problem);
    // The same files give the same ids, though the open mints some of what the places name.
    const ids = await problemIds(places);
    assert.equal(new Set(ids).size, ids.length);
    assert.deepEqual(await problemIds(placesOf((await open()).problems)), ids);
    // The store's report crosses to the page by a structured clone; what the open answers is printed and compared.
    // Asserted on the copy itself: deepEqual passes over a property that is not enumerable, and a clone drops it.
    const inWorker = (await createProjectStore(rootFS, { remember: true }).load({ projectId: id })).report;
    for (const r of [report, inWorker]) for (const p of structuredClone(r).problems) assert.ok(Object.keys(p).includes('places') && p.places?.length, p.problem);
    assert.doesNotMatch(JSON.stringify(opened), /"places"/);
    for (const p of opened.problems) assert.ok(!Object.keys(p).includes('places'));
  });
}

test('a difference between masters keeps its id when another master is mended, whichever one it is', async () => {
  const [medium, bold] = [`${MEDIUM}glyphs/o.glif`, `${BOLD}glyphs/o.glif`];
  const idsOf = async (/** @type {import('./support/problemKinds.js').Edits} */ edits) => {
    const places = placesOf((await openBroken(edits, richFont())).opened.problems);
    return Object.fromEntries((await problemIds(places)).map((id, i) => [places[i].master, id]));
  };
  const both = await idsOf({ [medium]: noLastPoint, [bold]: noLastPoint });
  assert.deepEqual(Object.keys(both), ['m-medium', 'm-bold']);
  assert.deepEqual(await idsOf({ [bold]: noLastPoint }), { 'm-bold': both['m-bold'] }, 'Medium, the first that differed, is mended');
  assert.deepEqual(await idsOf({ [medium]: noLastPoint }), { 'm-medium': both['m-medium'] });
  // Light, which the others are compared with, is the odd one: mending it mends all three.
  assert.deepEqual(await idsOf({ [`${LIGHT}glyphs/o.glif`]: noLastPoint }), both);
});

test('two glyphs one master lists with one file: each differs by an id of its own, and a bad number in the file is one place', async () => {
  const listed = { [`${BOLD}glyphs/contents.plist`]: (/** @type {string} */ t) => t.replace('>o.glif<', '>n.glif<') }, file = `${BOLD}glyphs/n.glif`;
  const of = async (/** @type {import('./support/problemKinds.js').Edits} */ edits, /** @type {string} */ kind) => problemIds(placesOf((await openBroken({ ...listed, ...edits }, richFont())).opened.problems).filter((p) => p.kind === kind && p.file === file));
  const differ = await of({ [file]: noLastPoint }, 'masters-differ'), unread = await of({ [file]: width }, 'unread');
  assert.equal(differ.length, 2);
  assert.notEqual(differ[0], differ[1]);
  assert.equal(unread.length, 2);
  assert.equal(unread[0], unread[1], 'one fault in one file, said for both glyphs');
});

/** What an import finds, and its places in lines: the same at two imports, with the same ids. @param {(files: any) => Promise<any>} open */
async function imported(open) {
  const lines = [], ids = [];
  for (let k = 0; k < 2; k++) {
    const { files, session } = setup();
    const { problems } = await open(files);
    for (const p of problems) assert.ok(p.places?.length, p.problem);
    lines.push(placesOf(problems).map((p) => line(session.font, p)));
    ids.push(await problemIds(placesOf(problems)));
  }
  assert.deepEqual(ids[0], ids[1]);
  return lines[0];
}

test('places: a folder of UFOs brought in, by the paths it has in the project', async () => {
  const fs = createMemoryFS();
  await saveProject(fs, richFont());
  const root = 'StemmaTest.stemma/sources/';
  /** @type {[string, any][]} */
  const tree = [];
  for (const p of await fs.list(root)) {
    const text = new TextDecoder().decode(await fs.read(p)), at = p.slice(root.length);
    tree.push([at, new TextEncoder().encode(/Light\.ufo\/glyphs\/v\.glif$/.test(p) ? width(text).replace(/<key>com\.stemma\.glyphId<\/key>\s*<string>[^<]*<\/string>/, '') : text)]);
  }
  const want = ['unread | Light glyphs/v.glif | advance width | "1e999" > 0 | v m-light', 'no-glyph-id | Light glyphs/v.glif | lib com.stemma.glyphId |  | v m-light'];
  assert.deepEqual(await imported((files) => files.openFiles({ files: tree, name: 'ufos', discard: true })), want);
  assert.deepEqual(await imported((files) => files.openFiles({ files: tree.map(([p, d]) => [`Family/masters/${p}`, d]), name: 'Family', discard: true })), want, 'wherever the folder had them');
});

test('places: a Glyphs file', async () => {
  const source = `{ .formatVersion = 3; familyName = T; unitsPerEm = 1000; versionMinor = 1OO; stems = (1); fontMaster = ({ id = m1; name = Regular; }, { id = m2; name = Regular; });
kerningLTR = { m1 = { A = { B = 1e999; }; }; m2 = { A = { B = 1e999; }; }; };
glyphs = ({ glyphname = A; unicode = (65,"6S","7S"); partsSettings = ({ name = Height; bottomValue = 1e999; topValue = 1; }); layers = ({ layerId = m1; width = 1e999; }, { layerId = m2; width = 500; }); }, { glyphname = B; layers = ({ layerId = m1; width = 1; }, { layerId = m2; width = 1; }); }); }`;
  assert.deepEqual(await imported((files) => files.openGlyphs({ bytes: new TextEncoder().encode(source), name: 'T.glyphs', discard: true })), [
    'unread | sources/T-Regular.ufo/glyphs/A_.glif | advance width | "Infinity" > 0 | A m1', // read from the file it was converted to
    'no-glyph-id | sources/T-Regular.ufo/glyphs/A_.glif | lib com.stemma.glyphId |  | A m1',
    'no-glyph-id | sources/T-Regular.ufo/glyphs/B_.glif | lib com.stemma.glyphId |  | B m1',
    'export-name | sources/T.designspace | m1 m2 |  |',
    'left-out | T.glyphs | font stems |  |',
    'unread | T.glyphs | glyph A unicode 2 | "6S" > undefined | A',
    'unread | T.glyphs | glyph A unicode 3 | "7S" > undefined | A',
    'unread | T.glyphs | glyph A layer m1 com.stemma.glyphAxes | "1e999" > undefined | A m1',
    'unread | T.glyphs | kerning m1 A B | "1e999" > undefined | m1',
    'unread | T.glyphs | kerning m2 A B | "1e999" > undefined | m2',
    'unread | T.glyphs | master m1 versionMinor | "1OO" > undefined | m1',
    'unread | T.glyphs | master m2 versionMinor | "1OO" > undefined | m2',
  ]);
});

test('places: a Glyphs 2 file, with the text it has', async () => {
  const source = `{ familyName = T; unitsPerEm = 1000; fontMaster = ({ id = m1; ascender = 7OO; customParameters = ({ name = panose; value = (2,x); }); });
glyphs = ({ glyphname = A; unicode = "0041,6S "; layers = ({ layerId = m1; width = 1; }); }); }`;
  const lines = await imported((files) => files.openGlyphs({ bytes: new TextEncoder().encode(source), name: 'T.glyphs', discard: true }));
  assert.deepEqual(lines.filter((l) => l.startsWith('unread')), [
    'unread | T.glyphs | glyph A unicode 2 | "6S " > undefined | A',
    'unread | T.glyphs | master m1 openTypeOS2Panose | "x" > undefined | m1',
    'unread | T.glyphs | master m1 ascender | "7OO" > undefined | m1',
  ]);
});

for (const [format, source] of /** @type {[string, (m: string, a: string, b: string) => string][]} */ ([
  ['3', (m, a, b) => `{ .formatVersion = 3; familyName = T; unitsPerEm = 1000; axes = ({ name = Weight; tag = wght; }); fontMaster = ({ id = m1; name = Light; axesValues = (0); }, { id = m2; name = Bold; axesValues = (${m}); });
instances = ({ name = L; weightClass = 300; axesValues = (0); }, { name = Mid; weightClass = 500; axesValues = (${a}); }, { name = Mid; weightClass = 600; axesValues = (${b}); }, { name = Off; exports = 0; axesValues = (x); }, { name = B; weightClass = 700; axesValues = (100); });
glyphs = ({ glyphname = A; unicode = 65; layers = ({ layerId = m1; width = 1; }, { layerId = m2; width = 500; }); }); }`],
  ['2', (m, a, b) => `{ familyName = T; unitsPerEm = 1000; fontMaster = ({ id = m1; weight = Light; weightValue = 0; }, { id = m2; weight = Bold; weightValue = ${m}; });
instances = ({ name = L; weightClass = Light; interpolationWeight = 0; }, { name = Mid; weightClass = Medium; interpolationWeight = ${a}; }, { name = Mid; weightClass = SemiBold; interpolationWeight = ${b}; }, { name = Off; exports = 0; interpolationWeight = x; }, { name = B; weightClass = Bold; interpolationWeight = 100; });
glyphs = ({ glyphname = A; unicode = 0041; layers = ({ layerId = m1; width = 1; }, { layerId = m2; width = 500; }); }); }`],
])) {
  test(`an axis value that is not a number, of a master or an instance in a Glyphs ${format} file, is replaced and said (#910)`, async () => {
    for (const bad of ['1OO', '1e999']) {
      const s = setup(), opened = await s.files.openGlyphs({ bytes: new TextEncoder().encode(source(bad, bad, bad)), name: 'T.glyphs', discard: true });
      const said = opened.problems.filter((/** @type {any} */ p) => p.places[0].kind === 'unread');
      assert.deepEqual(said.map((/** @type {any} */ p) => p.problem), ['Bold', 'the instance Mid', 'the instance Mid'].map((what) => `${what}: the Weight value was ${bad}, which is not a number a font can hold, and is now 100. Set it again`));
      const at = [['master', 'm2'], ['instance', '2'], ['instance', '3']].map((x) => ({ kind: 'unread', file: 'T.glyphs', at: [...x, ...(format === '3' ? ['axesValues', '1'] : [x[0] === 'master' ? 'weightValue' : 'interpolationWeight'])], was: bad, used: 100 }));
      assert.deepEqual(said.flatMap((/** @type {any} */ p) => p.places), [{ ...at[0], master: 'm2' }, at[1], at[2]]);
      const { masters, designspace } = s.session.font;
      assert.deepEqual(masters.map((/** @type {any} */ m) => m.location), [{ wght: 0 }, { wght: 100 }]);
      assert.deepEqual(designspace.instances.map((/** @type {any} */ i) => i.location.wght.design), [0, 100, 100, 100]);
      assert.deepEqual(designspace.axes.map((/** @type {any} */ a) => [a.minimum, a.default, a.maximum, a.inner.match(/\d+/g)]), [[300, 300, 700, ['300', '0', '700', '100']]], 'no map point is made from a value put in');
      const path = (await s.rootFS.list()).find((/** @type {string} */ p) => p.endsWith('.designspace'));
      assert.doesNotMatch(new TextDecoder().decode(await s.rootFS.read(path)), /NaN|Infinity/);
      await s.run('export variable');
    }
  });
}

test('the third axis of a Glyphs 2 file with no Axes parameter gets 0, so one bad value makes no axis', async () => {
  const source = `{ familyName = T; unitsPerEm = 1000; fontMaster = ({ id = m1; weight = Light; weightValue = 0; }, { id = m2; weight = Bold; weightValue = 200; customValue = 5O; }); glyphs = (); }`;
  const s = setup(), { problems } = await s.files.openGlyphs({ bytes: new TextEncoder().encode(source), name: 'T.glyphs', discard: true });
  assert.deepEqual(problems.map((/** @type {any} */ p) => p.places[0].used), [0]);
  assert.deepEqual(s.session.font.designspace.axes.map((/** @type {any} */ a) => a.tag), ['wght']);
});

test('a bad coordinate of a Glyphs 2 node does not stop the open, as in Glyphs 3', async () => {
  const source = `{ familyName = T; fontMaster = ({ id = m1; weight = Light; }); glyphs = ({ glyphname = A; layers = ({ layerId = m1; width = 1; paths = ({ closed = 1; nodes = ("0 0 LINE", "10 0 LINE", "5O 10 LINE"); }); }); }); }`;
  const { problems } = await setup().files.openGlyphs({ bytes: new TextEncoder().encode(source), name: 'T.glyphs', discard: true });
  assert.deepEqual(problems.flatMap((/** @type {any} */ p) => p.places).filter((/** @type {any} */ p) => p.kind === 'unread').map((/** @type {any} */ p) => [p.at.join(' '), p.used]), [['point id n2 x', 0]]);
});

test('a bad number in a variable font setting is left out and said', async () => {
  const source = `{ .formatVersion = 3; familyName = T; axes = ({ name = Weight; tag = wght; }); fontMaster = ({ id = m1; name = Light; axesValues = (0); }, { id = m2; name = Bold; axesValues = (100); });
instances = ({ name = V; type = variable; customParameters = ({ name = panose; value = (2,x); }); }); glyphs = (); }`;
  const { problems } = await setup().files.openGlyphs({ bytes: new TextEncoder().encode(source), name: 'T.glyphs', discard: true });
  assert.deepEqual(problems.map((/** @type {any} */ p) => [p.problem, p.places]), [['the variable font setting V: the font info openTypeOS2Panose was NaN, which is not a number a font can hold, so it was left out. Set it again', [{ kind: 'unread', file: 'T.glyphs', at: ['instance', '1', 'openTypeOS2Panose'], was: 'x' }]]]);
});

test('places: a compiled font', async () => {
  const { bytes } = /** @type {any} */ ((await compileFonts(createSampleFont(), { format: 'otf' })).fonts[0]);
  const tables = Object.fromEntries(readSfnt(bytes).tables);
  const cff = readCff(tables['CFF ']);
  cff.charStrings[1] = Uint8Array.of(21, 14); // rmoveto with no numbers, endchar
  cff.charset = cff.charset.slice();
  cff.charset.copyWithin(5, 3, 5); // the third glyph takes the second one's name
  tables['CFF '] = writeCff(cff);
  assert.deepEqual(await imported((files) => files.openFont({ bytes: writeSfnt(tables, 'OTTO'), name: 'T.otf', discard: true })), [
    ...['.notdef _notdef', 'n n', 'o o', 'o.1 o.1'].map((x) => x.split(' ')).map(([name, file]) => `no-glyph-id | Light glyphs/${file}.glif | lib com.stemma.glyphId |  | ${name} StemmaTest-Light`),
    'left-out | T.otf | hints |  |',
    'changed | T.otf | glyph 1 |  | n',
    'changed | T.otf | glyph name 3 |  | o.1',
  ]);
});

test('an open makes no id, and a font with nothing wrong has no places', async () => {
  const { subtle } = globalThis.crypto, own = subtle.digest;
  const broken = await openBroken({ [N]: width }), clean = await openBroken({ 'settings/font.json': (t) => `${t} ` });
  let digests = 0;
  Object.defineProperty(subtle, 'digest', { value: (/** @type {any} */ ...args) => { digests++; return own.apply(subtle, args); }, configurable: true });
  try {
    assert.deepEqual((await clean.open()).problems, []);
    const usual = digests; // the digest of the font, for the session's script
    assert.equal(placesOf((await broken.open()).problems).length, 1);
    assert.equal(digests, 2 * usual);
  } finally { delete /** @type {any} */ (subtle).digest; }
});

// ---------------------------------------------------------------- a maker that is not written yet

/**
 * The object literals in some code that say a problem and give no places. Text, templates, comments and a literal that takes a value apart are skipped.
 * @param {string} code @returns {string[]} each literal's first characters
 */
function withoutPlaces(code) {
  const found = [], token = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`|\$\{|[{}]|\b(problem|places)\b(?=\s*[:,}])|(\.problem\s*=(?![=>]))/g;
  /** @type {{ at: number, says: boolean, gives: boolean, inText: boolean }[]} */
  const open = [];
  for (let m; (m = token.exec(code));) {
    const top = open.at(-1);
    if (m[0] === '`') {
      const text = /(?:\\[\s\S]|\$(?!\{)|[^`\\$])*/y; // to the end of the template, or to its next ${
      text.lastIndex = token.lastIndex;
      token.lastIndex += /** @type {RegExpExecArray} */ (text.exec(code))[0].length;
      if (code[token.lastIndex] === '`') token.lastIndex++;
    } else if (m[0] === '{' || m[0] === '${') open.push({ at: m.index, says: false, gives: false, inText: m[0] === '${' });
    else if (m[0] === '}') {
      const done = open.pop();
      if (done?.says && !done.gives && !done.inText && !/^\s*=[^=>]/.test(code.slice(m.index + 1, m.index + 9))) found.push(code.slice(done.at, done.at + 90));
      if (done?.inText) {
        const text = /(?:\\[\s\S]|\$(?!\{)|[^`\\$])*/y;
        text.lastIndex = token.lastIndex;
        token.lastIndex += /** @type {RegExpExecArray} */ (text.exec(code))[0].length;
        if (code[token.lastIndex] === '`') token.lastIndex++;
      }
    } else if (top && m[1] === 'problem' && !/\.\s*$/.test(code.slice(0, m.index))) top.says = true;
    else if (top && m[1] === 'places') top.gives = !/^\s*:\s*\[\s*\]/.test(code.slice(token.lastIndex)); // an empty list is none
    else if (m[2]) found.push(code.slice(m.index, m.index + 90)); // set apart from its places: one literal is to say both
  }
  return found;
}

test('every maker of a problem gives its places, also one written after this test', () => {
  assert.equal(withoutPlaces('report.problems.push({ file, problem: `lists ${[{ a: 1 }].map((x) => `${x}`)} } {`, fix: "}" });').length, 1);
  assert.equal(withoutPlaces('const f = (problem) => ({ ...(file ? { file } : {}), problem });').length, 1);
  for (const maker of ['out.push({ problem, places: [] });', 'out.push({ places: [ ], problem });', 'const p = { file }; p.problem = `a`; out.push(p);', 'Object.assign(p, { problem: `a` });', 'out.push(Object.assign({ file }, { problem }, {}));']) assert.equal(withoutPlaces(maker).length, 1, maker);
  assert.deepEqual(withoutPlaces('/* { problem: 1 } */ out.push({ problem: `a ${b} c`, places: [{ kind, file, at: [] }] }); f(p.problem, { a });'), []);
  assert.deepEqual(withoutPlaces('const { info, problem } = f(); g(`${problem}.`);'), []);
  const store = new URL('../src/store/', import.meta.url);
  const files = readdirSync(store, { recursive: true }).map(String).filter((f) => f.endsWith('.js') && f !== 'openingReport.js'); // it only reads them
  let makers = 0;
  for (const f of files) {
    const code = readFileSync(new URL(f, store), 'utf8');
    makers += code.match(/\bplaces: /g)?.length ?? 0;
    // A checkpoint that is not whole is a line of the checkpoints command's list (#889), not something an open found.
    const found = withoutPlaces(code).filter((m) => !(f === 'checkpointFiles.js' && m.startsWith("{ file, problem: 'This checkpoint is not whole")));
    assert.deepEqual(found, [], `src/store/${f}: a problem without its places (src/core/problemIds.js)`);
  }
  assert.ok(makers > 25, `${makers}`);
  // The two makers outside the store, by name, since the rest of these files say other problems.
  for (const [file, name] of [['core/smart.js', 'smartProblems'], ['export/compile.js', 'exportNameProblems']]) {
    const body = new RegExp(`export function ${name}\\([\\s\\S]*?\\n}\\n`).exec(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'))?.[0] ?? '';
    assert.match(body, /places: /);
    assert.deepEqual(withoutPlaces(body), [], file);
  }
});
