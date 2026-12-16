// system fit (docs/design/lettering-seeds.md, "Score and fit"): propose system spec values that
// draw the letters closest to a lettering piece, judged on letters the fit did not see. It never
// applies them: it answers with the `system set` line to run.
//
// Each copy of each letter is read in the piece's pen and pooled (src/reference/pool.js). A
// candidate spec is drawn in a scratch copy of the font, never the live one: the setSystem step and
// each letter's stored skeleton run through runStepsOnFont, which returns a new font, and the drawn
// letters are measured in the system's stem. The error is the mean miss over the pooled system
// facets, each miss in units of the larger of the tolerance and half the copies' spread, so a
// difference the piece shows between its own copies costs nothing. Widths, bar heights and diagonal
// travel are the letters' own and do not count.
//
// The descent runs from the spec and from the pooled facets of the letters it fits (never a held-out
// letter's), keeps the better, and moves one value at a time by a quarter stem, halving the step when neither way helps,
// until it is under 0.05 stem, then walks out across any plateau and descends again from there, inside optical bounds. Each letter is held out in turn (leave one
// letter out): the values fitted on the others are judged on it, so a fit that only bends the
// spec to the letters it saw shows as no better on the held-out ones. stem is the unit the piece is
// read in, so it is not fitted.

import { registry } from '../kernel/index.js';
import { runStepsOnFont } from '../core/compose.js';
import { masterById, masterOfTarget, resolveTarget } from '../core/model.js';
import { measureFont } from '../draw/measure.js';
import { outlineLetter, letterFacets, poolLetter, median, facetTolerance, pieceSlant } from '../reference/index.js';
import { drawSteps } from './editTools.js';

/** The values a fit moves, with their optical bounds in stems. */
const BOUNDS = /** @type {Record<string, [number, number]>} */ ({ thin: [0.2, 1.5], roundStem: [0.8, 1.5], diag: [0.6, 1.4], counter: [0.5, 6], spur: [0, 2] });
/** Where a value starts when the piece pools a facet for it, in pens: the median over every letter that has one. */
const SEEDS = /** @type {Record<string, RegExp>} */ ({ thin: /^bar \d+ thickness$/, diag: /^diagonal \d+ width$/, roundStem: /^side \d+$/ });
/** A held-out letter is better or worse only by more than this, in tolerances. */
const NOISE = 0.1;
const STOP = 0.05, FIRST_STEP = 0.25, MAX_ROUNDS = 40;

/**
 * @typedef {{ image: string, letters: Record<string, number[][]>, pen?: number, slant?: number, invert?: boolean }} Piece
 *   a lettering piece: its image as the chat names it, each letter's copies as pixel boxes [x0, y0, x1, y1], its pen in pixels if known, and its slant in degrees (right lean positive; 0 reads it as it stands) if known
 */

/** A piece as score and fit take it, checked: JSON text or an object. @param {Piece | string | undefined} given @param {string} action @returns {Piece} */
export function pieceOf(given, action) {
  const example = 'such as --piece \'{"image":"sha256:…","letters":{"E":[[10,5,70,95],[90,5,150,95]]}}\'';
  let p = given;
  if (typeof p === 'string') {
    try { p = JSON.parse(p); } catch (err) { throw new Error(`system ${action}: --piece is not JSON (${/** @type {Error} */ (err).message}); ${example}`); }
  }
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error(`system ${action}: give --piece with the image and each letter's copies, ${example}`);
  const piece = /** @type {Piece} */ (p);
  if (typeof piece.image !== 'string') throw new Error(`system ${action}: the piece needs its image, as the chat names it ("image": "sha256:…"); ${example}`);
  if (!piece.letters || typeof piece.letters !== 'object' || !Object.keys(piece.letters).length) throw new Error(`system ${action}: the piece needs letters, each a list of pixel boxes [x0, y0, x1, y1]; ${example}`);
  for (const [g, boxes] of Object.entries(piece.letters)) {
    if (!Array.isArray(boxes) || !boxes.length || !boxes.every((b) => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite))) throw new Error(`system ${action}: letter ${g} needs a list of boxes [x0, y0, x1, y1] in pixels, one per copy; ${example}`);
  }
  if (piece.slant !== undefined && !(typeof piece.slant === 'number' && Math.abs(piece.slant) < 45)) throw new Error(`system ${action}: slant is the piece's lean in degrees, right lean positive and under 45, such as "slant": 12; 0 reads it as upright`);
  if (piece.pen !== undefined && !(typeof piece.pen === 'number' && piece.pen > 0)) throw new Error(`system ${action}: pen is the piece's pen in pixels, a number above 0, such as "pen": 7`);
  return piece;
}

