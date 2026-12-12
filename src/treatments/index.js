// L2 treatments: named, parametric design moves on targets in an outline.
//
// A treatment is stored on a layer as data and re-applied whenever the
// outline changes (live, the default), like a Glyphs corner component:
//
//   layer.treatments = [{ id: 't1', type: 'inkTrap', target: { node: 'n18' }, params: { depth: '0.5stem' } }]
//
// A target is a node id, or a junction id ('nx7x22'): the corner where two
// overlapping outlines cross, which exists only on the ink outline (the union
// of the layer's paths). Junction targets make the live outline overlap-free.
// A serif's target is an ending: { ending: 's3' }, the flat segment at the end
// of a stroke (src/treatments/serif.js).
//
// params holds only what the request set. The rest comes from the font's
// defaults (settings.font.treatments.inkTrap), then the vocabulary's, so a
// change to the font default moves every trap that did not override it.
//
//   liveLayer(layer, env)      the outline with every treatment applied, cached per layer
//   bakeLayer(layer, env, ids) the same, as ordinary nodes, with those treatments removed
//   treatmentEnv(font, master) the env for a font and master

import { inkOutline } from '../pathops/index.js';
import { clone, settingsOf, masterById } from '../core/model.js';
import { vocab } from '../vocab/index.js';
import { inkTrap } from './inkTrap.js';
import { serif } from './serif.js';

export const treatments = { inkTrap, serif };

export function getTreatment(type) {
  const t = treatments[type];
  if (!t) throw new Error(`No treatment ${type}. Treatments built so far: ${Object.keys(treatments).join(', ')}`);
  return t;
}

/** Defaults for a treatment: the vocabulary's, then the font's. */
export function treatmentDefaults(font, type) {
  const fromVocab = Object.fromEntries(Object.entries(vocab.get(type)?.params ?? {}).map(([k, v]) => [k, v.default]).filter(([, v]) => v !== undefined));
  const fromFont = settingsOf(font).font.treatments?.[type] ?? {};
  return { ...fromVocab, ...fromFont };
}

const envCache = new WeakMap();

/** Everything a treatment needs from the font: units per em, defaults, the master. Memoised per font and master. */
export function treatmentEnv(font, masterId) {
  // Keyed by the settings object, which survives glyph edits, so live outlines stay cached.
  const key = font.settings ?? font;
  let byMaster = envCache.get(key);
  if (!byMaster || byMaster.upm !== font.unitsPerEm) { byMaster = new Map(); byMaster.upm = font.unitsPerEm; envCache.set(key, byMaster); }
  if (byMaster.has(masterId)) return byMaster.get(masterId);
  const m = masterById(font, masterId);
  const env = {
    unitsPerEm: font.unitsPerEm ?? 1000,
    master: m ? { id: m.id, name: m.name } : { id: masterId, name: masterId },
    defaults: Object.fromEntries(Object.keys(treatments).map((t) => [t, treatmentDefaults(font, t)])),
  };
  byMaster.set(masterId, env);
  return env;
}

export const isJunction = (target) => typeof target?.junction === 'string';
export const targetId = (target) => target?.node ?? target?.junction ?? target?.ending ?? null;

/** Effective params for one stored treatment. */
export function effectiveParams(t, env) {
  return { ...(env?.defaults?.[t.type] ?? {}), ...(t.params ?? {}) };
}

const liveCache = new WeakMap();

/**
 * The layer with its treatments applied.
 * Returns { layer, applied: [{ id, target, added }], skipped: [{ id, target, reason }], inked }.
 * The returned layer carries no treatments. Same layer and env give the same object.
 */
export function liveLayer(layer, env = {}, { only } = {}) {
  const list = (layer.treatments ?? []).filter((t) => !only || only.includes(t.id));
  if (!list.length) return { layer, applied: [], skipped: [], inked: false };
  let hit = !only && liveCache.get(layer);
  if (hit && hit.env === env) return hit.result;
  const inked = list.some((t) => isJunction(t.target));
  const base = inked ? inkOutline(layer).layer : layer;
  // Plan every treatment on the untreated outline, then cut them in order.
  const plans = list.map((t) => {
    const id = targetId(t.target);
    try {
      return { t, id, r: getTreatment(t.type).plan(base, id, effectiveParams(t, env), env) };
    } catch (err) {
      return { t, id, r: { ok: false, reason: err.message } };
    }
  });
  const draft = clone({ ...base, treatments: undefined });
  delete draft.treatments;
  const applied = [], skipped = [];
  for (const { t, id, r } of plans) {
    if (!r.ok) { skipped.push({ id: t.id, target: id, reason: r.reason }); continue; }
    const res = getTreatment(t.type).apply(draft, id, r);
    if (res.ok) applied.push({ id: t.id, target: id, added: res.added, stem: r.stem, ...(t.type === 'serif' ? { extend: r.extend, thickness: r.thickness, bracket: r.bracket } : { depth: r.depth, aperture: r.aperture }) });
    else skipped.push({ id: t.id, target: id, reason: res.reason });
  }
  const result = { layer: draft, applied, skipped, inked };
  if (!only) liveCache.set(layer, { env, result });
  return result;
}

/**
 * Bake treatments into ordinary nodes. ids: which ones (default all).
 * Baking a junction treatment removes overlap first. Treatments not baked stay
 * attached, and so does one that was skipped (its target is gone), so it can be recovered.
 */
export function bakeLayer(layer, env = {}, ids) {
  const all = layer.treatments ?? [];
  const pick = ids ?? all.map((t) => t.id);
  const r = liveLayer(layer, env, { only: pick });
  const unresolved = new Set(r.skipped.map((x) => x.id));
  const rest = all.filter((t) => !pick.includes(t.id) || unresolved.has(t.id));
  const out = { ...r.layer, seq: Math.max(layer.seq ?? 0, r.layer.seq ?? 0) };
  if (rest.length) out.treatments = rest;
  return { layer: out, applied: r.applied, skipped: r.skipped, inked: r.inked };
}
