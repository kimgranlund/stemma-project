// A Glyphs 3 .glyphs file -> a designspace and one UFO 3 per master, as a tree
// of files (Map of path -> text). The tree then opens like any UFO folder
// (store.importTree), so ids, the open check and the report are shared.
//
// The mapping follows glyphsLib 6.17 (builder/*.py), checked on 11 December 2026:
//   fontMaster            -> one UFO; axesValues -> its designspace location; master id kept in com.stemma.masterId
//   metrics/metricValues  -> ascender, capHeight, xHeight, descender (the first entry of each type)
//   glyph                 -> .glif; unicode (decimal in Glyphs 3), category and subCategory (com.stemma.*),
//                            color -> public.markColor and note -> <note> (builder/glyph.py, read 16 December 2026),
//                            tags -> com.stemma.tags (classes.py GSGlyph, read 16 December 2026),
//                            export = 0 -> public.skipExportGlyphs
//   master layer          -> width, paths, components (ref, pos, scale, angle), anchors
//   closed path           -> its last node is the start node, so it moves to the front (builder/paths.py)
//   node (x,y,t[s])       -> l line, c curve, q qcurve, o off-curve; s smooth
//   kernRight / kernLeft  -> public.kern1.<group> / public.kern2.<group> (builder/groups.py)
//   kerningLTR[master]    -> that UFO's kerning.plist; @MMK_L_ -> public.kern1., @MMK_R_ -> public.kern2.
//   classes, featurePrefixes, features -> features.fea (Glyphs' variable syntax converted: variableFeatures.js)
//   default master        -> glyphsLib's get_regular_master (builder/axes.py): "Variable Font Origin"
//                            (a master id), the old "Variation Font Origin" (a master name), the master
//                            named by the style all masters share ("Regular" when none), else the first
//   axes, instances       -> designspace axes (user range and <map>) and instances, as glyphsLib's
//                            to_designspace_axes and to_designspace_instances give them (axes.js, 6.17.2,
//                            read 12 December 2026): Axis Mappings, else Axis Location on every master,
//                            else the active instances' weight and width classes
//   variable font settings -> <variable-fonts> (type = variable instances; axes.js variableFontSettings, #252)
//   bracket layers        -> <glyph>.BRACKET.varAltNN glyphs and designspace <rules> (brackets.js, glyphsLib
//                            6.17.2 builder/bracket_layers.py and its preflight transformations, read 12 December 2026);
//                            the "Feature for Feature Variations" parameter -> processing="last" (rclt) or the
//                            varLib feature tag lib key
// Brace layers become intermediates (a UFO layer and a sparse source each).
// Everything else (colour layers, backgrounds, hints, guides,
// other custom parameters, RTL kerning, user data) is listed in the report as
// not imported. Glyphs 2 files come in through glyphs2.js and
// .glyphspackage folders through package.js, both as Glyphs 3-shaped data.

import { parseOpenStep } from './openstep.js';
import { designspaceAxes, designspaceInstances, variableFontSettings } from './axes.js';
import { preflightBrackets, bracketGlyphs, expandKerning, BRACKET_LAYER_KEY } from './brackets.js';
import { withAxisNumbers, finiteDesignspace, badDesign } from './axisNumbers.js';
import { isGlyphs2, upgradeGlyphs2, numberOr, numberOrText } from './glyphs2.js';
import { infoFromParams, paramOfInfo, GLYPHS_DEFAULT_INFO } from './customParams.js';
import { convertVariableFeatures } from './variableFeatures.js';
import glyphData from '../../vendor/glyphdata/nonspacing-marks.json' with { type: 'json' };
import { fitsAxis } from '../../formats/designspace.js';
import { writePlist, toPlistLines, UnreadNumber } from '../../formats/plist.js';
import { escapeAttr, escapeText, formatNumber } from '../../formats/xml.js';
import { LABEL_COLORS, labelOfGlyphsColor, markColorOfRgba } from '../../core/glyphProperties.js';
import { glyphFileName } from '../glif.js';
import { soundEntries, textOfNumber } from '../unreadable.js';
import { INFO_TYPES } from '../fontInfoTypes.js';
import { placeOfWrong, rightTypes, saidOfWrong } from '../plistTypes.js';
import { inGlyph } from '../fileFaults.js';
import { safeName } from '../../formats/filePaths.js';
import { MASTER_ID_KEY } from '../ufo.js';
import { SMART_LAYER } from '../ufoLayers.js';

const METRIC_KEYS = { ascender: 'ascender', 'cap height': 'capHeight', 'x-height': 'xHeight', descender: 'descender' };
const NODE_TYPES = { l: 'line', c: 'curve', q: 'qcurve', o: null };
const PROPERTY_KEYS = { copyrights: 'copyright', designers: 'openTypeNameDesigner', designer: 'openTypeNameDesigner', manufacturers: 'openTypeNameManufacturer', manufacturer: 'openTypeNameManufacturer', designerURL: 'openTypeNameDesignerURL', manufacturerURL: 'openTypeNameManufacturerURL', licenses: 'openTypeNameLicense', licenseURL: 'openTypeNameLicenseURL', trademarks: 'trademark', descriptions: 'openTypeNameDescription' };
const KNOWN_FONT_KEYS = new Set(['.appVersion', '.formatVersion', '.upgradedFrom', 'kerningRTL', 'kerningVertical', 'axes', 'classes', 'date', 'familyName', 'featurePrefixes', 'features', 'fontMaster', 'glyphs', 'kerningLTR', 'metrics', 'properties', 'unitsPerEm', 'versionMajor', 'versionMinor', 'DisplayStrings', 'customParameters', 'instances']);
const KNOWN_GLYPH_KEYS = new Set(['glyphname', 'unicode', 'category', 'subCategory', 'export', 'kernLeft', 'kernRight', 'layers', 'lastChange', 'color', 'note', 'tags', 'case', 'script', 'production', 'partsSettings']);
/** The glyph's note on its way to the default master's glif: taken out by layerGlif and written as <note>, never as a lib key. */
const NOTE = 'com.stemma.glyphNote';
/** What a person calls a master's metric or a glyph's setting, for a number that cannot be read. @type {Record<string, string>} */
const METRIC_WORDS = { ascender: 'the ascender', capHeight: 'the cap height', xHeight: 'the x-height', descender: 'the descender', unitsPerEm: 'the units per em' };
/** @type {Record<string, string>} */
const SETTING_WORDS = { 'com.stemma.glyphAxes': 'its smart component axes', 'com.stemma.glyphLocation': 'its place on the smart component axes', 'com.stemma.componentValues': 'the settings of its smart components', 'com.stemma.bracketLayer': 'the range of its bracket layer' };
const kernWord = (/** @type {string} */ side) => side.replace(/^public\.kern[12]\.(.*)$/, 'the group $1');
const KNOWN_LAYER_KEYS = new Set(['layerId', 'associatedMasterId', 'width', 'shapes', 'anchors', 'name', 'partSelection']);


