// Operations compose. These helpers turn layer operations into bigger ones
// without any operation knowing about them.
//
//   pipe(registry)(layer, steps)          run a list of steps as one, one merged undo record
//   withConstraint(fn, extra)              a modifier key: fixed extra arguments
//   forAllMasters(registry, op)            lift a layer op to a glyph op, then check compatibility once
//   runOnGlyph(registry, glyph, masterId, step, { allMasters })  pick the scope from the op's declaration
//   runStepsOnFont(registry, font, masterId, steps, opts)        steps that may create, rename or delete glyphs

import { checkCompatibility } from './checks.js';
import { localId, masterById, resolveTarget } from './model.js';
import { resolveBindings, liveGlyphs } from './bindings.js';

/**
 * A layer target: a master id, or `${masterId}~${smartId}` for one of a part
 * glyph's smart layers in that master (addressed as glyph/Bold~s2/p1/n4), or
 * `${masterId}~${intermediateId}` for the glyph's intermediate layer (glyph/Light~i1/p1/n4).
 */
function splitTarget(target) {
  const i = String(target).indexOf('~');
  return i < 0 ? [target, null] : [target.slice(0, i), target.slice(i + 1)];
}

/**
 * An intermediate layer of this master, by id (a smart layer of the same id wins).
 * @param {any} glyph @param {string} mid @param {string} sid
 */
const intermediateOf = (glyph, mid, sid) => {
  const l = glyph.intermediates?.[sid];
  return l && (l.masterId == null || l.masterId === mid) && !glyph.smartLayers?.[mid]?.some((/** @type {any} */ x) => x.smartId === sid) ? l : null;
};

function targetLayer(glyph, target) {
  const [mid, sid] = splitTarget(target);
  if (!sid) return glyph.layers[mid];
  return glyph.smartLayers?.[mid]?.find((l) => l.smartId === sid) ?? intermediateOf(glyph, mid, sid);
}

function withTargetLayer(glyph, target, layer) {
  const [mid, sid] = splitTarget(target);
  if (!sid) return { ...glyph, layers: { ...glyph.layers, [mid]: layer } };
  if (intermediateOf(glyph, mid, sid)) return { ...glyph, intermediates: { ...glyph.intermediates, [sid]: layer } };
  return { ...glyph, smartLayers: { ...glyph.smartLayers, [mid]: glyph.smartLayers[mid].map((l) => (l.smartId === sid ? layer : l)) } };
}

/**
 * The master layers and intermediate layers of a glyph, keyed as layer targets, for one compatibility check.
 * @param {any} glyph
 */
function withIntermediates(glyph) {
  if (!glyph.intermediates) return glyph.layers;
  return { ...glyph.layers, ...Object.fromEntries(Object.entries(glyph.intermediates).map(([iid, /** @type {any} */ l]) => [`${l.masterId}~${iid}`, l])) };
}

/** Strip full addresses down to local ids in the usual id-bearing arguments. */
export function localizeArgs(args = {}) {
  const out = { ...args };
  for (const key of ['ids', 'segments']) if (Array.isArray(out[key])) out[key] = out[key].map(localId);
  for (const key of ['id', 'segment', 'nodeId', 'path', 'a', 'b']) if (typeof out[key] === 'string') out[key] = localId(out[key]);
  return out;
}

export function pipe(registry) {
  return (layer, steps) => {
    let current = layer;
    const warnings = [];
    const infos = [];
    for (const step of steps) {
      const r = registry.apply(current, { op: step.op, args: localizeArgs(step.args) });
      current = r.layer;
      warnings.push(...r.warnings);
      infos.push(r.info);
    }
    return { layer: current, undo: { op: 'pipe', args: { steps }, before: layer }, warnings, info: { steps: infos } };
  };
}

export function withConstraint(fn, extra) {
  return (layer, args = {}) => fn(layer, { ...args, ...extra });
}

/**
 * Lift a layer operation to a glyph operation that runs on every master's layer.
 * Ids are matched by local id, which stays equal across masters while they are compatible.
 * strict: a master that cannot take the step (an op fails on a point it names and the layer lacks) fails the whole step.
 */
