// draw: build a letter from a skeleton and the font's own measurements (L3 and L4).
//
// It changes nothing itself. It measures every master (src/draw/measure.js),
// fills the skeleton's expressions with those numbers and compiles the result
// to L0 steps: createGlyph, one addStroke or addEllipse per stroke with one
// value per master, and setSidebearings in each master. The session runs the
// steps as one edit, so a drawn letter is one undo step.

import { evaluate, comparison, holds } from '../core/expr.js';
import { measureFont } from './measure.js';
import { SKELETONS, SKELETON_FORMAT } from './skeletons.js';
import { expandParts, skeletonPartsOf, namedValuesOf, namedOrder, namesIn } from '../core/parts.js';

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
    if (!st || typeof st !== 'object' || Array.isArray(st)) return `skeleton.strokes[${i}] is a stroke object: { points, width } or { part, ... }`;
    if (st.flip !== undefined && st.part === undefined) return `skeleton.strokes[${i}]: flip is for a part reference ({ part, flip: "turn" }); a plain stroke is written where it goes`;
    if (st.ellipse || st.part !== undefined) continue;
    if (!Array.isArray(st.points) || st.points.length < 2) return `skeleton.strokes[${i}].points needs at least two [x, y] points`;
    if (st.width === undefined && st.widths === undefined) return `skeleton.strokes[${i}] needs width or widths`;
  }
  return null;
}

/**
 * The numbers a skeleton's expressions can use, in one master: the spec's names, then the case's
 * named values (setSystem names) in the order they use each other, then W, which may use them.
 */
/** @param {any} sk @param {any} meas @param {Record<string, number | string>} [named] */
function variables(sk, meas, named = {}) {
  const c = meas[sk.case];
  /** @type {Record<string, number>} */
  const v = { H: c.H, stem: c.stem, roundStem: c.roundStem, thin: c.thin, diag: c.diag, os: c.os, xh: meas.xh, cap: meas.cap, asc: meas.asc, k: meas.curve ?? 0.56, spur: c.spur ?? 0, counter: c.counter ?? c.stem * 1.8 };
  const order = namedOrder(named);
  if (typeof order === 'string') throw new Error(`draw: ${order}; fix them with setSystem names`);
  for (const n of order) {
    try { v[n] = evaluate(named[n], v); } catch (err) { throw new Error(`draw: named value ${n}: ${/** @type {Error} */ (err).message}`); }
  }
  v.W = typeof sk.width === 'number' ? sk.width * c.H * c.factor : evaluate(sk.width, v);
  return v;
}

/**
 * A case's named values in one master, as numbers: what system show reports beside each one.
 * @param {any} font @param {string} masterId @param {string} kase
 * @returns {Record<string, number>}
 */
export function namedValuesIn(font, masterId, kase) {
  const named = namedValuesOf(font, kase);
  const v = variables({ case: kase, width: 0 }, measureFont(font, masterId), named);
  return Object.fromEntries(Object.keys(named).map((n) => [n, Math.round(v[n] * 10) / 10]));
}

/** A number as a limit's message prints it: to a thousandth, so 199.96 against 200 does not read as 200 and 200. @param {number} x */
const exact = (x) => String(Math.round(x * 1000) / 1000);

/**
 * Every limit a part reference breaks, one sentence each: the reference, the limit, and in each master
 * that breaks it the two sides and the values of the names they use (#405). A limit holds as written,
 * with no tolerance: the built-in ones are strict where equality is already a closed counter.
 * @param {{ from: string, part: string, scope: Record<string, any>, limits: string[] }[]} refs
 * @param {any[]} masters
 * @param {(scope: Record<string, any> | undefined, mname: string, what: string) => Record<string, number>} argsIn
 * @returns {string[]}
 */
