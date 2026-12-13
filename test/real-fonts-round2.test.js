// What the second hands-on test with real families found (13 December 2026: Fraunces, Plus Jakarta Sans,
// Rubik, Atkinson Hyperlegible Next and Figtree, each built by Stemma and by fontmake 3.12.2): a discrete
// axis in a designspace 5 file, an instance named after the default master's preferred subfamily, a
// master named after an instance somewhere else, a Glyphs class with a # comment, Glyphs vertical metric
// parameters, and nonspacing marks that Glyphs exports with no width.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readSources, writeSources } from '../src/store/ufo.js';
import { compileFonts } from '../src/export/compile.js';
import { compileVariable } from '../src/export/variable.js';
import { readSfnt } from '../src/export/sfnt.js';
import { readGlyphs } from '../src/store/glyphsApp/readGlyphs.js';
import { writeGlyphs } from '../src/store/glyphsApp/writeGlyphs.js';
import { parsePlist } from '../src/formats/plist.js';
import { parseXML, elements, firstElement } from '../src/formats/xml.js';

const enc = (s) => new TextEncoder().encode(s);
const text = (v) => (typeof v === 'string' ? v : new TextDecoder().decode(v));
const plist = (body) => `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n${body}\n</plist>\n`;
const dict = (o) => `<dict>${Object.entries(o).map(([k, v]) => `<key>${k}</key>${typeof v === 'number' ? `<integer>${v}</integer>` : `<string>${v}</string>`}`).join('')}</dict>`;
const rect = (x, y, w, h) => `<contour><point x="${x}" y="${y}" type="line"/><point x="${x + w}" y="${y}" type="line"/><point x="${x + w}" y="${y + h}" type="line"/><point x="${x}" y="${y + h}" type="line"/></contour>`;

function ufo(dir, info, w) {
  const glyphs = { '.notdef': rect(50, 0, 400, 700), A: rect(10, 0, w, 700) };
  const file = (n) => `${n.replace(/^\./, '_')}.glif`;
  return [
    [`${dir}/metainfo.plist`, plist(dict({ creator: 'test', formatVersion: 3 }))],
    [`${dir}/fontinfo.plist`, plist(dict({ familyName: 'Probe', unitsPerEm: 1000, ascender: 750, descender: -250, xHeight: 500, capHeight: 700, ...info }))],
    [`${dir}/layercontents.plist`, plist('<array><array><string>public.default</string><string>glyphs</string></array></array>')],
    [`${dir}/glyphs/contents.plist`, plist(dict(Object.fromEntries(Object.keys(glyphs).map((n) => [n, file(n)]))))],
    ...Object.entries(glyphs).map(([n, c]) => [`${dir}/glyphs/${file(n)}`, `<?xml version="1.0" encoding="UTF-8"?>\n<glyph name="${n}" format="2"><advance width="500"/>${n === 'A' ? '<unicode hex="0041"/>' : ''}<outline>${c}</outline></glyph>`]),
  ];
}

function family(ds, infos = {}) {
  const tree = new Map([['src/Probe.designspace', ds], ...ufo('src/Light.ufo', { styleName: 'Light', ...infos.Light }, 100), ...ufo('src/Bold.ufo', { styleName: 'Bold', ...infos.Bold }, 200)].map(([k, v]) => [k, enc(v)]));
  return { tree, font: readSources(tree, 'src/Probe.designspace').font };
}

const sources = `<sources>
    <source filename="Light.ufo" familyname="Probe" stylename="Light"><location><dimension name="Weight" xvalue="300"/></location></source>
    <source filename="Bold.ufo" familyname="Probe" stylename="Bold"><location><dimension name="Weight" xvalue="700"/></location></source>
  </sources>`;

