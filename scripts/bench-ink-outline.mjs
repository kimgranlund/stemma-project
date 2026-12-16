// Times the ink-outline pass: the union of every layer's paths, on 200 glyphs
// in 2 masters drawn as overlapping strokes (stems, bowls, arches, bars).
// This is the workload the pure-JS path booleans are compared on when a
// WebAssembly backend is tried (pathOps.use(backend)); the results are in
// docs/design/bezier-editor-spec.md, "WebAssembly path booleans, benchmarked".
//
//   node scripts/bench-ink-outline.mjs [--glyphs 200] [--runs 5]
//       [--backend js | pathkit | canvaskit | clipper2 | path/to/backend.mjs] [--modules DIR] [--compare]
//
// --backend names a WebAssembly adapter in scripts/bench-backends/ or a module whose default export is
// a backend ({ name, boolean, fit }) or an async function returning one. The WebAssembly packages are
// not dependencies of this repo: --modules is a folder outside it where they are installed with
// `npm i --no-save`. --compare checks every layer's result against the JS backend's: the area of
// their xor and the signed area (which catches a reversed contour) for the shape, then, where the
// ids agree, every point's place. It exits 1 when a layer's shape, ids or points differ.

import { makeLayer, pathArea, flattenPath } from '../src/core/model.js';
import { pathOps, inkOutline, jsBackend } from '../src/pathops/index.js';

const argv = process.argv.slice(2);
const str = (name, d) => { const i = argv.indexOf(`--${name}`); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : d; };
const num = (name, d) => {
  const v = str(name, null);
  if (v === null) return d;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) { console.error(`--${name} takes a whole number of 1 or more, as in --${name} ${d}; got ${v}`); process.exit(2); }
  return n;
};
const GLYPHS = num('glyphs', 200), RUNS = num('runs', 5);
const BACKEND = str('backend', 'js'), MODULES = str('modules', null), COMPARE = argv.includes('--compare');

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

const backend = await loadBackend(BACKEND);
pathOps.use(backend);

// Warm up on one full pass, so the JIT and WebAssembly tier-up have settled for either backend,
// then time fresh layer objects each run (inkOutline caches per layer).
for (const l of layers) inkOutline({ ...l });
if (backend.stats) for (const k of Object.keys(backend.stats)) backend.stats[k] = 0;
const times = [], perLayer = [];
let results = [];
for (let r = 0; r < RUNS; r++) {
  const fresh = layers.map((l) => ({ ...l }));
  const t0 = performance.now();
  results = fresh.map((l) => { const a = performance.now(); const o = inkOutline(l); perLayer.push(performance.now() - a); return o; });
  times.push(performance.now() - t0);
}
times.sort((a, b) => a - b);
perLayer.sort((a, b) => a - b);
const median = times[Math.floor(times.length / 2)];
const pct = (q) => perLayer[Math.min(perLayer.length - 1, Math.floor(q * perLayer.length))];
let junctions = 0, outPaths = 0;
for (const o of results) { outPaths += o.layer.paths.length; for (const s of o.source.values()) if (s.junction) junctions++; }
console.log(`backend ${pathOps.backend}: ${layers.length} layers (${GLYPHS} glyphs x 2 masters), ${nodes} source nodes, Node ${process.versions.node}`);
console.log(`ink outline pass: median ${median.toFixed(1)} ms over ${RUNS} runs (${(median / layers.length).toFixed(3)} ms per layer), best ${times[0].toFixed(1)} ms`);
console.log(`per layer: median ${pct(0.5).toFixed(3)} ms, p95 ${pct(0.95).toFixed(3)} ms, max ${perLayer[perLayer.length - 1].toFixed(3)} ms`);
console.log(`result: ${outPaths} paths, ${junctions} junction corners`);
if (backend.initMs !== undefined) console.log(`load: ${backend.initMs.toFixed(1)} ms to compile and start; ${(backend.wasmBytes / 1024).toFixed(0)} KB .wasm + ${(backend.glueBytes / 1024).toFixed(0)} KB glue`);
if (backend.stats) {
  const s = backend.stats, per = (ms) => `${(ms / RUNS).toFixed(1)} ms`;
  console.log(`split per pass: marshalling ${per(s.marshalMs)}, operation ${per(s.opMs)}, source-map recovery ${per(s.recoverMs)}${s.unmatched ? `; ${s.unmatched / RUNS} output segments matched no source segment` : ''}`);
}

