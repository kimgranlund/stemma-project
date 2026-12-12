// Worker task handlers. Pure functions of their message, so the same code runs
// inside a Web Worker, in tests, or inline on the main thread as a fallback.

import { decodeLayer } from './snapshot.js';
import { selectInLayer } from '../select/selector.js';
import { measureLayer } from '../measure/index.js';
import { checkLayer } from '../core/checks.js';
import { inkOutline } from '../pathops/index.js';
import { glyphAtPlaces } from '../core/interpolate.js';

export function handleTask(task) {
  switch (task.type) {
    case 'ping':
      return { pong: true };
    case 'find':
      // Returns local ids per layer; the main thread builds addresses and the summary.
      return task.layers.map((rec) => ({ glyph: rec.glyph, master: rec.master, ids: selectInLayer(task.selector, decodeLayer(rec), task.anatomy?.[rec.glyph]) }));
    case 'measure':
      return task.layers.map((rec) => {
        const m = measureLayer(decodeLayer(rec));
        return { glyph: rec.glyph, master: rec.master, nodes: [...m.nodes.values()], paths: [...m.paths.values()] };
      });
    case 'check':
      return task.layers.map((rec) => ({ glyph: rec.glyph, master: rec.master, warnings: checkLayer(decodeLayer(rec)) }));
    case 'inkOutline':
      // The union of each layer's paths. Returns the junction corners and their
      // source segments, not the outline itself; the main thread recomputes the
      // outline of a glyph it needs (cached per layer).
      return task.layers.map((rec) => {
        const r = inkOutline(decodeLayer(rec));
        const junctions = [...r.source].filter(([, s]) => s.junction).map(([id, s]) => ({ id, ...s.junction }));
        return { glyph: rec.glyph, master: rec.master, changed: r.changed, paths: r.layer.paths.length, junctions };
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
