// Font info that a font's tables cannot hold is refused by its key, its value and where it is (#966,
// src/export/infoLimits.js), and what the libs of a designspace hold of another type is said (src/store/designspaceLib.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryFS } from '../src/store/fs.js';
import { loadProject, saveProject } from '../src/store/project.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { compileFonts } from '../src/export/compile.js';
import { makeName } from '../src/export/tables.js';
import { compileVariable } from '../src/export/variable.js';
import { variableFontPlan } from '../src/export/variableFonts.js';
import { skipExportGlyphs } from '../src/export/sources.js';
import { readGlyphs } from '../src/store/glyphsApp/readGlyphs.js';
import { refuseDamage, unreadableProblem } from '../src/store/unreadable.js';
import { toText } from '../src/formats/filePaths.js';

const list = (/** @type {number[]} */ ...values) => `<array>${values.map((v) => (Number.isInteger(v) ? `<integer>${v}</integer>` : `<real>${v}</real>`)).join('')}</array>`;
const whole = (/** @type {number} */ v) => `<integer>${v}</integer>`;
const entry = (/** @type {string} */ key, /** @type {string} */ value) => `<key>${key}</key>${value}`;

/** The sample font opened from files changed by hand. @param {{ ufo?: string, bold?: string, lib?: string, own?: string }} put entries for each master's font info, for Bold's, for the designspace's lib and for its variable font's */
async function opened({ ufo = '', bold = '', lib, own }) {
  const fs = createMemoryFS();
  await saveProject(fs, createSampleFont());
  for (const [path, data] of [...fs.files]) {
    const text = () => /** @type {string} */ (toText(data));
    if (path.endsWith('.ufo/fontinfo.plist')) await fs.write(path, text().replace('<dict>', `<dict>${ufo}${path.includes('Bold') ? bold : ''}`));
    if (path.endsWith('.designspace')) {
      const vf = own === undefined ? '' : `<variable-fonts><variable-font name="VF"><axis-subsets><axis-subset name="Weight"/></axis-subsets><lib><dict>${own}</dict></lib></variable-font></variable-fonts>`;
      await fs.write(path, text().replace('</designspace>', `${vf}${lib === undefined ? '' : `<lib><dict>${lib}</dict></lib>`}</designspace>`));
    }
  }
  const { font, report } = await loadProject(fs);
  return { fs, font, said: report.problems };
}
const reasons = async (/** @type {any} */ font) => (await compileFonts(font, { format: 'ttf', masters: true })).failed.map((/** @type {any} */ f) => f.reason);

/** A table of a font, by its tag. @param {Uint8Array} font @param {string} tag */
function tableOf(font, tag) {
  const view = new DataView(font.buffer, font.byteOffset, font.byteLength);
  for (let at = 12; at < 12 + 16 * view.getUint16(4); at += 16) if (String.fromCharCode(...font.subarray(at, at + 4)) === tag) return font.subarray(view.getUint32(at + 8), view.getUint32(at + 8) + view.getUint32(at + 12));
  throw new Error(tag);
}

test('a value that no font can hold is refused by its key, from a UFO and from the variable font\'s own font info (#966)', async () => {
  for (const [key, value, why] of [
    ['openTypeOS2Selection', list(1.5, -3, 7, 99), 'is 1.5, -3, 99, and a font holds bits from 0 to 15 there'],
    ['openTypeHeadFlags', list(44), 'is 44, and a font holds bits from 0 to 15'], ['openTypeOS2Type', list(16), 'is 16, and a font holds bits from 0 to 15'],
    ['openTypeOS2UnicodeRanges', list(128), 'is 128, and a font holds bits from 0 to 127'], ['openTypeOS2CodePageRanges', list(64), 'is 64, and a font holds bits from 0 to 63'],
    ['openTypeOS2Panose', list(5), 'is a list of 1, and a font holds ten whole numbers'], ['openTypeOS2Panose', list(2, 0, 0, 0, 0, 0, 0, 0, 0, 256), 'is 256, and a font holds ten whole numbers from 0 to 255'],
    ['openTypeOS2FamilyClass', list(128, 0), 'is 128, and a font holds a class'], ['openTypeOS2FamilyClass', list(1, 2, 3), 'is a list of 3, and a font holds a class'], ['openTypeOS2FamilyClass', list(1, 256), 'is 256, and a font holds a class'],
    ['openTypeOS2WinAscent', whole(70000), 'is 70000, and a font holds a whole number from 0 to 65535'], ['openTypeOS2TypoAscender', whole(-40000), 'is -40000, and a font holds a whole number from -32768 to 32767'],
    ['openTypeHeadLowestRecPPEM', '<real>6.5</real>', 'is 6.5, and'], ['openTypeOS2VendorID', '<string>é</string>', 'is é, and a font holds four printable letters of ASCII'], ['openTypeOS2VendorID', '<string>A\tB</string>', 'is A\tB, and a font holds four printable'],
  ]) {
    const ufo = await opened({ ufo: entry(key, value) }), said = await reasons(ufo.font);
    assert.equal(said.length, 2, key);
    for (const r of said) assert.ok(r.includes(`${key} in the font info ${why}`), r);
    await assert.rejects(compileVariable(ufo.font), (/** @type {Error} */ e) => e.message.includes(`export variable: font info that cannot be written: ${key} in the font info of Light ${why}`), key);
    // The font each master gives has nothing wrong with it, so the masters export.
    const { font, said: problems } = await opened({ lib: entry('public.fontInfo', `<dict>${entry(key, value)}</dict>`) });
    assert.deepEqual([problems, await reasons(font)], [[], []], 'nothing here is of another type');
    await assert.rejects(compileVariable(font), (/** @type {Error} */ e) => e.message.includes(`${key} in the variable font's own font info (public.fontInfo) ${why}`), key);
  }
});

