// draw: build a letter from a skeleton and the font's own measurements (L3 and L4).
//
// It changes nothing itself. It measures every master (src/draw/measure.js),
// fills the skeleton's expressions with those numbers and compiles the result
// to L0 steps: createGlyph, one addStroke or addEllipse per stroke with one
// value per master, and setSidebearings in each master. The session runs the
// steps as one edit, so a drawn letter is one undo step.

import { evaluate } from './expr.js';
import { measureFont } from './measure.js';
import { SKELETONS, SKELETON_FORMAT } from './skeletons.js';

export { SKELETONS, SKELETON_FORMAT };

const SIDES = ['straight', 'round', 'diagonal'];

/** Check a skeleton's shape before anything runs; the message says what to fix. */
function skeletonProblem(sk) {
  if (!sk || typeof sk !== 'object') return 'a skeleton is an object: { case, width, sides, strokes }';
  if (!['upper', 'lower'].includes(sk.case)) return 'skeleton.case must be "upper" or "lower"';
  if (typeof sk.width !== 'number' && typeof sk.width !== 'string') return 'skeleton.width must be a ratio of the height (0.7) or an expression ("stem")';
  if (typeof sk.width === 'string' && /\bW\b/.test(sk.width)) return 'skeleton.width defines W, so it can\'t use W: give a ratio of the height (1.3 for an m) or an expression in stem, H and the rest'
  if (!Array.isArray(sk.sides) || sk.sides.length !== 2 || !sk.sides.every((x) => SIDES.includes(x))) return `skeleton.sides must be [left, right], each one of ${SIDES.join(', ')}`;
  if (!Array.isArray(sk.strokes) || !sk.strokes.length) return 'skeleton.strokes must list at least one stroke';
  for (const [i, st] of sk.strokes.entries()) {
    if (st.ellipse) continue;
    if (!Array.isArray(st.points) || st.points.length < 2) return `skeleton.strokes[${i}].points needs at least two [x, y] points`;
    if (st.width === undefined && st.widths === undefined) return `skeleton.strokes[${i}] needs width or widths`;
  }
  return null;
}

/** The numbers a skeleton's expressions can use, in one master. */
function variables(sk, meas) {
  const c = meas[sk.case];
  const v = { H: c.H, stem: c.stem, roundStem: c.roundStem, thin: c.thin, diag: c.diag, os: c.os, xh: meas.xh, cap: meas.cap, asc: meas.asc, k: meas.curve ?? 0.56 };
  v.W = typeof sk.width === 'number' ? sk.width * c.H * c.factor : evaluate(sk.width, v);
  return v;
}

/** One value per master as { Light: 40, Bold: 110 }, or a plain number when every master agrees. */
function perMaster(byMaster) {
  const vals = Object.values(byMaster);
  return vals.every((x) => Math.abs(x - vals[0]) < 1e-9) ? vals[0] : byMaster;
}

/**
 * Compile a skeleton to edit steps for a glyph that exists (or is created by an
 * earlier step). Returns { steps, report } where report holds the numbers used per master.
 * @param {any} font
 * @param {any} sk
 * @param {{ glyph?: string }} [options]
 */
export function compileSkeleton(font, sk, { glyph } = {}) {
  const problem = skeletonProblem(sk);
  if (problem) throw new Error(`draw: ${problem}`);
  const masters = font.masters;
  const meas = Object.fromEntries(masters.map((m) => [m.name, measureFont(font, m.id)]));
  const vars = Object.fromEntries(masters.map((m) => [m.name, variables(sk, meas[m.name])]));
  const each = (expr, what) => perMaster(Object.fromEntries(masters.map((m) => {
    try { return [m.name, evaluate(expr, vars[m.name])]; }
    catch (err) { throw new Error(`draw: ${what}: ${err.message}`); }
  })));
  /** @type {any[]} */
  const steps = [];
  sk.strokes.forEach((st, i) => {
    if (st.ellipse) {
      const e = st.ellipse;
      steps.push({ op: 'addEllipse', glyph, args: { cx: each(e.cx, `strokes[${i}].cx`), cy: each(e.cy, `strokes[${i}].cy`), rx: each(e.rx, `strokes[${i}].rx`), ry: each(e.ry, `strokes[${i}].ry`), ...(e.squareness ? { squareness: e.squareness } : {}) } });
      return;
    }
    /** @type {any} */
    const args = {
      points: st.points.map(([x, y, t], k) => {
        const p = [each(x, `strokes[${i}].points[${k}] x`), each(y, `strokes[${i}].points[${k}] y`)];
        return t ? [...p, t] : p;
      }),
    };
    if (st.widths) args.widths = st.widths.map((w, k) => each(w, `strokes[${i}].widths[${k}]`));
    else args.width = each(st.width, `strokes[${i}].width`);
    if (st.cap) args.cap = st.cap;
    if (st.join) args.join = st.join;
    if (st.closed) args.closed = true;
    steps.push({ op: 'addStroke', glyph, args });
  });
  // The system's terminal replaces the cap at every free end: one kind of ending across the font. An
  // end that meets another stroke's end (the apex of a V or an A) keeps the skeleton's own cut.
  const terminal = meas[masters[0].name].terminal;
  if (terminal) {
    const first = (/** @type {any} */ v) => (typeof v === 'number' ? v : Object.values(v)[0]);
    /** @type {any[]} */
    const strokes = steps.filter((/** @type {any} */ st) => st.op === 'addStroke' && !st.args.closed);
    const endOf = (/** @type {any} */ st, /** @type {number} */ i) => ({ st, x: first(st.args.points[i][0]), y: first(st.args.points[i][1]) });
    const ends = strokes.flatMap((st) => [endOf(st, 0), endOf(st, st.args.points.length - 1)]);
    for (const st of strokes) {
      const own = Array.isArray(st.args.cap) ? st.args.cap : [st.args.cap ?? 'butt', st.args.cap ?? 'butt'];
      const cap = [0, 1].map((e) => {
        const at = endOf(st, e ? st.args.points.length - 1 : 0);
        const met = ends.some((q) => q.st !== st && Math.hypot(q.x - at.x, q.y - at.y) < 1);
        return met ? own[e] : terminal;
      });
      st.args.cap = cap[0] === cap[1] ? cap[0] : cap;
    }
  }
  const sb = (kind, m) => meas[m.name][sk.case][{ straight: 'sbStraight', round: 'sbRound', diagonal: 'sbDiagonal' }[kind]];
  for (const m of masters) {
    steps.push({ op: 'setSidebearings', glyph, master: m.name, args: { left: Math.round(sb(sk.sides[0], m)), right: Math.round(sb(sk.sides[1], m)) } });
  }
  const r1 = (x) => Math.round(x * 10) / 10;
  const report = Object.fromEntries(masters.map((m) => {
    const v = vars[m.name];
    return [m.name, { height: r1(v.H), bodyWidth: r1(v.W), stem: r1(v.stem), roundStem: r1(v.roundStem), thin: r1(v.thin), diagonal: r1(v.diag), overshoot: r1(v.os), sidebearings: [Math.round(sb(sk.sides[0], m)), Math.round(sb(sk.sides[1], m))] }];
  }));
  const assumed = [...new Set(masters.flatMap((m) => meas[m.name].assumed))];
  const from = meas[masters[0].name].from;
  return { steps, report, assumed, from };
}