/** Report a number that cannot be read, or more of one thing. at: where in the Glyphs file, by its own names and ids; was: its text; said: what the line says for it, its text when left out; glyph is a name here. @typedef {(what: string, places: { at: string[], was: string, said?: string, used?: number, glyph?: string, master?: string }[], left?: string, layer?: boolean) => void} Unread left: what was left out, when it is more than the number; layer: whether that is a layer, which Stemma then does not have */

/** A glyph's code points, without those that are none, each told to unread. @param {any} g @param {Unread} unread @returns {number[]} */
const codePointsOf = (g, unread) => [g.unicode].flat().flatMap((u, i) => {
  const cp = u instanceof UnreadNumber || String(u).trim() === '' ? NaN : Number(u); // glyphs2.js marks what was no hexadecimal
  if (Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff) return [cp];
  unread(`${g.glyphname}: a code point`, [{ at: ['glyph', String(g.glyphname), 'unicode', String(i + 1)], was: textOfNumber(typeof u === 'object' ? numberOrText(u) : u), glyph: String(g.glyphname) }]);
  return [];
});

/**
 * Convert .glyphs text (Glyphs 2 or 3). Returns { tree: Map(path -> text), designspace: path,
 * formatVersion: 2 | 3, report: { problems: [...], notImported: { what: count } } }.
 */
export function readGlyphs(text, { fileName = 'Font.glyphs' } = {}) {
  return readGlyphsData(parseOpenStep(text), { fileName });
}

/**
 * The same, from parsed data (a .glyphs file, or a .glyphspackage put together by package.js).
 * @param {any} doc @param {{ fileName?: string, asUser?: Set<string> }} [opts] asUser: for its own second reading, the tags of the axes that the first one gave a range no font can hold
 */
