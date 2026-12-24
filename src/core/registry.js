// The operation registry. Each operation is declared once: a pure JS
// function, a JSON Schema for its arguments and its effect hints. The canvas,
// the agent's tool list, the CLI and the workers all read this one registry,
// so a gesture, an agent step and a worker result are the same data:
//
//   step = { op: 'moveNodes', args: { ids: ['n3'], dx: 10, dy: 0 } }
//
// Every operation has the signature (layer, args) => { layer, undo, warnings, info }.
// The input layer is never mutated.

import { clone } from './model.js';
import { validate } from './schema.js';
import { canonicalJSON, textHash } from './digest.js';

/** @import { Font, Layer, OpContext } from './types.js' */

/**
 * The parts every operation definition shares. args is a JSON Schema; run's args arrive
 * already validated against it.
 * @typedef {object} OpDefBase
 * @property {string} name
 * @property {string} [namespace]
 * @property {string} [summary]
 * @property {Record<string, any>} [args]
 * @property {{ structural?: boolean, readOnly?: boolean, destructive?: boolean, idempotent?: boolean }} [effects]
 * @property {string[]} [needs] the surface capabilities the op cannot run without, as "workers" or "images:all" (src/surfaces/); most need none
 * @property {'all' | 'local'} [masters]
 * @property {boolean} [strictMasters] a master where it cannot run fails the whole step, instead of being skipped
 * @property {Record<string, any>} [example]
 * @property {string} [inverse]
 * @property {(string | { name: string, args?: Record<string, string> })[]} [aliases]
 * @property {Record<string, string>} [formerArgs] old argument names of this op that still work for one release: old -> new
 * @property {'line'} [agent] 'line' keeps the op out of the edit tool's list: the chat's agent runs it in a command line, and an MCP client or a web page not at all (edit in src/agent/editTools.js refuses by caller)
 */

/**
 * An operation on one layer: run changes a draft copy of it in place. resolveArgs, when there is
 * one, turns arguments read on the primary master's layer (a t on a segment, a shape's size) into
 * the arguments every master runs with. When the step runs through forAllMasters, layers holds every
 * layer it will run on, keyed by layer target ('m1', 'm1~s2', 'm1~i1'), and run finds its own target
 * in ctx.env.target, so an op can plan across layers once and each layer take its part (#483).
 * @typedef {OpDefBase & {
 *   scope?: 'layer',
 *   run: (layer: Layer, args: Record<string, any>, ctx: OpContext) => any,
 *   resolveArgs?: (layer: Layer, args: Record<string, any>, env?: Record<string, any>, layers?: Record<string, Layer>) => Record<string, any>,
 * }} LayerOpDef
 */

/**
 * An operation on the font, which may add, replace or remove glyphs.
 * @typedef {OpDefBase & { scope: 'font', run: (font: Font, args: Record<string, any>, ctx: OpContext) => any }} FontOpDef
 */

/** @typedef {LayerOpDef | FontOpDef} OpDef */

/** What createRegistry returns; an op module's register takes it. @typedef {ReturnType<typeof createRegistry>} Registry */

/** A warning an op gives through ctx.warn, or the registry gives for an old name. @typedef {{ code: string, message: string, ids: string[], op?: string }} OpWarning */

/** A step as the registry reads it: the op's name, old or new, and its arguments. @typedef {{ op: string, args?: Record<string, any> }} RegistryStep */

/** What a layer op's callable returns: the new layer, how to undo, the warnings and what run returned. @typedef {{ layer: Layer, undo: { op: string, args: Record<string, any>, before: Layer }, warnings: OpWarning[], info: Record<string, any> }} LayerResult */
/** What a font op's callable returns: the new font, how to undo, the warnings and what run returned. @typedef {{ font: Font, undo: { op: string, args: Record<string, any>, before: Font }, warnings: OpWarning[], info: Record<string, any> }} FontResult */

