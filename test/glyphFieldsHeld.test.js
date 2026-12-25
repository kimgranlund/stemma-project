// A glyph's own fields are read from the file that holds its id, whatever order or default master another program gave the sources (#1033).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { LABEL_COLORS } from '../src/core/glyphProperties.js';
import { createSession } from '../src/agent/session.js';
import { createMemoryFS } from '../src/store/fs.js';
import { loadProject } from '../src/store/project.js';
import { readSources, writeSources } from '../src/store/ufo.js';

const OWN = { id: 'gV', axes: [{ name: 'Fat', min: 0, max: 100 }], tags: ['mine'], note: 'A note', label: 3 };
/** Light (the default), Bold and Medium; v with fields of its own, and without the layers named. @param {string[]} [without] */
function family(without = []) {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.tools.edit([{ op: 'addMaster', args: { name: 'Medium', location: { wght: 500 }, copy: 'interpolate' } }], { why: 'Test' });
  const font = structuredClone(s.font);
  Object.assign(font.glyphs.v, structuredClone(OWN));
  const ids = Object.fromEntries(font.masters.map((/** @type {any} */ m) => [m.name, m.id]));
  for (const name of without) delete font.glyphs.v.layers[ids[name]];
  return writeSources(font, 'S');
}
/** Its sources in another order, with another default where it is given. @param {ReturnType<typeof family>} was @param {string[]} order @param {number} [dflt] */
function listed({ files, designspace }, order, dflt) {
  const text = files.get(designspace), all = text.match(/ *<source [^]*?<\/source>\n/g);
  let next = text.replace(all.join(''), order.map((n) => all.find((/** @type {string} */ x) => x.includes(`stylename="${n}"`))).join(''));
  if (dflt) next = next.replace(/default="\d+"/, `default="${dflt}"`);
  return { files: new Map([...files, [designspace, next]]), designspace };
}
const own = (/** @type {any} */ g) => Object.fromEntries(Object.keys(OWN).map((k) => [k, g[k]]));
const count = (/** @type {Map<string, any>} */ files, /** @type {RegExp} */ what) => [...files].filter(([p, x]) => p.endsWith('/v.glif') && what.test(x)).length;

test('a glyph the default master does not draw keeps its id and fields when the sources are listed in another order', () => {
  const was = family(['Light']);
  for (const order of [['Light', 'Bold', 'Medium'], ['Light', 'Medium', 'Bold'], ['Medium', 'Bold', 'Light'], ['Bold', 'Light', 'Medium']]) {
    let at = listed(was, order);
    for (const round of [1, 2]) {
      const { font, report } = readSources(at.files, at.designspace), what = `${order}, open ${round}`;
      assert.deepEqual(own(font.glyphs.v), OWN, what);
      assert.deepEqual(report.problems, [], what);
      at = writeSources(font, 'S');
      // One file holds them after a save, once.
      for (const part of [/gV/, /<note>/, /public\.markColor/]) assert.equal(count(at.files, part), 1, `${what}: ${part}`);
      for (const x of at.files.values()) assert.ok((String(x).match(/<note>/g) ?? []).length < 2, what);
    }
  }
});

test('glyphs keep their ids and fields when another program makes another master the default', () => {
  const was = family();
  for (const [name, at] of /** @type {[string, number][]} */ ([['Bold', 700], ['Medium', 500]])) {
    const { font } = readSources(listed(was, ['Light', 'Bold', 'Medium'], at).files, was.designspace);
    assert.equal(font.masters.find((/** @type {any} */ m) => m.id === font.defaultMaster).name, name);
    assert.deepEqual(own(font.glyphs.v), OWN, name);
    const { files } = writeSources(font, 'S');
    for (const part of [/gV/, /<note>/, /public\.markColor/]) assert.equal(count(files, part), 1, `${name}: ${part}`);
  }
});

test('what the file of the new source says for itself comes first, and every other keeps its own', () => {
  const note = (/** @type {string} */ words) => (/** @type {string} */ x) => x.replace(/(<advance[^>]*\/>)/, `$1\n\t<note>${words}</note>`);
  const color = (/** @type {string} */ value) => (/** @type {string} */ x) => x.replace(/<\/outline>[^]*<\/glyph>/, `</outline>\n\t<lib>\n\t\t<dict>\n\t\t\t<key>public.markColor</key>\n\t\t\t<string>${value}</string>\n\t\t</dict>\n\t</lib>\n</glyph>`);
  const noted = (/** @type {Map<string, any>} */ files, /** @type {RegExp} */ what) => [...files].filter(([p]) => p.endsWith('/v.glif')).flatMap(([p, x]) => [...x.matchAll(what)].map((m) => [/-(\w+)\.ufo/.exec(p)?.[1], m[1]])).sort();
  const NOTE = /<note>(.*?)<\/note>/g, COLOR = /<key>public\.markColor<\/key>\s*<string>(.*?)<\/string>/g;
  for (const [theirs, is, notes, colors] of /** @type {[(x: string) => string, any, string[][], string[]][]} */ ([
    [(x) => `${x}\n`, {}, [['Bold', 'A note'], ['Medium', 'Third']], ['Bold']],
    [note('Theirs'), { note: 'Theirs' }, [['Bold', 'Theirs'], ['Light', 'A note'], ['Medium', 'Third']], ['Bold']],
    [color(LABEL_COLORS[5]), { label: 5 }, [['Bold', 'A note'], ['Medium', 'Third']], ['Bold', 'Light']],
    // One that is no label is the layer's own, and no label is written over it.
    [color('0.1,0.2,0.3,1'), { label: undefined }, [['Bold', 'A note'], ['Medium', 'Third']], ['Bold', 'Light']],
  ])) {
    const moved = listed(family(), ['Light', 'Bold', 'Medium'], 700);
    for (const [name, change] of /** @type {[string, (x: string) => string][]} */ ([['Bold', theirs], ['Medium', note('Third')]])) {
      const path = [...moved.files.keys()].find((p) => p.endsWith(`${name}.ufo/glyphs/v.glif`)) ?? '', was = moved.files.get(path);
      moved.files.set(path, change(was));
      assert.notEqual(moved.files.get(path), was);
    }
    const { font } = readSources(moved.files, moved.designspace);
    assert.deepEqual(own(font.glyphs.v), { ...OWN, ...is });
    const { ufoExtra, lib } = font.glyphs.v.layers[font.defaultMaster];
    assert.deepEqual([ufoExtra, lib], [undefined, Object.hasOwn(is, 'label') && is.label == null ? { 'public.markColor': '0.1,0.2,0.3,1' } : undefined], 'the layer of the source gives up what the glyph has');
    const { files } = writeSources(font, 'S');
    assert.deepEqual(noted(files, NOTE), notes);
    assert.deepEqual(noted(files, COLOR).map(([name]) => name), colors);
  }
});