test('what a font can just hold is written where it belongs (#966)', async () => {
  const edge = [['openTypeOS2Selection', list(7, 15)], ['openTypeHeadFlags', list(0, 15)], ['openTypeOS2UnicodeRanges', list(0, 127)], ['openTypeOS2CodePageRanges', list(63)], ['openTypeOS2Panose', `<array><real>255.0</real>${[1, 2, 3, 4, 5, 6, 7, 8, 0].map(whole).join('')}</array>`],
    ['openTypeOS2FamilyClass', '<array><real>8.0</real><integer>2</integer></array>'], ['openTypeOS2WinAscent', whole(65535)], ['openTypeOS2VendorID', '<string>AB  é</string>']].map(([k, v]) => entry(k, v)).join('');
  for (const { font } of [await opened({ ufo: edge }), await opened({ lib: entry('public.fontInfo', `<dict>${edge}</dict>`) })]) {
    const built = (await compileVariable(font)).font.bytes, os2 = tableOf(built, 'OS/2'), head = tableOf(built, 'head'), at = (/** @type {number} */ i) => os2[i] * 256 + os2[i + 1];
    assert.equal(os2.length, 96);
    assert.deepEqual([...os2.subarray(32, 42)], [255, 1, 2, 3, 4, 5, 6, 7, 8, 0]);
    assert.deepEqual([at(30), os2[45], os2[54], String.fromCharCode(...os2.subarray(58, 62)), at(62), at(74), os2[82], head[16] * 256 + head[17]], [0x802, 1, 0x80, 'AB  ', 0x8080 | (at(62) & 0x40), 65535, 0x80, 0x8001]);
  }
  // An empty list is as if it were not there, but for the bits, where it sets none.
  const { font } = await opened({ ufo: ['openTypeOS2Panose', 'openTypeOS2FamilyClass', 'openTypeOS2Type', 'openTypeHeadFlags'].map((k) => entry(k, '<array/>')).join('') });
  const { bytes } = (await compileVariable(font)).font, os2 = tableOf(bytes, 'OS/2');
  assert.deepEqual([os2.length, ...os2.subarray(32, 42), os2[8], os2[9], ...tableOf(bytes, 'head').subarray(16, 18)], [96, ...new Array(10).fill(0), 0, 0, 0, 0]);
});