export function readGlyphsData(doc, { fileName = 'Font.glyphs', asUser = new Set() } = {}) {
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.fontMaster) || !doc.fontMaster.length) throw new Error(`${fileName} is not a .glyphs file.`);
  const formatVersion = isGlyphs2(doc) ? 2 : Number(doc['.formatVersion']);
  if (formatVersion !== 2 && formatVersion !== 3) throw new Error(`${fileName} is in Glyphs file format ${doc['.formatVersion']}; Stemma reads formats 2 and 3.`);
  const given = formatVersion === 2 ? upgradeGlyphs2(doc) : doc;
  const notImported = {};
  const skip = (what, k = 1) => { notImported[what] = (notImported[what] ?? 0) + k; };
  /** Numbers the file has that a font cannot hold, each left out or replaced. @type {import('../openingReport.js').OpeningProblem[]} */
  const unreadable = [];
  /** @type {Unread} */
  const unread = (what, places, left = 'it was left out', layer = false) => {
    const said = places.map(({ was, said: v = was }) => (v.trim() === '' ? 'empty' : v)).join(' and '), [{ used }] = places;
    const problem = `${what} was ${said}, which ${places.length > 1 ? 'are not numbers' : 'is not a number'} a font can hold, ${used === undefined ? `so ${left}` : `and is now ${used}`}. Set it again${layer ? ' there' : ''}`;
    unreadable.push({ file: fileName, problem, fix: layer ? 'Mend it in Glyphs and open the file again.' : 'Set it in Stemma, or mend it in Glyphs and open the file again.', altered: true, places: places.map(({ said: _, ...place }) => ({ kind: 'unread', file: fileName, ...place })) });
  };
  /** @param {any} obj @param {string} what */
  const listed = (obj, what) => { if (Array.isArray(obj.customParameters ?? [])) return obj; skip(`${what} custom parameters that are no list`); return { ...obj, customParameters: undefined }; };
  const src = withAxisNumbers({ ...listed(given, 'font'), fontMaster: given.fontMaster.map((/** @type {any} */ m) => listed(m, 'master')), ...(given.instances ? { instances: given.instances.map((/** @type {any} */ i) => listed(i, 'instance')) } : {}) }, unread, asUser);
  for (const k of Object.keys(src)) if (!KNOWN_FONT_KEYS.has(k)) skip(`font ${k}`);
  const fontInfo = {};
  const fontMapped = infoFromParams(src.customParameters, fontInfo);
  /** Font info without the values of another type than UFO has, such as fsType = 3 for a list, said by the parameter's name. @param {Record<string, any>} info @param {string} whose @param {string[]} at @param {string} [master] */
  const typed = (info, whose, at, master) => {
    /** @type {import('../plistTypes.js').WrongType[]} */
    const wrong = [];
    const right = rightTypes(info, (key) => INFO_TYPES.get(key), wrong);
    for (const w of wrong) unreadable.push({ file: fileName, problem: `${whose}: the custom parameter ${saidOfWrong([{ ...w, called: paramOfInfo(w.at[0]) }]).text}, so it was left out. Mend it in Glyphs and open the file again`, fix: 'Mend it in Glyphs and open the file again.', altered: true, places: [{ ...placeOfWrong(fileName, w, at), ...(master ? { master } : {}) }] });
    return right;
  };
  const familyInfo = typed(fontInfo, 'the font', ['font']);
  for (const p of src.customParameters ?? []) if (!fontMapped.has(p.name) && !['Variable Font Origin', 'Axis Mappings', 'Feature for Feature Variations'].includes(p.name)) skip(`font custom parameter ${p.name}`);
  if (src.kerningRTL) skip('right-to-left kerning');
  if (src.kerningVertical) skip('vertical kerning');

  const family = src.familyName ?? fileName.replace(/\.glyphs$/i, '');
  const base = safeName(family, 'Font');
  const axes = (src.axes ?? []).map((a) => ({ name: a.name, tag: a.tag, hidden: String(a.hidden ?? '0') === '1', implicit: a.implicit }));
  // The first metric of each type, as glyphsLib's GSFontMaster._get_metric takes it (a filter does not count).
  const seenTypes = new Set();
  const metricTypes = (src.metrics ?? []).map((m) => { const k = METRIC_KEYS[m.type]; if (!k || seenTypes.has(k)) return null; seenTypes.add(k); return k; });

  // Font info shared by every master.
  const info = { familyName: family, unitsPerEm: numberOrText(src.unitsPerEm, 1000) };
  if (src.versionMajor !== undefined) info.versionMajor = numberOrText(src.versionMajor);
  if (src.versionMinor !== undefined) info.versionMinor = numberOrText(src.versionMinor);
  if (src.date) { const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d:\d\d:\d\d)/.exec(src.date); if (m) info.openTypeHeadCreated = `${m[1]}/${m[2]}/${m[3]} ${m[4]}`; }
  for (const p of src.properties ?? []) {
    const key = PROPERTY_KEYS[p.key];
    const v = p.value ?? (p.values ?? []).find((x) => x.language === 'dflt' || x.language === 'ENG')?.value ?? p.values?.[0]?.value;
    if (key && v != null) info[key] = v;
    else skip(`font property ${p.key}`);
  }

  const masters = src.fontMaster.map((m, i) => {
    const metrics = {};
    (m.metricValues ?? []).forEach((v, k) => { if (metricTypes[k]) metrics[metricTypes[k]] = numberOrText(v.pos); });
    const location = Object.fromEntries(axes.map((a, k) => [a.name, numberOr(m.axesValues?.[k])]));
    for (const k of Object.keys(m)) if (!['id', 'name', 'axesValues', 'metricValues', 'iconName', 'visible', 'customParameters'].includes(k)) skip(`master ${k}`);
    const masterInfo = { ...GLYPHS_DEFAULT_INFO, ...familyInfo };
    const mapped = infoFromParams(m.customParameters, masterInfo);
    for (const p of m.customParameters ?? []) if (!mapped.has(p.name) && p.name !== 'Axis Location') skip(`master custom parameter ${p.name}`);
    return { id: String(m.id), name: m.name ?? `Master ${i + 1}`, metrics, location, info: { ...GLYPHS_DEFAULT_INFO, ...familyInfo, ...typed(masterInfo, m.name ?? `Master ${i + 1}`, ['master', String(m.id)], String(m.id)) }, dir: `${base}-${safeName(m.name, `Master${i + 1}`)}.ufo` };
  });
  const taken = new Set();
  for (const m of masters) { while (taken.has(m.dir.toLowerCase())) m.dir = m.dir.replace(/\.ufo$/, '-2.ufo'); taken.add(m.dir.toLowerCase()); }
  const defaultMaster = regularMaster(src.customParameters, masters);
  // User-space axes and instances, as glyphsLib builds them (axes.js).
  const srcMasters = src.fontMaster.map((m) => ({ ...m, id: String(m.id) }));
  const { axes: dsAxes, unmapped } = designspaceAxes(src, axes, srcMasters, srcMasters.find((m) => m.id === defaultMaster.id));
  // An axis with no map has the masters' own values in the font, so those are read again by what a font can hold.
  const tooFar = dsAxes.filter((a) => !asUser.has(a.tag) && !(fitsAxis(a.min) && fitsAxis(a.max)));
  if (tooFar.length) return readGlyphsData(doc, { fileName, asUser: new Set([...asUser, ...tooFar.map((a) => a.tag)]) });
  const dsInstances = designspaceInstances(src, axes, dsAxes, unmapped, family);
  // Variable font settings (Glyphs 3 instances with type = variable) -> <variable-fonts> (#252).
  const varFonts = variableFontSettings(src, dsAxes, family).map((vf) => ({ ...vf, info: soundEntries(typed(vf.info, `the variable font setting ${vf.name}`, ['instance', String(vf.number)]), (key, v, was) => unread(`the variable font setting ${vf.name}: the font info ${key}`, [{ at: ['instance', String(vf.number), key], was, said: v }])) }));
  for (const inst of src.instances ?? []) {
    const vf = inst.type === 'variable' ? varFonts.find((v) => v.name === String(inst.name ?? 'Regular')) : null;
    for (const p of inst.customParameters ?? []) {
      if (vf ? vf.mapped.has(p.name) : ['Axis Location', 'familyName', 'postscriptFontName', 'weightClass', 'widthClass'].includes(p.name)) continue;
      skip(`${inst.type === 'variable' ? 'variable font setting' : 'instance'} custom parameter ${p.name}`);
    }
  }

  // Glyphs, kerning groups and the glyph order.
  const order = [];
  const skipExport = [];
  const groups = {};
  const glifs = new Map(masters.map((m) => [m.id, new Map()]));
  const smartGlifs = new Map(masters.map((m) => [m.id, []])); // master id -> [Map(name -> glif)] by smart layer index
  const masterIds = new Set(masters.map((m) => m.id));
  // Smart parts (partsSettings) whose placements Stemma draws live: src/core/smart.js.
  const parts = new Set((src.glyphs ?? []).filter((g) => g.partsSettings?.length).map((g) => String(g.glyphname)));
  // Bracket layers, after glyphsLib's preflight: reverse brackets resolved, composites given their components' brackets.
  // A layer's place is read only as far as the designspace has axes, and a layer with a bad number there is left out: at a made-up place nothing would show it.
  /** @param {string} name @param {any} layer @param {string} what @param {{ v: any, at: string[] }[]} values @param {string} [left] @returns {boolean} whether the numbers that place the layer can be read; it is said when not */
  const placed = (name, layer, what, values, left = 'the layer was left out with its drawing, which is still in the Glyphs file') => {
    const master = String(layer.associatedMasterId);
    const bad = values.flatMap(({ v, at }) => { const was = badDesign(v); return was === undefined ? [] : [{ at: ['glyph', name, 'layer', String(layer._from ?? layer.layerId), ...at], was, glyph: name, master }]; });
    if (bad.length) unread(`${name}: ${what}${layer.name ? ` ${layer.name}` : ''} in ${masters.find((m) => m.id === master)?.name}`, bad, left, true);
    return !bad.length;
  };
  /** Where a number is in the file: in an attribute, or in the name of a Glyphs 2 layer. @param {string[]} attribute */
  const inLayer = (...attribute) => (formatVersion > 2 ? attribute : ['name', ...attribute.slice(1, 2)]);
  const pre = preflightBrackets(src.glyphs ?? [], masterIds, formatVersion, (g, l, own) => placed(String(g.glyphname), l, `a limit of the ${own ? 'bracket layer' : 'range of the layer'}`,
    l._rules.slice(0, dsAxes.length).flatMap((/** @type {any[]} */ r, /** @type {number} */ k) => ['min', 'max'].map((end, side) => ({ v: r[side], at: inLayer('axisRules', String(k + 1), end) }))),
    own ? undefined : `glyphs that use ${g.glyphname} get no bracket layer from it. The number is still in the Glyphs file`));
  const brackets = [];
  const masterLayers = new Map(); // glyph -> master id -> master layer, for implicit bracket layers
  const glyphLibs = new Map();
  const braces = new Map(); // master id + layer name -> { master, name, coordinates, glifs }
  const codePoints = new Map((src.glyphs ?? []).filter((g) => g.unicode !== undefined).map((g) => [String(g.glyphname), codePointsOf(g, unread)]));
  for (const g of pre.glyphs) {
    const name = String(g.glyphname);
    order.push(name);
    for (const k of Object.keys(g)) if (!KNOWN_GLYPH_KEYS.has(k)) skip(`glyph ${k}`);
    const unicodes = codePoints.get(name) ?? [];
    if (String(g.export) === '0') skipExport.push(name);
    if (g.kernRight) (groups[`public.kern1.${g.kernRight}`] ??= []).push(name);
    if (g.kernLeft) (groups[`public.kern2.${g.kernLeft}`] ??= []).push(name);
    const glyphLib = {};
    if (g.category) glyphLib['com.stemma.category'] = g.category;
    if (g.subCategory) glyphLib['com.stemma.subCategory'] = g.subCategory;
    // A colour label (a number) or an RGBA colour -> public.markColor, as glyphsLib's builder/glyph.py; the note -> <note>.
    // A colour that is neither (glyphsLib logs it as invalid) is not brought in.
    const label = labelOfGlyphsColor(g.color), rgba = markColorOfRgba(g.color);
    if (label != null) glyphLib['public.markColor'] = LABEL_COLORS[label];
    else if (rgba) glyphLib['public.markColor'] = rgba;
    else if (g.color !== undefined) skip('glyph color that is neither a label nor an RGBA colour');
    if (g.note) glyphLib[NOTE] = String(g.note);
    // Glyphs 3 tags (glyphsLib classes.py GSGlyph) -> com.stemma.tags.
    const tags = [g.tags ?? []].flat().map(String).filter(Boolean);
    if (tags.length) glyphLib['com.stemma.tags'] = tags;
    const axes = (g.partsSettings ?? []).map((a) => ({ name: String(a.name), min: numberOrText(a.bottomValue), max: numberOrText(a.topValue) }));
    if (axes.length) glyphLib['com.stemma.glyphAxes'] = axes;
    // Glyphs poles (1 = bottom, 2 = top) -> values on the axes.
    const location = (sel) => Object.fromEntries(axes.filter((a) => sel?.[a.name] !== undefined).map((a) => [a.name, String(sel[a.name]) === '1' ? a.min : a.max]));
    glyphLibs.set(name, glyphLib);
    const zeroWidth = nonspacingMark(name, g, codePoints);
    const smartCount = new Map();
    for (const layer of g.layers ?? []) {
      const lid = String(layer.layerId);
      const owner = String(layer.associatedMasterId ?? '');
      if (axes.length && layer.partSelection && masterIds.has(owner) && !masterIds.has(lid)) {
        const k = smartCount.get(owner) ?? 0;
        smartCount.set(owner, k + 1);
        const list = smartGlifs.get(owner);
        list[k] ??= new Map();
        list[k].set(name, layerGlif(name, unicodes, layer, { 'com.stemma.glyphLocation': location(layer.partSelection), 'com.stemma.smartLayerId': `s${k + 1}` }, skip, parts, unread, owner));
        continue;
      }
      if (layer._rules && masterIds.has(owner) && !masterIds.has(lid) && !String(layer.name ?? '').includes('.background')) {
        brackets.push({ glyph: name, layer, master: owner, exported: String(g.export) !== '0' });
        continue;
      }
      const brace = masterIds.has(owner) && !masterIds.has(lid) && braceOf(layer, formatVersion);
      if (brace) {
        if (!placed(name, layer, 'a coordinate of the brace layer', brace.coordinates.flatMap((v, k) => (dsAxes.some((a) => a.name === src.axes[k]?.name) ? [{ v, at: inLayer('coordinates', String(k + 1)) }] : [])))) continue;
        // A brace layer: one UFO layer per name in its master's UFO, and one sparse source each (glyphsLib to_ufo_layer, _to_designspace_source_layer).
        const key = `${owner}\u0000${brace.name}`;
        if (!braces.has(key)) braces.set(key, { master: owner, name: brace.name, coordinates: brace.coordinates, glifs: new Map() });
        const lib = {};
        braces.get(key).glifs.set(name, layerGlif(name, unicodes, zeroWidth ? markLayer(layer, lib) : layer, lib, skip, parts, unread, owner));
        continue;
      }
      if (layer.associatedMasterId || !masterIds.has(lid)) { skip('other layers (alternates, colour layers)'); continue; }
      if (!masterLayers.has(name)) masterLayers.set(name, new Map());
      masterLayers.get(name).set(lid, layer);
      for (const k of Object.keys(layer)) if (!KNOWN_LAYER_KEYS.has(k) && !k.startsWith('_')) skip(`layer ${k}`); // _rules: added by preflightBrackets
      const lib = lid === defaultMaster.id ? { ...glyphLib } : {};
      if (axes.length && layer.partSelection) lib['com.stemma.glyphLocation'] = location(layer.partSelection);
      glifs.get(lid).set(name, layerGlif(name, unicodes, zeroWidth ? markLayer(layer, lib) : layer, lib, skip, parts, unread, lid));
    }
  }

  // Bracket glyphs: written to each master, kerned as their parent, swapped in by the rules.
  const kerns = new Map(masters.map((m) => [m.id, convertKerning(src.kerningLTR?.[m.id], m, unread)]));
  const extraNames = [];
  const { glyphs: bracketed, rules } = brackets.length ? bracketGlyphs(brackets, dsAxes, masters.map((m) => m.id), masterLayers) : { glyphs: [], rules: [] };
  let nonExportBracket = false;
  for (const b of bracketed) {
    if (!extraNames.includes(b.name)) extraNames.push(b.name);
    const lib = b.master === defaultMaster.id ? { ...glyphLibs.get(b.parent) } : {};
    // Where the glyph came from, so a .glyphs export writes it back as a bracket layer (writeGlyphs.js).
    lib[BRACKET_LAYER_KEY] = { glyph: b.parent, ...(b.implicit || b.layer._synthesized ? { implicit: true } : { name: String(b.layer.name ?? ''), axisRules: (b.layer._rules ?? []).map(([lo, hi]) => ({ ...(lo != null ? { min: lo } : {}), ...(hi != null ? { max: hi } : {}) })) }) };
    glifs.get(b.master).set(b.name, layerGlif(b.name, [], b.layer, lib, skip, parts, unread, b.master));
    if (skipExport.includes(b.parent)) { if (!skipExport.includes(b.name)) skipExport.push(b.name); nonExportBracket = true; }
    expandKerning(b.parent, b.name, groups, kerns.get(b.master));
  }
  if (nonExportBracket) skipExport.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const featureTag = (src.customParameters ?? []).find((p) => p.name === 'Feature for Feature Variations' && String(p.disabled) !== '1')?.value;
  const dsRules = { rules, last: featureTag === 'rclt', tag: featureTag && featureTag !== 'rclt' && featureTag !== 'rvrn' ? String(featureTag) : null };

  // features.fea: classes, prefixes, then features, as glyphsLib writes them.
  const fea = [];
  // A class keeps its code's line breaks, so a # comment in it ends at its line (glyphsLib builder/features.py).
  for (const c of src.classes ?? []) fea.push(commentIf(c.disabled, `@${String(c.name).replace(/^@/, '')} = [ ${String(c.code ?? '')}\n];`));
  for (const p of src.featurePrefixes ?? []) fea.push(`# Prefix: ${p.name ?? ''}\n${commentIf(p.disabled, p.code ?? '')}`);
  for (const f of src.features ?? []) {
    const tag = f.tag ?? f.name;
    if (f.automatic === '1') skip('automatic features (kept as their last generated code)');
    fea.push(commentIf(f.disabled, `feature ${tag} {\n${f.automatic === '1' ? '# automatic\n' : ''}${f.code ?? ''}\n} ${tag};`));
  }
  // Glyphs' variable syntax (condition, #ifdef VARIABLE, (wght:900) values) in feaLib's, as glyphsLib writes it.
  // Code the converter refuses stays as written, and the report says why: the export names the line.
  const problems = [...pre.warnings];
  let feaText = fea.length ? fea.join('\n\n') + '\n' : '';
  if (feaText) {
    try {
      const converted = convertVariableFeatures(feaText, dsAxes);
      feaText = converted.fea;
      problems.push(...converted.warnings);
    } catch (e) {
      problems.push(`features: ${/** @type {Error} */ (e).message}; the feature code is kept as written`);
    }
  }

  // Write the tree.
  const tree = new Map();
  const dsPath = `${base}.designspace`;
  // Brace sources after their master, sorted by location, at the brace's coordinates filled up from the master's (glyphsLib).
  const braceSources = [...braces.values()].map((b) => {
    const m = masters.find((x) => x.id === b.master);
    const location = Object.fromEntries(axes.map((a, k) => [a.name, k < b.coordinates.length ? b.coordinates[k] : m.location[a.name]]));
    return { ...b, dir: m.dir, sourceName: `${family} ${m.name} ${b.name}`, location, folder: `glyphs.${glyphFileName(b.name, new Set()).replace(/\.glif$/, '')}` };
  });
  tree.set(dsPath, designspaceText({ axes: dsAxes, masters, instances: dsInstances, braceSources, ...dsRules }, variableFontsXML(varFonts), unread));
  for (const m of masters) {
    const ufo = m.dir;
    tree.set(`${ufo}/metainfo.plist`, writePlist({ creator: 'app.stemma', formatVersion: 3 }));
    tree.set(`${ufo}/fontinfo.plist`, writePlist(soundEntries({ ...info, ...m.info, styleName: m.name, ...m.metrics }, (key, v, was) => unread(`${m.name}: ${METRIC_WORDS[key] ?? `the font info ${key}`}`, [{ at: ['master', m.id, key], was, said: v, master: m.id }]))));
    const lib = { 'public.glyphOrder': order, [MASTER_ID_KEY]: m.id };
    if (skipExport.length) lib['public.skipExportGlyphs'] = skipExport;
    tree.set(`${ufo}/lib.plist`, writePlist(lib));
    const smart = smartGlifs.get(m.id);
    const braceLayers = braceSources.filter((b) => b.master === m.id);
    tree.set(`${ufo}/layercontents.plist`, writePlist([['public.default', 'glyphs'], ...smart.map((_, i) => [`${SMART_LAYER}${i + 1}`, `glyphs.${SMART_LAYER}${i + 1}`]), ...braceLayers.map((b) => [b.name, b.folder])]));
    for (const b of braceLayers) {
      const c = {};
      const used = new Set();
      for (const name of order) {
        if (!b.glifs.has(name)) continue;
        c[name] = glyphFileName(name, used);
        tree.set(`${ufo}/${b.folder}/${c[name]}`, b.glifs.get(name));
      }
      tree.set(`${ufo}/${b.folder}/contents.plist`, writePlist(c));
    }
    smart.forEach((glyphsAt, i) => {
      const folder = `${ufo}/glyphs.${SMART_LAYER}${i + 1}`;
      const c = {};
      const used = new Set();
      for (const name of order) {
        if (!glyphsAt.has(name)) continue;
        c[name] = glyphFileName(name, used);
        tree.set(`${folder}/${c[name]}`, glyphsAt.get(name));
      }
      tree.set(`${folder}/contents.plist`, writePlist(c));
    });
    if (Object.keys(groups).length) tree.set(`${ufo}/groups.plist`, writePlist(groups));
    const kern = kerns.get(m.id);
    if (kern) tree.set(`${ufo}/kerning.plist`, writePlist(kern));
    if (feaText) tree.set(`${ufo}/features.fea`, feaText);
    const contents = {};
    const usedFiles = new Set();
    for (const name of [...order, ...extraNames]) {
      const glif = glifs.get(m.id).get(name);
      if (glif == null) continue;
      contents[name] = glyphFileName(name, usedFiles);
      tree.set(`${ufo}/glyphs/${contents[name]}`, glif);
    }
    tree.set(`${ufo}/glyphs/contents.plist`, writePlist(contents));
  }
  return { tree, designspace: dsPath, formatVersion, report: { problems, notImported, unreadable } };
}

