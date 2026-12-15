// Letter recipes: a letter as parts at named positions, and as a relation to other letters, so a
// lettering system is data a person and the agent can read and change (docs/design/lettering-seeds.md,
// "Letters as a system: parts and recipes").
//
//   recipe = { case?, like?, use?, add?, with?, stems?, counters?, extra?, width?, sides?, top?, turn?, mirror?, strokes? }
//     case      'upper' or 'lower' (from like when it has one)
//     like      another letter's recipe to start from; the relation is kept, so a change to that
//               letter reaches this one at the next draw or system redraw
//     use       part references (src/core/parts.js), arguments as expressions in the skeleton's names
//               and the positions below; replaces like's
//     add       more part references, placed after like's (and after its turn or mirror)
//     with      { "part.arg": expr } changes one argument of the first use of that part, or
//               "part@2.arg" of its second
//     stems, counters   how many stems and counters the letter is wide; width = stems*stem + counters*counter + extra
//     extra     an expression added to the width, such as spur where a tail runs out
//     width     the body width as draw takes it, in place of the count
//     sides     [left, right] sidebearing kinds; [straight, straight] by default
//     top       'asc' for letters that reach the ascender
//     turn      true: like's parts turned half a turn in the box (n's arch becomes u's bowl)
//     mirror    true: like's parts mirrored left to right in the box (b becomes d)
//     strokes   plain skeleton strokes with coordinates: allowed, and counted as bespoke
//
// Positions, written in expressions and replaced when the recipe compiles:
//   s1 s2 … s9   the centre line of the first, second, … stem: stem/2, then a stem and a counter on each time
//   left right  the centre lines of the outer stems: stem/2 and W - stem/2
//   base desc   the baseline (0) and the descender, as far below the baseline as the ascender is above H
//
// Expressions may also use the font's named values for the letter's case (setSystem names, src/core/parts.js),
// so a recipe says barHeight or narrow rather than a number, and may call max and min (src/core/expr.js).
//
// A recipe compiles to an ordinary skeleton (src/draw/skeletons.js) whose strokes are part references,
// so draw, setSkeleton and system redraw work as they do. The skeleton keeps recipe: name, so system
// redraw compiles the letter's current recipe again.

import { SKELETON_NAMES, POSITIONS, namedOrder, namesIn } from './parts.js';
import { evaluate, tokens, FUNCTIONS } from './expr.js';

const FIELDS = ['case', 'like', 'use', 'add', 'with', 'stems', 'counters', 'extra', 'width', 'sides', 'top', 'turn', 'mirror', 'strokes'];
const SIDES = ['straight', 'round', 'diagonal'];

/** A position as an expression in the skeleton's names. @param {string} p @returns {string} */
function positionOf(p) {
  const m = /^s([1-9])$/.exec(p);
  if (m) return Number(m[1]) === 1 ? '(stem/2)' : `(stem/2 + ${Number(m[1]) - 1}*(stem + counter))`;
  return { left: '(stem/2)', right: '(W - stem/2)', base: '0', desc: '(H - asc)' }[p] ?? p;
}

/**
 * The expressions in a plain stroke: each point's x and y, width, widths and the ellipse's centre and
 * radii. A point's type (smooth, o), cap, join and closed are words, not expressions.
 * @param {any} st @returns {unknown[]}
 */
function exprsIn(st) {
  if (!st || typeof st !== 'object') return [];
  const e = st.ellipse && typeof st.ellipse === 'object' ? ['cx', 'cy', 'rx', 'ry'].map((k) => st.ellipse[k]) : [];
  const pts = Array.isArray(st.points) ? st.points.flatMap((/** @type {any} */ p) => (Array.isArray(p) ? [p[0], p[1]] : [])) : [];
  return [...pts, st.width, ...(Array.isArray(st.widths) ? st.widths : []), ...e];
}

/** Every expression in a plain stroke with its positions written out. @param {any} v @returns {any} */
function placeDeep(v) {
  if (typeof v === 'string') return place(v);
  if (Array.isArray(v)) return v.map(placeDeep);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'cap' || k === 'closed' ? x : placeDeep(x)]));
  return v;
}

/**
 * An expression with its positions written out. Only the position words are replaced, so a function
 * (max, min) stays as written, and neither can be a position or a named value (namesProblem).
 * @param {unknown} e @returns {unknown}
 */
