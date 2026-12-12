// Worker task handlers. Pure functions of their message, so the same code runs
// inside a Web Worker, in tests, or inline on the main thread as a fallback.

import { decodeLayer } from './snapshot.js';
import { selectInLayer } from '../select/selector.js';
import { measures } from '../measure/index.js';
import { checkGlyph } from '../core/checks.js';
import { inkOutline } from '../pathops/index.js';
import { glyphAtPlaces } from '../core/interpolate.js';
import { liveLayer, targetId } from '../treatments/index.js';

export function handleTask(task) {
  switch (task.type) {
    case 'ping':
      return { pong: true };
    case 'find':
      // Returns local ids per layer; the main thread builds addresses and the summary.
      return task.layers.map((rec) => ({ glyph: rec.glyph, master: rec.master, ids: selectInLayer(task.selector, decodeLayer(rec), task.anatomy?.[rec.glyph]) }));
    case 'checkGlyphs': {
      // Whole glyphs (every master's layer), so the compatibility checks see all masters.
      const byGlyph = new Map();
      for (const rec of task.layers) {
        if (!byGlyph.has(rec.glyph)) byGlyph.set(rec.glyph, { name: rec.glyph, layers: {} });
        byGlyph.get(rec.glyph).layers[rec.master] = decodeLayer(rec);
      }
      return [...byGlyph.values()].map((g) => ({ glyph: g.name, warnings: checkGlyph(g).map((w) => ({ master: w.master, code: w.code, message: w.message })) }));
    }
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
        const ink = inkOutline(decodeLayer(rec));
        const ids = selectInLayer(task.selector, ink.layer, task.anatomy?.[rec.glyph]);
        const targets = ids.map((id) => {
          const src = ink.source.get(id);
          return src?.junction ? { junction: id } : { node: src?.node ?? id };
        });
        return { glyph: rec.glyph, master: rec.master, targets };
      });
    case 'glyphAt': {
      // One glyph at several designspace places. The main thread sends each master's layer as
      // drawn (treatments and components in), so the worker blends and measures only.
      const layers = Object.fromEntries(task.layers.map((rec) => [rec.master, decodeLayer(rec)]));
      const font = { masters: task.masters, defaultMaster: task.defaultMaster, glyphs: { [task.glyph]: { name: task.glyph, layers } } };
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
 * task.envs holds each master's treatment env without the font's glyphs; task.glyphs is set only
 * inline on the main thread, for a corner component that reads its profile glyph.
 */
function treatmentDryRun(task) {
  const byGlyph = new Map();
  for (const rec of task.layers) {
    if (!byGlyph.has(rec.glyph)) byGlyph.set(rec.glyph, []);
    byGlyph.get(rec.glyph).push([rec.master, decodeLayer(rec)]);
  }
  const same = (a, b) => a.type === b.type && targetId(a.target) === targetId(b.target);
  return [...byGlyph].map(([glyph, layers]) => {
    let fresh = task.fresh[glyph] ?? [];
    const fails = [];
    for (let round = 0; round < 3 && fresh.length; round++) {
      const fail = new Map();
      for (const [mid, layer] of layers) {
        const kept = (task.existing[glyph]?.[mid] ?? []).filter((t) => !fresh.some((f) => same(f, t)));
        const r = liveLayer({ ...layer, treatments: [...kept, ...fresh] }, { ...task.envs[mid], glyphs: task.glyphs ?? {} });
        for (const sk of r.skipped) if (fresh.some((f) => f.id === sk.id) && !fail.has(sk.id)) fail.set(sk.id, [mid, sk.reason]);
      }
      if (!fail.size) break;
      for (const f of fresh) if (fail.has(f.id)) fails.push([f.id, ...fail.get(f.id)]);
      fresh = fresh.filter((f) => !fail.has(f.id));
    }
    return { glyph, fails };
  });
}
