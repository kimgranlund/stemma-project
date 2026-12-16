// Several copies of each letter in a lettering piece, pooled and scored against the drawing
// (docs/design/lettering-seeds.md, "Score and fit"). A letterer draws the same letter a little
// differently each time, so one copy is a noisy reading of the system. Copies are grouped by
// structure (which facets they have), the majority structure is pooled with a median per facet,
// and each facet is sorted by what can explain it:
//   system      a spec value (stem, thin, counter, spur, diagonal width) moves it in every letter
//   per letter  the letter's own skeleton sets it (its width, a bar's height, a diagonal's travel)
//   varies      the copies disagree by more than the tolerance, so the piece has no one value
// A facet is off only when the drawing misses the pooled value by more than both the tolerance and
// the copies' own spread: a miss the piece itself shows is noise, not a design error.
// Pure functions over facet records from letterFacets.

import { facetTolerance } from './letter.js';

/** @typedef {Record<string, number>} Facets */
/**
 * @typedef {{ facet: string, kind: 'system' | 'per letter' | 'varies', piece: number, spread: number,
 *   drawn: number | null, off: number | null, within: boolean | null }} PooledFacet
 */

/** Facets the line sets, not the system: never pooled or scored. */
const PER_LINE = new Set(['height']);
/** Facets a letter's own skeleton sets. Widths stay per letter because a piece varies them copy to copy. */
const PER_LETTER = [/^width$/, /^width to height$/, /^bar \d+ height$/, /^diagonal \d+ travel$/];

/** The median of a list of numbers. */
export function median(/** @type {number[]} */ v) {
  const s = [...v].sort((a, b) => a - b), n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}
const r2 = (/** @type {number} */ v) => Math.round(v * 100) / 100;
const r3 = (/** @type {number} */ v) => Math.round(v * 1000) / 1000;

/**
 * A piece's lean, from the lean of every straight stroke its copies read upright (stems as 0):
 * the densest run of leans within 3 degrees of one another (the spread diagonals.js allows one
 * slanted piece's strokes), counted by the letters it spans and then by its strokes, ties going to
 * the run nearer upright. An italic's lean is shared by letters, while a diagonal's angle is the
 * letter's own, so a run seen in one letter only never sets it, and neither does one past 25
 * degrees, where a Z's or an X's diagonals lie: a piece of such letters alone gives its slant. Under
 * 2 degrees is upright.
 * @param {{ glyph: string, lean: number }[]} strokes
 * @returns {{ degrees: number, strokes: number, letters: number, spread: [number, number] | null }}
 */
export function pieceSlant(strokes) {
  let best = null;
  for (const { lean } of strokes) {
    if (Math.abs(lean) > 25) continue;
    const run = strokes.filter((s) => Math.abs(s.lean - lean) <= 3);
    const letters = new Set(run.map((s) => s.glyph)).size;
    const at = median(run.map((s) => s.lean));
    if (!best || letters > best.letters || (letters === best.letters && (run.length > best.run.length || (run.length === best.run.length && Math.abs(at) < Math.abs(best.at))))) best = { run, letters, at };
  }
  if (!best || best.letters < 2 || Math.abs(best.at) < 2) return { degrees: 0, strokes: best?.run.length ?? 0, letters: best?.letters ?? 0, spread: null };
  const leans = best.run.map((s) => s.lean);
  return { degrees: Math.round(best.at * 10) / 10, strokes: leans.length, letters: best.letters, spread: [Math.min(...leans), Math.max(...leans)] };
}

/** The facets a copy has, as one string: copies with the same string share a structure. */
function structureOf(/** @type {Facets} */ f) {
  return Object.keys(f).filter((k) => !PER_LINE.has(k) && Number.isFinite(f[k])).sort().join('|');
}

/**
 * Pool the copies of one letter and score the drawing against the pool.
 * @param {Facets[]} copies each copy's facets
 * @param {Facets | null} drawn the drawing's facets, or null to pool only
 */
export function poolLetter(copies, drawn = null) {
  /** @type {Map<string, number[]>} */
  const groups = new Map();
  copies.forEach((f, i) => { const k = structureOf(f); groups.set(k, [...(groups.get(k) ?? []), i]); });
  const ranked = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
  // A tie between the two largest groups leaves no structure to pool: say so rather than pick one.
  if (!ranked.length || (ranked[1] && ranked[1][1].length === ranked[0][1].length)) {
    return { structure: 'no agreed structure', copies: copies.length, groups: ranked.map(([k, ix]) => ({ copies: ix.map((i) => i + 1), facets: k ? k.split('|') : [] })), facets: [], error: null, matched: 0, scored: 0, off: [] };
  }
  const [key, members] = ranked[0];
  const names = key ? key.split('|') : [];
  const outliers = copies.map((f, i) => ({ f, i })).filter(({ i }) => !members.includes(i)).map(({ f, i }) => {
    const own = structureOf(f).split('|').filter(Boolean);
    return { copy: i + 1, onlyInCopy: own.filter((k) => !names.includes(k)), missing: names.filter((k) => !own.includes(k)) };
  });
  /** @type {PooledFacet[]} */
  const facets = names.map((facet) => {
    const values = members.map((i) => copies[i][facet]);
    const piece = median(values), spread = Math.max(...values) - Math.min(...values), tol = facetTolerance(facet);
    /** @type {PooledFacet['kind']} */
    const kind = PER_LETTER.some((re) => re.test(facet)) ? 'per letter' : spread > tol ? 'varies' : 'system';
    const d = drawn && Number.isFinite(drawn[facet]) ? drawn[facet] : null;
    const off = d === null ? null : d - piece;
    const within = off === null ? null : Math.abs(off) <= Math.max(tol, spread / 2);
    return { facet, kind, piece: / height$/.test(facet) ? r3(piece) : r2(piece), spread: / height$/.test(facet) ? r3(spread) : r2(spread), drawn: d, off: off === null ? null : r2(off), within };
  });
  const scored = facets.filter((f) => f.within !== null);
  const error = scored.length ? r2(scored.reduce((n, f) => n + Math.min(Math.abs(/** @type {number} */ (f.off)) / Math.max(facetTolerance(f.facet), f.spread / 2), 4), 0) / scored.length) : null;
  return {
    structure: `agreed by ${members.length} of ${copies.length}`,
    copies: copies.length,
    ...(outliers.length ? { outliers } : {}),
    ...structureDiffers(names, drawn),
    facets, error, matched: scored.filter((f) => f.within).length, scored: scored.length,
    off: scored.filter((f) => !f.within).map((f) => f.facet),
  };
}

/** The facets only one side has, when the drawing and the pooled piece differ in structure. */
function structureDiffers(/** @type {string[]} */ names, /** @type {Facets | null} */ drawn) {
  if (!drawn) return {};
  const onlyInPiece = names.filter((k) => !Number.isFinite(drawn[k]));
  const onlyInDrawing = Object.keys(drawn).filter((k) => !PER_LINE.has(k) && Number.isFinite(drawn[k]) && !names.includes(k));
  return onlyInPiece.length || onlyInDrawing.length ? { structureDiffers: { onlyInPiece, onlyInDrawing } } : {};
}
