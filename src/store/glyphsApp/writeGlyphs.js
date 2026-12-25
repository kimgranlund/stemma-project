// A Stemma font, opened from its saved UFOs, -> a Glyphs 3 .glyphs file.
// The reverse of readGlyphs.js, on the same glyphsLib mapping:
//   masters      -> fontMaster with axesValues and metricValues (ascender, cap height, x-height, baseline, descender)
//   glyphs       -> glyphname, unicode (decimal), category, subCategory, color (the label, or an RGBA list), note, tags, export = 0 from public.skipExportGlyphs
//                   or the com.schriftgestaltung.Glyphs.Export glyph lib key, kernLeft / kernRight from groups.plist
//   layers       -> the live outline (treatments drawn, as on the canvas), components and anchors
//   kerning.plist -> kerningLTR per master; public.kern1. -> @MMK_L_, public.kern2. -> @MMK_R_
//   features.fea -> one feature prefix, written as it is
//   default master -> the Variable Font Origin custom parameter (its id)
//   vertical metrics and other font info with a Glyphs parameter -> master custom parameters (customParams.js),
//                   fsSelection bits 7 and 8 -> Use Typo Metrics and Has WWS Names on the font
//   axis maps    -> the Axis Mappings custom parameter (user -> design per axis tag), when any axis has one or there are instances
//   intermediates  -> brace layers (associatedMasterId, attr.coordinates in design units), one per glyph that has one
//   bracket glyphs -> <glyph>.BRACKET.varAltNN glyphs made from bracket layers on import (glyph lib
//                   com.stemma.bracketLayer) go back as bracket layers of their glyph, with their axis rules;
//                   the ones that stood in for a master layer are left out, as glyphsLib's to_glyphs does
//   instances    -> instances with axesValues (design), isBold / isItalic / linkStyle from the style map
//                   names, and familyNames / postscriptFontName properties when they differ from the font's
// What does not go: Stemma's own lib data (glyph ids, anatomy, node types,
// the treatment stack), background layers, guidelines, images, and UFO lib
// and fontinfo keys with no Glyphs field. The summary lists them.

import { writeOpenStep } from './openstep.js';
import { parsePlist } from '../../formats/plist.js';
import { soundEntries } from '../unreadable.js';
import { parseXML, elements } from '../../formats/xml.js';
import { toText, join } from '../../formats/filePaths.js';
import { defaultMasterOf, settingsOf } from '../../core/model.js';
import { rgbaOfMarkColor } from '../../core/glyphProperties.js';
import { glyphSourceMaster } from '../glif.js';
import { skippedTreatments, treatedLayer, BRACKET_GLYPH_RE } from '../../export/sources.js';
import { readInstances, designAxes, readRules } from '../../formats/designspace.js';
import { axisMap } from '../../core/designspace.js';
import { BRACKET_LAYER_KEY } from './brackets.js';
import { ORIGINAL_WIDTH_KEY } from './readGlyphs.js';
import { paramsFromInfo, selectionParams, variableSettingFromInfo } from './customParams.js';
import { libFontInfo } from '../../export/variable.js';
import { firstElement, sourceOf } from '../../formats/xml.js';

const r5 = (v) => Math.round(v * 1e5) / 1e5;
/** A layer's width in Glyphs: a nonspacing mark read with no width gets its width from Glyphs back (glyphsLib builder/glyph.py, to_glyphs). */
const glyphsWidth = (layer) => (!layer.width && typeof layer.lib?.[ORIGINAL_WIDTH_KEY] === 'number' ? layer.lib[ORIGINAL_WIDTH_KEY] : layer.width ?? 0);

/**
 * font: from loadProject. tree: Map(path -> bytes) of the project. sourcesDir:
 * the folder the designspace is in. Returns { text, doc, notes }: doc is the data, for a package.
 */
