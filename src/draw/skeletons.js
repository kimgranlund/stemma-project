// Letter skeletons for `draw`: the centre lines of a letter's strokes, as data.
//
// A skeleton is { case, width, sides, top?, strokes }:
//   case    'upper' or 'lower': which measurements and which height H to use
//   width   the body width W: a ratio of H (times the font's width factor), or an expression
//   sides   [left, right]: straight, round or diagonal, for the sidebearings
//   top     'asc' for letters that reach the ascender (l, h, k); the name asc is always available
//   strokes [{ points, width | widths, cap, join, closed }] as addStroke takes them,
//           or { ellipse: { cx, cy, rx, ry } } for a dot
// Coordinates and widths are numbers or expressions in W, H, stem, roundStem,
// thin, diag, os, xh, cap and asc, and the system spec's k (curve), spur and counter, with + - * /, parentheses, and max(a, b, …)
// and min(a, b, …) (src/core/expr.js). The box runs
// from x = 0 to W; sidebearings are set after drawing, from the font.

/** A closed oval stroke (handles k of the radius: 0.56, or the system spec's curve): four smooth nodes (bottom, right, top, left), thin at top and bottom. */
function oval(k = 'k') {
  const cx = 'W/2', cy = 'H/2';
  const rx = '(W/2 - roundStem/2)', ry = `(H/2 + os - thin/2)`;
  return {
    closed: true,
    points: [
      [cx, `${cy} - ${ry}`, 'smooth'], [`${cx} + ${k}*${rx}`, `${cy} - ${ry}`, 'o'], [`${cx} + ${rx}`, `${cy} - ${k}*${ry}`, 'o'],
      [`${cx} + ${rx}`, cy, 'smooth'], [`${cx} + ${rx}`, `${cy} + ${k}*${ry}`, 'o'], [`${cx} + ${k}*${rx}`, `${cy} + ${ry}`, 'o'],
      [cx, `${cy} + ${ry}`, 'smooth'], [`${cx} - ${k}*${rx}`, `${cy} + ${ry}`, 'o'], [`${cx} - ${rx}`, `${cy} + ${k}*${ry}`, 'o'],
      [`${cx} - ${rx}`, cy, 'smooth'], [`${cx} - ${rx}`, `${cy} - ${k}*${ry}`, 'o'], [`${cx} - ${k}*${rx}`, `${cy} - ${ry}`, 'o'],
    ],
    widths: ['thin', 'roundStem', 'thin', 'roundStem'],
  };
}

const stemAt = (x, top = 'H') => ({ points: [[x, 0], [x, top]], width: 'stem', cap: 'horizontal' });
const bar = (y, x0, x1) => ({ points: [[x0, y], [x1, y]], width: 'thin', cap: 'butt' });
/** @param {string | number} x0 @param {string | number} y0 @param {string | number} x1 @param {string | number} y1 @param {string | string[]} [cap] */
const diagonal = (x0, y0, x1, y1, cap = 'horizontal') => ({ points: [[x0, y0], [x1, y1]], width: 'diag', cap });

// Where a diagonal's centre line ends so its outer edge lands near the box edge.
const IN = '0.55*diag';

/** A K or k: stem, arm from the stem up to the top right, leg from the arm down to the bottom right. */
function kay(top, armStart) {
  const ax0 = 'stem', ay0 = armStart, ax1 = `W - ${IN}`, ay1 = 'H';
  const u = 0.38; // the leg leaves the arm this far along it
  return [
    stemAt('stem/2', top),
    diagonal(ax0, ay0, ax1, ay1, ['butt', 'horizontal']),
    diagonal(`${ax0} + (${ax1} - ${ax0})*${u}`, `${ay0} + (${ay1} - ${ay0})*${u}`, ax1, 0, ['butt', 'horizontal']),
  ];
}

/**
 * An n or h: stem, and an arch from the stem over to the right stem. The first handle sits at
 * H*0.8 so the arch strokes cleanly in a heavy master, even drawn on its own (H*0.86 left a
 * handle outside its triangle in the sample font's Bold n).
 */
function arch(top) {
  const y = 'H + os - thin/2';
  return [
    stemAt('stem/2', top),
    {
      points: [
        ['stem/2', 'H*0.6'], ['stem*0.75', 'H*0.8', 'o'], ['W*0.3', y, 'o'],
        ['W*0.55', y, 'smooth'], ['W*0.55 + (W*0.45 - stem/2)*0.58', y, 'o'], ['W - stem/2', `H*0.6 + (${y} - H*0.6)*0.42`, 'o'],
        ['W - stem/2', 'H*0.6', 'smooth'], ['W - stem/2', 0],
      ],
      widths: ['thin*0.7', 'thin', 'stem', 'stem'],
      cap: ['butt', 'horizontal'],
    },
  ];
}

