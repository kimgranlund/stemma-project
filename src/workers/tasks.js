// Worker task handlers. Pure functions of their message, so the same code runs
// inside a Web Worker, in tests, or inline on the main thread as a fallback.

import { decodeLayer } from './snapshot.js';
import { searchObservations, searchBoundObservations } from '../reference/index.js';
import { vocab } from '../vocab/index.js';
import { selectInLayer } from '../select/selector.js';
import { measures } from '../measure/index.js';
import { checkGlyph } from '../core/checks.js';
import { layerBounds, splitTarget } from '../core/model.js';
import { inkOutline } from '../pathops/index.js';
import { glyphAtPlaces } from '../core/interpolate.js';
import { liveLayer, targetId } from '../treatments/index.js';

/** Selector elements whose matches can be corners of the ink outline. */
const INK_ELEMENTS = new Set(['corner', 'node']);

export function handleTask(task) {
  switch (task.type) {
    case 'searchPredicates':
      return searchBoundObservations(task.rows, task.request, vocab, task.mode);
    case 'searchReferences':
      return searchObservations(task.rows, task.query, vocab);
    case 'ping':
      return { pong: true };
    case 'find':
      // Returns local ids per layer; the main thread builds addresses and the summary. Corner and
      // node selectors also list the junctions of the ink outline that match, so find names the
      // same targets apply and cuts do (GitHub #191).
      return task.layers.map((rec) => {
        const layer = decodeLayer(rec);
        const anatomy = task.anatomy?.[rec.glyph];
        const ids = selectInLayer(task.selector, layer, anatomy, { smartParts: task.smartParts });
        if (!INK_ELEMENTS.has(task.selector.element)) return { glyph: rec.glyph, master: rec.master, ids };
        const ink = inkOutline(layer);
        const junctions = ink.changed ? selectInLayer(task.selector, ink.layer, anatomy).filter((id) => ink.source.get(id)?.junction) : [];
        return { glyph: rec.glyph, master: rec.master, ids, junctions };
      });
    case 'checkGlyphs': {
      // Whole glyphs (every master's layer), so the compatibility checks see all masters.
      const byGlyph = new Map();
      for (const rec of task.layers) {
        if (!byGlyph.has(rec.glyph)) byGlyph.set(rec.glyph, { name: rec.glyph, layers: {} });
        byGlyph.get(rec.glyph).layers[rec.master] = decodeLayer(rec);
      }
      return [...byGlyph.values()].map((g) => ({ glyph: g.name, warnings: checkGlyph(g).map((w) => ({ master: w.master, code: w.code, message: w.message })) }));
    }
    case 'outlineBounds':
      // Bounds of each layer's own paths; the main thread adds components, which need the font.
      return task.layers.map((/** @type {any} */ rec) => ({ glyph: rec.glyph, master: rec.master, bounds: layerBounds(decodeLayer(rec)) }));
    case 'measureIds':
      // One measure at the ids each glyph names: numbers only, keyed by id.
      return task.layers.map((rec) => {
        const layer = decodeLayer(rec);
        const fn = measures[task.measure].fn;
        return { glyph: rec.glyph, master: rec.master, values: Object.fromEntries(task.ids[rec.glyph].map((id) => [id, fn(layer, id)])) };
      });
    case 'inkTargets':
      // A selector run on each layer's ink outline (the union of its paths), answered as
      // treatment targets: a corner where strokes cross is a junction, any other a node.
      return task.layers.map((rec) => {
        const layer = decodeLayer(rec);
        const ink = inkOutline(layer);
        const ids = selectInLayer(task.selector, ink.layer, task.anatomy?.[rec.glyph]);
        const targets = ids.map((id) => {
          const src = ink.source.get(id);
          return src?.junction ? { junction: id } : { node: src?.node ?? id };
        });
        // Drawn matches the overlap swallows: find lists them, so apply says why it skips them.
        const onInk = new Set([...ink.source.values()].map((src) => src.node).filter(Boolean));
        const hidden = ink.changed ? selectInLayer(task.selector, layer, task.anatomy?.[rec.glyph]).filter((id) => !onInk.has(id) && !targets.some((t) => t.node === id)) : [];
        return { glyph: rec.glyph, master: rec.master, targets, hidden };
      });
    case 'glyphAt': {
      // One glyph at several designspace places. The main thread sends each source's layer as
      // drawn (treatments and components in), so the worker blends and measures only.
      const layers = /** @type {Record<string, any>} */ ({}), intermediates = /** @type {Record<string, any>} */ ({});
      for (const rec of task.layers) {
        const [mid, iid] = splitTarget(rec.master);
        if (iid) intermediates[iid] = decodeLayer(rec); else layers[mid] = decodeLayer(rec);
      }
      const font = { masters: task.masters, defaultMaster: task.defaultMaster, designspace: { intermediates: task.intermediates ?? [] }, glyphs: { [task.glyph]: { name: task.glyph, layers, intermediates } } };
      return { request: task.request, reports: glyphAtPlaces(font, task.glyph, task.places, { axes: task.axes, draw: (l) => l }) };
    }
    case 'treatmentDryRun':
      return treatmentDryRun(task);
    default:
      throw new Error(`Unknown worker task ${task.type}`);
  }
}