function brokenLimits(refs, masters, argsIn) {
  /** @type {string[]} */
  const out = [];
  for (const ref of refs) {
    for (const lim of ref.limits) {
      const c = comparison(lim);
      if (typeof c === 'string') throw new Error(`draw: ${ref.from}: ${c}`);
      const where = [];
      for (const m of masters) {
        const v = argsIn(ref.scope, m.name, ref.from);
        /** @type {(side: string) => number} */
        const side = (e) => { try { return evaluate(e, v); } catch (err) { throw new Error(`draw: ${ref.from}, its limit ${lim}: ${/** @type {Error} */ (err).message}`); } };
        const a = side(c.left), b = side(c.right);
        if (holds(a, c.op, b)) continue;
        // A miss under a thousandth would print as two equal sides: then print them whole.
        const show = exact(a) === exact(b) && a !== b ? String : exact;
        const names = [...new Set([...namesIn(c.left), ...namesIn(c.right)])].map((n) => `${n} ${show(v[n])}`).join(', ');
        where.push(`in ${m.name} ${c.left} is ${show(a)} and ${c.right} is ${show(b)} (${names})`);
      }
      if (where.length) out.push(`${ref.from} needs ${lim}; ${where.join('; ')}`);
    }
  }
  return out;
}

/** The shortest straight run a part keeps in a master where it would be empty, in font units: one unit, so it is still there after rounding. */
const SHORTEST_RUN = 1;

/**
 * A part's points with its empty straight runs settled, so the stroke has the same nodes in every master.
 * A run can come out empty, such as the one from the stem to the round of a bowl half its height wide or
 * narrower (its round starts at the stem). A node that sits on the node before it in every master goes.
 * One that does so in some masters only cannot go, or the masters would not match: there the run is kept
 * SHORTEST_RUN long, in the direction it has in a master where it is not empty. The stroke's two ends stay
 * where they are, so it is the node between them that moves.
 * @param {any[][]} points [x, y, type?] with x and y one number or one per master name
 * @param {string[]} names the masters' names
 * @returns {any[][]}
 */
function withoutEmptyRuns(points, names) {
  const at = (/** @type {any} */ v, /** @type {string} */ m) => (typeof v === 'number' ? v : v[m]);
  /** @type {any[][]} */
  const out = [];
  const lastNode = points.findLastIndex((p) => p[2] !== 'o');
  points.forEach((p, k) => {
    const prev = out[out.length - 1];
    if (!prev || p[2] === 'o' || prev[2] === 'o') { out.push(p); return; }
    const gap = (/** @type {string} */ m) => [at(p[0], m) - at(prev[0], m), at(p[1], m) - at(prev[1], m)];
    const empty = names.filter((m) => Math.hypot(...gap(m)) < 1e-9);
    if (empty.length === names.length) return;
    if (!empty.length) { out.push(p); return; }
    const [dx, dy] = gap(/** @type {string} */ (names.find((m) => !empty.includes(m))));
    const len = Math.hypot(dx, dy), ux = dx / len * SHORTEST_RUN, uy = dy / len * SHORTEST_RUN;
    // The last node is the stroke's end and stays: the node before it steps back instead.
    const moveBack = k === lastNode && out.length > 1;
    const [node, sx, sy] = moveBack ? [prev, -ux, -uy] : [p, ux, uy];
    const moved = [0, 1].map((c) => perMaster(Object.fromEntries(names.map((m) => [m, at(node[c], m) + (empty.includes(m) ? (c ? sy : sx) : 0)]))));
    const next = [...moved, ...node.slice(2)];
    if (moveBack) out[out.length - 1] = next; else { out.push(next); return; }
    out.push(p);
  });
  return out;
}

/** One value per master as { Light: 40, Bold: 110 }, or a plain number when every master agrees. */
function perMaster(byMaster) {
  const vals = Object.values(byMaster);
  return vals.every((x) => Math.abs(x - vals[0]) < 1e-9) ? vals[0] : byMaster;
}

/** The values of a case that draw measures or the spec sets, and that a glyph keeps as drawn (held). */
const HELD_KEYS = ['stem', 'roundStem', 'thin', 'diag', 'os', 'factor', 'sbStraight', 'sbRound', 'sbDiagonal', 'spur', 'counter'];

/**
 * Compile a skeleton to edit steps for a glyph that exists (or is created by an
 * earlier step). Returns { steps, report, used } where report holds the numbers used per master,
 * by name, and used the case's values per master id, exact, as a glyph keeps them (setSkeleton), with system, the spec's curve and terminal where it sets them.
 * held, by master id, replaces what the font would measure: a redraw takes the values the glyph
 * was drawn with, and only the system spec changes them (system redraw).
 * @param {any} font
 * @param {any} sk
 * @param {{ glyph?: string, held?: Record<string, Record<string, number>> }} [options]
 */
