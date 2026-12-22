// Every variable font a designspace describes (issue #236): a <variable-fonts> element, as in Mutator
// Sans (LettError/mutatorSans), and one font per value of a discrete axis, each named and split as
// fontTools 4.69.1 and fontmake 3.12.2 do (src/export/variableFonts.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readSources } from '../src/store/ufo.js';
import { shaper } from './support/harfbuzz.js';
import { variableFontPlan, plannedVariableFiles, compileVariableFonts } from '../src/export/variableFonts.js';
import { compileVariable } from '../src/export/variable.js';
import { readSfnt } from '../src/export/sfnt.js';
import { readGlyphs } from '../src/store/glyphsApp/readGlyphs.js';
import { writeGlyphs } from '../src/store/glyphsApp/writeGlyphs.js';
import { writeSources } from '../src/store/ufo.js';
import { registry } from '../src/kernel/index.js';
import { runStepsOnFont } from '../src/core/compose.js';

const enc = (s) => new TextEncoder().encode(s);
const plist = (body) => `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n${body}\n</plist>\n`;
const dict = (o) => `<dict>${Object.entries(o).map(([k, v]) => `<key>${k}</key>${typeof v === 'number' ? `<integer>${v}</integer>` : `<string>${v}</string>`}`).join('')}</dict>`;
const rect = (x, y, w, h) => `<contour><point x="${x}" y="${y}" type="line"/><point x="${x + w}" y="${y}" type="line"/><point x="${x + w}" y="${y + h}" type="line"/><point x="${x}" y="${y + h}" type="line"/></contour>`;

/** A master UFO: I (a stem `stem` wide in an advance `adv`) and I.narrow (always 100 wide), with unicode on I. */
function ufo(dir, styleName, adv, stem, familyName = 'Probe') {
  const glyphs = { '.notdef': [500, rect(50, 0, 400, 700)], I: [adv, rect(20, 0, stem, 700)], 'I.narrow': [100, rect(10, 0, 80, 700)] };
  const file = (n) => `${n.replace(/^\./, '_')}.glif`;
  return [
    [`${dir}/metainfo.plist`, plist(dict({ creator: 'test', formatVersion: 3 }))],
    [`${dir}/fontinfo.plist`, plist(dict({ familyName, styleName, unitsPerEm: 1000, ascender: 750, descender: -250, xHeight: 500, capHeight: 700 }))],
    [`${dir}/layercontents.plist`, plist('<array><array><string>public.default</string><string>glyphs</string></array></array>')],
    [`${dir}/glyphs/contents.plist`, plist(dict(Object.fromEntries(Object.keys(glyphs).map((n) => [n, file(n)]))))],
    ...Object.entries(glyphs).map(([n, [w, c]]) => [`${dir}/glyphs/${file(n)}`, `<?xml version="1.0" encoding="UTF-8"?>\n<glyph name="${n}" format="2"><advance width="${w}"/>${n === 'I' ? '<unicode hex="0049"/>' : ''}<outline>${c}</outline></glyph>`]),
  ];
}

const source = (file, style, loc) => `    <source filename="${file}" stylename="${style}"><location>${Object.entries(loc).map(([n, v]) => `<dimension name="${n}" xvalue="${v}"/>`).join('')}</location></source>`;
const instance = (style, loc) => `    <instance familyname="Probe" stylename="${style}"><location>${Object.entries(loc).map(([n, v]) => `<dimension name="${n}" xvalue="${v}"/>`).join('')}</location></instance>`;

// Mutator Sans' shape: width and weight, four masters, a rule that folds I's serifs when narrow, and
// its three <variable-fonts> (the second's filename says 400 though it pins width at 0, as Mutator's does).
const MUTATOR_VFS = `  <variable-fonts>
    <variable-font name="Probe_All_Variable" filename="Probe_All_Variable.ttf">
      <axis-subsets><axis-subset name="weight"/><axis-subset name="width"/></axis-subsets>
    </variable-font>
    <variable-font name="Probe_Weight_Variable_Width_0" filename="Probe_Weight_Variable_Width_400.ttf">
      <axis-subsets><axis-subset name="weight"/><axis-subset name="width" uservalue="0"/></axis-subsets>
    </variable-font>
    <variable-font name="Probe_Width_Variable_Weight_1000" filename="Probe_Width_Variable_Weight_1000.ttf">
      <axis-subsets><axis-subset name="weight" uservalue="1000"/><axis-subset name="width"/></axis-subsets>
    </variable-font>
  </variable-fonts>`;

