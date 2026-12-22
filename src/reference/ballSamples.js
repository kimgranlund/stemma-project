// Two local cross-sections of an isolated terminal, in pixels. The specimen reader's
// ball-to-median estimate uses the whole glyph. It cannot give the adjoining stroke width.
import { partsOf } from './bitmap.js';
/** @import { Crop } from './traits.js' */

/**
 * Find the single arm leaving a disc. Two arms or a winding neck have no reliable
 * normal at this resolution. Sample at least once per pixel around the circle.
 * @param {(x: number, y: number) => boolean} ink relative to the disc centre
 * @param {number} radius
 */
function arm(ink, radius) {
  const n = Math.ceil(2 * Math.PI * radius);
  let x = 0, y = 0, hits = 0, arcs = 0;
  let prev = ink(radius, 0);
  for (let i = 1; i <= n; i++) {
    const a = i * 2 * Math.PI / n, c = Math.cos(a), s = Math.sin(a);
    const on = ink(radius * c, radius * s);
    if (on) {
      x += c;
      y += s;
      hits++;
      if (!prev) arcs++;
    }
    prev = on;
  }
  const length = Math.hypot(x, y);
  if (arcs !== 1 || hits < 3 || hits > n / 5 || !length) return null;
  return [x / length, y / length];
}

/**
 * Recheck connectivity on the original ink. A nearby detached dot must not
 * supply either sample. Return null rather than substituting a median.
 * @param {Crop} crop
 * @param {number[]} box glyph in page coordinates
 */
export function ballSampler({ mask, width, height }, box) {
  const { labels, parts } = partsOf(mask, width, height);
  /** @param {number} x @param {number} y @param {number} r centre in page coordinates and radius */
  return function sample(x, y, r) {
    if (r < 5 || r > Math.min(width, height)) return null;
    /** @param {number} dx @param {number} dy */
    const ink = (dx, dy) => {
      const i = Math.round(x + dx) - box[0], j = Math.round(y + dy) - box[1];
      return i >= 0 && i < width && j >= 0 && j < height && labels[j * width + i] === parts[0]?.label;
    };
    const near = arm(ink, 1.4 * r), far = arm(ink, 1.8 * r);
    if (!near || !far || near[0] * far[0] + near[1] * far[1] < 0.99) return null;
    const [u, v] = near;
    for (let t = 0; t <= 1.8 * r; t += 0.5) if (!ink(t * u, t * v)) return null;

    // March along the normal in quarter pixels, locating the edge halfway between
    // the last ink and first paper samples. Reject unbounded and off-centre cuts.
    /** @param {number} t */
    function section(t) {
      const edges = [-1, 1].map(sign => {
        let d = 0;
        while (d <= 1.3 * r && ink(t * u - sign * d * v, t * v + sign * d * u)) d += 0.25;
        return d - 0.125;
      });
      const [a, b] = edges;
      if (Math.min(a, b) < 1 || Math.max(a, b) >= 1.3 * r || Math.abs(a - b) > Math.max(2, 0.15 * r)) return null;
      return { width: a + b, at: [x + t * u, y + t * v] };
    }
    const bulb = [-0.15 * r, 0, 0.15 * r].map(section).sort((a, b) => (b?.width ?? 0) - (a?.width ?? 0))[0];
    const neck = section(1.6 * r);
    if (!bulb || !neck || bulb.width < 1.65 * r || bulb.width > 2.35 * r || neck.width < 3 || neck.width >= 0.75 * bulb.width) return null;
    // Adjacent cuts can agree inside a gradual flare. Require a plateau over
    // the entire interval, allowing one raster pixel of edge variation.
    let narrow = neck.width, wide = neck.width;
    for (let k = 13; k <= 20; k++) {
      const cut = section(k * r / 10);
      if (!cut) return null;
      narrow = Math.min(narrow, cut.width);
      wide = Math.max(wide, cut.width);
    }
    if (wide - narrow > 1) return null;
    return { unit: 'px', axis: 'y-down', diameter: bulb.width, diameterAt: bulb.at, stroke: neck.width, strokeAt: neck.at };
  };
}