test('what makes a number too large is named, not the sound value beside it (#966)', async () => {
  for (const [put, why, never] of /** @type {[string, RegExp, RegExp][]} */ ([
    [entry('openTypeOS2TypoLineGap', whole(-1000)), /the ascender and openTypeOS2TypoLineGap \(-1000\) together make openTypeOS2WinAscent -\d+, and a font holds a whole number from 0/, /the ascender makes/],
    [entry('openTypeOS2TypoLineGap', '<real>-1000.0</real>'), /openTypeOS2TypoLineGap \(-1000\) together make/, /object/],
    [entry('openTypeOS2TypoLineGap', whole(32500)), /openTypeOS2TypoLineGap \(32500\) together make openTypeHheaAscender 33\d+/, /the ascender makes/],
    [entry('openTypeOS2TypoLineGap', whole(40000)), /openTypeOS2TypoLineGap in the font info (of Light )?is 40000/, /ascender/],
    [entry('postscriptUnderlineThickness', whole(40000)), /postscriptUnderlineThickness in the font info (of Light )?is 40000/, /Strikeout/],
    [entry('openTypeOS2SubscriptXSize', whole(40000)), /openTypeOS2SubscriptXSize in the font info (of Light )?is 40000/, /Superscript/],
    [entry('italicAngle', '<real>-88.5</real>'), /the italicAngle makes the slope of the caret 38188, and a font holds a whole number from -32768 to 32767/, /sfnt/],
    [entry('openTypeNameLicense', `<string>${'x'.repeat(40000)}</string>`), /too long for its name table, where each begins within 65535 bytes and is no longer than that: they take \d+\. The longest is openTypeNameLicense, of 40000 letters/, /sfnt/],
    // Each of these would fit alone.
    [['License', 'Description', 'Designer'].map((k, i) => entry(`openTypeName${k}`, `<string>${'x'.repeat(30000 - i)}</string>`)).join(''), /The longest is openTypeNameLicense, of 30000 letters/, /sfnt/],
  ])) {
    const { font } = await opened({ ufo: put }), said = await reasons(font);
    assert.equal(said.length, 2);
    said.push(await compileVariable(font).then(() => 'built', (/** @type {Error} */ e) => e.message));
    for (const r of said) { assert.match(r, why); assert.doesNotMatch(r, never); }
  }
  // The last name may end past the limit, as long as it begins within it.
  const long = 'x'.repeat(32000);
  assert.equal(makeName({ 13: long, 14: long }).length, 6 + 2 * 12 + 128000);
  assert.throws(() => makeName({ 13: long, 14: long, 16: 'Family' }), /they take 128012/);
  assert.throws(() => makeName({ 13: 'short' }, [{ nameID: 13, platformID: 3, encodingID: 1, languageID: 0x409, string: 'x'.repeat(40000) }]), /The longest is name 13 of features\.fea, of 40000 letters/);
});

test('a metric past what a font holds is said once, by its name, and so is a number of a master the variable font varies to (#966)', async () => {
  const { font } = await opened({}), tall = { ...font, masters: font.masters.map((/** @type {any} */ m) => ({ ...m, ascender: 70000, metrics: { ...m.metrics, ascender: 70000 } })) };
  for (const r of await reasons(tall)) assert.equal(r.split('70000').length, 2, r);
  for (const r of await reasons(tall)) assert.match(r, /the ascender makes openTypeHheaAscender 70000, and a font holds a whole number/);
  const bold = await opened({ bold: entry('openTypeOS2WinAscent', whole(70000)) });
  await assert.rejects(compileVariable(bold.font), /openTypeOS2WinAscent in the font info of Bold is 70000/);
  // What the variable font takes from its default master alone is not asked of the others.
  const unused = await opened({ bold: entry('openTypeHeadLowestRecPPEM', '<real>6.5</real>') });
  assert.ok((await compileVariable(unused.font)).font.bytes.length);
});

