// Named parts for skeletons: the shapes a lettering system repeats (a stem, a bar with its spur, an
// arch, a bowl, the G's turn-in), as data, so one change reaches every letter that uses them
// (docs/design/lettering-seeds.md, step 4; docs/design/glyph-creation.md, "Parts").
//
// A skeleton stroke may be a reference, { part: 'bar', y: 'H*0.52', from: 'stem/2', to: 'W - stem/2', spurLeft: 1 },
// instead of a stroke. draw (src/draw/index.js) evaluates each argument in the skeleton's own names
// (W, H, stem and the rest), per master, then the part's strokes in those names plus the arguments.
// So a part sees only its arguments and the spec's names, never the letter's other strokes.
//
//   part = { concept?, params?, required?, strokes }
//     concept    the anatomy term it draws, such as 'anatomy:bar'
//     params     optional arguments with their defaults, a number or an expression in the skeleton's names
//     required   arguments with no default
//     strokes    ordinary skeleton strokes (src/draw/skeletons.js) in the spec's names and the arguments
//
// The font's own parts (font.settings.font.system.parts, set with setSystem) add to these or replace
// them by name. A stored skeleton keeps the reference, not the strokes, so a change to a part or to a
// value it uses reaches its letters at the next `system redraw`.

/** The names a skeleton's expressions can use (src/draw/index.js variables()); a part's argument may not take one. */
export const SKELETON_NAMES = ['W', 'H', 'stem', 'roundStem', 'thin', 'diag', 'os', 'xh', 'cap', 'asc', 'k', 'spur', 'counter'];

/** The stroke keys a part's stroke may have: a skeleton stroke's, never another part. */
const STROKE_KEYS = ['points', 'width', 'widths', 'cap', 'join', 'closed', 'ellipse'];
// The caps addStroke takes (src/ops/shape.js) and the kinds of skeleton point (src/core/stroke.js).
const CAPS = ['butt', 'square', 'round', 'horizontal', 'vertical'];
const POINT_TYPES = ['corner', 'smooth', 'o'];

// The half of a span and the middle of two heights, written out: a part's expressions have no local names.
const half = (/** @type {string} */ a, /** @type {string} */ b) => `((${b}) - (${a}))/2`;

/** @type {Record<string, { concept: string, params?: Record<string, number | string>, required: string[], strokes: any[] }>} */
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
  // defaults put its outer edges on the baseline and the cap height. right sets the width; the round
  // is a half circle of half the bowl's height, joined to the stem by straight runs, so right - x is
  // at least half of top - bottom (a narrower bowl folds back on itself).
  bowl: (() => {
    const rr = half('bottom', 'top'), mid = `((bottom) + ${rr})`, turn = `(right - ${rr})`;
    return {
      concept: 'anatomy:bowl', params: { top: 'H - roundStem/2', bottom: 'roundStem/2' }, required: ['x', 'right'],
      strokes: [{
        points: [
          ['x', 'top'], [turn, 'top', 'smooth'], [`${turn} + k*${rr}`, 'top', 'o'], ['right', `${mid} + k*${rr}`, 'o'],
          ['right', mid, 'smooth'], ['right', `${mid} - k*${rr}`, 'o'], [`${turn} + k*${rr}`, 'bottom', 'o'], [turn, 'bottom', 'smooth'], ['x', 'bottom'],
        ],
        width: 'roundStem', cap: 'butt',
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

/** Every identifier an expression uses. @param {unknown} expr @returns {string[]} */
function namesIn(expr) {
  return typeof expr === 'string' ? expr.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [] : [];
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
 * @returns {string | null}
 */
export function partProblem(name, def) {
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(name)) return `part name ${JSON.stringify(name)} is letters and digits, starting with a letter, such as bar or turnIn`;
  if (!def || typeof def !== 'object' || Array.isArray(def)) return `part ${name} is an object: { params?, required?, strokes }`;
  const d = /** @type {any} */ (def);
  const unknown = Object.keys(d).filter((k) => !['concept', 'params', 'required', 'strokes'].includes(k));
  if (unknown.length) return `part ${name} has no field ${unknown.join(', ')}; it takes concept, params, required and strokes`;
  if (d.concept !== undefined && typeof d.concept !== 'string') return `part ${name}: concept is a vocabulary id, such as "anatomy:bar"`;
  const params = d.params ?? {};
  if (typeof params !== 'object' || Array.isArray(params)) return `part ${name}: params is an object of argument names to defaults, such as { "spurLeft": 0 }`;
  const required = d.required ?? [];
  if (!Array.isArray(required) || !required.every((r) => typeof r === 'string')) return `part ${name}: required is a list of argument names, such as ["y", "from", "to"]`;
  const args = [...Object.keys(params), ...required];
  for (const a of args) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(a)) return `part ${name}: argument ${JSON.stringify(a)} is not a name`;
    if (SKELETON_NAMES.includes(a)) return `part ${name}: argument ${a} is a skeleton name (${SKELETON_NAMES.join(', ')}); call it something else`;
    if (a === 'part') return `part ${name}: "part" names the part, so it cannot be an argument`;
  }
  if (new Set(args).size !== args.length) return `part ${name}: an argument is both in params and in required`;
  for (const [a, v] of Object.entries(params)) {
    if (typeof v !== 'number' && typeof v !== 'string') return `part ${name}: the default of ${a} is a number or an expression`;
    const bad = namesIn(v).filter((n) => !SKELETON_NAMES.includes(n));
    if (bad.length) return `part ${name}: the default of ${a} uses ${bad.join(', ')}; a default is in the skeleton's names only (${SKELETON_NAMES.join(', ')})`;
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
      const bad = namesIn(expr).filter((n) => !SKELETON_NAMES.includes(n) && !args.includes(n));
      if (bad.length) return `part ${name}: strokes[${i}].${where} uses ${bad.join(', ')}, which is neither an argument (${args.join(', ') || 'none'}) nor a skeleton name`;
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
 * per master before the part's own expressions. Also returns the names of the parts used.
 * @param {any[]} strokes
 * @param {Record<string, any>} parts
 * @returns {{ strokes: any[], used: string[] }}
 */
export function expandParts(strokes, parts) {
  const out = [];
  const used = new Set();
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
    used.add(part);
  }
  return { strokes: out, used: [...used] };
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
