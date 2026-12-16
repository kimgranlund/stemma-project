// Named parts for skeletons: the shapes a lettering system repeats (a stem, a bar with its spur, an
// arch, a bowl, a diagonal leg, a diagonal, a closed round, an open round, the G's turn-in), as data, so one change reaches every letter that uses them
// (docs/design/lettering-seeds.md, step 4; docs/design/glyph-creation.md, "Parts").
//
// A skeleton stroke may be a reference, { part: 'bar', y: 'H*0.52', from: 'stem/2', to: 'W - stem/2', spurLeft: 1 },
// instead of a stroke. draw (src/draw/index.js) evaluates each argument in the skeleton's own names
// (W, H, stem and the rest), per master, then the part's strokes in those names plus the arguments.
// So a part sees only its arguments and the spec's names, never the letter's other strokes.
//
//   part = { concept?, params?, required?, limits?, strokes }
//     concept    the anatomy term it draws, such as 'anatomy:bar'
//     params     optional arguments with their defaults, a number or an expression in the skeleton's names
//     required   arguments with no default
//     limits     comparisons its arguments must meet in every master, such as 'right - left > 2*roundStem',
//                in the same names as its strokes; draw refuses a letter that breaks one (#405)
//     strokes    ordinary skeleton strokes (src/draw/skeletons.js) in the spec's names and the arguments
//
// The font's own parts (font.settings.font.system.parts, set with setSystem) add to these or replace
// them by name. A stored skeleton keeps the reference, not the strokes, so a change to a part or to a
// value it uses reaches its letters at the next `system redraw`.

import { FUNCTIONS, tokens, comparison } from './expr.js';

/** The names a skeleton's expressions can use (src/draw/index.js variables()); a part's argument may not take one. */
export const SKELETON_NAMES = ['W', 'H', 'stem', 'roundStem', 'thin', 'diag', 'os', 'xh', 'cap', 'asc', 'k', 'spur', 'counter'];

/**
 * The position words a letter recipe writes out when it compiles (src/core/letterRecipes.js): s1 to s9,
 * left, right, base and desc. A named value may not take one, or a recipe would put the position in its place.
 */
export const POSITIONS = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 'left', 'right', 'base', 'desc'];

/** The stroke keys a part's stroke may have: a skeleton stroke's, never another part. */
const STROKE_KEYS = ['points', 'width', 'widths', 'cap', 'join', 'closed', 'ellipse'];
// The caps addStroke takes (src/ops/shape.js) and the kinds of skeleton point (src/core/stroke.js).
const CAPS = ['butt', 'square', 'round', 'horizontal', 'vertical'];
const POINT_TYPES = ['corner', 'smooth', 'o'];

// The half of a span and the middle of two heights, written out: a part's expressions have no local names.
const half = (/** @type {string} */ a, /** @type {string} */ b) => `((${b}) - (${a}))/2`;