function place(e) {
  return typeof e === 'string' ? e.replace(/[A-Za-z_][A-Za-z0-9_]*/g, (w) => (POSITIONS.includes(w) ? positionOf(w) : w)) : e;
}

/**
 * Why a value cannot be a recipe, or null. Checks the shape and the names its expressions use; the
 * parts and their arguments, and whether a named value is one of the letter's own case, are checked
 * when it compiles.
 * @param {string} name
 * @param {unknown} def
 * @param {string[]} [named] the font's named values, in either case
 * @returns {string | null}
 */
export function recipeProblem(name, def, named = /** @type {string[]} */ ([])) {
  if (typeof name !== 'string' || !name) return 'a recipe is named by its glyph, such as n or m.alt';
  if (!def || typeof def !== 'object' || Array.isArray(def)) return `recipe ${name} is an object: { like?, use?, add?, with?, stems?, counters?, sides? }`;
  const d = /** @type {any} */ (def);
  const extra = Object.keys(d).filter((k) => !FIELDS.includes(k));
  if (extra.length) return `recipe ${name} has no field ${extra.join(', ')}; it takes ${FIELDS.join(', ')}`;
  if (d.like !== undefined && (typeof d.like !== 'string' || d.like === name)) return `recipe ${name}: like names another letter's recipe, such as "n"`;
  if (d.case !== undefined && !['upper', 'lower'].includes(d.case)) return `recipe ${name}: case is upper or lower`;
  if (d.like === undefined && d.case === undefined) return `recipe ${name}: give case (upper or lower), or like another letter`;
  if (d.like === undefined && !(Array.isArray(d.use) && d.use.length) && !(Array.isArray(d.strokes) && d.strokes.length)) return `recipe ${name}: use lists the parts it is built from, such as [{ "part": "stem", "x": "s1" }]`;
  for (const k of ['use', 'add', 'strokes']) {
    if (d[k] === undefined) continue;
    if (!Array.isArray(d[k])) return `recipe ${name}: ${k} is a list`;
    for (const [i, r] of d[k].entries()) {
      if (!r || typeof r !== 'object' || Array.isArray(r)) return `recipe ${name}: ${k}[${i}] is an object`;
      if (k !== 'strokes' && typeof r.part !== 'string') return `recipe ${name}: ${k}[${i}] names a part, such as { "part": "arch", "left": "s1", "right": "s2" }; plain strokes go in strokes`;
      if (k === 'strokes' && r.part !== undefined) return `recipe ${name}: strokes[${i}] is a plain stroke; part references go in use or add`;
      if (r.flip !== undefined || r.box !== undefined) return `recipe ${name}: ${k}[${i}] takes no flip or box; a recipe flips its parts with turn or mirror`;
    }
  }
  if (d.with !== undefined) {
    if (!d.with || typeof d.with !== 'object' || Array.isArray(d.with)) return `recipe ${name}: with is { "part.argument": expression }, such as { "stem.top": "asc" }`;
    for (const k of Object.keys(d.with)) if (!/^[A-Za-z][A-Za-z0-9]*(@[1-9][0-9]*)?\.[A-Za-z_][A-Za-z0-9_]*$/.test(k)) return `recipe ${name}: with.${k} is part.argument or part@2.argument, such as stem.top`;
  }
  for (const k of ['stems', 'counters']) if (d[k] !== undefined && !(typeof d[k] === 'number' && d[k] >= 0)) return `recipe ${name}: ${k} is a count, 0 or more (2.1 counters is allowed)`;
  if (d.width !== undefined && typeof d.width !== 'string') return `recipe ${name}: width is an expression in units, such as "3*stem + counter"; a recipe counts its width (stems, counters, extra), so it takes no ratio of the height`;
  if (d.extra !== undefined && typeof d.extra !== 'number' && typeof d.extra !== 'string') return `recipe ${name}: extra is an expression, such as "spur"`;
  if (d.sides !== undefined && !(Array.isArray(d.sides) && d.sides.length === 2 && d.sides.every((/** @type {string} */ x) => SIDES.includes(x)))) return `recipe ${name}: sides is [left, right], each ${SIDES.join(', ')}`;
  if (d.top !== undefined && d.top !== 'asc') return `recipe ${name}: top is "asc" or left out`;
  for (const k of ['turn', 'mirror']) if (d[k] !== undefined && typeof d[k] !== 'boolean') return `recipe ${name}: ${k} is true or false`;
  if (d.turn && d.mirror) return `recipe ${name}: turn and mirror together is a flip top to bottom; give one`;
  const names = [...SKELETON_NAMES, ...POSITIONS, ...named];
  /** @param {unknown} e @param {string} where */
  const badNames = (e, where) => {
    if (typeof e !== 'string') return null;
    const bad = namesIn(e).filter((w) => !names.includes(w));
    return bad.length ? `recipe ${name}: ${where} uses ${bad.join(', ')}; expressions use ${SKELETON_NAMES.join(', ')}, the positions ${POSITIONS.join(', ')}${named.length ? ` and the font's named values (${named.join(', ')})` : ' and the font\'s named values (system name; it has none)'}` : null;
  };
  for (const k of ['use', 'add']) for (const [i, r] of (d[k] ?? []).entries()) for (const [a, e] of Object.entries(r)) { if (a === 'part') continue; const p = badNames(e, `${k}[${i}].${a}`); if (p) return p; }
  for (const [a, e] of Object.entries(d.with ?? {})) { const p = badNames(e, `with.${a}`); if (p) return p; }
  for (const k of ['width', 'extra']) { const p = badNames(d[k], k); if (p) return p; }
  if (typeof d.width === 'string' && /\bW\b/.test(d.width)) return `recipe ${name}: width defines W, so it cannot use W`;
  return null;
}

/**
 * A recipe with its like chain followed: { case, uses, stems, counters, extra, width, sides, top, strokes, chain }.
 * uses are part references with positions still named, each with flip when like's turn or mirror applies.
 * @param {string} name
 * @param {Record<string, any>} letters
 * @param {Record<string, Record<string, number | string>>} [names] the font's named values by case (setSystem names)
 * @param {string[]} [seen]
 * @returns {any}
 */
export function resolveRecipe(name, letters, names = {}, seen = []) {
  const d = Object.hasOwn(letters, name) ? letters[name] : undefined;
  if (!d) throw new Error(`there is no recipe for ${name}${seen.length ? ` (${[...seen, name].join(' like ')})` : ''}. Recipes: ${Object.keys(letters).join(', ') || 'none'}`);
  if (seen.includes(name)) throw new Error(`recipes go round in a circle: ${[...seen, name].join(' like ')}`);
  const base = d.like ? resolveRecipe(d.like, letters, names, [...seen, name]) : { uses: [], stems: 2, counters: 1, sides: ['straight', 'straight'], strokes: [], chain: [] };
  /** @type {any[]} */
  let uses = d.use ? d.use.map((/** @type {any} */ r) => ({ ...r })) : base.uses.map((/** @type {any} */ r) => ({ ...r }));
  const flip = d.turn ? 'turn' : d.mirror ? 'mirror' : null;
  // Flipped in like's box, not this letter's: a part added after (u's tail) widens the letter without moving them.
  if (flip && base.strokes.length) throw new Error(`recipe ${name}: ${flip} flips parts only, and ${d.like} has ${base.strokes.length} plain stroke${base.strokes.length > 1 ? 's' : ''}; write them as parts, or give ${name} its own use and strokes`);
  if (flip) {
    const box = d.like ? countOf(base) : undefined;
    // A part flipped before in a narrower box (u is n turned, then widened by its tail) would land
    // shifted by the difference if flipped again in this one, and draw has no shift: refused for now.
    // Boxes are compared by value, not by how they are written: n's box 2*stem + counter and a width of
    // counter + 2*stem are one box. A box that calls max or min is compared as written (sameValue).
    const kase = d.case ?? base.case;
    const off = uses.find((r) => r.flip && r.box !== undefined && (box === undefined || !sameValue(r.box, box, names[kase] ?? {})));
    if (off) throw new Error(`recipe ${name}: ${flip} would flip ${d.like}'s ${off.part}, which ${d.like} already flipped in a box of ${off.box}, in a box of ${box}; give ${name} its own use`);
    uses = uses.map((r) => { const f = flipThen(r.flip, flip); return { ...r, flip: f, box: f ? r.box ?? box : undefined }; });
  }
  for (const [key, e] of Object.entries(d.with ?? {})) {
    const m = /^([A-Za-z][A-Za-z0-9]*)(?:@([0-9]+))?\.(.+)$/.exec(key);
    const [, part, nth, arg] = /** @type {RegExpExecArray} */ (m);
    const hits = uses.filter((r) => r.part === part);
    const target = hits[(Number(nth) || 1) - 1];
    if (!target) throw new Error(`recipe ${name}: with.${key}: ${name}${d.like ? ` (like ${d.like})` : ''} uses ${hits.length ? `only ${hits.length} ${part}` : `no ${part}`}; it uses ${[...new Set(uses.map((r) => r.part))].join(', ') || 'no parts'}`);
    target[arg] = e;
  }
  uses.push(...(d.add ?? []).map((/** @type {any} */ r) => ({ ...r })));
  return {
    case: d.case ?? base.case,
    uses,
    stems: d.stems ?? base.stems,
    counters: d.counters ?? base.counters,
    extra: d.extra ?? (d.like && d.stems === undefined && d.counters === undefined ? base.extra : undefined),
    width: d.width ?? (d.like && d.stems === undefined && d.counters === undefined && d.extra === undefined ? base.width : undefined),
    sides: d.sides ?? base.sides,
    top: d.top ?? base.top,
    strokes: [...(d.strokes ?? (d.like ? base.strokes : []))],
    chain: [...(d.like ? [d.like, ...base.chain] : [])],
  };
}

