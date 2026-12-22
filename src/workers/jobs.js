// Font-wide jobs split by glyph across the worker pool. The main thread picks
// the layers in scope, sends snapshots, and merges the answers. With no pool
// the same task handler runs inline, so a result never depends on where it ran.

import { compileReferencePredicates } from '../reference/index.js';
import { vocab } from '../vocab/index.js';
import { encodeLayers } from './snapshot.js';
import { handleTask } from './tasks.js';
import { parseSelector, selectorOptions, scopeGlyphs, scopeMasters, summarize, smartPartsOf, refuseComponents } from '../select/selector.js';
import { treatmentEnv } from '../treatments/index.js';
import { layerInView, layerOrMaster, sourceTargets, glyphNamed, splitTarget } from '../core/model.js';
/** @import { Font } from '../core/types.js' */
/** @import { DesignAxis } from '../core/variation.js' */
/** @import { DrawLayer, glyphAtPlaces } from '../core/interpolate.js' */

/**
 * Run one task over many layers: split by glyph across the pool's workers, or, with no pool,
 * through the same handler inline, so both paths give the same answer (W3). The answer carries
 * the font revision it was computed from; the caller drops or reruns a stale one (P6).
 * Entries are { glyph, master, layer }; a glyph's layers stay in one chunk.
 * @param {any} pool
 * @param {any} font
 * @param {{ glyph: string, master: string, layer: any }[]} entries
 * @param {Record<string, any> | ((part: { glyph: string }[]) => Record<string, any>)} message the task, or a function of each chunk's entries
 * @param {{ anatomy?: boolean }} [opts]
 */
export async function runOverLayers(pool, font, entries, message, { anatomy = false } = {}) {
  const chunks = Array.from({ length: Math.max(1, pool?.size ?? 1) }, () => []);
  const slot = new Map();
  for (const e of entries) {
    if (!slot.has(e.glyph)) slot.set(e.glyph, slot.size % chunks.length);
    chunks[slot.get(e.glyph)].push(e);
  }
  const results = await Promise.all(chunks.filter((c) => c.length).map((part) => {
    const { data, transfer } = encodeLayers(part);
    // Ending tags live on the glyph, not the layer: send them along for the tag predicates.
    const tags = anatomy ? Object.fromEntries(part.filter((e) => glyphNamed(font, e.glyph)?.anatomy).map((e) => [e.glyph, font.glyphs[e.glyph].anatomy])) : null;
    const task = { ...(typeof message === 'function' ? message(part) : message), layers: data, ...(tags ? { anatomy: tags } : {}) };
    return pool ? pool.run(task, transfer) : Promise.resolve(handleTask(task));
  }));
  // Back in entry order, so the answer is the same whatever the pool size (W3).
  const order = new Map([...slot.keys()].map((g, i) => [g, i]));
  const merged = results.flat().map((r, i) => [r, i]).sort(([a, i], [b, j]) => (order.get(a.glyph) ?? 0) - (order.get(b.glyph) ?? 0) || i - j).map(([r]) => r);
  return { rev: font.rev ?? 0, results: merged };
}

/** The layers a parsed selector scopes: every glyph and master it names. */
function layersInScope(font, sel, ctx) {
  const masters = scopeMasters(font, sel.masters, ctx);
  // An intermediate layer in view ('m1~i1') is read where a glyph has one, and its master elsewhere.
  return scopeGlyphs(font, sel.glyphs, ctx).flatMap((g) => masters
    .flatMap((mid) => { const hit = layerOrMaster(font.glyphs[g], mid); return hit ? [{ glyph: g, master: hit.target, layer: hit.layer }] : []; }));
}

const wire = (sel) => ({ glyphs: sel.glyphs, masters: sel.masters, element: sel.element, preds: sel.preds, not: sel.not });

/** Run a selector over the font in the pool. Same result shape as selector.find, plus rev. */
export async function findInPool(pool, font, selector, ctx = {}) {
  const sel = typeof selector === 'string' ? parseSelector(selector, selectorOptions(font)) : selector;
  // Only a component selector reads which glyphs are smart; others send no list.
  const smartParts = smartPartsOf(font, sel);
  const { rev, results } = await runOverLayers(pool, font, layersInScope(font, sel, ctx), { type: 'find', selector: wire(sel), ...(smartParts.length ? { smartParts } : {}) }, { anatomy: true });
  const perLayer = results.map((r) => ({ ...r, layer: layerInView(font.glyphs[r.glyph], r.master) }));
  return { ...summarize(font, { ...sel }, perLayer), rev };
}

