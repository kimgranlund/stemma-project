// Fuzz two-master closed strokes and compare them with another commit, in one process (#488). Ten seeded kinds, each
// with its own fixed offset so a kind's strokes do not depend on which other kinds run:
//   bowl, d   a line closed by a curve (a D; bowl turns it anywhere), widths 3 to 160 per node
//   round     an ellipse, 15 to 300 each way, level or turned; constant is the same at one width
//   free      3 to 6 smooth nodes round a centre; star and blob, 12 nodes, alternate or random radii, widths 40 to 130
//   eight     a figure-eight; polygon, 3 to 6 corners; tri, a triangle of lines rounded by small arcs at one width
// Bold is 1.1 to 3 times Light. Per kind it prints strokes whose plan differs from the base, those trimmed or with a drop,
// findings gained by addStroke alone (gainAlone) and after addExtremes (gainX), findings lost, strokes that were clean
// but for missingExtremum and are not now, the ink measure (the share of the true stroke, a union of discs along the
// skeleton, left unfilled, and filled area more than 0.75 units outside it; worse by 0.5 % or 20 square units), the
// largest rise in missing ink and how many rise by over 2 points, the plan's time in ms on both, and with --rotate whether
// a stroke draws the same points, handles too, from every start node (rotDiff) and with its masters named in the other
// order (orderDiff). Only strokes whose plan differs from the base are tested.
// Changes nothing in the repo.
//
//   node scripts/closed-stroke-fuzz.mjs [--base origin/main] [--kinds bowl,round,...] [--seed 1] [--count 300] [--scale 1] [--rotate]
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const ALL = ['bowl', 'round', 'd', 'free', 'eight', 'polygon', 'constant', 'star', 'blob', 'tri'];
const kinds = opt('--kinds', ALL.join(',')).split(',');
const scaleBy = +opt('--scale', '1');
const seed = +opt('--seed', '1'), count = +opt('--count', '300');
const base = opt('--base', 'origin/main');
const rotate = argv.includes('--rotate');
if (kinds.some((k) => !ALL.includes(k))) { console.error(`closed-stroke-fuzz: --kinds are ${ALL.join(', ')}`); process.exit(2); }
async function tree(dir) {
  const imp = (p) => import(pathToFileURL(dir + '/' + p).href);
  const { registry } = await imp('src/kernel/index.js');
  const { runStepsOnFont } = await imp('src/core/compose.js');
  const { createSampleFont } = await imp('src/data/sampleFont.js');
  const { roundLayer } = await imp('src/core/model.js');
  const { checkGlyph } = await imp('src/core/checks.js');
  const { strokePlan, expandStroke } = await imp('src/core/stroke.js');
  const font = createSampleFont();
  return { registry, runStepsOnFont, roundLayer, checkGlyph, strokePlan, expandStroke, font };
}
function rng(s) { let a = s >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const r1 = (v) => Math.round(v * 100) / 100;
function makeClosed(r, kind) {
  const B = (a, b) => a + (b - a) * r(), pick = (xs) => xs[Math.floor(r() * xs.length)];
  const cx = B(300, 500), cy = B(300, 500);
  let pts;
  const K = 0.5523;
  const ell = (rx, ry, rot = 0) => {
    const c = Math.cos(rot), s = Math.sin(rot), T = ([x, y, t]) => [cx + x * c - y * s, cy + x * s + y * c, t];
    return [[0, -ry, 'smooth'], [K * rx, -ry, 'o'], [rx, -K * ry, 'o'], [rx, 0, 'smooth'], [rx, K * ry, 'o'], [K * rx, ry, 'o'], [0, ry, 'smooth'], [-K * rx, ry, 'o'], [-rx, K * ry, 'o'], [-rx, 0, 'smooth'], [-rx, -K * ry, 'o'], [-K * rx, -ry, 'o']].map(T);
  };
  if (kind === 'star' || kind === 'blob') {
    const n = 12, R = B(150, 300), a0 = B(0, 6.3);
    const ns = Array.from({ length: n }, (_, i) => { const a = a0 + (i * 2 * Math.PI) / n; const q = kind === 'star' ? (i % 2 ? R * 0.55 : R) : R * B(0.6, 1); return { p: [cx + q * Math.cos(a), cy + q * Math.sin(a)], a }; });
    pts = [];
    ns.forEach((nd, i) => { const nx = ns[(i + 1) % n], L = Math.hypot(nx.p[0] - nd.p[0], nx.p[1] - nd.p[1]) * 0.35;
      pts.push([...nd.p, 'smooth']); pts.push([nd.p[0] - L * Math.sin(nd.a), nd.p[1] + L * Math.cos(nd.a), 'o']); pts.push([nx.p[0] + L * Math.sin(nx.a), nx.p[1] - L * Math.cos(nx.a), 'o']); });
  } else if (kind === 'tri') {
    // A rounded triangle: three lines joined by three small arcs, constant width (Fable's review of the redesign, B2).
    const R = B(80, 250), a0 = B(0, 6.3), rc = B(5, 30), k = 0.5523;
    const V = [0, 1, 2].map((i) => [cx + R * Math.cos(a0 + i * 2.094), cy + R * Math.sin(a0 + i * 2.094)]);
    pts = [];
    V.forEach((v, i) => { const u = V[(i + 2) % 3], w = V[(i + 1) % 3];
      const d1 = Math.hypot(v[0] - u[0], v[1] - u[1]), d2 = Math.hypot(w[0] - v[0], w[1] - v[1]);
      const e1 = [(v[0] - u[0]) / d1, (v[1] - u[1]) / d1], e2 = [(w[0] - v[0]) / d2, (w[1] - v[1]) / d2];
      const p0 = [v[0] - e1[0] * rc, v[1] - e1[1] * rc], p3 = [v[0] + e2[0] * rc, v[1] + e2[1] * rc];
      pts.push([...p0, 'smooth'], [p0[0] + e1[0] * rc * k, p0[1] + e1[1] * rc * k, 'o'], [p3[0] - e2[0] * rc * k, p3[1] - e2[1] * rc * k, 'o'], [...p3, 'smooth']); });
  } else if (kind === 'round' || kind === 'constant') pts = ell(B(15, 300), B(15, 300), r() < 0.5 ? 0 : B(0, Math.PI));
  else if (kind === 'bowl' || kind === 'd') {
    const w = B(15, 200), h = B(15, 300), dir = r() < 0.5 ? 1 : -1;
    // A D: a vertical line on the right (closing join), a bowl out to the left.
    const top = [cx, cy + h / 2], bot = [cx, cy - h / 2], far = [cx - dir * w, cy];
    const k1 = B(0.3, 0.8), k2 = B(0.3, 0.8);
    pts = [top, [cx - dir * w * k1, top[1], 'o'], [far[0], cy + h / 2 * k2, 'o'], [far[0], cy, 'smooth'], [far[0], cy - h / 2 * k2, 'o'], [cx - dir * w * k1, bot[1], 'o'], bot];
    if (kind === 'bowl') { const a = B(0, 2 * Math.PI), c = Math.cos(a), s = Math.sin(a); pts = pts.map(([x, y, t]) => [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c, t]); }
  } else if (kind === 'polygon') {
    const n = 3 + Math.floor(r() * 4), R = B(20, 300), a0 = B(0, 6.3);
    pts = Array.from({ length: n }, (_, i) => { const a = a0 + (i * 2 * Math.PI) / n + B(-0.3, 0.3), q = R * B(0.6, 1); return [cx + q * Math.cos(a), cy + q * Math.sin(a)]; });
  } else if (kind === 'eight') {
    const a = B(30, 300), b = B(15, 200);
    pts = [[cx, cy, 'smooth'], [cx + a * 0.6, cy + b, 'o'], [cx + a, cy + b, 'o'], [cx + a, cy, 'smooth'], [cx + a, cy - b, 'o'], [cx + a * 0.6, cy - b, 'o'], [cx, cy, 'smooth'], [cx - a * 0.6, cy + b, 'o'], [cx - a, cy + b, 'o'], [cx - a, cy, 'smooth'], [cx - a, cy - b, 'o'], [cx - a * 0.6, cy - b, 'o']];
    pts[6] = [cx + 0.001, cy - 0.001, 'smooth']; // two nodes apart
  } else { // free
    const n = 3 + Math.floor(r() * 4), R = B(30, 300), a0 = B(0, 6.3);
    const ns = Array.from({ length: n }, (_, i) => { const a = a0 + (i * 2 * Math.PI) / n + B(-0.25, 0.25), q = R * B(0.5, 1); return { p: [cx + q * Math.cos(a), cy + q * Math.sin(a)], a }; });
    pts = [];
    ns.forEach((nd, i) => { const nx = ns[(i + 1) % n], L = Math.hypot(nx.p[0] - nd.p[0], nx.p[1] - nd.p[1]) * B(0.2, 0.5), L2 = L * B(0.6, 1.4);
      pts.push([...nd.p, 'smooth']); pts.push([nd.p[0] - L * Math.sin(nd.a), nd.p[1] + L * Math.cos(nd.a), 'o']); pts.push([nx.p[0] + L2 * Math.sin(nx.a), nx.p[1] - L2 * Math.cos(nx.a), 'o']); });
  }
  pts = pts.map((p) => (p[2] ? [r1(p[0]), r1(p[1]), p[2]] : [r1(p[0]), r1(p[1])]));
  const nodes = pts.filter((p) => p[2] !== 'o').length;
  const size = Math.max(...pts.map((p) => p[0])) - Math.min(...pts.map((p) => p[0])) + Math.max(...pts.map((p) => p[1])) - Math.min(...pts.map((p) => p[1]));
  const wl = () => (kind === 'star' || kind === 'blob' ? B(40, 130) : B(3, Math.min(160, size / 3))), mul = B(1.1, 3);
  const one = wl();
  const widths = Array.from({ length: nodes }, () => { const l = kind === 'constant' || kind === 'tri' ? one : wl(); return { Light: r1(l), Bold: r1(l * mul) }; });
  return { points: pts, widths, join: pick(['miter', 'bevel', 'round']), closed: true };
}
/** Scale a stroke's points and widths about the origin. */
function scaled(a, k) { if (k === 1) return a; return { ...a, points: a.points.map((p) => [p[0] * k, p[1] * k, ...(p[2] ? [p[2]] : [])]), widths: a.widths.map((w) => ({ Light: w.Light * k, Bold: w.Bold * k })) }; }
/** Rotate a closed skeleton to start at its k-th node. */
function rotateArgs(args, k) {
  const idx = args.points.map((p, i) => (p[2] !== 'o' ? i : -1)).filter((i) => i >= 0);
  const s = idx[k % idx.length];
  return { ...args, points: [...args.points.slice(s), ...args.points.slice(0, s)], widths: [...args.widths.slice(k % idx.length), ...args.widths.slice(0, k % idx.length)] };
}
function run(T, args) {
  const masters = ['m-light', 'm-bold'];
  const skel = { points: args.points, closed: true };
  const ms = ['Light', 'Bold'].map((m) => ({ skeleton: skel, widths: args.widths.map((w) => w[m]) }));
  const t0 = performance.now();
  let plan; try { plan = T.strokePlan(skel, { join: args.join, masters: ms }); } catch (e) { return { error: e.message }; }
  const ms_ = performance.now() - t0;
  const out = { plan: JSON.stringify(plan), ms: ms_, codes: {}, codesX: {}, paths: null };
  for (const [ext, key] of [[false, 'codes'], [true, 'codesX']]) {
    try {
      const { font } = T.runStepsOnFont(T.registry, T.font, masters[0], [{ op: 'createGlyph', args: { glyph: 'g' } }, { op: 'addStroke', glyph: 'g', args }, ...(ext ? [{ op: 'addExtremes', glyph: 'g', args: {} }] : [])]);
      const g = font.glyphs.g;
      const rounded = { ...g, layers: Object.fromEntries(Object.entries(g.layers).map(([m, l]) => [m, T.roundLayer(l)])) };
      if (!ext) out.paths = masters.map((m) => rounded.layers[m].paths.map((p) => p.points.map((q) => [q.x, q.y, q.kind === 'node' ? 'n' : 'o'])));
      for (const w of T.checkGlyph(rounded)) { const k = w.code; out[key][k] = (out[key][k] ?? 0) + 1; }
    } catch (e) { out[key].error = 1; }
  }
  return out;
}
// Ink measure against the true stroke: union of discs along the skeleton (sampled by arc).
function envelope(args, paths, mName) {
  const half = args.widths.map((w) => w[mName] / 2);
  const P = args.points, segs = [], nodes = [];
  let pend = [];
  const all = [...P, P[0]];
  for (const [x, y, t] of all) { if (t === 'o') { pend.push([x, y]); continue; } const q = [x, y]; if (nodes.length) { const p0 = nodes.at(-1); segs.push(pend.length === 2 ? [p0, pend[0], pend[1], q] : [p0, q]); } nodes.push(q); pend = []; }
  const at = (c, t) => { if (c.length === 2) return [c[0][0] + (c[1][0] - c[0][0]) * t, c[0][1] + (c[1][1] - c[0][1]) * t]; const u = 1 - t; return [0, 1].map((k) => u * u * u * c[0][k] + 3 * u * u * t * c[1][k] + 3 * u * t * t * c[2][k] + t * t * t * c[3][k]); };
  const discs = [];
  segs.forEach((c, k) => { const ha = half[k], hb = half[(k + 1) % half.length]; for (let i = 0; i <= 200; i++) discs.push([...at(c, i / 200), ha + (hb - ha) * i / 200]); });
  const xs = discs.map((d) => d[0] - d[2]), xe = discs.map((d) => d[0] + d[2]), ys = discs.map((d) => d[1] - d[2]), ye = discs.map((d) => d[1] + d[2]);
  const x0 = Math.min(...xs) - 2, x1 = Math.max(...xe) + 2, y0 = Math.min(...ys) - 2, y1 = Math.max(...ye) + 2;
  const step = Math.max(1, Math.max(x1 - x0, y1 - y0) / 250);
  const W = Math.ceil((x1 - x0) / step), H = Math.ceil((y1 - y0) / step);
  const truth = new Uint8Array(W * H), near = new Uint8Array(W * H);
  for (const [dx, dy, h] of discs) {
    const R = h + 0.75;
    for (let j = Math.max(0, Math.floor((dy - R - y0) / step)); j <= Math.min(H - 1, Math.ceil((dy + R - y0) / step)); j++) {
      const y = y0 + (j + 0.5) * step, ry = R * R - (y - dy) ** 2; if (ry < 0) continue;
      const span = Math.sqrt(ry), spanIn = h * h - (y - dy) ** 2 >= 0 ? Math.sqrt(h * h - (y - dy) ** 2) : -1;
      for (let i = Math.max(0, Math.floor((dx - span - x0) / step)); i <= Math.min(W - 1, Math.ceil((dx + span - x0) / step)); i++) {
        const x = x0 + (i + 0.5) * step, d = Math.abs(x - dx);
        if (d <= span) near[j * W + i] = 1;
        if (spanIn >= 0 && d <= spanIn) truth[j * W + i] = 1;
      }
    }
  }
  // fill: nonzero winding per row
  const edges = [];
  for (const pts of paths) {
    const n = pts.length; let j = pts.findIndex((q) => q[2] === 'n'); const poly = [];
    for (let c = 0; c < n;) { if (pts[(j + 1) % n][2] === 'o') { const cb = [0, 1, 2, 3].map((k) => pts[(j + k) % n]); for (let s = 0; s < 24; s++) poly.push(at(cb.map((q) => [q[0], q[1]]), s / 24)); j += 3; c += 3; } else { poly.push(pts[j % n]); j++; c++; } }
    poly.forEach((a, i) => edges.push([a, poly[(i + 1) % poly.length]]));
  }
  let tc = 0, miss = 0, extra = 0;
  for (let j = 0; j < H; j++) {
    const y = y0 + (j + 0.5) * step;
    const xs = edges.flatMap(([a, b]) => ((a[1] <= y) !== (b[1] <= y) ? [{ x: a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]), w: b[1] > a[1] ? 1 : -1 }] : [])).sort((p, q) => p.x - q.x);
    let w = 0, k = 0;
    for (let i = 0; i < W; i++) {
      const x = x0 + (i + 0.5) * step; while (k < xs.length && xs[k].x < x) w += xs[k++].w;
      const t = truth[j * W + i]; if (t) tc++;
      if (t && !w) miss++; else if (!near[j * W + i] && w) extra++;
    }
  }
  return { miss: miss / tc, extra: extra * step * step, cells: tc };
}
const repo = resolve(here, '..');
const baseDir = mkdtempSync(join(tmpdir(), 'closed-fuzz-'));
execFileSync('git', ['-C', repo, 'worktree', 'add', '--detach', baseDir, base], { stdio: 'ignore' });
let TA, TB;
try { TA = await tree(baseDir); TB = await tree(repo); } finally {
  try { execFileSync('git', ['-C', repo, 'worktree', 'remove', '--force', baseDir], { stdio: 'ignore' }); } catch { /* already gone */ }
}
const report = {};
for (const kind of kinds) {
  const r = rng(seed * 1000 + ALL.indexOf(kind));
  const S = { strokes: 0, changed: 0, trimmed: 0, dropped: 0, gainAlone: {}, gainX: {}, lossAlone: {}, cleanGain: 0, cleanGainList: [], worseInk: [], betterInk: 0, msA: [], msB: [], rotDiff: 0, rotTested: 0, orderDiff: 0, errors: 0 };
  for (let i = 0; i < count; i++) {
    const args = scaled(makeClosed(r, kind), scaleBy);
    const a = run(TA, args), b = run(TB, args);
    S.strokes++;
    if (a.error || b.error) { if (b.error && !a.error) S.errors++; continue; }
    S.msA.push(a.ms); S.msB.push(b.ms);
    if (a.plan === b.plan) continue;
    S.changed++;
    const pb = JSON.parse(b.plan);
    if (pb.joins.some((j) => j.left === 'trim' || j.right === 'trim')) S.trimmed++;
    if (pb.drop) S.dropped++;
    for (const [key, gk] of [['codes', 'gainAlone'], ['codesX', 'gainX']]) for (const c of new Set([...Object.keys(a[key]), ...Object.keys(b[key])])) {
      if ((b[key][c] ?? 0) > (a[key][c] ?? 0)) S[gk][c] = [...(S[gk][c] ?? []), i];
      if (key === 'codes' && (b[key][c] ?? 0) < (a[key][c] ?? 0)) S.lossAlone[c] = (S.lossAlone[c] ?? 0) + 1;
    }
    const cleanA = Object.keys(a.codes).filter((c) => c !== 'missingExtremum').length === 0;
    if (cleanA && Object.keys(b.codes).filter((c) => c !== 'missingExtremum').length) { S.cleanGain++; S.cleanGainList.push([i, b.codes]); }
    ['Light', 'Bold'].forEach((m, mi) => {
      const ea = envelope(args, a.paths[mi], m), eb = envelope(args, b.paths[mi], m);
      const dm = (eb.miss - ea.miss) * 100;
      if (dm > 0.5 || eb.extra > ea.extra + 20) S.worseInk.push([i, m, +(ea.miss * 100).toFixed(2), +(eb.miss * 100).toFixed(2), Math.round(ea.extra), Math.round(eb.extra)]);
      else if (dm < -0.5 || eb.extra < ea.extra - 20) S.betterInk++;
    });
    if (rotate) {
      // The plan may not depend on which master is named first.
      const swapped = run(TB, { ...args, widths: args.widths.map((w) => ({ Light: w.Bold, Bold: w.Light })) });
      const points = (ps) => JSON.stringify(ps?.map((m) => m.map((p) => p.map((q) => q.join(',')))));
      if (!swapped.paths || points([...swapped.paths].reverse()) !== points(b.paths)) S.orderDiff++;
      S.rotTested++;
      const n = args.widths.length, ref = new Set();
      for (let k = 0; k < n; k++) {
        const ra = rotateArgs(args, k), rb = run(TB, ra);
        // Every point, handles too, as a set per contour and master; a start that fails counts as a difference.
        ref.add(rb.paths ? JSON.stringify(rb.paths.map((m) => m.map((p) => p.map((q) => q.join(',')).sort()).sort())) : `error ${k}`);
      }
      if (ref.size > 1) S.rotDiff++;
    }
  }
  const stat = (xs) => { const s = [...xs].sort((p, q) => p - q); return { mean: +(s.reduce((t, x) => t + x, 0) / s.length).toFixed(2), p95: +s[Math.floor(s.length * 0.95)].toFixed(1), worst: +s.at(-1).toFixed(1) }; };
  report[kind] = { ...S, msA: stat(S.msA), msB: stat(S.msB), gainAlone: Object.fromEntries(Object.entries(S.gainAlone).map(([k, v]) => [k, v.length + ': ' + v.slice(0, 8).join(' ')])), gainX: Object.fromEntries(Object.entries(S.gainX).map(([k, v]) => [k, v.length + ': ' + v.slice(0, 8).join(' ')])), worseInk: S.worseInk.length + ' ' + JSON.stringify(S.worseInk.slice(0, 6)), worstMiss: JSON.stringify(S.worseInk.reduce((w, x) => (!w || x[3] - x[2] > w[3] - w[2] ? x : w), null)), worseBy2: S.worseInk.filter((x) => x[3] - x[2] > 2).length, cleanGainList: JSON.stringify(S.cleanGainList.slice(0, 6)) };
  console.log(kind, JSON.stringify(report[kind]));
}