/**
 * Whether two expressions have the same value whatever the spec's values are. Each is worked out at a few
 * sets of probe values for the skeleton's names (and the named values from them), so expressions written
 * differently but equal, such as 2*stem + counter and counter + stem*2, are the same, and two that only
 * happen to agree in one master are not. That holds for + - * / only: a max or a min takes one branch at
 * a probe, so counter and max(stem, counter) agree at every probe where counter is the larger and differ
 * in a font where it is not. So when either expression, or a named value either reaches, calls a function,
 * the two are the same only when written the same (positions written out, spaces aside). One that does
 * not evaluate is compared by its text too.
 * @param {unknown} a @param {unknown} b @param {Record<string, number | string>} named
 */
function sameValue(a, b, named) {
  if (a === b) return true;
  const pa = place(a), pb = place(b);
  // Only the named values the two boxes reach are worked out, so one that cannot be, elsewhere in the
  // case, does not make every box differ.
  const reached = new Set(), todo = [...namesIn(pa), ...namesIn(pb)];
  while (todo.length) { const n = /** @type {string} */ (todo.pop()); if (!Object.hasOwn(named, n) || reached.has(n)) continue; reached.add(n); todo.push(...namesIn(named[n])); }
  if ([pa, pb, ...[...reached].map((n) => named[n])].some(calls)) return typeof pa === 'string' && typeof pb === 'string' && tokens(pa).join(' ') === tokens(pb).join(' ');
  const order = namedOrder(Object.fromEntries(Object.entries(named).filter(([n]) => reached.has(n))));
  if (typeof order === 'string') return false;
  return PROBES.every((probe) => {
    /** @type {Record<string, number>} */
    const v = { ...probe };
    try {
      for (const n of order) v[n] = evaluate(named[n], v);
      const x = evaluate(/** @type {any} */ (pa), v), y = evaluate(/** @type {any} */ (pb), v);
      return Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(x), Math.abs(y));
    } catch { return false; }
  });
}

