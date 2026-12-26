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

import { parseXML, elements, firstElement, sourceOf, textOf, attrString, formatNumber, numberOfText, escapeText, escapeAttr } from '../formats/xml.js';
import { LABEL_COLORS, labelOfColor } from '../core/glyphProperties.js';
import { checkedPlacement } from '../core/backgroundImage.js';
import { EPOCH_KEY, isSavedEpoch, savedEpoch } from '../core/idEpoch.js';
import { fromElement, toPlistLines } from '../formats/plist.js';
import { soundEntries, hexCodePoint } from './unreadable.js';
import { storedId, codeName, mapAnatomy, mapTreatments, upgradeTreatments } from './storedIds.js';

/** Glyph lib keys Stemma owns. Glyph-level keys are written to the default master's .glif only. */
export const LIB = {
  glyphId: 'com.stemma.glyphId',
  anatomy: 'com.stemma.anatomy',
  bakedHatchPaths: 'com.stemma.bakedHatchPaths', // per layer: the ids of paths a hatch was baked into, which do not blend between masters (#540)
  treatments: 'com.stemma.treatments', // per layer: the live treatment stack, [{ id, type, target, params }]
  category: 'com.stemma.category',
  subCategory: 'com.stemma.subCategory',
  case: 'com.stemma.case',
  tags: 'com.stemma.tags', // per glyph: its tags, [string] (src/core/glyphProperties.js)
  idEpoch: EPOCH_KEY, // per layer whose point ids were renamed: a mark that changes with each rename, so a proposal made before it is refused (src/core/idEpoch.js)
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
  skeleton: 'com.stemma.skeleton', // per glyph: the skeleton draw built it from, and per master the values it used and its outline hash, { skeleton, values, drawn, system, copied } (src/core/skeleton.js)
};
const GLYPH_KEYS = { [LIB.glyphId]: 'id', [LIB.anatomy]: 'anatomy', [LIB.category]: 'category', [LIB.subCategory]: 'subCategory', [LIB.case]: 'case', [LIB.tags]: 'tags', [LIB.glyphAxes]: 'axes', [LIB.alternates]: 'alternates', [LIB.metricsKeys]: 'metricsKeys', [LIB.skeleton]: 'skeleton' };
const LAYER_KEYS = { [LIB.glyphLocation]: 'location', [LIB.smartLayerId]: 'smartId', [LIB.masterMetricsKeys]: 'metricsKeys', [LIB.backgroundImage]: 'backgroundImage' };

const NODE_TYPES = new Set(['move', 'line', 'curve', 'qcurve']);
/** Whether a point's type makes it a node. @param {string | undefined} type */
export const isNodeType = (type) => type !== undefined && NODE_TYPES.has(type);
/** The ids Stemma keeps as a file gives them; any other is replaced. */
export const ID_RE = { node: /^n(\d+)$/, handle: /^h(\d+)$/, path: /^p(\d+)$/, component: /^c(\d+)$/, anchor: /^a(\d+)$/ };
const ANCHOR_KNOWN = new Set(['name', 'x', 'y', 'identifier']);
export const TRANSFORM_KEYS = ['xScale', 'xyScale', 'yxScale', 'yScale', 'xOffset', 'yOffset'];
export const TRANSFORM_DEFAULTS = [1, 0, 0, 1, 0, 0];

/** How many .glif files readGlif has parsed in this realm: a compiled font's import parses none (test/fontImport.test.js). */
let glifsRead = 0;
export const glifReadCount = () => glifsRead;

/**
 * A glif's one element. A file with more than one glyph is refused, as reading one of them would draw another glyph in
 * this one's place, and a save would write that over the rest (#1093).
 * @param {string} text
 */
function glyphElement(text) {
  try { return parseXML(text, { only: true }); } catch (err) {
    if (!(/** @type {any} */ (err).second)) throw err;
    throw new Error('holds more than one glyph, where a glyph\'s file holds one. An older Stemma wrote such files when it saved in Safari. The drawings are still in them, so keep a copy of the project as it is', { cause: err });
  }
}

