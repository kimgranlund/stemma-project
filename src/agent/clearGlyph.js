// The steps that empty a glyph before it is drawn again: draw, a recipe and a trace with replace, and system redraw.

import { everyLayer } from '../core/model.js';
/** @import { Glyph, Layer } from '../core/types.js' */

/** @typedef {{ op: string, glyph: string, args: Record<string, any>, master?: string, allMasters: boolean }} ClearStep */

/**
 * One step for each thing: in every layer at once where all of them have it, else in each layer that does. Masters can hold
 * different things, and a step for all is refused, or skips a layer, where one has not got what it names.
 * @param {Glyph} g @param {(layer: Layer) => { id: string }[] | undefined} thingsOf @param {(id: string) => { op: string, args: Record<string, any> }} step @returns {ClearStep[]}
 */
function takeOut(g, thingsOf, step) {
  const layers = everyLayer(g).map(([target, l]) => ({ target, ids: new Set((thingsOf(l) ?? []).map((x) => x.id)) }));
  return [...new Set(layers.flatMap((l) => [...l.ids]))].flatMap((id) => {
    const holders = layers.filter((l) => l.ids.has(id)), of = { ...step(id), glyph: g.name };
    return /** @type {ClearStep[]} */ (holders.length === layers.length ? [{ ...of, allMasters: true }] : holders.map(({ target }) => ({ ...of, master: target, allMasters: false })));
  });
}

/**
 * Take every live treatment off. Every path goes, so every treatment has lost what it sits on: left, one on the whole
 * glyph or a junction would cut into the new drawing, and one on a node or an ending would stay as a cut check reports
 * as skipped (#537).
 * @param {Glyph | undefined} g @returns {ClearStep[]}
 */
export function detachAll(g) {
  if (!g) return [];
  // A step for every master does not run in a smart layer (compose.js), so where there are any each layer gets its own.
  const smart = Object.values(g.smartLayers ?? {}).some((ls) => ls.length);
  const steps = takeOut(g, (l) => l.treatments, (id) => ({ op: 'detachTreatment', args: { ids: [id] } }));
  return smart ? steps.flatMap((st) => (st.allMasters ? everyLayer(g).map(([master]) => ({ ...st, master, allMasters: false })) : [st])) : steps;
}

/** Every treatment that detachAll takes off, by id. @param {Glyph | undefined} g */
export const treatmentsOf = (g) => [...new Set(detachAll(g).flatMap((st) => st.args.ids))];

/** Take off every treatment, path and component, whichever layers they are in. @param {Glyph} g @returns {ClearStep[]} */
export const clearGlyph = (g) => [
  ...detachAll(g),
  ...takeOut(g, (l) => l.paths, (path) => ({ op: 'deletePath', args: { path } })),
  ...takeOut(g, (l) => l.components, (id) => ({ op: 'deleteComponent', args: { id } })),
];