/**
 * An arch from a stem at xl over to a stem at xr that runs down to the baseline: the n's
 * arch over any span, for the two arches of an m and the bowl of a u. Its first handle sits at H*0.8,
 * as in arch(), so the narrower spans stroke cleanly in a heavy master: no handle leaves its
 * triangle and no extremum falls inside a curve.
 */
function archSpan(xl, xr) {
  const y = 'H + os - thin/2';
  const S = `(${xr} - (${xl}))`;
  return {
    points: [
      [xl, 'H*0.6'], [`${xl} + stem*0.25`, 'H*0.8', 'o'], [`${xl} + ${S}*0.32`, y, 'o'],
      [`${xl} + ${S}*0.55`, y, 'smooth'], [`${xl} + ${S}*0.55 + ${S}*0.45*0.58`, y, 'o'], [xr, `H*0.6 + (${y} - H*0.6)*0.42`, 'o'],
      [xr, 'H*0.6', 'smooth'], [xr, 0],
    ],
    widths: ['thin*0.7', 'thin', 'stem', 'stem'],
    cap: ['butt', 'horizontal'],
  };
}

/** A stroke turned half a turn inside the box (x -> W - x, y -> H - y): the n's arch becomes the u's bowl. */
function turned(stroke) {
  const cap = Array.isArray(stroke.cap) ? [...stroke.cap].reverse() : stroke.cap;
  return { ...stroke, points: stroke.points.map(([x, y, k]) => [`W - (${x})`, `H - (${y})`, ...(k ? [k] : [])]), ...(cap ? { cap } : {}) };
}

/** An r: stem, and the start of an arch that runs out flat to a cut terminal at the right side. */
function arr() {
  const y = 'H + os - thin/2';
  return [
    stemAt('stem/2'),
    {
      points: [['stem/2', 'H*0.6'], ['stem*0.75', 'H*0.8', 'o'], ['W*0.42', y, 'o'], ['W*0.7', y, 'smooth'], ['W', y]],
      widths: ['thin*0.7', 'thin', 'thin'],
      cap: ['butt', 'butt'],
    },
  ];
}

const V = (H = 'H') => [diagonal(IN, H, 'W/2', 0), diagonal(`W - ${IN}`, H, 'W/2', 0)];
const X = () => [diagonal(IN, 0, `W - ${IN}`, 'H'), diagonal(IN, 'H', `W - ${IN}`, 0)];
const Z = () => [bar('H - thin/2', 0, 'W'), bar('thin/2', 0, 'W'), diagonal(`W - 0.5*diag`, 'H - thin', '0.5*diag', 'thin')];

/** The skeleton format in words, for describe('skeleton'). */
export const SKELETON_FORMAT = {
  shape: '{ case, width, sides, top?, strokes }',
  case: "'upper' or 'lower': which measurements and which height H to use",
  width: "the body width W: a ratio of H (0.82), or an expression that does not use W (\"stem\")",
  sides: "[left, right], each straight, round or diagonal: how the sidebearings are set",
  top: "'asc' for letters that reach the ascender (l, h, k)",
  strokes: "[{ points: [[x, y], [x, y, 'o'] for a handle, [x, y, 'smooth']], width or widths (one per on-curve point), cap ('butt', 'horizontal' or one per end), closed? }] or { ellipse: { cx, cy, rx, ry } } for a dot",
  parts: "ready-made strokes, written in strokes as { part, ...arguments }: stem { x, bottom?, top? }, bar { y, from, to }, arch { left, right, top? }, bowl { x, right, bottom?, top? }, leg { x, y, to }, diagonal { from, to }, round { left?, right?, bottom?, top? }, arc (a round cut open, cut?), turnIn { x, to, y? }. x, to, left and right are centre lines, but for round and arc: theirs are outer edges, the box they fill (by default the whole width). A b is a stem at stem/2 with top 'asc' and a bowl from x stem/2 to right W - roundStem/2. flip: 'mirror' on a part turns it left to right in the letter's box and 'turn' half a turn: a d is both parts of the b with flip 'mirror' and the sides swapped",
  expressions: 'numbers, or expressions in W, H, stem, roundStem, thin, diag, os, xh, cap, asc with + - * / and parentheses. The box runs from x = 0 to W, y = 0 is the baseline.',
};