/** A family's files with the lib and ids of its glyphs as given, by file. @param {ReturnType<typeof family>} was @param {Record<string, (x: string) => string>} changes */
const withFiles = (was, changes) => ({ ...was, files: new Map([...was.files].map(([p, x]) => { const k = Object.keys(changes).find((e) => p.endsWith(`-${e}.glif`)); return [p, k ? changes[k](x) : x]; })) });
const idOf = (/** @type {string} */ id) => (/** @type {string} */ x) => { const bare = x.replace(/\s*<key>com\.stemma\.glyphId<\/key>\s*<string>.*?<\/string>/, ''); return id ? (/<dict>/.test(bare) ? bare.replace('<dict>', `<dict><key>com.stemma.glyphId</key><string>${id}</string>`) : bare.replace('</glyph>', `<lib><dict><key>com.stemma.glyphId</key><string>${id}</string></dict></lib></glyph>`)) : bare; };

test('the id of the source is taken before another, then the first one listed, and a copy of another glyph\'s is not', () => {
  const read = (/** @type {Record<string, string>} */ ids, without = /** @type {string[]} */ ([])) => readSources(...(/** @type {[any, string]} */ (Object.values(withFiles(family(without), Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, idOf(id)])))))));
  const own = read({ 'Light.ufo/glyphs/v': 'gA', 'Bold.ufo/glyphs/v': 'gB' });
  assert.deepEqual([own.font.glyphs.v.id, own.idsIn.size], ['gA', 0]);
  const two = read({ 'Light.ufo/glyphs/v': '', 'Bold.ufo/glyphs/v': 'gB', 'Medium.ufo/glyphs/v': 'gM' });
  assert.deepEqual([two.font.glyphs.v.id, [...two.idsIn].map(([n, m]) => [n, two.font.masters.find((/** @type {any} */ x) => x.id === m).name])], ['gB', [['v', 'Bold']]]);
  // v has gV in its own source, Bold; o's copy of it in Bold is not o's, though o is read first.
  const copy = read({ 'Light.ufo/glyphs/o': '', 'Bold.ufo/glyphs/o': 'gV' }, ['Light']);
  assert.deepEqual([copy.font.glyphs.o.id, copy.font.glyphs.v.id, copy.font.glyphs.o.tags], [undefined, 'gV', undefined]);
});

test('the code points are those of the source, and a repeated id is placed in the file it is read from', async () => {
  const other = withFiles(family(), { 'Light.ufo/glyphs/v': (x) => idOf('')(x).replace(/<unicode hex="\w+"\/>/, '<unicode hex="0057"/>') });
  const files = new Map(other.files).set(other.designspace, other.files.get(other.designspace));
  files.set([...files.keys()].find((p) => p.endsWith('Bold.ufo/glyphs/v.glif')) ?? '', idOf('gV')(files.get([...files.keys()].find((p) => p.endsWith('Bold.ufo/glyphs/v.glif')) ?? '')));
  assert.deepEqual([readSources(files, other.designspace).font.glyphs.v.unicodes, readSources(files, other.designspace).font.glyphs.v.id], [[0x57], 'gV']);
  // Two glyphs whose sources have no id, and one id in both of their other files.
  const both = withFiles(family(), { 'Light.ufo/glyphs/v': idOf(''), 'Light.ufo/glyphs/o': idOf(''), 'Bold.ufo/glyphs/v': idOf('gX'), 'Bold.ufo/glyphs/o': idOf('gX') });
  const { font, report } = await loadProject(createMemoryFS([...both.files].map(([p, x]) => [p, new TextEncoder().encode(x)])));
  const place = report.problems.flatMap((/** @type {any} */ p) => p.places ?? []).find((/** @type {any} */ p) => p.kind === 'repeated-glyph-id');
  assert.match(place.file, /Bold\.ufo\/glyphs\/[ov]\.glif$/);
  assert.notEqual(font.glyphs.o.id, font.glyphs.v.id);
});
