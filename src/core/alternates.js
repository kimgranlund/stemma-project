// Contextual alternates (calt): one bounded rule family per font, kept on the glyphs.
//
// A default glyph that takes part carries its alternate on its record:
//
//   glyph.alternates = { calt: { glyph: '<id of the alternate glyph>', mode: 'class' | 'repeat' } }
//
// and the store keeps it in the glyph's UFO lib as com.stemma.alternates, so an edit to the rule
// is an ordinary glyph edit: reviewed, undone and checkpointed with the rest. The alternate is held
// by its stable id, so a rename keeps the pairing.
//
// The rule, in feature-file terms, with @Default the participating glyphs in glyph order and
// @ALT their alternates in the same order:
//
//   class   sub @Default @Default' by @ALT;      the current default takes its own alternate when
//                                                 the glyph before it, as already shaped, is a default
//   repeat  sub D D' by D.alt;  (for each pair)   only when the glyph before it is the same default
//
// Text is read left to right and the context is the preceding glyph after substitution, as a
// shaper reads a chaining lookup's backtrack: BBB gives B B.ss01 B, because the second B is no
// longer a default when the third is read. Anything that is not a glyph (a space the font cannot
// draw, a missing character, a line break) breaks adjacency, and so does any glyph outside the rule.

import { glyphNamed } from './model.js';
import { glyphNameOf } from './ids.js';
import { textToGlyphs } from './text.js';
/** @import { Glyph, Font } from './types.js' */
/** @import { TextRun } from './text.js' */

/** The font's calt rule. @typedef {{ feature: string, mode: string, pairs: { default: string, alternate: string }[], problems: string[] }} CaltRule */
/** A run after the rule: its origin and advance, and its input when it was replaced. @typedef {TextRun & { x: number, advance: number, input?: string }} ShapedRun */
/** @typedef {{ index: number, span: [number, number] | null, input: string, output: string | undefined, context: string | null, rule: string | null, mode: string | null, x: number, advance: number }} TraceRow */

export const FEATURE = 'calt';
export const MODES = ['class', 'repeat'];

/** A glyph name's base: C for C, C.ss01 and C.alt.2. Pairs whose bases differ need review. */
/** @param {string} name */
const baseOf = (name) => String(name).split('.')[0] || String(name);

/**
 * Does this glyph draw anything in some master?
 * @param {Glyph | undefined} glyph
 */
function hasDrawing(glyph) {
  return Object.values(glyph?.layers ?? {}).some((l) => l.paths?.length || l.components?.length);
}

/**
 * Check a proposed rule. defaults and alternates are ordered glyph names; the i-th default takes
 * the i-th alternate. Returns { problems, review }: problems stop the rule, review lists pairs a
 * person should look at (an alternate whose base name is not its default's, such as C -> Ccedilla.ss01).
 * @param {Font} font
 * @param {string[]} defaults
 * @param {string[]} alternates
 */
export function checkPairs(font, defaults, alternates) {
  /** @type {string[]} */
  const problems = [];
  /** @type {{ default: string, alternate: string }[]} */
  const review = [];
  if (!Array.isArray(defaults) || !defaults.length) problems.push('give at least one default glyph');
  if (!Array.isArray(alternates) || !alternates.length) problems.push('give at least one alternate glyph');
  if (problems.length) return { problems, review };
  if (defaults.length !== alternates.length) problems.push(`${defaults.length} default${defaults.length === 1 ? '' : 's'} and ${alternates.length} alternate${alternates.length === 1 ? '' : 's'}: the lists pair up in order, so they need the same length`);
  /** @param {string[]} list */
  const dup = (list) => list.filter((n, i) => list.indexOf(n) !== i);
  for (const n of new Set(dup(defaults))) problems.push(`${n} is listed twice as a default`);
  for (const n of new Set(dup(alternates))) problems.push(`${n} is listed twice as an alternate`);
  for (const n of [...defaults, ...alternates]) if (!glyphNamed(font, n)) problems.push(`no glyph ${n}`);
  const both = defaults.filter((n) => alternates.includes(n));
  if (both.length) problems.push(`${both.join(', ')} ${both.length === 1 ? 'is' : 'are'} both a default and an alternate; the two sets must not overlap`);
  for (const n of alternates) if (glyphNamed(font, n) && !hasDrawing(font.glyphs[n])) problems.push(`${n} is empty: draw it before it can be an alternate`);
  if (!problems.length) {
    defaults.forEach((d, i) => { if (baseOf(d) !== baseOf(alternates[i])) review.push({ default: d, alternate: alternates[i] }); });
  }
  return { problems, review };
}

/**
 * The font's calt rule as it stands, or null when no glyph takes part:
 *   { feature: 'calt', mode, pairs: [{ default, alternate }] in glyph order, problems: [string] }
 * problems lists what would make the rule wrong (an alternate that is gone, mixed modes, an
 * alternate that is also a default); export refuses a rule with problems.
 * @param {Font} font
 * @returns {CaltRule | null}
 */
export function caltRule(font) {
  /** @type {CaltRule['pairs']} */
  const pairs = [];
  /** @type {string[]} */
  const problems = [];
  /** @type {Set<string>} */
  const modes = new Set();
  for (const [name, g] of Object.entries(font.glyphs)) {
    const a = g.alternates?.[FEATURE];
    if (!a) continue;
    modes.add(MODES.includes(a.mode) ? a.mode : 'class');
    const alt = glyphNameOf(font, a.glyph);
    if (!alt) problems.push(`${name}'s alternate (glyph id ${a.glyph}) is no longer in the font`);
    else pairs.push({ default: name, alternate: alt });
  }
  if (!pairs.length && !problems.length) return null;
  if (modes.size > 1) problems.push(`the glyphs in the rule disagree on its mode (${[...modes].join(' and ')}); set the rule again with one mode`);
  const defaults = new Set(pairs.map((p) => p.default));
  const alts = pairs.map((p) => p.alternate);
  for (const p of pairs) if (defaults.has(p.alternate)) problems.push(`${p.alternate} is both a default and the alternate of ${p.default}`);
  for (const n of new Set(alts.filter((n, i) => alts.indexOf(n) !== i))) problems.push(`${n} is the alternate of more than one glyph`);
  return { feature: FEATURE, mode: [...modes][0], pairs, problems };
}