/**
 * Treatment targets for a parsed selector, found on each layer's ink outline (apply).
 * Returns { rev, results: [{ glyph, master, targets: [{ node } | { junction }] }] }.
 */
export async function inkTargetsInPool(pool, font, sel, ctx = {}) {
  refuseComponents(sel, 'apply');
  return runOverLayers(pool, font, layersInScope(font, sel, ctx), { type: 'inkTargets', selector: wire(sel) }, { anatomy: true });
}

/**
 * apply's dry run over the glyphs in `fresh` ({ glyph: [{ id, type, target, params }] }), in the
 * pool (W1): { rev, results: [{ glyph, fails: [[id, target, reason]] }] }, the target a master id or an
 * intermediate layer's ('m1~i1'), which the treatments are attached to as well. A corner component
 * reads its profile from other glyphs, which a worker does not have, so that type runs inline.
 */
export async function dryRunInPool(pool, font, fresh, { inline = false } = {}) {
  const glyphs = Object.keys(fresh).filter((g) => glyphNamed(font, g));
  // The masters' layers, then the intermediate layers', each under its own target (#700).
  const layersOf = (/** @type {string} */ g) => [
    ...font.masters.filter((m) => font.glyphs[g].layers[m.id]).map((m) => [m.id, font.glyphs[g].layers[m.id]]),
    ...(font.designspace?.intermediates ?? []).filter((im) => font.glyphs[g].intermediates?.[im.id]).map((im) => [`${im.master}~${im.id}`, font.glyphs[g].intermediates[im.id]]),
  ];
  const entries = glyphs.flatMap((g) => layersOf(g).map(([target, layer]) => ({ glyph: g, master: target, layer })));
  const existing = Object.fromEntries(glyphs.map((g) => [g, Object.fromEntries([...Object.entries(font.glyphs[g].layers), ...layersOf(g).filter(([t]) => splitTarget(t)[1])].map(([t, l]) => [t, l.treatments ?? []]))]));
  const targets = [...font.masters.map((m) => m.id), ...(font.designspace?.intermediates ?? []).map((im) => `${im.master}~${im.id}`)];
  const envs = Object.fromEntries(targets.map((t) => { const { glyphs: _, ...env } = treatmentEnv(font, t); return [t, env]; }));
  // Each chunk gets only its own glyphs' treatments.
  const pick = (part, all) => Object.fromEntries([...new Set(part.map((e) => e.glyph))].map((g) => [g, all[g]]));
  return runOverLayers(inline ? null : pool, font, entries, (part) => ({ type: 'treatmentDryRun', fresh: pick(part, fresh), existing: pick(part, existing), envs, ...(inline ? { glyphs: font.glyphs } : {}) }));
}

/** checkGlyph over whole glyphs: { rev, results: [{ glyph, warnings }] }. */
export async function checkInPool(pool, font, glyphs) {
  // A rerun may follow an edit that deleted a glyph: skip names that are gone.
  const entries = glyphs.filter((g) => glyphNamed(font, g)).flatMap((g) => Object.entries(font.glyphs[g].layers).map(([master, layer]) => ({ glyph: g, master, layer })));
  return runOverLayers(pool, font, entries, { type: 'checkGlyphs' });
}

/**
 * Bounds of each named glyph's own paths in the given masters: { rev, results: [{ glyph, master, bounds }] }.
 * @param {any} pool
 * @param {any} font
 * @param {string[]} glyphs
 * @param {string[] | null} masterIds layer targets (Light's id, or 'm1~i1' for an intermediate layer); null for every source of each glyph, its intermediate layers too
 */
export async function boundsInPool(pool, font, glyphs, masterIds) {
  const entries = glyphs.filter((g) => glyphNamed(font, g)).flatMap((g) => (masterIds ?? sourceTargets(font.glyphs[g]))
    .filter((mid) => layerInView(font.glyphs[g], mid))
    .map((mid) => ({ glyph: g, master: mid, layer: layerInView(font.glyphs[g], mid) })));
  return runOverLayers(pool, font, entries, { type: 'outlineBounds' });
}

/** One measure at given ids per glyph, every master: { rev, results: [{ glyph, master, values }] }. */
export async function measureInPool(pool, font, measure, idsByGlyph) {
  const entries = Object.keys(idsByGlyph).filter((g) => glyphNamed(font, g)).flatMap((g) => Object.entries(font.glyphs[g].layers).map(([master, layer]) => ({ glyph: g, master, layer })));
  return runOverLayers(pool, font, entries, { type: 'measureIds', measure, ids: idsByGlyph });
}

