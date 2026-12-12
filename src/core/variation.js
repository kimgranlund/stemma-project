// Interpolation between masters at normalised locations: a port of fontTools'
// varLib.models (fontTools 4.69.1, MIT License, checked 11 December 2026):
// supportScalar, VariationModel (sorting, supports, delta weights) and
// interpolateFromMasters. glyphsLib 6.17.2 draws smart components with this
// model (builder/smart_components.py), so Stemma uses the same one to draw them
// live and to match glyphsLib's outlines.
//
// A location is { axis: value } with values normalised to -1..1 (0 = default);
// the default master is the location {}.
//
// fontTools' licence, which covers this port:
//
// MIT License
//
// Copyright (c) 2017 Just van Rossum
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

/** The weight of a master with `support` ({ axis: [lower, peak, upper] }) at `location`. */
export function supportScalar(location, support, { ot = true, extrapolate = false, axisRanges = null } = {}) {
  let scalar = 1;
  for (const [axis, [lower, peak, upper]] of Object.entries(support)) {
    let v;
    if (ot) {
      if (peak === 0) continue;
      if (lower > peak || peak > upper) continue;
      if (lower < 0 && upper > 0) continue;
      v = location[axis] ?? 0;
    } else v = location[axis];
    if (v === peak) continue;
    if (extrapolate) {
      const [axisMin, axisMax] = axisRanges[axis];
      if (v < axisMin && lower <= axisMin) {
        if (peak <= axisMin && peak < upper) { scalar *= (v - upper) / (peak - upper); continue; }
        if (axisMin < peak) { scalar *= (v - lower) / (peak - lower); continue; }
      } else if (axisMax < v && axisMax <= upper) {
        if (axisMax <= peak && lower < peak) { scalar *= (v - lower) / (peak - lower); continue; }
        if (peak < axisMax) { scalar *= (v - upper) / (peak - upper); continue; }
      }
    }
    if (v <= lower || upper <= v) return 0;
    scalar *= v < peak ? (v - lower) / (peak - lower) : (v - upper) / (peak - upper);
  }
  return scalar;
}

const strip = (loc) => Object.fromEntries(Object.entries(loc).filter(([, v]) => v !== 0));
const keyOf = (loc) => JSON.stringify(Object.entries(loc).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const cmp = (a, b) => {
  if (Array.isArray(a)) { for (let i = 0; i < Math.min(a.length, b.length); i++) { const c = cmp(a[i], b[i]); if (c) return c; } return a.length - b.length; }
  return a < b ? -1 : a > b ? 1 : 0;
};

export class VariationModel {
  /** locations: one per master, in the caller's order. */
  constructor(locations, { axisOrder = [], extrapolate = false, axisRanges = null } = {}) {
    locations = locations.map(strip);
    if (new Set(locations.map(keyOf)).size !== locations.length) throw new Error('VariationModel: locations must be unique');
    this.axisOrder = axisOrder;
    this.extrapolate = extrapolate;
    if (!axisRanges) {
      const axes = new Set(locations.flatMap((l) => Object.keys(l)));
      axisRanges = {};
      for (const axis of axes) {
        if (!extrapolate) { axisRanges[axis] = [-1, 1]; continue; }
        const vals = locations.map((l) => l[axis] ?? 0);
        axisRanges[axis] = [Math.min(...vals), Math.max(...vals)];
      }
    }
    this.axisRanges = axisRanges;
    const key = sortKey(locations, axisOrder);
    this.locations = locations.map((l, i) => [key(l), i, l]).sort((a, b) => cmp(a[0], b[0]) || a[1] - b[1]).map(([, , l]) => l);
    const keys = this.locations.map(keyOf);
    this.mapping = locations.map((l) => keys.indexOf(keyOf(l)));
    this.reverseMapping = this.locations.map((l) => locations.findIndex((x) => keyOf(x) === keyOf(l)));
    this.#computeSupports();
  }

  #computeSupports() {
    const regions = this.locations.map((loc) => Object.fromEntries(Object.entries(loc).map(([axis, v]) => [axis, v > 0 ? [0, v, this.axisRanges[axis][1]] : [this.axisRanges[axis][0], v, 0]])));
    this.supports = [];
    regions.forEach((region, i) => {
      const axes = Object.keys(region).sort().join('\u0000');
      for (const prev of regions.slice(0, i)) {
        if (Object.keys(prev).sort().join('\u0000') !== axes) continue;
        let relevant = true;
        for (const [axis, [lower, peak, upper]] of Object.entries(region)) {
          const p = prev[axis][1];
          if (!(p === peak || (lower < p && p < upper))) { relevant = false; break; }
        }
        if (!relevant) continue;
        let best = {};
        let bestRatio = -1;
        for (const axis of Object.keys(prev)) {
          const val = prev[axis][1];
          const [lower, locV, upper] = region[axis];
          let newLower = lower, newUpper = upper, ratio;
          if (val < locV) { newLower = val; ratio = (val - locV) / (lower - locV); }
          else if (locV < val) { newUpper = val; ratio = (val - locV) / (upper - locV); }
          else continue;
          if (ratio > bestRatio) { best = {}; bestRatio = ratio; }
          if (ratio === bestRatio) best[axis] = [newLower, locV, newUpper];
        }
        Object.assign(region, best);
      }
      this.supports.push(region);
    });
    this.deltaWeights = this.locations.map((loc, i) => {
      const w = new Map();
      this.supports.slice(0, i).forEach((support, j) => { const s = supportScalar(loc, support); if (s) w.set(j, s); });
      return w;
    });
  }

  /** Deltas, in the model's order, from master values (numbers, or arrays of numbers of one length) in the caller's order. */
  getDeltas(masterValues, { round = null } = {}) {
    // With round, each delta is rounded before later ones are computed from it (fontTools getDeltas(round=...)),
    // so rounded deltas add up to the rounded master values exactly.
    const out = [];
    this.deltaWeights.forEach((weights, i) => {
      let delta = masterValues[this.reverseMapping[i]];
      for (const [j, w] of weights) delta = sub(delta, w === 1 ? out[j] : scale(out[j], w));
      out.push(round ? round(delta) : delta);
    });
    return out;
  }

  /** One weight per master, in the caller's order, at a normalised location: the value there is sum(weight * master). */
  weights(location) {
    const scalars = this.getScalars(location);
    const n = this.locations.length;
    const combos = [];
    const out = new Array(n).fill(0);
    this.deltaWeights.forEach((weights, k) => {
      // delta_k as a combination of masters: master[reverseMapping[k]] - sum_j w_kj delta_j.
      const d = new Array(n).fill(0);
      d[this.reverseMapping[k]] = 1;
      for (const [j, w] of weights) for (let m = 0; m < n; m++) d[m] -= w * combos[j][m];
      combos.push(d);
      for (let m = 0; m < n; m++) out[m] += scalars[k] * d[m];
    });
    return out;
  }

  getScalars(location) {
    return this.supports.map((s) => supportScalar(location, s, { extrapolate: this.extrapolate, axisRanges: this.axisRanges }));
  }

  /** The value at a normalised location, from master values in the caller's order. */
  interpolateFromMasters(location, masterValues) {
    const deltas = this.getDeltas(masterValues);
    const scalars = this.getScalars(location);
    let v = null;
    deltas.forEach((d, i) => { if (!scalars[i]) return; const t = scale(d, scalars[i]); v = v === null ? t : add(v, t); });
    return v ?? scale(deltas[0], 0);
  }
}

