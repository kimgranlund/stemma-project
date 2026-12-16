// .glif (UFO 3 glyph format 2) <-> one Stemma layer.
//
// Mapping:
//   <contour identifier="p1">        Path { id: 'p1', closed }
//   <point type="line|curve|qcurve"> node; nodeType from smooth="yes" or the com.stemma.nodeTypes lib map
//   <point> with no type (offcurve)   handle
//   type="move"                       first node of an open path
//   <component base identifier="c3">  Component { id: 'c3', base, transform: [xScale, xyScale, yxScale, yScale, xOffset, yOffset] }
//   <anchor name x y identifier="a4"> Anchor { id: 'a4', name, x, y }, plus color and any attribute
//                                     Stemma does not know, kept in attrs and written back
// Point and contour identifiers are the Bezier spec's stable ids (n7, h5, p1).
// A glif read without them, or with ids from another tool, gets new ones in
// point order, so compatible masters get matching ids.
//
// Anything the model does not hold yet (guidelines,
// image, unknown lib keys) is kept as source text or plain data on the
// layer and written back unchanged.
//
// The note and a public.markColor that is one of Glyphs' twelve labels are the glyph's (glyph.note,
// glyph.label). readGlif lifts them into glyphFields and also keeps them on the layer, as the
// <note> source text and the lib key, because only the glyph's source glif carries the glyph's
// fields: the default master's, or the first master's for a glyph the default master lacks
// (glyphSourceMaster). The UFO reader takes them off that layer (dropGlyphOwned); every other
// layer (another master, a smart or intermediate layer) keeps its own and writes it back.

import { parseXML, elements, firstElement, sourceOf, textOf, attrString, formatNumber, escapeText } from '../formats/xml.js';
import { LABEL_COLORS, labelOfColor } from '../core/glyphProperties.js';
import { checkedPlacement } from '../core/backgroundImage.js';
import { fromElement, toPlistLines } from '../formats/plist.js';
import { storedId, codeName, mapAnatomy, mapTreatments, upgradeTreatments } from './storedIds.js';

/** Glyph lib keys Stemma owns. Glyph-level keys are written to the default master's .glif only. */
export const LIB = {
  glyphId: 'com.stemma.glyphId',
  anatomy: 'com.stemma.anatomy',
  treatments: 'com.stemma.treatments', // per layer: the live treatment stack, [{ id, type, target, params }]
  category: 'com.stemma.category',
  subCategory: 'com.stemma.subCategory',
  case: 'com.stemma.case',
  tags: 'com.stemma.tags', // per glyph: its tags, [string] (src/core/glyphProperties.js)
  nodeTypes: 'com.stemma.nodeTypes', // per layer: { n7: 'tangent' } for node types UFO's smooth flag cannot say
  glyphAxes: 'com.stemma.glyphAxes', // per glyph: a smart part's axes, [{ name, min, max }] (src/core/smart.js)
  glyphLocation: 'com.stemma.glyphLocation', // per layer: where a part's master or smart layer sits, { Height: 100 }
  componentValues: 'com.stemma.componentValues', // per layer: smart placements' values by component id, { c3: { Height: 80 } }
  componentBindings: 'com.stemma.componentBindings', // per layer: placements bound to anchors, by component id, { c3: { mode: 'live', anchor: 'top' } }
  smartLayerId: 'com.stemma.smartLayerId', // per smart layer: its id (s1, s2 ...)
  metricsKeys: 'com.stemma.metricsKeys', // per glyph: spacing links shared by every master, { left: rule, right: rule } (src/core/spacing.js)
  masterMetricsKeys: 'com.stemma.masterMetricsKeys', // per layer: this master's own spacing links, over the shared ones
  backgroundImage: 'com.stemma.backgroundImage', // per layer: an image to trace over, { image: 'sha256:<hex>', x, y, height, opacity } (src/core/backgroundImage.js)
  alternates: 'com.stemma.alternates', // per glyph: the alternate it takes, by feature: { calt: { glyph: id, mode } } (src/core/alternates.js)
  skeleton: 'com.stemma.skeleton', // per glyph: the skeleton draw built it from, and per master the values it used and its outline hash, { skeleton, values, drawn } (src/core/skeleton.js)
};
const GLYPH_KEYS = { [LIB.glyphId]: 'id', [LIB.anatomy]: 'anatomy', [LIB.category]: 'category', [LIB.subCategory]: 'subCategory', [LIB.case]: 'case', [LIB.tags]: 'tags', [LIB.glyphAxes]: 'axes', [LIB.alternates]: 'alternates', [LIB.metricsKeys]: 'metricsKeys', [LIB.skeleton]: 'skeleton' };
const LAYER_KEYS = { [LIB.glyphLocation]: 'location', [LIB.smartLayerId]: 'smartId', [LIB.masterMetricsKeys]: 'metricsKeys', [LIB.backgroundImage]: 'backgroundImage' };