/**
 * A definition as the registry keeps it, every default filled in.
 * @typedef {OpDefBase & {
 *   namespace: string, summary: string, args: Record<string, any>, masters: 'all' | 'local', needs: string[],
 *   effects: { structural: boolean, readOnly: boolean, destructive: boolean, idempotent: boolean },
 * }} RegisteredBase
 */
/**
 * A layer op as kept: fn validates the arguments, runs the op on a copy of the layer and returns a LayerResult.
 * @typedef {RegisteredBase & {
 *   scope: 'layer',
 *   run: (layer: Layer, args: Record<string, any>, ctx: OpContext) => any,
 *   resolveArgs?: (layer: Layer, args: Record<string, any>, env?: Record<string, any>, layers?: Record<string, Layer>) => Record<string, any>,
 *   fn: (layer: Layer, args?: Record<string, any>, env?: Record<string, any>) => LayerResult,
 * }} RegisteredLayerOp
 */
/**
 * A font op as kept: fn runs on a copy of the font whose glyphs map is new and returns a FontResult.
 * @typedef {RegisteredBase & {
 *   scope: 'font',
 *   run: (font: Font, args: Record<string, any>, ctx: OpContext) => any,
 *   fn: (font: Font, args?: Record<string, any>, env?: Record<string, any>) => FontResult,
 * }} RegisteredFontOp
 */
/** @typedef {RegisteredLayerOp | RegisteredFontOp} RegisteredOp */

export class OperationError extends Error {
  /**
   * @param {string} op
   * @param {string[]} problems
   * @param {Record<string, any>} [example]
   */
  constructor(op, problems, example) {
    const lines = [`${op}: ${problems.join('; ')}`];
    if (example) lines.push(`Example: ${JSON.stringify(example)}`);
    super(lines.join('\n'));
    this.name = 'OperationError';
    this.op = op;
    this.problems = problems;
    this.example = example;
  }
}

/**
 * Create a registry. Definitions:
 *   {
 *     name, namespace, summary,
 *     args: JSON Schema,
 *     effects: { structural, readOnly, destructive, idempotent },
 *     needs: ['images:all']          // surface capabilities it cannot run without (src/surfaces/); default none
 *     masters: 'all' | 'local'      // default master scope when masters exist
 *     scope: 'layer' | 'font'        // a font operation adds, renames or removes glyphs

 *     example: { ...args },
 *     inverse: 'deletePath'          // the op that takes out what this one adds (add, insert, create, attach)
 *     aliases: [{ name, args }]      // old names that still work for one release; args maps old argument names to new
 *     formerArgs: { old: 'new' }     // old argument names of the op under its own name, for one release
 *     run(draft, args, ctx)          // mutates a draft copy of the layer; ctx.warn(code, message, ids)
 *     resolveArgs(layer, args, env, layers)  // optional: arguments resolved once, on the primary master's layer; layers: every layer the step runs on, by target
 *   }
 *
 * Calling an op by an old name, or with an old argument name, works and adds a 'renamed' warning to the step's result,
 * so saved transcripts and skills replay while they are updated.
 */
/**
 * An op refused before it runs because the surface lacks what it needs (src/surfaces/): nothing was
 * changed, and the message says what is missing and where the op would run.
 */
export class SurfaceRefusal extends OperationError {
  /**
   * @param {string} op
   * @param {string} problem
   * @param {string[]} missing the needs the surface does not meet
   */
  constructor(op, problem, missing) {
    super(op, [problem]);
    this.missing = missing;
    // Kept as OperationError, so every caller that tells a refusal from a crash by name still does.
    this.name = 'OperationError';
  }
}

/**
 * @typedef {(op: string, needs: readonly string[]) => { problem: string, missing: string[] } | null} SurfaceGate
 * Asked before an op with needs runs; null lets it run. The kernel passes the surfaces' refusal (src/surfaces/).
 */

/**
 * @param {{ gate?: SurfaceGate }} [options] gate: asked before every op that declares needs
 */
