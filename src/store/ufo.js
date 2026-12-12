// UFO 3 masters and the designspace <-> the Stemma font model.
//
// writeSources(font, dir) returns a Map of file path -> text for the
// designspace and one UFO per master under `dir`. readSources(tree, path)
// reads them back from any tree (a Map of path -> bytes or text).
//
// Model fields this module adds, all plain data and all optional:
//   font.defaultMaster   id of the master at the designspace default
//   font.designspace     { file, axes: [{ tag, name, minimum, maximum, default, inner }], extra: [xml] }
//   master.ufo           { dir, fontinfo, lib, layers: [[name, dir]], contents: { glyph: file }, sourceExtra: [xml] }
//   master.groups        groups.plist as read (kerning groups and any others); absent when the UFO has none
//   master.kerning       kerning.plist as read, values as numbers; absent when the UFO has none
// fontinfo and lib hold the keys Stemma does not model; layers holds the
// non-default UFO layers (backgrounds), whose folders are kept as they are.

import { parseXML, elements, firstElement, sourceOf, attrString, formatNumber } from './xml.js';
import { parsePlist, writePlist, num } from './plist.js';
import { readGlif, writeGlif, glyphFileName } from './glif.js';
import { join, dirname, basename, safeName, toText } from './paths.js';
import { guessCategory } from '../core/unicode.js';

export const MASTER_ID_KEY = 'com.stemma.masterId';
/** UFO layer names that hold smart layers: com.stemma.smart.1, .2 ... */
export const SMART_LAYER = 'com.stemma.smart.';
const AXIS_NAMES = { wght: 'Weight', wdth: 'Width', opsz: 'Optical size', ital: 'Italic', slnt: 'Slant' };
const METRIC_KEYS = ['ascender', 'descender', 'xHeight', 'capHeight'];

export const defaultMasterOf = (font) => font.masters.find((m) => m.id === font.defaultMaster) ?? font.masters[0];

// ---------------------------------------------------------------- write

/**
 * Files for the designspace and its UFOs. `dir` is the sources folder; the
 * designspace keeps the file name it was read with, or gets Family.designspace.
 */
export function writeSources(font, dir) {
  const files = new Map();
  const family = safeName(font.familyName, 'Font');
  const dsFile = font.designspace?.file ?? `${family}.designspace`;
  const def = defaultMasterOf(font);
  const takenDirs = new Set();
  const ufoDirs = new Map();
  for (const m of font.masters) {
    let d = m.ufo?.dir ?? `${family}-${safeName(m.name, m.id)}.ufo`;
    while (takenDirs.has(d.toLowerCase())) d = d.replace(/(-\d+)?\.ufo$/, (_, k) => `-${k ? Number(k.slice(1)) + 1 : 2}.ufo`);
    takenDirs.add(d.toLowerCase());
    ufoDirs.set(m.id, d);
  }

  files.set(join(dir, dsFile), writeDesignspace(font, ufoDirs));
  const order = Object.keys(font.glyphs);
  for (const m of font.masters) {
    const ufo = join(dir, ufoDirs.get(m.id));
    files.set(join(ufo, 'metainfo.plist'), writePlist({ creator: 'app.stemma', formatVersion: 3 }));
    const info = { ...(m.ufo?.fontinfo ?? {}), familyName: font.familyName, styleName: m.name, unitsPerEm: font.unitsPerEm };
    for (const k of METRIC_KEYS) if (m.metrics?.[k] != null) info[k] = m.metrics[k];
    files.set(join(ufo, 'fontinfo.plist'), writePlist(sortKeys(info)));
    const lib = { ...(m.ufo?.lib ?? {}), 'public.glyphOrder': order, [MASTER_ID_KEY]: m.id };
    files.set(join(ufo, 'lib.plist'), writePlist(sortKeys(lib)));
    // Kerning lives on the master (src/core/kerning.js); a master that never had any writes no file.
    if (m.groups) files.set(join(ufo, 'groups.plist'), writePlist(sortKeys(m.groups)));
    if (m.kerning) files.set(join(ufo, 'kerning.plist'), writePlist(sortKeys(Object.fromEntries(Object.entries(m.kerning).map(([l, row]) => [l, sortKeys(row)])))));
    // Smart layers of part glyphs (src/core/smart.js): the k-th smart layer of every glyph in UFO layer com.stemma.smart.k.
    const smartCount = Math.max(0, ...order.map((n) => font.glyphs[n].smartLayers?.[m.id]?.length ?? 0));
    const smartLayers = Array.from({ length: smartCount }, (_, i) => [`${SMART_LAYER}${i + 1}`, `glyphs.${SMART_LAYER}${i + 1}`]);
    const layers = [['public.default', 'glyphs'], ...smartLayers, ...(m.ufo?.layers ?? [])];
    files.set(join(ufo, 'layercontents.plist'), writePlist(layers));
    smartLayers.forEach(([, folder], i) => {
      const used = new Set();
      const c = {};
      for (const name of order) {
        const sl = font.glyphs[name].smartLayers?.[m.id]?.[i];
        if (!sl) continue;
        c[name] = glyphFileName(name, used);
        files.set(join(ufo, folder, c[name]), writeGlif(font.glyphs[name], sl, { isDefault: false }));
      }
      files.set(join(ufo, folder, 'contents.plist'), writePlist(sortKeys(c)));
    });

    // Keep the file names a glyph was read with, so a save does not rename files.
    const known = m.ufo?.contents ?? {};
    const taken = new Set();
    const contents = {};
    for (const name of order) if (font.glyphs[name].layers[m.id] && known[name]) { contents[name] = known[name]; taken.add(known[name].toLowerCase()); }
    for (const name of order) if (font.glyphs[name].layers[m.id] && !contents[name]) contents[name] = glyphFileName(name, taken);
    files.set(join(ufo, 'glyphs/contents.plist'), writePlist(sortKeys(contents)));
    for (const name of order) {
      const g = font.glyphs[name], layer = g.layers[m.id];
      if (!layer) continue;
      files.set(join(ufo, 'glyphs', contents[name]), writeGlif(g, layer, { isDefault: m.id === def.id }));
    }
  }
  return { files, designspace: join(dir, dsFile), ufoDirs };
}

