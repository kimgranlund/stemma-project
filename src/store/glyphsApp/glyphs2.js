// A Glyphs 2 file (format "version 1" in the Glyphs SDK: no .formatVersion key),
// parsed, -> the Glyphs 3 shape that readGlyphs.js reads. One mapping to UFO stays
// (readGlyphs.js); this only renames and reshapes.
//
// Sources, checked on 11 December 2026:
//   GlyphsSDK, GlyphsFileFormat/GlyphsFileFormatv2.md (branch Glyphs3): the keys below.
//   glyphsLib 6.17.2 (Apache 2.0), how it reads them:
//     classes.py GSNode.read         node strings "X Y TYPE [SMOOTH] [{userData}]"
//     classes.py GSFontMaster.name   "Master Name" parameter, then name, then width weight custom (+ Italic)
//     classes.py smartComponentPoleMapping   layer userData.PartSelection in Glyphs 2
//     builder/axes.py                "Axes" parameter, else Weight/Width/Custom; design
//                                    values in weightValue, widthValue, customValue, customValue1..3 by index
//   Glyphs 2 kerning groups: leftKerningGroup is the glyph's left side (Glyphs 3 kernLeft,
//   UFO public.kern2), rightKerningGroup its right side (kernRight, public.kern1).

import { parseOpenStep } from './openstep.js';
import { UnreadNumber } from '../../formats/plist.js';
import { hexCodePoint } from '../unreadable.js';
import { inGlyph } from '../fileFaults.js';

const AXIS_KEYS = ['weightValue', 'widthValue', 'customValue', 'customValue1', 'customValue2', 'customValue3'];
// An instance's design location in a Glyphs 2 file (glyphsLib classes.py GSInstance, 6.17.2, read 12 December 2026).
const INSTANCE_AXIS_KEYS = ['interpolationWeight', 'interpolationWidth', 'interpolationCustom', 'interpolationCustom1', 'interpolationCustom2', 'interpolationCustom3'];
// def: the design value a master without the field has; user: glyphsLib's default_user_loc (builder/axes.py, 6.17.2, read 12 December 2026).
const DEFAULT_AXES = [{ name: 'Weight', tag: 'wght', def: 100, user: 400 }, { name: 'Width', tag: 'wdth', def: 100, user: 100 }, { name: 'Custom', tag: 'XXXX', def: 0, user: 0 }];
const MASTER_USED = new Set(['id', 'name', 'weight', 'width', 'custom', 'italicAngle', 'ascender', 'capHeight', 'xHeight', 'descender', 'customParameters', 'iconName', 'visible', ...AXIS_KEYS]);
const NODE_TYPES = { LINE: 'l', CURVE: 'c', QCURVE: 'q', OFFCURVE: 'o' };
/** On an axis of a Glyphs 2 file: the fields of a master and of an instance that hold its value, and what a missing one is when it is not as in Glyphs 3. */
export const AXIS_FIELDS = Symbol('axis fields');
/** Glyphs 2 font key, Glyphs 3 property key, and whether the value is localised. @type {Array<[string, string, boolean]>} */
const PROPERTIES = [['copyright', 'copyrights', true], ['designer', 'designers', true], ['designerURL', 'designerURL', false], ['manufacturer', 'manufacturers', true], ['manufacturerURL', 'manufacturerURL', false]];

/** A .glyphs number field, or fallback when it is missing or empty. */
export const numberOr = (v, fallback = 0) => (v === undefined || v === null || v === '' ? fallback : Number(v));
/** numberOr for a number that only soundEntries reads next: one that cannot be read comes with its text. @param {any} v @param {number} [fallback] @returns {any} */
export const numberOrText = (v, fallback = 0) => {
  const n = v instanceof UnreadNumber ? v : numberOr(v, fallback);
  return typeof n === 'number' && !Number.isFinite(n) ? new UnreadNumber(typeof v !== 'object' ? String(v) : Array.isArray(v) ? 'a list' : 'a dictionary', 'real', String(n)) : n;
};
const param = (list, name) => (list ?? []).find((p) => p.name === name && String(p.disabled) !== '1')?.value;
const withoutParams = (list, names) => { const out = (list ?? []).filter((p) => !names.includes(p.name)); return out.length ? out : undefined; };

