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

/** Two leans share an axis within this many degrees: MIN_LEAN in src/reference/diagonals.js, the reader's line between a wobbling stem and a diagonal. */
const SHARED = 8;

/**
 * One letter's vote for the piece's lean, from the leans of its straight strokes over all of its
 * copies (strokes are grouped by glyph, so a letter votes once however many copies it has), or
 * null when it abstains (#455). A letterer pulls a letter's stems along one axis and the brush adds
 * a few degrees, so a letter votes when (a) all its strokes lean the same side by 2 degrees or more
 * and lie within 8 of each other (an n at 15 and 19), or (b) a strict majority of them lie within
 * 4 degrees of one of them (the same 8-degree band, centred on it), once pairs that lean against
 * each other about it are set aside: one stroke more than 8 degrees on each side, the arms of an M,
 * K or Y. In (b) the candidate with the most strokes in its band wins, ties going to the one nearer
 * upright. The vote is the median of the strokes in (a), or of those in the winning band in (b).
 * The legs of an A or a V have no stem between them, so they never vote, nor does a K read with
 * only its stem and leg: it cannot say which is the axis.
 * @param {number[]} leans @returns {number | null}
 */
function letterVote(leans) {
  if (!leans.length) return null;
  const lo = Math.min(...leans), hi = Math.max(...leans);
  if (hi - lo <= SHARED && (lo >= 2 || hi <= -2)) return median(leans);
  let best = null;
  const at = leans.map((x, i) => ({ x, i }));
  for (const c of leans) {
    // Set aside by stroke, not by value: two strokes at the same lean are two strokes (Fable's PR
    // review: by value, [0, 0, 10, 25] set both 0s aside with the 25 and voted 10).
    const above = at.filter(({ x }) => x > c + SHARED).sort((a, b) => b.x - a.x), below = at.filter(({ x }) => x < c - SHARED).sort((a, b) => a.x - b.x);
    const pairs = Math.min(above.length, below.length);
    const aside = new Set([...above.slice(0, pairs), ...below.slice(0, pairs)].map(({ i }) => i));
    const rest = leans.filter((_, i) => !aside.has(i));
    const band = rest.filter((x) => Math.abs(x - c) <= SHARED / 2);
    if (band.length * 2 <= rest.length) continue;
    if (!best || band.length > best.length || (band.length === best.length && Math.abs(c) < Math.abs(best.c))) best = { c, length: band.length, at: median(band) };
  }
  return best ? best.at : null;
}

/**
 * A piece's lean, from the lean of every straight stroke its copies read upright (stems as 0).
 * Each letter casts at most one vote, the median axis of its strokes (letterVote): an H's or an n's
 * stems, an N's stems beside its diagonal, an M's stems between its arms, never the two legs of an A
 * or a V, which lean apart. The slant is then the densest run of votes within 3 degrees, counted by
 * the letters it spans, ties going to the run nearer upright, and read as the run's median. A run
 * seen in one letter only never sets it, nor one whose median is past 25 degrees, where a Z's
 * diagonal lies: a piece without two such letters gives its slant. Under 2 degrees is upright.
 * @param {{ glyph: string, lean: number }[]} strokes
 * @returns {{ degrees: number, votes: number, letters: number, spread: [number, number] | null, why: string }}
 */