/**
 * One glyph at several designspace places in a worker (glyphAtPlaces). draw(layer, masterId) gives
 * each source's layer as the font draws it, an intermediate layer with its own master's id; it runs
 * here, on the main thread, since treatments and components need the whole font.
 * @param {{ run: (task: any, transfer?: any) => Promise<any> }} pool
 * @param {Font} font
 * @param {string} glyph
 * @param {Parameters<typeof glyphAtPlaces>[2]} places
 * @param {{ axes: DesignAxis[], draw: DrawLayer, request?: number }} options
 */
export async function glyphAtInPool(pool, font, glyph, places, { axes, draw, request = 0 }) {
  const g = font.glyphs[glyph];
  const entries = font.masters.filter((m) => g.layers[m.id]).map((m) => ({ glyph, master: m.id, layer: draw(g.layers[m.id], m.id) }));
  const own = g.intermediates ?? {};
  const intermediates = (font.designspace?.intermediates ?? []).filter((im) => own[im.id]);
  for (const im of intermediates) {
    const target = `${im.master}~${im.id}`;
    entries.push({ glyph, master: target, layer: draw(own[im.id], im.master, target) });
  }
  const { data, transfer } = encodeLayers(entries);
  const masters = font.masters.map((m) => ({ id: m.id, name: m.name, location: m.location ?? {} }));
  const r = await pool.run({ type: 'glyphAt', request, glyph, places, axes, masters, defaultMaster: font.defaultMaster, intermediates: intermediates.map((im) => ({ id: im.id, name: im.name, master: im.master, location: im.location ?? {} })), layers: data }, transfer);
  return { ...r, rev: font.rev ?? 0 };
}

/**
 * Keeps only the newest answer while a slider moves: request(args) runs run(args, id) and resolves
 * with its result, or with { stale: true } when a later request was made before it came back.
 */
export function latestOnly(run) {
  let latest = 0;
  return async (...args) => {
    const id = ++latest;
    const result = await run(...args, id);
    return id === latest ? result : { stale: true, request: id };
  };
}

/** @typedef {{run: (task: any) => Promise<any>} | null} ReferencePool */
/** @typedef {{project: number, revision: number, pins: Pin[], observations: (pin: Pin) => any[]}} ReferenceRegistry */

/**
 * Only validated search requests may load rows or dispatch to the pool.
 * @param {ReferencePool} pool @param {ReferenceRegistry} registry @param {Pin} pin
 * @param {unknown} request @param {string} [mode]
 */
export async function searchPredicates(pool, registry, pin, request, mode = 'confirmed') {
  compileReferencePredicates(request, vocab, mode);
  // Queued jobs can wait for a worker before their messages are copied.
  return runReferenceSearch(pool, registry, pin, { type: 'searchPredicates', request: structuredClone(request), mode });
}

/**
 * @param {ReferencePool} pool @param {ReferenceRegistry} registry @param {Pin} pin
 * @param {Parameters<typeof import('../reference/index.js').searchObservations>[1]} query
 */
export async function searchReferences(pool, registry, pin, query) {
  return runReferenceSearch(pool, registry, pin, { type: 'searchReferences', query });
}

/**
 * Pin the validated registry snapshot for a complete reference search. Restore
 * can clear active installations without advancing the revision or changing
 * the requested pins, so check availability again after a worker yields.
 * @template {{type: 'searchReferences' | 'searchPredicates'}} T
 * @param {ReferencePool} pool @param {ReferenceRegistry} registry @param {Pin} pin
 * @param {T} job
 */
async function runReferenceSearch(pool, registry, pin, job) {
  const { project, revision } = registry;
  const current = registry.pins.find(p => p.id === pin.id && p.digest === pin.digest && p.version === pin.version);
  if (!current) throw new Error('Collection pin is unavailable or stale');
  const task = { ...job, rows: registry.observations(current) };
  /** @type {T['type'] extends 'searchReferences'
   *   ? ReturnType<typeof import('../reference/index.js').searchObservations>
   *   : ReturnType<typeof import('../reference/index.js').searchBoundObservations>} */
  const result = pool ? await pool.run(task) : handleTask(task);
  if (registry.project !== project || registry.revision !== revision || !registry.pins.includes(current)) {
    throw new Error('Stale reference search');
  }
  if (pool) registry.observations(current);
  return { ...result, pin: current, project, revision, ranIn: pool ? 'workers' : 'main thread' };
}

/** @typedef {Parameters<typeof import('../reference/index.js').validateCollection>[1]} Pin */
