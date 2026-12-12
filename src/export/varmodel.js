// Where an instance sits between masters: a port of fontTools' VariationModel
// (fontTools/varLib/models.py, fontTools 4.69.1, MIT, read 11 December 2026),
// the model fontmake uses to build instances and variable fonts.
//
//   const axes = [{ tag, min, default, max }]          design coordinates
//   const model = variationModel(masterLocations, axes)  locations keyed by axis tag
//   model.weights({ wght: 115 })  -> one weight per master (in the order given), summing to 1
//   model.deltas(values, round)   -> one delta per support (model.supports), for gvar and item variation stores
//
// An instance value is then sum(weight[i] * masterValue[i]). Working in master
// weights rather than deltas lets a whole glyph be interpolated with one pass
// over its points.

/** A design-space location normalised to -1..0..1 per axis (fontTools normalizeValue, no avar). */
export function normalizeLocation(loc, axes) {
  const out = {};
  for (const a of axes) {
    let v = loc[a.tag] ?? a.default;
    v = Math.max(Math.min(v, a.max), a.min);
    if (v < a.default) out[a.tag] = a.default === a.min ? 0 : (v - a.default) / (a.default - a.min);
    else if (v > a.default) out[a.tag] = a.max === a.default ? 0 : (v - a.default) / (a.max - a.default);
    else out[a.tag] = 0;
  }
  return out;
}

export function supportScalar(location, support) {
  let scalar = 1;
  for (const [axis, [lower, peak, upper]] of Object.entries(support)) {
    if (peak === 0) continue;
    if (lower > peak || peak > upper) continue;
    if (lower < 0 && upper > 0) continue;
    const v = location[axis] ?? 0;
    if (v === peak) continue;
    if (v <= lower || upper <= v) { scalar = 0; break; }
    scalar *= v < peak ? (v - lower) / (peak - lower) : (v - upper) / (peak - upper);
  }
  return scalar;
}

const sign = (v) => (v < 0 ? -1 : v > 0 ? 1 : 0);
const sameLoc = (a, b) => { const ka = Object.keys(a), kb = Object.keys(b); return ka.length === kb.length && ka.every((k) => a[k] === b[k]); };

function cmpTuple(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (i >= a.length) return -1;
    if (i >= b.length) return 1;
    const x = a[i], y = b[i];
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return 0;
}

function sortKeyFunc(locations, axisOrder) {
  if (!locations.some((l) => Object.keys(l).length === 0)) throw new Error('No master at the default location of every axis (the base master).');
  const axisPoints = {};
  for (const loc of locations) {
    const keys = Object.keys(loc);
    if (keys.length !== 1) continue;
    const axis = keys[0];
    (axisPoints[axis] ??= new Set([0])).add(loc[axis]);
  }
  return (loc) => {
    const rank = Object.keys(loc).length;
    const onPoint = Object.entries(loc).filter(([axis, v]) => axisPoints[axis]?.has(v)).length;
    const ordered = axisOrder.filter((a) => a in loc);
    ordered.push(...Object.keys(loc).sort().filter((a) => !axisOrder.includes(a)));
    // Flattened into one tuple: the parts have fixed lengths for a given rank, which sorts first.
    return [rank, -onPoint, ...ordered.map((a) => (axisOrder.includes(a) ? axisOrder.indexOf(a) : 0x10000)), ...ordered.map((a) => a), ...ordered.map((a) => sign(loc[a])), ...ordered.map((a) => Math.abs(loc[a]))];
  };
}

/**
 * The model for masters at `locations` (design coordinates keyed by axis tag)
 * on `axes` ([{ tag, min, default, max }], design coordinates).
 */
