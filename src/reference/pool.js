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
 * A piece's lean, from the lean of every straight stroke its copies read upright (stems as 0).
 * A letter votes only for leans more than half of its own strokes share, within 3 degrees (the
 * spread diagonals.js allows one slanted piece's strokes): an H's or an n's stems, an N's stems
 * beside its diagonal, never the two legs of an A or a V, which lean apart. The slant is then the
 * densest run of votes within 3 degrees, counted by the letters it spans and then by its votes, ties
 * going to the run nearer upright. A run seen in one letter only never sets it, nor one whose
 * median is past 25 degrees, where a Z's diagonal lies: a piece without two such letters gives its
 * slant. Under 2 degrees is upright.
 * @param {{ glyph: string, lean: number }[]} strokes
 * @returns {{ degrees: number, votes: number, letters: number, spread: [number, number] | null, why: string }}
 */
export function pieceSlant(strokes) {
  const near = (/** @type {number} */ a, /** @type {number} */ b) => Math.abs(a - b) <= 3;
  const votes = strokes.filter((s) => {
    const own = strokes.filter((o) => o.glyph === s.glyph);
    return own.filter((o) => near(o.lean, s.lean)).length * 2 > own.length;
  });
  let best = null;
  for (const { lean } of votes) {
    const run = votes.filter((s) => near(s.lean, lean));
    const letters = new Set(run.map((s) => s.glyph)).size;
    const at = median(run.map((s) => s.lean));
    if (Math.abs(at) > 25) continue;
    if (!best || letters > best.letters || (letters === best.letters && (run.length > best.run.length || (run.length === best.run.length && Math.abs(at) < Math.abs(best.at))))) best = { run, letters, at };
  }
  const n = strokes.length;
  if (!best) return { degrees: 0, votes: 0, letters: 0, spread: null, why: `upright: no lean that a letter's own strokes share among ${n} straight strokes, under 25 degrees (give "slant" if the piece leans)` };
  if (best.letters < 2) return { degrees: 0, votes: best.run.length, letters: 1, spread: null, why: `upright: no lean shared by two letters among ${n} straight strokes (give "slant" if the piece leans)` };
  const leans = best.run.map((s) => s.lean), spread = /** @type {[number, number]} */ ([Math.min(...leans), Math.max(...leans)]);
  if (Math.abs(best.at) < 2) return { degrees: 0, votes: leans.length, letters: best.letters, spread, why: `upright: ${leans.length} of ${n} straight strokes, in ${best.letters} letters, stand within 2 degrees` };
  return { degrees: Math.round(best.at * 10) / 10, votes: leans.length, letters: best.letters, spread, why: `read from ${leans.length} of ${n} straight strokes, in ${best.letters} letters, leaning ${spread[0]}° to ${spread[1]}°` };
}

/** The facets a copy has, as one string: copies with the same string share a structure. */
function structureOf(/** @type {Facets} */ f) {
  return Object.keys(f).filter((k) => !PER_LINE.has(k) && Number.isFinite(f[k])).sort().join('|');
}

/** Whether facets are a round's reading (sides and a counter) rather than a stem reading. */
const isRound = (/** @type {Facets} */ f) => Number.isFinite(f['side 1']);
/**
 * A round's facets under a stem reading's names, or the other way: side n is stem n, a round's
 * counter is counter 1. A designer reads an o by its stress, its counter and its proportion, so the
 * reader calling its sides stems is a label, not a design difference (#454).
 * @param {Facets} f @param {boolean} toRound
 */
function renamed(f, toRound) {
  /** @type {Facets} */
  const out = {};
  for (const [k, v] of Object.entries(f)) {
    const side = toRound ? k.match(/^stem (\d+)$/) : k.match(/^side (\d+)$/);
    out[side ? `${toRound ? 'side' : 'stem'} ${side[1]}` : toRound ? (k === 'counter 1' ? 'counter' : k) : (k === 'counter' ? 'counter 1' : k)] = v;
  }
  return out;
}

/**
 * The farthest apart two bars' heights may be and still pair, as a share of the letter's height: a
 * quarter keeps an E's or a B's middle bar (near 0.5) from pairing with its top or bottom one (near
 * 0.9 and 0.1), and a lone top bar from pairing with a lone bottom bar (#454, review). Stemma's own
 * input, not measured from a piece.
 */
const BAR_PAIR_GAP = 0.25;

/**
 * The drawing's bars renumbered to the pooled piece's by height, nearest pair first: bars are
 * numbered from the bottom, so a piece that reads only an o's top bar calls it bar 1, and the
 * drawing's bar 1 (its bottom) would be scored against it (#454, review). A drawn bar with no piece
 * bar within BAR_PAIR_GAP left to pair takes a number past the piece's, so it still shows as a part
 * only the drawing has. The copies are renumbered the same way, each to the copy with the most bars.
 * @param {Facets} drawn @param {string[]} names the pooled facets @param {Facets} pooled their values
 */
function barsByHeight(drawn, names, pooled) {
  const numbers = (/** @type {string[]} */ keys) => [...new Set(keys.map((k) => k.match(/^bar (\d+) /)?.[1]).filter(Boolean).map(Number))];
  const want = numbers(names), have = numbers(Object.keys(drawn));
  if (!want.length || !have.length) return drawn;
  const pairs = want.flatMap((w) => have.map((h) => ({ w, h, gap: Math.abs((pooled[`bar ${w} height`] ?? NaN) - (drawn[`bar ${h} height`] ?? NaN)) })))
    .filter((p) => Number.isFinite(p.gap) && p.gap <= BAR_PAIR_GAP).sort((a, b) => a.gap - b.gap);
  /** @type {Map<number, number>} */
  const to = new Map();
  for (const p of pairs) if (![...to.values()].includes(p.w) && !to.has(p.h)) to.set(p.h, p.w);
  let next = Math.max(...want);
  for (const h of have.sort((a, b) => a - b)) if (!to.has(h)) to.set(h, ++next);
  /** @type {Facets} */
  const out = {};
  for (const [k, v] of Object.entries(drawn)) {
    const m = k.match(/^bar (\d+) (.*)$/);
    out[m ? `bar ${to.get(Number(m[1]))} ${m[2]}` : k] = v;
  }
  return out;
}

/**
 * Pool the copies of one letter and score the drawing against the pool.
 *
 * Every copy's bars are paired by height with the copy that has the most bars, then the copies are
 * grouped by structure and the largest group is pooled. When no group is larger than
 * every other, the copies are put under one reading, and if that
 * still leaves no majority the facets every copy has are pooled instead, if one of them is a system facet (two
 * copies are two readings of one intent: what both show is evidence, and with two a majority cannot
 * exist); the facets only some copies have are disputed and not charged to the drawing (#454).
 * When the drawing reads as a round and the piece as stems, or the other way, both are scored on
 * the facets they share (sides as stems, the counter as counter 1), reported as `reading`, and
 * nothing else is charged. The drawing's bars are paired with the piece's by height.
 * @param {Facets[]} given each copy's facets
 * @param {Facets | null} drawn the drawing's facets, or null to pool only
 */
export function poolLetter(given, drawn = null) {
  // Every copy's bars are renumbered by height to the copy with the most bars before the copies are
  // grouped: bars are numbered from the bottom, so two copies that each read one bar, one at 0.1 and
  // one at 0.9, would otherwise share a structure and pool a bar at 0.5 that neither shows (#454, review).
  const barCount = (/** @type {Facets} */ f) => Object.keys(f).filter((k) => /^bar \d+ height$/.test(k)).length;
  const byHeight = (/** @type {Facets[]} */ cs) => {
    const ref = cs.reduce((a, f) => (barCount(f) > barCount(a) ? f : a), cs[0]);
    return cs.map((f) => (f === ref ? f : barsByHeight(f, Object.keys(ref), ref)));
  };
  let copies = given.length ? byHeight(given) : given;
  /** The copies grouped by structure, largest group first, and whether the first two tie. */
  const rank = (/** @type {Facets[]} */ cs) => {
    /** @type {Map<string, number[]>} */
    const groups = new Map();
    cs.forEach((f, i) => { const k = structureOf(f); groups.set(k, [...(groups.get(k) ?? []), i]); });
    const ranked = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
    return { ranked, tied: !!ranked[1] && ranked[1][1].length === ranked[0][1].length };
  };
  let { ranked, tied } = rank(copies);
  if (tied && copies.some((f) => !isRound(f)) && copies.some(isRound)) {
    // Before tied copies are intersected, a round copy is put under stem names when any copy reads
    // stems (as the drawing is), and the bars are paired by height again under those names (#454, review).
    copies = byHeight(given.map((f) => (isRound(f) ? renamed(f, false) : f)));
    ({ ranked, tied } = rank(copies));
  }
  /** @type {string[]} */
  let names = [];
  /** @type {number[]} */
  let members = [];
  /** @type {string[]} */
  let disputed = [];
  if (tied) {
    const keys = ranked.map(([k]) => (k ? k.split('|') : []));
    names = keys[0].filter((k) => keys.every((ks) => ks.includes(k)));
    disputed = [...new Set(keys.flat())].filter((k) => !names.includes(k)).sort();
    members = copies.map((_, i) => i);
  } else if (ranked.length) {
    names = ranked[0][0] ? ranked[0][0].split('|') : [];
    members = ranked[0][1];
  }
  // A tie leaves nothing to pool when the copies share no system facet: say so rather than pick one.
  if (!ranked.length || (tied && !names.some((k) => !PER_LETTER.some((re) => re.test(k))))) {
    return { structure: 'no agreed structure', copies: copies.length, groups: ranked.map(([k, ix]) => ({ copies: ix.map((i) => i + 1), facets: k ? k.split('|') : [] })), facets: [], error: null, matched: 0, scored: 0, off: [] };
  }
  const outliers = tied ? [] : copies.map((f, i) => ({ f, i })).filter(({ i }) => !members.includes(i)).map(({ f, i }) => {
    const own = structureOf(f).split('|').filter(Boolean);
    return { copy: i + 1, onlyInCopy: own.filter((k) => !names.includes(k)), missing: names.filter((k) => !own.includes(k)) };
  });
  /** @type {Facets} */
  const pooled = Object.fromEntries(names.map((facet) => [facet, median(members.map((i) => copies[i][facet]))]));
  // The drawing under the piece's names: its reading projected onto the piece's when they differ, its bars paired by height.
  const pieceRound = names.includes('side 1');
  const reading = drawn && Object.keys(drawn).length && isRound(drawn) !== pieceRound
    ? { piece: pieceRound ? 'round' : 'stems', drawing: pieceRound ? 'stems' : 'round' } : null;
  const view = drawn ? barsByHeight(reading ? renamed(drawn, pieceRound) : drawn, names, pooled) : null;
  /** @type {PooledFacet[]} */
  const facets = names.map((facet) => {
    const values = members.map((i) => copies[i][facet]);
    const piece = pooled[facet], spread = Math.max(...values) - Math.min(...values), tol = facetTolerance(facet);
    /** @type {PooledFacet['kind']} */
    const kind = PER_LETTER.some((re) => re.test(facet)) ? 'per letter' : spread > tol ? 'varies' : 'system';
    const d = view && Number.isFinite(view[facet]) ? view[facet] : null;
    const off = d === null ? null : d - piece;
    const within = off === null ? null : Math.abs(off) <= Math.max(tol, spread / 2);
    return { facet, kind, piece: / height$/.test(facet) ? r3(piece) : r2(piece), spread: / height$/.test(facet) ? r3(spread) : r2(spread), drawn: d, off: off === null ? null : r2(off), within };
  });
  const scored = facets.filter((f) => f.within !== null);
  const error = scored.length ? r2(scored.reduce((n, f) => n + Math.min(Math.abs(/** @type {number} */ (f.off)) / Math.max(facetTolerance(f.facet), f.spread / 2), 4), 0) / scored.length) : null;
  return {
    structure: tied ? `shared by all ${copies.length} copies; no structure has a majority` : `agreed by ${members.length} of ${copies.length}`,
    copies: copies.length,
    ...(tied ? { groups: ranked.map(([k, ix]) => ({ copies: ix.map((i) => i + 1), facets: k ? k.split('|') : [] })), disputed } : {}),
    ...(outliers.length ? { outliers } : {}),
    ...(reading ? { reading: { ...reading, scoredOn: scored.map((f) => f.facet), note: 'the drawing and the piece read this letter differently, so only the facets both readings name are scored' } } : structureDiffers(names, view, disputed)),
    facets, error, matched: scored.filter((f) => f.within).length, scored: scored.length,
    off: scored.filter((f) => !f.within).map((f) => f.facet),
  };
}

/** The facets only one side has, when the drawing and the pooled piece differ in structure; a facet the copies dispute is not the drawing's to have or lack. */
function structureDiffers(/** @type {string[]} */ names, /** @type {Facets | null} */ drawn, /** @type {string[]} */ disputed) {
  if (!drawn) return {};
  const onlyInPiece = names.filter((k) => !Number.isFinite(drawn[k]));
  const onlyInDrawing = Object.keys(drawn).filter((k) => !PER_LINE.has(k) && Number.isFinite(drawn[k]) && !names.includes(k) && !disputed.includes(k));
  return onlyInPiece.length || onlyInDrawing.length ? { structureDiffers: { onlyInPiece, onlyInDrawing } } : {};
}
