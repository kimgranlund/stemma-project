// Seeded random layers for property tests. No dependencies: mulberry32 for numbers.

import { makeLayer } from '../../src/core/model.js';

export function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  next.pick = (xs) => xs[Math.floor(next() * xs.length)];
  return next;
}

/**
 * A star-shaped closed path around (cx, cy): n nodes at sorted angles, radius in [r0, r1],
 * each segment a line or a cubic whose handles sit near the chord's thirds, pushed off it
 * by up to a quarter of the chord. Counterclockwise unless reversed. Coordinates are
 * whole numbers, as rounding on commit leaves them.
 */
export function starSpec(r, { cx = 500, cy = 400, r0 = 280, r1 = 380, n = r.int(5, 9), reversed = false, lines = 0.3 } = {}) {
  const angles = Array.from({ length: n }, (_, i) => ((i + 0.2 + r() * 0.6) / n) * 2 * Math.PI);
  const nodes = angles.map((a) => { const rad = r0 + r() * (r1 - r0); return [Math.round(cx + rad * Math.cos(a)), Math.round(cy + rad * Math.sin(a))]; });
  const points = [];
  nodes.forEach((p, i) => {
    const q = nodes[(i + 1) % n];
    points.push([p[0], p[1], 'corner']);
    if (r() < lines) return;
    const dx = q[0] - p[0], dy = q[1] - p[1];
    const off1 = (r() - 0.5) * 0.5, off2 = (r() - 0.5) * 0.5;
    points.push([Math.round(p[0] + dx / 3 - dy * off1), Math.round(p[1] + dy / 3 + dx * off1), 'o']);
    points.push([Math.round(p[0] + (2 * dx) / 3 - dy * off2), Math.round(p[1] + (2 * dy) / 3 + dx * off2), 'o']);
  });
  if (!reversed) return { closed: true, points };
  // Reverse the point order, keeping the start node.
  return { closed: true, points: [points[0], ...points.slice(1).reverse()] };
}

/** One random layer: an outer star, and half the time a counter inside it. */
export function randomLayer(seed) {
  const r = rng(seed);
  const specs = [starSpec(r)];
  if (r() < 0.5) specs.push(starSpec(r, { r0: 90, r1: 150, reversed: true }));
  return makeLayer('x', 'm1', 1000, specs);
}