function writeDesignspace(font, ufoDirs) {
  const def = defaultMasterOf(font);
  const tags = [...new Set(font.masters.flatMap((m) => Object.keys(m.location ?? {})))];
  const known = new Map((font.designspace?.axes ?? []).map((a) => [a.tag, a]));
  const axes = tags.map((tag) => {
    const vals = font.masters.map((m) => m.location?.[tag]).filter((v) => v != null);
    const a = known.get(tag);
    // An axis read with a <map> keeps its user-space range: master locations are design coordinates.
    if (a && /<map\b/.test(a.inner)) return a;
    return {
      tag, name: a?.name ?? AXIS_NAMES[tag] ?? tag,
      minimum: Math.min(...vals, a?.minimum ?? Infinity), maximum: Math.max(...vals, a?.maximum ?? -Infinity),
      default: def.location?.[tag] ?? a?.default ?? vals[0], inner: a?.inner ?? '',
    };
  });
  const out = ['<?xml version="1.0" encoding="UTF-8"?>', '<designspace format="5.0">'];
  if (axes.length) {
    out.push('  <axes>');
    for (const a of axes) {
      const attrs = attrString({ tag: a.tag, name: a.name, minimum: formatNumber(a.minimum), maximum: formatNumber(a.maximum), default: formatNumber(a.default) });
      out.push(a.inner ? `    <axis${attrs}>${a.inner}</axis>` : `    <axis${attrs}/>`);
    }
    out.push('  </axes>');
  }
  out.push('  <sources>');
  for (const m of font.masters) {
    out.push(`    <source${attrString({ filename: ufoDirs.get(m.id), name: m.name, familyname: font.familyName, stylename: m.name })}>`);
    out.push('      <location>');
    for (const a of axes) out.push(`        <dimension${attrString({ name: a.name, xvalue: formatNumber(m.location?.[a.tag] ?? a.default) })}/>`);
    out.push('      </location>');
    for (const raw of m.ufo?.sourceExtra ?? []) out.push('      ' + raw);
    out.push('    </source>');
  }
  for (const raw of font.designspace?.extraSources ?? []) out.push('    ' + raw);
  out.push('  </sources>');
  for (const raw of font.designspace?.extra ?? []) out.push('  ' + raw);
  out.push('</designspace>', '');
  return out.join('\n');
}

// ---------------------------------------------------------------- read

/**
 * Read a designspace and its UFOs from a tree. Returns { font, report } where
 * report lists ids that were assigned and problems found.
 */