/**
 * The piece's pen, given or pooled as the median of each copy's own, and a reader of its letters.
 * @param {any} shared @param {Piece} piece @param {string | undefined} master
 */
export async function piecePen(shared, piece, master) {
  const base = (/** @type {any} */ input) => shared.tools.reference({ action: 'letter', ...(master ? { master } : {}), ...(piece.invert !== undefined ? { invert: piece.invert } : {}), image: piece.image, ...input });
  const regions = Object.entries(piece.letters);
  const count = regions.reduce((n, [, b]) => n + b.length, 0);
  // The piece's lean first: the letters are read upright, so a slanted piece is sheared back before
  // its pen and its facets are read (#427), and so is the drawing's guide when a copy is scored.
  let slant = piece.slant ?? null;
  let slantFrom = slant !== null ? 'given' : '';
  if (slant === null) {
    /** @type {{ glyph: string, lean: number }[]} */
    const strokes = [];
    for (const [glyph, boxes] of regions) for (const region of boxes) for (const lean of (await base({ region })).leans ?? []) strokes.push({ glyph, lean });
    const found = pieceSlant(strokes);
    slant = found.degrees;
    slantFrom = found.why;
  }
  const read = (/** @type {any} */ input) => base(slant ? (input.against ? { ...input, against: { ...input.against, slant } } : { ...input, slant }) : input);
  let pen = piece.pen ?? null;
  const from = pen ? 'given' : `pooled over ${count} copies`;
  if (!pen) {
    const pens = [];
    for (const [, boxes] of regions) for (const region of boxes) { const m = await read({ region }); if (m.pen?.pixels) pens.push(m.pen.pixels); }
    if (!pens.length) throw new Error('system: no copy gave a pen; give the piece\'s pen in pixels, such as "pen": 7');
    // Each copy's pen is a whole pixel; the mean of the middle half of them lands between pixels,
    // where the true pen of a 6.5 px piece is, and a misread copy at either end does not move it.
    pens.sort((a, b) => a - b);
    const q = Math.floor(pens.length / 4), mid = pens.slice(q, pens.length - q);
    pen = Math.round((mid.reduce((a, b) => a + b, 0) / mid.length) * 100) / 100;
  }
  return { pen, from, read, slant: { degrees: slant, from: slantFrom } };
}

/**
 * The piece's pen and each letter's copies read in it, as facets.
 * @param {any} shared @param {Piece} piece @param {string | undefined} master
 */
async function readPiece(shared, piece, master) {
  const { pen, from, read, slant } = await piecePen(shared, piece, master);
  /** @type {Record<string, Record<string, number>[]>} */
  const copies = {};
  for (const [glyph, boxes] of Object.entries(piece.letters)) {
    copies[glyph] = [];
    for (const region of boxes) copies[glyph].push((await read({ region, pen })).facets);
  }
  return { pen, from, read, copies, slant };
}

/**
 * Propose spec values for one case and master from a piece. Changes nothing.
 * @param {any} shared @param {{ piece?: Piece | string, master?: string, kase?: string }} opts
 */
