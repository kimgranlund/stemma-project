// Fuzz two-master strokes through addStroke and addExtremes, and count what `check` finds once the outline is rounded as
// commit rounds it (#483). Two seeded generators, rebuilt from their descriptions in docs/design/glyph-creation.md
// (the scripts that made the published counts were not kept):
//   strokes   #462's fuzz: a line, an arc or a line into an arc; round, butt or square caps; widths 1 to 300 per node and
//             master; end tangents level or plumb, 0.001 to 1 degree off, 1 to 15 degrees off, or anywhere.
//   twocurve  two arcs (radius 20 to 320, sweep 15 to 90 degrees) meeting at a level or plumb smooth node, as a C or an S,
//             turned to one of four quarters, a line leading in on 40 %, round or butt caps, Light widths 8 to 88 per node
//             and Bold 1.1 to 4 times those.
// Per run it prints strokes whose masters differ, zero handles, handles past their triangle, missing extremes, kinks at
// the instance halfway between the masters, and the extremes addExtremes skipped (by reason and distance). With --base it
// runs the same fuzz on another commit (checked out in a temporary worktree) and checks #483's done lines stroke by
// stroke, exiting 1 when one fails. Changes nothing in the repo.
//
//   node scripts/stroke-fuzz.mjs [--fuzz strokes|twocurve] [--seed 1] [--count 4000] [--base main] [--json]
//
// The done lines and their caps were fixed before the rule was tuned (plan for #483, Fable's approval of revision 4).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (/** @type {string} */ name, /** @type {string} */ fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback; };
const fuzz = opt('--fuzz', 'twocurve');
const seed = Number(opt('--seed', '1'));
const count = Number(opt('--count', fuzz === 'strokes' ? '12000' : '4000'));
const root = resolve(opt('--root', join(here, '..')));
const base = opt('--base', '');
const recordsOut = opt('--records', '');
const show = Number(opt('--show', '-1'));
if (!['strokes', 'twocurve'].includes(fuzz)) { console.error(`stroke-fuzz: --fuzz is strokes or twocurve, not ${fuzz}`); process.exit(2); }

/** Caps fixed in the first commit of #483's PR 2, before the rule was tuned (Fable's approval of revision 4). */
export const CAPS = { roomShare: 0.35, triangleShare: 0.012, kinkShare: 0.02 };

