// OpenType features written from glyph names, as Glyphs writes its automatic feature code: a.sc
// gives smcp and c2sc, .case gives case, .tf .osf .lf .tosf give tnum onum lnum pnum, .numr and
// .dnom give numr, dnom and frac, superior and inferior names give sups and sinf, f_i.liga gives
// liga and f_i dlig, a.ss01 gives ss01. Off unless the font turns it on (setFeaturesFromNames), so
// a font that never asks builds exactly what fontmake builds from its UFOs.
//
// Sources (read 14 December 2026): Glyphs, "Figures: proportional, tabular, lining and old-style
// figure sets" (glyphsapp.com/learn/figure-sets: .tf, .tosf, .lf, .osf); "Ligatures"
// (glyphsapp.com/learn/ligatures: parts joined by underscores, .liga for liga, no suffix for dlig);
// "Stylistic sets" (glyphsapp.com/learn/stylistic-sets: a.ss01); "Making small caps"
// (glyphsapp.com/learn/making-small-caps: .sc); "Figures: fractions" (glyphsapp.com/learn/fractions).
//
//   featuresFromNamesOf(font) -> ['all'] | string[] | null
//   nameFeatureCode(names, { tags, defined }) -> { text, features: [{ tag, rules }], skipped: [{ tag, why }] }

/** The default master's UFO lib key that holds the setting (every master carries a copy). */
export const FEATURES_FROM_NAMES_KEY = 'com.stemma.featuresFromNames';

/** The features written from names, in the order their lookups run. ss01 to ss20 go before liga. */
export const NAME_FEATURES = Object.freeze(['c2sc', 'smcp', 'case', 'lnum', 'onum', 'pnum', 'tnum', 'numr', 'dnom', 'frac', 'sups', 'sinf', 'liga', 'dlig']);
export const NAME_FEATURE_TAG = /^(c2sc|smcp|case|lnum|onum|pnum|tnum|numr|dnom|frac|sups|sinf|liga|dlig|ss(0[1-9]|1[0-9]|20))$/;

const FIGURES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];

/** The font's setting: the tags to write, ['all'], or null when off. @param {any} font @returns {string[] | null} */
export function featuresFromNamesOf(font) {
  // setFeaturesFromNames writes every master; a master added later (copy "empty") may lack the key, so the default
  // master is read first and then any master that has it, and a new default master does not drop the setting.
  const masters = font?.masters ?? [];
  const def = masters.find((/** @type {any} */ m) => m.id === font?.defaultMaster);
  for (const m of [def, ...masters]) {
    const v = m?.ufo?.lib?.[FEATURES_FROM_NAMES_KEY];
    if (Array.isArray(v) && v.length) return v.map(String);
  }
  return null;
}

/** Each glyph's code points by name, for nameFeatureCode. @param {any} font @returns {Map<string, number[]>} */
export function unicodesByName(font) {
  return new Map(Object.entries(font?.glyphs ?? {}).map(([n, g]) => [n, /** @type {any} */ (g).unicodes ?? []]));
}

