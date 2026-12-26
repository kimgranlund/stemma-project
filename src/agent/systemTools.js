// The session's system tool: the system spec draw builds letters from, made live
// (docs/design/glyph-creation.md, "The system command").
//
//   system show [--case upper]                     the spec per master, with where each value comes from
//   system set stem=118 counter=161 --case upper   the same setSystem step as edit [{"op":"setSystem",...}]
//   system name barHeight=H*0.52 --case upper     a named height or width letters and parts use by name
//   system redraw [glyphs]                         draw every glyph with a stored skeleton again, from the
//                                                  spec as it is now, as one undo step
//                                                  redraw n keeps the corrections made to n by hand; --fresh draws over them
//   system score --piece '{"image":"sha256:…","letters":{"E":[[x0,y0,x1,y1],…]}}' [--master Bold]
//                                                  pool every copy of each letter in a piece and score the
//                                                  drawing against the pool, facet by facet; changes nothing
//   system fit --piece '{…}' [--case upper] [--master Bold]
//                                                  propose spec values from the piece, judged on letters held
//                                                  out of the fit, as a system set line; changes nothing
//
// set is a thin spelling of the setSystem op; redraw makes the steps draw makes (drawSteps) from each
// glyph's stored skeleton and the values it was drawn with, the spec's values taking their place, and
// runs them all through edit as one step. A glyph still as drawn keeps its points, which move to their new places with
// their ids and live treatments (redrawInPlace.js); where what draws it changed too, it is drawn afresh. A glyph whose
// outline was edited since it was drawn is skipped and named, unless the command names it: then what was changed by hand is
// kept on the new drawing, or the redraw is refused with the reason, and --fresh draws over it. One with live treatments that cannot keep them is skipped. redraw has
// no --propose: a proposal accepted later would redraw over a hand edit made meanwhile. The chat's
// agent reaches it through a command line (docs/design/chat-commands.md, "The system through a line").

import { registry } from '../kernel/index.js';
import { decide } from '../core/policy.js';
import { settingsOf, glyphNamed, everyLayer, masterById, targetSpelling } from '../core/model.js';
import { measureFont } from '../draw/measure.js';
import { editedSinceDrawn, copiedMasters, olderRecord } from '../core/skeleton.js';
import { drawSteps } from './editTools.js';
import { redrawInPlace, redrawKeepingHand, keepsOtherSystem, layersOfItsOwn, LAYERS_OF_ITS_OWN } from './redrawInPlace.js';
import { landsChanges, refuseDesignersStep } from './commitTools.js';
import { BUILTIN_PARTS, skeletonPartsOf, partsUsedBy, namesUsedBy, namesProblem } from '../core/parts.js';
import { namedValuesIn } from '../draw/index.js';
import { compileRecipe, recipesOf, recipeMatrix } from '../core/letterRecipes.js';
import { poolLetter, median } from '../reference/index.js';
import { pieceOf, piecePen, fitSystem } from './systemFit.js';
import { requestShare, RequestLimit, HELD_FOR_REQUEST } from './turnSteps.js';
/** @import { Piece } from './systemFit.js' */

const CASES = ['upper', 'lower'];
/** The options system takes, so a misspelt one is refused rather than ignored. */
const OPTIONS = ['case', 'master', 'values', 'curve', 'terminal', 'glyphs', 'why', 'propose', 'plan', 'names', 'piece', 'fresh'];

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

/** The values of a set or name line, for the undo step's label. @param {Record<string, unknown>} values */
const pairs = (values) => Object.entries(values).map(([k, v]) => `${k}=${v}`).join(' ');
/** The case and master a label names. @param {string} [kase] @param {string} [master] */
const where = (kase, master) => { const w = [kase, master].filter(Boolean).join(', '); return w && ` (${w})`; };

