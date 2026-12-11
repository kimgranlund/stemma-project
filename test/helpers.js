import { makeLayer } from '../src/core/model.js';

/** A circle-like closed contour with four smooth nodes (ids n2, n5, n8, n11; handles in between). */
export function ovalLayer() {
  return makeLayer('o', 'm1', 600, [{ closed: true, points: [
    [300, 0, 'smooth'], [400, 0, 'o'], [500, 100, 'o'], [500, 250, 'smooth'], [500, 400, 'o'], [400, 500, 'o'], [300, 500, 'smooth'],
    [200, 500, 'o'], [100, 400, 'o'], [100, 250, 'smooth'], [100, 100, 'o'], [200, 0, 'o'],
  ] }]);
}

/** A square, counterclockwise: n2 (0,0), n3 (100,0), n4 (100,100), n5 (0,100). */
export function squareLayer() {
  return makeLayer('sq', 'm1', 200, [{ closed: true, points: [[0, 0], [100, 0], [100, 100], [0, 100]] }]);
}

export const pt = (layer, id) => layer.paths.flatMap((p) => p.points).find((p) => p.id === id);
export const near = (a, b, eps = 0.01) => Math.abs(a - b) <= eps;