/** @type {Record<string, { concept: string, params?: Record<string, number | string>, required: string[], limits?: string[], strokes: any[] }>} */
export const BUILTIN_PARTS = {
  // An upright stem at centre line x, standing on the baseline (or bottom) and cut level.
  stem: {
    concept: 'anatomy:stem', params: { bottom: 0, top: 'H' }, required: ['x'],
    strokes: [{ points: [['x', 'bottom'], ['x', 'top']], width: 'stem', cap: 'horizontal' }],
  },
  // A bar at height y (its centre line) from one x to another. With spurLeft 1, from is the centre
  // line of a stem and the bar runs the spec's spur past that stem's outer edge: H's bar with
  // spurLeft 1 starts spur left of its left stem. spurRight is the same on the right.
  bar: {
    concept: 'anatomy:bar', params: { spurLeft: 0, spurRight: 0 }, required: ['y', 'from', 'to'],
    strokes: [{ points: [['from - spurLeft*(stem/2 + spur)', 'y'], ['to + spurRight*(stem/2 + spur)', 'y']], width: 'thin', cap: 'butt' }],
  },
  // Two upright legs at left and right (centre lines) joined over the top by a half round whose outer
  // edge reaches top: the A of a monoline lettering piece, or any n-like arch with legs to the baseline.
  arch: (() => {
    const r = half('left', 'right'), cx = `((left) + ${r})`, crown = '(top - stem/2)', spring = `(${crown} - ${r})`;
    return {
      concept: 'anatomy:shoulder', params: { top: 'H' }, required: ['left', 'right'],
      strokes: [{
        points: [
          ['left', 0], ['left', spring, 'smooth'], ['left', `${spring} + k*${r}`, 'o'], [`${cx} - k*${r}`, crown, 'o'],
          [cx, crown, 'smooth'], [`${cx} + k*${r}`, crown, 'o'], ['right', `${spring} + k*${r}`, 'o'], ['right', spring, 'smooth'], ['right', 0],
        ],
        width: 'stem', cap: 'horizontal',
      }],
    };
  })(),
  // A bowl from a stem at x out to a round whose centre line reaches right, between the centre lines
  // top and bottom: D's bowl by default, R's and P's above a bar. The stroke is roundStem wide, so the
  // defaults put its outer edges on the baseline and the cap height. right sets the width. At half
  // its height wide or wider, the round is a half circle of half the bowl's height, joined to the stem
  // by straight runs. Narrower than that there is no room for the runs or the circle: the round starts
  // at the stem (the turn is never left of x) and is a half ellipse, right - x wide and the bowl's
  // height tall, so it still reaches right and never folds back. rx is written min(rr, right - x), not
  // right - turn, so a wide bowl's handles are the very numbers they were before the turn had a bound.
  bowl: (() => {
    const rr = half('bottom', 'top'), mid = `((bottom) + ${rr})`, turn = `max(x, right - ${rr})`, rx = `min(${rr}, right - x)`;
    return {
      concept: 'anatomy:bowl', params: { top: 'H - roundStem/2', bottom: 'roundStem/2' }, required: ['x', 'right'],
      // Within half a round stem of x the round's inner edge crosses the stem and the outline turns back on itself.
      limits: ['right - x > roundStem/2'],
      strokes: [{
        points: [
          ['x', 'top'], [turn, 'top', 'smooth'], [`${turn} + k*${rx}`, 'top', 'o'], ['right', `${mid} + k*${rr}`, 'o'],
          ['right', mid, 'smooth'], ['right', `${mid} - k*${rr}`, 'o'], [`${turn} + k*${rx}`, 'bottom', 'o'], [turn, 'bottom', 'smooth'], ['x', 'bottom'],
        ],
        width: 'roundStem', cap: 'butt',
      }],
    };
  })(),
  // A diagonal leg from a point on a bowl or stem (x, y, its centre line) down to `to` on the
  // baseline (or bottom), cut level there: R's and K's leg. It is diag wide. Like stem's x and bowl's
  // right, x and to are centre lines; the level foot is diag over the sine of the slope wide, so it
  // reaches past to by more than diag/2 (a recipe that ends the foot at W takes that off to).
  leg: {
    concept: 'anatomy:leg', params: { bottom: 0 }, required: ['x', 'y', 'to'],
    strokes: [{ points: [['x', 'y'], ['to', 'bottom']], width: 'diag', cap: 'horizontal' }],
  },
  // A diagonal stroke between two heights: from is its centre line at bottom, to at top, cut level at both
  // (V's and N's diagonals, A's legs, Z's and X's strokes). diag wide, like leg; a level end is diag over the
  // sine of the slope wide, so it reaches past from and to by more than diag/2. Unlike leg it is not tied to
  // the baseline or to a bowl, and it is tagged anatomy:diagonal (#391).
  diagonal: {
    concept: 'anatomy:diagonal', params: { bottom: 0, top: 'H' }, required: ['from', 'to'],
    strokes: [{ points: [['from', 'bottom'], ['to', 'top']], width: 'diag', cap: 'horizontal' }],
  },
  // A closed round between outer edges left and right, bottom and top: O and o, and later the bowls
  // of b d p q. Its sides are roundStem wide and its top and bottom thin (a monoline round sets thin
  // to roundStem in the spec); by default it fills the letter's width and overshoots the baseline and
  // the cap height (or x-height) by os. Four smooth nodes with handles k of each half axis. Unlike the
  // stroke parts its arguments are outer edges, the box it fills. Its limits: right - left more than
  // 2*roundStem and top - bottom more than 2*thin, or the counter closes and the round folds back.
  round: (() => {
    const xl = '(left + roundStem/2)', xr = '(right - roundStem/2)', yb = '(bottom + thin/2)', yt = '(top - thin/2)';
    const cx = `((${xl} + ${xr})/2)`, cy = `((${yb} + ${yt})/2)`, rx = half(xl, xr), ry = half(yb, yt);
    return {
      concept: 'anatomy:bowl', params: { left: 0, right: 'W', bottom: '-os', top: 'H + os' }, required: [],
      limits: ['right - left > 2*roundStem', 'top - bottom > 2*thin'],
      strokes: [{
        closed: true,
        points: [
          [cx, yb, 'smooth'], [`${cx} + k*${rx}`, yb, 'o'], [xr, `${cy} - k*${ry}`, 'o'],
          [xr, cy, 'smooth'], [xr, `${cy} + k*${ry}`, 'o'], [`${cx} + k*${rx}`, yt, 'o'],
          [cx, yt, 'smooth'], [`${cx} - k*${rx}`, yt, 'o'], [xl, `${cy} + k*${ry}`, 'o'],
          [xl, cy, 'smooth'], [xl, `${cy} - k*${ry}`, 'o'], [`${cx} - k*${rx}`, yb, 'o'],
        ],
        widths: ['thin', 'roundStem', 'thin', 'roundStem'],
      }],
    };
  })(),
  // An open round: the round above with its right side cut away, for C c e and G (with turnIn). Same box
  // (left, right, bottom, top as outer edges) and widths, and the same four quarters, but the two quarters
  // on the right stop at the terminals: cut is how far along each right-hand quarter (from the top or the
  // bottom extreme towards the right side) the stroke runs, 1 the whole quarter and near 0 a terminal at the
  // extreme. The kept piece of a quarter is that quarter's cubic split at cut (de Casteljau), so it stays
  // on the round's curve with no new function in the expression grammar. Terminals are cut square to the
  // stroke (butt). Their width runs from thin towards roundStem with the square of cut: with cut itself, the
  // width grows so fast along a short piece that the stroke outliner puts handles outside their triangles
  // (at 2:1 contrast for cuts of 0.3 and under, at 4:1 up to 0.7). That is a workaround for the outliner,
  // not a rule of type. flip: 'mirror' opens it to the left. Only the centre line stays on the round's curve:
  // the thinner terminal's edges sit inside the O's. Five nodes: upper terminal, top, left, bottom,
  // lower terminal (#391).
  arc: (() => {
    const xl = '(left + roundStem/2)', xr = '(right - roundStem/2)', yb = '(bottom + thin/2)', yt = '(top - thin/2)';
    const cx = `((${xl} + ${xr})/2)`, cy = `((${yb} + ${yt})/2)`, rx = half(xl, xr), ry = half(yb, yt);
    const t = '(max(0.05, min(1, cut)))', u = `(1 - ${t})`;
    // A right-hand quarter from (cx, y0) through handles (cx + k*rx, y0) and (xr, cy + s*k*ry) to (xr, cy),
    // s = 1 on top and -1 at the bottom. Its piece from the extreme to cut: A1, A2 and the end A3.
    const quarter = (/** @type {string} */ y0, /** @type {number} */ sgn) => {
      const p = [[cx, y0], [`(${cx} + k*${rx})`, y0], [xr, `(${cy} + ${sgn}*k*${ry})`], [xr, cy]];
      const mix = (/** @type {number} */ j, /** @type {string[]} */ w) => w.map((c, i) => `${c}*${p[i][j]}`).join(' + ');
      const a1 = [0, 1].map((j) => mix(j, [u, t]));
      const a2 = [0, 1].map((j) => mix(j, [`${u}*${u}`, `2*${t}*${u}`, `${t}*${t}`]));
      const a3 = [0, 1].map((j) => mix(j, [`${u}*${u}*${u}`, `3*${t}*${u}*${u}`, `3*${t}*${t}*${u}`, `${t}*${t}*${t}`]));
      return { a1, a2, a3 };
    };
    const up = quarter(yt, 1), down = quarter(yb, -1);
    const end = `(thin + (roundStem - thin)*${t}*${t})`;
    return {
      concept: 'anatomy:stroke', params: { left: 0, right: 'W', bottom: '-os', top: 'H + os', cut: 0.5 }, required: [],
      // The round's limits, which stop the closed counter. They are not every fold: a flat arc, or a narrow one
      // cut short, can still cross itself inside them, which the outline checks report.
      limits: ['right - left > 2*roundStem', 'top - bottom > 2*thin'],
      strokes: [{
        points: [
          [...up.a3], [...up.a2, 'o'], [...up.a1, 'o'],
          [cx, yt, 'smooth'], [`${cx} - k*${rx}`, yt, 'o'], [xl, `${cy} + k*${ry}`, 'o'],
          [xl, cy, 'smooth'], [xl, `${cy} - k*${ry}`, 'o'], [`${cx} - k*${rx}`, yb, 'o'],
          [cx, yb, 'smooth'], [...down.a1, 'o'], [...down.a2, 'o'], [...down.a3],
        ],
        widths: [end, 'thin', 'roundStem', 'thin', end], cap: 'butt',
      }],
    };
  })(),
  // The G's turn-in: from the round's side at x in to `to`, level at height y (H/2 by default), as
  // heavy as the round. The open round itself is drawn by the letter.
  turnIn: {
    concept: 'anatomy:bar', params: { y: 'H/2' }, required: ['x', 'to'],
    strokes: [{ points: [['x', 'y'], ['to', 'y']], width: 'roundStem', cap: 'butt' }],
  },
};

