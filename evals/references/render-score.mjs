// Fit each silhouette once, preserving width/height. Centre ink, never individual parts.
import { decodeImage } from '../../src/reference/index.js';
import { polygonsOf, fillPolygons } from '../../src/reference/raster.js';

export const side = 128;

function frame(points) {
  let l = Infinity, r = -Infinity, b = Infinity, t = -Infinity;
  for (const { x, y } of points) {
    l = Math.min(l, x);
    r = Math.max(r, x);
    b = Math.min(b, y);
    t = Math.max(t, y);
  }
  if (!(l < r && b < t)) throw Error('Empty or invalid silhouette');
  return { l, r, b, t, cx: (l + r) / 2, cy: (b + t) / 2, scale: (side - 8) / Math.max(r - l, t - b) };
}

export async function reference(bytes) {
  const { rgba, width, height } = await decodeImage(bytes);
  const ink = (x, y) => x >= 0 && y >= 0 && x < width && y < height && rgba[(y * width + x) * 4] < 128;
  const points = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (ink(x, y)) points.push({ x, y }, { x: x + 1, y: y + 1 });
  }
  const { cx, cy, scale } = frame(points);
  const sample = (i, c) => Math.floor((i + 0.5 - side / 2) / scale + c);
  return new Uint8Array(side * side).map((_, i) => +ink(sample(i % side, cx), sample(Math.floor(i / side), cy)));
}

export function drawing(paths) {
  const polygons = polygonsOf(paths, 32);
  if (polygons.length !== paths.length) throw Error('Open or degenerate path');
  // A diagonal retrace can still light individual pixels through rounding at crossings.
  // Require a non-collinear triple, without cancelling the lobes of a self-intersection.
  for (const poly of polygons) {
    const a = poly[0], b = poly.find(p => p.x !== a.x || p.y !== a.y);
    if (!b || !poly.some(p => Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) > 1e-7)) {
      throw Error('Degenerate outline');
    }
  }
  const { cx, cy, scale, l, r, b, t } = frame(polygons.flat());
  if (l < 0 || r > 600 || b < -180 || t > 760) throw Error('Outside drawing bounds');
  const mapped = polygons.map(poly => poly.map(({ x, y }) => ({
    x: side / 2 + (x - cx) * scale, y: side / 2 - (y - cy) * scale,
  })));
  const mask = fillPolygons(mapped, side, side);
  if (!mask.some(Boolean)) throw Error('No visible ink');
  // Nonzero fill can cancel opposite contours. An invisible extremum must not shrink
  // or translate the sketch. Allow one pixel for sampling a thin tip at pixel centres.
  const zoom = 4, size = side * zoom;
  const detail = fillPolygons(mapped.map(poly => poly.map(p => ({ x: p.x * zoom, y: p.y * zoom }))), size, size);
  const edges = [];
  for (let y = 0; y < size; y++) {
    const row = detail.subarray(y * size, (y + 1) * size);
    // Coincident diagonal edges can produce a single hit on a scanline.
    // Only count support spanning at least two adjacent subpixels.
    let left = row.indexOf(1), right = row.lastIndexOf(1);
    while (left >= 0 && !row[left + 1]) left = row.indexOf(1, left + 1);
    if (left < 0) continue;
    while (!row[right - 1]) right = row.lastIndexOf(1, right - 1);
    for (const x of [left, right]) {
      edges.push({ x: (x + 0.5) / zoom, y: (y + 0.5) / zoom });
    }
  }
  const actual = frame(edges), expected = frame(mapped.flat());
  if (['l', 'r', 'b', 't'].some(k => Math.abs(actual[k] - expected[k]) > 1)) throw Error('Invisible outline extent');
  return mask;
}

export function overlap(a, b) {
  let union = 0, intersection = 0;
  for (let i = 0; i < a.length; i++) {
    union += a[i] | b[i];
    intersection += a[i] & b[i];
  }
  return intersection / union;
}

function wilson(wins, n) {
  const z = 1.96, p = wins / n, d = 1 + z ** 2 / n;
  const middle = (p + z ** 2 / (2 * n)) / d;
  const margin = z * Math.sqrt((p * (1 - p) + z ** 2 / (4 * n)) / n) / d;
  return [middle - margin, middle + margin];
}

export function summarize(rows, tasks) {
  const values = arm => tasks.map(({ id }) => {
    const matches = rows.filter(r => r.arm === arm && r.id === id);
    const s = matches[0]?.score;
    if (matches.length !== 1 || !Number.isFinite(s) || s < 0 || s > 1) throw Error('Missing or invalid attempt');
    return s;
  });
  const n = tasks.length;
  if (rows.length !== 3 * n || n !== 12) throw Error('Expected 12 triples');
  const mean = a => a.reduce((sum, x) => sum + x, 0) / n;
  const text = values('text'), image = values('image'), notes = values('notes');
  const failures = rows.filter(r => r.errors.length || r.spill || !r.undone).length;
  const compare = (a, b) => {
    const gain = mean(a) - mean(b);
    const wins = a.filter((x, i) => x > b[i]).length;
    return { gain, wins, n, wilson95: wilson(wins, n), meetsThreshold: gain + 1e-12 >= 0.05 && wins >= 8 && !failures };
  };
  const vsText = compare(notes, text), vsImage = compare(notes, image);
  return {
    means: { text: mean(text), image: mean(image), notes: mean(notes) },
    failures, vsText, vsImage, imageVsText: compare(image, text),
    material: vsText.meetsThreshold && vsImage.meetsThreshold,
  };
}
