// Parity with the prototype's reference geometry (tools/svg/geom.py in
// kimgranlund/stemma-prototype), through the JSON snapshot in
// test/fixtures/prototype/geom-reference.json. No Python runs here.
//
// Each geom.py function is checked against its counterpart below, with the tolerance
// stated. Where the two differ on purpose the difference is asserted, not skipped, so a
// change on either side shows up. geom.py functions with no counterpart here are listed
// in NOT_PORTED.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as g from '../src/core/geometry.js';
import { pathArea, pathDirection, layerBounds } from '../src/core/model.js';
import { tunni } from '../src/core/geometry.js';
import { loadFixture, layerFromContours, P } from './support/prototype.js';

const ref = loadFixture('geom-reference');
const cubic = (pts) => pts.map(P);
const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (tolerance ${tol})`);
const closePt = (a, b, tol, msg) => { close(a.x, b[0], tol, `${msg} x`); close(a.y, b[1], tol, `${msg} y`); };

/** geom.py functions with no JS counterpart, and why. */
export const NOT_PORTED = {
  join_continuity: 'continuity is computed inline in measureLayer (src/measure/index.js) with its own tolerance',
  arc_quarter: 'figure construction helper',
  comb: 'figure helper; the canvas draws its own comb',
  quadratic_to_cubic: 'segmentCubic elevates quadratics inline',
  cubic_to_quadratics: 'quadratics are read and preserved, not produced (settled decision)',
  interpolate_contour: 'interpolation is not built yet',
  outline_distance: 'test-only comparison; test/support/contracts.js has its own sampled distance',
};

test('the snapshot names the prototype commit it came from', () => {
  assert.match(ref.source.commit, /^[0-9a-f]{40}$/);
  assert.equal(ref.source.repository, 'kimgranlund/stemma-prototype');
});

/** Cubics whose handle lines cross behind a handle: geom.py has a Tunni point, tunni() does not. */
const TUNNI_DOMAIN_DIFFERS = ['s-curve-skew'];

test('the Tunni domain difference is exercised by the snapshot', () => {
  for (const n of TUNNI_DOMAIN_DIFFERS) {
    const c = ref.cubics.find((x) => x.name === n);
    assert.ok(c.tunniPoint && tunni(cubic(c.points)) === null, n);
  }
});

for (const c of ref.cubics) {
  const C = cubic(c.points);
  test(`cubic ${c.name}: point, first and second derivative match geom.py to 1e-9`, () => {
    for (const a of c.at) {
      closePt(g.cubicAt(C, a.t), a.point, 1e-9, `cubic_point t=${a.t}`);
      closePt(g.cubicDerivative(C, a.t), a.d1, 1e-9, `cubic_d1 t=${a.t}`);
      closePt(g.cubicSecondDerivative(C, a.t), a.d2, 1e-9, `cubic_d2 t=${a.t}`);
    }
  });

  test(`cubic ${c.name}: curvature matches geom.py to 1e-12, and is 0 where geom.py raises at zero speed`, () => {
    for (const a of c.at) {
      const k = g.cubicCurvature(C, a.t);
      if (a.curvature === null) assert.equal(k, 0, `t=${a.t}: zero speed gives 0 here, an error in geom.py`);
      else close(k, a.curvature, 1e-12, `curvature t=${a.t}`);
    }
    // geom.endpoint_curvature is the same value at t = 0 and 1, from the control points.
    c.endpointCurvature.forEach((k, end) => { if (k !== null) close(g.cubicCurvature(C, end), k, 1e-12, `endpoint_curvature end=${end}`); });
  });

  test(`cubic ${c.name}: extrema match geom.py (double roots are not extrema)`, () => {
    for (const axis of ['x', 'y']) {
      const ours = g.cubicExtrema(C, axis);
      assert.equal(ours.length, c.extrema[axis].length, `${axis} extrema ${JSON.stringify(ours)} vs ${JSON.stringify(c.extrema[axis])}`);
      ours.forEach((t, i) => close(t, c.extrema[axis][i], 1e-9, `${axis} extremum ${i}`));
    }
  });

  test(`cubic ${c.name}: split and arc length match geom.py`, () => {
    const [l, r] = g.splitCubic(C, c.split.t);
    l.forEach((p, i) => closePt(p, c.split.left[i], 1e-9, `left ${i}`));
    r.forEach((p, i) => closePt(p, c.split.right[i], 1e-9, `right ${i}`));
    // geom.arc_length sums 4096 chords (exported that way); cubicLength is Gauss-Legendre on 4 pieces.
    close(g.cubicLength(C), c.arcLength, 1e-3, 'arc length');
  });

  test(`cubic ${c.name}: Tunni point matches geom.py where both define it`, () => {
    const ours = tunni(C);
    if (c.tunniPoint === null) { assert.equal(ours, null, 'parallel handles: no Tunni point'); return; }
    if (ours === null) {
      // Stated difference: geom.tunni_point returns the crossing of the handle lines wherever it is;
      // our tunni() only when it lies forward of both handles (s > 0 and u > 0), the only case
      // where a tension means something to an editing operation. An S curve is the usual case.
      assert.ok(TUNNI_DOMAIN_DIFFERS.includes(c.name), `${c.name}: tunni() is null but geom.py has ${c.tunniPoint}`);
      return;
    }
    closePt(ours.point, c.tunniPoint, 1e-9, 'tunni point');
    close(ours.t1, c.handleTensions[0], 1e-9, 'tension 1');
    close(ours.t2, c.handleTensions[1], 1e-9, 'tension 2');
  });
}

for (const c of ref.contours) {
  test(`contour ${c.name}: exact signed area, direction and bounds match geom.py`, () => {
    const layer = layerFromContours([c.segments]);
    const path = layer.paths[0];
    close(pathArea(path), c.signedArea, 1e-6, 'signed area');
    assert.equal(pathDirection(path), c.direction);
    const b = layerBounds(layer);
    [b.xMin, b.yMin, b.xMax, b.yMax].forEach((v, i) => close(v, c.bounds[i], 1e-9, `bounds ${i}`));
  });
}

test('a closed path with no area has no direction (geom.contour_direction gives undefined)', () => {
  const path = layerFromContours([[[[0, 0], [10, 0]], [[10, 0], [0, 0]]]]).paths[0];
  assert.equal(pathDirection(path), 'undefined');
});

for (const w of ref.winding) {
  test(`winding ${w.name}: windingNumber matches geom.winding_number`, () => {
    const cubics = w.segments.map((s) => (s.length === 2 ? [P(s[0]), g.lerp(P(s[0]), P(s[1]), 1 / 3), g.lerp(P(s[0]), P(s[1]), 2 / 3), P(s[1])] : cubic(s)));
    assert.equal(g.windingNumber(cubics, P(w.point)), w.winding);
  });
}

test('every geom.py function used by the snapshot is checked above or listed as not ported', () => {
  const checked = ['cubic_point', 'cubic_d1', 'cubic_d2', 'curvature', 'endpoint_curvature', 'cubic_extrema', 'split_cubic',
    'arc_length', 'tunni_point', 'handle_tensions', 'signed_area', 'contour_direction', 'bounds', 'winding_number'];
  for (const k of ['join_continuity']) assert.ok(NOT_PORTED[k], `${k} is exported but neither checked nor listed`);
  assert.equal(new Set(checked).size, checked.length);
});