test('the open says what the libs of a designspace hold of another type, a save keeps it, and a CI export fails (#966)', async () => {
  const info = (/** @type {string} */ inside) => entry('public.fontInfo', `<dict>${inside}</dict>`), text = '<string>2</string>';
  for (const [put, why] of /** @type {[any, string][]} */ ([
    [{ lib: info(entry('openTypeOS2Panose', text)) }, 'has an entry in its lib that an export cannot use: public.fontInfo with openTypeOS2Panose is a text, not a list of numbers'],
    [{ own: info(entry('openTypeOS2Panose', text)) }, 'has an entry in the lib of the variable font VF that an export cannot use: public.fontInfo with openTypeOS2Panose is a text, not a list of numbers'],
    [{ lib: info(entry('openTypeOS2WinAscent', '<integer>7OO</integer>')) }, 'openTypeOS2WinAscent is 7OO, not a number a font can hold'],
    [{ lib: entry('public.fontInfo', text) }, 'public.fontInfo is a text, not a dictionary'],
    [{ lib: entry('public.skipExportGlyphs', whole(5)) }, 'public.skipExportGlyphs is a number, not a list'],
  ])) {
    const { fs, font, said } = await opened(put);
    assert.equal(said.length, 1, JSON.stringify(said));
    assert.ok(said[0].problem.includes(why), said[0].problem);
    assert.throws(() => refuseDamage('variable', said), (/** @type {Error} */ e) => e.message.includes(why));
    // Its place is the way to it in the file, with the text there.
    const [{ kind, at, ...place }] = said[0].places ?? [];
    assert.deepEqual([said[0].places?.length, kind, at.slice(0, at.indexOf('lib') + 1)], [1, 'unread', put.own ? ['variable-fonts', 'variable-font', 'lib'] : ['lib']]);
    assert.ok(put.lib?.includes(whole(5)) || place.was, 'the text it has');
    await saveProject(fs, font);
    const again = await loadProject(fs);
    assert.deepEqual(again.report.problems.map((/** @type {any} */ p) => p.problem), said.map((p) => p.problem), 'and says it again');
  }
  // No export reads a list of glyphs from the lib of one variable font.
  assert.deepEqual((await opened({ own: entry('public.skipExportGlyphs', whole(5)) })).said, []);
  // With a text for a list, the variable font says so instead of stopping inside the code.
  const { font } = await opened({ own: info(entry('openTypeOS2Panose', text)) });
  await assert.rejects(compileVariable(font, { fontInfo: variableFontPlan(font).fonts[0].fontInfo }), /openTypeOS2Panose in the variable font's own font info \(public\.fontInfo\) is no list, and a font holds ten/);
  const named = await opened({ lib: info(entry('openTypeNamePreferredSubfamilyName', whole(5))) });
  await assert.rejects(compileVariable(named.font), /openTypeNamePreferredSubfamilyName in .* is no text/);
});

test('one entry of public.skipExportGlyphs that is no name leaves the others in force (#966)', async () => {
  const { font, said } = await opened({ lib: entry('public.skipExportGlyphs', '<array><string>n</string><integer>5</integer></array>') });
  assert.deepEqual(said, []);
  assert.ok(skipExportGlyphs(font).has('n'));
  const all = createSampleFont(), count = async (/** @type {any} */ f) => { const maxp = tableOf((await compileVariable(f)).font.bytes, 'maxp'); return maxp[4] * 256 + maxp[5]; };
  assert.equal(await count(font), await count(all) - 1);
});

test('a CI refusal names every entry of a file, where the open counts those past five (#966)', async () => {
  const keys = ['Ascender', 'Descender', 'LineGap', 'CaretSlopeRise', 'CaretSlopeRun', 'CaretOffset'].map((k) => `openTypeHhea${k}`);
  const texts = keys.map((k) => entry(k, '<string>1</string>')).join('');
  for (const put of [{ bold: texts }, { lib: entry('public.fontInfo', `<dict>${texts}</dict>`) }]) {
    const { said } = await opened(put);
    assert.equal(said.length, 1);
    assert.ok(said[0].problem.includes('; and 1 more') && !said[0].problem.includes('CaretOffset'), said[0].problem);
    assert.throws(() => refuseDamage('otf', said), (/** @type {Error} */ e) => keys.every((k) => e.message.includes(`${k} is a text, not a number`)));
  }
  // The numbers of one glyph too, where it names three.
  const glyph = unreadableProblem('n', 'Light', ['a', 'b', 'c', 'd'].map((what) => ({ what, value: 'NaN', at: [what] })), 'n.glif');
  assert.throws(() => refuseDamage('otf', [glyph]), /and 1 more\..* The others: d was NaN and was left out/);
});

test('a Glyphs custom parameter of another type is named as Glyphs has it, and the font\'s own value stands (#966)', () => {
  const param = (/** @type {string} */ value) => `customParameters = ({ name = fsType; value = ${value}; });`;
  const glyphs = (/** @type {string} */ font, /** @type {string} */ master) => readGlyphs(`{ .formatVersion = 3; familyName = T; unitsPerEm = 1000; ${font} fontMaster = ({ id = m1; name = Light; ${master} }); glyphs = (); }`);
  const type = (/** @type {any} */ r) => /openTypeOS2Type<\/key>\s*<array>([\s\S]*?)<\/array>/.exec([...r.tree].find(([p]) => p.endsWith('fontinfo.plist'))[1])?.[1].replace(/\s/g, '');
  const family = glyphs(param('3'), ''), own = glyphs(param('(2)'), param('3'));
  assert.deepEqual(family.report.unreadable.map((/** @type {any} */ p) => p.problem), ['the font: the custom parameter fsType is a number, not a list of numbers, so it was left out. Mend it in Glyphs and open the file again']);
  assert.deepEqual(own.report.unreadable.map((/** @type {any} */ p) => p.problem), ['Light: the custom parameter fsType is a number, not a list of numbers, so it was left out. Mend it in Glyphs and open the file again']);
  assert.deepEqual([type(family), type(own)], ['<integer>3</integer>', '<integer>2</integer>'], 'what Glyphs has with none, and what the font says');
  const setting = readGlyphs(`{ .formatVersion = 3; familyName = T; unitsPerEm = 1000; axes = ({ name = Weight; tag = wght; }); fontMaster = ({ axesValues = (100); id = m1; name = Light; }, { axesValues = (200); id = m2; name = Bold; }); instances = ({ name = Regular; type = variable; ${param('3')} }); glyphs = (); }`);
  assert.deepEqual(setting.report.unreadable.map((/** @type {any} */ p) => p.problem), ['the variable font setting Regular: the custom parameter fsType is a number, not a list of numbers, so it was left out. Mend it in Glyphs and open the file again']);
  assert.ok(!String([...setting.tree].find(([p]) => p.endsWith('.designspace'))[1]).includes('openTypeOS2Type'));
});