export function readSources(tree, designspacePath) {
  const report = { assignedIds: 0, problems: [] };
  const text = toText(tree.get(designspacePath));
  if (text == null) throw new Error(`The designspace ${designspacePath} is missing.`);
  const root = parseXML(text);
  if (root.name !== 'designspace') throw new Error(`${designspacePath} is not a designspace file.`);
  const dsDir = dirname(designspacePath);

  const axesEl = firstElement(root, 'axes');
  const axes = (axesEl ? elements(axesEl, 'axis') : []).map((el) => ({
    tag: el.attrs.tag, name: el.attrs.name,
    minimum: Number(el.attrs.minimum), maximum: Number(el.attrs.maximum), default: Number(el.attrs.default),
    inner: el.children.length ? text.slice(text.indexOf('>', el.start) + 1, text.lastIndexOf('</axis>', el.end)) : '',
  }));
  for (const a of axes) a.designDefault = mapToDesign(a, a.default);
  const tagOf = new Map(axes.map((a) => [a.name, a.tag]));
  const extra = elements(root).filter((el) => el.name !== 'axes' && el.name !== 'sources').map((el) => sourceOf(text, el));
  const extraSources = [];

  const sources = [];
  for (const el of elements(firstElement(root, 'sources') ?? { children: [] }, 'source')) {
    if (el.attrs.layer) { extraSources.push(sourceOf(text, el)); continue; } // sparse layer sources: kept, not edited yet
    const location = {};
    const loc = firstElement(el, 'location');
    for (const d of loc ? elements(loc, 'dimension') : []) location[tagOf.get(d.attrs.name) ?? d.attrs.name] = Number(d.attrs.xvalue ?? d.attrs.uservalue ?? 0);
    // Other children (familyname, and the deprecated lib, info, features, kerning, glyph) are kept as written.
    const extra = elements(el).filter((c) => c.name !== 'location').map((c) => sourceOf(text, c));
    sources.push({ filename: el.attrs.filename, name: el.attrs.name, styleName: el.attrs.stylename, location, extra });
  }
  if (!sources.length) throw new Error(`${designspacePath} names no sources.`);
  for (const a of axes) for (const s of sources) if (s.location[a.tag] == null) s.location[a.tag] = a.designDefault;

  const font = { familyName: null, unitsPerEm: 1000, masters: [], glyphs: {}, rev: 0 };
  const perMaster = [];
  let defaultId = null;
  const usedIds = new Set();
  for (const s of sources) {
    const ufo = join(dsDir, s.filename);
    const r = readUFO(tree, ufo, report);
    let id = r.lib[MASTER_ID_KEY] ?? s.name ?? r.info.styleName ?? basename(ufo);
    while (usedIds.has(id)) id += '*';
    usedIds.add(id);
    const { [MASTER_ID_KEY]: _ignored, 'public.glyphOrder': order, ...libRest } = r.lib;
    const { familyName, styleName, unitsPerEm, ...infoRest } = r.info;
    const metrics = { baseline: 0 };
    for (const k of METRIC_KEYS) { if (infoRest[k] != null) metrics[k] = num(infoRest[k]); delete infoRest[k]; }
    font.familyName ??= familyName ?? null;
    if (unitsPerEm != null) font.unitsPerEm = num(unitsPerEm);
    const master = {
      id, name: s.styleName ?? styleName ?? s.name ?? id, location: s.location, metrics,
      ufo: { dir: s.filename, fontinfo: infoRest, lib: libRest, layers: r.layers, contents: r.contents, ...(s.extra.length ? { sourceExtra: s.extra } : {}) },
      ...(r.groups ? { groups: r.groups } : {}),
      ...(r.kerning ? { kerning: r.kerning } : {}),
    };
    font.masters.push(master);
    perMaster.push({ master, order: order ?? [], glyphs: r.glyphs, smart: r.smart });
    if (axes.every((a) => s.location[a.tag] === a.designDefault)) defaultId ??= id;
  }
  font.defaultMaster = defaultId ?? font.masters[0].id;
  font.familyName ??= basename(designspacePath).replace(/\.designspace$/, '');
  font.designspace = { file: basename(designspacePath), axes: axes.map(({ designDefault, ...a }) => a), extra, extraSources };

  // Glyph order: the default master's public.glyphOrder, then any other glyphs.
  const def = perMaster.find((p) => p.master.id === font.defaultMaster);
  const names = [...new Set([...def.order, ...perMaster.flatMap((p) => [...p.order, ...p.glyphs.keys()])])].filter((n) => perMaster.some((p) => p.glyphs.has(n)));
  for (const name of names) {
    const fromDefault = def.glyphs.get(name);
    const first = fromDefault ?? perMaster.map((p) => p.glyphs.get(name)).find(Boolean);
    const glyph = { name, unicodes: first.unicodes, ...first.glyphFields, layers: {} };
    if (!glyph.category || !glyph.case) Object.assign(glyph, guessCategory(glyph.unicodes), pick(glyph, ['category', 'case']));
    for (const p of perMaster) {
      const g = p.glyphs.get(name);
      if (g) glyph.layers[p.master.id] = { ...g.layer, masterId: p.master.id };
      const smart = p.smart.get(name);
      if (smart?.length) (glyph.smartLayers ??= {})[p.master.id] = smart.map((l, k) => ({ ...l, smartId: l.smartId ?? `s${k + 1}`, masterId: p.master.id }));
    }
    font.glyphs[name] = glyph;
  }
  reportIncompatibleLayers(font, report);
  return { font, report };
}