const NODE_TYPES = new Set(['move', 'line', 'curve', 'qcurve']);
const ID_RE = { node: /^n(\d+)$/, handle: /^h(\d+)$/, path: /^p(\d+)$/, component: /^c(\d+)$/, anchor: /^a(\d+)$/ };
const ANCHOR_KNOWN = new Set(['name', 'x', 'y', 'identifier']);
const TRANSFORM_KEYS = ['xScale', 'xyScale', 'yxScale', 'yScale', 'xOffset', 'yOffset'];
const TRANSFORM_DEFAULTS = [1, 0, 0, 1, 0, 0];

/**
 * Parse a .glif. Returns { name, unicodes, glyphFields, layer } where glyphFields
 * holds the glyph-level values found in this glif's lib (id, anatomy, ...).
 */
export function readGlif(text, masterId) {
  const root = parseXML(text);
  if (root.name !== 'glyph') throw new Error(`glif: root is <${root.name}>, expected <glyph>`);
  const name = root.attrs.name;
  const advance = firstElement(root, 'advance');
  const unicodes = elements(root, 'unicode').map((u) => parseInt(u.attrs.hex, 16));
  const libEl = firstElement(root, 'lib');
  const lib = libEl && elements(libEl)[0] ? fromElement(elements(libEl)[0]) : {};

  const glyphFields = {};
  const extraLib = {};
  let nodeTypes = {};
  let treatmentStack = null;
  let componentValues = null;
  let componentBindings = null;
  const layerFields = {};
  for (const [k, v] of Object.entries(lib)) {
    if (k === LIB.anatomy) glyphFields.anatomy = mapAnatomy(v, codeName);
    // One of Glyphs' twelve colour labels; any other mark colour stays in the lib as it was.
    else if (k === 'public.markColor' && labelOfColor(v) != null) { glyphFields.label = labelOfColor(v); extraLib[k] = v; }
    else if (k in GLYPH_KEYS) glyphFields[GLYPH_KEYS[k]] = v;
    // A placement that is not well formed is kept as it was, as unknown lib data, and never drawn.
    else if (k === LIB.backgroundImage) { const bg = checkedPlacement(v); if (bg) layerFields.backgroundImage = bg; else extraLib[k] = v; }
    else if (k in LAYER_KEYS) layerFields[LAYER_KEYS[k]] = v;
    else if (k === LIB.componentValues) componentValues = v;
    else if (k === LIB.componentBindings) componentBindings = v;
    else if (k === LIB.nodeTypes) nodeTypes = v;
    else if (k === LIB.treatments) treatmentStack = v;
    else extraLib[k] = v;
  }

  const layer = { glyph: name, masterId, width: Number(advance?.attrs.width ?? 0), paths: [], seq: 0 };
  if (advance?.attrs.height != null) layer.height = Number(advance.attrs.height);
  const extra = { top: [], outline: [] };
  const anchorEls = [];
  for (const el of elements(root)) {
    if (['advance', 'unicode', 'outline', 'lib'].includes(el.name)) continue;
    if (el.name === 'note') glyphFields.note = textOf(el);
    if (el.name === 'anchor') { anchorEls.push(el); continue; }
    extra.top.push(sourceOf(text, el));
  }

  // First pass: read contours, keep ids that already follow the spec, remember which need one.
  const pending = [];
  const used = new Set();
  let max = 0;
  const claim = (id, kind) => {
    const m = id && ID_RE[kind].exec(id);
    if (!m || used.has(id)) return null;
    used.add(id);
    max = Math.max(max, Number(m[1]));
    return id;
  };
  const outline = firstElement(root, 'outline');
  for (const el of outline ? elements(outline) : []) {
    if (el.name === 'component') {
      const comp = {
        id: claim(el.attrs.identifier, 'component'),
        base: el.attrs.base,
        transform: TRANSFORM_KEYS.map((k, i) => (el.attrs[k] != null ? Number(el.attrs[k]) : TRANSFORM_DEFAULTS[i])),
      };
      if (!comp.id) pending.push([comp, 'c']);
      (layer.components ??= []).push(comp);
      continue;
    }
    if (el.name !== 'contour') { extra.outline.push(sourceOf(text, el)); continue; }
    const pts = elements(el, 'point');
    const path = { id: claim(el.attrs.identifier, 'path'), closed: !(pts[0]?.attrs.type === 'move'), points: [] };
    if (!path.id) pending.push([path, 'p']);
    for (const pe of pts) {
      const type = pe.attrs.type;
      const isNode = NODE_TYPES.has(type);
      const kind = isNode ? 'node' : 'handle';
      const p = { id: claim(pe.attrs.identifier, kind), x: Number(pe.attrs.x), y: Number(pe.attrs.y), kind };
      if (isNode) {
        const id = p.id;
        p.nodeType = (id && nodeTypes[id]) || (pe.attrs.smooth === 'yes' ? 'smooth' : 'corner');
        if (type === 'qcurve') p.ufoType = 'qcurve';
      }
      if (pe.attrs.name != null) p.name = pe.attrs.name;
      if (!p.id) pending.push([p, isNode ? 'n' : 'h']);
      path.points.push(p);
    }
    layer.paths.push(path);
  }
  // Anchors without an id get theirs after the outline's, so point ids do not
  // depend on whether a master has anchors.
  for (const el of anchorEls) {
    const a = { id: claim(el.attrs.identifier, 'anchor'), name: el.attrs.name ?? '', x: Number(el.attrs.x ?? 0), y: Number(el.attrs.y ?? 0) };
    const attrs = Object.fromEntries(Object.entries(el.attrs).filter(([k]) => !ANCHOR_KNOWN.has(k)));
    if (Object.keys(attrs).length) a.attrs = attrs;
    if (!a.id) pending.push([a, 'a']);
    (layer.anchors ??= []).push(a);
  }
  // Second pass: new ids in document order, after the highest id already used.
  for (const [obj, prefix] of pending) {
    obj.id = `${prefix}${++max}`;
    if (prefix === 'n' && obj.nodeType === undefined) obj.nodeType = 'corner';
  }
  layer.seq = max;
  for (const path of layer.paths) rotateToNode(path);

  if (Array.isArray(treatmentStack) && treatmentStack.length) layer.treatments = upgradeTreatments(mapTreatments(treatmentStack, codeName));
  Object.assign(layer, layerFields);
  if (componentValues) for (const c of layer.components ?? []) if (componentValues[c.id]) c.values = componentValues[c.id];
  if (componentBindings) for (const c of layer.components ?? []) if (componentBindings[c.id]) c.bind = componentBindings[c.id];
  if (Object.keys(extraLib).length) layer.lib = extraLib;
  if (extra.top.length || extra.outline.length) layer.ufoExtra = extra;
  return { name, unicodes, glyphFields, layer, assignedIds: pending.length };
}

