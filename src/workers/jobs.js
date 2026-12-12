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
