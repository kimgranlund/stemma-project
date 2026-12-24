// shape namespace: addRectangle, addEllipse, addStroke.
//
// Shapes add paths, so they are structural and run in every master. Any number
// may be one value or one per master, keyed by master name or id
// ({ Light: 40, Bold: 110 }), so one call draws compatible outlines with
// different weights.

import { makePath, normalizeStart, masterById } from '../core/model.js';
import { expandStroke, strokePlan } from '../core/stroke.js';
import { perMasterNumber } from './util.js';
/** @import { Registry } from '../core/registry.js' */

/**
 * The value of a number-or-per-master argument for one layer. An intermediate layer has the value under its own target
 * ('m1~i1') where there is one, and its master's otherwise: a paste gives each its own outline (#992).
 */
export function valueFor(v, layer, env, name, ctx) {
  if (typeof v === 'number') return v;
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    if (typeof v[env?.target] === 'number') return v[env.target];
    if (typeof v[layer.masterId] === 'number') return v[layer.masterId];
    const m = env?.font ? masterById(env.font, layer.masterId) : null;
    if (m && typeof v[m.name] === 'number') return v[m.name];
    ctx.fail(`${name} has no value for master ${m?.name ?? layer.masterId}; give one number, or one per master (${Object.keys(v).join(', ')} given)`);
  }
  ctx.fail(`${name} must be a number or one number per master`);
}

/** Resolve [x, y, type] points whose x and y may be per master. */
export function pointsFor(points, layer, env, ctx) {
  return points.map((pt, i) => {
    if (!Array.isArray(pt) || pt.length < 2) return ctx.fail(`points[${i}] must be [x, y] or [x, y, type]`);
    const [x, y, t] = pt;
    return t === undefined ? [valueFor(x, layer, env, `points[${i}][0]`, ctx), valueFor(y, layer, env, `points[${i}][1]`, ctx)]
      : [valueFor(x, layer, env, `points[${i}][0]`, ctx), valueFor(y, layer, env, `points[${i}][1]`, ctx), t];
  });
}

const CAPS = ['butt', 'square', 'round', 'horizontal', 'vertical'];

function strokeOptions(layer, args, env, ctx) {
  const points = pointsFor(args.points, layer, env, ctx);
  const nodeCount = points.filter((p) => p[2] !== 'o').length;
  let widths;
  if (args.widths !== undefined) {
    if (args.widths.length !== nodeCount) return ctx.fail(`widths has ${args.widths.length} values; the skeleton has ${nodeCount} nodes (handles do not count)`);
    widths = args.widths.map((w, i) => valueFor(w, layer, env, `widths[${i}]`, ctx));
  } else if (args.width !== undefined) {
    const w = valueFor(args.width, layer, env, 'width', ctx);
    widths = points.filter((p) => p[2] !== 'o').map(() => w);
  } else ctx.fail('give width (one number, or one per master) or widths (one per skeleton node)');
  const cap = Array.isArray(args.cap) ? args.cap : [args.cap ?? 'butt', args.cap ?? 'butt'];
  for (const c of cap) if (!CAPS.includes(c)) ctx.fail(`cap must be one of ${CAPS.join(', ')}, or [start, end]`);
  return { skeleton: { points, closed: !!args.closed }, widths, cap, join: args.join ?? 'miter' };
}