/**
 * Every name an expression uses. A function being called, max( or min(, is not a name; max with no
 * parenthesis after it is reported, and refused wherever names are checked, since nothing may be called max.
 * @param {unknown} expr @returns {string[]}
 */
export function namesIn(expr) {
  if (typeof expr !== 'string') return [];
  const toks = tokens(expr);
  return toks.filter((t, i) => /^[A-Za-z_]/.test(t) && !(FUNCTIONS.includes(t) && toks[i + 1] === '('));
}

/**
 * Why an expression does not parse, or null: the grammar of src/core/expr.js (numbers, names,
 * + - * /, parentheses, and max and min of one or more values), checked without values so a value that breaks every draw is refused
 * when it is set. @param {unknown} expr @returns {string | null}
 */
export function syntaxProblem(expr) {
  if (typeof expr !== 'string') return null;
  const toks = tokens(expr);
  let i = 0;
  /** @returns {string | null} */
  const sum = () => { let e = unary(); while (!e && (toks[i] === '+' || toks[i] === '-' || toks[i] === '*' || toks[i] === '/')) { i++; e = unary(); } return e; };
  /** @returns {string | null} */
  const unary = () => {
    while (toks[i] === '-' || toks[i] === '+') i++;
    const t = toks[i++];
    if (t === undefined) return 'it ends too soon';
    if (t === '(') { const e = sum(); if (e) return e; return toks[i++] === ')' ? null : 'a ( is not closed'; }
    if (/^\d*\.?\d+/.test(t) && Number(t) === 0 && toks[i - 2] === '/') return 'it divides by 0';
    if (/^\d*\.?\d+/.test(t)) return null;
    if (/^[A-Za-z_]/.test(t)) {
      if (!FUNCTIONS.includes(t)) return toks[i] === '(' ? `${t} is not a function (the functions are ${FUNCTIONS.join(' and ')})` : null;
      if (toks[i] !== '(') return `${t} is a function and takes its values in parentheses, such as ${t}(a, b)`;
      i++;
      if (toks[i] === ')') return `${t}() needs at least one value, such as ${t}(a, b)`;
      if (toks[i] === ',') return `${t}( has a comma with no value before it; write ${t}(a, b), with a value on each side of every comma`;
      for (;;) {
        const e = sum();
        if (e) return e;
        if (toks[i] !== ',') break;
        i++;
        if (toks[i] === ')' || toks[i] === ',' || toks[i] === undefined) return `${t}( has a comma with no value after it; write ${t}(a, b), with a value on each side of every comma`;
      }
      return toks[i++] === ')' ? null : `the ( of ${t} is not closed`;
    }
    return `${t} is out of place`;
  };
  const e = sum();
  if (e) return `"${expr}" is not an expression: ${e}`;
  return i < toks.length ? `"${expr}" is not an expression: ${toks[i]} is out of place` : null;
}