if (COMPARE) {
  // Geometry against the JS backend, layer by layer. A fresh layer keeps inkOutline's cache out of it.
  // The xor's area over the outline's length is the mean gap between the two outlines; a 10-unit ink
  // trap gives about 0.03 on these glyphs. The JS xor folds outlines closer than about 0.01 to 0.02
  // units into one, so below that the gap reads zero and the points are compared instead, by id.
  const GAP_TOL = 0.002, POINT_TOL = 1e-3;
  let bad = 0, worst = null, sameIds = 0, pathDiff = 0, maxGap = 0, maxMove = 0, unmatchedIds = 0;
  results.forEach((o, i) => {
    const js = jsBackend.boolean(layers[i].paths.filter((p) => p.closed), [], 'union');
    const area = (ps) => ps.reduce((a, p) => a + pathArea(p), 0);
    const xor = Math.abs(area(jsBackend.boolean(js.paths, o.layer.paths.filter((p) => p.closed), 'xor').paths));
    const signed = Math.abs(area(js.paths) - area(o.layer.paths.filter((p) => p.closed)));
    const length = js.paths.reduce((a, p) => a + perimeter(p), 0);
    const gap = (xor + signed) / length;
    maxGap = Math.max(maxGap, gap);
    if (js.paths.length !== o.layer.paths.filter((p) => p.closed).length) pathDiff++;
    // Ids up to where each loop starts: a loop of junctions alone has no source start node.
    const ids = (ps) => ps.map((p) => { const n = p.points.map((q) => q.id); const s = n.indexOf([...n].sort()[0]); return p.id + ':' + n.slice(s).concat(n.slice(0, s)).join(','); }).join('|');
    const idsMatch = ids(js.paths) === ids(o.layer.paths.filter((p) => p.closed));
    if (idsMatch) sameIds++; else unmatchedIds++;
    let move = 0;
    if (idsMatch) {
      const at = new Map(o.layer.paths.flatMap((p) => p.points.map((q) => [p.id + '/' + q.id, q])));
      for (const p of js.paths) for (const q of p.points) { const r = at.get(p.id + '/' + q.id); move = Math.max(move, Math.hypot(r.x - q.x, r.y - q.y)); }
      maxMove = Math.max(maxMove, move);
    }
    if (gap > GAP_TOL || move > POINT_TOL || !idsMatch) {
      bad++;
      if (!worst || gap + move > worst.gap + worst.move) worst = { layer: `${layers[i].glyph}/${layers[i].masterId}`, xor, signed, gap, move, idsMatch };
    }
  });
  console.log(`compare with js: ${layers.length - bad} of ${layers.length} layers match (mean gap within ${GAP_TOL} units, largest ${maxGap.toExponential(1)}; same ids, up to where a loop starts, on ${sameIds}; points within ${POINT_TOL} units, largest move ${maxMove.toExponential(1)}); path count differs on ${pathDiff}`);
  if (backend.stats?.unmatched) { console.log(`${backend.stats.unmatched} output segments lay on no source segment`); process.exit(1); }
  if (bad) {
    console.log(`worst: ${worst.layer}, xor area ${worst.xor.toFixed(2)} unit², signed area off by ${worst.signed.toFixed(2)}, mean gap ${worst.gap.toFixed(4)} units, ${worst.idsMatch ? `largest point move ${worst.move.toExponential(1)} units` : 'ids differ from js'}`);
    process.exit(1);
  }
}

function perimeter(path) {
  const pts = flattenPath(path, 16);
  let l = 0;
  for (let i = 0; i < pts.length; i++) l += Math.hypot(pts[(i + 1) % pts.length].x - pts[i].x, pts[(i + 1) % pts.length].y - pts[i].y);
  return l;
}

async function loadBackend(name) {
  if (name === 'js') return jsBackend;
  const adapters = {
    pathkit: async () => (await import('./bench-backends/skia.mjs')).loadSkia({ modules: needModules(), build: 'pathkit' }),
    canvaskit: async () => (await import('./bench-backends/skia.mjs')).loadSkia({ modules: needModules(), build: 'canvaskit' }),
    clipper2: async () => (await import('./bench-backends/clipper2.mjs')).loadClipper2({ modules: needModules() }),
  };
  if (adapters[name]) return adapters[name]();
  const { pathToFileURL } = await import('node:url');
  const { resolve } = await import('node:path');
  const mod = await import(pathToFileURL(resolve(name)).href);
  const b = typeof mod.default === 'function' ? await mod.default({ modules: MODULES }) : mod.default;
  if (!b) { console.error(`--backend ${name}: the module has no default export. Export a backend ({ name, boolean, fit }) or an async function returning one.`); process.exit(2); }
  return b;
}
function needModules() {
  if (MODULES) return MODULES;
  console.error(`--backend ${BACKEND} needs --modules DIR: a folder outside the repo with the package installed, as in\n  mkdir /tmp/wasm-bench && cd /tmp/wasm-bench && npm i --no-save pathkit-wasm@1.0.0 canvaskit-wasm@0.42.0 clipper2-wasm@0.4.0`);
  process.exit(2);
}