export async function fitSystem(shared, { piece: given, master, kase = 'upper' }) {
  const { s } = shared;
  if (kase !== 'upper' && kase !== 'lower') throw new Error(`system fit: fit one case at a time, --case upper or --case lower; got ${kase}`);
  const piece = pieceOf(given, 'fit');
  const mid = master ? resolveTarget(s.font, master) : masterOfTarget(s.master);
  const m = mid ? masterById(s.font, mid) : null;
  if (!m) throw new Error(`system fit: no master ${master}. Masters: ${s.font.masters.map((/** @type {any} */ x) => x.name).join(', ')}`);
  /** @type {{ glyph: string, reason: string }[]} */
  const skipped = [];
  const letters = Object.keys(piece.letters).filter((g) => {
    const rec = s.font.glyphs[g]?.skeleton;
    if (!rec?.skeleton) { skipped.push({ glyph: g, reason: s.font.glyphs[g] ? 'no stored skeleton; draw it with draw --skeleton' : 'not drawn yet' }); return false; }
    if (rec.skeleton.case !== kase) { skipped.push({ glyph: g, reason: `its skeleton is ${rec.skeleton.case}case; fit one case at a time with --case` }); return false; }
    return true;
  });
  if (!letters.length) throw new Error(`system fit: none of the piece's letters is drawn from a ${kase}case skeleton (${skipped.map((x) => `${x.glyph}: ${x.reason}`).join('; ')})`);
  const { pen, from, copies, slant } = await readPiece(shared, { ...piece, letters: Object.fromEntries(letters.map((g) => [g, piece.letters[g]])) }, m.name);
  const measured = /** @type {any} */ (measureFont(s.font, m.id))[kase];
  const stem = measured.stem;
  const cap = m.metrics?.capHeight ?? 700;

  /** @type {Map<string, Record<string, number> | null>} */
  const memo = new Map();
  /** The letter's facets drawn with these values, in a scratch font; null when it cannot be drawn. */
  const drawn = (/** @type {string} */ glyph, /** @type {Record<string, number>} */ values) => {
    const key = `${glyph}|${JSON.stringify(values)}`;
    if (!memo.has(key)) {
      let f = null;
      try { f = letterFacets(outlineLetter(pathsWith(glyph, values), cap, stem)); } catch { f = null; } // a value that breaks the drawing scores as unusable, not as an error
      memo.set(key, f);
    }
    return memo.get(key) ?? null;
  };
  /** The letter drawn with these values in a copy of the font: its paths in this master. */
  const pathsWith = (/** @type {string} */ glyph, /** @type {Record<string, number>} */ values) => {
    const withSpec = runStepsOnFont(registry, s.font, m.id, [{ op: 'setSystem', args: { case: kase, master: m.id, values } }]).font;
    const rec = s.font.glyphs[glyph].skeleton;
    const steps = drawSteps(withSpec, glyph, rec.skeleton, { master: m.id, held: rec.values }).steps;
    return runStepsOnFont(registry, withSpec, m.id, steps, { defaultGlyph: glyph }).font.glyphs[glyph].layers[m.id].paths;
  };
  /** One letter's error with these values: the mean miss over its system facets, and how many. */
  const errorOf = (/** @type {string} */ glyph, /** @type {Record<string, number>} */ values) => {
    const d = drawn(glyph, values);
    // A drawing the values break costs the most a miss can on every facet the piece pools for the
    // letter, so breaking a letter is never cheaper than drawing it badly (#454: at one facet, a fit
    // on Create's A H I R drew no R at counter 59 and took that as better).
    if (!d) return { error: 4, n: Math.max(1, poolLetter(copies[glyph]).facets.filter((f) => f.kind !== 'per letter').length) };
    const pooled = poolLetter(copies[glyph], d);
    const counted = pooled.facets.filter((f) => f.kind !== 'per letter' && f.off !== null);
    // A facet only one side has costs the most a miss can, so a candidate that loses a bar is worse, not better.
    const differs = /** @type {{ structureDiffers?: { onlyInPiece: string[], onlyInDrawing: string[] } }} */ (pooled).structureDiffers;
    const lost = differs ? differs.onlyInPiece.length + differs.onlyInDrawing.length : 0;
    if (!counted.length && !lost) return { error: 4, n: 1 };
    const sum = counted.reduce((n, f) => n + Math.min(Math.abs(/** @type {number} */ (f.off)) / Math.max(facetTolerance(f.facet), f.spread / 2), 4), 0) + 4 * lost;
    return { error: sum / (counted.length + lost), n: counted.length + lost };
  };
  const total = (/** @type {string[]} */ set, /** @type {Record<string, number>} */ values) => {
    let sum = 0, n = 0;
    for (const g of set) { const e = errorOf(g, values); sum += e.error * e.n; n += e.n; }
    return n ? sum / n : 0;
  };

  // The spec as it stands, which every before is measured with; a descent may also start from the piece's pooled facets.
  /** @type {Record<string, number>} */
  const current = {};
  for (const k of Object.keys(BOUNDS)) current[k] = Math.round(measured[k] ?? (k === 'counter' ? stem * 1.8 : k === 'spur' ? 0 : stem));
  const start = current;
  /** Where a descent over these letters starts: the spec, or a pooled facet of these letters only, so a held-out letter never seeds the values it is judged on. */
  const seedsFrom = (/** @type {string[]} */ set) => {
    const v = { ...current };
    /** @type {string[]} */
    const from = [];
    for (const [k, re] of Object.entries(SEEDS)) {
      const vals = set.filter((g) => answers[k]?.includes(g) ?? true).flatMap((g) => copies[g].flatMap((f) => Object.entries(f).filter(([name]) => re.test(name)).map(([, x]) => x)));
      if (vals.length) { v[k] = clamp(k, Math.round(median(vals) * stem)); from.push(k); }
    }
    return { v, from };
  };
  // Which letters answer to which value: a value no letter answers to is not fitted.
  /** @type {Record<string, string[]>} */
  const answers = {};
  for (const k of Object.keys(BOUNDS)) {
    const moved = { ...start, [k]: clamp(k, start[k] + Math.round(FIRST_STEP * stem)) === start[k] ? clamp(k, start[k] - Math.round(FIRST_STEP * stem)) : clamp(k, start[k] + Math.round(FIRST_STEP * stem)) };
    answers[k] = letters.filter((g) => JSON.stringify(drawn(g, start)) !== JSON.stringify(drawn(g, moved)));
  }
  const keys = Object.keys(BOUNDS).filter((k) => answers[k].length);
  if (!keys.length) throw new Error(`system fit: no fittable value (${Object.keys(BOUNDS).join(', ')}) changes how ${letters.join(', ')} ${letters.length > 1 ? 'are' : 'is'} drawn; their skeletons use none of them`);

  function clamp(/** @type {string} */ k, /** @type {number} */ v) { const [lo, hi] = BOUNDS[k]; return Math.min(Math.round(hi * stem), Math.max(Math.round(lo * stem), v)); }
  /**
   * Coordinate descent on a set of letters over the values they answer to, from the spec and from
   * the set's own seeds, keeping the better; a value none of them answers to stays as the spec has it.
   */
  const descend = (/** @type {string[]} */ set) => {
    const own = keys.filter((k) => answers[k].some((g) => set.includes(g)));
    const seeds = seedsFrom(set).v;
    const runs = [current, ...(own.some((k) => seeds[k] !== current[k]) ? [{ ...current, ...Object.fromEntries(own.map((k) => [k, seeds[k]])) }] : [])].map((from) => descendFrom(set, own, from));
    return runs.sort((p, q) => p.error - q.error)[0];
  };
  /**
   * The descent from one start, then out of where it settles across any plateau: each value and
   * direction whose first step costs about what standing still does (within NOISE) is walked to its
   * bound, and the descent runs again from the lowest value each walk passed; the lowest result wins.
   * Every flat value and direction is tried, not the first, so which value crosses a structure
   * threshold first does not decide the fit (issue #381, review). Walks start only from where a
   * descent settles, and a descent that started from a walk does not walk again.
   */
  const descendFrom = (/** @type {string[]} */ set, /** @type {string[]} */ own, /** @type {Record<string, number>} */ from) => {
    const settled = settle(set, own, from);
    /** @type {{ values: Record<string, number>, error: number }[]} */
    const results = [settled];
    for (const k of own) {
      for (const dir of [1, -1]) {
        const landing = walk(set, settled.values, k, dir, settled.error);
        if (landing) results.push(settle(set, own, landing));
      }
    }
    return results.sort((p, q) => p.error - q.error)[0];
  };
  /** Coordinate descent: a quarter stem first, halving when neither way helps, to under STOP. */
  const settle = (/** @type {string[]} */ set, /** @type {string[]} */ own, /** @type {Record<string, number>} */ from) => {
    const v = { ...from };
    let best = total(set, v);
    /** @type {Record<string, number>} */
    const step = Object.fromEntries(own.map((k) => [k, FIRST_STEP * stem]));
    for (let round = 0; round < MAX_ROUNDS && own.some((k) => step[k] >= STOP * stem); round++) {
      for (const k of own) {
        if (step[k] < STOP * stem) continue;
        let moved = false;
        for (const dir of [1, -1]) {
          const cand = { ...v, [k]: clamp(k, Math.round(v[k] + dir * step[k])) };
          if (cand[k] === v[k]) continue;
          const e = total(set, cand);
          if (e < best - 1e-9) { Object.assign(v, cand); best = e; moved = true; break; }
        }
        if (!moved) step[k] /= 2;
      }
    }
    return { values: v, error: best };
  };
  /**
   * Across a plateau in one direction. Halving only searches nearer, where nothing changes either (a D
   * that reads as a round when drawn and as stems in the piece shares no facet until roundStem crosses
   * the reader's round threshold, issue #381). When the first step costs within NOISE of standing
   * still, stride on, doubling, to the bound and return the lowest value passed if it is lower than
   * where the walk began; a ripple on the way does not end it. A rise at the first step is a real
   * slope, not a plateau: null.
   */
  const walk = (/** @type {string[]} */ set, /** @type {Record<string, number>} */ v, /** @type {string} */ k, /** @type {number} */ dir, /** @type {number} */ base) => {
    const first = { ...v, [k]: clamp(k, Math.round(v[k] + dir * FIRST_STEP * stem)) };
    if (first[k] === v[k] || total(set, first) > base + NOISE) return null;
    let low = null, lowError = base;
    for (let stride = 2 * FIRST_STEP * stem; ; stride *= 2) {
      const cand = { ...v, [k]: clamp(k, Math.round(v[k] + dir * stride)) };
      const e = total(set, cand);
      if (e < lowError - 1e-9) { low = cand; lowError = e; }
      if (cand[k] === clamp(k, dir * Infinity)) return low;
    }
  };

  // Each letter held out in turn: fitted on the others, judged on it.
  /** @type {Record<string, { before: number, after: number }>} */
  const heldOut = {};
  if (letters.length > 1) {
    for (const g of letters) {
      const fit = descend(letters.filter((x) => x !== g));
      heldOut[g] = { before: r2(errorOf(g, current).error), after: r2(errorOf(g, fit.values).error) };
    }
  }
  const all = descend(letters);
  const before = r2(total(letters, current)), after = r2(all.error);
  const h = Object.values(heldOut);
  const hb = h.length ? r2(h.reduce((n, x) => n + x.before, 0) / h.length) : null, ha = h.length ? r2(h.reduce((n, x) => n + x.after, 0) / h.length) : null;
  const verdict = hb === null || ha === null ? 'not judged: one letter has nothing to hold out; give the piece at least two drawn letters'
    : ha <= hb - NOISE ? `better on letters it did not see: held-out error ${hb} → ${ha} (in tolerances)`
      : ha >= hb + NOISE ? `worse on letters it did not see: held-out error ${hb} → ${ha}; the values bend to the letters fitted, so keep the spec`
        : `no better than the noise on letters it did not see: held-out error ${hb} → ${ha}`;

  const seeded = seedsFrom(letters).from;
  /** @type {Record<string, any>} */
  const report = {};
  for (const k of keys) {
    const [lo, hi] = BOUNDS[k];
    const to = all.values[k];
    const judged = letters.length < 2 ? 'not judged: nothing held out'
      : answers[k].length < 2 ? `not judged: only ${answers[k][0]} answers to it, so no held-out letter tests a value fitted without it`
        : 'judged';
    report[k] = { from: current[k], to, ...(seeded.includes(k) ? { seededFrom: 'the piece\'s pooled facet' } : {}), answeredBy: answers[k], judged,
      ...(to === Math.round(lo * stem) || to === Math.round(hi * stem) ? { atBound: `${to === Math.round(lo * stem) ? 'lowest' : 'highest'} the fit tries (${to === Math.round(lo * stem) ? lo : hi} stem); set it yourself with system set to go past it` } : {}) };
  }
  const changed = after < before ? keys.filter((k) => Math.abs(all.values[k] - current[k]) >= STOP * stem) : [];
  const better = hb !== null && ha !== null && ha <= hb - NOISE;
  const unjudged = changed.filter((k) => report[k].judged !== 'judged');
  const line = changed.length ? `system set ${changed.map((k) => `${k}=${all.values[k]}`).join(' ')} --case ${kase} --master ${m.name} -- fit to ${letters.join(' ')} of the piece` : null;

  // The letters whose drawing, at the values proposed, has facets the piece does not (or the other way):
  // no spec value reaches those, so the error they leave says the skeleton, not the spec, is off.
  /** @type {Record<string, { onlyInPiece: string[], onlyInDrawing: string[] }>} */
  const differs = {};
  // The letters read as a round on one side and as stems on the other, scored on what both readings name (#454).
  /** @type {Record<string, string>} */
  const readings = {};
  for (const g of letters) {
    const d = drawn(g, all.values);
    const pooled = d ? /** @type {any} */ (poolLetter(copies[g], d)) : null;
    if (pooled?.structureDiffers) differs[g] = pooled.structureDiffers;
    if (pooled?.reading) readings[g] = `the piece reads ${pooled.reading.piece}, the drawing ${pooled.reading.drawing}; scored on ${pooled.reading.scoredOn.join(', ')}`;
  }

  // Ink overlap of every copy, drawn as now and as proposed: a guide beside the error, never the aim.
  const overlap = async (/** @type {Record<string, number>} */ values) => {
    const vals = [];
    for (const g of letters) {
      if (!drawn(g, values)) continue; // a letter these values cannot draw has no ink to overlap
      const paths = pathsWith(g, values);
      for (const region of piece.letters[g]) { const o = await shared.overlapOnPiece(piece.image, region, paths, piece.invert ?? null, slant.degrees); if (o != null) vals.push(o); }
    }
    return vals.length ? Math.round(median(vals) * 1000) / 1000 : null;
  };
  return {
    action: 'fit', master: m.name, case: kase, pen: { pixels: pen, from }, slant, letters, ...(skipped.length ? { skipped } : {}),
    values: report, error: { before, after, note: 'mean miss over the system facets of every letter, in tolerances (under 1 is within)' },
    heldOut: { letters: heldOut, before: hb, after: ha }, verdict,
    overlap: { before: await overlap(current), after: await overlap(all.values), note: 'median ink overlap over every copy, a guide only' },
    line, ...(line ? { then: `system redraw --case ${kase}`, ...cautionOf(better, unjudged, after, differs) } : { note: noLineNote(after, differs) }),
    ...(Object.keys(differs).length ? { structureDiffers: differs } : {}),
    ...(Object.keys(readings).length ? { readings } : {}),
    unfitted: 'stem: it is the unit the piece is read in; widths, bar heights and diagonal travel: each letter\'s own',
    changed: 'nothing; run the line to set the values, then redraw',
  };
}