test('real fonts 2: a discrete axis (Fraunces\' ital values="0") is read, kept on save, and left out of the variable font', async () => {
  const { tree, font } = family(`<?xml version='1.0' encoding='UTF-8'?>
<designspace format="5.0">
  <axes>
    <axis tag="wght" name="Weight" minimum="300" maximum="700" default="300"/>
    <axis tag="ital" name="Italic" values="0" default="0"/>
  </axes>
  ${sources}
  <instances><instance familyname="Probe" stylename="Regular"><location><dimension name="Weight" xvalue="400"/></location></instance></instances>
</designspace>`);
  const ital = font.designspace.axes.find((a) => a.tag === 'ital');
  assert.deepEqual([ital.minimum, ital.maximum, ital.values], [0, 0, [0]]);
  const r = await compileFonts(font, { format: 'ttf', tree, srcDir: 'src' });
  assert.deepEqual(r.failed, [], 'every instance builds (it failed with "no master at the default location")');
  const vf = await compileVariable(font, { tree, srcDir: 'src' });
  assert.deepEqual(vf.font.axes.map((a) => a.tag), ['wght'], 'fontmake leaves a discrete axis out of fvar');
  const w = writeSources(font, 'out');
  const saved = text(w.files.get(w.designspace));
  const axis = elements(firstElement(parseXML(saved), 'axes'), 'axis').find((a) => a.attrs.tag === 'ital');
  assert.deepEqual([axis.attrs.values, axis.attrs.minimum], ['0', undefined], 'written back as a discrete axis');
});

test('real fonts 2: a discrete axis with two values is refused for the variable font, with what to do instead', async () => {
  const { tree, font } = family(`<?xml version='1.0' encoding='UTF-8'?>
<designspace format="5.0">
  <axes><axis tag="wght" name="Weight" minimum="300" maximum="700" default="300"/><axis tag="ital" name="Italic" values="0 1" default="0"/></axes>
  <sources>
    <source filename="Light.ufo"><location><dimension name="Weight" xvalue="300"/><dimension name="Italic" xvalue="0"/></location></source>
    <source filename="Bold.ufo"><location><dimension name="Weight" xvalue="700"/><dimension name="Italic" xvalue="1"/></location></source>
  </sources>
</designspace>`);
  await assert.rejects(compileVariable(font, { tree, srcDir: 'src' }), /discrete axis Italic has more than one value.*Export otf or ttf/);
});

test('real fonts 2: an instance does not take the default master\'s names (Plus Jakarta Sans\' UFOs all say Regular)', async () => {
  const { tree, font } = family(`<?xml version='1.0' encoding='UTF-8'?>
<designspace format="4.1">
  <axes><axis tag="wght" name="Weight" minimum="300" maximum="700" default="300"/></axes>
  ${sources}
  <instances><instance familyname="Probe" stylename="Medium"><location><dimension name="Weight" xvalue="500"/></location></instance></instances>
</designspace>`, { Light: { openTypeNamePreferredSubfamilyName: 'Regular', postscriptFullName: 'Probe Regular', openTypeNameDesigner: 'Someone' } });
  const r = await compileFonts(font, { format: 'otf', tree, srcDir: 'src', only: 'Medium' });
  assert.equal(r.fonts[0].fileName, 'Probe-Medium.otf', 'was Probe-Regular.otf, so every instance clashed');
  const names = nameTable(r.fonts[0].bytes);
  assert.equal(names.get(4), 'Probe Medium');
  assert.equal(names.get(9), 'Someone', 'what ufo2ft copies to instances is still copied');
});

