// The session's system tool: the system spec draw builds letters from, made live
// (docs/design/glyph-creation.md, "The system command").
//
//   system show [--case upper]                     the spec per master, with where each value comes from
//   system set stem=118 counter=161 --case upper   the same setSystem step as edit [{"op":"setSystem",...}]
//   system redraw [glyphs]                         draw every glyph with a stored skeleton again, from the
//                                                  spec as it is now, as one undo step
//   system score --piece '{"image":"sha256:…","letters":{"E":[[x0,y0,x1,y1],…]}}' [--master Bold]
//                                                  pool every copy of each letter in a piece and score the
//                                                  drawing against the pool, facet by facet; changes nothing
//
// set is a thin spelling of the setSystem op; redraw makes the steps draw makes (drawSteps) from each
// glyph's stored skeleton and the values it was drawn with, the spec's values taking their place, and
// runs them all through edit as one step. A glyph whose outline was edited since it was drawn is
// skipped and named, unless the command names it; one with live treatments is always skipped. redraw has
// no --propose: a proposal accepted later would redraw over a hand edit made meanwhile. CLI and API only
// until a keyed run (rule X10).

import { registry } from '../kernel/index.js';
import { decide } from '../core/policy.js';
import { settingsOf } from '../core/model.js';
import { measureFont } from '../draw/measure.js';
import { editedSinceDrawn } from '../core/skeleton.js';
import { drawSteps } from './editTools.js';
import { poolLetter, median } from '../reference/index.js';

const CASES = ['upper', 'lower'];
/** The options system takes, so a misspelt one is refused rather than ignored. */
const OPTIONS = ['case', 'master', 'values', 'curve', 'terminal', 'glyphs', 'why', 'propose', 'plan', 'piece'];

/** Which glyph each measured value is read from, by measureFont's `from` key. */
const MEASURED_ON = /** @type {Record<string, string>} */ ({
  stem: 'stem', sbStraight: 'stem', roundStem: 'round', thin: 'round', os: 'round', sbRound: 'round', diag: 'diagonal', sbDiagonal: 'diagonal',
});

/** Values draw does not measure: what a skeleton uses when the spec leaves them open (src/draw/index.js). */
const DEFAULTS = /** @type {Record<string, string>} */ ({ spur: 'default: 0', counter: 'default: 1.8 stems' });
/** @type {Record<string, (c: any) => number>} */
const DEFAULT_VALUES = { spur: () => 0, counter: (c) => c.stem * 1.8 };

/** The value names setSystem takes, read from its schema so the two never differ. @returns {string[]} */
function valueNames() {
  return Object.keys(/** @type {any} */ (registry.describe('setSystem')).args.properties.values.properties);
}

/**
 * Where one value of one case in one master comes from.
 * @param {any} meas measureFont's result
 * @param {string} kase
 * @param {string} key
 * @returns {string}
 */
function sourceOf(meas, kase, key) {
  if (meas.from[`${kase} ${key}`] === 'system spec') return 'system spec';
  if (DEFAULTS[key]) return DEFAULTS[key];
  const assumed = meas.assumed.find((/** @type {string} */ a) => a.startsWith(`${kase} ${key} `) || a.startsWith(`${kase} ${key}:`) || a.startsWith(kase === 'upper' ? 'capitals:' : 'lowercase:'));
  if (assumed) return `assumed: ${assumed}`;
  const on = MEASURED_ON[key] && meas.from[`${kase} ${MEASURED_ON[key]}`];
  return on ? `measured on ${on}` : 'measured';
}

/**
 * Parse set's words: name=value pairs, a number or null; curve and terminal go to the op's own fields.
 * @param {string[]} pairs
 * @returns {{ values: Record<string, number | null>, curve?: number | null, terminal?: string | null }}
 */
export function parseSystemValues(pairs) {
  const names = valueNames();
  /** @type {Record<string, number | null>} */
  const values = {};
  /** @type {{ values: Record<string, number | null>, curve?: number | null, terminal?: string | null }} */
  const out = { values };
  for (const pair of pairs) {
    const m = /^(\w+)=(.+)$/.exec(pair);
    if (!m) throw new Error(`system set: "${pair}" is not name=value. Example: system set stem=118 counter=161 --case upper`);
    const [, k, raw] = m;
    if (k === 'terminal') { out.terminal = raw === 'null' ? null : raw; continue; }
    const v = raw === 'null' ? null : /^-?\d+(\.\d+)?$/.test(raw) ? Number(raw) : NaN;
    if (v !== null && !Number.isFinite(v)) throw new Error(`system set: ${k}=${raw} is not a number; give a plain decimal number in font units (118 or 0.6), or null to clear it`);
    if (k === 'curve') { out.curve = v; continue; }
    if (!names.includes(k)) throw new Error(`system set: no value ${k}. Values: ${names.join(', ')}, curve and terminal`);
    values[k] = v;
  }
  return out;
}