/** "{1, 2.5}" or "{1, 0, 0, 1, 10, 20}" -> numbers. */
function legacyTuple(s) {
  return String(s ?? '').replace(/[{}\s]/g, '').split(',').filter((x) => x !== '').map(Number);
}

/** "100 200 CURVE SMOOTH {name = x;}" -> [100, 200, 'cs', { name: 'x' }] (the Glyphs 3 node). A coordinate that is no number is NaN, which the .glif reader replaces and says. */
export function legacyNode(s) {
  const m = /^\s*(\S+) (\S+) (LINE|CURVE|QCURVE|OFFCURVE)( SMOOTH)?(?: (\{.*\}))?\s*$/s.exec(String(s));
  if (!m) throw new Error(`.glyphs: cannot read the node "${s}"`);
  const t = NODE_TYPES[m[3]] + (m[4] ? 's' : '');
  const out = [Number(m[1]), Number(m[2]), t];
  if (m[5]) out.push(parseOpenStep(m[5]));
  return out;
}

/** glyphsLib's GSFontMaster._joinName. */
function joinName(m) {
  const names = [m.width ?? 'Regular', m.weight ?? 'Regular', m.custom ?? ''].filter(Boolean);
  while (names.length > 1 && names.includes('Regular')) names.splice(names.indexOf('Regular'), 1);
  if (numberOr(m.italicAngle)) {
    if (names.length === 1 && names[0] === 'Regular') return 'Italic';
    if (!/Italic|Oblique/.test(m.custom ?? '')) names.push('Italic');
  }
  return names.join(' ');
}

/** Is this parsed file a Glyphs 2 file? Glyphs 3 files say .formatVersion = 3. */
export function isGlyphs2(doc) {
  return doc && typeof doc === 'object' && doc['.formatVersion'] === undefined;
}