export function createRegistry({ gate } = {}) {
  /** @type {Map<string, RegisteredOp>} */
  const defs = new Map();

  /**
   * Ask the surface whether an op may run; throws SurfaceRefusal when it may not. An op with no needs
   * (most) costs nothing.
   * @param {{ name: string, needs: string[] }} def
   */
  const admitOp = (def) => {
    if (!def.needs.length || !gate) return;
    const no = gate(def.name, def.needs);
    if (no) throw new SurfaceRefusal(def.name, no.problem, no.missing);
  };
  /** @type {Map<string, { to: string, args: Record<string, string> }>} */
  const aliases = new Map(); // old name -> { to, args: { oldArg: newArg } }

  /**
   * @param {OpDef} def
   * @returns {RegisteredOp['fn']}
   */
  function define(def) {
    if (!def.name || typeof def.run !== 'function') throw new Error('An operation needs a name and a run function');
    if (defs.has(def.name)) throw new Error(`Operation ${def.name} is already defined`);
    if (def.needs !== undefined && (!Array.isArray(def.needs) || !def.needs.every((n) => typeof n === 'string'))) throw new Error(`Operation ${def.name}: needs is a list of surface capabilities, as ["images:all"], not ${JSON.stringify(def.needs)}`);
    const formerArgs = def.formerArgs ?? {};
    const full = {
      namespace: 'node',
      summary: '',
      args: { type: 'object', properties: {} },
      masters: /** @type {'all' | 'local'} */ ('local'),
      scope: /** @type {'layer' | 'font'} */ ('layer'),
      ...def,
      needs: [...(def.needs ?? [])],
      effects: { structural: false, readOnly: false, destructive: false, idempotent: false, ...def.effects },
    };
    /** @param {Record<string, any>} args */
    const check = (args) => {
      const problems = validate(full.args, args);
      if (problems.length) throw new OperationError(full.name, problems, full.example);
    };
    // Old argument names (formerArgs) work wherever the op runs, with a 'renamed' warning,
    // so saved history, proposals and recorded runs replay; apply() rewrites them first.
    const former = Object.entries(formerArgs);
    /** @type {(args: Record<string, any>, warnings: OpWarning[]) => Record<string, any>} */
    const upgrade = (args, warnings) => {
      const moved = former.filter(([k]) => k in args);
      if (!moved.length) return args;
      const both = moved.filter(([k, v]) => k !== v && v in args);
      if (both.length) throw new OperationError(full.name, both.map(([k, v]) => `${k} and ${v} name the same argument; give only ${v}`), full.example);
      warnings.push({ code: 'renamed', message: `${full.name}: ${moved.map(([k, v]) => `${k} is now ${v}`).join(', ')}; the old argument name works until the next release`, ids: [], op: full.name });
      return Object.fromEntries(Object.entries(args).map(([k, v]) => [formerArgs[k] ?? k, v]));
    };
    /** @type {(warnings: OpWarning[], env: Record<string, any> | undefined) => OpContext} */
    const makeCtx = (warnings, env) => ({
      env: env ?? {},
      warn(code, message, ids = []) { warnings.push({ code, message, ids, op: full.name }); },
      fail(message) { throw new OperationError(full.name, [message], full.example); },
    });
    // The surface is asked before anything else, so an op it cannot run is refused whole, never midway.
    // An op with no needs (most) costs nothing here.
    const admit = () => admitOp(full);
    /** @type {RegisteredOp} */
    let registered;
    if (full.scope === 'font') {
      const run = /** @type {FontOpDef['run']} */ (full.run);
      // A font operation: (font, args, env) => { font, undo, warnings, info }. It runs on a
      // copy whose glyphs map is new, so it may add, replace or remove glyphs; it must
      // replace a glyph object rather than change it in place.
      /** @type {RegisteredFontOp['fn']} */
      const fn = (font, args = {}, env) => {
        /** @type {OpWarning[]} */
        const warnings = [];
        admit();
        args = upgrade(args, warnings);
        check(args);
        const draft = { ...font, glyphs: { ...font.glyphs } };
        const info = run(draft, args, makeCtx(warnings, env)) ?? {};
        return { font: draft, undo: { op: full.name, args, before: font }, warnings, info };
      };
      registered = { ...full, scope: 'font', run, fn };
    } else {
      // The callable operation: (layer, args, env) => result. env carries read-only
      // context such as the font, for operations that need other glyphs.
      const run = /** @type {LayerOpDef['run']} */ (full.run);
      /** @type {RegisteredLayerOp['fn']} */
      const fn = (layer, args = {}, env) => {
        /** @type {OpWarning[]} */
        const warnings = [];
        admit();
        args = upgrade(args, warnings);
        check(args);
        const draft = clone(layer);
        const info = run(draft, args, makeCtx(warnings, env)) ?? {};
        return { layer: draft, undo: { op: full.name, args, before: layer }, warnings, info };
      };
      registered = { ...full, scope: 'layer', run, fn };
    }
    defs.set(def.name, registered);
    for (const a of def.aliases ?? []) {
      const alias = typeof a === 'string' ? { name: a, args: {} } : { args: {}, ...a };
      if (defs.has(alias.name) || aliases.has(alias.name)) throw new Error(`Operation name ${alias.name} is already taken`);
      aliases.set(alias.name, { to: def.name, args: alias.args });
    }
    return registered.fn;
  }

  /**
   * Old argument name -> new, for an op called by this name (an alias's map, or the op's own formerArgs).
   * @param {string} name
   * @returns {Record<string, string>}
   */
  function argMap(name) {
    const a = aliases.get(name);
    return a ? { ...defs.get(a.to)?.formerArgs, ...a.args } : defs.get(name)?.formerArgs ?? {};
  }

  /**
   * The step with an old op name or argument names rewritten, and the warning to add; null when nothing is old.
   * @template {RegistryStep} S
   * @param {S} step
   * @returns {{ step: S, warning: OpWarning } | null}
   */
  function renamed(step) {
    const a = aliases.get(step.op);
    const map = argMap(step.op);
    const given = step.args ?? {};
    const moved = Object.entries(map).filter(([k]) => k in given);
    if (!a && !moved.length) return null;
    const to = a?.to ?? step.op;
    const both = moved.filter(([k, v]) => k !== v && v in given);
    if (both.length) throw new OperationError(to, both.map(([k, v]) => `${k} and ${v} name the same argument; give only ${v}`));
    const args = Object.fromEntries(Object.entries(given).map(([k, v]) => [map[k] ?? k, v]));
    const what = moved.map(([k, v]) => `${k} is now ${v}`).join(', ');
    const message = a
      ? `${step.op} is now ${to}${what ? ` (${what})` : ''}; the old name works until the next release`
      : `${to}: ${what}; the old argument name works until the next release`;
    return { step: { ...step, op: to, args }, warning: { code: 'renamed', message, ids: [], op: to } };
  }

  /** @param {string} name */
  function unknown(name) {
    const stem = String(name).toLowerCase().slice(0, 4);
    const near = [...defs.keys()].filter((k) => k.toLowerCase().includes(stem));
    return new OperationError(String(name), [`unknown operation${near.length ? `; did you mean ${near.join(', ')}?` : ''}`]);
  }

  /**
   * @param {string} name an op name, old or new
   * @returns {RegisteredOp}
   */
  function get(name) {
    const to = aliases.get(name)?.to;
    const def = defs.get(name) ?? (to ? defs.get(to) : undefined);
    if (!def) throw unknown(name);
    return def;
  }

  /**
   * Apply one step { op, args } to a layer (or, for a font operation, to a font). An old name works, with a warning.
   * @template {Layer | Font} T
   * @param {T} target a layer for a layer op, the font for a font op
   * @param {RegistryStep} step
   * @param {Record<string, any>} [env]
   * @returns {T extends Font ? FontResult : LayerResult}
   */
  function apply(target, step, env) {
    const r = renamed(step);
    const def = get(r ? r.step.op : step.op);
    const args = (r ? r.step.args : step.args) ?? {};
    // The scope says which callable this is; the caller passes the matching target.
    const result = def.scope === 'font' ? def.fn(/** @type {Font} */ (target), args, env) : def.fn(/** @type {Layer} */ (target), args, env);
    return /** @type {any} */ (r ? { ...result, warnings: [r.warning, ...result.warnings] } : result);
  }

  function list() {
    return [...defs.values()].map(({ name, namespace, summary, effects, masters, scope, inverse }) => ({ name, namespace, summary, effects, masters, scope, inverse }));
  }

  /**
   * Tool-style description for the agent: name, summary, JSON Schema, effects, example.
   * @param {string} name
   */
  function describe(name) {
    const d = get(name);
    return { name: d.name, namespace: d.namespace, scope: d.scope, summary: d.summary, args: d.args, effects: d.effects, masters: d.masters, example: d.example, ...(d.inverse ? { inverse: d.inverse } : {}), ...(d.needs.length ? { needs: d.needs } : {}) };
  }

  /**
   * Each op's version: a short hash of its scope, its argument schema and the old spellings it still
   * takes (its aliases with their argument maps, its formerArgs), so a saved script can tell which of
   * the ops it used read its lines differently now, including when an old spelling is dropped. The
   * order of `required` does not count. names: only these ops (an old name counts as its op);
   * default every op.
   * @param {string[]} [names]
   * @returns {Record<string, string>}
   */
  function opVersions(names) {
    const pick = names ? [...new Set(names.filter((n) => defs.has(n) || aliases.has(n)).map((n) => aliases.get(n)?.to ?? n))].sort() : [...defs.keys()].sort();
    return Object.fromEntries(pick.map((n) => {
      const d = /** @type {RegisteredOp} */ (defs.get(n));
      const spellings = [...aliases].filter(([, a]) => a.to === n).map(([old, a]) => [old, a.args]).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
      const shape = { scope: d.scope, args: sortRequired(d.args), formerArgs: d.formerArgs ?? {}, aliases: spellings };
      return [n, /** @type {string} */ (textHash(canonicalJSON(shape)))];
    }));
  }

  /** The op set's version: a short hash of every op's name with its version, whatever order they were defined in. */
  function version() {
    return /** @type {string} */ (textHash(Object.entries(opVersions()).map(([n, v]) => `${n}=${v}`).join('\n')));
  }

  return {
    define, apply, list, describe, get, renamed, opVersions, version,
    /** Refuse an op, by any of its names, that the surface cannot serve, before a caller resolves its arguments or loops over masters. */
    admit: (/** @type {string} */ n) => admitOp(get(n)),
    has: (/** @type {string} */ n) => defs.has(n) || aliases.has(n),
    names: () => [...defs.keys()],
    /** The current name for an op name, old or new. */
    canonical: (/** @type {string} */ n) => (defs.has(n) ? n : aliases.get(n)?.to ?? n),
    aliases: () => Object.fromEntries([...aliases].map(([k, v]) => [k, v.to])),
    /** The current name of argument key when op is called by an old name, or key is an old argument name. */
    argName: (/** @type {string} */ op, /** @type {string} */ key) => argMap(op)[key] ?? key,
  };
}

/**
 * A schema with every `required` list sorted, at any depth: the order names are listed in changes nothing.
 * @param {any} schema
 * @returns {any}
 */
function sortRequired(schema) {
  if (Array.isArray(schema)) return schema.map(sortRequired);
  if (!schema || typeof schema !== 'object') return schema;
  return Object.fromEntries(Object.entries(schema).map(([k, v]) => [k, k === 'required' && Array.isArray(v) ? [...v].sort() : sortRequired(v)]));
}