export function compileSkeleton(font, sk, { glyph, held } = {}) {
  const problem = skeletonProblem(sk);
  if (problem) throw new Error(`draw: ${problem}`);
  // Parts are expanded first: each part's strokes are drawn in the skeleton's names plus the
  // arguments the reference gives, evaluated per master in the skeleton's own names (src/core/parts.js).
  /** @type {ReturnType<typeof expandParts>} */
  let expanded;
  try { expanded = expandParts(sk.strokes, skeletonPartsOf(font)); } catch (err) { throw new Error(`draw: ${/** @type {Error} */ (err).message}`); }
  const masters = font.masters;
  const meas = Object.fromEntries(masters.map((m) => [m.name, measureFont(font, m.id)]));
  for (const m of /** @type {any[]} */ (masters)) {
    const keep = held?.[m.id];
    if (!keep) continue;
    const c = meas[m.name][sk.case], from = meas[m.name].from;
    for (const [k, v] of Object.entries(keep)) if (HELD_KEYS.includes(k) && from[`${sk.case} ${k}`] !== 'system spec') { c[k] = v; from[`${sk.case} ${k}`] = 'as drawn'; }
  }
  // The values are kept to a thousandth of a unit, and drawn with as kept, so a glyph lib (a property list,
  // which writes ten decimals) gives a redraw the very numbers the draw used.
  for (const m of /** @type {any[]} */ (masters)) {
    const c = meas[m.name][sk.case];
    for (const k of HELD_KEYS) if (Number.isFinite(c[k])) c[k] = Math.round(c[k] * 1000) / 1000;
  }
  const used = Object.fromEntries(masters.map((/** @type {any} */ m) => [m.id, Object.fromEntries(HELD_KEYS.filter((k) => Number.isFinite(meas[m.name][sk.case][k])).map((k) => [k, meas[m.name][sk.case][k]]))]));
  const named = namedValuesOf(font, sk.case);
  const vars = Object.fromEntries(masters.map((m) => [m.name, variables(sk, meas[m.name], named)]));
  /** A part's arguments in one master, evaluated in the skeleton's names. @param {Record<string, any> | undefined} scope @param {string} mname @param {string} what */
  const argsIn = (scope, mname, what) => {
    if (!scope) return vars[mname];
    /** @type {Record<string, number>} */
    const a = {};
    for (const [k, e] of Object.entries(scope)) {
      try { a[k] = evaluate(e, vars[mname]); } catch (err) { throw new Error(`draw: ${what}, argument ${k}: ${/** @type {Error} */ (err).message}`); }
    }
    return { ...vars[mname], ...a };
  };
  const broken = brokenLimits(expanded.limits, masters, argsIn);
  if (broken.length) throw new Error(`draw: ${broken.join('; ')}. Change the part's arguments, or the spec values its limits use (system set)`);
  const each = (expr, what, scope) => perMaster(Object.fromEntries(masters.map((m) => {
    const v = argsIn(scope, m.name, what);
    try { return [m.name, evaluate(expr, v)]; }
    catch (err) { throw new Error(`draw: ${what}: ${/** @type {Error} */ (err).message}`); }
  })));
  /** @type {any[]} */
  const steps = [];
  expanded.strokes.forEach((st, j) => {
    const at = st.from ? `${st.from}, its stroke` : `strokes[${j}]`;
    const sc = st.scope;
    // A flipped part (a recipe's turn or mirror) is flipped in the letter's box before it is evaluated.
    const fx = st.flip === 'turn' || st.flip === 'mirror', fy = st.flip === 'turn' || st.flip === 'both';
    const X = (/** @type {any} */ e) => (fx ? `(${st.box ?? 'W'}) - (${e})` : e), Y = (/** @type {any} */ e) => (fy ? `H - (${e})` : e);
    if (st.ellipse) {
      const e = st.ellipse;
      steps.push({ op: 'addEllipse', glyph, args: { cx: each(X(e.cx), `${at}.cx`, sc), cy: each(Y(e.cy), `${at}.cy`, sc), rx: each(e.rx, `${at}.rx`, sc), ry: each(e.ry, `${at}.ry`, sc), ...(e.squareness ? { squareness: e.squareness } : {}) } });
      return;
    }
    const evaluated = st.points.map(([x, y, t], k) => {
      const p = [each(X(x), `${at} points[${k}] x`, sc), each(Y(y), `${at} points[${k}] y`, sc)];
      return t ? [...p, t] : p;
    });
    /** @type {any} */
    const args = { points: !st.from || st.widths ? evaluated : withoutEmptyRuns(evaluated, masters.map((/** @type {any} */ m) => m.name)) };
    if (st.widths) args.widths = st.widths.map((w, k) => each(w, `${at} widths[${k}]`, sc));
    else args.width = each(st.width, `${at} width`, sc);
    if (st.cap) args.cap = st.cap;
    if (st.join) args.join = st.join;
    if (st.closed) args.closed = true;
    steps.push({ op: 'addStroke', glyph, args });
  });
  // The system's terminal replaces the cap at every free end: one kind of ending across the font.
  // Two kinds of end keep the skeleton's own cut: a level cut ('horizontal', a stem standing on the
  // baseline or reaching a zone), and an end that lies inside another stroke's ink (the apex of a V,
  // the top of E's stem under its bar).
  const terminal = meas[masters[0].name].terminal;
  if (terminal) {
    const first = (/** @type {any} */ v) => (typeof v === 'number' ? v : Object.values(v)[0]);
    /** @type {any[]} */
    const strokes = steps.filter((/** @type {any} */ st) => st.op === 'addStroke');
    const pts = (/** @type {any} */ st) => st.args.points.map((/** @type {any[]} */ p) => [first(p[0]), first(p[1])]);
    const half = (/** @type {any} */ st) => Math.max(...(st.args.widths ?? [st.args.width]).map(first)) / 2;
    const toSeg = (/** @type {number[]} */ p, /** @type {number[]} */ a, /** @type {number[]} */ b) => {
      const dx = b[0] - a[0], dy = b[1] - a[1], len = dx * dx + dy * dy;
      const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
      return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
    };
    const inInk = (/** @type {any} */ st, /** @type {number[]} */ p) => strokes.some((o) => {
      if (o === st) return false;
      /** @type {number[][]} */
      const q = pts(o);
      /** @type {number[][][]} */
      const segs = q.slice(1).map((b, i) => [q[i], b]);
      if (o.args.closed && q.length > 2) segs.push([q[q.length - 1], q[0]]);
      return segs.some(([a, b]) => toSeg(p, a, b) <= half(o) + 1);
    });
    for (const st of strokes) {
      if (st.args.closed) continue;
      const own = Array.isArray(st.args.cap) ? st.args.cap : [st.args.cap ?? 'butt', st.args.cap ?? 'butt'];
      const p = pts(st);
      const cap = [0, 1].map((e) => (own[e] === 'horizontal' || inInk(st, e ? p[p.length - 1] : p[0]) ? own[e] : terminal));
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
    return [m.name, { height: r1(v.H), bodyWidth: r1(v.W), stem: r1(v.stem), roundStem: r1(v.roundStem), thin: r1(v.thin), diagonal: r1(v.diag), overshoot: r1(v.os), spur: r1(v.spur), counter: r1(v.counter), sidebearings: [Math.round(sb(sk.sides[0], m)), Math.round(sb(sk.sides[1], m))] }];
  }));
  const assumed = [...new Set(masters.flatMap((m) => meas[m.name].assumed))];
  // Where each value came from; a value the spec sets in only some masters names them.
  /** @type {Record<string, string>} */
  const from = { ...meas[masters[0].name].from };
  for (const k of new Set(masters.flatMap((/** @type {any} */ m) => Object.keys(meas[m.name].from ?? {})))) {
    const bySpec = masters.filter((/** @type {any} */ m) => meas[m.name].from?.[k] === 'system spec').map((/** @type {any} */ m) => m.name);
    if (bySpec.length && bySpec.length < masters.length) from[k] = `system spec in ${bySpec.join(', ')}; measured in the rest`;
    else if (bySpec.length) from[k] = 'system spec';
  }
  // The font-wide values it was drawn with, as a glyph keeps them.
  const { curve } = meas[masters[0].name];
  const system = { ...(curve === undefined ? {} : { curve }), ...(terminal === undefined ? {} : { terminal }) };
  return { steps, report, assumed, from, used, system, parts: expanded.used };
}