function mutatorLike(vfs = MUTATOR_VFS) {
  const ds = `<?xml version="1.0" encoding="UTF-8"?>
<designspace format="5.0">
  <axes>
    <axis tag="wdth" name="width" minimum="0" maximum="1000" default="0"/>
    <axis tag="wght" name="weight" minimum="0" maximum="1000" default="0"/>
  </axes>
  <rules>
    <rule name="fold_I_serifs"><conditionset><condition name="width" minimum="0" maximum="328"/></conditionset><sub name="I" with="I.narrow"/></rule>
  </rules>
  <sources>
${source('LC.ufo', 'LightCondensed', { width: 0, weight: 0 })}
${source('BC.ufo', 'BoldCondensed', { width: 0, weight: 1000 })}
${source('LW.ufo', 'LightWide', { width: 1000, weight: 0 })}
${source('BW.ufo', 'BoldWide', { width: 1000, weight: 1000 })}
  </sources>
  <instances>
${instance('LightCondensed', { width: 0, weight: 0 })}
${instance('BoldCondensed', { width: 0, weight: 1000 })}
${instance('MediumCondensed', { width: 0, weight: 500 })}
${instance('BoldWide', { width: 1000, weight: 1000 })}
${instance('LightWide', { width: 1000, weight: 0 })}
  </instances>
${vfs}
</designspace>
`;
  const tree = new Map([
    ['src/Probe.designspace', ds],
    ...ufo('src/LC.ufo', 'LightCondensed', 300, 40), ...ufo('src/BC.ufo', 'BoldCondensed', 400, 140),
    ...ufo('src/LW.ufo', 'LightWide', 600, 60), ...ufo('src/BW.ufo', 'BoldWide', 800, 200),
  ].map(([k, v]) => [k, enc(v)]));
  return { tree, font: readSources(tree, 'src/Probe.designspace').font };
}

/** HarfBuzz's glyph names and advances for `text` in a variable font at a location. */
const shapeAt = (bytes, text, variations) => shaper(bytes, variations).shape(text).map((g) => [g.glyph, g.xAdvance]);

test('variable fonts: a <variable-fonts> element gives one font each, named as fontmake names them', async () => {
  const { tree, font } = mutatorLike();
  const plan = variableFontPlan(font);
  assert.equal(plan.single, false);
  assert.deepEqual(plan.fonts.map((vf) => vf.fileName), ['Probe_All_Variable.ttf', 'Probe_Weight_Variable_Width_400.ttf', 'Probe_Width_Variable_Weight_1000.ttf']);
  assert.deepEqual(plannedVariableFiles(plan).lines, [
    'Probe_All_Variable.ttf: wdth 0-1000 (default 0), wght 0-1000 (default 0)',
    'Probe_Weight_Variable_Width_400.ttf: wght 0-1000 (default 0); pinned at wdth=0',
    'Probe_Width_Variable_Weight_1000.ttf: wdth 0-1000 (default 0); pinned at wght=1000',
  ]);
  const r = await compileVariableFonts(font, { tree, srcDir: 'src' });
  assert.deepEqual(r.failed, []);
  const [all, weight, width] = r.fonts;
  assert.deepEqual(r.fonts.map((f) => f.fileName), plan.fonts.map((vf) => vf.fileName));
  // fvar axes and named instances, as fontmake's Mutator Sans fonts have them: only those inside each font's region.
  assert.deepEqual(all.axes.map((a) => a.tag), ['wdth', 'wght']);
  assert.deepEqual(weight.axes, [{ tag: 'wght', min: 0, default: 0, max: 1000 }]);
  assert.deepEqual(width.axes, [{ tag: 'wdth', min: 0, default: 0, max: 1000 }]);
  assert.deepEqual(all.instances, ['LightCondensed', 'BoldCondensed', 'MediumCondensed', 'BoldWide', 'LightWide']);
  assert.deepEqual(weight.instances, ['LightCondensed', 'BoldCondensed', 'MediumCondensed']);
  assert.deepEqual(width.instances, ['BoldCondensed', 'BoldWide']);
  // The Weight 1000 font starts at BoldCondensed and varies only in width: its default is that master.
  assert.equal(width.defaultMaster, font.masters.find((m) => m.name === 'BoldCondensed').id);
  assert.deepEqual(shapeAt(width.bytes, 'I', { wdth: 0 }), [['I.narrow', 100]], 'BoldCondensed at its default, I folded by the rule');
  assert.deepEqual(shapeAt(width.bytes, 'I', { wdth: 1000 }), [['I', 800]], 'BoldWide at full width');
});