export function writeGlyphs(font, tree, sourcesDir, { now = Date.now(), omitSkipped = false, label = 'export glyphs' } = {}) {
  const notes = new Set();
  // Live treatments that cannot be drawn (target gone or ambiguous): refused, or named with omitSkipped (#59).
  const skipped = [];
  const plistAt = (p) => { const t = toText(tree.get(p)); return t == null ? null : parsePlist(t); };
  const def = defaultMasterOf(font);
  const ufoDir = (m) => join(sourcesDir, m.ufo?.dir ?? '');
  const axes = font.designspace?.axes ?? [];
  const defLib = def.ufo?.lib ?? {};
  const groups = plistAt(join(ufoDir(def), 'groups.plist')) ?? {};
  const fea = toText(tree.get(join(ufoDir(def), 'features.fea')));
  const skipExport = new Set(defLib['public.skipExportGlyphs'] ?? []);

  // Bracket glyphs go back as layers of their glyph: glyph name -> [{ master id, layer, info }].
  const bracketOf = (g) => Object.values(g.layers).map((l) => l?.lib?.[BRACKET_LAYER_KEY]).find(Boolean);
  const bracketLayers = new Map();
  for (const g of Object.values(font.glyphs)) {
    const info = bracketOf(g);
    if (!info || !font.glyphs[info.glyph]) continue;
    for (const m of font.masters) {
      const l = g.layers[m.id];
      const here = l?.lib?.[BRACKET_LAYER_KEY];
      if (!l || !here || here.implicit) continue;
      if (!bracketLayers.has(info.glyph)) bracketLayers.set(info.glyph, []);
      bracketLayers.get(info.glyph).push({ m, layer: l, info: here });
    }
  }
  const isBracket = (name) => BRACKET_GLYPH_RE.test(name) && Boolean(font.glyphs[name] && bracketOf(font.glyphs[name]));

  const kernSide = {};
  const classes = [];
  for (const [g, members] of Object.entries(groups)) {
    const m = /^public\.kern([12])\.(.+)$/.exec(g);
    if (!m) { classes.push({ code: members.join(' '), name: g }); continue; }
    for (const name of members) if (!isBracket(name)) (kernSide[name] ??= {})[m[1] === '1' ? 'kernRight' : 'kernLeft'] = m[2];
  }

  const fontMaster = font.masters.map((m) => {
    const mm = m.metrics ?? {};
    const params = paramsFromInfo(m.ufo?.fontinfo ?? {});
    return {
      axesValues: axes.length ? axes.map((a) => r5(m.location?.[a.tag] ?? 0)) : undefined,
      customParameters: params.length ? params : undefined,
      id: m.id,
      metricValues: [{ pos: mm.ascender ?? 800 }, { pos: mm.capHeight ?? 700 }, { pos: mm.xHeight ?? 500 }, {}, { pos: mm.descender ?? -200 }],
      name: m.name,
    };
  });

  const glyphs = [];
  let treated = 0;
  /** @type {Set<string>} */
  const hatched = new Set();
  const hatchDefault = settingsOf(font).font.treatments?.fillLines?.pattern ?? 'flow';
  for (const g of Object.values(font.glyphs)) {
    if (isBracket(g.name)) continue;
    const layers = [];
    let anyTreated = false;
    for (const m of font.masters) {
      const base = g.layers[m.id];
      if (!base) continue;
      if (base.treatments?.length) anyTreated = true;
      if (base.treatments?.some((/** @type {any} */ t) => t.type === 'fillLines' && (t.params?.pattern ?? hatchDefault) === 'hatch') || base.paths.some((/** @type {any} */ p) => p.perMaster)) hatched.add(g.name);
      const layer = treatedLayer(font, base, m.id, skipped, g.name);
      const gl = glyphsLayer(m.id, layer, base, notes);
      if (g.axes?.length) Object.assign(gl, { partSelection: poles(g, base, notes) });
      layers.push(gl);
      // Smart layers: layers of the master, at their poles (src/core/smart.js).
      (g.smartLayers?.[m.id] ?? []).forEach((sl) => {
        layers.push({ ...glyphsLayer(m.id, sl, sl, notes), associatedMasterId: m.id, layerId: `${m.id}.${sl.smartId}`, name: smartLayerName(g, sl), partSelection: poles(g, sl, notes) });
      });
    }
    // Intermediate layers go back as brace layers of their master, at their design coordinates (Glyphs 3 attr.coordinates).
    for (const im of font.designspace?.intermediates ?? []) {
      const l = g.intermediates?.[im.id];
      if (!l || !font.masters.some((m) => m.id === im.master)) continue;
      if (l.treatments?.length) anyTreated = true;
      const gl = glyphsLayer(im.master, treatedLayer(font, l, `${im.master}~${im.id}`, skipped, g.name), l, notes);
      layers.push({ ...gl, associatedMasterId: im.master, attr: { coordinates: axes.map((a) => r5(im.location?.[a.tag] ?? 0)) }, layerId: `${im.master}.${im.id}`, name: im.name });
    }
    (bracketLayers.get(g.name) ?? []).forEach(({ m, layer, info }, i) => {
      const gl = glyphsLayer(m.id, layer, layer, notes);
      // A component placing another bracket glyph places its glyph again; the bracket layer of that glyph swaps in.
      for (const sh of gl.shapes ?? []) if (sh.ref !== undefined) { const b = BRACKET_GLYPH_RE.exec(String(sh.ref)); if (b) sh.ref = b[1]; }
      layers.push({ ...gl, associatedMasterId: m.id, attr: { axisRules: info.axisRules ?? [] }, layerId: `${m.id}.bracket${i + 1}`, name: info.name || `[${i + 1}]` });
    });
    if (anyTreated) treated++;
    const exportFlag = skipExport.has(g.name) || g.layers[def.id]?.lib?.['com.schriftgestaltung.Glyphs.Export'] === false ? 0 : undefined;
    const u = g.unicodes ?? [];
    glyphs.push({
      category: g.category || undefined,
      // The label, or a mark colour that is not one, as an RGBA list (glyphsLib's _to_glyphs_color).
      color: g.label ?? rgbaOfMarkColor(g.layers[glyphSourceMaster(g, def.id, font.masters.map((m) => m.id))]?.lib?.['public.markColor']) ?? undefined,
      export: exportFlag,
      glyphname: g.name,
      kernLeft: kernSide[g.name]?.kernLeft,
      kernRight: kernSide[g.name]?.kernRight,
      layers,
      note: g.note || undefined,
      partsSettings: g.axes?.length ? g.axes.map((a) => ({ name: a.name, bottomValue: a.min, topValue: a.max })) : undefined,
      subCategory: g.subCategory || undefined,
      tags: g.tags?.length ? g.tags : undefined,
      unicode: u.length === 0 ? undefined : u.length === 1 ? u[0] : u,
    });
  }
  for (const n of skippedTreatments(label, skipped, { omitSkipped })) notes.add(n);
  if (hatched.size && font.masters.length > 1) notes.add(`${[...hatched].slice(0, 5).join(', ')}${hatched.size > 5 ? ' and others' : ''} ${hatched.size === 1 ? 'carries a hatch, written' : 'carry a hatch, written'} as each master's own lines, which are not meant to interpolate: Glyphs pairs lines by their order, so it will find those masters incompatible or blend the wrong lines.`);
  if (treated) notes.add(`${treated} glyph${treated === 1 ? ' is' : 's are'} written with live treatments drawn in, as the canvas shows them; the treatments themselves stay in Stemma.`);

  const kerningLTR = {};
  for (const m of font.masters) {
    const k = plistAt(join(ufoDir(m), 'kerning.plist'));
    if (!k) continue;
    const side = (key, first) => String(key).replace(first ? /^public\.kern1\./ : /^public\.kern2\./, first ? '@MMK_L_' : '@MMK_R_');
    // The file as it is on disk, before a save: a pair the open left out is left out here too.
    const sound = (/** @type {Record<string, any>} */ row) => soundEntries(row, () => {});
    // Pairs a bracket glyph inherited from its glyph on import are left out (glyphsLib's to_glyphs_kerning).
    kerningLTR[m.id] = Object.fromEntries(Object.entries(k).filter(([a]) => !isBracket(a)).map(([a, row]) => [side(a, true), Object.fromEntries(Object.entries(sound(row)).filter(([b]) => !isBracket(b)).map(([b, v]) => [side(b, false), v]))]));
  }

  const info = def.ufo?.fontinfo ?? {};
  const properties = [];
  const prop = (key, v) => { if (v != null && v !== '') properties.push({ key, values: [{ language: 'dflt', value: String(v) }] }); };
  prop('copyrights', info.copyright);
  prop('designers', info.openTypeNameDesigner);
  prop('manufacturers', info.openTypeNameManufacturer);
  const single = (key, v) => { if (v) properties.push({ key, value: String(v) }); };
  single('designerURL', info.openTypeNameDesignerURL);
  single('manufacturerURL', info.openTypeNameManufacturerURL);

  const { customParameters, instances } = axesAndInstances(font, axes, def, notes);
  customParameters.push(...selectionParams(info));

  const d = new Date(now);
  const otherFamilies = font.masters.filter((m) => m.ufo?.fontinfo?.familyName != null && m.ufo.fontinfo.familyName !== font.familyName);
  if (otherFamilies.length) notes.add(`A .glyphs file has one family name, so ${otherFamilies.map((m) => `${m.name} (${m.ufo.fontinfo.familyName})`).join(', ')} ${otherFamilies.length === 1 ? 'is' : 'are'} written in ${font.familyName}.`);
  const date = `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 19)} +0000`;
  const doc = {
    '.appVersion': '3260',
    '.formatVersion': 3,
    axes: axes.length ? axes.map((a) => ({ name: a.name, tag: a.tag })) : undefined,
    classes: classes.length ? classes : undefined,
    customParameters,
    date,
    familyName: font.familyName,
    featurePrefixes: fea && fea.trim() ? [{ code: fea, name: 'features.fea' }] : undefined,
    fontMaster,
    glyphs,
    instances,
    kerningLTR: Object.keys(kerningLTR).length ? kerningLTR : undefined,
    metrics: [{ type: 'ascender' }, { type: 'cap height' }, { type: 'x-height' }, { type: 'baseline' }, { type: 'descender' }],
    properties: properties.length ? properties : undefined,
    unitsPerEm: font.unitsPerEm,
    versionMajor: info.versionMajor ?? 1,
    versionMinor: info.versionMinor ?? 0,
  };
  const lostRules = readRules(font).rules.filter((r) => r.subs.some(([, to]) => !isBracket(to)));
  if (lostRules.length) notes.add(`${lostRules.length} designspace rule${lostRules.length === 1 ? ' is' : 's are'} not written: Glyphs keeps glyph swaps as bracket layers, and only the ones Stemma made from bracket layers go back as such.`);
  if (fea && fea.trim()) notes.add('Features go in as one prefix (features.fea, as written); Glyphs shows them as code, not as separate classes and features.');
  if (font.masters.some((m) => m.ufo?.layers?.length)) notes.add('Background and other UFO layers are not exported.');
  const linked = Object.values(font.glyphs).filter((g) => g.metricsKeys || Object.values(g.layers).some((l) => l.metricsKeys)).length;
  if (linked) notes.add(`${linked} glyph${linked === 1 ? ' has' : 's have'} spacing links; they are written as their current sidebearings, not as Glyphs metrics keys.`);
  return { text: writeOpenStep(doc), doc, notes: [...notes] };
}

