// Operations compose. These helpers turn layer operations into bigger ones
// without any operation knowing about them.
//
//   pipe(registry)(layer, steps)          run a list of steps as one, one merged undo record
//   withConstraint(fn, extra)              a modifier key: fixed extra arguments
//   forAllMasters(registry, op)            lift a layer op to a glyph op, then check compatibility once
//   runOnGlyph(registry, glyph, masterId, step, { allMasters })  pick the scope from the op's declaration
//   runStepsOnFont(registry, font, masterId, steps, opts)        steps that may create, rename or delete glyphs

import { checkCompatibility } from './checks.js';
import { localId, parseAddress, masterById, resolveTarget, splitTarget, masterOfTarget, layerInView as targetLayer, withLayerInView as withTargetLayer, glyphNamed, everyLayer } from './model.js';
import { glyphNameOf } from './ids.js';
import { resolveBindings, liveGlyphs } from './bindings.js';
import { SurfaceRefusal } from './registry.js';
/** @import { Layer, Glyph, Font } from './types.js' */
/** @import { Registry } from './registry.js' */

/** A step as edit, the agent and the CLI pass it. @typedef {{ op: string, args?: Record<string, any>, glyph?: string, master?: string, scope?: string, allMasters?: boolean }} Step */
/** A warning an op or check gives, with where it came from. @typedef {{ code: string, message: string, ids?: string[], master?: string, glyph?: string, [key: string]: any }} StepWarning */

/**
 * The master layers and intermediate layers of a glyph, keyed as layer targets, for one compatibility check.
 * @param {Glyph} glyph
 * @returns {Record<string, Layer>}
 */
function withIntermediates(glyph) {
  if (!glyph.intermediates) return glyph.layers;
  return { ...glyph.layers, ...Object.fromEntries(Object.entries(glyph.intermediates).map(([iid, l]) => [`${l.masterId}~${iid}`, l])) };
}

/** The arguments that hold an id or an address, or a list of them. */
const ID_LISTS = ['ids', 'segments'], ID_ARGS = ['id', 'segment', 'nodeId', 'path', 'a', 'b'];

/** The keys of a treatment's target that hold one. */
const TARGET_IDS = ['node', 'junction', 'ending', 'shape'];

/** The form of an id a layer's counter gives (a node, handle, path, anchor or component, and the segment that ends at a node), and of a junction between two of them. */
const ID_FORM = /^[nhpacs](\d+)$/, JUNCTION_FORM = /^nx(\d+)x(\d+)/;

/**
 * The ids a step's arguments hold: every string and every key, at any depth, that has the form of an id a layer's counter gives, or
 * of an address that ends in one. It knows no argument names. A node type (g2) and a treatment (t2) come from elsewhere.
 * @param {any} args @returns {string[]}
 */
