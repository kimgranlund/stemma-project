// Times the ink-outline pass: the union of every layer's paths, on 200 glyphs
// in 2 masters drawn as overlapping strokes (stems, bowls, arches, bars).
// This is the workload the pure-JS path booleans are compared on when a
// WebAssembly backend is tried (pathOps.use(backend)).
//
//   node scripts/bench-ink-outline.mjs [--glyphs 200] [--runs 5]

import { makeLayer } from '../src/core/model.js';
import { pathOps, inkOutline } from '../src/pathops/index.js';

const arg = (name, d) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? Number(process.argv[i + 1]) : d; };
const GLYPHS = arg('glyphs', 200), RUNS = arg('runs', 5);

// A seeded random, so every run times the same drawings.
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

const rect = (x, y, w, h) => ({ closed: true, points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] });
function oval(cx, cy, rx, ry, reverse = false) {
  const k = 0.5523;
  const pts = [
    [cx, cy - ry, 'smooth'], [cx + rx * k, cy - ry, 'o'], [cx + rx, cy - ry * k, 'o'], [cx + rx, cy, 'smooth'], [cx + rx, cy + ry * k, 'o'], [cx + rx * k, cy + ry, 'o'],
    [cx, cy + ry, 'smooth'], [cx - rx * k, cy + ry, 'o'], [cx - rx, cy + ry * k, 'o'], [cx - rx, cy, 'smooth'], [cx - rx, cy - ry * k, 'o'], [cx - rx * k, cy - ry, 'o'],
  ];
  return reverse ? reversed({ points: pts }) : { closed: true, points: pts };
}
function arch(x, y, w, h, t) {
  // An n-shoulder as one closed stroke, counterclockwise like any outer contour.
  return reversed({ closed: true, points: [
    [x, y], [x, y + h * 0.6, 'o'], [x + w * 0.2, y + h, 'o'], [x + w * 0.5, y + h, 'smooth'], [x + w * 0.85, y + h, 'o'], [x + w, y + h * 0.7, 'o'], [x + w, y + h * 0.3],
    [x + w, 0], [x + w - t, 0], [x + w - t, y + h * 0.3], [x + w - t, y + h * 0.6, 'o'], [x + w * 0.75, y + h - t, 'o'], [x + w * 0.5, y + h - t, 'smooth'], [x + w * 0.3, y + h - t, 'o'], [x + t, y + h * 0.55, 'o'], [x + t, y],
  ] });
}
const reversed = (spec) => ({ closed: true, points: [spec.points[0], ...spec.points.slice(1).reverse()] });

function drawGlyph(i, bold) {
  const stem = bold ? 110 : 40;
  const j = () => (rnd() - 0.5) * 6;
  const kind = i % 4;
  const specs = [];
  if (kind === 0) { // b/d/p/q: stem + bowl ring
    specs.push(rect(60 + j(), 0, stem, 720));
    specs.push(oval(300 + j(), 250, 220, 260), oval(300, 250, 220 - stem, 260 - stem * 0.8, true));
  } else if (kind === 1) { // n/h: stem + arch
    specs.push(rect(60 + j(), 0, stem, 500));
    specs.push(arch(60, 280 + j(), 420, 220, stem));
  } else if (kind === 2) { // H/A-ish: two stems + bar
    specs.push(rect(60, 0, stem, 700), rect(460 + j(), 0, stem, 700), rect(40, 320 + j(), 520, stem * 0.8));
  } else { // e/o-ish with a crossbar and a cross stroke
    specs.push(oval(300, 250, 240, 260), oval(300, 250, 240 - stem, 260 - stem * 0.8, true), rect(70, 230 + j(), 460, stem * 0.7), rect(270 + j(), -50, stem * 0.6, 600));
  }
  return makeLayer(`g${i}`, bold ? 'bold' : 'light', 600, specs);
}

const layers = [];
for (let i = 0; i < GLYPHS; i++) for (const bold of [false, true]) layers.push(drawGlyph(i, bold));
const nodes = layers.reduce((s, l) => s + l.paths.reduce((a, p) => a + p.points.filter((q) => q.kind === 'node').length, 0), 0);

// Warm up, then time fresh layer objects each run (inkOutline caches per layer).
for (const l of layers.slice(0, 20)) pathOps.union(l.paths);
const times = [];
let junctions = 0, outPaths = 0;
for (let r = 0; r < RUNS; r++) {
  const fresh = layers.map((l) => ({ ...l }));
  const t0 = performance.now();
  junctions = 0; outPaths = 0;
  for (const l of fresh) {
    const o = inkOutline(l);
    outPaths += o.layer.paths.length;
    for (const s of o.source.values()) if (s.junction) junctions++;
  }
  times.push(performance.now() - t0);
}
times.sort((a, b) => a - b);
const median = times[Math.floor(times.length / 2)];
console.log(`backend ${pathOps.backend}: ${layers.length} layers (${GLYPHS} glyphs x 2 masters), ${nodes} source nodes`);
console.log(`ink outline pass: median ${median.toFixed(1)} ms over ${RUNS} runs (${(median / layers.length).toFixed(2)} ms per layer), best ${times[0].toFixed(1)} ms`);
console.log(`result: ${outPaths} paths, ${junctions} junction corners`);