/**
 * @typedef {{ image: string, letters: Record<string, number[][]>, pen?: number, invert?: boolean }} Piece
 *   a lettering piece for system score: its image, each letter's copies as pixel boxes, and its pen in pixels if known
 */

/** @param {any} shared */
export function systemTools(shared) {
  const { s } = shared;
  return {
    /**
     * The system spec: show it, set values in it, redraw the glyphs drawn from it, or score the
     * drawing against a piece's letters (score answers with a promise).
     * @param {'show' | 'set' | 'redraw' | 'score'} [action]
     * @param {{ case?: string, master?: string, values?: Record<string, number | null>, curve?: number | null, terminal?: string | null, glyphs?: string[] | string, why?: string, propose?: boolean, plan?: boolean, piece?: Piece | string }} [options]
     */
    system(action = 'show', options = {}) {
      options ??= {};
      if (typeof options !== 'object' || Array.isArray(options)) throw new Error('system: options is an object, such as { case: "upper" }');
      const unknown = Object.keys(options).filter((k) => !OPTIONS.includes(k));
      if (unknown.length) throw new Error(`system: no option ${unknown.join(', ')}. Options: ${OPTIONS.join(', ')}`);
      const { case: kase, master, values, curve, terminal, why, propose = false, plan = false } = options;
      const glyphs = typeof options.glyphs === 'string' ? options.glyphs.split(/[\s,]+/).filter(Boolean) : options.glyphs ?? [];
      if (!Array.isArray(glyphs) || !glyphs.every((g) => typeof g === 'string')) throw new Error('system: glyphs is a list of glyph names, such as ["H", "O"], or one string "H O"');
      if (kase !== undefined && ![...CASES, 'both'].includes(kase)) throw new Error(`system: --case is upper, lower or both; got ${kase}`);
      if (action === 'show') return show(kase);
      if (action === 'score') return score(options.piece, master);
      if (options.piece !== undefined) throw new Error(`system ${action}: --piece belongs to system score`);
      if (action === 'set') {
        if (!(values && Object.keys(values).length) && curve === undefined && terminal === undefined) throw new Error('system set: give at least one name=value, such as system set stem=118 --case upper');
        // The step is spelled as the raw edit is, so both make the same history entry.
        /** @type {any} */
        const args = {};
        if (kase !== undefined) args.case = kase;
        if (master !== undefined) args.master = master;
        if (values && Object.keys(values).length) args.values = values;
        if (curve !== undefined) args.curve = curve;
        if (terminal !== undefined) args.terminal = terminal;
        return shared.tools.edit([{ op: 'setSystem', args }], { ...(why ? { why } : {}), propose, plan });
      }
      if (action === 'redraw') {
        if (propose) throw new Error('system redraw has no --propose: accepted later, it would draw over a hand edit made meanwhile. Use --plan to see what it would change.');
        if (master !== undefined) throw new Error('system redraw: --master does not apply; a redraw draws every master, as draw does. Limit it with --case or by naming glyphs.');
        return redraw(glyphs, { why, plan, kase: kase === 'both' ? undefined : kase });
      }
      throw new Error(`system: no action ${action}. Actions: show, set, redraw, score`);
    },
  };

  /**
   * Score the drawing against every copy of each letter in a piece (src/reference/pool.js). The pen
   * is the piece's, given or pooled as the median of each copy's own; each copy is read in it, and
   * each drawn letter in the system's stem. Nothing changes and nothing goes on the undo stack.
   * @param {Piece | string | undefined} given
   * @param {string | undefined} master
   */
  async function score(given, master) {
    const piece = pieceOf(given);
    const read = (/** @type {any} */ input) => shared.tools.reference({ action: 'letter', ...(master ? { master } : {}), ...(piece.invert !== undefined ? { invert: piece.invert } : {}), ...input });
    const regions = Object.entries(piece.letters);
    let pen = piece.pen ?? null;
    const from = pen ? 'given' : null;
    if (!pen) {
      const pens = [];
      for (const [, boxes] of regions) for (const region of boxes) { const m = await read({ image: piece.image, region }); if (m.pen?.pixels) pens.push(m.pen.pixels); }
      if (!pens.length) throw new Error('system score: no copy gave a pen; give the piece\'s pen in pixels, such as "pen": 7');
      pen = Math.round(median(pens) * 100) / 100;
    }
    /** @type {Record<string, any>} */
    const letters = {};
    const systemOff = [];
    let masterName = null;
    for (const [glyph, boxes] of regions) {
      const drawnHere = !!s.font.glyphs[glyph];
      const copies = [], overlaps = [];
      /** @type {Record<string, number> | null} */
      let drawn = null;
      for (const region of boxes) {
        if (drawnHere) {
          const r = await read({ glyph, against: { image: piece.image, region, pen } });
          masterName ??= r.master;
          copies.push(r.facets.piece);
          drawn ??= r.facets.drawn;
          if (r.overlap != null) overlaps.push(r.overlap);
        } else copies.push((await read({ image: piece.image, region, pen })).facets);
      }
      const pooled = poolLetter(copies, drawn);
      letters[glyph] = {
        ...(drawnHere ? {} : { drawn: false, note: `no glyph ${glyph} yet: the piece is pooled, nothing is scored` }),
        ...pooled,
        ...(overlaps.length ? { overlap: { copies: overlaps, median: Math.round(median(overlaps) * 1000) / 1000, note: 'ink overlap, a guide only' } } : {}),
      };
      for (const f of pooled.facets) if (f.kind === 'system' && f.within === false) systemOff.push(`${glyph} ${f.facet}: ${f.off > 0 ? '+' : ''}${f.off} pens`);
    }
    const judged = Object.values(letters).filter((l) => l.scored);
    const verdict = !judged.length ? 'nothing drawn to score; draw the letters, then score again'
      : systemOff.length ? `${systemOff.length} system facet${systemOff.length > 1 ? 's' : ''} off beyond the copies' own spread: ${systemOff.join('; ')}`
        : 'every system facet is within the tolerance or the copies\' spread';
    return { action: 'score', master: masterName, pen: { pixels: pen, from: from ?? `pooled over ${regions.reduce((n, [, b]) => n + b.length, 0)} copies` }, letters, systemOff, verdict, changed: 'nothing; system fit proposes spec values' };
  }

  /** A piece as score takes it, checked: the image, each letter's copies as pixel boxes, and the pen if known. @param {Piece | string | undefined} given @returns {Piece} */
  function pieceOf(given) {
    const example = 'such as --piece \'{"image":"sha256:…","letters":{"E":[[10,5,70,95],[90,5,150,95]]}}\'';
    let p = given;
    if (typeof p === 'string') {
      try { p = JSON.parse(p); } catch (err) { throw new Error(`system score: --piece is not JSON (${/** @type {Error} */ (err).message}); ${example}`); }
    }
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error(`system score: give --piece with the image and each letter's copies, ${example}`);
    const piece = /** @type {Piece} */ (p);
    if (typeof piece.image !== 'string') throw new Error(`system score: the piece needs its image, as the chat names it ("image": "sha256:…"); ${example}`);
    if (!piece.letters || typeof piece.letters !== 'object' || !Object.keys(piece.letters).length) throw new Error(`system score: the piece needs letters, each a list of pixel boxes [x0, y0, x1, y1]; ${example}`);
    for (const [g, boxes] of Object.entries(piece.letters)) {
      if (!Array.isArray(boxes) || !boxes.length || !boxes.every((b) => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite))) throw new Error(`system score: letter ${g} needs a list of boxes [x0, y0, x1, y1] in pixels, one per copy; ${example}`);
    }
    if (piece.pen !== undefined && !(typeof piece.pen === 'number' && piece.pen > 0)) throw new Error('system score: pen is the piece\'s pen in pixels, a number above 0, such as "pen": 7');
    return piece;
  }

  /** @param {string | undefined} kase */
  function show(kase) {
    const cases = kase && kase !== 'both' ? [kase] : CASES;
    const sys = s.font.settings?.font?.system ?? {};
    const names = valueNames();
    const masters = Object.fromEntries(s.font.masters.map((/** @type {any} */ m) => {
      const meas = /** @type {any} */ (measureFont(s.font, m.id));
      return [m.name, Object.fromEntries(cases.map((c) => [c, Object.fromEntries(names.map((k) => {
        const v = meas[c][k] ?? DEFAULT_VALUES[k]?.(meas[c]);
        return [k, { value: v === undefined ? null : Math.round(v * 10) / 10, from: sourceOf(meas, c, k) }];
      }))]))];
    }));
    const drawn = Object.values(s.font.glyphs).filter((/** @type {any} */ g) => g.skeleton?.skeleton).map((/** @type {any} */ g) => g.name);
    return {
      masters,
      curve: { value: sys.curve ?? 0.56, from: sys.curve === undefined ? 'default' : 'system spec' },
      terminal: { value: sys.terminal ?? null, from: sys.terminal === undefined ? "each skeleton's own caps" : 'system spec' },
      drawnFromSkeletons: drawn,
    };
  }

  /**
   * @param {string[]} named
   * @param {{ why?: string, plan?: boolean, kase?: string }} opts
   */
  function redraw(named, { why, plan, kase }) {
    for (const n of named) {
      if (!s.font.glyphs[n]) throw new Error(`system redraw: no glyph ${n}`);
      if (!s.font.glyphs[n].skeleton?.skeleton) throw new Error(`system redraw: ${n} has no stored skeleton; draw it first (draw ${n})`);
    }
    const candidates = named.length ? named.filter((n) => !kase || s.font.glyphs[n].skeleton.skeleton.case === kase) : Object.values(s.font.glyphs).filter((/** @type {any} */ g) => g.skeleton?.skeleton && (!kase || g.skeleton.skeleton.case === kase)).map((/** @type {any} */ g) => g.name);
    /** @type {{ glyph: string, masters: string[], reason: string }[]} */
    const skipped = [];
    const redrawn = [];
    const steps = [];
    for (const name of Object.keys(s.font.glyphs).filter((n) => candidates.includes(n))) {
      const g = s.font.glyphs[name];
      const rec = /** @type {any} */ (g.skeleton);
      // Live treatments target this outline's nodes and junctions, which a redraw replaces; bake or
      // detach them first.
      const treated = s.font.masters.filter((/** @type {any} */ m) => g.layers[m.id]?.treatments?.length).map((/** @type {any} */ m) => m.name);
      if (treated.length) {
        if (named.includes(name)) throw new Error(`system redraw: ${name} has live treatments in ${treated.join(', ')}, which a redraw would leave without their targets; bake or detach them first`);
        skipped.push({ glyph: name, masters: treated, reason: 'live treatments' });
        continue;
      }
      const edited = editedSinceDrawn(g, s.font) ?? [];
      // A glyph edited by hand keeps the edit unless the person names it.
      if (edited.length && !named.includes(name)) { skipped.push({ glyph: name, masters: edited, reason: 'edited since drawn' }); continue; }
      // The values it was drawn with are kept; only what the spec sets now replaces them. So the order
      // glyphs are redrawn in does not matter, and a redraw with no spec change changes nothing.
      steps.push(...drawSteps(s.font, name, rec.skeleton, { master: s.master, held: rec.values }).steps);
      redrawn.push(name);
    }
    const note = skipped.length ? `skipped: ${skipped.map((x) => `${x.glyph} (${x.reason} in ${x.masters.join(', ')})`).join(', ')}; name a glyph edited since drawn to redraw it anyway` : null;
    const none = kase && !candidates.length ? `no ${kase === 'upper' ? 'capital' : 'lowercase'} glyph${named.length ? ' named' : ''} has a stored skeleton` : 'no glyph has a stored skeleton; draw letters first';
    if (!steps.length) return { redrawn, skipped, note: note ?? none };
    // A redraw held as a proposal would be accepted against the font as it is then, drawing over a hand
    // edit made meanwhile, so one the caller policy would hold is refused instead (src/core/policy.js).
    // A plan changes nothing, so any caller may see one.
    const policy = decide(shared.callerNow(), { glyphs: redrawn.length, pairs: 0, ops: [...new Set(steps.map((st) => st.op))] }, settingsOf(s.font).agent);
    if (!plan && policy.verdict !== 'direct') {
      // Fewer glyphs help only a caller whose small edits run directly.
      const small = decide(shared.callerNow(), { glyphs: 1, pairs: 0, ops: [...new Set(steps.map((st) => st.op))] }, settingsOf(s.font).agent);
      const held = small.verdict === 'direct' ? ' Name fewer glyphs, or limit it with --case.' : ' The designer can run it.';
      throw new Error(`system redraw: ${policy.reason}, so it would be ${policy.verdict === 'refuse' ? 'refused' : 'held as a proposal, which could draw over a hand edit made before it is accepted'}.${held}`);
    }
    const label = why ?? `Redraw ${redrawn.join(' ')} from the system spec`;
    const r = shared.tools.edit(steps, { why: label, glyph: redrawn[0], plan });
    if (plan) return { ...r, redrawn, skipped, ...(note ? { note } : {}) };
    if (!r.applied) {
      // Held for any other reason: take it back rather than leave a redraw open.
      if (r.proposal) shared.tools.commit(r.proposal, { reject: true });
      throw new Error(`system redraw: the edit was held for review (${r.reason ?? 'see the warnings'}), so nothing was redrawn`);
    }
    s.log.push({ tool: 'system', action: 'redraw', glyphs: redrawn });
    return { ...r, redrawn, skipped, ...(note ? { note } : {}) };
  }
}