/**
 * The rule in feature-file syntax, for people and for the trace.
 * @param {CaltRule | null | undefined} rule
 */
export function caltFeatureText(rule) {
  if (!rule?.pairs.length) return '';
  const D = rule.pairs.map((p) => p.default).join(' '), A = rule.pairs.map((p) => p.alternate).join(' ');
  const body = rule.mode === 'repeat'
    ? rule.pairs.map((p) => `    sub ${p.default} ${p.default}' by ${p.alternate};`).join('\n')
    : `    sub [${D}] [${D}]' by [${A}];`;
  return `feature calt {\n${body}\n} calt;`;
}

/** Does feature code (a features.fea) define calt itself? Its code and a Stemma rule cannot both build it.
 * @param {string | null | undefined} fea
 */
export function feaDefinesCalt(fea) {
  const text = String(fea ?? '').replace(/#[^\n]*/g, '');
  return /\bfeature\s+calt\s*\{/.test(text);
}

/**
 * Run the rule over runs from textToGlyphs (with spans), left to right. Returns
 *   { runs, trace }
 * runs: the same runs with substituted glyphs (a substituted run keeps its input as `input`) and
 * each run's origin `x` and `advance` in font units, before kerning.
 * trace: one entry per glyph run: { index, span, input, output, context, rule, mode, x, advance },
 * where context is the preceding glyph as shaped (null when nothing adjacent), and rule is 'calt'
 * when the rule replaced it, else null.
 * Options: master (for advances), enabled (false shows the text unshaped, for a toggle), rule.
 * @template {TextRun} R
 * @param {Font} font
 * @param {R[]} runs
 * @param {{ master?: string, enabled?: boolean, rule?: CaltRule | null }} [options]
 * @returns {{ runs: (R & ShapedRun)[], trace: TraceRow[] }}
 */
export function applyCalt(font, runs, { master = font.masters?.[0]?.id, enabled = true, rule = caltRule(font) } = {}) {
  const index = new Map((rule?.pairs ?? []).map((p) => [p.default, p.alternate]));
  const on = enabled && index.size > 0;
  /** @type {(R & ShapedRun)[]} */
  const out = [];
  /** @type {TraceRow[]} */
  const trace = [];
  let x = 0;
  /** @type {string | null} */
  let prev = null;
  const mode = rule?.mode ?? null;
  runs.forEach((run, i) => {
    if (run.newline) { out.push({ ...run, x: 0, advance: 0 }); x = 0; prev = null; return; }
    /** @type {R & { input?: string }} */
    let r = run;
    const context = run.glyph ? prev : null;
    let fired = false;
    if (on && run.glyph && index.has(run.glyph) && prev) {
      fired = mode === 'repeat' ? prev === run.glyph : index.has(prev);
      if (fired) r = { ...run, glyph: index.get(run.glyph), input: run.glyph };
    }
    const advance = advanceOf(font, r, master);
    out.push({ ...r, x, advance });
    if (run.glyph) {
      trace.push({ index: i, span: run.span ?? null, input: run.glyph, output: r.glyph, context, rule: fired ? FEATURE : null, mode: fired ? mode : null, x, advance });
    }
    x += advance;
    prev = r.glyph ?? null;
  });
  return { runs: out, trace };
}

/** A run's advance in font units, as the Proof scene sets it: a glyph's width, a space (the font's, or 250), a missing box (560).
 * @param {Font} font
 * @param {TextRun} run
 * @param {string | undefined} master
 */
function advanceOf(font, run, master) {
  const layerOf = (/** @type {string} */ name) => (master === undefined ? undefined : glyphNamed(font, name)?.layers[master]);
  if (run.glyph) return layerOf(run.glyph)?.width ?? 0;
  if (run.space) return layerOf('space')?.width ?? 250;
  if (run.missing) return 560;
  return 0;
}

/**
 * The trace of a text as the Proof shows it, for the panel, the CLI ("scene trace") and the agent:
 *   { text, master, enabled, rule: feature text | null, mode, problems, simulated: true, rows, changed, missing }
 * rows are applyCalt's trace (span, input, context, rule, output, origin, advance); changed counts
 * the glyphs the rule replaced, missing the characters the font cannot draw. simulated says this is the editor's evaluation, not the shaped
 * binary (export writes the same rule as GSUB, which test/alternates.test.js holds to HarfBuzz).
 * @param {Font} font
 * @param {string} text
 * @param {{ master?: string, enabled?: boolean }} [options]
 */
export function proofTrace(font, text, { master = font.masters?.[0]?.id, enabled = true } = {}) {
  const rule = caltRule(font);
  const runs = textToGlyphs(font, text, undefined, { spans: true });
  const { trace } = applyCalt(font, runs, { master, enabled, rule });
  return {
    text, master, enabled, simulated: true,
    rule: rule ? caltFeatureText(rule) : null, mode: rule?.mode ?? null, problems: rule?.problems ?? [],
    rows: trace, changed: trace.filter((t) => t.rule).length,
    missing: [...new Set(runs.filter((r) => r.missing).map((r) => r.missing))],
  };
}
