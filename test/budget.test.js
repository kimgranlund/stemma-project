// W6: interactive work on the glyph in view fits the 4 ms frame budget. Each live
// feature adds its budget case here; the browser smoke measures the full frame.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { registry } from '../src/ops/index.js';

const BUDGET_MS = 4;
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

test('a drag frame on a glyph with live ink traps redraws the treated outline inside the budget', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await s.tools.apply('inkTrap', 'n / all >> corner[concave][turnAngle>=80]', { depth: '0.5stem' });
  const master = s.state.master;
  let layer = s.layer;
  assert.ok(layer.treatments?.length, 'the n carries live traps');
  const times = [];
  for (let i = 0; i < 40; i++) {
    // What a drag does each frame: one op on the layer, then the live outline of the result.
    layer = registry.apply(layer, { op: 'moveNodes', args: { ids: ['n2'], dx: 1, dy: 0 } }).layer;
    const t0 = performance.now();
    const live = s.live(layer, master);
    times.push(performance.now() - t0);
    assert.ok(live.layer.paths.length);
  }
  const ms = median(times.slice(5));
  assert.ok(ms < BUDGET_MS, `live ink traps took ${ms.toFixed(2)} ms a frame (median), over the ${BUDGET_MS} ms budget`);
});