/**
 * A brace (intermediate) layer's UFO layer name and design coordinates, or null (glyphsLib 6.17.2 classes.py
 * _is_brace_layer, _brace_coordinates, _brace_layer_name, read 13 December 2026): Glyphs 3 marks one with
 * attr.coordinates and names it from them, `{660}` or `{660, 100}`; Glyphs 2 writes them in the layer name,
 * which is kept whole.
 * @param {any} layer
 * @param {number} formatVersion
 * @returns {{ name: string, coordinates: any[] } | null} coordinates: numbers, and an UnreadNumber for one that is none
 */
function braceOf(layer, formatVersion) {
  if (formatVersion > 2) {
    const c = layer.attr?.coordinates;
    if (c == null) return null;
    const list = [c].flat();
    return { name: `{${list.map((v) => String(v)).join(', ')}}`, coordinates: list.map((v) => numberOrText(v)) };
  }
  const name = String(layer.name ?? '');
  if (!name.includes('{') || !name.includes('}') || name.includes('.background')) return null;
  return { name, coordinates: name.slice(name.indexOf('{') + 1, name.indexOf('}')).split(',').map((v) => numberOrText(v.trim())) };
}

/** glyphsLib's get_regular_master (builder/axes.py), on { id, name } masters. */
export function regularMaster(params, masters) {
  const p = (name) => (params ?? []).find((x) => x.name === name);
  const origin = p('Variable Font Origin');
  if (origin) { const m = origin.value && masters.find((x) => x.id === String(origin.value)); if (m) return m; }
  else if (p('Variation Font Origin')) { const v = p('Variation Font Origin').value; const m = v && masters.find((x) => x.name === String(v)); if (m) return m; }
  let base = (masters[0].name ?? '').split(' ').filter(Boolean);
  for (const m of masters) { const style = (m.name ?? '').split(' '); base = style.filter((s) => base.includes(s)); }
  const baseStyle = base.join(' ') || 'Regular';
  return masters.find((m) => m.name === baseStyle)
    ?? masters.find((m) => m.name.split(' ').filter((s) => s !== 'Regular').join(' ') === baseStyle)
    ?? masters[0];
}

