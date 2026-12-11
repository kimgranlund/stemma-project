// A Glyphs 3 .glyphs file -> a designspace and one UFO 3 per master, as a tree
// of files (Map of path -> text). The tree then opens like any UFO folder
// (store.importTree), so ids, the open check and the report are shared.
//
// The mapping follows glyphsLib 6.17 (builder/*.py), checked on 11 December 2026:
//   fontMaster            -> one UFO; axesValues -> its designspace location; master id kept in com.stemma.masterId
//   metrics/metricValues  -> ascender, capHeight, xHeight, descender (the first entry of each type)
//   glyph                 -> .glif; unicode (decimal in Glyphs 3), category and subCategory (com.stemma.*),
//                            export = 0 -> public.skipExportGlyphs
//   master layer          -> width, paths, components (ref, pos, scale, angle), anchors
//   closed path           -> its last node is the start node, so it moves to the front (builder/paths.py)
//   node (x,y,t[s])       -> l line, c curve, q qcurve, o off-curve; s smooth
//   kernRight / kernLeft  -> public.kern1.<group> / public.kern2.<group> (builder/groups.py)
//   kerningLTR[master]    -> that UFO's kerning.plist; @MMK_L_ -> public.kern1., @MMK_R_ -> public.kern2.
//   classes, featurePrefixes, features -> features.fea
// Everything else (brace, bracket and colour layers, backgrounds, hints, guides,
// instances, custom parameters, RTL kerning, user data) is listed in the
// report as not imported. Glyphs 2 files and .glyphspackage folders are refused.

import { parse } from './openstep.js';
import { writePlist, toPlistLines } from '../plist.js';
import { escapeAttr, formatNumber } from '../xml.js';
import { glyphFileName } from '../glif.js';
import { safeName } from '../paths.js';
import { MASTER_ID_KEY } from '../ufo.js';

const METRIC_KEYS = { ascender: 'ascender', 'cap height': 'capHeight', 'x-height': 'xHeight', descender: 'descender' };
const NODE_TYPES = { l: 'line', c: 'curve', q: 'qcurve', o: null };
const PROPERTY_KEYS = { copyrights: 'copyright', designers: 'openTypeNameDesigner', designer: 'openTypeNameDesigner', manufacturers: 'openTypeNameManufacturer', manufacturer: 'openTypeNameManufacturer', designerURL: 'openTypeNameDesignerURL', manufacturerURL: 'openTypeNameManufacturerURL', licenses: 'openTypeNameLicense', licenseURL: 'openTypeNameLicenseURL', trademarks: 'trademark', descriptions: 'openTypeNameDescription' };
const KNOWN_FONT_KEYS = new Set(['.appVersion', '.formatVersion', 'axes', 'classes', 'date', 'familyName', 'featurePrefixes', 'features', 'fontMaster', 'glyphs', 'kerningLTR', 'metrics', 'properties', 'unitsPerEm', 'versionMajor', 'versionMinor', 'DisplayStrings', 'customParameters']);
const KNOWN_GLYPH_KEYS = new Set(['glyphname', 'unicode', 'category', 'subCategory', 'export', 'kernLeft', 'kernRight', 'layers', 'lastChange', 'color', 'case', 'script', 'production']);
const KNOWN_LAYER_KEYS = new Set(['layerId', 'associatedMasterId', 'width', 'shapes', 'anchors', 'name']);

const n = (v, fallback = 0) => (v === undefined || v === null || v === '' ? fallback : Number(v));

/**
 * Convert .glyphs text. Returns { tree: Map(path -> text), designspace: path,
 * report: { problems: [...], notImported: { what: count } } }.
 */