/**
 * The master whose glif carries a glyph's fields: the default master's, or, for a glyph the default
 * master lacks, the first master in font order that has it (the UFO reader takes them from the same one).
 * @param {{ layers: Record<string, unknown> }} glyph @param {string} defaultId @param {string[]} masterIds
 */
export function glyphSourceMaster(glyph, defaultId, masterIds) {
  return glyph.layers[defaultId] ? defaultId : masterIds.find((id) => glyph.layers[id]);
}

/** Take the note and a label's mark colour off the layer of the glyph's source glif, since the glyph holds them. @param {any} layer */
export function dropGlyphOwned(layer) {
  const top = layer.ufoExtra?.top.filter((raw) => !isNote(raw));
  if (top && top.length !== layer.ufoExtra.top.length) {
    layer.ufoExtra = { ...layer.ufoExtra, top };
    if (!top.length && !layer.ufoExtra.outline.length) delete layer.ufoExtra;
  }
  if (layer.lib && labelOfColor(layer.lib['public.markColor']) != null) {
    const { 'public.markColor': _, ...rest } = layer.lib;
    if (Object.keys(rest).length) layer.lib = rest; else delete layer.lib;
  }
  return layer;
}
const isNote = (/** @type {string} */ raw) => /^<note[\s>/]/.test(raw);