export function forAllMasters(registry, opName) {
  const def = registry.get(opName);
  /** @param {{ masters?: string[], primary?: string, env?: any, strict?: boolean }} [opts] */
  const run = (glyph, args = {}, opts = {}) => {
    const { masters, primary, env, strict = false } = opts;
    return runIn(glyph, args, masters, primary, env, strict);
  };
  const runIn = (glyph, args, masters, primary, env, strict) => {
    const next = { ...glyph, layers: { ...glyph.layers } };
    const warnings = [];
    const infos = /** @type {Record<string, any>} */ ({});
    const ids = masters ?? Object.keys(glyph.layers);
    // Some operations resolve their arguments once, in the master being edited
    // (insertNode turns an arc-length position into t), then run that same t everywhere.
    const primaryLayer = glyph.layers[primary] ?? glyph.layers[ids[0]];
    if (def.resolveArgs && primaryLayer) args = def.resolveArgs(primaryLayer, localizeArgs(args), env);
    for (const mid of ids) {
      const layer = glyph.layers[mid];
      if (!layer) continue;
      try {
        const r = def.fn(layer, localizeArgs(args), env);
        next.layers[mid] = r.layer;
        infos[mid] = r.info;
        warnings.push(...r.warnings.map((w) => ({ ...w, master: mid })));
      } catch (err) {
        // A shape that cannot be drawn in one master is not drawn at all, so the masters stay compatible.
        // A step that asked for every master (scope "all") fails whole too: a skipped master is not success.
        if (def.strictMasters || strict) throw new Error(`${err.message} (in master ${env?.font ? masterById(env.font, mid)?.name ?? mid : mid})`);
        warnings.push({ code: 'skippedMaster', message: `${opName} did not run in ${mid}: ${err.message}`, ids: [], master: mid });
      }
    }
    // A structural edit to a part glyph runs in its smart layers too, so they stay compatible with their masters.
    if (def.effects.structural && glyph.smartLayers && !masters) {
      next.smartLayers = {};
      for (const [mid, ls] of Object.entries(glyph.smartLayers)) {
        next.smartLayers[mid] = ls.map((l) => {
          try {
            const r = def.fn(l, localizeArgs(args), env);
            warnings.push(...r.warnings.map((w) => ({ ...w, master: `${mid}~${l.smartId}` })));
            return r.layer;
          } catch (err) {
            throw new Error(`${err.message} (in smart layer ${l.smartId} of master ${env?.font ? masterById(env.font, mid)?.name ?? mid : mid})`);
          }
        });
      }
    }
    // ...and in its intermediate layers, which interpolate with the masters.
    if (def.effects.structural && glyph.intermediates && !masters) {
      next.intermediates = {};
      for (const [iid, /** @type {any} */ l] of Object.entries(glyph.intermediates)) {
        try {
          const r = def.fn(l, localizeArgs(args), env);
          warnings.push(...r.warnings.map((/** @type {any} */ w) => ({ ...w, master: `${l.masterId}~${iid}` })));
          next.intermediates[iid] = r.layer;
        } catch (/** @type {any} */ err) {
          throw new Error(`${err.message} (in intermediate layer ${iid} of master ${env?.font ? masterById(env.font, l.masterId)?.name ?? l.masterId : l.masterId})`);
        }
      }
    }
    if (Object.keys(infos).length === 0 && ids.length) {
      // Nothing ran anywhere: that is an error in the call, not a warning.
      throw new Error(warnings[0]?.message.replace(/^.*?did not run in [^:]+: /, '') ?? `${opName} did not run`);
    }
    warnings.push(...checkCompatibility(withIntermediates(next)));
    return { glyph: next, undo: { op: opName, args, before: glyph }, warnings, info: infos };
  };
  return run;
}

/**
 * Run one step on a glyph with the right master scope. Structural operations
 * run in every master by default (the person can ask for this master only);
 * geometry edits stay in the current master unless allMasters is set.
 * @param {any} registry
 * @param {any} glyph
 * @param {string} masterId
 * @param {{ op: string, args?: object, scope?: string }} step
 * @param {{ allMasters?: boolean, env?: object }} [options]
 */