export function idsIn(args) {
  /** @type {string[]} */
  const out = [];
  const take = (/** @type {string} */ text) => { const id = text.slice(text.lastIndexOf('/') + 1); if (ID_FORM.test(id) || JUNCTION_FORM.test(id)) out.push(id); };
  const walk = (/** @type {any} */ v) => {
    if (typeof v === 'string') take(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { take(k); walk(x); }
  };
  walk(args ?? {});
  return out;
}

/** The points an id stands for: itself, the node a segment ends at, the two a junction joins. @param {string} id @returns {string[]} */
export const pointsOf = (id) => [id, ...(id[0] === 's' ? [`n${ID_FORM.exec(id)?.[1]}`] : (JUNCTION_FORM.exec(id) ?? []).slice(1).map((k) => `n${k}`))];

/** The numbers of those ids: both of a junction's. @param {any} args @returns {number[]} */
export const numbersIn = (args) => idsIn(args).flatMap((id) => (JUNCTION_FORM.exec(id) ?? ID_FORM.exec(id) ?? []).slice(1).map(Number));

/** A run is made again only where a start rose in it, and one run finds the starts of every glyph: two are usual, and this many means a fault here. */
const MOST_RUNS = 50;

/**
 * What a run asks while it goes: rose, after a step changed a glyph, gives the counters its layers must stand at for that step to be run
 * again, or null; stale, whether a start rose in this run, so that it will be thrown away.
 * @typedef {{ rose: (gid: string, before: any, after: any) => Record<string, number> | null, stale: () => boolean }} Watch
 */

/**
 * Run so that no layer mints an id from below its floor, and each layer has one start for the whole run: the one a proposal keeps and a
 * script writes. Where a step would mint one, the layer rises there and the step is run again, so the rest of the run finds what else has
 * to rise; then the whole run is made again with every start raised before its first step. The start is the layer's seed (what an accept
 * or a replay already knows it started from), or else so much higher that it stands at the highest floor among the layers level with it
 * that rose in the same step, which rise with it, so that layers edited in step keep ids that match (model.js newId). A counter that a
 * step set back below its start (a restore) goes on from the start. A layer the run itself makes has no start, and is left as it comes.
 * A run that fails gives its starts too: a script writes them before the failed act.
 * @template T @param {SeqFloor} opts @param {(gid: string, name: string) => any} first the glyph with that id as it was before the run, or null; name: the one it has now
 * @param {(starts: Record<string, Record<string, number>>, watch: Watch) => T} run @returns {T}
 */
function fromStarts({ floor, seeds, onLift }, first, run) {
  /** @type {Record<string, Record<string, number>>} */
  const starts = {};
  let stale = false;
  const rose = (/** @type {string} */ gid, /** @type {any} */ before, /** @type {any} */ after) => {
    const was = new Map(everyLayer(before)), up = everyLayer(after).filter(([t, l]) => was.has(t) && (l.seq ?? 0) > (was.get(t)?.seq ?? 0)).map(([t]) => t);
    const origin = up.length ? first(gid, before.name) : null;
    if (!origin) return null;
    const old = Object.fromEntries(everyLayer(origin).map(([t, l]) => [t, starts[gid]?.[t] ?? l.seq ?? 0])), ours = up.filter((t) => Object.hasOwn(old, t));
    const seed = seeds?.(gid) ?? {}, least = /** @type {(gid: string) => Record<string, number>} */ (floor)(gid);
    const from = { ...old }, now = Object.fromEntries(ours.map((t) => [t, was.get(t)?.seq ?? 0]));
    for (const t of ours) if ((seed[t] ?? 0) > from[t]) { now[t] += seed[t] - from[t]; from[t] = seed[t]; }
    const level = { ...now };
    for (const at of new Set(ours.filter((t) => level[t] < (least[t] ?? 0)).map((t) => level[t]))) {
      const group = ours.filter((t) => level[t] === at), top = Math.max(...group.map((t) => Math.max(least[t] ?? 0, at < from[t] ? from[t] : 0)));
      for (const t of group) { from[t] = at < from[t] ? top : from[t] + top - at; now[t] = top; }
    }
    const moved = ours.filter((t) => now[t] !== (was.get(t)?.seq ?? 0));
    if (!moved.length) return null;
    for (const t of moved) { (starts[gid] ??= {})[t] = from[t]; if (from[t] > old[t]) stale = true; }
    return Object.fromEntries(moved.map((t) => [t, now[t]]));
  };
  const say = () => { for (const [gid, layers] of Object.entries(starts)) for (const [t, n] of Object.entries(layers)) onLift?.(gid, t, n); };
  for (let runs = 0; runs < MOST_RUNS; runs++) {
    stale = false;
    try {
      const r = run(starts, { rose, stale: () => stale });
      if (!stale) { say(); return r; }
    } catch (err) { if (!stale) { say(); throw err; } }
  }
  throw Object.assign(new Error('The edit could not be given point ids that no open proposal names. Accept or reject the open proposals and run it again.'), { forIds: true });
}

/** A glyph with those layers, and no others, copied at those counters. @param {any} glyph @param {Record<string, number>} lift @returns {any} */
export function atCounters(glyph, lift) {
  const up = (/** @type {string} */ t, /** @type {any} */ l) => (Object.hasOwn(lift, t) ? { ...l, seq: lift[t] } : l);
  return {
    ...glyph,
    layers: Object.fromEntries(Object.entries(glyph.layers).map(([mid, l]) => [mid, up(mid, l)])),
    ...(glyph.intermediates ? { intermediates: Object.fromEntries(Object.entries(glyph.intermediates).map(([iid, l]) => [iid, up(`${/** @type {any} */ (l).masterId}~${iid}`, l)])) } : {}),
    ...(glyph.smartLayers ? { smartLayers: Object.fromEntries(Object.entries(glyph.smartLayers).map(([mid, ls]) => [mid, /** @type {any[]} */ (ls).map((l) => up(`${mid}~${l.smartId}`, l))])) } : {}),
  };
}

/**
 * What a run takes so that a counter does not fall below an open proposal's start (#1034), each by glyph id and layer target: floor,
 * the least a counter may stand at when an id is made; seeds, the starts already known; and onLift, which hears each raised start.
 * @typedef {{ floor?: (glyphId: string) => Record<string, number>, seeds?: (glyphId: string) => Record<string, number>, onLift?: (glyphId: string, target: string, start: number) => void }} SeqFloor
 */

/** The full addresses in the arguments that localizeArgs strips, in the order of its keys, and in those that localizeNested does. @param {Record<string, any>} [args] */
export const addressesOf = (args = {}) => [...[...ID_LISTS, ...ID_ARGS].map((key) => args[key]), ...TARGET_IDS.map((key) => args.target?.[key]), Array.isArray(args.endings) ? args.endings.map((e) => e?.segment) : undefined]
  .flat().filter((x) => typeof x === 'string').map(parseAddress).filter((a) => a.glyph);

/**
 * Strip the full addresses a level down: in a treatment's target and in the endings of tagEndings. A step is kept without them, so that a
 * saved proposal does not name a master by the name it had.
 * @param {Record<string, any>} [args] @returns {Record<string, any>}
 */
export function localizeNested(args = {}) {
  const { target, endings } = args, keys = TARGET_IDS.filter((key) => typeof target?.[key] === 'string');
  return {
    ...args,
    ...(keys.length ? { target: { ...target, ...Object.fromEntries(keys.map((key) => [key, localId(target[key])])) } } : {}),
    ...(Array.isArray(endings) ? { endings: endings.map((e) => (typeof e?.segment === 'string' ? { ...e, segment: localId(e.segment) } : e)) } : {}),
  };
}

/**
 * Strip full addresses down to local ids in the usual id-bearing arguments.
 * @param {Record<string, any>} [args]
 * @returns {Record<string, any>}
 */
export function localizeArgs(args = {}) {
  /** @type {Record<string, any>} */
  const out = { ...args };
  for (const key of ID_LISTS) if (Array.isArray(out[key])) out[key] = out[key].map(localId);
  for (const key of ID_ARGS) if (typeof out[key] === 'string') out[key] = localId(out[key]);
  return out;
}

/**
 * Run a list of layer steps as one, with one merged undo record.
 * @param {Registry} registry
 */
export function pipe(registry) {
  /** @param {Layer} layer @param {Step[]} steps */
  return (layer, steps) => {
    let current = layer;
    /** @type {StepWarning[]} */
    const warnings = [];
    /** @type {any[]} */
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

/**
 * A modifier key: fixed extra arguments.
 * @template R
 * @param {(layer: Layer, args: Record<string, any>) => R} fn
 * @param {Record<string, any>} extra
 */
export function withConstraint(fn, extra) {
  /** @param {Layer} layer @param {Record<string, any>} [args] */
  return (layer, args = {}) => fn(layer, { ...args, ...extra });
}

/**
 * Lift a layer operation to a glyph operation that runs on every master's layer.
 * Ids are matched by local id, which stays equal across masters while they are compatible.
 * strict: a master that cannot take the step (an op fails on a point it names and the layer lacks) fails the whole step.
 * @param {Registry} registry
 * @param {string} opName
 */
export function forAllMasters(registry, opName) {
  const def = registry.get(opName);
  // A font op adds or removes glyphs; it has no per-master layer to run on (runStep refuses it the same way).
  if (def.scope === 'font') throw new Error(`${opName} works on the font, not one glyph; run it with runStepsOnFont`);
  /** @param {Glyph} glyph @param {Record<string, any>} [args] @param {{ masters?: string[], primary?: string, env?: any, strict?: boolean }} [opts] */
  const run = (glyph, args = {}, opts = {}) => {
    const { masters, primary, env, strict = false } = opts;
    return runIn(glyph, args, masters, primary, env, strict);
  };
  /**
   * @param {Glyph} glyph
   * @param {Record<string, any>} args
   * @param {string[] | undefined} masters
   * @param {string | undefined} primary
   * @param {any} env
   * @param {boolean} strict
   */
  const runIn = (glyph, args, masters, primary, env, strict) => {
    // The surface first, before resolveArgs or any master runs: a refusal is whole, never per master.
    registry.admit(opName);
    /** @type {Glyph} */
    const next = { ...glyph, layers: { ...glyph.layers } };
    /** @type {StepWarning[]} */
    const warnings = [];
    const infos = /** @type {Record<string, any>} */ ({});
    const ids = masters ?? Object.keys(glyph.layers);
    // One list of the layers this step runs on, read by resolveArgs and by every loop below, so they cannot drift.
    const targets = stepTargets(glyph, ids, !masters, def.effects.structural);
    // Some operations resolve their arguments once, in the master being edited
    // (insertNode turns an arc-length position into t), then run that same t everywhere;
    // an op that must agree across layers (addExtremes, #483) reads them all.
    const primaryLayer = (primary != null ? targetLayer(glyph, primary) ?? glyph.layers[masterOfTarget(primary)] : undefined) ?? glyph.layers[ids[0]];
    if (def.resolveArgs && primaryLayer) args = def.resolveArgs(primaryLayer, localizeArgs(args), env, Object.fromEntries(targets.map((x) => [x.target, x.layer])));
    for (const { target: mid, layer } of targets.filter((x) => x.kind === 'master')) {
      try {
        const r = def.fn(layer, localizeArgs(args), atTarget(env, mid));
        next.layers[mid] = r.layer;
        infos[mid] = r.info;
        warnings.push(...r.warnings.map((/** @type {StepWarning} */ w) => ({ ...w, master: mid })));
      } catch (/** @type {any} */ err) {
        if (err instanceof SurfaceRefusal) throw err;
        // A shape that cannot be drawn in one master is not drawn at all, so the masters stay compatible.
        // A step that asked for every master (scope "all") fails whole too: a skipped master is not success.
        if (def.strictMasters || strict) throw new Error(`${err.message} (in master ${env?.font ? masterById(env.font, mid)?.name ?? mid : mid})`);
        warnings.push({ code: 'skippedMaster', message: `${opName} did not run in ${mid}: ${err.message}`, ids: [], master: mid });
      }
    }
    // A structural edit to a part glyph runs in its smart layers too, so they stay compatible with their masters.
    const smart = targets.filter((x) => x.kind === 'smart');
    if (smart.length && glyph.smartLayers) {
      /** @type {Record<string, Layer[]>} */
      const smartLayers = Object.fromEntries(Object.entries(glyph.smartLayers).map(([mid, ls]) => [mid, [...ls]]));
      next.smartLayers = smartLayers;
      for (const { target, layer: l, masterId: mid, index } of smart) {
        try {
          const r = def.fn(l, localizeArgs(args), atTarget(env, target));
          warnings.push(...r.warnings.map((/** @type {StepWarning} */ w) => ({ ...w, master: target })));
          smartLayers[mid][/** @type {number} */ (index)] = r.layer;
        } catch (/** @type {any} */ err) {
          if (err instanceof SurfaceRefusal) throw err;
          throw new Error(`${err.message} (in smart layer ${l.smartId} of master ${env?.font ? masterById(env.font, mid)?.name ?? mid : mid})`);
        }
      }
    }
    // ...and in its intermediate layers, which interpolate with the masters: a structural edit so they
    // stay compatible, and a geometry edit too, so "move in all masters" moves every source of the glyph,
    // the intermediate layer in view among them (decided 13 December 2026, #251).
    const inter = targets.filter((x) => x.kind === 'intermediate');
    if (inter.length && glyph.intermediates) {
      next.intermediates = { ...glyph.intermediates };
      for (const { target, layer: l, masterId: mid, id: iid } of inter) {
        const where = `intermediate layer ${iid} of master ${env?.font ? masterById(env.font, mid)?.name ?? mid : mid}`;
        try {
          const r = def.fn(l, localizeArgs(args), atTarget(env, target));
          warnings.push(...r.warnings.map((/** @type {any} */ w) => ({ ...w, master: target })));
          next.intermediates[/** @type {string} */ (iid)] = r.layer;
          infos[target] = r.info;
        } catch (/** @type {any} */ err) {
          if (err instanceof SurfaceRefusal) throw err;
          if (def.effects.structural || def.strictMasters || strict) throw new Error(`${err.message} (in ${where})`);
          warnings.push({ code: 'skippedMaster', message: `${opName} did not run in ${where}: ${err.message}`, ids: [], master: target });
        }
      }
    }
    if (Object.keys(infos).length === 0 && ids.length) {
      // Nothing ran anywhere: that is an error in the call, not a warning.
      throw new Error(warnings[0]?.message.replace(/^.*?did not run in [^:]+: /, '') ?? `${opName} did not run`);
    }
    warnings.push(...checkCompatibility(withIntermediates(next)));
    return { glyph: next, undo: { op: opName, args, before: glyph }, warnings, info: infos, on: targets.map((x) => x.target) };
  };
  return run;
}

/**
 * The layers one step runs on, in order: the masters named (those the glyph has), then, when the step runs in
 * every master (all), its smart layers if the op is structural, and its intermediate layers. Each is keyed by
 * its layer target ('m1', 'm1~s2', 'm1~i1'), the target atTarget hands the op.
 * @param {Glyph} glyph @param {string[]} ids @param {boolean} all @param {boolean | undefined} structural
 * @returns {{ target: string, layer: Layer, kind: 'master' | 'smart' | 'intermediate', masterId: string, index?: number, id?: string }[]}
 */
function stepTargets(glyph, ids, all, structural) {
  /** @type {ReturnType<typeof stepTargets>} */
  const out = [];
  for (const mid of ids) if (glyph.layers[mid]) out.push({ target: mid, layer: glyph.layers[mid], kind: 'master', masterId: mid });
  if (all && structural && glyph.smartLayers) {
    for (const [mid, ls] of Object.entries(glyph.smartLayers)) ls.forEach((l, index) => out.push({ target: `${mid}~${l.smartId}`, layer: l, kind: 'smart', masterId: mid, index }));
  }
  if (all && glyph.intermediates) {
    for (const [iid, l] of Object.entries(glyph.intermediates)) {
      const mid = /** @type {string} */ (l.masterId);
      out.push({ target: `${mid}~${iid}`, layer: l, kind: 'intermediate', masterId: mid, id: iid });
    }
  }
  return out;
}

/**
 * The env an operation gets for one layer: env plus target, the layer target it runs on ('m1',
 * 'm1~i1', 'm1~s2'), so an op that reads components can draw them as the font does there
 * (componentsAt in core/interpolate.js), and an op that planned per layer in resolveArgs finds its layer's
 * part (#483). Every call gets a target, with or without env.
 * @param {any} env @param {string} target
 */
const atTarget = (env, target) => ({ ...(env ?? {}), target });

/**
 * Run one step on a glyph with the right master scope. Structural operations
 * run in every master by default (the person can ask for this master only);
 * geometry edits stay in the current master unless allMasters is set.
 * @param {Registry} registry
 * @param {Glyph} glyph
 * @param {string} masterId
 * @param {Step} step
 * @param {{ allMasters?: boolean, env?: object }} [options]
 * @returns {{ glyph: Glyph, undo: { op: string, args?: Record<string, any>, before: Glyph }, warnings: StepWarning[], info: Record<string, any>, on: string[] }} on: the targets of the layers it ran in
 */
export function runOnGlyph(registry, glyph, masterId, step, { allMasters, env } = {}) {
  checkStep(step);
  const def = registry.get(step.op);
  if (def.scope === 'font') throw new Error(`${step.op} works on the font, not one glyph; run it with runStepsOnFont`);
  registry.admit(step.op);
  const [mid, sid] = splitTarget(masterId);
  const all = allMasters ?? (def.masters === 'all' && (Object.keys(glyph.layers).length > 1 || !!glyph.smartLayers || !!glyph.intermediates));
  if (all) return forAllMasters(registry, step.op)(glyph, step.args, { primary: masterId, env, strict: step.scope === 'all' });
  const layer = targetLayer(glyph, masterId);
  if (!layer) throw new Error(sid ? `Glyph ${glyph.name} has no smart layer or intermediate layer ${sid} in master ${mid}` : `Glyph ${glyph.name} has no layer for master ${masterId}`);
  const r = def.fn(layer, localizeArgs(step.args), atTarget(env, masterId));
  const next = withTargetLayer(glyph, masterId, r.layer);
  /** @type {StepWarning[]} */
  const warnings = r.warnings.map((/** @type {StepWarning} */ w) => ({ ...w, master: masterId }));
  if (def.effects.structural) warnings.push(...checkCompatibility(withIntermediates(next)));
  return { glyph: next, undo: { op: step.op, args: step.args, before: glyph }, warnings, info: { [masterId]: r.info }, on: [masterId] };
}

/**
 * The one step envelope (rule A2): an edit is { op, args }, routed by glyph, master,
 * scope ('this' | 'all') and allMasters, the same from the canvas, the CLI, the agent
 * and a worker. Everything an operation needs goes in args.
 */
export const STEP_KEYS = Object.freeze(['op', 'args', 'glyph', 'master', 'scope', 'allMasters']);

/**
 * Refuse a step with a routing field beside args, so an argument put at the top level is
 * never dropped in silence.
 * @param {any} step
 */
export function checkStep(step) {
  if (!step || typeof step !== 'object' || typeof step.op !== 'string') throw new Error(`A step is { op, args }, such as { op: 'moveNodes', args: { ids: ['n3'], dx: 10, dy: 0 } }; got ${JSON.stringify(step)}`);
  const extra = Object.keys(step).filter((k) => !STEP_KEYS.includes(k));
  if (extra.length) throw new Error(`${step.op}: ${extra.join(', ')} ${extra.length > 1 ? 'are' : 'is'} not part of a step. A step holds only ${STEP_KEYS.join(', ')}; put the operation's own arguments in args, such as { op: '${step.op}', args: { ${extra[0]}: … } } (rule A2).`);
}

/**
 * Run a list of steps on a glyph, each with its declared scope, as one unit.
 * @param {Registry} registry
 * @param {Glyph} glyph
 * @param {string} masterId
 * @param {Step[]} steps
 * @param {{ allMasters?: boolean, env?: object } & SeqFloor} [opts]
 */
export function runStepsOnGlyph(registry, glyph, masterId, steps, opts = {}) {
  const gid = /** @type {any} */ (glyph).id;
  /** @param {Glyph} start @param {Watch} [watch] */
  const runAll = (start, watch) => {
    let current = start;
    /** @type {StepWarning[]} */
    const warnings = [];
    for (const step of steps) {
      const run = (/** @type {Glyph} */ g) => runOnGlyph(registry, g, step.master ?? masterId, step, { allMasters: step.allMasters ?? opts.allMasters, env: opts.env });
      let r = run(current);
      const lift = watch?.rose(gid, current, r.glyph);
      if (lift) r = run(atCounters(current, lift));
      current = r.glyph;
      warnings.push(...r.warnings);
    }
    return { glyph: current, undo: { op: 'pipe', args: { steps }, before: glyph }, warnings };
  };
  if (!opts.floor || !gid) return runAll(glyph);
  return fromStarts(opts, () => glyph, (starts, watch) => runAll(starts[gid] ? atCounters(glyph, starts[gid]) : glyph, watch));
}

/** The operations that put whole glyphs and the project's fields back. */
export const RESTORES = ['restoreGlyphs', 'restoreProject'];

/**
 * Run a list of steps on a font, in order, as one unit. A font operation
 * (scope 'font': createGlyph, renameGlyph ...) runs on the font; any other step
 * runs on the glyph it names (step.glyph), else on the glyph this run created
 * most recently, else on opts.defaultGlyph. Layer operations get { font } in
 * their env, so they can read other glyphs. Returns the new font, the warnings
 * (each with its glyph) and the names created and renamed.
 * @param {Registry} registry
 * @param {Font} font
 * @param {string} masterId the default layer target
 * @param {Step[]} steps
 * @param {{ allMasters?: boolean, defaultGlyph?: string, viewDefault?: boolean, onFail?: (step: Step) => void } & SeqFloor} [opts] viewDefault: masterId is only the layer in view, so a glyph without that layer runs in its master
 *   onFail: hears each step that fails, and the rest still run; without it the first one throws
 */
export function runStepsOnFont(registry, font, masterId, steps, opts = {}) {
  // A restore gives out no number: it puts layers back with the counters they had, and while it waits it holds those itself (seqFloor.js heldBy).
  if (!opts.floor || steps.every((st) => RESTORES.includes(st.op))) return runFontSteps(registry, font, masterId, steps, opts);
  /** The steps the last run could not do: only that run lands. @type {Step[]} */
  let failed = [];
  /** The names of the glyphs that rose, by id, as they were before the run. @type {Map<string, string>} */
  const names = new Map();
  const first = (/** @type {string} */ gid, /** @type {string} */ likely) => {
    const name = names.get(gid) ?? glyphNameOf(font, gid, likely);
    if (name == null) return null;
    names.set(gid, name);
    return font.glyphs[name];
  };
  const out = fromStarts(opts, first, (starts, watch) => {
    failed = [];
    const up = Object.entries(starts).map(([gid, at]) => { const n = /** @type {string} */ (names.get(gid)); return [n, atCounters(font.glyphs[n], at)]; });
    return runFontSteps(registry, up.length ? { ...font, glyphs: { ...font.glyphs, ...Object.fromEntries(up) } } : font, masterId, steps, opts.onFail ? { ...opts, onFail: (step) => { failed.push(step); } } : opts, watch);
  });
  failed.forEach((step) => opts.onFail?.(step));
  return out;
}

/**
 * One run of runStepsOnFont. watch hears every glyph a step changed, with its id, as it was and as it is, and raises its counters.
 * @param {Registry} registry @param {any} font @param {string} masterId @param {Step[]} steps @param {NonNullable<Parameters<typeof runStepsOnFont>[4]>} opts
 * @param {Watch} [watch]
 */
function runFontSteps(registry, font, masterId, steps, opts, watch) {
  let current = font;
  /** @type {StepWarning[]} */
  const warnings = [];
  /** @type {string[]} */
  const created = [];
  const renamed = /** @type {Record<string, string>} */ ({});
  /** @type {Record<string, any>[]} */
  const results = [];
  /** @type {Record<string, string | undefined>[]} */
  const gave = [];
  /** What each step ran on: the glyph's id and its layer targets; for a font operation the glyph its arguments name, or null for none, with no layers. @type {{ id: string | null | undefined, on: string[] | null }[]} */
  const ranOn = [];
  /** @type {string | null} */
  let lastCreated = null;
  for (const step of steps) {
    try {
      checkStep(step);
      const def = registry.get(step.op);
      registry.admit(step.op);
      if (def.scope === 'font') {
        const named = step.args?.glyph;
        ranOn.push({ id: named == null ? null : glyphNamed(current, named)?.id, on: null });
        let r = def.fn(current, step.args ?? {}, { font: current, masterId });
        if (watch) {
          /** @type {Record<string, any>} */
          const up = {};
          for (const [n, g] of Object.entries(r.font.glyphs)) {
            const was = Object.hasOwn(current.glyphs, n) ? /** @type {any} */ (current.glyphs[n]) : null;
            if (was && was !== g && was.id && was.id === /** @type {any} */ (g).id) { const lift = watch.rose(was.id, was, g); if (lift) up[n] = atCounters(was, lift); }
          }
          if (Object.keys(up).length) {
            const at = { ...current, glyphs: { ...current.glyphs, ...up } };
            r = def.fn(at, step.args ?? {}, { font: at, masterId });
          }
        }
        current = r.font;
        warnings.push(...r.warnings);
        results.push({ op: step.op, ...r.info });
        gave.push(Object.fromEntries([r.info.created, Object.values(r.info.renamed ?? {}), r.info.restored].flatMap((names) => (Array.isArray(names) ? names : [])).map((n) => [n, glyphNamed(current, n)?.id])));
        for (const name of r.info.created ?? []) { created.push(name); lastCreated = name; }
        for (const [from, to] of /** @type {[string, string][]} */ (Object.entries(r.info.renamed ?? {}))) {
          renamed[from] = to;
          if (lastCreated === from) lastCreated = to;
          if (opts.defaultGlyph === from) opts = { ...opts, defaultGlyph: to };
        }
        continue;
      }
      const name = step.glyph ?? lastCreated ?? opts.defaultGlyph;
      const g = glyphNamed(current, name);
      if (!g || name == null) throw new Error(`No glyph ${name}. Create it first with createGlyph, or name an existing glyph.`);
      // A master this run added is named by its name or id only once it exists.
      const target = step.master != null && !g.layers[step.master] ? resolveTarget(current, step.master) ?? step.master : step.master;
      // A default that is only the layer in view ('m1~i1', opts.viewDefault) runs in the master for a glyph with no drawing there (#251).
      const fallback = opts.viewDefault && target == null && !targetLayer(g, masterId) ? masterOfTarget(masterId) : masterId;
      // Run again on a raised copy, it still reads other glyphs from current: only its own glyph's counters differ there, and it gets its layer itself.
      const run = (/** @type {Glyph} */ on) => runOnGlyph(registry, on, target ?? fallback, step, { allMasters: step.allMasters ?? opts.allMasters, env: { font: current, masterId } });
      let r = run(g);
      const gid = /** @type {any} */ (g).id, lift = gid ? watch?.rose(gid, g, r.glyph) : null;
      if (lift) r = run(atCounters(g, lift));
      ranOn.push({ id: gid, on: r.on });
      current = { ...current, glyphs: { ...current.glyphs, [name]: r.glyph } };
      warnings.push(...r.warnings.map((w) => ({ ...w, glyph: name })));
    } catch (err) {
      // A run that will be thrown away goes on, to find the starts of the other glyphs.
      if (!opts.onFail && !watch?.stale()) throw err;
      opts.onFail?.(step);
    }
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
  return { font: current, warnings, created, renamed, results, gave, ranOn };
}