/** Write one layer as a .glif. Glyph-level fields go in when isDefault is true (the glyph's source glif, glyphSourceMaster). */
export function writeGlif(glyph, layer, { isDefault = true, codeNames = false } = {}) {
  const toFile = codeNames ? (_scheme, name) => name : storedId;
  const out = ['<?xml version="1.0" encoding="UTF-8"?>', `<glyph${attrString({ name: glyph.name, format: '2' })}>`];
  out.push(`\t<advance${attrString({ width: formatNumber(layer.width ?? 0), height: layer.height != null ? formatNumber(layer.height) : undefined })}/>`);
  for (const u of glyph.unicodes ?? []) out.push(`\t<unicode hex="${u.toString(16).toUpperCase().padStart(4, '0')}"/>`);
  if (isDefault && glyph.note) out.push(`\t<note>${escapeText(glyph.note)}</note>`);
  for (const a of layer.anchors ?? []) {
    out.push(`\t<anchor${attrString({ x: formatNumber(a.x), y: formatNumber(a.y), name: a.name || undefined, ...(a.attrs ?? {}), identifier: a.id })}/>`);
  }
  // The source glif writes the glyph's note, never a copy left on its layer; any other layer writes its own.
  for (const raw of layer.ufoExtra?.top ?? []) if (!(isDefault && isNote(raw))) out.push('\t' + raw);

  const contours = [];
  const nodeTypes = {};
  for (const path of layer.paths) {
    contours.push(`\t\t<contour${attrString({ identifier: path.id })}>`);
    const firstNode = path.points.findIndex((p) => p.kind === 'node');
    let handlesBefore = 0;
    path.points.forEach((p, i) => {
      let type;
      if (p.kind === 'handle') handlesBefore++;
      else {
        if (!path.closed && i === firstNode) type = 'move';
        else if (p.ufoType === 'qcurve') type = 'qcurve';
        else if (path.closed && i === firstNode) type = closingType(path, p);
        else type = handlesBefore === 0 ? 'line' : handlesBefore === 1 ? 'qcurve' : 'curve';
        handlesBefore = 0;
        if (p.nodeType === 'tangent' || p.nodeType === 'g2') nodeTypes[p.id] = p.nodeType;
      }
      const smooth = p.kind === 'node' && p.nodeType && p.nodeType !== 'corner' ? 'yes' : undefined; // allowed on every on-curve type, move included
      contours.push(`\t\t\t<point${attrString({ x: formatNumber(p.x), y: formatNumber(p.y), type, smooth, name: p.name, identifier: p.id })}/>`);
    });
    contours.push('\t\t</contour>');
  }
  for (const c of layer.components ?? []) {
    const attrs = { base: c.base };
    TRANSFORM_KEYS.forEach((k, i) => { if (c.transform[i] !== TRANSFORM_DEFAULTS[i]) attrs[k] = formatNumber(c.transform[i]); });
    attrs.identifier = c.id;
    contours.push(`\t\t<component${attrString(attrs)}/>`);
  }
  const outlineExtra = layer.ufoExtra?.outline ?? [];
  if (contours.length || outlineExtra.length) out.push('\t<outline>', ...contours, ...outlineExtra.map((r) => '\t\t' + r), '\t</outline>');

  const lib = { ...(layer.lib ?? {}) };
  if (isDefault) {
    for (const [key, field] of Object.entries(GLYPH_KEYS)) if (glyph[field] !== undefined && glyph[field] !== null) lib[key] = key === LIB.anatomy ? mapAnatomy(glyph[field], toFile) : glyph[field];
    if (glyph.label != null) lib['public.markColor'] = LABEL_COLORS[glyph.label];
    else if (labelOfColor(lib['public.markColor']) != null) delete lib['public.markColor']; // a cleared label
  }
  if (Object.keys(nodeTypes).length) lib[LIB.nodeTypes] = nodeTypes;
  if (layer.treatments?.length) lib[LIB.treatments] = mapTreatments(layer.treatments, toFile);
  for (const [key, field] of Object.entries(LAYER_KEYS)) if (layer[field] != null) lib[key] = layer[field];
  const values = Object.fromEntries((layer.components ?? []).filter((c) => c.values && Object.keys(c.values).length).map((c) => [c.id, c.values]));
  if (Object.keys(values).length) lib[LIB.componentValues] = values;
  const binds = Object.fromEntries((layer.components ?? []).filter((c) => c.bind).map((c) => [c.id, c.bind]));
  if (Object.keys(binds).length) lib[LIB.componentBindings] = binds;
  if (Object.keys(lib).length) out.push('\t<lib>', ...toPlistLines(sortKeys(lib), 2), '\t</lib>');
  out.push('</glyph>', '');
  return out.join('\n');
}

