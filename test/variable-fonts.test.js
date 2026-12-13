// Every variable font a designspace describes (issue #236): a <variable-fonts> element, as in Mutator
// Sans (LettError/mutatorSans), and one font per value of a discrete axis, each named and split as
// fontTools 4.69.1 and fontmake 3.12.2 do (src/export/variableFonts.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readSources } from '../src/store/ufo.js';
import { shaper } from './support/harfbuzz.js';
import { variableFontPlan, plannedVariableFiles, compileVariableFonts } from '../src/export/variableFonts.js';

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
  assert.deepEqual(variableFontPlan(font), { single: true, fonts: [], problems: [] });
});