export function variationModel(locations, axes) {
  const axisOrder = axes.map((a) => a.tag);
  const norm = locations.map((l) => {
    const n = normalizeLocation(l, axes);
    return Object.fromEntries(Object.entries(n).filter(([, v]) => v !== 0));
  });
  for (let i = 0; i < norm.length; i++) for (let j = 0; j < i; j++) if (sameLoc(norm[i], norm[j])) throw new Error('Two masters sit at the same location.');
  const key = sortKeyFunc(norm, axisOrder);
  const order = norm.map((l, i) => i).sort((i, j) => cmpTuple(key(norm[i]), key(norm[j])));
  const sorted = order.map((i) => norm[i]); // sorted[k] is master order[k]

  // _locationsToRegions
  const minV = {}, maxV = {};
  for (const l of sorted) for (const [k, v] of Object.entries(l)) { minV[k] = Math.min(v, minV[k] ?? v); maxV[k] = Math.max(v, maxV[k] ?? v); }
  const regions = sorted.map((loc) => Object.fromEntries(Object.entries(loc).map(([axis, v]) => [axis, v > 0 ? [0, v, maxV[axis]] : [minV[axis], v, 0]])));

  // _computeMasterSupports
  const supports = [];
  regions.forEach((region, i) => {
    const locAxes = Object.keys(region).sort().join(',');
    for (const prev of regions.slice(0, i)) {
      if (Object.keys(prev).sort().join(',') !== locAxes) continue;
      let relevant = true;
      for (const [axis, [lower, peak, upper]] of Object.entries(region)) {
        const p = prev[axis][1];
        if (!(p === peak || (lower < p && p < upper))) { relevant = false; break; }
      }
      if (!relevant) continue;
      let bestAxes = {}, bestRatio = -1;
      for (const axis of Object.keys(prev)) {
        const val = prev[axis][1];
        const [lower, locV, upper] = region[axis];
        let newLower = lower, newUpper = upper, ratio;
        if (val < locV) { newLower = val; ratio = (val - locV) / (lower - locV); }
        else if (locV < val) { newUpper = val; ratio = (val - locV) / (upper - locV); }
        else continue;
        if (ratio > bestRatio) { bestAxes = {}; bestRatio = ratio; }
        if (ratio === bestRatio) bestAxes[axis] = [newLower, locV, newUpper];
      }
      Object.assign(region, bestAxes);
    }
    supports.push(region);
  });

  // _computeDeltaWeights
  const deltaWeights = sorted.map((loc, i) => {
    const dw = new Map();
    supports.slice(0, i).forEach((s, j) => { const sc = supportScalar(loc, s); if (sc) dw.set(j, sc); });
    return dw;
  });

  return {
    /** The region of each master, in the model's own order; the first (the base master) is empty. */
    supports,
    /**
     * Deltas for one value per master (in the order the locations were given),
     * one per support, as fontTools getDeltas: each delta is rounded before the
     * later ones are computed from it, so rounded deltas add up to the rounded
     * master values exactly.
     */
    deltas(values, round = (v) => v) {
      const out = [];
      sorted.forEach((_, k) => {
        let d = values[order[k]];
        for (const [j, w] of deltaWeights[k]) d -= w === 1 ? out[j] : out[j] * w;
        out.push(round(d));
      });
      return out;
    },
    /** One weight per master, in the order the locations were given. */
    weights(designLoc) {
      const loc = normalizeLocation(designLoc, axes);
      const scalars = supports.map((s) => supportScalar(loc, s));
      // delta_k = master[order[k]] - sum_j w_kj delta_j; value = sum_k scalars_k delta_k.
      // Track each delta as a combination of masters.
      const deltas = [];
      const out = new Array(locations.length).fill(0);
      sorted.forEach((_, k) => {
        const d = new Array(locations.length).fill(0);
        d[order[k]] = 1;
        for (const [j, w] of deltaWeights[k]) for (let m = 0; m < d.length; m++) d[m] -= w * deltas[j][m];
        deltas.push(d);
        for (let m = 0; m < d.length; m++) out[m] += scalars[k] * d[m];
      });
      return out;
    },
  };
}