test('real fonts 2: a master named after an instance elsewhere gives way to it (Atkinson Hyperlegible Next\'s Bold master at 158, Bold instance at 146)', async () => {
  const { tree, font } = family(`<?xml version='1.0' encoding='UTF-8'?>
<designspace format="4.1">
  <axes><axis tag="wght" name="Weight" minimum="300" maximum="700" default="300"/></axes>
  ${sources}
  <instances><instance familyname="Probe" stylename="Bold"><location><dimension name="Weight" xvalue="600"/></location></instance></instances>
</designspace>`);
  const r = await compileFonts(font, { format: 'ttf', tree, srcDir: 'src' });
  const bold = r.fonts.filter((f) => f.fileName === 'Probe-Bold.ttf');
  assert.equal(bold.length, 1);
  assert.equal(bold[0].target.kind, 'instance');
  assert.ok(r.notes.some((n) => /^Bold: built once, from the instance/.test(n)));
  const m = await compileFonts(font, { format: 'ttf', tree, srcDir: 'src', masters: true });
  assert.ok(m.fonts.some((f) => f.target.kind === 'master' && f.target.styleName === 'Bold'), '--masters still builds the master');
});

test('#239: a mistake in features.fea is reported for every font before any is built (Mona Sans took 170 s to report one)', async () => {
  const { tree } = family(`<?xml version='1.0' encoding='UTF-8'?>
<designspace format="4.1">
  <axes><axis tag="wght" name="Weight" minimum="300" maximum="700" default="300"/></axes>
  ${sources}
  <instances><instance familyname="Probe" stylename="Regular"><location><dimension name="Weight" xvalue="400"/></location></instance></instances>
</designspace>`);
  tree.set('src/Light.ufo/features.fea', enc('feature liga {\n  sub A by A\n} liga;\n'));
  // Bold's A has three points against Light's four: building any instance would fail on that instead.
  tree.set('src/Bold.ufo/glyphs/A.glif', enc('<?xml version="1.0" encoding="UTF-8"?>\n<glyph name="A" format="2"><advance width="500"/><unicode hex="0041"/><outline><contour><point x="0" y="0" type="line"/><point x="100" y="0" type="line"/><point x="0" y="100" type="line"/></contour></outline></glyph>'));
  const font = readSources(tree, 'src/Probe.designspace').font;
  const r = await compileFonts(font, { format: 'ttf', tree, srcDir: 'src' });
  assert.deepEqual(r.fonts, []);
  assert.ok(r.failed.length >= 3);
  for (const f of r.failed) assert.match(f.reason, /^src\/Light\.ufo\/features\.fea line 3: /, `${f.font}: the features error, not the incompatible A`);
  await assert.rejects(compileVariable(font, { tree, srcDir: 'src' }), /^Error: export variable: src\/Light\.ufo\/features\.fea line 3/);
});

// ---------------------------------------------------------------- .glyphs

const glyph = (name, { unicode, width = 500, category, subCategory } = {}) => `{
glyphname = ${name};
${category ? `category = ${category};\n` : ''}${subCategory ? `subCategory = ${subCategory};\n` : ''}layers = (
{
layerId = m1;
shapes = ({ closed = 1; nodes = ((0,0,l),(100,0,l),(100,100,l)); });
width = ${width};
}
);
${unicode != null ? `unicode = ${unicode};\n` : ''}}`;

const glyphsFile = ({ classes = '', fontParams = '', masterParams = '', glyphs = [] } = {}) => `{
.formatVersion = 3;
${classes}customParameters = (${fontParams});
familyName = Probe;
fontMaster = (
{
customParameters = (${masterParams});
id = m1;
name = Regular;
metricValues = ({ pos = 750; }, { pos = 700; }, { pos = 500; }, {}, { pos = -250; });
}
);
glyphs = (
${glyphs.join(',\n')}
);
metrics = ({ type = ascender; }, { type = "cap height"; }, { type = "x-height"; }, { type = baseline; }, { type = descender; });
unitsPerEm = 1000;
}`;

const ufoText = (r, file) => text([...r.tree].find(([p]) => p.endsWith(file))[1]);