/** Every expression in a stroke, with where it is. @param {any} st @returns {[unknown, string][]} */
function expressionsOf(st) {
  /** @type {[unknown, string][]} */
  const out = [];
  if (st.ellipse) for (const k of ['cx', 'cy', 'rx', 'ry']) out.push([st.ellipse[k], `ellipse.${k}`]);
  (st.points ?? []).forEach((/** @type {any[]} */ p, /** @type {number} */ i) => { out.push([p?.[0], `points[${i}] x`], [p?.[1], `points[${i}] y`]); });
  if (st.width !== undefined) out.push([st.width, 'width']);
  (st.widths ?? []).forEach((/** @type {unknown} */ w, /** @type {number} */ i) => out.push([w, `widths[${i}]`]));
  return out;
}

/**
 * Why a value cannot be a part definition, or null. Checks the shape and that every name an expression
 * uses is a skeleton name or one of the part's arguments, so a misspelt part is refused when it is set,
 * not when a redraw reaches it.
 * @param {string} name
 * @param {unknown} def
 * @param {string[]} [named] the font's named values (setSystem names), which a part may use too
 * @param {{ kept?: boolean }} [opts] kept: the part was stored before this change and is only checked against
 *   the names as they now stand. An argument called max or min, from before those were functions, and the
 *   expressions that say it, are left alone, so a change to something else is not refused for them; a letter
 *   that uses such a part says what to rename when it is drawn (src/core/expr.js).
 * @returns {string | null}
 */