/** The UFO type of a closed path's first node: set by the handles at the end of the point list. */
function closingType(path, node) {
  let k = 0;
  for (let j = path.points.length - 1; j >= 0 && path.points[j].kind === 'handle'; j--) k++;
  if (node.ufoType === 'qcurve') return 'qcurve';
  return k === 0 ? 'line' : k === 1 ? 'qcurve' : 'curve';
}

/** Rotate a closed path so it starts at a node; the leading off-curve points move to the end. */
function rotateToNode(path) {
  if (!path.closed || !path.points.length || path.points[0].kind === 'node') return;
  const i = path.points.findIndex((p) => p.kind === 'node');
  if (i > 0) path.points = path.points.slice(i).concat(path.points.slice(0, i));
}

/** A copy of an object with its keys in sorted order, so written plists are stable. */
export function sortKeys(o) {
  return Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));
}

// ---------------------------------------------------------------- file names

const ILLEGAL = new Set('"*+/:<>?[\\]|'.split(''));
/** For each `taken` set, the next clash counter to try on each base name (lower case, with its suffix). */
const NEXT = new WeakMap();
const RESERVED = new Set(['CON', 'PRN', 'AUX', 'CLOCK$', 'NUL', 'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9', 'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9']);

/**
 * UFO 3's user name to file name convention: illegal characters become _,
 * capitals get _ after them, a leading period becomes _, reserved names get a
 * leading _, and a clash (compared lower case) gets a 15-digit counter.
 * `taken` is a Set of lower-cased names already in use; callers add to it and
 * never remove from it, so the clash counter can resume per base name.
 */
export function glyphFileName(name, taken = new Set(), suffix = '.glif') {
  let s = '';
  for (const ch of name) {
    if (ch.codePointAt(0) < 0x20 || ch.codePointAt(0) === 0x7f || ILLEGAL.has(ch)) s += '_';
    else if (ch !== ch.toLowerCase()) s += ch + '_';
    else s += ch;
  }
  if (s.startsWith('.')) s = '_' + s.slice(1);
  s = s.split('.').map((part) => (RESERVED.has(part.toUpperCase()) ? '_' + part : part)).join('.');
  const max = 255 - suffix.length;
  s = s.slice(0, max);
  let full = s + suffix;
  if (taken.has(full.toLowerCase())) {
    const base = s.slice(0, max - 15);
    // The counter goes on from where the last clash on this base stopped: `taken` only grows, so
    // every number below it is still taken, and the name is the same one a scan from 1 would find.
    // A scan from 1 made many names on one base quadratic.
    let next = NEXT.get(taken);
    if (!next) NEXT.set(taken, (next = new Map()));
    const key = (base + suffix).toLowerCase();
    let k = next.get(key) ?? 1;
    for (; ; k++) {
      full = base + String(k).padStart(15, '0') + suffix;
      if (!taken.has(full.toLowerCase())) break;
    }
    next.set(key, k + 1);
  }
  taken.add(full.toLowerCase());
  return full;
}