test('real fonts 2: a Glyphs class keeps its line breaks, so a # comment ends at its line (Rubik\'s shortysDst)', () => {
  const r = readGlyphs(glyphsFile({ classes: 'classes = ({ code = "a\n# b\nc"; name = shorts; });\n', glyphs: [glyph('a'), glyph('b'), glyph('c')] }));
  const fea = ufoText(r, 'features.fea');
  assert.match(fea, /@shorts = \[ a\n# b\nc\n\];/, 'the class is closed on a line of its own, as glyphsLib writes it');
});

test('real fonts 2: Glyphs vertical metric parameters and Use Typo Metrics reach the font info, as glyphsLib maps them', () => {
  const r = readGlyphs(glyphsFile({
    fontParams: '{ name = "Use Typo Metrics"; value = 1; }',
    masterParams: '{ name = typoAscender; value = 950; }, { name = typoDescender; value = -250; }, { name = typoLineGap; value = 0; }, { name = winAscent; value = 979; }, { name = winDescent; value = -222; }, { name = hheaAscender; value = 950; }, { name = hheaDescender; value = -250; }',
    glyphs: [glyph('a', { unicode: 97 })],
  }));
  const info = parsePlist(ufoText(r, 'fontinfo.plist'));
  assert.deepEqual([info.openTypeOS2TypoAscender, info.openTypeOS2TypoDescender, info.openTypeOS2TypoLineGap], [950, -250, 0]);
  assert.deepEqual([info.openTypeOS2WinAscent, info.openTypeOS2WinDescent], [979, 222], 'win descent is positive, as glyphsLib makes it');
  assert.deepEqual([info.openTypeHheaAscender, info.openTypeHheaDescender], [950, -250]);
  assert.deepEqual(info.openTypeOS2Selection, [7]);
  assert.deepEqual([info.openTypeOS2Type, info.postscriptUnderlinePosition, info.postscriptUnderlineThickness], [[3], -100, 50], 'Glyphs\' defaults where ufo2ft\'s differ');
  assert.ok(!r.report.notImported['master custom parameter typoAscender'] && !r.report.notImported['font custom parameter Use Typo Metrics'], 'no longer listed as not imported');
});

test('#238: .glyphs export writes vertical metrics back as custom parameters, so a round trip keeps them', () => {
  const r = readGlyphs(glyphsFile({
    fontParams: '{ name = "Use Typo Metrics"; value = 1; }',
    masterParams: '{ name = typoAscender; value = 950; }, { name = typoDescender; value = -250; }, { name = typoLineGap; value = 0; }, { name = winAscent; value = 979; }, { name = winDescent; value = 222; }, { name = hheaAscender; value = 950; }, { name = panose; value = (2,11,5,2,4,5,4,2,2,4); }',
    glyphs: [glyph('a', { unicode: 97 })],
  }));
  const font = readSources(r.tree, r.designspace).font;
  const out = writeGlyphs(font, r.tree, '');
  const again = readGlyphs(out.text);
  const before = parsePlist(ufoText(r, 'fontinfo.plist')), after = parsePlist(ufoText(again, 'fontinfo.plist'));
  for (const k of ['openTypeOS2TypoAscender', 'openTypeOS2TypoDescender', 'openTypeOS2TypoLineGap', 'openTypeOS2WinAscent', 'openTypeOS2WinDescent', 'openTypeHheaAscender', 'openTypeOS2Panose', 'openTypeOS2Selection', 'openTypeOS2Type', 'postscriptUnderlinePosition']) {
    assert.deepEqual(after[k], before[k], k);
  }
  assert.equal(after.openTypeOS2TypoAscender, 950);
  assert.ok(!/fsType|underlinePosition/.test(out.text), "Glyphs' own defaults are not written out");
  assert.match(out.text, /name = "Use Typo Metrics";\nvalue = 1;/);
});

test('real fonts 2: nonspacing marks get no width, as Glyphs exports them, and their width comes back in .glyphs (Figtree acutecomb)', async () => {
  const r = readGlyphs(glyphsFile({ glyphs: [
    glyph('acutecomb', { unicode: 769, width: 300 }), glyph('acutecomb.case', { width: 310 }), glyph('acutecomb-cy', { width: 320 }),
    glyph('dieresiscomb', { unicode: 776, width: 300 }), glyph('dieresiscomb_acutecomb', { width: 330 }),
    glyph('acute', { unicode: 180, width: 300 }), glyph('dotabove-ar', { width: 400 }), glyph('dotabove-ar.ss01', { width: 400 }),
    glyph('dieresiscmb', { width: 300 }), glyph('dotabove-ar_dotabove-ar', { width: 500 }), glyph('dot-xx', { width: 200 }), glyph('ring', { width: 250, category: 'Mark', subCategory: 'Nonspacing' }),
  ] }));
  const width = (n) => Number(/<advance width="([\d.]+)"/.exec(ufoText(r, `/${n.replace(/[A-Z]/g, (c) => `${c}_`)}.glif`))[1]);
  for (const n of ['acutecomb', 'acutecomb.case', 'acutecomb-cy', 'dieresiscomb_acutecomb', 'ring']) assert.equal(width(n), 0, `${n} has no width`);
  assert.equal(width('acute'), 300, 'a spacing accent keeps its width');
  // #235: Glyphs' glyph data names these marks, by name, alternative name, base name or first ligature part.
  for (const n of ['dotabove-ar', 'dotabove-ar.ss01', 'dieresiscmb', 'dotabove-ar_dotabove-ar']) assert.equal(width(n), 0, `${n} is a mark by its name`);
  assert.equal(width('dot-xx'), 200, 'a name the glyph data does not know keeps its width');
  assert.match(ufoText(r, '/acutecomb.case.glif'), /com\.schriftgestaltung\.Glyphs\.originalWidth<\/key>\s*<integer>310</);
  const font = readSources(r.tree, r.designspace).font;
  const back = parseGlyphsWidths(writeGlyphs(font, r.tree, ''));
  assert.equal(back['acutecomb.case'], 310, '.glyphs export restores the width');
});

// ---------------------------------------------------------------- helpers

function nameTable(bytes) {
  const t = readSfnt(bytes).tables.get('name');
  const v = new DataView(t.buffer, t.byteOffset, t.byteLength);
  const count = v.getUint16(2), strings = v.getUint16(4);
  const out = new Map();
  for (let i = 0; i < count; i++) {
    const r = 6 + i * 12;
    if (v.getUint16(r) !== 3) continue;
    const id = v.getUint16(r + 6), len = v.getUint16(r + 8), off = v.getUint16(r + 10);
    let s = '';
    for (let k = 0; k < len; k += 2) s += String.fromCharCode(v.getUint16(strings + off + k));
    out.set(id, s);
  }
  return out;
}

function parseGlyphsWidths(result) {
  const src = typeof result === 'string' ? result : text(result.text ?? result.bytes ?? result);
  const out = {};
  for (const m of src.matchAll(/glyphname = "?([^";\n]+)"?;[\s\S]*?width = ([\d.]+);/g)) out[m[1]] = Number(m[2]);
  return out;
}

// ---------------------------------------------------------------- #237: export file names

const designspaceWith = (instances) => `<?xml version='1.0' encoding='UTF-8'?>
<designspace format="5.0">
  <axes><axis tag="wght" name="Weight" minimum="300" maximum="700" default="300"/></axes>
  ${sources}
  <instances>${instances}</instances>
</designspace>`;
const inst = (style, wght, attrs = '') => `<instance familyname="Probe" stylename="${style}"${attrs}><location><dimension name="Weight" xvalue="${wght}"/></location></instance>`;

test('#237: a static instance is named after its designspace filename, as fontmake names it; otherwise after its PostScript name', async () => {
  const { compileFonts: build, plannedFiles } = await import('../src/export/compile.js');
  const { exportTargets } = await import('../src/export/sources.js');
  const { tree, font } = family(designspaceWith(inst('Thin Text', 400, ' filename="instances/Probe-Thin.ufo" postscriptfontname="Probe-9ptThin"') + inst('Medium', 500, ' filename="..\\\\up\\\\Probe-Mid.ufo"') + inst('SemiBold', 600)));
  const r = await build(font, { format: 'ttf', tree, srcDir: 'src' });
  assert.deepEqual(r.failed, []);
  const names = r.fonts.map((f) => f.fileName).sort();
  assert.ok(names.includes('Probe-Thin.ttf'), names.join(', '));
  assert.ok(names.includes('Probe-Mid.ttf'), 'only the last part of the path names the file, never a folder');
  assert.ok(names.includes('Probe-SemiBold.ttf'), 'no filename: the PostScript name');
  // The plan, made before anything is built, names the same files.
  const planned = plannedFiles(font, exportTargets(font).targets, 'ttf').map((p) => p.fileName).sort();
  for (const n of names) assert.ok(planned.includes(n), n);
});

test('#237: two instances with one file name are named on open, in the export plan, and refused before anything is built', async () => {
  const { compileFonts: build, exportNameProblems } = await import('../src/export/compile.js');
  const { plannedExportFiles } = await import('../src/store/files.js');
  // Plus Jakarta Sans' second "Regular" at 200; Mutator Sans' shared postscriptfontname.
  const { tree, font } = family(designspaceWith(inst('Regular', 400) + inst('Regular', 350) + inst('Medium', 500, ' postscriptfontname="Probe-Same"') + inst('Book', 450, ' postscriptfontname="Probe-Same"')));
  const problems = exportNameProblems(font).map((p) => p.problem);
  assert.deepEqual(problems, ['instance:Regular and instance:Regular:2 would both be exported as Probe-Regular', 'instance:Medium and instance:Book would both be exported as Probe-Same']);
  const plan = plannedExportFiles(font, 'otf');
  assert.deepEqual(plan.clashes.map((c) => c.fileName), ['Probe-Regular.otf', 'Probe-Same.otf']);
  const t0 = performance.now();
  await assert.rejects(build(font, { format: 'ttf', tree, srcDir: 'src' }), /instance:Regular and instance:Regular:2 would both be written as Probe-Regular\.ttf; instance:Medium and instance:Book would both be written as Probe-Same\.ttf/);
  assert.ok(performance.now() - t0 < 200, 'refused before any font is built');
  // --only picks one of them, which builds.
  const one = await build(font, { format: 'ttf', tree, srcDir: 'src', only: 'instance:Regular:2' });
  assert.deepEqual(one.fonts.map((f) => f.fileName), ['Probe-Regular.ttf']);
});

test('#237: a filename a file system cannot store is refused for that instance, and the others build', async () => {
  const { compileFonts: build, exportNameProblems } = await import('../src/export/compile.js');
  const { tree, font } = family(designspaceWith(inst('Regular', 400, ' filename="Probe:Regular.ufo"') + inst('Medium', 500)));
  assert.match(exportNameProblems(font)[0].problem, /instance Regular: its designspace filename "Probe:Regular\.ufo" gives the file name "Probe:Regular", which macOS or Windows cannot store/);
  const r = await build(font, { format: 'ttf', tree, srcDir: 'src' });
  assert.deepEqual(r.failed.map((f) => f.font), ['Regular']);
  assert.ok(r.fonts.some((f) => f.fileName === 'Probe-Medium.ttf'));
});

test('#237: a master whose file name an instance\'s filename repeats is built once, from the instance', async () => {
  const { compileFonts: build } = await import('../src/export/compile.js');
  const { tree, font } = family(designspaceWith(inst('Light Text', 300, ' filename="instances/Probe-Light.ufo"')));
  const r = await build(font, { format: 'ttf', tree, srcDir: 'src' });
  assert.deepEqual(r.fonts.map((f) => [f.fileName, f.target.kind]).sort(), [['Probe-Bold.ttf', 'master'], ['Probe-Light.ttf', 'instance']]);
});