export function partProblem(name, def, named = /** @type {string[]} */ ([]), { kept = false } = {}) {
  // An argument a kept part already calls max or min, which its expressions may then say bare.
  /** @type {(e: unknown, args: string[]) => string | null} */
  const syntaxOf = (e, args) => (kept && namesIn(e).some((n) => FUNCTIONS.includes(n) && args.includes(n)) ? null : syntaxProblem(e));
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(name)) return `part name ${JSON.stringify(name)} is letters and digits, starting with a letter, such as bar or turnIn`;
  if (!def || typeof def !== 'object' || Array.isArray(def)) return `part ${name} is an object: { params?, required?, strokes }`;
  const d = /** @type {any} */ (def);
  const unknown = Object.keys(d).filter((k) => !['concept', 'params', 'required', 'limits', 'strokes'].includes(k));
  if (unknown.length) return `part ${name} has no field ${unknown.join(', ')}; it takes concept, params, required, limits and strokes`;
  if (d.concept !== undefined && typeof d.concept !== 'string') return `part ${name}: concept is a vocabulary id, such as "anatomy:bar"`;
  const params = d.params ?? {};
  if (typeof params !== 'object' || Array.isArray(params)) return `part ${name}: params is an object of argument names to defaults, such as { "spurLeft": 0 }`;
  const required = d.required ?? [];
  if (!Array.isArray(required) || !required.every((r) => typeof r === 'string')) return `part ${name}: required is a list of argument names, such as ["y", "from", "to"]`;
  const args = [...Object.keys(params), ...required];
  for (const a of args) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(a)) return `part ${name}: argument ${JSON.stringify(a)} is not a name`;
    if (SKELETON_NAMES.includes(a)) return `part ${name}: argument ${a} is a skeleton name (${SKELETON_NAMES.join(', ')}); call it something else`;
    if (named.includes(a)) return `part ${name}: argument ${a} is one of the font's named values; call it something else`;
    if (a === 'part') return `part ${name}: "part" names the part, so it cannot be an argument`;
    if (FUNCTIONS.includes(a) && !kept) return `part ${name}: argument ${a} is a function of the expressions (${FUNCTIONS.join(', ')}); call it something else`;
  }
  if (new Set(args).size !== args.length) return `part ${name}: an argument is both in params and in required`;
  for (const [a, v] of Object.entries(params)) {
    if (typeof v !== 'number' && typeof v !== 'string') return `part ${name}: the default of ${a} is a number or an expression`;
    const syntax = syntaxOf(v, args);
    if (syntax) return `part ${name}: the default of ${a}: ${syntax}`;
    const bad = namesIn(v).filter((n) => !SKELETON_NAMES.includes(n) && !named.includes(n));
    if (bad.length) return `part ${name}: the default of ${a} uses ${bad.join(', ')}; a default is in the skeleton's names (${SKELETON_NAMES.join(', ')}) and the font's named values only`;
  }
  if (d.limits !== undefined) {
    if (!Array.isArray(d.limits)) return `part ${name}: limits is a list of comparisons, such as ["right - left > 2*roundStem"]`;
    for (const [i, lim] of d.limits.entries()) {
      if (typeof lim !== 'string') return `part ${name}: limits[${i}] is a comparison written as text, such as "right - left > 2*roundStem"`;
      const c = comparison(lim);
      if (typeof c === 'string') return `part ${name}: limits[${i}]: ${c}`;
      for (const side of [c.left, c.right]) {
        const syntax = syntaxOf(side, args);
        if (syntax) return `part ${name}: limits[${i}]: ${syntax}`;
        const bad = namesIn(side).filter((n) => !SKELETON_NAMES.includes(n) && !args.includes(n) && !named.includes(n));
        if (bad.length) return `part ${name}: limits[${i}] uses ${bad.join(', ')}, which is neither an argument (${args.join(', ') || 'none'}), a skeleton name nor one of the font's named values`;
      }
    }
  }
  if (!Array.isArray(d.strokes) || !d.strokes.length) return `part ${name}: strokes lists at least one stroke`;
  for (const [i, st] of d.strokes.entries()) {
    if (!st || typeof st !== 'object' || Array.isArray(st)) return `part ${name}: strokes[${i}] is a stroke object`;
    if (st.part !== undefined) return `part ${name}: strokes[${i}] refers to part ${st.part}; a part is drawn from strokes, not from other parts`;
    const extra = Object.keys(st).filter((k) => !STROKE_KEYS.includes(k));
    if (extra.length) return `part ${name}: strokes[${i}] has no field ${extra.join(', ')}`;
    if (!st.ellipse && (!Array.isArray(st.points) || st.points.length < 2)) return `part ${name}: strokes[${i}].points needs at least two [x, y] points`;
    if (!st.ellipse && st.width === undefined && st.widths === undefined) return `part ${name}: strokes[${i}] needs width or widths`;
    const caps = Array.isArray(st.cap) ? st.cap : st.cap === undefined ? [] : [st.cap];
    if ((Array.isArray(st.cap) && st.cap.length !== 2) || caps.some((/** @type {unknown} */ c) => !CAPS.includes(/** @type {string} */ (c)))) return `part ${name}: strokes[${i}].cap is one of ${CAPS.join(', ')}, or [start, end]`;
    for (const [j, pt] of (st.points ?? []).entries()) {
      if (!Array.isArray(pt) || pt.length < 2 || pt.length > 3) return `part ${name}: strokes[${i}].points[${j}] is [x, y] or [x, y, type]`;
      if (pt[2] !== undefined && !POINT_TYPES.includes(pt[2])) return `part ${name}: strokes[${i}].points[${j}] has type ${JSON.stringify(pt[2])}; a point is ${POINT_TYPES.join(', ')} or has no type (a corner)`;
    }
    for (const [expr, where] of expressionsOf(st)) {
      if (typeof expr !== 'number' && typeof expr !== 'string') return `part ${name}: strokes[${i}].${where} is a number or an expression`;
      const syntax = syntaxOf(expr, args);
      if (syntax) return `part ${name}: strokes[${i}].${where}: ${syntax}`;
      const bad = namesIn(expr).filter((n) => !SKELETON_NAMES.includes(n) && !args.includes(n) && !named.includes(n));
      if (bad.length) return `part ${name}: strokes[${i}].${where} uses ${bad.join(', ')}, which is neither an argument (${args.join(', ') || 'none'}), a skeleton name nor one of the font's named values`;
    }
  }
  return null;
}

