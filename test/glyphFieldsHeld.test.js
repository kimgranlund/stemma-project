// A glyph's own fields are read from the file that holds its id, whatever order or default master another program gave the sources (#1033).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { LABEL_COLORS } from '../src/core/glyphProperties.js';
import { createSession } from '../src/agent/session.js';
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
  const color = (/** @type {string} */ x) => x.replace(/<\/outline>[^]*<\/glyph>/, `</outline>\n\t<lib>\n\t\t<dict>\n\t\t\t<key>public.markColor</key>\n\t\t\t<string>${LABEL_COLORS[5]}</string>\n\t\t</dict>\n\t</lib>\n</glyph>`);
  const noted = (/** @type {Map<string, any>} */ files, /** @type {RegExp} */ what) => [...files].filter(([p]) => p.endsWith('/v.glif')).flatMap(([p, x]) => [...x.matchAll(what)].map((m) => [/-(\w+)\.ufo/.exec(p)?.[1], m[1]])).sort();
  const NOTE = /<note>(.*?)<\/note>/g, COLOR = /<key>public\.markColor<\/key>\s*<string>(.*?)<\/string>/g;
  for (const [theirs, is, notes, colors = ['Bold', 'Light']] of /** @type {[(x: string) => string, any, string[][], string[]?][]} */ ([
    [(x) => `${x}\n`, {}, [['Bold', 'A note'], ['Medium', 'Third']], ['Bold']],
    [note('Theirs'), { note: 'Theirs' }, [['Bold', 'Theirs'], ['Light', 'A note'], ['Medium', 'Third']]],
    [color, { label: 5 }, [['Bold', 'A note'], ['Light', 'A note'], ['Medium', 'Third']]],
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
    assert.deepEqual([ufoExtra, lib], [undefined, undefined], 'the layer of the source gives them up');
    const { files } = writeSources(font, 'S');
    assert.deepEqual(noted(files, NOTE), notes);
    assert.deepEqual(noted(files, COLOR).map(([name]) => name), colors);
  }
});