/** A layer's place on a part's axes as Glyphs poles: 1 at the bottom value, 2 at the top; an axis in between has no pole. */
function poles(g, layer, notes) {
  const out = {};
  for (const a of g.axes) {
    const v = layer.location?.[a.name];
    if (v === undefined) continue;
    if (v === a.min) out[a.name] = 1;
    else if (v === a.max) out[a.name] = 2;
    else notes.add(`${g.name}: a smart layer sits between the ends of ${a.name}; Glyphs 3 files can only say bottom or top, so it is written with no pole on that axis.`);
  }
  return Object.keys(out).length ? out : undefined;
}

const smartLayerName = (g, sl) => g.axes.filter((a) => sl.location?.[a.name] !== undefined).map((a) => `${a.name} ${sl.location[a.name] === a.min ? 'bottom' : sl.location[a.name] === a.max ? 'top' : sl.location[a.name]}`).join(', ') || sl.smartId;

function glyphsLayer(masterId, layer, base, notes) {
  const shapes = layer.paths.map((p) => pathShape(p));
  // Components are in the model (glif.js reads them into layer.components); treatments do not touch them.
  for (const c of base.components ?? []) {
    const [xScale, xyScale, yxScale, yScale, xOffset, yOffset] = c.transform;
    const shape = componentShape({ base: c.base, xScale, xyScale, yxScale, yScale, xOffset, yOffset }, notes);
    if (c.values && Object.keys(c.values).length) shape.piece = c.values;
    if (c.bind) notes.add('Components that follow anchors live are exported at their current positions; the live link stays in Stemma.');
    shapes.push(shape);
  }
  const anchors = (base.anchors ?? []).map((a) => ({ name: a.name, pos: [r5(a.x), r5(a.y)] }));
  for (const raw of [...(base.ufoExtra?.top ?? []), ...(base.ufoExtra?.outline ?? [])]) {
    let el;
    try { el = parseXML(raw); } catch { continue; }
    if (el.name === 'anchor') anchors.push({ name: el.attrs.name ?? '', pos: [r5(+el.attrs.x || 0), r5(+el.attrs.y || 0)] });
    else if (el.name === 'component') shapes.push(componentShape(el.attrs, notes));
    else if (el.name === 'guideline') notes.add('Guidelines are not exported.');
    else if (el.name === 'image') notes.add('Background images are not exported.');
  }
  return { anchors: anchors.length ? anchors : undefined, layerId: masterId, shapes: shapes.length ? shapes : undefined, width: r5(glyphsWidth(layer)) };
}

