// treatment namespace: attachTreatment, detachTreatment, bakeTreatments, deleteHatchMark, removeOverlap
//
// Treatments are stored on the layer and drawn live; these operations add,
// remove and bake them, so a treatment goes through the same proposals, undo
// and master scope as every other edit. removeOverlap is the path boolean
// union; the agent's removeOverlap becomes a proposal (settings.agent.alwaysPropose, src/core/policy.js).

import { S, validate } from '../core/schema.js';
import { localId, findPoint, findPath, segmentById, masterOfTarget, masterById } from '../core/model.js';
import { pathOps, inkOutline } from '../pathops/index.js';
import { treatments, bakeLayer, targetId, junctionCrossings, treatmentEnv, SOURCED } from './index.js';
import { shapePaths } from './fillLines.js';

const target = {
  description: "What the treatment is attached to: { node: 'n18' } for a corner node, { junction: 'nx7x22' } for the corner where two overlapping outlines cross, { ending: 's3' } for a stroke ending (a serif), or { shape: '*' } / { shape: 'p2' } for the whole glyph or one path (a line-fill)",
  anyOf: [
    { type: 'object', properties: { shape: { type: 'string' } }, required: ['shape'], additionalProperties: false },
    { type: 'object', properties: { ending: { type: 'string' } }, required: ['ending'], additionalProperties: false },
    { type: 'object', properties: { node: { type: 'string' } }, required: ['node'], additionalProperties: false },
    { type: 'object', properties: { junction: { type: 'string' } }, required: ['junction'], additionalProperties: false },
  ],
};

const env = {
  type: 'object',
  description: 'Font context for lengths: { unitsPerEm, masters: { m1: { id, name } }, defaults: { inkTrap: {...} } }. The session fills it in.',
};

function localTarget(t) {
  if (t.shape != null) return { shape: t.shape === '*' ? '*' : localId(t.shape) };
  if (t.ending != null) return { ending: localId(t.ending) };
  return t.node != null ? { node: localId(t.node) } : { junction: localId(t.junction) };
}

/**
 * The ids of the paths a treatment target sits on or, for a shape, replaces. A junction is
 * where two paths cross, so it counts as on every closed path.
 * @param {any} layer @param {any} target
 * @returns {Set<string>}
 */
function coveredPaths(layer, target) {
  if (target?.shape != null) {
    const r = shapePaths(layer, target.shape);
    return new Set('paths' in r ? r.paths.map((/** @type {any} */ p) => p.id) : []);
  }
  if (target?.node != null) { const hit = findPoint(layer, target.node); return new Set(hit ? [hit.path.id] : []); }
  if (target?.ending != null) { const hit = segmentById(layer, target.ending); return new Set(hit ? [hit.path.id] : []); }
  return new Set(layer.paths.filter((/** @type {any} */ p) => p.closed).map((/** @type {any} */ p) => p.id));
}

/**
 * Why treatments cannot be baked: the profile or head glyph one draws from holds a number that is not finite, in any
 * master, so every master refuses alike. Null when they can.
 * @param {any[]} list @param {Record<string, any> | undefined} glyphs @param {any} font
 * @returns {string | null}
 */
function badSource(list, glyphs, font) {
  for (const t of list) {
    if (!glyphs || !SOURCED.has(t.type)) continue;
    const g = Object.values(glyphs).find((x) => x.id && x.id === t.params?.source) ?? glyphs[t.params?.source];
    const drawn = Object.fromEntries(Object.entries(g?.layers ?? {}).map(([id, l]) => [(font?.masters && masterById(font, id)?.name) ?? id, { paths: l.paths, anchors: l.anchors }]));
    const [problem] = validate(null, drawn, g?.name);
    if (problem) return `cannot bake ${t.id}, which draws from ${g.name}: ${problem}. Mend ${g.name} first, or remove ${t.id} with detachTreatment ids=${t.id}`;
  }
  return null;
}