export const SKELETONS = {
  H: { case: 'upper', width: 0.72, sides: ['straight', 'straight'], strokes: [stemAt('stem/2'), stemAt('W - stem/2'), bar('H*0.52', 'stem/2', 'W - stem/2')] },
  I: { case: 'upper', width: 'stem', sides: ['straight', 'straight'], strokes: [stemAt('stem/2')] },
  L: { case: 'upper', width: 0.55, sides: ['straight', 'diagonal'], strokes: [stemAt('stem/2'), bar('thin/2', 'stem/2', 'W')] },
  T: { case: 'upper', width: 0.64, sides: ['diagonal', 'diagonal'], strokes: [bar('H - thin/2', 0, 'W'), { points: [['W/2', 0], ['W/2', 'H - thin/2']], width: 'stem', cap: ['horizontal', 'butt'] }] },
  E: { case: 'upper', width: 0.56, sides: ['straight', 'diagonal'], strokes: [stemAt('stem/2'), bar('H - thin/2', 'stem/2', 'W'), bar('H*0.51', 'stem/2', 'W*0.93'), bar('thin/2', 'stem/2', 'W')] },
  F: { case: 'upper', width: 0.53, sides: ['straight', 'diagonal'], strokes: [stemAt('stem/2'), bar('H - thin/2', 'stem/2', 'W'), bar('H*0.49', 'stem/2', 'W*0.92')] },
  K: { case: 'upper', width: 0.64, sides: ['straight', 'diagonal'], strokes: kay('H', 'H*0.36') },
  V: { case: 'upper', width: 0.7, sides: ['diagonal', 'diagonal'], strokes: V() },
  A: {
    case: 'upper', width: 0.7, sides: ['diagonal', 'diagonal'],
    strokes: [diagonal(IN, 0, 'W/2', 'H'), diagonal(`W - ${IN}`, 0, 'W/2', 'H'), bar('H*0.28', `${IN} + (W/2 - ${IN})*0.28`, `W - ${IN} - (W/2 - ${IN})*0.28`)],
  },
  X: { case: 'upper', width: 0.66, sides: ['diagonal', 'diagonal'], strokes: X() },
  Y: {
    case: 'upper', width: 0.66, sides: ['diagonal', 'diagonal'],
    strokes: [diagonal(IN, 'H', 'W/2', 'H*0.42', ['horizontal', 'butt']), diagonal(`W - ${IN}`, 'H', 'W/2', 'H*0.42', ['horizontal', 'butt']), { points: [['W/2', 0], ['W/2', 'H*0.48']], width: 'stem', cap: ['horizontal', 'butt'] }],
  },
  Z: { case: 'upper', width: 0.62, sides: ['diagonal', 'diagonal'], strokes: Z() },
  N: { case: 'upper', width: 0.72, sides: ['straight', 'straight'], strokes: [stemAt('stem/2'), stemAt('W - stem/2'), diagonal('stem/2', 'H', 'W - stem/2', 0)] },
  O: { case: 'upper', width: 0.82, sides: ['round', 'round'], strokes: [oval()] },
  l: { case: 'lower', top: 'asc', width: 'stem', sides: ['straight', 'straight'], strokes: [stemAt('stem/2', 'asc')] },
  i: {
    case: 'lower', width: 'stem', sides: ['straight', 'straight'],
    strokes: [stemAt('stem/2'), { ellipse: { cx: 'stem/2', cy: 'H + (asc - H)*0.45', rx: 'stem*0.62', ry: 'stem*0.62' } }],
  },
  v: { case: 'lower', width: 0.96, sides: ['diagonal', 'diagonal'], strokes: V() },
  x: { case: 'lower', width: 0.92, sides: ['diagonal', 'diagonal'], strokes: X() },
  z: { case: 'lower', width: 0.82, sides: ['diagonal', 'diagonal'], strokes: Z() },
  k: { case: 'lower', top: 'asc', width: 0.9, sides: ['straight', 'diagonal'], strokes: kay('asc', 'H*0.3') },
  o: { case: 'lower', width: 0.92, sides: ['round', 'round'], strokes: [oval()] },
  n: { case: 'lower', width: 0.82, sides: ['straight', 'straight'], strokes: arch('H') },
  h: { case: 'lower', top: 'asc', width: 0.82, sides: ['straight', 'straight'], strokes: arch('asc') },
  m: { case: 'lower', width: 1.3, sides: ['straight', 'straight'], strokes: [stemAt('stem/2'), archSpan('stem/2', 'W/2'), archSpan('W/2', 'W - stem/2')] },
  u: { case: 'lower', width: 0.82, sides: ['straight', 'straight'], strokes: [stemAt('stem/2'), archSpan('stem/2', 'W - stem/2')].map(turned) },
  r: { case: 'lower', width: 0.52, sides: ['straight', 'round'], strokes: arr() },
};
