// Variable scalars in features.fea (`(wght=200:10 wght=900:20)`), as fontTools feaLib 4.69.1 builds
// them (feaLib/variableScalar.py and builder.py makeVariablePos, read 13 December 2026):
//
//   a location names user coordinates; an axis it leaves out sits at its default
//   the values make a variation model of their own (axis ranges -1..1, no extrapolation)
//   a scalar whose values are all the same is a plain number; otherwise the default value goes in
//   the value record or anchor and the deltas go in the GDEF item variation store, reached by a
//   VariationIndex device; a scalar with no value at the default location is an error
//
// feaLib normalises through fvar and avar; Stemma normalises design coordinates (each user value
// through the axis map), which is the same mapping avar holds.
//
//   variableScalars(axes)            -> { resolve(scalar), items: [{ supports, deltas, device }] }
//   staticScalars(axes, userLocation) -> { resolve(scalar) }: the value at one instance, rounded
//
// axes: the design axes (formats/designspace.js designAxes) the font varies along. A scalar entry
// on an axis outside them (a discrete axis) counts when it names that axis's default and is left
// out otherwise. Static fonts are Stemma's own extension: feaLib refuses variable scalars without
// fvar, so fontmake cannot build static instances of such a font.

import { VariationModel, normalizeValue } from '../core/variation.js';
import { mapToDesign } from '../formats/designspace.js';
import { FeaError } from '../formats/fea.js';

/** @typedef {{ type: 'scalar', values: { location: Record<string, number>, value: number }[], loc: any }} Scalar */
/** @typedef {{ tag: string, min: number, max: number, default: number, inner?: string, discrete?: boolean }} ScalarAxis */

/** Python's round(): halves to even, as fontTools rounds the deltas (getDeltasAndSupports(round=round)). */
const roundHalfEven = (v) => { const f = Math.floor(v), d = v - f; return d > 0.5 || (d === 0.5 && f % 2 !== 0) ? f + 1 : f; };
const otRound = (v) => Math.floor(v + 0.5);

/**
 * The scalar's entries as normalised design locations, in its order, with the default location's value.
 * @param {Scalar} scalar @param {ScalarAxis[]} axes @param {ScalarAxis[]} others the axes outside the font's variation
 */
function entries(scalar, axes, others) {
  const out = [];
  for (const { location, value } of scalar.values) {
    let elsewhere = false;
    for (const tag of Object.keys(location)) {
      const o = others.find((a) => a.tag === tag);
      if (o) { if (location[tag] !== Number(mapUser(o, o.default))) elsewhere = true; continue; }
      if (!axes.some((a) => a.tag === tag)) throw new FeaError(`Unknown axis ${tag} in a variable value; the font's axes are ${axes.map((a) => a.tag).join(', ')}`, scalar.loc);
    }
    if (elsewhere) continue;
    const norm = {};
    let isDefault = true;
    for (const a of axes) {
      const design = tagIn(location, a.tag) ? mapToDesign(a, location[a.tag]) : a.default;
      const n = normalizeValue(design, [a.min, a.default, a.max]);
      if (n) { norm[a.tag] = n; isDefault = false; }
    }
    out.push({ norm, value, isDefault });
  }
  return out;
}

const tagIn = (loc, tag) => Object.prototype.hasOwnProperty.call(loc, tag);
/** The user value of a design value, for an axis outside the variation (its default). */
const mapUser = (a, v) => { const m = [...(a.inner ?? '').matchAll(/<map\s+input="([^"]+)"\s+output="([^"]+)"/g)].find((x) => Number(x[2]) === v); return m ? Number(m[1]) : v; };

function split(axes) {
  return { inside: axes.filter((a) => !a.discrete), outside: axes.filter((a) => a.discrete) };
}

/**
 * Scalars of a variable font: each varying one becomes an item for the GDEF store.
 * @param {ScalarAxis[]} axes
 */
export function variableScalars(axes) {
  const { inside, outside } = split(axes);
  /** @type {{ supports: Record<string, [number, number, number]>[], deltas: number[], device: { outer: number, inner: number } }[]} */
  const items = [];
  const keys = new Map();
  /** @param {Scalar} scalar */
  const resolve = (scalar) => {
    const list = entries(scalar, inside, outside);
    const def = list.find((e) => e.isDefault);
    if (!def) throw new FeaError('A variable value needs a value at the default location of every axis', scalar.loc);
    if (new Set(list.map((e) => e.value)).size < 2) return def.value;
    let model;
    try { model = new VariationModel(list.map((e) => e.norm), { axisOrder: inside.map((a) => a.tag) }); } catch (err) {
      throw new FeaError(`A variable value names one location twice, or two user locations the axis map sends to one design location (${/** @type {Error} */ (err).message})`, scalar.loc);
    }
    const deltas = model.getDeltas(list.map((e) => e.value), { round: roundHalfEven });
    const key = JSON.stringify([model.supports, deltas]);
    let item = keys.get(key);
    if (!item) { item = { supports: model.supports, deltas, device: { outer: 0, inner: 0 } }; keys.set(key, item); items.push(item); }
    return { value: def.value, device: item.device, key };
  };
  return { resolve, items };
}

/**
 * Scalars of a static font at one instance: the value there, interpolated and rounded.
 * @param {ScalarAxis[]} axes @param {Record<string, number>} userLocation
 */
export function staticScalars(axes, userLocation) {
  const { inside, outside } = split(axes);
  const at = Object.fromEntries(inside.map((a) => [a.tag, normalizeValue(mapToDesign(a, userLocation[a.tag] ?? mapUser(a, a.default)), [a.min, a.default, a.max])]).filter(([, v]) => v));
  /** @param {Scalar} scalar */
  const resolve = (scalar) => {
    const list = entries(scalar, inside, outside);
    if (!list.length) throw new FeaError('A variable value has no value for this font', scalar.loc);
    const exact = list.find((e) => JSON.stringify(Object.entries(e.norm).sort()) === JSON.stringify(Object.entries(at).sort()));
    if (exact) return exact.value;
    if (new Set(list.map((e) => e.value)).size < 2) return list[0].value;
    let model;
    try { model = new VariationModel(list.map((e) => e.norm), { axisOrder: inside.map((a) => a.tag) }); } catch (err) {
      throw new FeaError(`A variable value cannot be interpolated: it names one location twice, or two user locations the axis map sends to one design location (${/** @type {Error} */ (err).message})`, scalar.loc);
    }
    return otRound(model.interpolateFromMasters(at, list.map((e) => e.value)));
  };
  return { resolve };
}