export function register(registry) {
  registry.define({
    name: 'attachTreatment',
    inverse: 'detachTreatment',
    namespace: 'treatment',
    summary: 'Attach a live treatment (inkTrap on a corner or junction, serif on a stroke ending). The outline is not changed; the treatment is drawn and re-applied on every edit until it is baked.',
    args: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Treatment id such as t3; allocated when omitted' },
        type: { type: 'string', enum: Object.keys(treatments) },
        target,
        params: { type: 'object', description: 'Only the params this request sets; the rest come from the font defaults' },
      },
      required: ['type', 'target'],
      additionalProperties: false,
    },
    effects: { structural: false, idempotent: true },
    masters: 'all',
    example: { type: 'inkTrap', target: { node: 'n19' }, params: { depth: '0.5stem' } },
    run(layer, { id, type, target: tg, params = {} }, ctx) {
      const tgt = localTarget(tg);
      // A treatment goes on the kind of target it draws from: a shape treatment on a whole glyph or path,
      // the others on a corner or an ending, never a shape (#295).
      const kind = /** @type {Record<string, { targetKind?: string }>} */ (treatments)[type]?.targetKind;
      const wantsShape = kind === 'shape';
      if (wantsShape && tgt.shape == null) ctx.fail(`${type} goes on a shape: { shape: '*' } for the whole glyph or { shape: 'p2' } for one path`);
      if (!wantsShape && tgt.shape != null) ctx.fail(`${type} goes on ${kind === 'ending' ? 'a stroke ending' : kind === 'end' ? 'an open path\'s end' : 'a corner'}, not a shape; cuts lists where it can go`);
      const list = layer.treatments ?? [];
      // A junction records how often its two segments cross now, so a later change in that
      // count makes it ambiguous rather than moving it to another crossing (#98).
      const crossings = tgt.junction != null ? junctionCrossings(inkOutline(layer).source, tgt.junction) : null;
      const same = list.find((t) => t.type === type && targetId(t.target) === targetId(tgt));
      if (same) {
        same.params = { ...params };
        const was = same.crossings;
        if (crossings != null) same.crossings = crossings;
        const settled = typeof was === 'number' && crossings != null && was !== crossings
          ? `; it was ambiguous (its segments crossed ${was} times, now ${crossings}) and is now attached to the crossing ${targetId(tgt)} names today` : '';
        ctx.warn('treatmentReplaced', `${targetId(tgt)} already had ${type} ${same.id}; its params were replaced${settled}`, [same.id]);
        layer.treatments = list;
        return { id: same.id, replaced: true };
      }
      // A new treatment needs its target on this layer: one stored on nothing draws nothing and reports success.
      // A shape is the layer's own closed paths ('*') or one of them; components are not part of it.
      if (tgt.shape === '*' && !layer.paths.some((/** @type {any} */ p) => p.closed)) ctx.fail(`this layer has no closed path of its own for a shape treatment to draw from${layer.components?.length ? '; its outline comes from components, so decompose it first' : ''}`);
      if (tgt.shape != null && tgt.shape !== '*') {
        const hit = findPath(layer, tgt.shape);
        if (!hit) ctx.fail(`no path ${tgt.shape} on this layer; a shape is '*' for the whole glyph or a path id such as p2`);
        else if (!hit.path.closed) ctx.fail(`${tgt.shape} is an open path; a shape treatment draws from a closed one`);
      }
      if (tgt.node != null && findPoint(layer, tgt.node)?.point.kind !== 'node') ctx.fail(`no node ${tgt.node} on this layer; cuts lists the corners a treatment can go on`);
      if (tgt.ending != null && !segmentById(layer, tgt.ending)) ctx.fail(`no segment ${tgt.ending} on this layer; a stroke ending is named by its segment, such as s3`);
      // After removeOverlap a junction id names an ordinary node, and the trap goes on that node.
      if (tgt.junction != null && crossings == null && findPoint(layer, tgt.junction)?.point.kind !== 'node') ctx.fail(`no junction ${tgt.junction} where this layer's outlines cross; cuts lists the junctions there are`);
      // A shape treatment draws from the paths it covers (a line-fill replaces them, an inline cuts
      // into them), so it and another treatment on those paths cannot both be drawn: the one drawn
      // first would be thrown away or cut through (#295, #461).
      const mine = coveredPaths(layer, tgt);
      const clash = list.find((/** @type {any} */ t) => (t.target?.shape != null || tgt.shape != null) && [...coveredPaths(layer, t.target)].some((pid) => mine.has(pid)));
      const does = (/** @type {string} */ ty) => (ty === 'inline' ? 'cuts into' : 'replaces');
      if (clash) ctx.fail(`${clash.id} (${clash.type}) already sits on ${[...coveredPaths(layer, clash.target)].filter((pid) => mine.has(pid)).join(', ')}, which ${tgt.shape != null ? `this ${type} ${does(type)}` : `its ${clash.type} ${does(clash.type)}`}; detach or bake ${clash.id} first`);
      if (!id) {
        const used = new Set(list.map((t) => t.id));
        let k = list.length + 1;
        while (used.has(`t${k}`)) k++;
        id = `t${k}`;
      } else if (list.some((t) => t.id === id)) ctx.fail(`treatment id ${id} is already used on this layer`);
      layer.treatments = [...list, { id, type, target: tgt, params: { ...params }, ...(crossings != null ? { crossings } : {}) }];
      return { id };
    },
  });

  registry.define({
    name: 'detachTreatment',
    namespace: 'treatment',
    summary: 'Remove live treatments by id. The outline goes back to its untreated shape.',
    args: { type: 'object', properties: { ids: S.ids }, required: ['ids'], additionalProperties: false },
    effects: { structural: false, idempotent: true },
    masters: 'all',
    example: { ids: ['t1'] },
    run(layer, { ids }, ctx) {
      const list = layer.treatments ?? [];
      const missing = ids.filter((id) => !list.some((t) => t.id === id));
      if (missing.length === ids.length) ctx.fail(`no treatment ${missing.join(', ')} on this layer. Treatments: ${list.map((t) => t.id).join(', ') || 'none'}`);
      if (missing.length) ctx.warn('missingTreatment', `no treatment ${missing.join(', ')}`, missing);
      layer.treatments = list.filter((t) => !ids.includes(t.id));
      if (!layer.treatments.length) delete layer.treatments;
      return { removed: ids.filter((id) => !missing.includes(id)) };
    },
  });

  registry.define({
    name: 'setTreatmentParams',
    namespace: 'treatment',
    summary: 'Change some params of a live treatment and keep the rest: set merges into the params it already overrides, clear removes overrides so those params follow the font defaults again.',
    args: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The treatment, such as t3' },
        set: { type: 'object', description: 'Params to override, such as { depth: 40 }; the others are kept' },
        clear: { type: 'array', items: { type: 'string' }, description: 'Params to stop overriding, such as ["aperture"]' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    effects: { structural: false, idempotent: true },
    masters: 'all',
    example: { id: 't1', set: { depth: 40 }, clear: ['aperture'] },
    run(layer, { id, set = {}, clear = [] }, ctx) {
      const list = layer.treatments ?? [];
      const t = list.find((x) => x.id === id);
      if (!t) ctx.fail(`no treatment ${id} on this layer. Treatments: ${list.map((x) => x.id).join(', ') || 'none'}`);
      const both = clear.filter((k) => k in set);
      if (both.length) ctx.fail(`${both.join(', ')} is both set and cleared`);
      const params = { ...(t.params ?? {}), ...set };
      for (const k of clear) delete params[k];
      layer.treatments = list.map((x) => (x === t ? { ...t, params } : x));
      return { id, set: Object.keys(set), cleared: clear.filter((k) => k in (t.params ?? {})) };
    },
  });

  registry.define({
    name: 'bakeTreatments',
    namespace: 'treatment',
    summary: 'Turn live treatments into ordinary nodes (all of them, or ids). Baking a junction treatment removes overlap first. Export always bakes.',
    args: { type: 'object', properties: { ids: S.ids, env }, additionalProperties: false },
    effects: { structural: true },
    masters: 'all',
    example: { ids: ['t1', 't2'] },
    run(layer, /** @type {{ ids?: string[], env?: any }} */ { ids, env: given }, ctx) {
      const have = layer.treatments ?? [];
      // Named treatments must be here; with no ids, baking a layer that has none is a no-op with a warning (export always bakes).
      const unknown = (ids ?? []).filter((id) => !have.some((t) => t.id === id));
      // A smart layer never holds treatments (attaching is not structural), so there the ids are simply not here.
      if (unknown.length && !layer.smartId) ctx.fail(`no treatment ${unknown.join(', ')} on this layer. Treatments: ${have.map((t) => t.id).join(', ') || 'none'}`);
      if (!have.length) { ctx.warn('noTreatments', 'this layer has no live treatments to bake'); return { baked: [] }; }
      const font = /** @type {any} */ (ctx.env?.font);
      // Read from the font as it is at this step, not put in the arguments: a number that is not finite elsewhere
      // in the font would then refuse a bake that never reads it (#737).
      const e = given ?? (font?.masters ? treatmentEnv(font, ctx.env.target) : {});
      // The master is the layer's own, so a length given per master bakes as it is drawn (#521).
      const master = /** @type {{ masters?: Record<string, any> }} */ (e).masters?.[masterOfTarget(ctx.env?.target ?? '')];
      // An inline and flow lines match the glyph's first master, which is read as it was before this step, so a master baked after it still does (#666).
      const glyphs = font?.glyphs;
      const bad = badSource(have.filter((/** @type {any} */ t) => !ids || ids.includes(t.id)), glyphs ?? /** @type {any} */ (e).glyphs, font);
      if (bad) ctx.fail(bad);
      // The layer is the one baked, not the one in view: an intermediate of the first master matches the first (#700).
      const at = ctx.env?.target ? { layer: ctx.env.target, ...(font?.masters ? { sources: treatmentEnv(font, ctx.env.target).sources } : {}) } : {};
      const r = bakeLayer(layer, { ...e, ...(master ? { master } : {}), ...(glyphs ? { glyphs } : {}), ...at }, ids);
      // A treatment whose target is gone is not baked away: refuse, so the layer and history stay as they are.
      if (r.skipped.length) {
        const list = r.skipped.map((s) => `${s.id} at ${s.target} (${s.reason})`).join(', ');
        ctx.fail(`cannot bake ${list}: its target is no longer on the outline, or is ambiguous. Undo the edit that removed it, attach it again at the crossing or node meant, remove it with detachTreatment ids=${r.skipped.map((s) => s.id).join(',')}, or bake only the others with ids`);
      }
      for (const k of Object.keys(layer)) delete layer[k];
      Object.assign(layer, r.layer);
      // edit says what this means for the font (hatchWarnings): only it knows whether there are other masters to blend with.
      if (r.perMaster) ctx.warn('hatchBaked', 'the baked lines were a hatch, drawn for this master alone');
      return { baked: r.applied.map((a) => a.id), added: r.applied.flatMap((a) => a.added), skipped: r.skipped, removedOverlap: r.inked };
    },
  });

  registry.define({
    name: 'deleteHatchMark',
    namespace: 'treatment',
    summary: 'Let the lines of a baked hatch blend between masters again (all of them, or paths). A hatch is drawn per master, so its lines are marked when baked and no blend takes them; clear the mark once they correspond.',
    args: { type: 'object', properties: { paths: { type: 'array', items: S.pathId, minItems: 1, description: 'Only these paths (default every marked one)' } }, additionalProperties: false },
    effects: { structural: false, idempotent: true },
    masters: 'all',
    example: {},
    run(/** @type {any} */ layer, /** @type {{ paths?: string[] }} */ { paths }, /** @type {any} */ ctx) {
      for (const id of paths ?? []) if (!findPath(layer, id)) ctx.fail(`no path ${id} on this layer`);
      const marked = layer.paths.filter((/** @type {any} */ p) => p.perMaster && (!paths || paths.includes(p.id)));
      if (!marked.length) { ctx.warn('noHatchMark', 'no baked hatch lines here to clear the mark of; nothing changed'); return { cleared: [] }; }
      for (const p of marked) delete p.perMaster;
      return { cleared: marked.map((/** @type {any} */ p) => p.id) };
    },
  });

  registry.define({
    name: 'removeOverlap',
    namespace: 'path',
    summary: 'Merge overlapping closed paths into one outline (path union, nonzero). Curves stay exact; new nodes appear where outlines cross. Proposed first when the agent runs it.',
    args: { type: 'object', properties: { paths: { type: 'array', items: S.pathId, minItems: 1, description: 'Only these paths (default all closed paths)' } }, additionalProperties: false },
    effects: { structural: true, destructive: true },
    masters: 'all',
    example: {},
    run(layer, { paths }, ctx) {
      const pick = (p) => p.closed && (!paths || paths.includes(p.id));
      const chosen = layer.paths.filter(pick);
      if (paths) for (const id of paths) if (!layer.paths.some((p) => p.id === id)) ctx.fail(`no path ${id} on this layer`);
      const r = pathOps.union(chosen);
      if (!r.changed) { ctx.warn('noOverlap', 'no overlapping paths; nothing changed'); return { junctions: [] }; }
      const at = layer.paths.findIndex(pick);
      const rest = layer.paths.filter((p) => !pick(p));
      rest.splice(Math.max(0, Math.min(at, rest.length)), 0, ...r.paths);
      layer.paths = rest;
      const junctions = [...r.source].filter(([, s]) => s.junction).map(([id]) => id);
      return { junctions, paths: r.paths.map((p) => p.id) };
    },
  });
}
