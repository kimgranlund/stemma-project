// Worker task handlers. Pure functions of their message, so the same code runs
// inside a Web Worker, in tests, or inline on the main thread as a fallback.

import { decodeLayer } from './snapshot.js';
import { selectInLayer } from '../select/selector.js';
import { measureLayer } from '../measure/index.js';
import { checkLayer } from '../core/checks.js';

export function handleTask(task) {
  switch (task.type) {
    case 'ping':
      return { pong: true };
    case 'find':
      // Returns local ids per layer; the main thread builds addresses and the summary.
      return task.layers.map((rec) => ({ glyph: rec.glyph, master: rec.master, ids: selectInLayer(task.selector, decodeLayer(rec)) }));
    case 'measure':
      return task.layers.map((rec) => {
        const m = measureLayer(decodeLayer(rec));
        return { glyph: rec.glyph, master: rec.master, nodes: [...m.nodes.values()], paths: [...m.paths.values()] };
      });
    case 'check':
      return task.layers.map((rec) => ({ glyph: rec.glyph, master: rec.master, warnings: checkLayer(decodeLayer(rec)) }));
    default:
      throw new Error(`Unknown worker task ${task.type}`);
  }
}