/** A Stemma path -> Glyphs nodes. The UFO start node goes last, as Glyphs stores closed paths. */
function pathShape(path) {
  const pts = path.points;
  let handlesBefore = 0;
  const firstNode = pts.findIndex((p) => p.kind === 'node');
  // Handles before the first node (none after rotateToNode) and at the end belong to the first node's segment.
  if (path.closed) for (let i = pts.length - 1; i >= 0 && pts[i].kind === 'handle'; i--) handlesBefore++;
  const nodes = pts.map((p, i) => {
    if (p.kind === 'handle') { handlesBefore++; return [r5(p.x), r5(p.y), 'o']; }
    let t;
    if (!path.closed && i === firstNode) t = 'l';
    else if (p.ufoType === 'qcurve' || handlesBefore === 1) t = 'q';
    else t = handlesBefore === 0 ? 'l' : 'c';
    handlesBefore = 0;
    if (p.nodeType && p.nodeType !== 'corner') t += 's';
    // Glyphs has no super-smooth node: the smooth flag, and Stemma's type in the node's user data.
    return p.nodeType === 'g2' ? [r5(p.x), r5(p.y), t, { 'com.stemma.nodeType': 'g2' }] : [r5(p.x), r5(p.y), t];
  });
  if (path.closed && nodes.length) nodes.push(nodes.shift());
  return { closed: path.closed ? 1 : 0, nodes };
}