test('variable fonts: the rules are subset to each font, so a rule met where an axis is pinned always applies', async () => {
  const { tree, font } = mutatorLike();
  const r = await compileVariableFonts(font, { tree, srcDir: 'src' });
  const [all, weight, width] = r.fonts.map((f) => f.bytes);
  assert.deepEqual(shapeAt(all, 'I', { wdth: 0, wght: 500 }), [['I.narrow', 100]]);
  assert.deepEqual(shapeAt(all, 'I', { wdth: 500, wght: 500 }), [['I', 525]]);
  // Width pinned at 0, inside the rule's 0 to 328: the swap has no condition left and applies at every weight.
  assert.deepEqual(shapeAt(weight, 'I', { wght: 0 }), [['I.narrow', 100]]);
  assert.deepEqual(shapeAt(weight, 'I', { wght: 1000 }), [['I.narrow', 100]]);
  // Weight pinned: the width condition stays (normalised against width 0 to 1000).
  assert.deepEqual(shapeAt(width, 'I', { wdth: 200 }).map((g) => g[0]), ['I.narrow']);
  assert.deepEqual(shapeAt(width, 'I', { wdth: 600 }).map((g) => g[0]), ['I']);
});

test('variable fonts: a discrete axis with two values gives two fonts, named <designspace>-VF-<tag><value> as fontTools does', async () => {
  const ds = `<?xml version="1.0" encoding="UTF-8"?>
<designspace format="5.0">
  <axes>
    <axis tag="wght" name="weight" minimum="100" maximum="900" default="100"/>
    <axis tag="ital" name="italic" values="0 1" default="0"/>
  </axes>
  <sources>
${source('R1.ufo', 'Thin', { weight: 100, italic: 0 })}
${source('R9.ufo', 'Black', { weight: 900, italic: 0 })}
${source('I1.ufo', 'Thin Italic', { weight: 100, italic: 1 })}
${source('I9.ufo', 'Black Italic', { weight: 900, italic: 1 })}
  </sources>
  <instances>
${instance('Thin', { weight: 100, italic: 0 })}
${instance('Black Italic', { weight: 900, italic: 1 })}
  </instances>
</designspace>
`;
  const tree = new Map([
    ['src/Probe.designspace', ds],
    ...ufo('src/R1.ufo', 'Thin', 300, 20), ...ufo('src/R9.ufo', 'Black', 500, 200),
    ...ufo('src/I1.ufo', 'Thin Italic', 280, 30), ...ufo('src/I9.ufo', 'Black Italic', 460, 180),
  ].map(([k, v]) => [k, enc(v)]));
  const font = readSources(tree, 'src/Probe.designspace').font;
  const plan = variableFontPlan(font);
  assert.deepEqual(plan.fonts.map((vf) => vf.fileName), ['Probe-VF-ital0.0.ttf', 'Probe-VF-ital1.0.ttf']);
  const r = await compileVariableFonts(font, { tree, srcDir: 'src' });
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.fonts.map((f) => f.instances), [['Thin'], ['Black Italic']]);
  assert.deepEqual(r.fonts.map((f) => f.axes.map((a) => a.tag)), [['wght'], ['wght']], 'the discrete axis is not in fvar');
  const [roman, italic] = r.fonts.map((f) => f.bytes);
  assert.deepEqual([shapeAt(roman, 'I', { wght: 100 }), shapeAt(roman, 'I', { wght: 900 })], [[['I', 300]], [['I', 500]]]);
  assert.deepEqual([shapeAt(italic, 'I', { wght: 100 }), shapeAt(italic, 'I', { wght: 900 })], [[['I', 280]], [['I', 460]]], 'built from the italic masters only');
});

test('variable fonts: one that has no master at its default is reported as not built, and the others are still built', async () => {
  const { tree, font } = mutatorLike(MUTATOR_VFS.replace('<axis-subset name="weight" uservalue="1000"/>', '<axis-subset name="weight" uservalue="500"/>'));
  const r = await compileVariableFonts(font, { tree, srcDir: 'src' });
  assert.deepEqual(r.fonts.map((f) => f.fileName), ['Probe_All_Variable.ttf', 'Probe_Weight_Variable_Width_400.ttf']);
  assert.equal(r.failed.length, 1);
  assert.equal(r.failed[0].font, 'Probe_Width_Variable_Weight_1000');
  assert.match(r.failed[0].reason, /no master is at its default location \(wdth=0, wght=500\)/);
});

