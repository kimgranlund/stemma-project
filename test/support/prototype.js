// Reads the prototype snapshots in test/fixtures/prototype (written by
// scripts/export-prototype-fixtures.py) and turns their contours into our layers.

import { readFileSync } from 'node:fs';
import { makeLayer } from '../../src/core/model.js';

export function loadFixture(name) {
  return JSON.parse(readFileSync(new URL(`../fixtures/prototype/${name}.json`, import.meta.url), 'utf8'));
}

export const P = ([x, y]) => ({ x, y });

/**
 * Prototype contours (lists of segments of 2, 3 or 4 [x, y] points, each starting where the
 * last ended) as one layer. A contour is closed when its last segment ends at its first
 * point, as geom._closed decides. Path i is contour i, so indices in the fixture map to
 * layer.paths[i].id.
 */
export function layerFromContours(contours, glyph = 'x', width = 1000) {
  const specs = contours.map((segs) => {
    const first = segs[0][0], last = segs[segs.length - 1].at(-1);
    const closed = Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-9;
    const points = [];
    segs.forEach((seg, k) => {
      points.push([seg[0][0], seg[0][1], 'corner']);
      for (const h of seg.slice(1, -1)) points.push([h[0], h[1], 'o']);
      if (!closed && k === segs.length - 1) points.push([last[0], last[1], 'corner']);
    });
    return { closed, points };
  });
  return makeLayer(glyph, 'm1', width, specs);
}