function componentShape(a, notes) {
  const xx = +(a.xScale ?? 1), xy = +(a.xyScale ?? 0), yx = +(a.yxScale ?? 0), yy = +(a.yScale ?? 1);
  const out = { ref: a.base };
  const sx = Math.hypot(xx, xy);
  const angle = Math.atan2(xy, xx);
  const sy = (xx * yy - xy * yx) / (sx || 1);
  if (Math.abs(xx * yx + xy * yy) > 1e-6 * Math.max(1, sx * sy)) notes.add('A slanted component is written without its slant.');
  if (Math.abs(angle) > 1e-9) out.angle = r5((angle * 180) / Math.PI);
  const dx = +(a.xOffset ?? 0), dy = +(a.yOffset ?? 0);
  if (dx || dy) out.pos = [r5(dx), r5(dy)];
  if (Math.abs(sx - 1) > 1e-9 || Math.abs(sy - 1) > 1e-9) out.scale = [r5(sx), r5(sy)];
  return out;
}

/**
 * The font's custom parameters (Variable Font Origin, and Axis Mappings when an axis has a map or the font has instances) and
 * its instances, as readGlyphs.js and glyphsLib read them back: with Axis Mappings present glyphsLib takes
 * each axis' map from it, and skips an axis it leaves out (builder/axes.py, glyphsLib 6.17.2, read 12
 * December 2026), so every axis gets an entry, identity at its masters when it has no map.
 * @param {any} font @param {any[]} axes @param {any} def @param {Set<string>} notes
 */