const commentIf = (disabled, code) => (String(disabled) === '1' ? code.split('\n').map((l) => `# ${l}`).join('\n') : code);

/** @param {any} k @param {{ id: string, name: string }} master @param {Unread} unread */
function convertKerning(k, master, unread) {
  if (!k) return null;
  const side = (key, first) => String(key).replace(first ? /^@MMK_L_/ : /^@MMK_R_/, first ? 'public.kern1.' : 'public.kern2.');
  const out = {};
  for (const [a, row] of Object.entries(k)) {
    const r = {};
    for (const [b, v] of Object.entries(row)) r[side(b, false)] = numberOrText(v);
    out[side(a, true)] = soundEntries(r, (b, v, was) => unread(`${master.name}: the kerning of ${kernWord(side(a, true))} and ${kernWord(b)}`, [{ at: ['kerning', master.id, side(a, true), b], was, said: v, master: master.id }]));
  }
  return out;
}

/**
 * The designspace file.
 * @param {{ axes: any[], masters: any[], instances: any[], braceSources: any[], rules: any[], last: boolean, tag: string | null }} parts
 * @param {string | null} variableFonts its <variable-fonts> @param {Unread} unread told each number the readers missed, which finiteDesignspace replaces or leaves out
 */
export function designspaceText(parts, variableFonts, unread) {
  const { axes, masters, instances, braceSources, rules, last, tag } = finiteDesignspace(parts, unread);
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<designspace format="5.0">'];
  const n = formatNumber;
  if (axes.length) {
    lines.push('  <axes>');
    for (const a of axes) {
      const head = `    <axis tag="${escapeAttr(a.tag)}" name="${escapeAttr(a.name)}" minimum="${n(a.min)}" maximum="${n(a.max)}" default="${n(a.default)}"${a.hidden ? ' hidden="1"' : ''}`;
      if (!a.map) { lines.push(`${head}/>`); continue; }
      lines.push(`${head}>`, ...a.map.map(([u, d]) => `      <map input="${n(u)}" output="${n(d)}"/>`), '    </axis>');
    }
    lines.push('  </axes>');
  }
  if (rules.length) {
    lines.push(last ? '  <rules processing="last">' : '  <rules>');
    for (const r of rules) {
      lines.push(`    <rule name="${escapeAttr(r.name)}">`, '      <conditionset>');
      for (const [axisName, [lo, hi]] of Object.entries(r.box)) lines.push(`        <condition name="${escapeAttr(axisName)}" minimum="${n(lo)}" maximum="${n(hi)}"/>`);
      lines.push('      </conditionset>', ...r.subs.map(([a, b]) => `      <sub name="${escapeAttr(a)}" with="${escapeAttr(b)}"/>`), '    </rule>');
    }
    lines.push('  </rules>');
  }
  const loc = (location) => ['      <location>', ...axes.map((a) => `        <dimension name="${escapeAttr(a.name)}" xvalue="${n(location[a.name])}"/>`), '      </location>'];
  lines.push('  <sources>');
  for (const m of masters) {
    lines.push(`    <source filename="${escapeAttr(m.dir)}" stylename="${escapeAttr(m.name)}">`, ...loc(m.location), '    </source>');
    const sortKey = (b) => axes.map((a) => b.location[a.name]);
    const mine = braceSources.filter((b) => b.master === m.id).sort((a, b) => { const ka = sortKey(a), kb = sortKey(b); for (let k = 0; k < ka.length; k++) if (ka[k] !== kb[k]) return ka[k] - kb[k]; return 0; });
    for (const b of mine) lines.push(`    <source filename="${escapeAttr(b.dir)}" name="${escapeAttr(b.sourceName)}" layer="${escapeAttr(b.name)}">`, ...loc(b.location), '    </source>');
  }
  lines.push('  </sources>');
  if (variableFonts) lines.push(variableFonts);
  if (instances.length) {
    lines.push('  <instances>');
    for (const i of instances) {
      const attrs = [['familyname', i.familyName], ['stylename', i.styleName], ['postscriptfontname', i.postscriptFontName], ['stylemapfamilyname', i.styleMapFamilyName], ['stylemapstylename', i.styleMapStyleName]]
        .filter(([, v]) => v != null).map(([k, v]) => ` ${k}="${escapeAttr(v)}"`).join('');
      lines.push(`    <instance name="${escapeAttr(`${i.familyName} ${i.styleName}`)}"${attrs}>`, ...loc(i.location), '    </instance>');
    }
    lines.push('  </instances>');
  }
  if (tag) lines.push('  <lib>', '    <dict>', '      <key>com.github.fonttools.varLib.featureVarsFeatureTag</key>', `      <string>${escapeAttr(tag)}</string>`, '    </dict>', '  </lib>');
  lines.push('</designspace>', '');
  return lines.join('\n');
}