function readUFO(tree, ufo, report) {
  const plist = (p, fallback) => { const t = toText(tree.get(join(ufo, p))); return t == null ? fallback : parsePlist(t); };
  if (!tree.has(join(ufo, 'metainfo.plist'))) throw new Error(`The UFO ${ufo} is missing or has no metainfo.plist.`);
  const meta = plist('metainfo.plist', {});
  if (num(meta.formatVersion) !== 3) report.problems.push({ file: ufo, problem: `UFO format ${num(meta.formatVersion)}; Stemma reads UFO 3`, fix: 'Convert it with ufoLib or fontmake first.' });
  const info = plist('fontinfo.plist', {});
  const lib = plist('lib.plist', {});
  const layerList = plist('layercontents.plist', [['public.default', 'glyphs']]);
  const defaultLayer = layerList.find(([n]) => n === 'public.default') ?? layerList[0];
  const isSmartLayer = ([n]) => n.startsWith(SMART_LAYER) && /^\d+$/.test(n.slice(SMART_LAYER.length));
  const layers = layerList.filter((l) => l !== defaultLayer && !isSmartLayer(l));
  // Smart layers, in layer order: glyph name -> [layer].
  const smart = new Map();
  for (const [n, dir] of layerList.filter(isSmartLayer).sort((a, b) => Number(a[0].slice(SMART_LAYER.length)) - Number(b[0].slice(SMART_LAYER.length)))) {
    for (const [name, file] of Object.entries(plist(join(dir, 'contents.plist'), {}))) {
      const t = toText(tree.get(join(ufo, dir, file)));
      if (t == null) { report.problems.push({ file: join(ufo, dir, file), problem: `smart layer ${n} of ${name} is listed but the file is missing`, fix: 'Restore the file or remove it from that layer\'s contents.plist.' }); continue; }
      const g = readGlif(t, null);
      (smart.get(name) ?? smart.set(name, []).get(name)).push(g.layer);
    }
  }
  const glyphDir = join(ufo, defaultLayer[1]);
  const contents = plist(join(defaultLayer[1], 'contents.plist'), {});
  const glyphs = new Map();
  for (const [name, file] of Object.entries(contents)) {
    const t = toText(tree.get(join(glyphDir, file)));
    if (t == null) { report.problems.push({ file: join(glyphDir, file), problem: `glyph ${name} is listed in contents.plist but the file is missing`, fix: 'Remove it from contents.plist or restore the file.' }); continue; }
    const g = readGlif(t, null);
    report.assignedIds += g.assignedIds;
    glyphs.set(name, g);
  }
  // Kerning groups and pairs (groups.plist also holds any other groups, kept as they are).
  const groups = plist('groups.plist', undefined);
  const rawKerning = plist('kerning.plist', undefined);
  const kerning = rawKerning && Object.fromEntries(Object.entries(rawKerning).map(([l, row]) => [l, Object.fromEntries(Object.entries(row ?? {}).map(([r, v]) => [r, num(v)]))]));
  return { info, lib, layers, contents, glyphs, smart, groups, kerning };
}

/** Compatible masters must carry the same path and point ids in the same order. */
function reportIncompatibleLayers(font, report) {
  for (const g of Object.values(font.glyphs)) {
    const sigs = Object.entries(g.layers).map(([mid, l]) => [mid, l.paths.map((p) => p.id + ':' + p.points.map((pt) => pt.id).join(',')).join('|')]);
    if (sigs.length < 2) continue;
    const odd = sigs.filter(([, s]) => s !== sigs[0][1]).map(([mid]) => mid);
    if (odd.length) report.problems.push({ glyph: g.name, problem: `node ids differ between masters (${[sigs[0][0], ...odd].join(', ')})`, fix: 'Edits that run in every master will not line up until the masters are made compatible.' });
  }
}

/** A user-space axis value in design coordinates, through the axis's <map> elements (piecewise linear). */
export function mapToDesign(axis, value) {
  const maps = [...axis.inner.matchAll(/<map\s+input="([^"]+)"\s+output="([^"]+)"/g)].map((m) => [Number(m[1]), Number(m[2])]).sort((p, q) => p[0] - q[0]);
  if (!maps.length) return value;
  if (value <= maps[0][0]) return maps[0][1];
  for (let i = 1; i < maps.length; i++) {
    const [x0, y0] = maps[i - 1], [x1, y1] = maps[i];
    if (value <= x1) return y0 + ((value - x0) / (x1 - x0)) * (y1 - y0);
  }
  return maps[maps.length - 1][1];
}

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] != null).map((k) => [k, o[k]]));
const sortKeys = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));
