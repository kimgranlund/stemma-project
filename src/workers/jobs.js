// Font-wide jobs split by glyph across the worker pool. The main thread picks
// the layers in scope, sends snapshots, and merges the answers.

import { encodeLayers } from './snapshot.js';
import { parseSelector, selectorOptions, scopeGlyphs, scopeMasters, summarize } from '../select/selector.js';

/** Run a selector over the font in the pool. Same result shape as selector.find. */
export async function findInPool(pool, font, selector, ctx = {}) {
  const sel = parseSelector(selector, selectorOptions(font));
  const glyphs = scopeGlyphs(font, sel.glyphs, ctx);
  const masters = scopeMasters(font, sel.masters, ctx);
  const chunks = Array.from({ length: Math.max(1, pool.size) }, () => []);
  glyphs.forEach((g, i) => {
    for (const mid of masters) {
      const layer = font.glyphs[g].layers[mid];
      if (layer) chunks[i % chunks.length].push({ glyph: g, master: mid, layer });
    }
  });
  const parsed = { glyphs: sel.glyphs, masters: sel.masters, element: sel.element, preds: sel.preds, not: sel.not };
  const results = await Promise.all(chunks.filter((c) => c.length).map((entries) => {
    const { data, transfer } = encodeLayers(entries);
    // Ending tags live on the glyph, not the layer: send them along for the tag predicates.
    const anatomy = Object.fromEntries(entries.filter((e) => font.glyphs[e.glyph].anatomy).map((e) => [e.glyph, font.glyphs[e.glyph].anatomy]));
    return pool.run({ type: 'find', selector: parsed, layers: data, anatomy }, transfer);
  }));
  const perLayer = results.flat().map((r) => ({ ...r, layer: font.glyphs[r.glyph].layers[r.master] }));
  return summarize(font, { ...sel }, perLayer);
}

/** The ink-outline pass over many glyphs in the pool: junctions per layer. */
export async function inkOutlineInPool(pool, font, glyphs = Object.keys(font.glyphs), masters = font.masters.map((m) => m.id)) {
  const chunks = Array.from({ length: Math.max(1, pool.size) }, () => []);
  glyphs.forEach((g, i) => {
    for (const mid of masters) {
      const layer = font.glyphs[g]?.layers[mid];
      if (layer) chunks[i % chunks.length].push({ glyph: g, master: mid, layer });
    }
  });
  const results = await Promise.all(chunks.filter((c) => c.length).map((entries) => {
    const { data, transfer } = encodeLayers(entries);
    return pool.run({ type: 'inkOutline', layers: data }, transfer);
  }));
  return results.flat();
}

/**
 * One glyph at several designspace places in a worker (glyphAtPlaces). draw(layer, masterId) gives
 * each master's layer as the font draws it; it runs here, on the main thread, since treatments
 * and components need the whole font.
 */
export async function glyphAtInPool(pool, font, glyph, places, { axes, draw, request = 0 }) {
  const g = font.glyphs[glyph];
  const entries = font.masters.filter((m) => g.layers[m.id]).map((m) => ({ glyph, master: m.id, layer: draw(g.layers[m.id], m.id) }));
  const { data, transfer } = encodeLayers(entries);
  const masters = font.masters.map((m) => ({ id: m.id, name: m.name, location: m.location ?? {} }));
  return pool.run({ type: 'glyphAt', request, glyph, places, axes, masters, defaultMaster: font.defaultMaster, layers: data }, transfer);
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