/**
 * The parts in force for a font: the built-in ones, with the font's own added or put in their place.
 * @param {any} font
 * @returns {Record<string, any>}
 */
export function skeletonPartsOf(font) {
  return { ...BUILTIN_PARTS, ...(font?.settings?.font?.system?.parts ?? {}) };
}

/**
 * A skeleton's strokes with each part reference replaced by the part's strokes. Each stroke from a
 * part carries `scope`: its arguments as expressions in the skeleton's names, for draw to evaluate
 * per master before the part's own expressions. Also returns the names of the parts used, and each
 * reference whose part has limits, with the same scope, for draw to check per master (#405).
 * @param {any[]} strokes
 * @param {Record<string, any>} parts
 * @returns {{ strokes: any[], used: string[], limits: { from: string, part: string, scope: Record<string, any>, limits: string[] }[] }}
 */
export function expandParts(strokes, parts) {
  const out = [];
  const used = new Set();
  /** @type {{ from: string, part: string, scope: Record<string, any>, limits: string[] }[]} */
  const limits = [];
  for (const [i, st] of strokes.entries()) {
    if (!st || typeof st !== 'object' || st.part === undefined) { out.push(st); continue; }
    if (st.flip !== undefined && !FLIPS.includes(st.flip)) throw new Error(`strokes[${i}] (part ${st.part}): flip is ${FLIPS.join(', ')}; got ${JSON.stringify(st.flip)}`);
    const def = typeof st.part === 'string' && Object.hasOwn(parts, st.part) ? parts[st.part] : undefined;
    if (!def) throw new Error(`strokes[${i}] refers to part ${st.part}, which this font does not have. Parts: ${Object.keys(parts).join(', ')}. A skeleton saved in another project needs that project's parts (setSystem parts).`);
    const { part, flip, box, ...args } = st;
    const known = [...Object.keys(def.params ?? {}), ...(def.required ?? [])];
    const unknown = Object.keys(args).filter((a) => !known.includes(a));
    if (unknown.length) throw new Error(`strokes[${i}] (part ${part}) has no argument ${unknown.join(', ')}; ${part} takes ${known.join(', ')}`);
    const missing = (def.required ?? []).filter((/** @type {string} */ a) => args[a] === undefined);
    if (missing.length) throw new Error(`strokes[${i}] (part ${part}) needs ${missing.join(', ')}; ${part} takes ${known.join(', ')}`);
    const scope = { ...(def.params ?? {}), ...args };
    for (const s of def.strokes) out.push({ ...structuredClone(s), scope, from: `strokes[${i}] (part ${part})`, ...(flip ? { flip, ...(box !== undefined ? { box } : {}) } : {}) });
    // Limits are on the arguments, which a flip does not change: a flip moves the strokes after they are evaluated.
    if (def.limits?.length) limits.push({ from: `strokes[${i}] (part ${part})`, part, scope, limits: def.limits });
    used.add(part);
  }
  return { strokes: out, used: [...used], limits };
}

