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
 *     run(draft, args, ctx)          // mutates a draft copy of the layer; ctx.warn(code, message, ids)
 *   }
 */
export function createRegistry() {
  const defs = new Map();

  function define(def) {
    if (!def.name || typeof def.run !== 'function') throw new Error('An operation needs a name and a run function');
    if (defs.has(def.name)) throw new Error(`Operation ${def.name} is already defined`);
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
        const warnings = [];
        const info = full.run(draft, args, makeCtx(warnings, env)) ?? {};
        return { layer: draft, undo: { op: full.name, args, before: layer }, warnings, info };
      };
    }
    defs.set(def.name, full);
    return full.fn;
  }

  function unknown(name) {
    const stem = String(name).toLowerCase().slice(0, 4);
    const near = [...defs.keys()].filter((k) => k.toLowerCase().includes(stem));
    return new OperationError(String(name), [`unknown operation${near.length ? `; did you mean ${near.join(', ')}?` : ''}`]);
  }

  function get(name) {
    const def = defs.get(name);
    if (!def) throw unknown(name);
    return def;
  }

  /** Apply one step { op, args } to a layer (or, for a font operation, to a font). */
  function apply(target, step, env) {
    return get(step.op).fn(target, step.args ?? {}, env);
  }

  function list() {
    return [...defs.values()].map(({ name, namespace, summary, effects, masters, scope }) => ({ name, namespace, summary, effects, masters, scope }));
  }

  /** Tool-style description for the agent: name, summary, JSON Schema, effects, example. */
  function describe(name) {
    const d = get(name);
    return { name: d.name, namespace: d.namespace, scope: d.scope, summary: d.summary, args: d.args, effects: d.effects, masters: d.masters, example: d.example };
  }

  return { define, apply, list, describe, get, has: (n) => defs.has(n), names: () => [...defs.keys()] };
}

/** The shared registry. src/ops/index.js registers the L0 operations on it. */
export const registry = createRegistry();