/** The variable font settings as a designspace <variable-fonts> element (designspaceLib's layout), or null when there are none. */
function variableFontsXML(settings) {
  if (!settings.length) return null;
  const lines = ['  <variable-fonts>'];
  for (const vf of settings) {
    lines.push(`    <variable-font name="${escapeAttr(vf.name)}" filename="${escapeAttr(vf.filename)}">`, '      <axis-subsets>', ...vf.axes.map((a) => `        <axis-subset name="${escapeAttr(a)}"/>`), '      </axis-subsets>');
    if (Object.keys(vf.info).length) lines.push('      <lib>', ...toPlistLines({ 'public.fontInfo': vf.info }, 4).map((l) => (l.startsWith('\t') ? l.replace(/^\t+/, (t) => '  '.repeat(t.length)) : l)), '      </lib>');
    lines.push('    </variable-font>');
  }
  lines.push('  </variable-fonts>');
  return lines.join('\n');
}

/** Where glyphsLib keeps a nonspacing mark's width from Glyphs when it writes the mark with none (builder/glyph.py ORIGINAL_WIDTH_KEY). */
export const ORIGINAL_WIDTH_KEY = 'com.schriftgestaltung.Glyphs.originalWidth';

/**
 * Whether Glyphs exports a glyph as a nonspacing mark, with no advance width (glyphsLib 6.17.2 builder/glyph.py,
 * read 13 December 2026: category "Mark" and subcategory "Nonspacing", from the glyph or from Glyphs' glyph data).
 * Stemma has no copy of the glyph data, so a glyph without its own subcategory is read from Unicode: a nonspacing
 * mark (Mn) by its own code point, else by the code point of the glyph its name starts with (acutecomb.case reads
 * acutecomb, brevecomb-cy reads brevecomb), and a ligature of marks (dieresiscomb_acutecomb) when every part is one.
 * Marks with no code point anywhere in the font (dotabove-ar) keep their width.
 * @param {string} name
 * @param {{ category?: string, subCategory?: string, unicode?: any }} g
 * @param {Map<string, number[]>} codePoints glyph name -> its code points, for the whole font
 */