/** True when features.fea has a block for tag (comments ignored). @param {string | null | undefined} fea @param {string} tag */
export function feaDefines(fea, tag) {
  const text = String(fea ?? '').replace(/#[^\n]*/g, '');
  return new RegExp(`\\bfeature\\s+${tag}\\s*\\{`).test(text);
}

/** A glyph name as feature code spells it: escaped, so a name such as `sub` or `one.tf` is never read as a keyword. @param {string} n */
const g = (n) => `\\${n}`;
/** @param {string[]} list */
const cls = (list) => `[${list.map(g).join(' ')}]`;

/**
 * The feature code for the glyph names a font exports.
 * @param {Iterable<string>} glyphNames
 * @param {{ tags: string[] | null, defined?: (tag: string) => boolean, unicodes?: Map<string, number[]> | null }} opts
 *   tags: the setting (['all'] for every feature); defined: true for a tag features.fea defines itself;
 *   unicodes: each glyph's code points, so small caps pair AE with ae by code point
 * @returns {{ text: string, features: { tag: string, rules: number }[], skipped: { tag: string, why: string }[] }}
 */
export function nameFeatureCode(glyphNames, { tags, defined = () => false, unicodes = null }) {
  const names = new Set(glyphNames);
  const has = (/** @type {string} */ n) => names.has(n);
  // The other case of a glyph, by code point when the font gives one (AE and ae, IJ and ij), else by name.
  /** @type {Map<number, string>} */
  const byCode = new Map();
  for (const [n, cps] of unicodes ?? []) if (has(n)) for (const cp of cps ?? []) if (!byCode.has(cp)) byCode.set(cp, n);
  const otherCase = (/** @type {string} */ s, /** @type {'upper' | 'lower'} */ to) => {
    const cp = unicodes?.get(s)?.[0];
    if (cp != null) {
      const ch = String.fromCodePoint(cp);
      const o = to === 'upper' ? ch.toUpperCase() : ch.toLowerCase();
      const ocp = [...o].length === 1 ? o.codePointAt(0) : undefined;
      // Not where it leads back to another letter: ſ and ı have the capitals S and I, whose small letters are s and i. One
      // whose way back is two letters (ᾼ, ᾳ, ΑΙ) has no other to go to.
      const back = to === 'upper' ? o.toLowerCase() : o.toUpperCase();
      if (ocp != null && ocp !== cp && (back === ch || [...back].length > 1) && byCode.has(ocp)) return /** @type {string} */ (byCode.get(ocp));
    }
    const first = (to === 'upper' ? s[0].toUpperCase() : s[0].toLowerCase()) + s.slice(1);
    if (has(first)) return first;
    const whole = to === 'upper' ? s.toUpperCase() : s.toLowerCase(); // AE, OE and IJ change case as a whole
    return has(whole) ? whole : first;
  };
  const want = (/** @type {string} */ t) => !!tags && (tags.includes('all') || tags.includes(t));
  /** @type {Map<string, [string, string][]>} single substitutions by feature */
  const single = new Map();
  const add = (/** @type {string} */ tag, /** @type {string} */ from, /** @type {string} */ to) => {
    if (!has(from) || !has(to) || from === to) return;
    if (!single.has(tag)) single.set(tag, []);
    const list = /** @type {[string, string][]} */ (single.get(tag));
    if (!list.some(([f]) => f === from)) list.push([from, to]);
  };
  const sorted = [...names].sort();
  const suffixed = (/** @type {string} */ suffix) => sorted.filter((n) => n.endsWith(suffix) && n.length > suffix.length).map((n) => [n.slice(0, -suffix.length), n]);
  const upperFirst = (/** @type {string} */ s) => otherCase(s, 'upper');
  const lowerFirst = (/** @type {string} */ s) => otherCase(s, 'lower');

  // Small caps: a.sc (Glyphs' spelling) and A.sc are both read.
  for (const [base, sc] of suffixed('.sc')) {
    if (/^[a-z]/.test(base)) {
      add('smcp', base, sc);
      if (upperFirst(base) !== base) add('c2sc', upperFirst(base), sc);
    } else if (/^[A-Z]/.test(base)) {
      add('c2sc', base, sc);
      if (!has(`${lowerFirst(base)}.sc`)) add('smcp', lowerFirst(base), sc);
    }
  }
  for (const [base, alt] of suffixed('.case')) add('case', base, alt);
  // Figure sets: .tf tabular lining, .osf proportional oldstyle, .tosf tabular oldstyle, .lf proportional lining.
  for (const [base, tf] of suffixed('.tf')) { add('tnum', base, tf); add('pnum', tf, base); add('onum', tf, `${base}.tosf`); }
  for (const [base, osf] of suffixed('.osf')) { add('onum', base, osf); add('lnum', osf, base); add('tnum', osf, `${base}.tosf`); }
  for (const [base, tosf] of suffixed('.tosf')) { add('lnum', tosf, `${base}.tf`); add('pnum', tosf, `${base}.osf`); }
  for (const [base, lf] of suffixed('.lf')) { add('pnum', base, lf); add('tnum', lf, base); add('onum', lf, `${base}.osf`); }
  for (const [base, alt] of suffixed('.numr')) add('numr', base, alt);
  for (const [base, alt] of suffixed('.dnom')) add('dnom', base, alt);
  for (const [base, alt] of suffixed('.sups')) add('sups', base, alt);
  for (const [base, alt] of suffixed('.sinf')) add('sinf', base, alt);
  for (const f of FIGURES) { add('sups', f, `${f}superior`); add('sinf', f, `${f}inferior`); }
  for (const n of sorted) {
    const m = /^(.+)\.(ss(?:0[1-9]|1[0-9]|20))$/.exec(n);
    if (m) add(m[2], m[1], n);
  }

  // Ligatures: parts joined by underscores; .liga goes in liga, no suffix in dlig; fi and fl by their old names too.
  /** @type {Map<string, { parts: string[], to: string }[]>} */
  const ligs = new Map([['liga', []], ['dlig', []]]);
  for (const n of sorted) {
    if (!n.includes('_')) continue;
    const liga = n.endsWith('.liga');
    if (!liga && n.includes('.')) continue;
    const parts = (liga ? n.slice(0, -5) : n).split('_');
    if (parts.length < 2 || !parts.every((p) => p && has(p))) continue;
    /** @type {any[]} */ (ligs.get(liga ? 'liga' : 'dlig')).push({ parts, to: n });
  }
  for (const [old, parts] of /** @type {[string, string[]][]} */ ([['fi', ['f', 'i']], ['fl', ['f', 'l']]])) {
    const ligaList = /** @type {any[]} */ (ligs.get('liga'));
    if (has(old) && parts.every(has) && !ligaList.some((l) => l.parts.join('_') === parts.join('_'))) ligaList.push({ parts, to: old });
  }
  for (const list of ligs.values()) list.sort((a, b) => b.parts.length - a.parts.length || a.to.localeCompare(b.to));

  // Fractions: every figure that has both a .numr and a .dnom; the separator is fraction if the font has it.
  const fracFigs = FIGURES.filter((f) => has(f) && has(`${f}.numr`) && has(`${f}.dnom`));

  /** @type {{ tag: string, rules: number }[]} */
  const features = [];
  /** @type {{ tag: string, why: string }[]} */
  const skipped = [];
  const blocks = [];
  const order = [...NAME_FEATURES.slice(0, 12), ...Array.from({ length: 20 }, (_, i) => `ss${String(i + 1).padStart(2, '0')}`), 'liga', 'dlig'];
  for (const tag of order) {
    if (!want(tag)) continue;
    let body = '', rules = 0;
    if (tag === 'frac') {
      if (fracFigs.length) {
        const sep = has('fraction') ? 'fraction' : has('slash') ? 'slash' : null;
        if (sep) {
          const numr = fracFigs.map((f) => `${f}.numr`), dnom = fracFigs.map((f) => `${f}.dnom`);
          if (sep === 'fraction' && has('slash')) { body += `  lookup frac_slash { sub ${g('slash')} by ${g('fraction')}; } frac_slash;\n`; rules++; }
          body += `  lookup frac_numr { sub ${cls(fracFigs)} by ${cls(numr)}; } frac_numr;\n`;
          body += `  lookup frac_dnom { sub [${g(sep)} ${dnom.map(g).join(' ')}] ${cls(numr)}' by ${cls(dnom)}; } frac_dnom;\n`;
          rules += 2;
        }
      }
    } else if (tag === 'liga' || tag === 'dlig') {
      for (const { parts, to } of /** @type {any[]} */ (ligs.get(tag))) { body += `  sub ${parts.map(g).join(' ')} by ${g(to)};\n`; rules++; }
    } else {
      for (const [from, to] of single.get(tag) ?? []) { body += `  sub ${g(from)} by ${g(to)};\n`; rules++; }
    }
    if (!rules) continue;
    if (defined(tag)) { skipped.push({ tag, why: `features.fea has a ${tag} feature of its own, so the one Stemma writes from glyph names is not added` }); continue; }
    blocks.push(`feature ${tag} {\n${body}} ${tag};\n`);
    features.push({ tag, rules });
  }
  return { text: blocks.join('\n'), features, skipped };
}