/** A seeded generator, mulberry32. @param {number} s */
function rng(s) {
  let a = s >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/**
 * One stroke's addStroke arguments, from the generator.
 * @param {() => number} r @param {string} kind 'strokes' or 'twocurve'
 * @returns {{ points: any[], widths: Record<string, number>[], cap: string }}
 */
function makeStroke(r, kind) {
  const pick = (/** @type {any[]} */ xs) => xs[Math.floor(r() * xs.length)];
  const between = (/** @type {number} */ a, /** @type {number} */ b) => a + (b - a) * r();
  const K = 4 / 3;
  /** An arc from angle a0 sweeping s (radians) on centre c, radius R, as a cubic's points after its start. */
  const arc = (/** @type {number[]} */ c, /** @type {number} */ R, /** @type {number} */ a0, /** @type {number} */ s) => {
    const k = K * Math.tan(s / 4) * R, a1 = a0 + s;
    const p0 = [c[0] + R * Math.cos(a0), c[1] + R * Math.sin(a0)], p3 = [c[0] + R * Math.cos(a1), c[1] + R * Math.sin(a1)];
    const t0 = [-Math.sin(a0), Math.cos(a0)], t1 = [-Math.sin(a1), Math.cos(a1)];
    return { p0, rest: [[p0[0] + k * t0[0], p0[1] + k * t0[1], 'o'], [p3[0] - k * t1[0], p3[1] - k * t1[1], 'o'], p3] };
  };
  const off = () => {
    const kind = pick(['axis', 'tiny', 'small', 'any']);
    const deg = kind === 'axis' ? 0 : kind === 'tiny' ? between(0.001, 1) : kind === 'small' ? between(1, 15) : between(0, 90);
    return ((r() < 0.5 ? -1 : 1) * deg * Math.PI) / 180;
  };
  const r1 = (/** @type {number} */ v) => Math.round(v * 100) / 100;
  const fix = (/** @type {any[]} */ pts) => pts.map((p) => (p.length === 3 ? [r1(p[0]), r1(p[1]), p[2]] : [r1(p[0]), r1(p[1])]));
  if (kind === 'strokes') {
    const shape = pick(['line', 'arc', 'linearc']);
    const cap = pick(['round', 'butt', 'square']);
    const quarter = (Math.floor(r() * 4) * Math.PI) / 2;
    /** @type {any[]} */
    let pts;
    if (shape === 'line') {
      const a = quarter + off(), L = between(100, 600), x = between(200, 500), y = between(100, 600);
      pts = [[x, y], [x + L * Math.cos(a), y + L * Math.sin(a)]];
    } else {
      const R = between(30, 400), s = between(20, 170) * Math.PI / 180, a0 = quarter + off();
      const c = [between(200, 600), between(200, 600)];
      const { p0, rest } = arc(c, R, a0, s);
      pts = [p0, ...rest];
      if (shape === 'linearc') {
        const t = [Math.sin(a0), -Math.cos(a0)], L = between(60, 400);
        pts = [[p0[0] + L * t[0], p0[1] + L * t[1]], [p0[0], p0[1], 'smooth'], ...rest];
      }
    }
    const nodes = pts.filter((p) => p[2] !== 'o').length;
    const widths = Array.from({ length: nodes }, () => ({ Light: r1(between(1, 300)), Bold: r1(between(1, 300)) }));
    return { points: fix(pts), widths, cap };
  }
  const R1 = between(20, 320), R2 = between(20, 320), s1 = between(15, 90) * Math.PI / 180, s2 = between(15, 90) * Math.PI / 180;
  const S = r() < 0.5;
  // The meeting node at the origin, level: the first arc ends there heading +x, the second starts there.
  const first = arc([0, R1], R1, -Math.PI / 2 - s1, s1);
  const second = S ? arc([0, -R2], R2, Math.PI / 2, -s2) : arc([0, R2], R2, -Math.PI / 2, s2);
  /** @type {any[]} */
  let pts = [first.p0, ...first.rest.slice(0, 2), [0, 0, 'smooth'], ...second.rest];
  if (r() < 0.4) {
    const t = [Math.cos(-s1), Math.sin(-s1)], L = between(40, 300), p0 = first.p0;
    pts = [[p0[0] - L * t[0], p0[1] - L * t[1]], [p0[0], p0[1], 'smooth'], ...pts.slice(1)];
  }
  const q = Math.floor(r() * 4), cos = [1, 0, -1, 0][q], sin = [0, 1, 0, -1][q];
  pts = pts.map((p) => [500 + p[0] * cos - p[1] * sin, 400 + p[0] * sin + p[1] * cos, ...(p.length === 3 ? [p[2]] : [])]);
  const nodes = pts.filter((p) => p[2] !== 'o').length;
  const widths = Array.from({ length: nodes }, () => { const l = between(8, 88); return { Light: r1(l), Bold: r1(l * between(1.1, 4)) }; });
  return { points: fix(pts), widths, cap: pick(['round', 'butt']) };
}

/**
 * The first n strokes of a fuzz, for tests (test/stroke.test.js).
 * @param {string} kind @param {number} s the seed @param {number} n
 */
export function fuzzStrokes(kind, s, n) {
  const r = rng(s);
  return Array.from({ length: n }, () => makeStroke(r, kind));
}

/** Run the fuzz on the source tree at dir; one record per stroke. @param {string} dir */
async function runFuzz(dir) {
  const imp = (/** @type {string} */ p) => import(pathToFileURL(join(dir, p)).href);
  const { registry } = await imp('src/kernel/index.js');
  const { runStepsOnFont } = await imp('src/core/compose.js');
  const { createSampleFont } = await imp('src/data/sampleFont.js');
  const { roundLayer, segmentsOf, segmentCubic } = await imp('src/core/model.js');
  const { checkGlyph } = await imp('src/core/checks.js');
  const { cubicExtrema } = await imp('src/core/geometry.js');
  const { blendLayers } = await imp('src/core/interpolate.js');
  const { outlineQuality } = await imp('src/measure/quality.js');
  const font0 = createSampleFont();
  const masters = Object.keys(font0.glyphs.n.layers);
  const r = rng(seed);
  /** The (axis, side) keys of a cubic's interior extrema, as addExtremes sees them. @param {any[]} c */
  const keys = (c) => ['x', 'y'].flatMap((ax) => cubicExtrema(c, ax).filter((/** @type {number} */ t) => t > 0.02 && t < 0.98).map((/** @type {number} */ t) => {
    const e = 1e-4, a = c.map((/** @type {any} */ p) => p[ax]);
    const at = (/** @type {number} */ u) => { const v = 1 - u; return v * v * v * a[0] + 3 * v * v * u * a[1] + 3 * v * u * u * a[2] + u * u * u * a[3]; };
    return `${ax}${at(t) > at(Math.max(0, t - e)) ? 'max' : 'min'}`;
  }));
  const records = [];
  for (let i = 0; i < count; i++) {
    const args = makeStroke(r, fuzz);
    if (show >= 0 && i !== show) continue;
    if (show >= 0) console.log(JSON.stringify(args));
    const rec = { i, error: null, differ: false, codes: {}, skipped: [], disagree: 0, kinks: 0, nodes: 0 };
    try {
      const step = (/** @type {any[]} */ extra) => runStepsOnFont(registry, font0, masters[0], [{ op: 'createGlyph', args: { glyph: 'g' } }, { op: 'addStroke', glyph: 'g', args }, ...extra]);
      const drawn = step([]);
      const g0 = drawn.font.glyphs.g;
      // Disagreeing keys: a key one master has inside a segment and another lacks.
      const segs = g0.layers[masters[0]].paths.flatMap((/** @type {any} */ p) => segmentsOf(p).filter((/** @type {any} */ s) => s.type === 'cubic').map((/** @type {any} */ s) => [p.id, p.points[s.end].id]));
      for (const [pid, end] of segs) {
        const per = masters.map((m) => { const path = g0.layers[m].paths.find((/** @type {any} */ p) => p.id === pid); const seg = path && segmentsOf(path).find((/** @type {any} */ s) => path.points[s.end].id === end); return seg && seg.type === 'cubic' ? keys(segmentCubic(path, seg)) : null; });
        if (per.some((k) => !k)) continue;
        const all = new Set(per.flat());
        for (const k of all) if (!per.every((ks) => ks.includes(k))) rec.disagree++;
      }
      // The skips addExtremes plans, where it plans across masters (none on a commit before #483).
      const def = registry.get('addExtremes');
      const planned = def.resolveArgs ? def.resolveArgs(g0.layers[masters[0]], {}, {}, g0.layers).plan : null;
      for (const s of planned?.skipped ?? []) rec.skipped.push({ masters: Object.keys(s.distance), reason: s.reason, distance: s.distance });
      const done = step([{ op: 'addExtremes', glyph: 'g', args: {} }]);
      const g = done.font.glyphs.g;
      const rounded = { ...g, layers: Object.fromEntries(Object.entries(g.layers).map(([m, l]) => [m, roundLayer(l)])) };
      const found = checkGlyph(rounded);
      rec.differ = found.some((w) => w.code === 'incompatible');
      for (const w of found) if (w.master) { const k = `${w.master}:${w.code}`; rec.codes[k] = (rec.codes[k] ?? 0) + 1; }
      if (!rec.differ) {
        const mid = blendLayers(masters.map((m) => rounded.layers[m]), masters.map(() => 1 / masters.length), 'g');
        if (mid.layer) { const row = outlineQuality(mid.layer).rows.find((x) => x.check === 'smoothness'); rec.kinks = row ? row.at.length : 0; }
      }
      rec.nodes = g.layers[masters[0]].paths.reduce((/** @type {number} */ n, /** @type {any} */ p) => n + p.points.filter((/** @type {any} */ q) => q.kind !== 'offcurve').length, 0);
    } catch (/** @type {any} */ err) { rec.error = err.message; }
    if (show >= 0) console.log(JSON.stringify(rec));
    records.push(rec);
  }
  return records;
}

/** Sum a code over masters for one record. @param {any} rec @param {string} code */
const codeSum = (rec, code) => Object.entries(rec.codes).filter(([k]) => k.endsWith(`:${code}`)).reduce((t, [, v]) => t + /** @type {number} */ (v), 0);

/** The totals of one run. @param {any[]} rs */
function totals(rs) {
  const strokesWith = (/** @type {string} */ code) => rs.filter((x) => codeSum(x, code) > 0).length;
  const sk = rs.flatMap((x) => x.skipped);
  const dist = sk.map((s) => Math.min(...Object.values(s.distance ?? { x: 0 }).map(Number))).sort((a, b) => a - b);
  return {
    strokes: rs.length, errors: rs.filter((x) => x.error).length,
    differ: rs.filter((x) => x.differ).length,
    zeroHandle: strokesWith('zeroHandle'), handleTriangle: strokesWith('handleTriangle'), missingExtremum: rs.reduce((t, x) => t + codeSum(x, 'missingExtremum'), 0),
    kinks: rs.reduce((t, x) => t + x.kinks, 0), disagree: rs.reduce((t, x) => t + x.disagree, 0),
    skippedNear: sk.filter((s) => s.reason === 'near').length, skippedRoom: sk.filter((s) => s.reason === 'room').length,
    skippedDistanceMedian: dist.length ? dist[Math.floor(dist.length / 2)] : null,
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();

/** Run the fuzz, compare with --base, print, and exit. */
async function main() {
  const records = await runFuzz(root);
  if (recordsOut) { writeFileSync(recordsOut, JSON.stringify(records)); process.exit(0); }
  const head = totals(records);
  /** @type {Record<string, any>} */
  const out = { fuzz, seed, count, head };
  let failed = false;
  if (base) {
    const dir = mkdtempSync(join(tmpdir(), 'stroke-fuzz-'));
    const file = join(dir, 'records.json');
    const tree = join(dir, 'tree');
    try {
      execFileSync('git', ['-C', join(here, '..'), 'worktree', 'add', '--detach', tree, base], { stdio: 'ignore' });
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--fuzz', fuzz, '--seed', String(seed), '--count', String(count), '--root', tree, '--records', file], { stdio: 'inherit' });
      const was = JSON.parse(readFileSync(file, 'utf8'));
      out.base = { ref: base, ...totals(was) };
      const skippedIn = (/** @type {any} */ rec, /** @type {string} */ m) => rec.skipped.some((/** @type {any} */ s) => s.masters.includes(m));
      const gained = (/** @type {string} */ code) => records.filter((x, i) => codeSum(x, code) > codeSum(was[i], code));
      const triangleOff = gained('handleTriangle').filter((x, i) => Object.keys(x.codes).some((k) => k.endsWith(':handleTriangle') && x.codes[k] > (was[i].codes[k] ?? 0) && !skippedIn(x, k.split(':')[0])));
      const missingOff = records.filter((x, i) => Object.keys(x.codes).some((k) => k.endsWith(':missingExtremum') && x.codes[k] > (was[i].codes[k] ?? 0) && !skippedIn(x, k.split(':')[0])));
      const agreeing = records.filter((x, i) => x.disagree === 0 && !was[i].differ);
      const lines = {
        '1 no stroke whose masters differ': head.differ === 0,
        '2a no stroke gains a zero handle': gained('zeroHandle').length === 0,
        [`2b handleTriangle gains on at most ${CAPS.triangleShare * 100}% of strokes, each on a skipped extreme`]: gained('handleTriangle').length <= CAPS.triangleShare * count && triangleOff.length === 0,
        '3a every missingExtremum gained is on a skipped extreme': missingOff.length === 0,
        [`3b no-room skips at most ${CAPS.roomShare * 100}% of disagreeing keys`]: head.skippedRoom <= CAPS.roomShare * Math.max(1, head.disagree),
        '4 agreeing strokes keep their node counts': agreeing.every((x) => x.nodes === was[x.i].nodes),
        [`5 kinks halfway gain at most ${CAPS.kinkShare * 100}% of disagreeing keys`]: head.kinks - out.base.kinks <= CAPS.kinkShare * Math.max(1, head.disagree),
        'no stroke errors': head.errors === 0,
      };
      out.gained = { zeroHandle: gained('zeroHandle').map((x) => x.i), handleTriangle: gained('handleTriangle').map((x) => x.i), triangleOffSkip: triangleOff.map((x) => x.i), missingOffSkip: missingOff.map((x) => x.i) };
      out.lines = lines;
      failed = Object.values(lines).some((v) => !v);
    } finally {
      try { execFileSync('git', ['-C', join(here, '..'), 'worktree', 'remove', '--force', tree], { stdio: 'ignore' }); } catch { /* already gone */ }
      rmSync(dir, { recursive: true, force: true });
    }
  }
  if (argv.includes('--json')) console.log(JSON.stringify(out, null, 2));
  else {
    console.log(`${fuzz}, seed ${seed}, ${count} strokes`);
    for (const [name, t] of Object.entries({ head, ...(out.base ? { [`base ${base}`]: out.base } : {}) })) console.log(`  ${name}: ${JSON.stringify(t)}`);
    if (out.lines) for (const [line, ok] of Object.entries(out.lines)) console.log(`  ${ok ? 'pass' : 'FAIL'}  ${line}`);
    if (out.gained) console.log(`  gained: ${JSON.stringify(out.gained)}`);
  }
  process.exit(failed ? 1 : 0);
}