/** Names Glyphs' glyph data files as nonspacing marks (src/vendor/glyphdata), looked up as glyphsLib's glyphdata does: name, then alternative name. */
const MARK_NAMES = new Set([...glyphData.names, ...glyphData.altNames]);

function nonspacingMark(name, g, codePoints) {
  if (g.category != null && String(g.category) !== 'Mark') return false;
  if (g.subCategory != null) return String(g.subCategory) === 'Nonspacing';
  // glyphsLib looks the name up first, without its suffix (dotabove-ar.ss01 reads dotabove-ar);
  // a ligature whose first part is a mark is a mark (Glyphs 2.6, glyphsLib _construct_category).
  const base = name.split('.')[0];
  if (MARK_NAMES.has(base) || (base.includes('_') && MARK_NAMES.has(base.split('_')[0]))) return true;
  const isMn = (cp) => /\p{Mn}/u.test(String.fromCodePoint(cp));
  const own = codePoints.get(name);
  if (own?.length) return own.every(isMn);
  // A part is looked up as written, then without a script suffix (brevecomb-cy reads brevecomb).
  const mn = (p) => [p, p.replace(/-[a-z]+$/, '')].some((q) => { const cps = codePoints.get(q); return Boolean(cps?.length) && cps.every(isMn); });
  return name.split('.')[0].split('_').every(mn);
}

/** A nonspacing mark's layer as glyphsLib writes it: no width, its width from Glyphs kept in the glyph lib. */
function markLayer(layer, lib) {
  const width = numberOr(layer.width, 0);
  if (!(width > 0 && Number.isFinite(width))) return layer; // one that cannot be read is written as it is, for readGlif to report
  lib[ORIGINAL_WIDTH_KEY] = width;
  return { ...layer, width: 0 };
}