/** Whether an expression calls a function (max or min). @param {unknown} e */
function calls(e) {
  return typeof e === 'string' && tokens(e).some((t) => FUNCTIONS.includes(t));
}

/** Probe values for the skeleton's names: unrelated irrational numbers, so no two different sums of them agree by chance. */
const PROBES = [1, 2, 3].map((j) => Object.fromEntries(SKELETON_NAMES.map((n, i) => [n, 100 * Math.sqrt(2 + i * 3 + j * 41) + j])));

/** A resolved recipe's body width as an expression: its own width, or its count of stems and counters and its extra. @param {any} r @returns {string} */
function countOf(r) {
  if (r.width !== undefined) return String(place(r.width));
  return [r.stems ? `${r.stems}*stem` : '', r.counters ? `${r.counters}*counter` : '', r.extra !== undefined ? `(${r.extra})` : ''].filter(Boolean).join(' + ') || '0';
}

/** The flips as [left to right, top to bottom]: turn is both, mirror is left to right, both (the name draw uses) is top to bottom. */
const AXES = { turn: [1, 1], mirror: [1, 0], both: [0, 1] };
/** Two flips one after the other, composed axis by axis: mirror then turn is a flip top to bottom, turn then mirror again. */
function flipThen(/** @type {string | undefined} */ was, /** @type {string} */ now) {
  const a = was ? AXES[/** @type {keyof typeof AXES} */ (was)] : [0, 0], b = AXES[/** @type {keyof typeof AXES} */ (now)];
  const x = a[0] ^ b[0], y = a[1] ^ b[1];
  return x && y ? 'turn' : x ? 'mirror' : y ? 'both' : undefined;
}