export function pieceSlant(strokes) {
  const near = (/** @type {number} */ a, /** @type {number} */ b) => Math.abs(a - b) <= 3;
  const glyphs = [...new Set(strokes.map((s) => s.glyph))];
  const votes = glyphs.flatMap((glyph) => {
    const own = strokes.filter((s) => s.glyph === glyph).map((s) => s.lean);
    const lean = letterVote(own);
    return lean === null ? [] : [{ glyph, lean, strokes: own.length }];
  });
  let best = null;
  for (const { lean } of votes) {
    const run = votes.filter((s) => near(s.lean, lean));
    const at = median(run.map((s) => s.lean));
    if (Math.abs(at) > 25) continue;
    if (!best || run.length > best.run.length || (run.length === best.run.length && Math.abs(at) < Math.abs(best.at))) best = { run, at };
  }
  const n = strokes.length;
  if (!best) return { degrees: 0, votes: 0, letters: 0, spread: null, why: `upright: no lean that a letter's own strokes share among ${n} straight strokes in ${glyphs.length} letters, under 25 degrees (give "slant" if the piece leans)` };
  const letters = best.run.length, counted = best.run.reduce((k, v) => k + v.strokes, 0);
  if (letters < 2) return { degrees: 0, votes: counted, letters: 1, spread: null, why: `upright: no lean shared by two letters among ${n} straight strokes (give "slant" if the piece leans)` };
  const leans = best.run.map((s) => r2(s.lean)), spread = /** @type {[number, number]} */ ([Math.min(...leans), Math.max(...leans)]);
  if (Math.abs(best.at) < 2) return { degrees: 0, votes: counted, letters, spread, why: `upright: ${letters} letters, ${counted} of ${n} straight strokes, stand within 2 degrees` };
  return { degrees: Math.round(best.at * 10) / 10, votes: counted, letters, spread, why: `read from ${letters} letters, ${counted} of ${n} straight strokes, each letter's axis leaning ${spread[0]}° to ${spread[1]}°` };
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

/** A copy's bars, bottom to top: each bar's number and height. @param {Facets} f */
function barsOf(f) {
  return Object.keys(f).map((k) => k.match(/^bar (\d+) height$/)).filter((m) => m !== null)
    .map((m) => ({ n: Number(/** @type {RegExpMatchArray} */ (m)[1]), h: f[/** @type {RegExpMatchArray} */ (m)[0]] }))
    .filter((b) => Number.isFinite(b.h)).sort((a, b) => a.h - b.h || a.n - b.n);
}

/**
 * Two bar lists, each bottom to top, paired in order: a pair never crosses another, so a lower bar
 * never pairs with a higher one's partner (#454, review round 3: nearest-first pairing crossed bars at
 * 0.45 and 0.60 with bars at 0.54 and 0.68). Of the pairings whose bars are each within BAR_PAIR_GAP,
 * the one with the most pairs to the bars `first` marks wins, then the one with the most pairs, then
 * the one with the least total gap. Returns, for each bar of `b`, the index in `a` it pairs with, or -1.
 * @param {number[]} a heights, bottom to top @param {number[]} b heights, bottom to top
 * @param {boolean[]} [first] the bars of `a` a pair goes to first (the drawing's pooled places)
 * @returns {number[]}
 */
function pairInOrder(a, b, first = []) {
  // best[i][j]: the best pairing of a's first i bars with b's first j, as [pairs to a marked bar, pairs, total gap].
  const best = Array.from({ length: a.length + 1 }, () => Array.from({ length: b.length + 1 }, () => /** @type {[number, number, number]} */ ([0, 0, 0])));
  const better = (/** @type {number[]} */ x, /** @type {number[]} */ y) => x[0] > y[0] || (x[0] === y[0] && (x[1] > y[1] || (x[1] === y[1] && x[2] < y[2])));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      let c = better(best[i][j - 1], best[i - 1][j]) ? best[i][j - 1] : best[i - 1][j];
      const gap = Math.abs(a[i - 1] - b[j - 1]);
      if (gap <= BAR_PAIR_GAP) {
        const p = best[i - 1][j - 1];
        /** @type {[number, number, number]} */
        const m = [p[0] + (first[i - 1] ? 1 : 0), p[1] + 1, p[2] + gap];
        if (better(m, c)) c = m;
      }
      best[i][j] = c;
    }
  }
  const to = b.map(() => -1);
  for (let i = a.length, j = b.length; i > 0 && j > 0;) {
    // Each entry is the very array it was taken from, or a new one where a pair was made.
    if (best[i][j] === best[i - 1][j]) i--;
    else if (best[i][j] === best[i][j - 1]) j--;
    else { to[j - 1] = i - 1; i--; j--; }
  }
  return to;
}

/** A copy's facets with its bars renamed by `to` (old number to new). @param {Facets} f @param {Map<number, number>} to */
function renumbered(f, to) {
  /** @type {Facets} */
  const out = {};
  for (const [k, v] of Object.entries(f)) {
    const m = k.match(/^bar (\d+) (.*)$/);
    out[m && to.has(Number(m[1])) ? `bar ${to.get(Number(m[1]))} ${m[2]}` : k] = v;
  }
  return out;
}

/**
 * Every copy's bars numbered by one ladder of bar places, bottom to top, so a bar is named by where
 * it sits, not by how many bars lie under it in its own copy: bars are numbered from the bottom, so
 * a copy that reads only an o's top bar calls it bar 1, as another copy calls its bottom bar (#454,
 * review). The copies are taken in an order set by their own facets (most bars first, then by their
 * values), never by the order they are given in, so the ladder and the pool do not depend on it
 * (#454, review round 3). The first copy's bars start the ladder; each next copy's bars pair with
 * its places in order (pairInOrder), and a bar that pairs with none adds a place where it sits.
 * @param {Facets[]} copies
 * @returns {{ copies: Facets[], ladder: number[] }}
 */