test('variable fonts: --only builds one by name or file name, an unknown name lists them, and two with one file name are refused', async () => {
  const { tree, font } = mutatorLike();
  const one = await compileVariableFonts(font, { tree, srcDir: 'src', only: 'Probe_Width_Variable_Weight_1000' });
  assert.deepEqual(one.fonts.map((f) => f.fileName), ['Probe_Width_Variable_Weight_1000.ttf']);
  const byFile = await compileVariableFonts(font, { tree, srcDir: 'src', only: 'probe_weight_variable_width_400.ttf' });
  assert.deepEqual(byFile.fonts.map((f) => f.fileName), ['Probe_Weight_Variable_Width_400.ttf']);
  await assert.rejects(compileVariableFonts(font, { tree, srcDir: 'src', only: 'Bold' }), /describes no variable font by that name\. Its variable fonts: Probe_All_Variable, Probe_Weight_Variable_Width_0, Probe_Width_Variable_Weight_1000/);
  const clash = mutatorLike(MUTATOR_VFS.replace('filename="Probe_Width_Variable_Weight_1000.ttf"', 'filename="probe_all_variable.ttf"'));
  assert.deepEqual(plannedVariableFiles(variableFontPlan(clash.font)).clashes, [{ fileName: 'Probe_All_Variable.ttf', targets: ['Probe_All_Variable', 'Probe_Width_Variable_Weight_1000'] }]);
  await assert.rejects(compileVariableFonts(clash.font, { tree: clash.tree, srcDir: 'src' }), /would both be written as Probe_All_Variable\.ttf/);
});

test('variable fonts: with no <variable-fonts> and no discrete axis there is the one font Stemma always built', () => {
  const { font } = mutatorLike('');
  assert.deepEqual(variableFontPlan(font), { single: true, fontInfo: null, fonts: [], problems: [] });
});

// ---------------------------------------------------------------- issue #252: the last differences from fontmake

/** The Windows English name records of a font, by name ID. */
function nameRecords(bytes) {
  const t = readSfnt(bytes).tables.get('name');
  const v = new DataView(t.buffer, t.byteOffset, t.byteLength);
  const count = v.getUint16(2), strings = v.getUint16(4), out = {};
  for (let i = 0; i < count; i++) {
    const at = 6 + i * 12;
    if (v.getUint16(at) !== 3 || v.getUint16(at + 4) !== 0x409) continue;
    const id = v.getUint16(at + 6), len = v.getUint16(at + 8), off = v.getUint16(at + 10);
    let str = '';
    for (let k = 0; k < len; k += 2) str += String.fromCharCode(v.getUint16(strings + off + k));
    out[id] = str;
  }
  return out;
}
const os2 = (bytes) => { const t = readSfnt(bytes).tables.get('OS/2'); const v = new DataView(t.buffer, t.byteOffset, t.byteLength); return { weightClass: v.getUint16(4), typoAscender: v.getInt16(68) }; };
/** fvar's named instances as [coordinates, subfamily name]. */
function fvarNames(bytes) {
  const names = nameRecords(bytes);
  const t = readSfnt(bytes).tables.get('fvar');
  const v = new DataView(t.buffer, t.byteOffset, t.byteLength);
  const axesAt = v.getUint16(4), axisCount = v.getUint16(8), axisSize = v.getUint16(10), count = v.getUint16(12), size = v.getUint16(14);
  return Array.from({ length: count }, (_, i) => {
    const at = axesAt + axisCount * axisSize + i * size;
    return [Array.from({ length: axisCount }, (__, k) => v.getInt32(at + 4 + k * 4) / 65536), names[v.getUint16(at)]];
  });
}

// The fixture checked against fontmake 3.12.2 on 13 December 2026: two masters in Probe and two in Probe Wide,
// a font of every axis with its own font info, one pinned at the wide end, and font info in the root <lib>.
const VF_INFO = `  <variable-fonts>
    <variable-font name="All" filename="All.ttf">
      <axis-subsets><axis-subset name="weight"/><axis-subset name="width"/></axis-subsets>
      <lib><dict><key>public.fontInfo</key><dict>
        <key>styleName</key><string>Roman</string>
        <key>openTypeNameDesigner</key><string>Kim</string>
        <key>openTypeOS2WeightClass</key><integer>555</integer>
        <key>openTypeOS2TypoAscender</key><integer>900</integer>
      </dict></dict></lib>
    </variable-font>
    <variable-font name="Wide" filename="Wide.ttf">
      <axis-subsets><axis-subset name="weight"/><axis-subset name="width" uservalue="1000"/></axis-subsets>
    </variable-font>
  </variable-fonts>
  <lib><dict><key>public.fontInfo</key><dict><key>copyright</key><string>Root copyright</string></dict></dict></lib>`;