/**
 * How a part reference may be flipped in the letter's box (a letter recipe's turn or mirror, src/core/letterRecipes.js):
 * turn is half a turn (x to W - x, y to H - y), mirror is left to right, both is top to bottom. A reference
 * may give box, the width to flip in when it is not the letter's W (u is n turned, then a tail added on the right).
 */
const FLIPS = ['turn', 'mirror', 'both'];

/**
 * The parts a stored skeleton uses, by name.
 * @param {any} sk
 * @returns {string[]}
 */
export function partsUsedBy(sk) {
  return [...new Set((sk?.strokes ?? []).filter((/** @type {any} */ st) => st && typeof st === 'object' && typeof st.part === 'string').map((/** @type {any} */ st) => st.part))];
}

// Named values: the heights and widths a lettering system shares (a bar height, an arm's reach, a
// narrow and a wide width), stored per case in the system spec (setSystem names) as a number or an
// expression in the spec's names, so a letter or a part says barHeight rather than 380, and one
// change moves every letter that uses it. They are evaluated per master after the spec's values and
// before W, so a width class can name them and they cannot name W.

/** The names a named value's expression may use: the skeleton's names but W. */
const NAMED_FROM = SKELETON_NAMES.filter((n) => n !== 'W');

/**
 * Why a set of named values cannot stand, or null: a name is a word that is not a skeleton name, a
 * recipe position or a function (max, min), each
 * value is a number or an expression in the spec's names and the other named values, and no value
 * refers to itself through others.
 * @param {Record<string, unknown>} names the case's named values after the change
 * @param {Record<string, unknown>} [before] the case's named values before it. A value called max or min
 *   that was there already, from before those were functions, is left alone with the values that say it,
 *   so a change to another value is not refused for them; drawing with one says what to rename.
 * @returns {string | null}
 */