/** @param {any} shared */
export function systemTools(shared) {
  const { s } = shared;
  return {
    /**
     * The system spec: show it, set values in it, name heights and widths letters share, redraw the
     * glyphs drawn from it, or score the drawing against a piece's letters, or fit spec values to them
     * (score and fit answer with a promise).
     * @param {'show' | 'set' | 'name' | 'redraw' | 'score' | 'fit'} [action]
     * @param {{ case?: string, master?: string, values?: Record<string, number | null>, curve?: number | null, terminal?: string | null, glyphs?: string[] | string, why?: string, propose?: boolean, plan?: boolean, names?: Record<string, number | string | null>, piece?: Piece | string, fresh?: boolean }} [options]
     */
    system(action = 'show', options = {}) {
      options ??= {};
      if (typeof options !== 'object' || Array.isArray(options)) throw new Error('system: options is an object, such as { case: "upper" }');
      const unknown = Object.keys(options).filter((k) => !OPTIONS.includes(k));
      if (unknown.length) throw new Error(`system: no option ${unknown.join(', ')}. Options: ${OPTIONS.join(', ')}`);
      const { case: kase, master, values, curve, terminal, why, propose = false, plan = false, fresh = false } = options;
      const glyphs = typeof options.glyphs === 'string' ? options.glyphs.split(/[\s,]+/).filter(Boolean) : options.glyphs ?? [];
      if (!Array.isArray(glyphs) || !glyphs.every((g) => typeof g === 'string')) throw new Error('system: glyphs is a list of glyph names, such as ["H", "O"], or one string "H O"');
      if (kase !== undefined && ![...CASES, 'both'].includes(kase)) throw new Error(`system: --case is upper, lower or both; got ${kase}`);
      if (fresh && action !== 'redraw') throw new Error(`system ${action}: --fresh belongs to system redraw`);
      if (action === 'show') return show(kase);
      if (action === 'score') return score(options.piece, master);
      if (action === 'fit') return fitSystem(shared, { piece: options.piece, master, kase: kase === undefined ? 'upper' : kase });
      const by = shared.whoNow().caller;
      // setSystem under another name, which an MCP client and a web page may not run (editTools.js, edit).
      if ((action === 'set' || action === 'name') && !landsChanges(by)) refuseDesignersStep(by, 'system', `${action} the font's system`, 'Name the line, and ask the designer to run it.');
      if (options.piece !== undefined) throw new Error(`system ${action}: --piece belongs to system score and system fit`);
      if (action === 'set') {
        if (!(values && Object.keys(values).length) && curve === undefined && terminal === undefined) throw new Error('system set: give at least one name=value, such as system set stem=118 --case upper');
        // The step is spelled as the raw edit is, so both make the same history entry; only the label of one with no why says more.
        /** @type {any} */
        const args = {};
        if (kase !== undefined) args.case = kase;
        if (master !== undefined) args.master = master;
        if (values && Object.keys(values).length) args.values = values;
        if (curve !== undefined) args.curve = curve;
        if (terminal !== undefined) args.terminal = terminal;
        const label = why || `Set ${pairs({ ...values, ...(curve !== undefined ? { curve } : {}), ...(terminal !== undefined ? { terminal } : {}) })} in the system spec${where(kase, s.font.masters.find((/** @type {any} */ m) => m.id === master || m.name.toLowerCase() === master?.toLowerCase())?.name ?? master)}`;
        return shared.tools.edit([{ op: 'setSystem', args }], { toolSteps: true, why: label, propose, plan });
      }
      if (action === 'redraw') {
        if (propose) throw new Error('system redraw has no --propose: accepted later, it would draw over a hand edit made meanwhile. Use --plan to see what it would change.');
        if (master !== undefined) throw new Error('system redraw: --master does not apply; a redraw draws every master, as draw does. Limit it with --case or by naming glyphs.');
        if (fresh && !glyphs.length) throw new Error('system redraw --fresh draws over the corrections made by hand, so it needs the letters by name, such as system redraw n --fresh');
        return redraw(glyphs, { why, plan, over: fresh, kase: kase === 'both' ? undefined : kase });
      }
      if (action === 'name') {
        const names = options.names;
        if (!names || typeof names !== 'object' || !Object.keys(names).length) throw new Error('system name: give at least one name=value, such as system name barHeight=H*0.52 narrow="2*stem + counter*0.8" --case upper');
        if (master !== undefined) throw new Error('system name: named values are for every master; write one that differs by master as an expression in the spec\'s names, such as wide="4*stem + counter"');
        // Try the values in every master before setting them, so one that divides by zero there, such
        // as H/(stem - roundStem) where the two are equal, is refused now rather than at every draw.
        const sys = s.font.settings?.font?.system ?? {};
        for (const c of kase === undefined || kase === 'both' ? CASES : [kase]) {
          const after = { ...(sys.names?.[c] ?? {}) };
          for (const [n, v] of Object.entries(names)) { if (v === null) delete after[n]; else after[n] = v; }
          const trial = { ...s.font, settings: { ...s.font.settings, font: { ...s.font.settings?.font, system: { ...sys, names: { ...(sys.names ?? {}), [c]: after } } } } };
          if (namesProblem(after, sys.names?.[c] ?? {})) continue; // setSystem refuses these, with its own message
          for (const m of s.font.masters) {
            try { namedValuesIn(trial, m.id, c); } catch (err) { throw new Error(`system name: in ${m.name}, ${c}case: ${/** @type {Error} */ (err).message}`); }
          }
        }
        return shared.tools.edit([{ op: 'setSystem', args: { ...(kase !== undefined ? { case: kase } : {}), names } }], { toolSteps: true, why: why || `Name ${pairs(names)} in the system spec${where(kase)}`, propose, plan });
      }
      throw new Error(`system: no action ${action}. Actions: show, set, name, redraw, score, fit`);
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
    const piece = pieceOf(given, 'score');
    const { pen, from, read, slant } = await piecePen(shared, piece, master);
    const regions = Object.entries(piece.letters);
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
          const r = await read({ image: undefined, glyph, against: { image: piece.image, region, pen } });
          masterName ??= r.master;
          copies.push(r.facets.piece);
          drawn ??= r.facets.drawn;
          if (r.overlap != null) overlaps.push(r.overlap);
        } else copies.push((await read({ region, pen })).facets);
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
    return { action: 'score', master: masterName, pen: { pixels: pen, from }, slant, letters, systemOff, verdict, changed: 'nothing; system fit proposes spec values' };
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
    const drawnGlyphs = Object.values(s.font.glyphs).filter((/** @type {any} */ g) => g.skeleton?.skeleton);
    const drawn = drawnGlyphs.map((/** @type {any} */ g) => g.name);
    // Each part in force, where its definition comes from and the glyphs drawn with it: what a change to it would redraw.
    const own = sys.parts ?? {};
    const parts = Object.fromEntries(Object.entries(skeletonPartsOf(s.font)).map(([name, def]) => [name, {
      from: Object.hasOwn(own, name) ? (Object.hasOwn(BUILTIN_PARTS, name) ? "the font's, in place of the built-in one" : "the font's") : 'built in',
      arguments: [...(def.required ?? []), ...Object.keys(def.params ?? {}).map((k) => `${k}=${def.params[k]}`)],
      ...(def.limits?.length ? { limits: def.limits } : {}),
      usedBy: drawnGlyphs.filter((/** @type {any} */ g) => partsUsedBy(g.skeleton.skeleton).includes(name)).map((/** @type {any} */ g) => g.name),
    }]));
    // Each named value per case: what it is, what it comes to in each master, and the glyphs drawn
    // with it, directly or through a part: what a change to it would redraw.
    const all = skeletonPartsOf(s.font);
    const named = Object.fromEntries(cases.filter((c) => sys.names?.[c]).map((c) => {
      const per = Object.fromEntries(s.font.masters.map((/** @type {any} */ m) => {
        try { return [m.name, namedValuesIn(s.font, m.id, c)]; } catch (err) { return [m.name, { error: /** @type {Error} */ (err).message }]; } // a value that does not evaluate is shown as its error, so show still answers
      }));
      return [c, Object.fromEntries(Object.entries(sys.names[c]).map(([n, expr]) => [n, {
        value: expr,
        inMasters: Object.fromEntries(Object.entries(per).map(([mn, vals]) => [mn, /** @type {any} */ (vals)[n] ?? /** @type {any} */ (vals).error])),
        usedBy: drawnGlyphs.filter((/** @type {any} */ g) => g.skeleton.skeleton.case === c && namesUsedBy(g.skeleton.skeleton, all).has(n)).map((/** @type {any} */ g) => g.name),
      }]))];
    }));
    return {
      masters,
      ...(Object.keys(named).length ? { names: named } : {}),
      curve: { value: sys.curve ?? 0.56, from: sys.curve === undefined ? 'default' : 'system spec' },
      terminal: { value: sys.terminal ?? null, from: sys.terminal === undefined ? "each skeleton's own caps" : 'system spec' },
      drawnFromSkeletons: drawn,
      parts,
      // Each recipe: the parts it uses, the letter it is like and its bespoke strokes; the letter-by-part matrix.
      letters: recipeMatrix(recipesOf(s.font), s.font.settings?.font?.system?.names ?? {}),
    };
  }

  /**
   * @param {string[]} named
   * @param {{ why?: string, plan?: boolean, over?: boolean, kase?: string }} opts over: draw over what was changed by hand (--fresh)
   */
  function redraw(named, opts) {
    const { kase } = opts;
    for (const n of named) {
      if (!glyphNamed(s.font, n)) throw new Error(`system redraw: no glyph ${n}`);
      if (!s.font.glyphs[n].skeleton?.skeleton) throw new Error(`system redraw: ${n} has no stored skeleton; draw it first (draw ${n})`);
    }
    const candidates = named.length ? named.filter((n) => !kase || s.font.glyphs[n].skeleton.skeleton.case === kase) : Object.values(s.font.glyphs).filter((/** @type {any} */ g) => g.skeleton?.skeleton && (!kase || g.skeleton.skeleton.case === kase)).map((/** @type {any} */ g) => g.name);
    // A saved script from before a letter's record held this much read less of it, and says nothing (WHOLE_MARK).
    const older = Boolean(shared.whoNow().replay) && !shared.script.readsWhole();
    const wants = !older && candidates.some((n) => readsMore(s.font, s.font.glyphs[n]));
    if (wants && !opts.plan) shared.script.noteWhole();
    try { return redrawEach(named, candidates, older, opts); } catch (err) {
      if (wants && opts.plan) shared.script.noteWhole(); // a plan's line is replayed only to be refused again
      throw err;
    }
  }

  /**
   * redraw, once the letters are known.
   * @param {string[]} named @param {string[]} candidates
   * @param {boolean} older read a letter's record as it was read before 26 December 2026
   * @param {{ why?: string, plan?: boolean, over?: boolean, kase?: string }} opts
   */
  function redrawEach(named, candidates, older, { why, plan, over = false, kase }) {
    /** @type {{ glyph: string, masters: string[], reason: string }[]} */
    const skipped = [];
    const redrawn = [], unchanged = [], corrected = [], drawnOver = [];
    /** Letters whose corrections the redraw cannot follow, each with why; the corrections too small to show now, and the nodes whose bend is. @type {string[]} */
    const cannot = [], small = [], straight = [];
    // A saved script from before corrections were kept drew over them, and says nothing (KEEP_MARK).
    const draws = over || (shared.whoNow().replay && !shared.script.keeps());
    /** Masters added as a copy, whose letters get the spec's sidebearings again. @type {Set<string>} */
    const respaced = new Set();
    const steps = [];
    // What the letters moved in place would run if they were drawn afresh: a font that asks for review of such an
    // operation asks for it here too. And what drawing them had to say.
    const impliedOps = new Set(), said = [];
    // Every letter whose draw fails, for any reason, so one refusal names them all (a heavier spec value can break a part's limits in many).
    // A recipe that does not compile still refuses at its letter, before this.
    /** @type {string[]} */
    const refused = [];
    for (const name of Object.keys(s.font.glyphs).filter((n) => candidates.includes(n))) {
      const now = glyphNamed(s.font, name), g = older ? { ...now, skeleton: olderRecord(now.skeleton) } : now;
      const rec = /** @type {any} */ (g.skeleton);
      // Live treatments target this outline's nodes and junctions, which stay only where the letter's points move in place.
      const treated = everyLayer(g).filter(([, l]) => l.treatments?.length).map(([target]) => targetSpelling(s.font, target));
      const loses = (/** @type {string} */ why, reason = 'live treatments') => {
        if (named.includes(name)) throw new Error(`system redraw: ${name} has live treatments in ${treated.join(', ')}, ${why}; bake or detach them first`);
        skipped.push({ glyph: name, masters: treated, reason });
      };
      const edited = editedSinceDrawn(g, s.font) ?? [];
      const keeps = edited.length > 0 && named.includes(name) && !draws;
      if (edited.length && treated.length && !keeps) { loses('which a redraw would leave without their targets'); continue; }
      // A glyph edited by hand keeps the edit unless the person names it.
      if (edited.length && !named.includes(name)) { skipped.push({ glyph: name, masters: edited, reason: 'edited since drawn' }); continue; }
      // A fresh drawing clears every layer, and what a hand did in one that is no master's shows in no hash.
      if (!older && !over && layersOfItsOwn(g)) {
        if (treated.length && !keeps) { loses('which a redraw would leave without their targets'); continue; }
        if (named.includes(name)) { if (keeps && !plan) shared.script.noteKeep(); cannot.push(`${name}: ${LAYERS_OF_ITS_OWN}. ${wouldGo()}`); } else {
          const own = everyLayer(g).filter(([target]) => !(target in g.layers)).map(([target]) => targetSpelling(s.font, target));
          skipped.push({ glyph: name, masters: own, reason: ONLY_FRESH });
        }
        continue;
      }
      // The values it was drawn with are kept; only what the spec sets now replaces them. So the order
      // glyphs are redrawn in does not matter, and a redraw with no spec change changes nothing.
      // A letter drawn from a recipe is compiled from the recipe as it is now, so a change to the letter
      // it is like, or to its own recipe, reaches it here.
      const recipes = recipesOf(s.font);
      const from = rec.skeleton.recipe;
      let sk = rec.skeleton;
      if (from && recipes[from]) {
        try { sk = compileRecipe(from, recipes, s.font.settings?.font?.system?.names ?? {}); } catch (err) { throw new Error(`system redraw: ${name}: ${/** @type {Error} */ (err).message}`); }
      }
      if (keeps && !plan) shared.script.noteKeep();
      let fresh, inPlace;
      try {
        fresh = drawSteps(s.font, name, sk, { held: rec.values });
        if (keeps) {
          const r = redrawKeepingHand(s.font, g, sk, fresh);
          if ('cannot' in r) { cannot.push(`${name}: ${r.cannot}. ${wouldGo(r.would)}`); continue; }
          inPlace = r;
          const listed = (/** @type {Record<string, string[]>} */ by) => Object.entries(by).map(([m, ids]) => `${name} ${ids.join(', ')} in ${m}`);
          small.push(...listed(r.small)); straight.push(...listed(r.straight));
        } else inPlace = edited.length ? null : redrawInPlace(s.font, g, sk, fresh);
      } catch (err) { refused.push(`${name}: ${/** @type {Error} */ (err).message}`); continue; }
      if (inPlace && 'lost' in inPlace) { loses(`of which the redraw would stop ${inPlace.lost} from drawing`, `the redraw would stop ${inPlace.lost} from drawing`); continue; }
      if (!inPlace && treated.length) { loses('which a redraw would leave without their targets'); continue; }
      if (inPlace && !inPlace.steps.length) { unchanged.push(name); continue; }
      if (inPlace) {
        for (const st of fresh.steps) if (st.op !== 'detachTreatment') impliedOps.add(st.op);
        said.push(...inPlace.warnings.map((/** @type {any} */ w) => `${w.code}: ${w.message}`));
      }
      if (edited.length) (keeps ? corrected : drawnOver).push(name);
      steps.push(...(inPlace ? inPlace.steps : fresh.steps));
      redrawn.push(name);
      for (const id of copiedMasters(rec)) { const m = masterById(s.font, id); if (m) respaced.add(m.name); }
    }
    if (refused.length) throw new Error(`system redraw: ${refused.length === 1 ? 'a letter does' : `${refused.length} letters do`} not draw, so nothing was redrawn. ${refused.join(' | ')}`);
    if (cannot.length && plan) shared.script.noteKeep(); // a plan leaves no mark unless it is refused: its line is then replayed to be refused again
    if (cannot.length) throw new Error(`system redraw: the corrections made by hand cannot be kept on ${cannot.length === 1 ? 'a letter' : `${cannot.length} letters`}, so nothing was redrawn. ${cannot.join(' | ')} Leave ${cannot.length === 1 ? 'it' : 'them'} out, or draw over the corrections with --fresh.`);
    const skippedNote = skipped.length ? `skipped: ${skipped.map((x) => `${x.glyph} (${x.reason} in ${x.masters.join(', ')})`).join(', ')}${skipped.every((x) => x.reason === ONLY_FRESH) ? '' : '; name a glyph edited since drawn to redraw it with its corrections kept'}` : null;
    const note = [skippedNote, respaced.size ? `the sidebearings in ${[...respaced].join(', ')} are the spec's again` : null].filter(Boolean).join('; ') || null;
    const none = kase && !candidates.length ? `no ${kase === 'upper' ? 'capital' : 'lowercase'} glyph${named.length ? ' named' : ''} has a stored skeleton` : 'no glyph has a stored skeleton; draw letters first';
    const same = { ...(unchanged.length ? { unchanged } : {}), ...(corrected.length ? { corrected } : {}), ...(drawnOver.length ? { drawnOver } : {}) };
    if (small.length) said.push(`correctionTooSmall: the correction of ${small.join('; ')} is smaller than the grid on the new drawing, so it is gone`);
    if (straight.length) said.push(`bendTooSmall: the bend made by hand at ${straight.join('; ')} is too slight to show on the new drawing, so the curve is smooth there from now on`);
    if (!steps.length) return { redrawn, ...same, skipped, note: note ?? (unchanged.length ? 'every letter is already as the spec draws it' : none) };
    // A redraw held as a proposal would be accepted against the font as it is then, drawing over a hand
    // edit made meanwhile, so one the caller policy would hold is refused instead (src/core/policy.js).
    // A plan changes nothing, so any caller may see one.
    const { caller, turn, hold } = shared.whoNow();
    const request = requestShare(s, turn, { glyphs: Object.fromEntries(redrawn.map((n) => [n, { before: glyphNamed(s.font, n) }])) });
    const ops = [...new Set([...steps.map((st) => st.op), ...impliedOps])];
    const policy = decide(caller, { glyphs: redrawn.length, pairs: 0, ops, request }, settingsOf(s.font).agent);
    // Refused before edit takes a proposal number, so a replay, which is refused here too, numbers the later ones alike.
    if (!plan && (policy.forRequest || (hold && policy.verdict === 'direct'))) {
      throw new RequestLimit(`system redraw: ${policy.reason ?? HELD_FOR_REQUEST}, so it would be held as a proposal, which could draw over a hand edit made before it is accepted. The designer can run it.`);
    }
    if (!plan && policy.verdict !== 'direct') {
      // Fewer glyphs help only a caller whose small edits run directly.
      const small = decide(caller, { glyphs: 1, pairs: 0, ops }, settingsOf(s.font).agent);
      const held = small.verdict === 'direct' ? ' Name fewer glyphs, or limit it with --case.' : ' The designer can run it.';
      throw new Error(`system redraw: ${policy.reason}, so it would be ${policy.verdict === 'refuse' ? 'refused' : 'held as a proposal, which could draw over a hand edit made before it is accepted'}.${held}`);
    }
    const label = why ?? `Redraw ${redrawn.join(' ')} from the system spec`;
    const r = shared.tools.edit(steps, { toolSteps: true, why: label, glyph: redrawn[0], plan, impliedOps: [...impliedOps], refuseHeld: true });
    // It judges every glyph the redraw reaches, such as an accent bound to a letter's anchor, where the check above counts the letters.
    if (r.refused) throw new (r.forRequest ? RequestLimit : Error)(`system redraw: ${r.refused}, so it would be held as a proposal, which could draw over a hand edit made before it is accepted. Name fewer glyphs, or ask the designer to run it.`);
    if (said.length) r.warnings = [...new Set([...said, ...(r.warnings ?? [])])];
    if (plan) return { ...r, redrawn, ...same, skipped, ...(note ? { note } : {}) };
    s.log.push({ tool: 'system', action: 'redraw', glyphs: redrawn });
    return { ...r, redrawn, ...same, skipped, ...(note ? { note } : {}) };
  }
}