function sortKey(locations, axisOrder) {
  if (!locations.some((l) => Object.keys(l).length === 0)) throw new Error('VariationModel: base master not found');
  const axisPoints = /** @type {Record<string, any>} */ ({});
  for (const loc of locations) {
    const ks = Object.keys(loc);
    if (ks.length !== 1) continue;
    (axisPoints[ks[0]] ??= new Set([0])).add(loc[ks[0]]);
  }
  const sign = (v) => (v < 0 ? -1 : v > 0 ? 1 : 0);
  return (loc) => {
    const ks = Object.keys(loc);
    const onPoint = ks.filter((a) => axisPoints[a]?.has(loc[a]));
    const ordered = [...axisOrder.filter((a) => a in loc), ...ks.sort().filter((a) => !axisOrder.includes(a))];
    return [ks.length, -onPoint.length, ordered.map((a) => (axisOrder.includes(a) ? axisOrder.indexOf(a) : 0x10000)), ordered, ordered.map((a) => sign(loc[a])), ordered.map((a) => Math.abs(loc[a]))];
  };
}

const scale = (v, k) => (Array.isArray(v) ? v.map((x) => x * k) : v * k);
const add = (a, b) => (Array.isArray(a) ? a.map((x, i) => x + b[i]) : a + b);
const sub = (a, b) => (Array.isArray(a) ? a.map((x, i) => x - b[i]) : a - b);

/** fontTools' normalizeValue: v in (lower, default, upper) -> -1..1, unclamped when extrapolate is true. */
export function normalizeValue(v, [lower, def, upper], extrapolate = false) {
  if (!extrapolate) v = Math.max(Math.min(v, upper), lower);
  if (v === def || lower === upper) return 0;
  if ((v < def && lower !== def) || (v > def && upper === def)) return (v - def) / (def - lower);
  return (v - def) / (upper - def);
}

/** A design-space location normalised to -1..0..1 per axis, clamped (fontTools normalizeLocation, no avar). axes: [{ tag, min, default, max }]. */
function normalizeLocation(loc, axes) {
  return Object.fromEntries(axes.map((a) => [a.tag, normalizeValue(loc[a.tag] ?? a.default, [a.min, a.default, a.max])]));
}

/**
 * The model fontmake builds instances and variable fonts with: masters at `locations` (design coordinates keyed
 * by axis tag) on `axes` ([{ tag, min, default, max }]). As fontTools does without extrapolation, regions reach
 * the furthest master on each axis, not the axis end.
 *   supports              one region per master, in the model's order; the first (the base master) is empty
 *   deltas(values, round) one delta per support, for gvar and item variation stores
 *   weights(designLoc)    one weight per master, in the order given, summing to 1
 */
export function designModel(locations, axes) {
  const norm = locations.map((l) => strip(normalizeLocation(l, axes)));
  const axisRanges = /** @type {Record<string, any>} */ ({});
  for (const l of norm) for (const [k, v] of Object.entries(l)) axisRanges[k] = [Math.min(v, axisRanges[k]?.[0] ?? v), Math.max(v, axisRanges[k]?.[1] ?? v)];
  let model;
  try { model = new VariationModel(norm, { axisOrder: axes.map((a) => a.tag), axisRanges }); } catch (err) {
    if (/unique/.test(err.message)) throw new Error('Two masters sit at the same location.');
    if (/base master/.test(err.message)) throw new Error('No master at the default location of every axis (the base master).');
    throw err;
  }
  return {
    supports: model.supports,
    deltas: (values, round = null) => model.getDeltas(values, { round }),
    weights: (designLoc) => model.weights(normalizeLocation(designLoc, axes)),
  };
}