export function glyphsToUFO(text, { fileName = 'Font.glyphs' } = {}) {
  const src = parse(text);
  if (!src || typeof src !== 'object' || !Array.isArray(src.fontMaster)) throw new Error(`${fileName} is not a .glyphs file.`);
  if (String(src['.formatVersion'] ?? '') !== '3') {
    throw new Error(`${fileName} is a Glyphs 2 file. Stemma imports Glyphs 3 files for now: open it in Glyphs 3, save it, and import it again.`);
  }
  const notImported = {};
  const skip = (what, k = 1) => { notImported[what] = (notImported[what] ?? 0) + k; };
  for (const k of Object.keys(src)) if (!KNOWN_FONT_KEYS.has(k)) skip(`font ${k}`);
  for (const p of src.customParameters ?? []) skip(`font custom parameter ${p.name}`);
  if (src.kerningRTL) skip('right-to-left kerning');
  if (src.kerningVertical) skip('vertical kerning');

  const family = src.familyName ?? fileName.replace(/\.glyphs$/i, '');
  const base = safeName(family, 'Font');
  const axes = (src.axes ?? []).map((a) => ({ name: a.name, tag: a.tag }));
  // The first metric of each type, as glyphsLib's GSFontMaster._get_metric takes it (a filter does not count).
  const seenTypes = new Set();
  const metricTypes = (src.metrics ?? []).map((m) => { const k = METRIC_KEYS[m.type]; if (!k || seenTypes.has(k)) return null; seenTypes.add(k); return k; });
  const origin = (src.customParameters ?? []).find((p) => p.name === 'Variable Font Origin')?.value;

  // Font info shared by every master.
  const info = { familyName: family, unitsPerEm: n(src.unitsPerEm, 1000) };
  if (src.versionMajor !== undefined) info.versionMajor = n(src.versionMajor);
  if (src.versionMinor !== undefined) info.versionMinor = n(src.versionMinor);
  if (src.date) { const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d:\d\d:\d\d)/.exec(src.date); if (m) info.openTypeHeadCreated = `${m[1]}/${m[2]}/${m[3]} ${m[4]}`; }
  for (const p of src.properties ?? []) {
    const key = PROPERTY_KEYS[p.key];
    const v = p.value ?? (p.values ?? []).find((x) => x.language === 'dflt' || x.language === 'ENG')?.value ?? p.values?.[0]?.value;
    if (key && v != null) info[key] = v;
    else skip(`font property ${p.key}`);
  }

  const masters = src.fontMaster.map((m, i) => {
    const metrics = {};
    (m.metricValues ?? []).forEach((v, k) => { if (metricTypes[k]) metrics[metricTypes[k]] = n(v.pos); });
    const location = Object.fromEntries(axes.map((a, k) => [a.name, n(m.axesValues?.[k])]));
    for (const k of Object.keys(m)) if (!['id', 'name', 'axesValues', 'metricValues', 'iconName', 'visible'].includes(k)) skip(`master ${k}`);
    return { id: String(m.id), name: m.name ?? `Master ${i + 1}`, metrics, location, dir: `${base}-${safeName(m.name, `Master${i + 1}`)}.ufo` };
  });
  const taken = new Set();
  for (const m of masters) { while (taken.has(m.dir.toLowerCase())) m.dir = m.dir.replace(/\.ufo$/, '-2.ufo'); taken.add(m.dir.toLowerCase()); }
  const defaultMaster = masters.find((m) => m.id === origin) ?? masters[0];

  // Glyphs, kerning groups and the glyph order.
  const order = [];
  const skipExport = [];
  const groups = {};
  const glifs = new Map(masters.map((m) => [m.id, new Map()]));
  const masterIds = new Set(masters.map((m) => m.id));
  for (const g of src.glyphs ?? []) {
    const name = String(g.glyphname);
    order.push(name);
    for (const k of Object.keys(g)) if (!KNOWN_GLYPH_KEYS.has(k)) skip(`glyph ${k}`);
    const unicodes = g.unicode === undefined ? [] : [g.unicode].flat().map((u) => Number(u));
    if (String(g.export) === '0') skipExport.push(name);
    if (g.kernRight) (groups[`public.kern1.${g.kernRight}`] ??= []).push(name);
    if (g.kernLeft) (groups[`public.kern2.${g.kernLeft}`] ??= []).push(name);
    const glyphLib = {};
    if (g.category) glyphLib['com.stemma.category'] = g.category;
    if (g.subCategory) glyphLib['com.stemma.subCategory'] = g.subCategory;
    for (const layer of g.layers ?? []) {
      const lid = String(layer.layerId);
      if (layer.associatedMasterId || !masterIds.has(lid)) { skip(layer.attr?.coordinates || /[[{]/.test(layer.name ?? '') ? 'brace or bracket layers' : 'other layers (alternates, colour layers)'); continue; }
      for (const k of Object.keys(layer)) if (!KNOWN_LAYER_KEYS.has(k)) skip(`layer ${k}`);
      glifs.get(lid).set(name, layerGlif(name, unicodes, layer, lid === defaultMaster.id ? glyphLib : {}, skip));
    }
  }

  // features.fea: classes, prefixes, then features, as glyphsLib writes them.
  const fea = [];
  for (const c of src.classes ?? []) fea.push(`${c.disabled === '1' ? '# disabled: ' : ''}@${c.name} = [ ${String(c.code ?? '').trim().split(/\s+/).filter(Boolean).join(' ')} ];`);
  for (const p of src.featurePrefixes ?? []) fea.push(`# Prefix: ${p.name ?? ''}\n${commentIf(p.disabled, p.code ?? '')}`);
  for (const f of src.features ?? []) {
    const tag = f.tag ?? f.name;
    if (f.automatic === '1') skip('automatic features (kept as their last generated code)');
    fea.push(commentIf(f.disabled, `feature ${tag} {\n${f.automatic === '1' ? '# automatic\n' : ''}${f.code ?? ''}\n} ${tag};`));
  }

  // Write the tree.
  const tree = new Map();
  const dsPath = `${base}.designspace`;
  tree.set(dsPath, designspace(axes, masters, defaultMaster));
  for (const m of masters) {
    const ufo = m.dir;
    tree.set(`${ufo}/metainfo.plist`, writePlist({ creator: 'app.stemma', formatVersion: 3 }));
    tree.set(`${ufo}/fontinfo.plist`, writePlist({ ...info, styleName: m.name, ...m.metrics }));
    const lib = { 'public.glyphOrder': order, [MASTER_ID_KEY]: m.id };
    if (skipExport.length) lib['public.skipExportGlyphs'] = skipExport;
    tree.set(`${ufo}/lib.plist`, writePlist(lib));
    tree.set(`${ufo}/layercontents.plist`, writePlist([['public.default', 'glyphs']]));
    if (Object.keys(groups).length) tree.set(`${ufo}/groups.plist`, writePlist(groups));
    const kern = convertKerning(src.kerningLTR?.[m.id]);
    if (kern) tree.set(`${ufo}/kerning.plist`, writePlist(kern));
    if (fea.length) tree.set(`${ufo}/features.fea`, fea.join('\n\n') + '\n');
    const contents = {};
    const usedFiles = new Set();
    for (const name of order) {
      const glif = glifs.get(m.id).get(name);
      if (glif == null) continue;
      contents[name] = glyphFileName(name, usedFiles);
      tree.set(`${ufo}/glyphs/${contents[name]}`, glif);
    }
    tree.set(`${ufo}/glyphs/contents.plist`, writePlist(contents));
  }
  return { tree, designspace: dsPath, report: { problems: [], notImported } };
}

const commentIf = (disabled, code) => (String(disabled) === '1' ? code.split('\n').map((l) => `# ${l}`).join('\n') : code);

function convertKerning(k) {
  if (!k) return null;
  const side = (key, first) => String(key).replace(first ? /^@MMK_L_/ : /^@MMK_R_/, first ? 'public.kern1.' : 'public.kern2.');
  const out = {};
  for (const [a, row] of Object.entries(k)) {
    const r = {};
    for (const [b, v] of Object.entries(row)) r[side(b, false)] = n(v);
    out[side(a, true)] = r;
  }
  return out;
}

function designspace(axes, masters, def) {
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<designspace format="5.0">'];
  if (axes.length) {
    lines.push('  <axes>');
    for (const a of axes) {
      const vals = masters.map((m) => m.location[a.name]);
      lines.push(`    <axis tag="${escapeAttr(a.tag)}" name="${escapeAttr(a.name)}" minimum="${formatNumber(Math.min(...vals))}" maximum="${formatNumber(Math.max(...vals))}" default="${formatNumber(def.location[a.name])}"/>`);
    }
    lines.push('  </axes>');
  }
  lines.push('  <sources>');
  for (const m of masters) {
    lines.push(`    <source filename="${escapeAttr(m.dir)}" name="${escapeAttr(m.id)}" stylename="${escapeAttr(m.name)}">`);
    lines.push('      <location>', ...axes.map((a) => `        <dimension name="${escapeAttr(a.name)}" xvalue="${formatNumber(m.location[a.name])}"/>`), '      </location>');
    lines.push('    </source>');
  }
  lines.push('  </sources>', '</designspace>', '');
  return lines.join('\n');
}

/** One master layer as .glif text (no point identifiers: Stemma assigns them in point order on open). */
function layerGlif(name, unicodes, layer, glyphLib, skip) {
  const out = ['<?xml version="1.0" encoding="UTF-8"?>', `<glyph name="${escapeAttr(name)}" format="2">`, `\t<advance width="${formatNumber(n(layer.width, 600))}"/>`];
  for (const u of unicodes) out.push(`\t<unicode hex="${u.toString(16).toUpperCase().padStart(4, '0')}"/>`);
  for (const a of layer.anchors ?? []) {
    const [x, y] = (a.pos ?? [0, 0]).map((v) => n(v));
    out.push(`\t<anchor x="${formatNumber(x)}" y="${formatNumber(y)}" name="${escapeAttr(a.name)}"/>`);
  }
  const outline = [];
  const ids = { k: 0, nodeTypes: {} };
  for (const s of layer.shapes ?? []) {
    if (s.ref !== undefined) { outline.push(component(s, skip)); continue; }
    if (!s.nodes) { skip('shapes that are neither paths nor components'); continue; }
    outline.push(contour(s, ids));
  }
  if (outline.length) out.push('\t<outline>', ...outline, '\t</outline>');
  if (Object.keys(ids.nodeTypes).length) glyphLib = { ...glyphLib, 'com.stemma.nodeTypes': ids.nodeTypes };
  if (Object.keys(glyphLib).length) out.push('\t<lib>', ...toPlistLines(glyphLib, 2), '\t</lib>');
  out.push('</glyph>', '');
  return out.join('\n');
}

/**
 * One path as a <contour>. Points get Stemma's ids here (p1, n2, h3 ... in
 * point order, as the UFO reader would give them), so node types the smooth
 * flag cannot say go in com.stemma.nodeTypes: a smooth node with a line on
 * one side is a tangent node (Bezier spec, node types), and a node whose
 * user data says g2 is super-smooth (written by toGlyphs.js).
 */
function contour(path, ids) {
  const closed = String(path.closed) === '1';
  let nodes = path.nodes.map((node) => {
    const [x, y, t, data] = node;
    const type = String(t ?? 'l');
    const kind = type[0];
    if (!(kind in NODE_TYPES)) throw new Error(`.glyphs: unknown node type ${type}`);
    return { x: n(x), y: n(y), type: NODE_TYPES[kind], smooth: type.length > 1 && type[1] === 's', g2: data?.['com.stemma.nodeType'] === 'g2' };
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

function component(c, skip) {
  const [dx, dy] = (c.pos ?? [0, 0]).map((v) => n(v));
  const [sx, sy] = (c.scale ?? [1, 1]).map((v) => n(v, 1));
  const a = (n(c.angle) * Math.PI) / 180;
  const cos = Math.cos(a), sin = Math.sin(a);
  if (c.slant) skip('slanted components (imported without the slant)');
  if (c.piece || c.smartComponentValues) skip('smart component settings');
  const m = { xScale: sx * cos, xyScale: sx * sin, yxScale: -sy * sin, yScale: sy * cos, xOffset: dx, yOffset: dy };
  const attrs = Object.entries(m).filter(([k, v]) => (k === 'xScale' || k === 'yScale' ? Math.abs(v - 1) > 1e-9 : Math.abs(v) > 1e-9)).map(([k, v]) => ` ${k}="${formatNumber(Math.round(v * 1e6) / 1e6)}"`).join('');
  return `\t\t<component base="${escapeAttr(String(c.ref))}"${attrs}/>`;
}