/** @param {Registry} registry */
export function register(registry) {
  registry.define({
    name: 'addRectangle',
    inverse: 'deletePath',
    namespace: 'shape',
    summary: 'Add a rectangle: one closed path of 4 corner nodes, counterclockwise, from its bottom-left corner (x, y), width and height.',
    args: {
      type: 'object',
      properties: { x: perMasterNumber, y: perMasterNumber, width: perMasterNumber, height: perMasterNumber },
      required: ['x', 'y', 'width', 'height'],
      additionalProperties: false,
    },
    effects: { structural: true },
    masters: 'all',
    strictMasters: true,
    example: { x: 60, y: 0, width: { Light: 40, Bold: 110 }, height: 700 },
    run(layer, args, ctx) {
      let [x, y, w, h] = ['x', 'y', 'width', 'height'].map((k) => valueFor(args[k], layer, ctx.env, k, ctx));
      if (w === 0 || h === 0) return ctx.fail('a rectangle needs a width and a height');
      if (w < 0) { x += w; w = -w; }
      if (h < 0) { y += h; h = -h; }
      const path = makePath(layer, { closed: true, points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] });
      layer.paths.push(path);
      return { created: [path.id] };
    },
  });

  registry.define({
    name: 'addEllipse',
    inverse: 'deletePath',
    namespace: 'shape',
    summary: 'Add an ellipse: one closed path of 4 smooth nodes at its extremes, counterclockwise from the bottom. squareness sets the handle length (0.552 is a circle; larger is squarer).',
    args: {
      type: 'object',
      properties: {
        cx: perMasterNumber, cy: perMasterNumber, rx: perMasterNumber, ry: perMasterNumber,
        squareness: { type: 'number', minimum: 0.3, maximum: 1 },
      },
      required: ['cx', 'cy', 'rx', 'ry'],
      additionalProperties: false,
    },
    effects: { structural: true },
    masters: 'all',
    strictMasters: true,
    example: { cx: 300, cy: 250, rx: 250, ry: 260 },
    run(layer, args, ctx) {
      const [cx, cy, rx0, ry0] = ['cx', 'cy', 'rx', 'ry'].map((k) => valueFor(args[k], layer, ctx.env, k, ctx));
      const rx = Math.abs(rx0), ry = Math.abs(ry0);
      if (rx === 0 || ry === 0) return ctx.fail('an ellipse needs both radii above 0');
      const k = args.squareness ?? 0.5523;
      const path = makePath(layer, { closed: true, points: [
        [cx, cy - ry, 'smooth'], [cx + k * rx, cy - ry, 'o'], [cx + rx, cy - k * ry, 'o'],
        [cx + rx, cy, 'smooth'], [cx + rx, cy + k * ry, 'o'], [cx + k * rx, cy + ry, 'o'],
        [cx, cy + ry, 'smooth'], [cx - k * rx, cy + ry, 'o'], [cx - rx, cy + k * ry, 'o'],
        [cx - rx, cy, 'smooth'], [cx - rx, cy - k * ry, 'o'], [cx - k * rx, cy - ry, 'o'],
      ] });
      layer.paths.push(path);
      return { created: [path.id] };
    },
  });

  registry.define({
    name: 'addStroke',
    inverse: 'deletePath',
    namespace: 'shape',
    summary: 'Add the outline of a stroke: a skeleton of [x, y, type] points (o for a handle, as in addPath) expanded to a width. width is one number or one per master; widths gives one per skeleton node, for contrast. cap: butt, square, round, horizontal or vertical (cut along y or x at the end), or [start, end]. join: miter (default), bevel or round. A closed skeleton gives an outer and an inner path.',
    args: {
      type: 'object',
      properties: {
        points: { type: 'array', minItems: 2, items: { type: 'array' }, description: 'The skeleton (the stroke\'s centre line); x and y may be one per master' },
        closed: { type: 'boolean' },
        width: perMasterNumber,
        widths: { type: 'array', items: perMasterNumber, description: 'One width per skeleton node; handles do not count' },
        cap: { anyOf: [{ enum: CAPS }, { type: 'array', items: { enum: CAPS }, minItems: 2 }] },
        join: { enum: ['miter', 'bevel', 'round'] },
        plan: { type: 'object', description: 'Set by Stemma: the joins and caps chosen in the master being edited, so every master gets the same structure' },
      },
      required: ['points'],
      additionalProperties: false,
    },
    effects: { structural: true },
    masters: 'all',
    strictMasters: true,
    example: { points: [[80, 0], [80, 700]], width: { Light: 40, Bold: 110 }, cap: 'horizontal' },
    // The joins and caps are chosen once, in the master being edited.
    resolveArgs(layer, args, env) {
      if (args.plan) return args;
      const ctx = { fail: (m) => { throw new Error(`addStroke: ${m}`); }, env };
      const o = strokeOptions(layer, args, env, ctx);
      // Every master's skeleton and widths, so a smooth node that kinks in any master is a corner in all.
      // A master the args give no value for is left out here; expanding it is what refuses it, naming it.
      const missing = { fail: () => { throw missing; } };
      const masters = (env?.font?.masters ?? []).flatMap((/** @type {{ id: string }} */ m) => {
        try { return [strokeOptions({ ...layer, masterId: m.id }, args, env, missing)]; } catch (err) { if (err === missing) return []; throw err; }
      });
      return { ...args, plan: strokePlan(o.skeleton, { ...o, masters: masters.length ? masters : undefined }) };
    },
    run(layer, args, ctx) {
      const o = strokeOptions(layer, args, ctx.env, ctx);
      let r;
      try { r = expandStroke(o.skeleton, { ...o, plan: args.plan }); }
      catch (err) { ctx.fail(err.message); }
      const created = [];
      for (const spec of r.paths) {
        const path = normalizeStart(makePath(layer, spec));
        layer.paths.push(path);
        created.push(path.id);
      }
      return { created };
    },
  });
}
