// Operations compose. These helpers turn layer operations into bigger ones
// without any operation knowing about them.
//
//   pipe(registry)(layer, steps)          run a list of steps as one, one merged undo record
//   withConstraint(fn, extra)              a modifier key: fixed extra arguments
//   forAllMasters(registry, op)            lift a layer op to a glyph op, then check compatibility once
//   runOnGlyph(registry, glyph, masterId, step, { allMasters })  pick the scope from the op's declaration

import { checkCompatibility } from './checks.js';
import { localId } from './model.js';

/** Strip full addresses down to local ids in the usual id-bearing arguments. */
export function localizeArgs(args = {}) {
  const out = { ...args };
  for (const key of ['ids', 'segments', 'handleIds']) if (Array.isArray(out[key])) out[key] = out[key].map(localId);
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
 */
export function forAllMasters(registry, opName) {
  const def = registry.get(opName);
  return (glyph, args = {}, { masters, primary } = {}) => {
    const next = { ...glyph, layers: { ...glyph.layers } };
    const warnings = [];
    const infos = {};
    const ids = masters ?? Object.keys(glyph.layers);
    // Some operations resolve their arguments once, in the master being edited
    // (insertNode turns an arc-length position into t), then run that same t everywhere.
    const primaryLayer = glyph.layers[primary] ?? glyph.layers[ids[0]];
    if (def.resolveArgs && primaryLayer) args = def.resolveArgs(primaryLayer, localizeArgs(args));
    for (const mid of ids) {
      const layer = glyph.layers[mid];
      if (!layer) continue;
      try {
        const r = def.fn(layer, localizeArgs(args));
        next.layers[mid] = r.layer;
        infos[mid] = r.info;
        warnings.push(...r.warnings.map((w) => ({ ...w, master: mid })));
      } catch (err) {
        warnings.push({ code: 'skippedMaster', message: `${opName} did not run in ${mid}: ${err.message}`, ids: [], master: mid });
      }
    }
    if (Object.keys(infos).length === 0 && ids.length) {
      // Nothing ran anywhere: that is an error in the call, not a warning.
      throw new Error(warnings[0]?.message.replace(/^.*?did not run in [^:]+: /, '') ?? `${opName} did not run`);
    }
    warnings.push(...checkCompatibility(next.layers));
    return { glyph: next, undo: { op: opName, args, before: glyph }, warnings, info: infos };
  };
}

/**
 * Run one step on a glyph with the right master scope. Structural operations
 * run in every master by default (the person can ask for this master only);
 * geometry edits stay in the current master unless allMasters is set.
 */
export function runOnGlyph(registry, glyph, masterId, step, { allMasters } = {}) {
  const def = registry.get(step.op);
  const all = allMasters ?? (def.masters === 'all' && Object.keys(glyph.layers).length > 1);
  if (all) return forAllMasters(registry, step.op)(glyph, step.args, { primary: masterId });
  const layer = glyph.layers[masterId];
  if (!layer) throw new Error(`Glyph ${glyph.name} has no layer for master ${masterId}`);
  const r = def.fn(layer, localizeArgs(step.args));
  const next = { ...glyph, layers: { ...glyph.layers, [masterId]: r.layer } };
  const warnings = r.warnings.map((w) => ({ ...w, master: masterId }));
  if (def.effects.structural) warnings.push(...checkCompatibility(next.layers));
  return { glyph: next, undo: { op: step.op, args: step.args, before: glyph }, warnings, info: { [masterId]: r.info } };
}

/** Run a list of steps on a glyph, each with its declared scope, as one unit. */
export function runStepsOnGlyph(registry, glyph, masterId, steps, opts = {}) {
  let current = glyph;
  const warnings = [];
  for (const step of steps) {
    const r = runOnGlyph(registry, current, step.master ?? masterId, step, { allMasters: step.allMasters ?? opts.allMasters });
    current = r.glyph;
    warnings.push(...r.warnings);
  }
  return { glyph: current, undo: { op: 'pipe', args: { steps }, before: glyph }, warnings };
}