/** One layer as .glif text, with Stemma's ids (p1, n2 ... c7) in shape order, so a part's master and smart layers match. */
function layerGlif(name, unicodes, layer, withNote, skip, parts, unread, master) {
  const { [NOTE]: note, ...glyphLibRest } = withNote;
  let glyphLib = glyphLibRest;
  const out = ['<?xml version="1.0" encoding="UTF-8"?>', `<glyph name="${escapeAttr(name)}" format="2">`, `\t<advance width="${formatNumber(numberOr(layer.width, 600))}"/>`];
  for (const u of unicodes) out.push(`\t<unicode hex="${u.toString(16).toUpperCase().padStart(4, '0')}"/>`);
  if (note) out.push(`\t<note>${escapeText(note)}</note>`);
  for (const a of layer.anchors ?? []) {
    const [x, y] = (a.pos ?? [0, 0]).map((v) => numberOr(v));
    out.push(`\t<anchor x="${formatNumber(x)}" y="${formatNumber(y)}" name="${escapeAttr(a.name)}"/>`);
  }
  const outline = [];
  const ids = { k: 0, nodeTypes: {} };
  const values = {};
  for (const s of layer.shapes ?? []) {
    if (s.ref !== undefined) {
      const id = `c${++ids.k}`;
      if (parts.has(String(s.ref))) { const v = Object.fromEntries(Object.entries(s.piece ?? {}).map(([k, x]) => [k, numberOrText(x)])); if (Object.keys(v).length) values[id] = v; }
      else if (s.piece || s.smartComponentValues) skip('smart component settings on a glyph that is not a smart part');
      outline.push(component(s, skip, id));
      continue;
    }
    if (!s.nodes) { skip('shapes that are neither paths nor components'); continue; }
    outline.push(inGlyph(name, () => contour(s, ids)));
  }
  if (outline.length) out.push('\t<outline>', ...outline, '\t</outline>');
  if (Object.keys(ids.nodeTypes).length) glyphLib = { ...glyphLib, 'com.stemma.nodeTypes': ids.nodeTypes };
  if (Object.keys(values).length) glyphLib = { ...glyphLib, 'com.stemma.componentValues': values };
  glyphLib = soundEntries(glyphLib, (key, v, was) => unread(`${name}: ${SETTING_WORDS[key] ?? 'one of its settings'}`, [{ at: ['glyph', name, 'layer', String(layer.layerId), key], was, said: v, glyph: name, master }]));
  if (Object.keys(glyphLib).length) out.push('\t<lib>', ...toPlistLines(glyphLib, 2), '\t</lib>');
  out.push('</glyph>', '');
  return out.join('\n');
}

/**
 * One path as a <contour>. Points get Stemma's ids here (p1, n2, h3 ... in
 * point order, as the UFO reader would give them), so node types the smooth
 * flag cannot say go in com.stemma.nodeTypes: a smooth node with a line on
 * one side is a tangent node (Bezier spec, node types), and a node whose
 * user data says g2 is super-smooth (written by writeGlyphs.js).
 */
function contour(path, ids) {
  const closed = String(path.closed) === '1';
  let nodes = path.nodes.map((node) => {
    const [x, y, t, data] = node;
    const type = String(t ?? 'l');
    const kind = type[0];
    if (!(kind in NODE_TYPES)) throw new Error(`.glyphs: unknown node type ${type}`);
    return { x: numberOr(x), y: numberOr(y), type: NODE_TYPES[kind], smooth: type.length > 1 && type[1] === 's', g2: data?.['com.stemma.nodeType'] === 'g2' };
  });
  if (closed && nodes.length) nodes = [nodes[nodes.length - 1], ...nodes.slice(0, -1)];
  else if (nodes.length) nodes[0] = { ...nodes[0], type: 'move' };
  const cid = `p${++ids.k}`;
  const len = nodes.length;
  const pts = nodes.map((p, i) => {
    const id = `${p.type ? 'n' : 'h'}${++ids.k}`;
    if (p.type && p.smooth) {
      // The segment into this node is a line when it is a line node; the one out is a line when the next node is.
      const next = nodes[(i + 1) % len];
      const inLine = p.type === 'line' || p.type === 'move';
      const outLine = (closed || i + 1 < len) && next.type === 'line';
      if (p.g2) ids.nodeTypes[id] = 'g2';
      else if (inLine !== outLine && (closed || (i > 0 && i < len - 1))) ids.nodeTypes[id] = 'tangent';
    }
    return `\t\t\t<point x="${formatNumber(p.x)}" y="${formatNumber(p.y)}"${p.type ? ` type="${p.type}"` : ''}${p.smooth && p.type ? ' smooth="yes"' : ''} identifier="${id}"/>`;
  });
  return [`\t\t<contour identifier="${cid}">`, ...pts, '\t\t</contour>'].join('\n');
}

function component(c, skip, id) {
  let m;
  if (c.transform) {
    // Glyphs 2: the full matrix (m11, m12, m21, m22, tX, tY), as UFO's xScale, xyScale, yxScale, yScale, xOffset, yOffset.
    const [xx = 1, xy = 0, yx = 0, yy = 1, dx = 0, dy = 0] = c.transform.map((v) => numberOr(v));
    m = { xScale: xx, xyScale: xy, yxScale: yx, yScale: yy, xOffset: dx, yOffset: dy };
  } else {
    const [dx, dy] = (c.pos ?? [0, 0]).map((v) => numberOr(v));
    const [sx, sy] = (c.scale ?? [1, 1]).map((v) => numberOr(v, 1));
    const a = (numberOr(c.angle) * Math.PI) / 180;
    const cos = Math.cos(a), sin = Math.sin(a);
    if (c.slant) skip('slanted components (imported without the slant)');
    m = { xScale: sx * cos, xyScale: sx * sin, yxScale: -sy * sin, yScale: sy * cos, xOffset: dx, yOffset: dy };
  }
  const attrs = Object.entries(m).filter(([k, v]) => (k === 'xScale' || k === 'yScale' ? !(Math.abs(v - 1) <= 1e-9) : !(Math.abs(v) <= 1e-9))).map(([k, v]) => ` ${k}="${formatNumber(Math.round(v * 1e6) / 1e6)}"`).join('');
  return `\t\t<component base="${escapeAttr(String(c.ref))}"${attrs} identifier="${id}"/>`;
}