export function namesProblem(names, before = {}) {
  const all = Object.keys(names);
  /** A value this change leaves as it was. @param {string} n */
  const kept = (n) => Object.hasOwn(before, n) && before[n] === names[n];
  const old = FUNCTIONS.filter((f) => kept(f));
  for (const [name, v] of Object.entries(names)) {
    if (kept(name) && (old.includes(name) || namesIn(v).some((n) => old.includes(n)))) continue;
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(name)) return `named value ${JSON.stringify(name)} is letters and digits, starting with a letter, such as barHeight or narrow`;
    if (SKELETON_NAMES.includes(name)) return `named value ${name} is already a skeleton name (${SKELETON_NAMES.join(', ')}); call it something else`;
    if (POSITIONS.includes(name)) return `named value ${name} is a position letter recipes use (${POSITIONS.join(', ')}); call it something else`;
    if (FUNCTIONS.includes(name)) return `named value ${name} is a function of the expressions (${FUNCTIONS.join(', ')}); call it something else, such as ${name}Width`;
    if (typeof v !== 'number' && typeof v !== 'string') return `named value ${name} is a number in font units or an expression, such as "H*0.52" or "2*stem + counter"`;
    if (typeof v === 'number' && !Number.isFinite(v)) return `named value ${name} is a finite number`;
    const syntax = syntaxProblem(v);
    if (syntax) return `named value ${name}: ${syntax}`;
    const bad = namesIn(v).filter((n) => !NAMED_FROM.includes(n) && !all.includes(n));
    if (bad.length) return `named value ${name} uses ${bad.join(', ')}; a named value is in the spec's names (${NAMED_FROM.join(', ')}) and the other named values${bad.includes('W') ? ', not W, since a width can name it' : ''}`;
  }
  const order = namedOrder(names);
  return typeof order === 'string' ? order : null;
}

/**
 * Named values in an order where each comes after the ones it uses, or why there is none.
 * @param {Record<string, unknown>} names
 * @returns {string[] | string}
 */
export function namedOrder(names) {
  const out = /** @type {string[]} */ ([]), state = new Map();
  /** @type {(n: string, path: string[]) => string | null} */
  const visit = (n, path) => {
    if (state.get(n) === 'done') return null;
    if (state.get(n) === 'open') return `named values refer to each other in a circle: ${[...path, n].join(' → ')}`;
    state.set(n, 'open');
    for (const d of namesIn(names[n]).filter((x) => x in names)) { const e = visit(d, [...path, n]); if (e) return e; }
    state.set(n, 'done');
    out.push(n);
    return null;
  };
  for (const n of Object.keys(names)) { const e = visit(n, []); if (e) return e; }
  return out;
}

/**
 * The named values of one case in force for a font.
 * @param {any} font @param {string} kase
 * @returns {Record<string, number | string>}
 */
export function namedValuesOf(font, kase) {
  return font?.settings?.font?.system?.names?.[kase] ?? {};
}

/**
 * Every identifier a skeleton uses, through the parts it refers to as well: for the report of which
 * letters use which named value.
 * @param {any} sk @param {Record<string, any>} parts
 * @returns {Set<string>}
 */
export function namesUsedBy(sk, parts) {
  const out = new Set(namesIn(typeof sk?.width === 'string' ? sk.width : ''));
  for (const st of sk?.strokes ?? []) {
    if (st && typeof st === 'object' && typeof st.part === 'string') {
      const { part, ...args } = st;
      for (const v of Object.values(args)) for (const n of namesIn(v)) out.add(n);
      const def = parts[part];
      for (const v of Object.values(def?.params ?? {})) for (const n of namesIn(v)) out.add(n);
      for (const ps of def?.strokes ?? []) for (const [e] of expressionsOf(ps)) for (const n of namesIn(e)) out.add(n);
      for (const lim of def?.limits ?? []) { const c = comparison(lim); if (typeof c !== 'string') for (const n of [...namesIn(c.left), ...namesIn(c.right)]) out.add(n); }
    } else if (st) for (const [e] of expressionsOf(st)) for (const n of namesIn(e)) out.add(n);
  }
  return out;
}