/**
 * Parse a .glif. Returns { name, unicodes, glyphFields, layer } where glyphFields
 * holds the glyph-level values found in this glif's lib (id, anatomy, ...).
 * A number that cannot be read (1e999, or no number at all) is never in the result: unreadable, there only
 * when there is one, lists each with what stands in its place, for the caller to report or refuse.
 */
export function readGlif(text, masterId) {
  glifsRead++;
  const root = glyphElement(text);
  if (root.name !== 'glyph') throw new Error(`glif: root is <${root.name}>, expected <glyph>`);
  const name = root.attrs.name;
  const advance = firstElement(root, 'advance');
  /** @type {Array<{ say: () => { what: string, at: string[], on?: 'point' | 'anchor' | 'component', id?: string }, value: string, was?: string, used?: number }>} say: called at the end, once every point has its id */
  const unreadable = [];
  /** @param {string | undefined} raw @param {number} used @param {typeof unreadable[number]['say']} say */
  const number = (raw, used, say) => {
    const v = numberOfText(raw);
    if (Number.isFinite(v)) return v;
    unreadable.push({ say, value: raw ?? 'missing', was: raw, used });
    return used;
  };
  const unicodes = elements(root, 'unicode').flatMap((u, i) => {
    const cp = hexCodePoint(u.attrs.hex);
    if (cp !== null) return [cp];
    unreadable.push({ say: () => ({ what: 'a code point', at: ['unicode', 'place', String(i + 1), 'hex'] }), value: u.attrs.hex ?? 'missing', was: u.attrs.hex });
    return [];
  });
  const libEl = firstElement(root, 'lib');
  const lib = libEl && elements(libEl)[0] ? soundLib(fromElement(elements(libEl)[0], { keepText: true }), (what, value, at, was) => unreadable.push({ say: () => ({ what, at }), value, was })) : {};

  const glyphFields = {};
  const extraLib = {};
  let nodeTypes = {};
  let treatmentStack = null;
  let componentValues = null;
  let componentBindings = null;
  /** @type {string[]} */
  let bakedHatch = [];
  const layerFields = {};
  for (const [k, v] of Object.entries(lib)) {
    if (k === LIB.anatomy) glyphFields.anatomy = mapAnatomy(v, codeName);
    // One of Glyphs' twelve colour labels; any other mark colour stays in the lib as it was.
    else if (k === 'public.markColor' && labelOfColor(v) != null) { glyphFields.label = labelOfColor(v); extraLib[k] = v; }
    else if (k in GLYPH_KEYS) glyphFields[GLYPH_KEYS[k]] = v;
    // A placement that is not well formed is kept as it was, as unknown lib data, and never drawn.
    else if (k === LIB.backgroundImage) { const bg = checkedPlacement(v); if (bg) layerFields.backgroundImage = bg; else extraLib[k] = v; }
    else if (k === LIB.idEpoch && isSavedEpoch(v)) layerFields.idEpoch = v;
    else if (k in LAYER_KEYS) layerFields[LAYER_KEYS[k]] = v;
    else if (k === LIB.componentValues) componentValues = v;
    else if (k === LIB.componentBindings) componentBindings = v;
    else if (k === LIB.nodeTypes) nodeTypes = v;
    // Anything but a list of ids is kept as it was, as unknown lib data.
    else if (k === LIB.bakedHatchPaths && Array.isArray(v) && v.every((id) => typeof id === 'string')) bakedHatch = v;
    else if (k === LIB.treatments) treatmentStack = v;
    else extraLib[k] = v;
  }

  const layer = { glyph: name, masterId, width: number(advance?.attrs.width ?? '0', 0, () => ({ what: 'the width', at: ['advance', 'width'] })), paths: [], seq: 0 };
  if (advance?.attrs.height != null) layer.height = number(advance.attrs.height, 0, () => ({ what: 'the height', at: ['advance', 'height'] }));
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
  let points = 0;
  const outline = firstElement(root, 'outline');
  for (const el of outline ? elements(outline) : []) {
    if (el.name === 'component') {
      const own = claim(el.attrs.identifier, 'component'), nth = (layer.components?.length ?? 0) + 1;
      const comp = {
        id: own,
        base: el.attrs.base,
        transform: TRANSFORM_KEYS.map((k, i) => (el.attrs[k] != null ? number(el.attrs[k], TRANSFORM_DEFAULTS[i], () => placeOf('component', el.attrs.base, comp.id, own, nth, k)) : TRANSFORM_DEFAULTS[i])),
      };
      if (!comp.id) pending.push([comp, 'c']);
      (layer.components ??= []).push(comp);
      continue;
    }
    if (el.name !== 'contour') { extra.outline.push(sourceOf(text, el)); continue; }
    const pts = elements(el, 'point');
    const path = { id: claim(el.attrs.identifier, 'path'), closed: !(pts[0]?.attrs.type === 'move'), points: [] };
    if (!path.id) pending.push([path, 'p']);
    // By the id in the file: one that merging overlaps gave (px1) is replaced below, and the mark must not go with it.
    if (bakedHatch.includes(el.attrs.identifier)) path.perMaster = 'bakedHatch';
    for (const pe of pts) {
      const type = pe.attrs.type;
      const isNode = NODE_TYPES.has(type);
      const kind = isNode ? 'node' : 'handle';
      const own = claim(pe.attrs.identifier, kind), nth = ++points;
      const p = { id: own, x: number(pe.attrs.x, 0, () => placeOf('point', p.id, p.id, own, nth, 'x')), y: number(pe.attrs.y, 0, () => placeOf('point', p.id, p.id, own, nth, 'y')), kind };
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
    const own = claim(el.attrs.identifier, 'anchor'), nth = (layer.anchors?.length ?? 0) + 1;
    const a = { id: own, name: el.attrs.name ?? '', x: number(el.attrs.x ?? '0', 0, () => placeOf('anchor', a.name || a.id, a.id, own, nth, 'x')), y: number(el.attrs.y ?? '0', 0, () => placeOf('anchor', a.name || a.id, a.id, own, nth, 'y')) };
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
  return { name, unicodes, glyphFields, layer, assignedIds: pending.length, ...(unreadable.length ? { unreadable: unreadable.map(({ say, value, was, used }) => { const { what, at, on, id } = say(); return { what, value, used, at, was, on, id }; }) } : {}) };
}

/**
 * What a bad attribute of an element is, and where: by the id the file gives the element, otherwise by its place among
 * its kind in the file. @param {'point' | 'anchor' | 'component'} kind @param {string} called @param {string} id the one it has now
 * @param {string | null} own the one in the file, when it could be kept @param {number} nth @param {string} key
 */
const placeOf = (kind, called, id, own, nth, key) => ({ what: `the ${key} of ${kind} ${called}`, at: own ? [kind, 'id', own, key] : [kind, 'place', String(nth), key], on: kind, id });

/**
 * A glif's lib without what holds a number that cannot be read: a treatment on its own, any other entry whole.
 * @param {Record<string, any>} lib @param {(what: string, value: string, at: string[], was: string) => void} leftOut
 */
function soundLib(lib, leftOut) {
  const stack = lib[LIB.treatments];
  if (Array.isArray(stack)) {
    const kept = Object.values(soundEntries({ ...stack }, (i, value, was) => leftOut(`treatment ${stack[Number(i)]?.id ?? Number(i) + 1}`, value, ['lib', LIB.treatments, ...(typeof stack[Number(i)]?.id === 'string' && stack.filter((t) => t?.id === stack[Number(i)].id).length === 1 ? ['id', stack[Number(i)].id] : ['place', String(Number(i) + 1)])], was)));
    if (kept.length < stack.length) lib = { ...lib, [LIB.treatments]: kept };
  }
  return soundEntries(lib, (key, value, was) => leftOut(`the lib entry ${key}`, value, ['lib', key], was));
}

/**
 * What readGlif makes of a glif that holds only an advance, code points and contours with no ids,
 * as a compiled font's import writes them (fontFile.js), built from the outline without the text:
 * points get ids in document order after their contour's, each number as the file would hold it.
 * @param {string} name @param {number[]} unicodes @param {number} width
 * @param {Array<Array<{ x: number, y: number, type?: string }>>} contours
 */
export function glifOfOutline(name, unicodes, width, contours) {
  let max = 0;
  const asWritten = (/** @type {number} */ v) => Number(formatNumber(v));
  const paths = [];
  for (const c of contours) {
    const path = { id: `p${++max}`, closed: !(c[0]?.type === 'move'), points: [] };
    for (const pt of c) {
      const isNode = NODE_TYPES.has(pt.type);
      const p = { id: `${isNode ? 'n' : 'h'}${++max}`, x: asWritten(pt.x), y: asWritten(pt.y), kind: isNode ? 'node' : 'handle' };
      if (isNode) {
        p.nodeType = 'corner';
        if (pt.type === 'qcurve') p.ufoType = 'qcurve';
      }
      path.points.push(p);
    }
    rotateToNode(path);
    paths.push(path);
  }
  return { name, unicodes: [...unicodes], glyphFields: {}, layer: { glyph: name, masterId: null, width: asWritten(width), paths, seq: max }, assignedIds: max };
}

/**
 * The master whose glif carries a glyph's fields: the default master's, or, for a glyph the default
 * master lacks, the first master in font order that has it. The UFO reader takes them from the glif that holds the id, which is
 * this one unless another program changed the default or the order since.
 * @param {{ layers: Record<string, unknown> }} glyph @param {string} defaultId @param {string[]} masterIds
 */
export function glyphSourceMaster(glyph, defaultId, masterIds) {
  return glyph.layers[defaultId] ? defaultId : masterIds.find((id) => glyph.layers[id]);
}

/** Take the note and a label's mark colour off the layer of the glyph's source glif, since the glyph holds them. @param {any} layer @param {{ note?: boolean, color?: boolean }} [which] */
export function dropGlyphOwned(layer, { note = true, color = true } = {}) {
  const top = note && layer.ufoExtra?.top.filter((raw) => !isNote(raw));
  if (top && top.length !== layer.ufoExtra.top.length) {
    layer.ufoExtra = { ...layer.ufoExtra, top };
    if (!top.length && !layer.ufoExtra.outline.length) delete layer.ufoExtra;
  }
  if (color && layer.lib && labelOfColor(layer.lib['public.markColor']) != null) {
    const { 'public.markColor': _, ...rest } = layer.lib;
    if (Object.keys(rest).length) layer.lib = rest; else delete layer.lib;
  }
  return layer;
}
const isNote = (/** @type {string} */ raw) => /^<note[\s>/]/.test(raw);

/**
 * Write one layer as a .glif. Glyph-level fields go in when isDefault is true (the glyph's source glif, glyphSourceMaster).
 * The text of writeGlifBytes' bytes: both run emitGlif, so they write the same file.
 */
export function writeGlif(glyph, layer, { isDefault = true, codeNames = false } = {}) {
  const parts = [];
  emitGlif(glyph, layer, { isDefault, codeNames }, {
    text: (s) => parts.push(s),
    point: (x, y, type, smooth, name, id) => parts.push(`\t\t\t<point${attrString({ x: formatNumber(x), y: formatNumber(y), type, smooth, name, identifier: id })}/>\n`),
  });
  return parts.join('');
}

/**
 * writeGlif's file as UTF-8 bytes, written straight into a byte buffer: the points, which are almost all
 * of a compiled font's bytes, without a string or an attribute object each (docs/design/opening-compiled-fonts.md,
 * decision of 16 December 2026). A whole number below 2^31 in size is written digit by digit, and an id or
 * name of plain ASCII byte by byte; any other number goes through formatNumber and any other text through
 * escapeAttr, as writeGlif writes them. The bytes are a view into a shared block of memory: do not change them.
 * @param {any} glyph @param {any} layer @param {{ isDefault?: boolean, codeNames?: boolean }} [opts]
 * @returns {Uint8Array}
 */
export function writeGlifBytes(glyph, layer, { isDefault = true, codeNames = false } = {}) {
  at = 0;
  emitGlif(glyph, layer, { isDefault, codeNames }, BYTE_SINK);
  return keep(at);
}

/**
 * The one walk over a layer that both writers share. sink.text(s) takes text as it is; sink.point takes a
 * point's attributes, for a writer to format: x and y as numbers, then type, smooth, name and id, each
 * undefined when the point has none.
 * @param {any} glyph @param {any} layer @param {{ isDefault: boolean, codeNames: boolean }} opts
 * @param {{ text: (s: string) => void, point: (x: number, y: number, type: string | undefined, smooth: string | undefined, name: string | undefined, id: string | undefined) => void }} sink
 */
function emitGlif(glyph, layer, { isDefault, codeNames }, sink) {
  const toFile = codeNames ? (_scheme, name) => name : storedId;
  const line = (/** @type {string} */ s) => sink.text(s + '\n');
  line('<?xml version="1.0" encoding="UTF-8"?>');
  line(`<glyph${attrString({ name: glyph.name, format: '2' })}>`);
  line(`\t<advance${attrString({ width: formatNumber(layer.width ?? 0), height: layer.height != null ? formatNumber(layer.height) : undefined })}/>`);
  for (const u of glyph.unicodes ?? []) line(`\t<unicode hex="${u.toString(16).toUpperCase().padStart(4, '0')}"/>`);
  if (isDefault && glyph.note) line(`\t<note>${escapeText(glyph.note)}</note>`);
  for (const a of layer.anchors ?? []) {
    line(`\t<anchor${attrString({ x: formatNumber(a.x), y: formatNumber(a.y), name: a.name || undefined, ...(a.attrs ?? {}), identifier: a.id })}/>`);
  }
  // The source glif writes the glyph's note, never a copy left on its layer; any other layer writes its own.
  for (const raw of layer.ufoExtra?.top ?? []) if (!(isDefault && isNote(raw))) line('\t' + raw);

  const nodeTypes = {};
  const outlineExtra = layer.ufoExtra?.outline ?? [];
  const components = layer.components ?? [];
  if (layer.paths.length || components.length || outlineExtra.length) line('\t<outline>');
  for (const path of layer.paths) {
    line(`\t\t<contour${attrString({ identifier: path.id })}>`);
    const firstNode = path.points.findIndex((p) => p.kind === 'node');
    let handlesBefore = 0;
    for (let i = 0; i < path.points.length; i++) {
      const p = path.points[i];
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
      sink.point(p.x, p.y, type, smooth, p.name ?? undefined, p.id ?? undefined);
    }
    line('\t\t</contour>');
  }
  for (const c of components) {
    const attrs = { base: c.base };
    TRANSFORM_KEYS.forEach((k, i) => { if (c.transform[i] !== TRANSFORM_DEFAULTS[i]) attrs[k] = formatNumber(c.transform[i]); });
    attrs.identifier = c.id;
    line(`\t\t<component${attrString(attrs)}/>`);
  }
  for (const r of outlineExtra) line('\t\t' + r);
  if (layer.paths.length || components.length || outlineExtra.length) line('\t</outline>');

  const lib = { ...(layer.lib ?? {}) };
  if (isDefault) {
    for (const [key, field] of Object.entries(GLYPH_KEYS)) if (glyph[field] !== undefined && glyph[field] !== null) lib[key] = key === LIB.anatomy ? mapAnatomy(glyph[field], toFile) : glyph[field];
    if (glyph.label != null) lib['public.markColor'] = LABEL_COLORS[glyph.label];
    else if (labelOfColor(lib['public.markColor']) != null) delete lib['public.markColor']; // a cleared label
  }
  if (Object.keys(nodeTypes).length) lib[LIB.nodeTypes] = nodeTypes;
  const bakedHatch = layer.paths.filter((p) => p.perMaster === 'bakedHatch').map((p) => p.id).sort();
  if (bakedHatch.length) lib[LIB.bakedHatchPaths] = bakedHatch;
  if (layer.treatments?.length) lib[LIB.treatments] = mapTreatments(layer.treatments, toFile);
  for (const [key, field] of Object.entries(LAYER_KEYS)) if (layer[field] != null) lib[key] = layer[field];
  const mark = savedEpoch(layer.idEpoch);
  if (mark) lib[LIB.idEpoch] = mark;
  const values = Object.fromEntries(components.filter((c) => c.values && Object.keys(c.values).length).map((c) => [c.id, c.values]));
  if (Object.keys(values).length) lib[LIB.componentValues] = values;
  const binds = Object.fromEntries(components.filter((c) => c.bind).map((c) => [c.id, c.bind]));
  if (Object.keys(binds).length) lib[LIB.componentBindings] = binds;
  if (Object.keys(lib).length) for (const l of ['\t<lib>', ...toPlistLines(sortKeys(lib), 2), '\t</lib>']) line(l);
  line('</glyph>');
}

// ---------------------------------------------------------------- the byte writer's buffers

const utf8 = new TextEncoder();
/** The file being written, from 0 to `at`; it grows as a file needs. */
let buf = new Uint8Array(1 << 16);
let at = 0;
/** Finished files are copied into blocks of SLAB bytes, so many files make few allocations. */
const SLAB = 1 << 24;
let slab = new Uint8Array(0);
let slabAt = 0;
/** Text already turned into bytes: the fixed pieces of the format. @type {Map<string, Uint8Array>} */
const literals = new Map();

function room(n) {
  if (at + n <= buf.length) return;
  const b = new Uint8Array(Math.max(buf.length * 2, at + n));
  b.set(buf.subarray(0, at));
  buf = b;
}
function literal(s) {
  let b = literals.get(s);
  if (!b) { b = utf8.encode(s); if (literals.size < 256) literals.set(s, b); }
  room(b.length);
  buf.set(b, at);
  at += b.length;
}
function anyText(s) {
  room(s.length * 3);
  at += utf8.encodeInto(s, buf.subarray(at)).written;
}
/** An attribute value: plain ASCII byte by byte, anything escapeAttr changes or past ASCII through it. */
function attrValue(s) {
  room(s.length);
  const start = at;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c > 126 || c < 32 || c === 34 || c === 38 || c === 60 || c === 62) { at = start; anyText(escapeAttr(s)); return; }
    buf[at++] = c;
  }
}
/** A number as formatNumber writes it: whole numbers below 2^31 in size digit by digit, the rest through it. */
function number(v) {
  if (!Number.isInteger(v) || v <= -2147483648 || v >= 2147483648) { anyText(formatNumber(v)); return; }
  room(11);
  if (v < 0) { buf[at++] = 45; v = -v; }
  if (v === 0) { buf[at++] = 48; return; } // -0 too: formatNumber writes it as 0
  let s = at;
  while (v > 0) { buf[at++] = 48 + (v % 10); v = (v / 10) | 0; }
  for (let e = at - 1; s < e; s++, e--) { const t = buf[s]; buf[s] = buf[e]; buf[e] = t; }
}
/** Copy the file just written into the current block and return a view of it. @param {number} n */
function keep(n) {
  if (slabAt + n > slab.length) { slab = new Uint8Array(Math.max(SLAB, n)); slabAt = 0; }
  slab.set(buf.subarray(0, n), slabAt);
  const out = slab.subarray(slabAt, slabAt + n);
  slabAt += n;
  return out;
}

const BYTE_SINK = {
  text: anyText,
  point(x, y, type, smooth, name, id) {
    literal('\t\t\t<point x="'); number(x); literal('" y="'); number(y); literal('"');
    if (type !== undefined) { literal(' type="'); literal(type); literal('"'); }
    if (smooth !== undefined) literal(' smooth="yes"');
    if (name !== undefined && name !== null) { literal(' name="'); attrValue(String(name)); literal('"'); }
    if (id !== undefined && id !== null) { literal(' identifier="'); attrValue(String(id)); literal('"'); }
    literal('/>\n');
  },
};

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