function twoFamilies(vfs = VF_INFO) {
  const { font: _f, tree } = mutatorLike(vfs);
  for (const dir of ['LW', 'BW']) {
    const style = dir === 'LW' ? 'LightWide' : 'BoldWide';
    for (const [k, v] of ufo(`src/${dir}.ufo`, style, dir === 'LW' ? 600 : 800, dir === 'LW' ? 60 : 200, 'Probe Wide')) tree.set(k, enc(v));
  }
  return { tree, font: readSources(tree, 'src/Probe.designspace').font };
}

test('#252: a <variable-font>\'s own font info (public.fontInfo, over the root <lib>\'s) names the font, as fontmake applies it', async () => {
  const { tree, font } = twoFamilies();
  const plan = variableFontPlan(font);
  assert.deepEqual(plan.fonts.map((vf) => vf.fontInfo), [
    { copyright: 'Root copyright', styleName: 'Roman', openTypeNameDesigner: 'Kim', openTypeOS2WeightClass: 555, openTypeOS2TypoAscender: 900 },
    { copyright: 'Root copyright' },
  ]);
  const r = await compileVariableFonts(font, { tree, srcDir: 'src' });
  assert.deepEqual(r.failed, []);
  const [all] = r.fonts;
  // fontmake 3.12.2's All.ttf, read with fontTools: these name records, typo ascender 900, weight class left at the default's.
  const n = nameRecords(all.bytes);
  assert.deepEqual([n[0], n[1], n[2], n[4], n[6], n[9], n[16], n[17]], ['Root copyright', 'Probe Roman', 'Regular', 'Probe Roman', 'Probe-Roman', 'Kim', 'Probe', 'Roman']);
  assert.equal(os2(all.bytes).typoAscender, 900);
  assert.notEqual(os2(all.bytes).weightClass, 555, 'openTypeOS2WeightClass is not applied, as ufo2ft 3.11.0 restores it');
  assert.ok(r.notes.some((x) => /All\.ttf: .*weight and width class stay the default master's/.test(x)));
  assert.ok(!r.notes.some((x) => /not applied yet/.test(x)), 'the old note is gone');
  // fontTools names the instance at the default by name ID 17, so fontmake's fvar shows the renamed style there.
  assert.deepEqual(fvarNames(all.bytes).map(([, s]) => s), ['Roman', 'BoldCondensed', 'MediumCondensed', 'BoldWide', 'LightWide']);
});

test('#252: the single variable font takes the root <lib>\'s font info, and a <lib> that is not a plist is that font\'s problem', async () => {
  const single = mutatorLike('  <lib><dict><key>public.fontInfo</key><dict><key>openTypeNameDesigner</key><string>Root</string></dict></dict></lib>');
  assert.equal(variableFontPlan(single.font).single, true);
  const r = await compileVariable(single.font, { tree: single.tree, srcDir: 'src' });
  assert.equal(nameRecords(r.font.bytes)[9], 'Root');
  const bad = mutatorLike(MUTATOR_VFS.replace('<axis-subsets><axis-subset name="weight"/><axis-subset name="width"/></axis-subsets>', '<axis-subsets><axis-subset name="weight"/><axis-subset name="width"/></axis-subsets><lib><dict><key>public.fontInfo</key><string>x</string></dict></lib>'));
  assert.equal(variableFontPlan(bad.font).fonts[0].problem, 'its public.fontInfo is not a dictionary');
  const text = mutatorLike(VF_INFO.replace('<integer>900</integer>', '<integer>9OO</integer>'));
  assert.ok(variableFontPlan(text.font).fonts.some((/** @type {any} */ f) => f.problem === 'the openTypeOS2TypoAscender in its public.fontInfo is not a number a font can hold'), 'said, not built with the 9 it starts with (#872)');
  assert.ok(writeGlyphs(text.font, text.tree, 'src').notes.includes('The variable font All loses its own font info: the openTypeOS2TypoAscender in its public.fontInfo is not a number a font can hold.'));
});

test('#252: a sub-font is named after its default master\'s family, which a master in another family keeps through save and rename', async () => {
  const { tree, font } = twoFamilies();
  assert.deepEqual(font.masters.map((m) => m.ufo.fontinfo.familyName ?? null), [null, null, 'Probe Wide', 'Probe Wide']);
  const r = await compileVariableFonts(font, { tree, srcDir: 'src' });
  const wide = r.fonts.find((f) => f.fileName === 'Wide.ttf');
  // fontmake 3.12.2's Wide.ttf: Probe Wide, from LightWide's UFO (it said Probe in Stemma before).
  const n = nameRecords(wide.bytes);
  assert.deepEqual([n[1], n[4], n[6], n[16], n[17]], ['Probe Wide LightWide', 'Probe Wide LightWide', 'ProbeWide-LightWide', 'Probe Wide', 'LightWide']);
  // Saved back: each UFO and <source> keeps its own family.
  const w = writeSources(font, 'out');
  const str = (v) => (typeof v === 'string' ? v : new TextDecoder().decode(v));
  const info = (dir) => str(w.files.get([...w.files.keys()].find((k) => k.endsWith(`${dir}/fontinfo.plist`))));
  assert.match(info('LW.ufo'), /<string>Probe Wide<\/string>/);
  assert.match(info('LC.ufo'), /<string>Probe<\/string>/);
  assert.match(str(w.files.get(w.designspace)), /filename="LW\.ufo"[^>]*familyname="Probe Wide"/);
  // A rename moves the font's family; the masters in another family keep theirs, and one now in the new family drops its own.
  const rename = (familyName) => runStepsOnFont(registry, font, font.defaultMaster, [{ op: 'setFamilyName', args: { familyName } }]);
  assert.deepEqual(rename('Probe Wide').font.masters.map((m) => m.ufo.fontinfo.familyName ?? null), [null, null, null, null]);
  const other = rename('Other');
  assert.deepEqual(other.font.masters.map((m) => m.ufo.fontinfo.familyName ?? null), [null, null, 'Probe Wide', 'Probe Wide']);
  assert.equal(other.results[0].mastersInOtherFamilies, 2);
});

/** GlyphsUnitTestSans3 with variable font settings: Regular (a property and a parameter), one with its own file name, one turned off. */
async function withVariableSettings() {
  const { readFile } = await import('node:fs/promises');
  const text = await readFile(new URL('./fixtures/glyphs/GlyphsUnitTestSans3.glyphs', import.meta.url), 'utf8');
  const settings = `{
customParameters = (
{
name = typoAscender;
value = 900;
},
{
name = "Variable Font Origin";
value = x;
}
);
name = Regular;
properties = (
{
key = preferredFamilyNames;
values = (
{
language = dflt;
value = "Unit Sans";
}
);
}
);
type = variable;
},
{
customParameters = (
{
name = fileName;
value = "UnitSans-Var";
}
);
name = "Second One";
type = variable;
},
{
exports = 0;
name = Off;
type = variable;
},
`;
  return text.replace('instances = (\n', `instances = (\n${settings}`);
}

test('#252: Glyphs 3 variable font settings become <variable-font>s named as glyphsLib names them, so the file is GlyphsUnitTestSansVF.ttf', async () => {
  const r = readGlyphs(await withVariableSettings(), { fileName: 'U.glyphs' });
  const { font } = readSources(r.tree, r.designspace);
  const plan = variableFontPlan(font);
  assert.deepEqual(plan.fonts.map((vf) => [vf.name, vf.fileName, vf.ranges.length, vf.pinned.length]), [['Regular', 'GlyphsUnitTestSansVF.ttf', 1, 0], ['Second One', 'UnitSans-Var.ttf', 1, 0]]);
  assert.deepEqual(plan.fonts[0].fontInfo, { openTypeOS2TypoAscender: 900, openTypeNamePreferredFamilyName: 'Unit Sans' }, 'no Glyphs defaults added');
  assert.equal(plan.fonts[1].fontInfo, null);
  assert.equal(r.report.notImported['variable font setting custom parameter typoAscender'], undefined);
  assert.ok(r.report.notImported['variable font setting custom parameter Variable Font Origin'], 'ignored by builds, as fontmake ignores it');
  const out = await compileVariableFonts(font, { tree: r.tree, srcDir: '', only: 'Regular' });
  assert.deepEqual(out.failed, []);
  assert.equal(nameRecords(out.fonts[0].bytes)[1], 'Unit Sans', 'the preferred family, from the setting\'s property');
  assert.equal(os2(out.fonts[0].bytes).typoAscender, 900);
});

test('#252: .glyphs export writes the variable font settings back, so a round trip keeps their file names and font info', async () => {
  const r = readGlyphs(await withVariableSettings(), { fileName: 'U.glyphs' });
  const { font } = readSources(r.tree, r.designspace);
  const w = writeGlyphs(font, r.tree, '');
  assert.match(w.text, /name = "Second One";\ntype = variable;/);
  assert.match(w.text, /name = fileName;\nvalue = "UnitSans-Var";/);
  assert.equal((w.text.match(/name = fileName;/g) ?? []).length, 1, 'Regular\'s file name is the one Glyphs makes, so it gets none');
  const again = readGlyphs(w.text, { fileName: 'again.glyphs' });
  const back = readSources(again.tree, again.designspace).font;
  assert.deepEqual(variableFontPlan(back).fonts.map((vf) => [vf.fileName, vf.fontInfo]), variableFontPlan(font).fonts.map((vf) => [vf.fileName, vf.fontInfo]));
});

// ---------------------------------------------------------------- review of #255

test('#252 review: a Glyphs variable font setting still gets the derived variable italic beside it, named the Glyphs way', async () => {
  const r = readGlyphs(await withVariableSettings(), { fileName: 'U.glyphs' });
  const { font } = readSources(r.tree, r.designspace);
  // Only the Regular setting, so it is the designspace's one font of every axis.
  font.designspace = { ...font.designspace, extra: font.designspace.extra.map((x) => x.replace(/<variable-font name="Second One"[\s\S]*?<\/variable-font>\s*/, '')) };
  font.settings = { font: { derivedStyles: { [font.defaultMaster]: { angle: 9 } } }, agent: {} };
  const out = await compileVariableFonts(font, { tree: r.tree, srcDir: '' });
  assert.deepEqual(out.failed, []);
  assert.deepEqual(out.fonts.map((f) => [f.fileName, !!f.derived]), [['GlyphsUnitTestSans-ItalicVF.ttf', true], ['GlyphsUnitTestSansVF.ttf', false]]);
  const [italic, upright] = out.fonts.map((f) => nameRecords(f.bytes));
  assert.equal(upright[1], 'Unit Sans', 'the setting\'s preferred family, on both');
  assert.equal(italic[16] ?? italic[1], 'Unit Sans');
  // With two settings the designspace names its fonts itself, and no italic is built.
  const two = readSources(r.tree, r.designspace).font;
  two.settings = font.settings;
  assert.equal((await compileVariableFonts(two, { tree: r.tree, srcDir: '' })).fonts.some((f) => f.derived), false);
});

test('#252 review: the root <lib>\'s style names stay off the derived italic', async () => {
  const single = mutatorLike('  <lib><dict><key>public.fontInfo</key><dict><key>styleName</key><string>Roman</string><key>openTypeNameDesigner</key><string>Root</string></dict></dict></lib>');
  single.font.settings = { font: { derivedStyles: { [single.font.defaultMaster]: { angle: 9 } } }, agent: {} };
  const up = await compileVariable(single.font, { tree: single.tree, srcDir: 'src' });
  const it = await compileVariable(single.font, { tree: single.tree, srcDir: 'src', italic: true });
  const [u, i] = [nameRecords(up.font.bytes), nameRecords(it.font.bytes)];
  assert.equal(u[17] ?? u[2], 'Roman');
  assert.notEqual(i[17] ?? i[2], 'Roman', 'the italic names its own style');
  assert.equal(i[9], 'Root', 'family-wide values still apply');
  assert.ok(it.notes.some((n) => /keeps its own style names/.test(n)));
});

test('#252 review: renaming the family renames a variable font named the Glyphs way, so .glyphs export does not pin the old name', async () => {
  const r = readGlyphs(await withVariableSettings(), { fileName: 'U.glyphs' });
  const { font } = readSources(r.tree, r.designspace);
  const renamed = runStepsOnFont(registry, font, font.defaultMaster, [{ op: 'setFamilyName', args: { familyName: 'Other Sans' } }]);
  assert.deepEqual(variableFontPlan(renamed.font).fonts.map((vf) => vf.fileName), ['OtherSansVF.ttf', 'UnitSans-Var.ttf'], 'its own fileName stays');
  assert.equal(renamed.results[0].variableFonts, 1);
  const w = writeGlyphs(renamed.font, r.tree, '');
  assert.equal((w.text.match(/name = fileName;/g) ?? []).length, 1);
});

test('#252 review: the family is the default source\'s, not the first-listed source\'s', () => {
  // LW (Probe Wide) is listed first; LC (Probe) is the default.
  const { tree } = twoFamilies();
  const ds = new TextDecoder().decode(tree.get('src/Probe.designspace'));
  const lw = ds.match(/ {4}<source filename="LW\.ufo"[^\n]*\n/)[0];
  tree.set('src/Probe.designspace', enc(ds.replace(lw, '').replace('  <sources>\n', `  <sources>\n${lw}`)));
  const font = readSources(tree, 'src/Probe.designspace').font;
  assert.equal(font.masters[0].name, 'LightWide');
  assert.equal(font.familyName, 'Probe');
  assert.deepEqual(font.masters.map((m) => m.ufo.fontinfo.familyName ?? null), ['Probe Wide', null, null, 'Probe Wide']);
});

test('#252 review: a dot in a family name stays in the variable font\'s file name; only a font extension comes off', () => {
  const plan = (filename) => variableFontPlan(mutatorLike(`  <variable-fonts><variable-font name="A" filename="${filename}"><axis-subsets><axis-subset name="weight"/><axis-subset name="width"/></axis-subsets></variable-font></variable-fonts>`).font).fonts[0].fileName;
  assert.equal(plan('St.MarieVF'), 'St.MarieVF.ttf');
  assert.equal(plan('Probe.ttf'), 'Probe.ttf');
  assert.equal(plan('fonts/Probe-VF.otf'), 'Probe-VF.ttf');
});

test('#252 review 2: the italic keeps its recipe\'s slant over font info, is in the planned files, and only a whole font gets one', async () => {
  const r = readGlyphs(await withVariableSettings(), { fileName: 'U.glyphs' });
  const { font } = readSources(r.tree, r.designspace);
  font.designspace = { ...font.designspace, extra: [
    ...font.designspace.extra.map((x) => x.replace(/<variable-font name="Second One"[\s\S]*?<\/variable-font>\s*/, '')),
    '<lib><dict><key>public.fontInfo</key><dict><key>italicAngle</key><integer>0</integer><key>openTypeHheaCaretSlopeRun</key><integer>0</integer></dict></dict></lib>',
  ] };
  font.settings = { font: { derivedStyles: { [font.defaultMaster]: { angle: 9 } } }, agent: {} };
  const plan = variableFontPlan(font);
  assert.deepEqual(plannedVariableFiles(plan).files, ['GlyphsUnitTestSans-ItalicVF.ttf', 'GlyphsUnitTestSansVF.ttf'], 'the proposal lists the italic');
  const out = await compileVariableFonts(font, { tree: r.tree, srcDir: '', plan });
  const post = (bytes) => { const t = readSfnt(bytes).tables.get('post'); return new DataView(t.buffer, t.byteOffset, t.byteLength).getInt32(4) / 65536; };
  const [italic, upright] = out.fonts;
  assert.equal(italic.fileName, 'GlyphsUnitTestSans-ItalicVF.ttf');
  assert.equal(post(italic.bytes), -9, 'the recipe\'s angle, not the font info\'s 0');
  assert.equal(post(upright.bytes), 0);
  // A <variable-font> with a narrowed range is not the whole font: no italic.
  const narrow = mutatorLike('  <variable-fonts><variable-font name="A" filename="A.ttf"><axis-subsets><axis-subset name="weight" usermaximum="500"/><axis-subset name="width"/></axis-subsets></variable-font></variable-fonts>');
  narrow.font.settings = { font: { derivedStyles: { [narrow.font.defaultMaster]: { angle: 9 } } }, agent: {} };
  const np = variableFontPlan(narrow.font);
  assert.equal(np.italic, undefined);
  assert.deepEqual(plannedVariableFiles(np).files, ['A.ttf']);
  const whole = mutatorLike('  <variable-fonts><variable-font name="A" filename="A.ttf"><axis-subsets><axis-subset name="weight"/><axis-subset name="width"/></axis-subsets></variable-font></variable-fonts>');
  whole.font.settings = narrow.font.settings;
  assert.deepEqual(variableFontPlan(whole.font).italic, { fileName: 'A-Italic.ttf' });
});