/** Parsed Glyphs 2 data -> Glyphs 3-shaped data. */
export function upgradeGlyphs2(src) {
  const masters2 = src.fontMaster ?? [];
  const axesParam = param(src.customParameters, 'Axes');
  let axes;
  if (Array.isArray(axesParam)) {
    axes = axesParam.map((a, i) => ({ name: a.Name ?? `Axis ${i + 1}`, tag: a.Tag ?? (i === 0 ? 'XXXX' : `XXX${i}`), def: i < 2 ? 100 : 0, index: i, hidden: String(a.Hidden) === '1' }));
  } else {
    // glyphsLib's defaults, dropped here only when no master can use them: every master at the
    // missing-field value, which is also the axis's default user location. Whether a weight axis at 400
    // does anything depends on the instances, so designspaceAxes (axes.js) decides that, from `implicit`.
    axes = DEFAULT_AXES.map((a, i) => ({ ...a, index: i, implicit: a.user })).filter((a) => {
      const vals = masters2.map((m) => numberOr(m[AXIS_KEYS[a.index]], a.def));
      return Math.min(...vals) !== Math.max(...vals) || vals[0] !== a.def || vals[0] !== a.user;
    });
    if (!axes.length) axes = [{ ...DEFAULT_AXES[0], index: 0 }];
  }

  const metrics = [{ type: 'ascender' }, { type: 'cap height' }, { type: 'x-height' }, { type: 'baseline' }, { type: 'descender' }];
  const fontMaster = masters2.map((m) => {
    const extra = Object.fromEntries(Object.entries(m).filter(([k]) => !MASTER_USED.has(k)));
    return {
      ...extra,
      axesValues: axes.map((a) => numberOrText(m[AXIS_KEYS[a.index]], a.def)), // axisNumbers.js mends one that cannot be read, as below
      customParameters: withoutParams(m.customParameters, ['Master Name']),
      id: m.id,
      metricValues: [{ pos: numberOrText(m.ascender, 800) }, { pos: numberOrText(m.capHeight, 700) }, { pos: numberOrText(m.xHeight, 500) }, {}, { pos: numberOrText(m.descender, -200) }],
      name: param(m.customParameters, 'Master Name') || m.name || joinName(m),
    };
  });

  const properties = [];
  for (const [k, key, localised] of PROPERTIES) {
    if (src[k] == null || src[k] === '') continue;
    properties.push(localised ? { key, values: [{ language: 'dflt', value: src[k] }] } : { key, value: src[k] });
  }

  const out = {};
  for (const [k, v] of Object.entries(src)) {
    if (['fontMaster', 'glyphs', 'kerning', 'vertKerning', 'features', 'customParameters', ...PROPERTIES.map((p) => p[0])].includes(k)) continue;
    out[k] = v;
  }
  return {
    ...out,
    '.formatVersion': '3',
    '.upgradedFrom': '2',
    // implicit: not a Glyphs key; the axis came from no Axes parameter, so glyphsLib may drop it (axes.js); AXIS_FIELDS: what axisNumbers.js needs, under no key a file can have.
    axes: axes.map((a) => ({ name: a.name, tag: a.tag, ...(a.hidden ? { hidden: '1' } : {}), ...(a.implicit != null ? { implicit: a.implicit } : {}), [AXIS_FIELDS]: { ...(a.implicit != null ? { missing: a.def } : {}), master: AXIS_KEYS[a.index], instance: INSTANCE_AXIS_KEYS[a.index] } })),
    customParameters: withoutParams(src.customParameters, ['Axes']),
    features: src.features?.map(({ name, ...f }) => ({ ...f, tag: name })),
    fontMaster,
    glyphs: (src.glyphs ?? []).map((g) => inGlyph(g.glyphname, () => upgradeGlyph(g))),
    instances: src.instances?.map((inst) => ({ ...Object.fromEntries(Object.entries(inst).filter(([k]) => !INSTANCE_AXIS_KEYS.includes(k))), axesValues: axes.map((a) => numberOrText(inst[INSTANCE_AXIS_KEYS[a.index]], a.def)) })),
    kerningLTR: src.kerning,
    kerningVertical: src.vertKerning,
    metrics,
    properties: properties.length ? properties : undefined,
  };
}

function upgradeGlyph(g) {
  const { leftKerningGroup, rightKerningGroup, unicode, layers, ...rest } = g;
  const out = { ...rest };
  if (leftKerningGroup) out.kernLeft = leftKerningGroup;
  if (rightKerningGroup) out.kernRight = rightKerningGroup;
  if (unicode !== undefined && unicode !== '') out.unicode = String(unicode).split(',').map((h) => hexCodePoint(h) ?? new UnreadNumber(h)); // readGlyphs.js says which it leaves out
  out.layers = (layers ?? []).map(upgradeLayer);
  return out;
}

function upgradeLayer(l) {
  const { paths, components, anchors, userData, ...rest } = l;
  const out = { ...rest };
  const shapes = [
    ...(paths ?? []).map((p) => ({ closed: p.closed, nodes: (p.nodes ?? []).map(legacyNode) })),
    ...(components ?? []).map(({ name, transform, ...c }) => ({ ...c, ref: name, ...(transform ? { transform: legacyTuple(transform) } : {}) })),
  ];
  if (shapes.length) out.shapes = shapes;
  if (anchors?.length) out.anchors = anchors.map(({ position, ...a }) => ({ ...a, pos: legacyTuple(position) }));
  if (userData) {
    const { PartSelection, ...u } = userData;
    if (PartSelection) out.partSelection = PartSelection;
    if (Object.keys(u).length) out.userData = u;
  }
  return out;
}