/**
 * Compile a letter's recipe to a skeleton draw takes: part references with positions written out,
 * width counted from stems and counters, and recipe: name kept so a redraw compiles it again.
 * The names its expressions use are checked against the named values of its case, so a recipe that
 * names an upper-case value in a lower-case letter, or a value since dropped, is refused here.
 * @param {string} name
 * @param {Record<string, any>} letters
 * @param {Record<string, Record<string, number | string>>} [names] the font's named values by case (setSystem names)
 * @returns {any}
 */
export function compileRecipe(name, letters, names = {}) {
  const r = resolveRecipe(name, letters, names);
  const named = Object.keys(names[r.case] ?? {});
  const known = [...SKELETON_NAMES, ...POSITIONS, ...named];
  const used = [...r.uses.flatMap((/** @type {any} */ u) => Object.entries(u).filter(([k]) => k !== 'part' && k !== 'flip').map(([, e]) => e)), r.width, r.extra, ...r.strokes.flatMap(exprsIn)];
  const unknown = [...new Set(used.flatMap(namesIn).filter((w) => !known.includes(w)))];
  if (unknown.length) throw new Error(`recipe ${name}${r.chain.length ? ` (like ${r.chain.join(' like ')})` : ''} uses ${unknown.join(', ')}, which ${unknown.length > 1 ? 'are' : 'is'} not a named value of ${r.case}case${named.length ? ` (${named.join(', ')})` : ', which has none'}; name ${unknown.length > 1 ? 'them' : 'it'} with system name --case ${r.case}`);
  const width = countOf(r);
  /** @type {any[]} */
  const strokes = r.uses.map((/** @type {any} */ u) => Object.fromEntries(Object.entries(u).filter(([, v]) => v !== undefined).map(([k, v]) => [k, k === 'part' || k === 'flip' ? v : place(v)])));
  strokes.push(...r.strokes.map((/** @type {any} */ s) => placeDeep(structuredClone(s))));
  return { case: r.case, width, sides: r.sides, ...(r.top ? { top: r.top } : {}), strokes, recipe: name };
}

/**
 * The font's recipes: font.settings.font.system.letters.
 * @param {any} font
 * @returns {Record<string, any>}
 */
export function recipesOf(font) {
  return font?.settings?.font?.system?.letters ?? {};
}

/**
 * The letter-by-part matrix of a font's recipes: for each letter, the parts it uses (with how many
 * times), the letter it is like, and how many bespoke strokes it has.
 * @param {Record<string, any>} letters
 * @param {Record<string, Record<string, number | string>>} [names] the font's named values by case
 * @returns {Record<string, { like: string | null, chain: string[], parts: Record<string, number>, bespoke: number, flip: string | null } | { error: string }>}
 */
export function recipeMatrix(letters, names = {}) {
  return Object.fromEntries(Object.keys(letters).map((n) => {
    try {
      const r = resolveRecipe(n, letters, names);
      /** @type {Record<string, number>} */
      const parts = {};
      for (const u of r.uses) parts[u.part] = (parts[u.part] ?? 0) + 1;
      const d = letters[n];
      return [n, { like: d.like ?? null, chain: r.chain, parts, bespoke: r.strokes.length, flip: d.turn ? 'turn' : d.mirror ? 'mirror' : null }];
    } catch (err) { return [n, { error: /** @type {Error} */ (err).message }]; }
  }));
}
