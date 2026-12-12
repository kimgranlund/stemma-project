// Worker task handlers. Pure functions of their message, so the same code runs
// inside a Web Worker, in tests, or inline on the main thread as a fallback.

import { decodeLayer } from './snapshot.js';
import { selectInLayer } from '../select/selector.js';
import { measures } from '../measure/index.js';
import { checkGlyph } from '../core/checks.js';
import { inkOutline } from '../pathops/index.js';
import { glyphAtPlaces } from '../core/interpolate.js';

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
    default:
      throw new Error(`Unknown worker task ${task.type}`);
  }
}