function axesAndInstances(font, axes, def, notes) {
  // The default master by id, so a reader need not guess it from the names (glyphsLib's get_regular_master reads this first).
  const customParameters = [{ name: 'Variable Font Origin', value: def.id }];
  const dAxes = designAxes(font);
  const all = readInstances(font, dAxes), read = all.instances.filter((t) => !t.noPlace);
  // Without Axis Mappings, glyphsLib maps an axis from its instances' weight and width classes,
  // which a design location need not match; so any map or any instance writes them out.
  if (axes.length && (read.length || axes.some((a) => axisMap(a).length))) {
    const mappings = {};
    for (const a of axes) {
      const pairs = axisMap(a);
      const m = pairs.length ? pairs : font.masters.map((ms) => [ms.location?.[a.tag] ?? 0, ms.location?.[a.tag] ?? 0]);
      mappings[a.tag] = Object.fromEntries(m.map(([u, dv]) => [String(r5(u)), r5(dv)]));
    }
    customParameters.push({ name: 'Axis Mappings', value: mappings });
  }
  // One with no readable place is left out and named, as the font exports leave it out.
  for (const p of all.problems) if (!all.instances.some((t) => t.noPlace?.said === p)) notes.add(p);
  for (const t of all.instances) if (t.noPlace) notes.add(t.noPlace.problem);
  const familyName = font.familyName;
  const instances = read.map((inst) => {
    const style = String(inst.styleMapStyleName ?? '');
    const prop = [];
    if (inst.familyName && inst.familyName !== familyName) prop.push({ key: 'familyNames', values: [{ language: 'dflt', value: inst.familyName }] });
    if (inst.postscriptFontName) prop.push({ key: 'postscriptFontName', value: inst.postscriptFontName });
    const fam = inst.familyName ?? familyName;
    const smf = inst.styleMapFamilyName;
    const linkStyle = smf && smf !== fam && smf.startsWith(`${fam} `) ? smf.slice(fam.length + 1) : undefined;
    return {
      axesValues: axes.length ? axes.map((a) => r5(inst.location?.[a.tag] ?? 0)) : undefined,
      isBold: /bold/.test(style) ? 1 : undefined,
      isItalic: /italic/.test(style) ? 1 : undefined,
      linkStyle,
      name: inst.styleName,
      properties: prop.length ? prop : undefined,
    };
  });
  instances.push(...variableSettings(font, axes, notes));
  return { customParameters, instances: instances.length ? instances : undefined };
}

/**
 * The designspace's <variable-font>s as Glyphs 3 variable font settings (type = variable), the reverse of
 * readGlyphs (#252): one that spans every axis in full, with its name, a fileName parameter when its file
 * name is not the one Glyphs makes from the family and the name, and its public.fontInfo as properties and
 * parameters. A font over part of the axes has no Glyphs form and is named in the notes.
 * @param {any} font @param {any[]} axes @param {Set<string>} notes
 */
function variableSettings(font, axes, notes) {
  const xml = (font.designspace?.extra ?? []).find((x) => /^\s*<variable-fonts[\s>]/.test(x));
  if (!xml) return [];
  const out = [];
  for (const vf of elements(parseXML(xml), 'variable-font')) {
    const name = vf.attrs.name ?? 'Regular';
    const subsets = elements(firstElement(vf, 'axis-subsets') ?? { children: [] }, 'axis-subset');
    const full = subsets.length === axes.length && axes.every((a) => subsets.some((s) => s.attrs.name === a.name && Object.keys(s.attrs).length === 1));
    if (!full) { notes.add(`The variable font ${name} spans part of the axes, which a Glyphs variable font setting cannot say, so it is left out.`); continue; }
    const lib = firstElement(vf, 'lib');
    const { info, problem } = libFontInfo(lib ? sourceOf(xml, lib) : null);
    if (problem) notes.add(`The variable font ${name} loses its own font info: ${problem}.`);
    const { properties, customParameters, left } = variableSettingFromInfo(info ?? {});
    if (left.length) notes.add(`The variable font ${name} loses font info Glyphs has no field for: ${left.join(', ')}.`);
    const glyphsName = `${font.familyName}${name !== 'Regular' ? `-${name}` : ''}VF`.replace(/ /g, '');
    if (vf.attrs.filename != null && vf.attrs.filename !== glyphsName) customParameters.unshift({ name: 'fileName', value: vf.attrs.filename });
    out.push({ customParameters: customParameters.length ? customParameters : undefined, name, properties: properties.length ? properties : undefined, type: 'variable' });
  }
  return out;
}