/**
 * apply's dry run: for each glyph, attach its fresh treatments in every master and drop the
 * ones a master skips, then run again so neighbours are judged without them (three rounds at
 * most). Layers arrive in the font's master order. Returns [{ glyph, fails: [[id, masterId, reason]] }].
 * task.envs holds each master's treatment env without the font's glyphs. An inline and flow
 * lines match each master to the glyph's first one, so its env gets the glyph from the task's own
 * layers; task.glyphs, the whole font's, is set only inline on the main thread, for a corner
 * component that reads its profile glyph.
 */
function treatmentDryRun(task) {
  const byGlyph = new Map();
  for (const rec of task.layers) {
    if (!byGlyph.has(rec.glyph)) byGlyph.set(rec.glyph, []);
    // A layer keeps its master's id, as live, where a treatment reads its profile or first master by it (#700).
    byGlyph.get(rec.glyph).push([rec.master, { ...decodeLayer(rec), masterId: splitTarget(rec.master)[0] }]);
  }
  const same = (a, b) => a.type === b.type && targetId(a.target) === targetId(b.target);
  return [...byGlyph].map(([glyph, layers]) => {
    let fresh = task.fresh[glyph] ?? [];
    // In the glyph's own layer order, which says which master is first; intermediate layers ('m1~i1') are never first.
    const own = new Map(layers), order = [...new Set([...Object.keys(task.existing[glyph] ?? {}), ...own.keys()])].filter((mid) => own.has(mid) && !splitTarget(mid)[1]);
    const intermediates = Object.fromEntries([...own].filter(([t]) => splitTarget(t)[1]).map(([t, l]) => [splitTarget(t)[1], l]));
    const glyphs = task.glyphs ?? { [glyph]: { name: glyph, layers: Object.fromEntries(order.map((mid) => [mid, own.get(mid)])), ...(Object.keys(intermediates).length ? { intermediates } : {}) } };
    const fails = [];
    for (let round = 0; round < 3 && fresh.length; round++) {
      const fail = new Map();
      for (const [mid, layer] of layers) {
        const kept = (task.existing[glyph]?.[mid] ?? []).filter((t) => !fresh.some((f) => same(f, t)));
        const r = liveLayer({ ...layer, treatments: [...kept, ...fresh] }, { ...task.envs[mid], glyphs });
        for (const sk of r.skipped) if (fresh.some((f) => f.id === sk.id) && !fail.has(sk.id)) fail.set(sk.id, [mid, sk.reason]);
      }
      if (!fail.size) break;
      for (const f of fresh) if (fail.has(f.id)) fails.push([f.id, ...fail.get(f.id)]);
      fresh = fresh.filter((f) => !fail.has(f.id));
    }
    return { glyph, fails };
  });
}