/** Why a plain redraw skips a letter with an intermediate or smart layer. */
const ONLY_FRESH = 'layers of its own, which only --fresh draws over';

/** Whether a redraw reads this letter otherwise than one did before 26 December 2026 (WHOLE_MARK). @param {any} font @param {any} g */
const readsMore = (font, g) => copiedMasters(g.skeleton).length > 0 || layersOfItsOwn(g) || keepsOtherSystem(font, g);

/** What drawing over a letter's corrections would lose. @param {Record<string, number>} [would] points by master name, where they could be counted */
function wouldGo(would) {
  if (!would) return '--fresh would draw over all hand work on it.';
  return `--fresh would draw over ${Object.entries(would).map(([m, n]) => `${n} point${n === 1 ? '' : 's'} in ${m}`).join(' and ')}.`;
}

/**
 * Parse name's words: name=value pairs, a number, an expression or null.
 * @param {string[]} pairs
 * @returns {Record<string, number | string | null>}
 */
export function parseSystemNames(pairs) {
  /** @type {Record<string, number | string | null>} */
  const out = {};
  for (const pair of pairs) {
    const m = /^(\w+)=(.+)$/.exec(pair);
    if (!m) throw new Error(`system name: "${pair}" is not name=value. Example: system name barHeight=H*0.52 narrow="2*stem + counter*0.8" --case upper`);
    const [, k, raw] = m;
    out[k] = raw === 'null' ? null : /^-?\d+(\.\d+)?$/.test(raw) ? Number(raw) : raw;
  }
  return out;
}