export function runOnGlyph(registry, glyph, masterId, step, { allMasters, env } = {}) {
  const def = registry.get(step.op);
  if (def.scope === 'font') throw new Error(`${step.op} works on the font, not one glyph; run it with runStepsOnFont`);
  const [mid, sid] = splitTarget(masterId);
  const all = allMasters ?? (def.masters === 'all' && (Object.keys(glyph.layers).length > 1 || !!glyph.smartLayers || !!glyph.intermediates));
  if (all) return forAllMasters(registry, step.op)(glyph, step.args, { primary: mid, env, strict: step.scope === 'all' });
  const layer = targetLayer(glyph, masterId);
  if (!layer) throw new Error(sid ? `Glyph ${glyph.name} has no smart layer or intermediate layer ${sid} in master ${mid}` : `Glyph ${glyph.name} has no layer for master ${masterId}`);
  const r = def.fn(layer, localizeArgs(step.args), env);
  const next = withTargetLayer(glyph, masterId, r.layer);
  const warnings = r.warnings.map((w) => ({ ...w, master: masterId }));
  if (def.effects.structural) warnings.push(...checkCompatibility(withIntermediates(next)));
  return { glyph: next, undo: { op: step.op, args: step.args, before: glyph }, warnings, info: { [masterId]: r.info } };
}

/** Run a list of steps on a glyph, each with its declared scope, as one unit. */
export function runStepsOnGlyph(registry, glyph, masterId, steps, opts = {}) {
  let current = glyph;
  const warnings = [];
  for (const step of steps) {
    const r = runOnGlyph(registry, current, step.master ?? masterId, step, { allMasters: step.allMasters ?? opts.allMasters, env: opts.env });
    current = r.glyph;
    warnings.push(...r.warnings);
  }
  return { glyph: current, undo: { op: 'pipe', args: { steps }, before: glyph }, warnings };
}

/**
 * Run a list of steps on a font, in order, as one unit. A font operation
 * (scope 'font': createGlyph, renameGlyph ...) runs on the font; any other step
 * runs on the glyph it names (step.glyph), else on the glyph this run created
 * most recently, else on opts.defaultGlyph. Layer operations get { font } in
 * their env, so they can read other glyphs. Returns the new font, the warnings
 * (each with its glyph) and the names created and renamed.
 */
export function runStepsOnFont(registry, font, masterId, steps, opts = {}) {
  let current = font;
  const warnings = [];
  const created = [];
  const renamed = /** @type {Record<string, any>} */ ({});
  const results = [];
  let lastCreated = null;
  for (const step of steps) {
    const def = registry.get(step.op);
    if (def.scope === 'font') {
      const r = def.fn(current, step.args ?? {}, { font: current, masterId });
      current = r.font;
      warnings.push(...r.warnings);
      results.push({ op: step.op, ...r.info });
      for (const name of r.info.created ?? []) { created.push(name); lastCreated = name; }
      for (const [from, to] of Object.entries(r.info.renamed ?? {})) {
        renamed[from] = to;
        if (lastCreated === from) lastCreated = to;
        if (opts.defaultGlyph === from) opts = { ...opts, defaultGlyph: to };
      }
      continue;
    }
    const name = step.glyph ?? lastCreated ?? opts.defaultGlyph;
    const g = current.glyphs[name];
    if (!g) throw new Error(`No glyph ${name}. Create it first with createGlyph, or name an existing glyph.`);
    // A master this run added is named by its name or id only once it exists.
    const target = step.master != null && !g.layers[step.master] ? resolveTarget(current, step.master) ?? step.master : step.master;
    const r = runOnGlyph(registry, g, target ?? masterId, step, { allMasters: step.allMasters ?? opts.allMasters, env: { font: current, masterId } });
    current = { ...current, glyphs: { ...current.glyphs, [name]: r.glyph } };
    warnings.push(...r.warnings.map((w) => ({ ...w, glyph: name })));
  }
  // Placements bound live to anchors follow what the steps changed, in the same edit (src/core/bindings.js).
  const touched = Object.keys(current.glyphs).filter((n) => current.glyphs[n] !== font.glyphs[n]);
  if (touched.length && liveGlyphs(current, font, touched).size) {
    const b = resolveBindings(current, touched);
    // Carry the cached set to the resolved font, so the next edit needn't walk every glyph.
    if (b.font !== current) liveGlyphs(b.font, current, b.changed);
    current = b.font;
    for (const p of b.problems) warnings.push({ code: 'bindingUnresolved', message: `${p.glyph} ${p.id}: ${p.reason}; it stays where it is`, glyph: p.glyph });
  }
  return { font: current, warnings, created, renamed, results };
}