function onOneLadder(copies) {
  const bars = copies.map(barsOf);
  const key = (/** @type {number} */ i) => JSON.stringify(Object.entries(copies[i]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const order = copies.map((_, i) => i).sort((i, j) => bars[j].length - bars[i].length || (key(i) < key(j) ? -1 : key(i) > key(j) ? 1 : 0));
  /** @typedef {{ h: number }} Place */
  /** @type {Place[]} */
  let ladder = [];
  /** @type {Map<number, Place>[]} */
  const placeOf = copies.map(() => new Map());
  for (const c of order) {
    const own = bars[c], to = pairInOrder(ladder.map((p) => p.h), own.map((b) => b.h));
    /** @type {Place[]} */
    const merged = [];
    let at = 0;
    own.forEach((b, j) => {
      if (to[j] >= 0) {
        while (at <= to[j]) merged.push(ladder[at++]);
        placeOf[c].set(b.n, ladder[to[j]]);
        return;
      }
      // A new place: after the places below it, before the next paired place and any place above it.
      const next = to.slice(j + 1).find((t) => t >= 0) ?? ladder.length;
      while (at < next && ladder[at].h <= b.h) merged.push(ladder[at++]);
      const place = { h: b.h };
      merged.push(place);
      placeOf[c].set(b.n, place);
    });
    while (at < ladder.length) merged.push(ladder[at++]);
    ladder = merged;
  }
  const number = new Map(ladder.map((p, i) => [p, i + 1]));
  return { copies: copies.map((f, c) => renumbered(f, new Map([...placeOf[c]].map(([n, p]) => [n, /** @type {number} */ (number.get(p))])))), ladder: ladder.map((p) => p.h) };
}

/**
 * The drawing's bars renumbered to the copies' ladder, paired in order by height (pairInOrder): a
 * place the piece pools is at its pooled height, any other place (one only some copies show) at the
 * height of the copy that set it, so a drawn bar where the copies dispute one is that disputed bar.
 * A drawn bar pairs with a pooled place first: a place an outvoted or disputed copy set never takes
 * it from a pooled bar it is within BAR_PAIR_GAP of (#454, review round 4). A drawn bar with no
 * place within BAR_PAIR_GAP takes a number past every place, each its own, so it still shows as a
 * part only the drawing has.
 * @param {Facets} drawn @param {number[]} ladder each place's height, bottom to top @param {Facets} pooled
 */
function barsByHeight(drawn, ladder, pooled) {
  const have = barsOf(drawn);
  if (!have.length) return drawn;
  const to = pairInOrder(ladder.map((h, i) => pooled[`bar ${i + 1} height`] ?? h), have.map((b) => b.h), ladder.map((_, i) => `bar ${i + 1} height` in pooled));
  let next = ladder.length;
  return renumbered(drawn, new Map(have.map((b, j) => [b.n, to[j] >= 0 ? to[j] + 1 : ++next])));
}

/**
 * Pool the copies of one letter and score the drawing against the pool.
 *
 * Every copy's bars are numbered by one ladder of bar places (onOneLadder), then the copies are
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
  // Every copy's bars are numbered by one ladder of places before the copies are grouped: bars are
  // numbered from the bottom, so two copies that each read one bar, one at 0.1 and one at 0.9, would
  // otherwise share a structure and pool a bar at 0.5 that neither shows (#454, review).
  let { copies, ladder } = onOneLadder(given);
  /** The copies grouped by structure, largest group first, and whether the first two tie. */
  const rank = (/** @type {Facets[]} */ cs) => {
    /** @type {Map<string, number[]>} */
    const groups = new Map();
    cs.forEach((f, i) => { const k = structureOf(f); groups.set(k, [...(groups.get(k) ?? []), i]); });
    const ranked = [...groups.entries()].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return { ranked, tied: !!ranked[1] && ranked[1][1].length === ranked[0][1].length };
  };
  let { ranked, tied } = rank(copies);
  if (tied && copies.some((f) => !isRound(f)) && copies.some(isRound)) {
    // Before tied copies are intersected, a round copy is put under stem names when any copy reads
    // stems (as the drawing is), and the bars are paired by height again under those names (#454, review).
    ({ copies, ladder } = onOneLadder(given.map((f) => (isRound(f) ? renamed(f, false) : f))));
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
  const view = drawn ? barsByHeight(reading ? renamed(drawn, pieceRound) : drawn, ladder, pooled) : null;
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
