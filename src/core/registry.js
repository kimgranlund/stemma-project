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
 * @property {'all' | 'local'} [masters]
 * @property {boolean} [strictMasters] a master where it cannot run fails the whole step, instead of being skipped
 * @property {Record<string, any>} [example]
 * @property {string} [inverse]
 * @property {(string | { name: string, args?: Record<string, string> })[]} [aliases]
 */

/**
 * An operation on one layer: run changes a draft copy of it in place. resolveArgs, when there is
 * one, turns arguments read on the primary master's layer (a t on a segment, a shape's size) into
 * the arguments every master runs with.
 * @typedef {OpDefBase & {
 *   scope?: 'layer',
 *   run: (layer: Layer, args: Record<string, any>, ctx: OpContext) => any,
 *   resolveArgs?: (layer: Layer, args: Record<string, any>, env?: Record<string, any>) => Record<string, any>,
 * }} LayerOpDef
 */

/**
 * An operation on the font, which may add, replace or remove glyphs.
 * @typedef {OpDefBase & { scope: 'font', run: (font: Font, args: Record<string, any>, ctx: OpContext) => any }} FontOpDef
 */

/** @typedef {LayerOpDef | FontOpDef} OpDef */

/** What createRegistry returns; an op module's register takes it. @typedef {ReturnType<typeof createRegistry>} Registry */

export class OperationError extends Error {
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
 *     masters: 'all' | 'local'      // default master scope when masters exist
 *     scope: 'layer' | 'font'        // a font operation adds, renames or removes glyphs

 *     example: { ...args },
 *     inverse: 'deletePath'          // the op that takes out what this one adds (add, insert, create, attach)
 *     aliases: [{ name, args }]      // old names that still work for one release; args maps old argument names to new
 *     run(draft, args, ctx)          // mutates a draft copy of the layer; ctx.warn(code, message, ids)
 *     resolveArgs(layer, args, env)  // optional: arguments resolved once, on the primary master's layer
 *   }
 *
 * Calling an op by an old name works and adds a 'renamed' warning to the step's result,
 * so saved transcripts and skills replay while they are updated.
 */
export function createRegistry() {
  const defs = new Map();
  const aliases = new Map(); // old name -> { to, args: { oldArg: newArg } }

  /** @param {OpDef} def */
  function define(def) {
    if (!def.name || typeof def.run !== 'function') throw new Error('An operation needs a name and a run function');
    if (defs.has(def.name)) throw new Error(`Operation ${def.name} is already defined`);
    /** @type {any} */
    const full = {
      namespace: 'node',
      summary: '',
      args: { type: 'object', properties: {} },
      effects: { structural: false, readOnly: false, destructive: false, idempotent: false },
      masters: 'local',
      scope: 'layer',
      ...def,
    };
    full.effects = { structural: false, readOnly: false, destructive: false, idempotent: false, ...def.effects };
    const check = (args) => {
      const problems = validate(full.args, args);
      if (problems.length) throw new OperationError(full.name, problems, full.example);
    };
    /** @type {(warnings: any[], env: any) => OpContext} */
    const makeCtx = (warnings, env) => ({
      env: env ?? {},
      warn(code, message, ids = []) { warnings.push({ code, message, ids, op: full.name }); },
      fail(message) { throw new OperationError(full.name, [message], full.example); },
    });
    if (full.scope === 'font') {
      // A font operation: (font, args, env) => { font, undo, warnings, info }. It runs on a
      // copy whose glyphs map is new, so it may add, replace or remove glyphs; it must
      // replace a glyph object rather than change it in place.
      full.fn = (font, args = {}, env) => {
        check(args);
        const draft = { ...font, glyphs: { ...font.glyphs } };
        /** @type {any[]} */
        const warnings = [];
        const info = full.run(draft, args, makeCtx(warnings, env)) ?? {};
        return { font: draft, undo: { op: full.name, args, before: font }, warnings, info };
      };
    } else {
      // The callable operation: (layer, args, env) => result. env carries read-only
      // context such as the font, for operations that need other glyphs.
      full.fn = (layer, args = {}, env) => {
        check(args);
        const draft = clone(layer);
        /** @type {any[]} */
        const warnings = [];
        const info = full.run(draft, args, makeCtx(warnings, env)) ?? {};
        return { layer: draft, undo: { op: full.name, args, before: layer }, warnings, info };
      };
    }
    defs.set(def.name, full);
    for (const a of def.aliases ?? []) {
      const alias = typeof a === 'string' ? { name: a, args: {} } : { args: {}, ...a };
      if (defs.has(alias.name) || aliases.has(alias.name)) throw new Error(`Operation name ${alias.name} is already taken`);
      aliases.set(alias.name, { to: def.name, args: alias.args });
    }
    return full.fn;
  }

  /** The step with an old op name or argument names rewritten, and the warning to add; null when nothing is old. */
  function renamed(step) {
    const a = aliases.get(step.op);
    if (!a) return null;
    const args = Object.fromEntries(Object.entries(step.args ?? {}).map(([k, v]) => [a.args[k] ?? k, v]));
    const moved = Object.entries(a.args).filter(([k]) => k in (step.args ?? {})).map(([k, v]) => `${k} is now ${v}`);
    const message = `${step.op} is now ${a.to}${moved.length ? ` (${moved.join(', ')})` : ''}; the old name works until the next release`;
    return { step: { ...step, op: a.to, args }, warning: { code: 'renamed', message, ids: [], op: a.to } };
  }

  function unknown(name) {
    const stem = String(name).toLowerCase().slice(0, 4);
    const near = [...defs.keys()].filter((k) => k.toLowerCase().includes(stem));
    return new OperationError(String(name), [`unknown operation${near.length ? `; did you mean ${near.join(', ')}?` : ''}`]);
  }

  function get(name) {
    const def = defs.get(name) ?? defs.get(aliases.get(name)?.to);
    if (!def) throw unknown(name);
    return def;
  }

  /** Apply one step { op, args } to a layer (or, for a font operation, to a font). An old name works, with a warning. */
  function apply(target, step, env) {
    const r = renamed(step);
    if (!r) return get(step.op).fn(target, step.args ?? {}, env);
    const result = get(r.step.op).fn(target, r.step.args ?? {}, env);
    return { ...result, warnings: [r.warning, ...result.warnings] };
  }

  function list() {
    return [...defs.values()].map(({ name, namespace, summary, effects, masters, scope, inverse }) => ({ name, namespace, summary, effects, masters, scope, inverse }));
  }

  /** Tool-style description for the agent: name, summary, JSON Schema, effects, example. */
  function describe(name) {
    const d = get(name);
    return { name: d.name, namespace: d.namespace, scope: d.scope, summary: d.summary, args: d.args, effects: d.effects, masters: d.masters, example: d.example, ...(d.inverse ? { inverse: d.inverse } : {}) };
  }

  return {
    define, apply, list, describe, get, renamed,
    has: (n) => defs.has(n) || aliases.has(n),
    names: () => [...defs.keys()],
    /** The current name for an op name, old or new. */
    canonical: (n) => (defs.has(n) ? n : aliases.get(n)?.to ?? n),
    aliases: () => Object.fromEntries([...aliases].map(([k, v]) => [k, v.to])),
    /** The current name of argument key when op is called by an old name. */
    argName: (op, key) => aliases.get(op)?.args[key] ?? key,
  };
}

/** The shared registry. src/ops/index.js registers the L0 operations on it. */
export const registry = createRegistry();