const r2 = (/** @type {number} */ v) => Math.round(v * 100) / 100;
/** Over this mean miss, in tolerances, the letters do not fit: a fit that moved nothing is stuck (issue #381). */
const FITS = 1;

/** The parts the drawing or the piece has alone, per letter, each named once ("bar 1", not its five facets). @param {Record<string, { onlyInPiece: string[], onlyInDrawing: string[] }>} differs */
function structureWords(differs) {
  const parts = (/** @type {string[]} */ names) => [...new Set(names.map((n) => n.match(/^[a-z]+ \d+/)?.[0] ?? n))].join(', ');
  return Object.entries(differs).map(([g, d]) => `${g} has ${[d.onlyInDrawing.length ? `${parts(d.onlyInDrawing)} only in the drawing` : '', d.onlyInPiece.length ? `${parts(d.onlyInPiece)} only in the piece` : ''].filter(Boolean).join(' and ')}`).join('; ');
}

/**
 * What a fit that offers no line says. "Already fits" only when the letters are within their
 * tolerances and agree in structure with the piece; a structure difference is named either way, since
 * no spec value changes it and a mean over many letters can hide one.
 * @param {number} after @param {Record<string, { onlyInPiece: string[], onlyInDrawing: string[] }>} differs
 */
function noLineNote(after, differs) {
  const structure = Object.keys(differs).length ? `the drawing and the piece differ in structure (${structureWords(differs)}), which no spec value changes; check those skeletons against the piece` : '';
  if (after <= FITS) return structure ? `the values fit as well as the fit can tell, but ${structure}` : 'the spec already fits as well as the fit can tell';
  return `no value the fit tries draws the letters closer to the piece, yet they still miss it by ${after} tolerances, so the spec does not fit${structure ? `: ${structure}` : '; check the piece\'s letter boxes and pen, and the skeletons'}`;
}

/**
 * The caution beside a line, if any: held-out letters that do not confirm it, values none of them
 * tests, and letters still far off or differing in structure at the values proposed.
 * @param {boolean} better @param {string[]} unjudged @param {number} after
 * @param {Record<string, { onlyInPiece: string[], onlyInDrawing: string[] }>} differs
 * @returns {{ caution?: string }}
 */
function cautionOf(better, unjudged, after, differs) {
  const parts = [
    !better ? 'the held-out letters do not confirm it; weigh it before running the line' : unjudged.length ? `no held-out letter tests ${unjudged.join(', ')}; the verdict speaks only for the rest` : '',
    after > FITS ? `the letters still miss the piece by ${after} tolerances at these values` : '',
    Object.keys(differs).length ? `the drawing and the piece differ in structure (${structureWords(differs)}), which no spec value changes` : '',
  ].filter(Boolean);
  return parts.length ? { caution: parts.join('; ') } : {};
}
