// The selector language: where words meet geometry.
//
//   glyphs(all) / masters(all) >> corner[concave][turnAngle>=80]
//   n,o,v / Bold >> handle[tension<0.55]
//   corner[convex][cornerAngle<=90]                       (current glyph and master)
//   glyphs(case=lower).masters(all).corners(side=concave, turnAngle>=80)   (lexicon spelling)
//
// Every word goes through the vocabulary resolver, so "inside corners", "BCPs"
// or "opening" work, and a word the vocabulary does not know is an error that
// names it, rather than a guess. A selector compiles to plain functions:
// scope picks layers, the element enumerates ids, predicates filter them.

import { vocab, normalizeLabel } from '../vocab/index.js';
import { measureLayer, measures } from '../measure/index.js';
import { segmentsOf, segmentCubic, segIdFor, masterById, settingsOf, INK_PATH, layerOrMaster, targetSpelling, glyphNamed } from '../core/model.js';
import { cubicInflections } from '../core/geometry.js';
import { parseCodePoint } from '../core/unicode.js';
import { isSmart } from '../core/smart.js';

export class SelectorError extends Error {
  constructor(message, hint, { unknownWord = null } = {}) {
    super(hint ? `${message}\n${hint}` : message);
    this.name = 'SelectorError';
    // The designer's word the vocabulary did not know, for the unknown-word queue.
    if (unknownWord) this.unknownWord = unknownWord;
  }
}

/** Element kinds: concept id -> what to enumerate and which measures apply. */
export const ELEMENTS = {
  point: { kind: 'point', label: 'points' },
  node: { kind: 'node', label: 'nodes' },
  handle: { kind: 'handle', label: 'handles' },
  segment: { kind: 'segment', label: 'segments' },
  path: { kind: 'path', label: 'paths' },
  corner: { kind: 'corner', label: 'corners' },
  extremum: { kind: 'extremum', label: 'extremum nodes' },
  inflection: { kind: 'inflection', label: 'segments with an inflection' },
  component: { kind: 'component', label: 'components' },
};

// Which measures can be used as predicates on each element kind.
const KIND_OF = { component: [], point: ['point'], node: ['node', 'point', 'corner'], handle: ['handle', 'point'], segment: ['segment'], path: ['path'], corner: ['corner', 'node', 'point'], extremum: ['node', 'point', 'corner'], inflection: ['segment'] };

const OPS = ['>=', '<=', '!=', '=', '>', '<'];

// ---------------------------------------------------------------- parsing

/**
 * Where a glyph filter's value is literal text the splitter must not read: a regular expression after =/ up to its
 * closing slash and flags (name=/^[(]a,b/i), or the one character after char= (char=( or char=,). Returns the index
 * just past the value, or -1 when s has no such value at i (a slash with no closing one is plain text). Inside
 * glyphs(...) a lone ) after char= closes the scope, so glyphs(char=) is an empty value; glyphs(char=)) is the parenthesis.
 * @param {string} s @param {number} i @param {string} before the text scanned so far @param {number} depth brackets open
 */
function literalValueEnd(s, i, before, depth) {
  if (/(?:^|[\s(,])char\s*=\s*$/i.test(before)) {
    if (s[i] === ')' && depth > 0 && s[i + 1] !== ')') return -1;
    return i + String.fromCodePoint(s.codePointAt(i) ?? 0).length;
  }
  if (s[i] !== '/' || !/=\s*$/.test(before)) return -1;
  let inClass = false;
  for (let j = i + 1; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') { j++; continue; }
    if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) {
      let k = j + 1;
      while (k < s.length && /[A-Za-z]/.test(s[k])) k++;
      // The closing slash is the one the selector goes on after (a comma, the scope's ), / or >>, .masters, or the end);
      // name=/n, case=lower) / all has none, so its slash is plain text and nameTest asks for the closing one.
      if (/^\s*(?:$|[,)/>.])/.test(s.slice(k))) return k;
    }
  }
  return -1;
}

/**
 * Split at sep where no bracket is open, keeping a glyph filter's regex or char value whole, so its slashes, dots,
 * commas, brackets and >> are the pattern's own.
 * @param {string} s @param {string} sep @returns {string[]}
 */
function splitTop(s, sep) {
  const out = [];
  let depth = 0, cur = '';
  for (let i = 0; i < s.length; i++) {
    const end = literalValueEnd(s, i, cur, depth);
    if (end > i) { cur += s.slice(i, end); i = end - 1; continue; }
    const ch = s[i];
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (depth === 0 && s.startsWith(sep, i)) { out.push(cur); cur = ''; i += sep.length - 1; continue; }
    cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim());
}

function parseValue(raw) {
  const v = raw.trim().replace(/^['"]|['"]$/g, '');
  const m = v.match(/^(-?\d+(?:\.\d+)?)\s*(u|units?|deg|degrees?|°)?$/i);
  if (m) return Number(m[1]);
  if (v === 'true') return true;
  if (v === 'false') return false;
  return v;
}

/** Parse one predicate body like "turnAngle>=80", "concave" or "side=concave". */
export function parsePredicate(body, element) {
  const text = body.trim();
  if (element === 'component') return componentPredicate(text);
  for (const op of OPS) {
    const i = text.indexOf(op);
    if (i > 0) {
      const name = text.slice(0, i).trim();
      const value = parseValue(text.slice(i + op.length));
      return resolvePredicate({ name, op, value, element });
    }
  }
  return resolveBareWord(text, element);
}

/** @param {{ name: string, op: string, value: any, element?: string }} p @returns {{ prop: string, op: string, value: any }} */
function resolvePredicate({ name, op, value, element }) {
  const M = /** @type {Record<string, any>} */ (measures);
  const id = vocab.resolve(name, { log: false, expect: 'property' }) ?? (M[name] ? name : null);
  if (!id || !M[id]) {
    throw new SelectorError(`Unknown property "${name}".`, `Properties you can select by: ${Object.keys(measures).join(', ')}.`);
  }
  // Enumerated values resolve through the vocabulary too: [side=inside] -> concave.
  if (typeof value === 'string') value = normalizeEnumValue(id, value);
  // A node's type and a segment's type are different lists; a corner or an extremum is a node.
  const kind = element === 'corner' || element === 'extremum' ? 'node' : element === 'inflection' ? 'segment' : element;
  const values = /** @type {string[] | undefined} */ ((kind && M[id].valuesOf?.[kind]) ?? M[id].values);
  if (values && (op === '=' || op === '!=')) {
    const word = String(value).toLowerCase();
    const known = values.find((v) => v.toLowerCase() === word) ?? M[id].aliases?.[word];
    // A value no element can have would match nothing (or everything, with !=) without a word: refuse it instead.
    if (!known) throw new SelectorError(`[${name}${op}${value}]: ${id} is one of ${values.join(', ')}, as in [${id}=${values[0]}].`, /\sor\s|\||,/.test(String(value)) ? `One value per predicate; for either of two, run two finds and combine them.` : '');
    value = known;
  }
  return { prop: id, op, value };
}

/**
 * A predicate on a component: [smart] (its base glyph has glyph axes) or [base=NAME] / [base!=NAME].
 * Components have no measures, so anything else is refused here, naming the two.
 * @param {string} text @returns {{ prop: string, op: string, value: any }}
 */
function componentPredicate(text) {
  const m = text.match(/^(\w+)\s*(!=|=)\s*(.+)$/);
  if (m && m[1].toLowerCase() === 'base') return { prop: 'base', op: m[2], value: String(parseValue(m[3])) };
  if (!m && (normalizeLabel(text) === 'smart' || vocab.resolve(text, { log: false, expect: 'model' }) === 'smartComponent')) return { prop: 'smart', op: '=', value: true };
  throw new SelectorError(`[${text}] does not apply to components.`, 'Components are selected by [smart] (a smart component) or [base=NAME] (what it places), as in component[smart] or component[base=_part.stem]; :not([smart]) for plain ones.');
}

const ENUM_SCHEMES = { side: 'geometricDetail', type: ['nodeType', 'segmentType'], role: 'contour' };

function normalizeEnumValue(prop, value) {
  const concept = ENUM_SCHEMES[prop] ? vocab.resolve(value, { log: false, expect: ENUM_SCHEMES[prop] }) : null;
  if (prop === 'side' && ['counter', 'outside', 'outer', 'inner'].includes(normalizeLabel(value))) {
    throw new SelectorError(`[side=${value}]: side is a corner's side (concave or convex).`, 'For the edge of a stroke that faces a counter use segment[faces=counter]; for the outside edge, segment[faces=outside].');
  }
  if (prop === 'side' && concept === 'concaveCorner') return 'concave';
  if (prop === 'side' && concept === 'convexCorner') return 'convex';
  if (prop === 'type' && concept) {
    const c = vocab.get(concept);
    if (c.scheme === 'nodeType' || c.scheme === 'segmentType') return c.notation ?? c.id;
  }
  if (prop === 'role' && concept) {
    const c = vocab.get(concept);
    if (c.scheme === 'contour') return c.notation;
  }
  return value;
}

/** The path-role concept a word names by its notation, label or alt label ([outer], [outer path], [outer contour]), or undefined. */
function pathRole(word) {
  const w = normalizeLabel(word);
  return vocab.schemes.find((x) => x.id === 'contour').concepts.find((c) => c.notation === w || [c.prefLabel, ...(c.altLabel ?? [])].some((l) => normalizeLabel(l) === w));
}

/** A bare word in brackets: [concave], [smooth], [outer], [extremum], [acute corner]. */
function resolveBareWord(word, element) {
  // On paths, contour roles win: [counter] means a counter contour, not the anatomy part.
  if (element === 'path') {
    const role = pathRole(word);
    if (role && role.notation !== 'closed') return { prop: 'role', op: '=', value: role.notation };
  }
  // On segments, [counter] and [outer] would read as the contour's role, which can't tell the
  // two sides of one stroke apart (the n is a single contour). Teach the measure instead.
  if (element === 'segment') {
    const role = pathRole(word);
    if (role && ['counter', 'outer'].includes(role.notation)) {
      throw new SelectorError(`On segments, [${word}] is ambiguous.`, `For the edge of a stroke that faces a counter use [faces=counter] (or [counter side]); for the outside edge use [faces=outside] ([outer side]). For segments on ${role.notation === "outer" ? "an" : "a"} ${role.notation} path use [role=${role.notation}].`);
    }
  }
  // Type notations work as bare words on their element: node[smooth], node[corner],
  // segment[cubic], segment[curve]. Elsewhere [corner] keeps its geometric sense.
  const w = normalizeLabel(word);
  if (element === 'node' || element === 'point') {
    if (vocab.enumOf('nodeType').includes(w)) return { prop: 'type', op: '=', value: w };
  } else if (element === 'segment') {
    const n = w === 'curve' ? 'cubic' : w;
    if (vocab.enumOf('segmentType').includes(n)) return { prop: 'type', op: '=', value: n };
  } else if (vocab.enumOf('nodeType').includes(w) && !vocab.resolve(word, { log: false, expect: BARE_SCHEMES })) {
    return { prop: 'type', op: '=', value: w };
  }
  const id = vocab.resolve(word, { log: false, expect: BARE_SCHEMES });
  if (!id) throw new SelectorError(`Unknown word "${word}" in a predicate.`, 'Try [concave], [convex], [smooth], [corner], [outer], [counter] or a comparison such as [turnAngle>=80].', { unknownWord: word });
  const c = vocab.get(id);
  if (id === 'concaveCorner') return { prop: 'side', op: '=', value: 'concave' };
  if (id === 'convexCorner') return { prop: 'side', op: '=', value: 'convex' };
  if (id === 'extremum') return { prop: 'isExtremum', op: '=', value: true };
  // A vague word whose default names a font setting reads that setting: [sharp] uses sharpCornerTurn.
  const d = c.default;
  if (d?.setting && d.property && readings[d.setting] != null) return { all: [parsePredicate(`${d.property}${d.op}${readings[d.setting]}`)] };
  if (c.test) return { all: c.test.split(',').map(parsePredicate) };
  if (c.scheme === 'nodeType' || c.scheme === 'segmentType') return { prop: 'type', op: '=', value: c.notation };
  if (c.scheme === 'contour' && c.notation !== 'closed') return { prop: 'role', op: '=', value: c.notation };
  if (c.scheme === 'anatomy') return { tag: id };
  throw new SelectorError(`"${word}" is a ${c.scheme} term (${c.prefLabel}), which can't filter elements.`);
}

// Which senses a word may take in each slot of a selector. A word can mean
// different things in different schemes ("serif" the treatment, "serif" the
// anatomy part); the slot decides.
const ELEMENT_SCHEMES = ['model', 'geometricDetail', 'vague', 'anatomy', 'contour', 'nodeType', 'segmentType'];
const BARE_SCHEMES = ['geometricDetail', 'vague', 'nodeType', 'segmentType', 'contour', 'anatomy'];

/** The element a concept enumerates, with the predicates it implies. */
function elementFor(id, word) {
  if (ELEMENTS[id]) return { element: id, preds: [] };
  if (id === 'smartComponent') return { element: 'component', preds: [{ prop: 'smart', op: '=', value: true }] };
  const c = vocab.get(id);
  if (vocab.isA(id, 'corner')) return { element: 'corner', preds: [resolveBareWord(word)] };
  // Vague words with a default test, such as "sharp corners" (turnAngle>=85).
  if ((c.scheme === 'vague' || c.scheme === 'geometricDetail') && c.test && c.appliesTo?.length) return { element: c.appliesTo[0], preds: [resolveBareWord(word)] };
  if (c.scheme === 'nodeType') return { element: 'node', preds: [{ prop: 'type', op: '=', value: c.notation }] };
  if (c.scheme === 'segmentType') return { element: 'segment', preds: [{ prop: 'type', op: '=', value: c.notation }] };
  // Endings are tagged by segment: "n >> ending" lists the flat segments, one per stroke end.
  if (c.scheme === 'anatomy' && vocab.isA(id, 'ending')) return { element: 'segment', preds: [{ tag: id }] };
  if (c.scheme === 'anatomy') return { element: 'point', preds: [{ tag: id }] };
  if (c.scheme === 'contour') return { element: 'path', preds: [resolveBareWord(word, 'path')] };
  throw new SelectorError(`"${word}" (${c.prefLabel}) is not something a selector can enumerate.`);
}

/** Resolve an element word ("corners", "BCPs", "sharp inside corners") to { element, implied predicates }. */
function resolveElement(word) {
  const id = vocab.resolve(word, { log: false, expect: ELEMENT_SCHEMES });
  if (id) return elementFor(id, word);
  // Several known words: the last names the element and the others narrow it,
  // so "sharp inside corners" reads as corner[sharp][inside].
  const { terms, leftover } = vocab.scan(word, { expect: ELEMENT_SCHEMES });
  if (terms.length > 1 && !leftover.length && terms.every((t) => t.id)) {
    const head = terms.at(-1);
    const { element, preds } = elementFor(head.id, head.text);
    return { element, preds: [...terms.slice(0, -1).map((t) => resolveBareWord(t.text, element)), ...preds] };
  }
  throw new SelectorError(`Unknown element "${word}".`, `Elements: ${Object.keys(ELEMENTS).join(', ')}, a kind of corner such as "inside corner", or an anatomy part such as bowl.`, { unknownWord: word });
}

function parseElementExpr(text) {
  const m = text.match(/^\s*([A-Za-z][\w\- ]*?)\s*(?=\[|:|$)/);
  if (!m) throw new SelectorError(`Expected an element such as corner, node or handle, got "${text}".`);
  const { element, preds } = resolveElement(m[1]);
  let rest = text.slice(m[0].length);
  const not = [];
  while (rest.length) {
    rest = rest.trimStart();
    if (rest.startsWith('[')) {
      const end = rest.indexOf(']');
      if (end < 0) throw new SelectorError(`Missing ] in "${text}".`);
      preds.push(parsePredicate(rest.slice(1, end), element));
      rest = rest.slice(end + 1);
    } else if (rest.startsWith(':')) {
      const pm = rest.match(/^:(not|at|within)\(([^)]*)\)/);
      if (!pm) throw new SelectorError(`Unknown pseudo-class in "${rest}".`, 'Supported: :not([...]), :at(part), :within(part).');
      if (pm[1] === 'not') {
        for (const inner of pm[2].match(/\[[^\]]*\]/g) ?? [`[${pm[2]}]`]) not.push(parsePredicate(inner.slice(1, -1), element));
      } else {
        if (element === 'component') throw new SelectorError(`:${pm[1]}(...) does not apply to components.`, 'Select components by [smart] or [base=NAME].');
        const tag = vocab.resolve(pm[2], { log: false, expect: 'anatomy' });
        if (!tag || vocab.get(tag).scheme !== 'anatomy') throw new SelectorError(`:${pm[1]}(${pm[2]}) needs an anatomy part such as junction or bowl.`);
        preds.push({ tag });
      }
      rest = rest.slice(pm[0].length);
    } else {
      throw new SelectorError(`Unexpected "${rest}" in "${text}".`);
    }
  }
  return { element, preds, not };
}

/** The glyph fields a glyph scope may filter on, and the vocabulary scheme each value resolves in (null: any value). */
/** @type {Record<string, string | null>} */
const GLYPH_FILTERS = { case: 'case', category: 'glyphCategory', subCategory: null, name: null, unicode: null, char: null };
/** A value each filter takes, for the error that asks for one. @type {Record<string, string>} */
const FILTER_EXAMPLES = { case: 'lower', category: 'Letter', subCategory: 'Lowercase', name: '*.ss01', unicode: '00E9', char: 'é' };

/**
 * A name filter as a test: a glob with * and ? (name=*.ss01), or a regular expression between slashes, with i for
 * any case (name=/^[a-z]\.sc$/). Glyph names are case-sensitive, so a glob is too. Glyphs finds glyphs by name,
 * Unicode value or character, with case and regex options (Glyphs 4 Handbook, Font View > Filtering Font View > Search Field, read 10 December 2026).
 * @param {string} value @returns {(name: string) => boolean}
 */
function nameTest(value) {
  const re = /^\/(.*)\/([A-Za-z]*)$/.exec(value);
  if (value.startsWith('/') && !re) return glyphError(`glyphs(name=${value}): close the regular expression with a slash, as in glyphs(name=/^a\\./).`, '');
  if (re && re[2] !== '' && re[2] !== 'i') {
    return glyphError(`glyphs(name=${value}): a regular expression takes one flag, i (any case), not ${re[2]}.`, `Write glyphs(name=/${re[1]}/i), or glyphs(name=/${re[1]}/) to match case.`);
  }
  if (re) {
    try { const rx = new RegExp(re[1], re[2]); return (n) => rx.test(n); } catch (err) {
      return glyphError(`glyphs(name=${value}): ${err instanceof Error ? err.message : String(err)}.`, 'Write a regular expression between slashes, as in glyphs(name=/^a\\./).');
    }
  }
  const glob = new RegExp(`^${value.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
  return (n) => glob.test(n);
}

/**
 * A unicode filter as a range of code points: one value (0041, U+0041) or a range (0041-005A).
 * @param {string} value @returns {[number, number]}
 */
function unicodeRange(value) {
  const ends = value.split('-');
  const [a, b = a] = ends;
  if (ends.length > 2) return glyphError(`glyphs(unicode=${value}): a range has two ends, as in unicode=0041-005A.`, '');
  const lo = parseCodePoint(a), hi = parseCodePoint(b);
  if (lo == null || hi == null || hi < lo) return glyphError(`glyphs(unicode=${value}): give a code point in hex, as in unicode=00E9 or U+00E9, or a range, as in unicode=0041-005A.`, '');
  return [lo, hi];
}

/**
 * A filter's key, spelled as GLYPH_FILTERS has it, or a teaching error.
 * @param {string} key @param {string} part the whole filter as typed
 * @returns {string}
 */
function glyphFilterKey(key, part) {
  const k = Object.keys(GLYPH_FILTERS).find((x) => x.toLowerCase() === key.toLowerCase());
  if (k) return k;
  const hint = /\(/.test(part)
    ? 'Glyph predicates such as has(...) or uses(...) are not supported yet; find the elements over all glyphs instead, as in all / all >> corner[sharp].'
    : `Filter glyphs by ${Object.keys(GLYPH_FILTERS).join(', ')}, as in glyphs(case=lower) or glyphs(category=Letter), or list names: a,b,c or a-z.`;
  return glyphError(`Unknown glyph filter "${part}".`, hint);
}

/** @param {string} message @param {string} hint @returns {never} */
function glyphError(message, hint) { throw new SelectorError(message, hint); }

/**
 * A filter value checked against its scheme: a label the vocabulary resolves, or one of the scheme's notations.
 * @param {string} key @param {string} value @returns {string}
 */
function glyphFilterValue(key, value) {
  const scheme = GLYPH_FILTERS[key];
  if (key === 'name') { nameTest(value); return value; }
  if (key === 'unicode') { unicodeRange(value); return value; }
  if (key === 'char') {
    const chars = [...value.normalize('NFC')];
    if (chars.length !== 1) return glyphError(`glyphs(char=${value}): give one character, as in char=é.`, '');
    return chars[0];
  }
  if (!scheme) return value;
  // The canonical notation, so case=Lower matches the glyphs case=lower does.
  const notations = vocab.enumOf(scheme);
  const exact = notations.find((/** @type {string} */ n) => n.toLowerCase() === value.toLowerCase());
  if (exact) return exact;
  const c = vocab.resolve(value, { log: false, expect: scheme });
  if (c && vocab.get(c).scheme === scheme) return vocab.get(c).notation ?? value;
  // category also matches a glyph's subCategory (Uppercase, Lowercase), which has no scheme: only the font knows
  // its values, so scopeGlyphs checks it there.
  if (key === 'category') return value;
  return glyphError(`glyphs(${key}=${value}): ${key} is one of ${notations.join(', ')}.`, '');
}

function parseGlyphScope(text) {
  let t = text.trim();
  const m = t.match(/^glyphs\((.*)\)$/i);
  if (m) t = m[1].trim();
  if (!t || t === 'all' || t === '*') return { all: true };
  if (t === '@current' || t === '@selection') return { current: true };
  if (t === 'letters') return { filter: { category: 'Letter' } };
  const parts = splitTop(t, ',').filter(Boolean);
  // Filters (case=lower) and names (a,b,c) don't mix; a part that is neither is refused, never read as a glyph name.
  if (parts.some((part) => part.includes('=') || part.includes('('))) {
    const filter = /** @type {Record<string, any>} */ ({});
    for (const part of parts) {
      if (part === 'letters') { filter.category = 'Letter'; continue; }
      const eq = part.indexOf('=');
      // A predicate such as has(...) is refused; a bracket in a value (name=/^(a|b)$/) is the value's own.
      if ((eq < 0 ? part : part.slice(0, eq)).includes('(')) glyphFilterKey(eq < 0 ? part : part.slice(0, eq).trim(), part);
      if (eq < 0) {
        const k = glyphFilterKey(part, part);
        glyphError(`glyphs(${part}): give ${k} a value, as in glyphs(${k}=${FILTER_EXAMPLES[k]}).`, '');
      }
      const key = glyphFilterKey(part.slice(0, eq).trim(), part);
      const value = part.slice(eq + 1).trim();
      if (!value) glyphError(`glyphs(${part}): give a value, as in glyphs(${key}=${FILTER_EXAMPLES[key]}).`, '');
      filter[key] = glyphFilterValue(key, value);
    }
    return { filter };
  }
  const names = [];
  for (const part of parts) {
    const r = part.match(/^([A-Za-z])-([A-Za-z])$/);
    if (r) for (let c = r[1].charCodeAt(0); c <= r[2].charCodeAt(0); c++) names.push(String.fromCharCode(c));
    else names.push(part);
  }
  return { names };
}

function parseMasterScope(text) {
  let t = (text ?? '').trim();
  const m = t.match(/^masters\((.*)\)$/i);
  if (m) t = m[1].trim();
  if (!t || t === '@current') return { current: true };
  if (t === 'all' || t === '*') return { all: true };
  return { names: splitTop(t, ',') };
}

// Per-font readings of vague words, set for the duration of one parse.
let readings = {};

/**
 * Parse a selector string (or pass through an already-parsed object).
 * opts.sharpCornerTurn sets what [sharp] means for this font (default 85).
 */
export function parseSelector(input, opts = {}) {
  if (typeof input === 'object' && input) return input;
  readings = opts;
  try { return parseSelectorText(String(input).trim()); }
  finally { readings = {}; }
}

/** Selector options that come from a font's settings. */
export function selectorOptions(font) {
  return { sharpCornerTurn: settingsOf(font).font.sharpCornerTurn };
}

/** @typedef {{ current?: boolean, all?: boolean, names?: string[], filter?: Record<string, unknown> }} Scope */

function parseSelectorText(src) {
  // Lexicon spelling: glyphs(...).masters(...).corners(a, b)
  const arrows = splitTop(src, '>>');
  if (/^glyphs\(/i.test(src) && arrows.length === 1) {
    const parts = splitTop(src, '.');
    const glyphs = parseGlyphScope(parts[0]);
    /** @type {Scope} */
    let masters = { current: true };
    let elementPart = parts[1];
    if (/^masters\(/i.test(parts[1] ?? '')) { masters = parseMasterScope(parts[1]); elementPart = parts[2]; }
    if (!elementPart) return { source: src, glyphs, masters, element: 'node', preds: [], not: [] };
    const em = elementPart.match(/^([\w ]+)\((.*)\)$/);
    const base = em ? em[1] : elementPart;
    const args = em && em[2].trim() ? splitTop(em[2], ',').map((a) => `[${a}]`).join('') : '';
    return { source: src, glyphs, masters, ...parseElementExpr(base + args) };
  }
  const [scope, expr] = arrows.length > 1 ? arrows : [null, src];
  /** @type {Scope} */
  let glyphs = { current: true };
  /** @type {Scope} */
  let masters = { current: true };
  if (scope) {
    const [g, m] = splitTop(scope, '/');
    glyphs = parseGlyphScope(g);
    masters = parseMasterScope(m ?? 'all');
  }
  return { source: src, glyphs, masters, ...parseElementExpr(expr) };
}

// ---------------------------------------------------------------- reading

const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, ''));

/** A plain-English reading of a parsed selector, so a wrong reading is caught before anything changes. */
export function readSelector(sel) {
  const flat = sel.preds.flatMap((p) => (p.all ? p.all : [p]));
  if (sel.element === 'component') return `${componentNoun(flat, sel.not)} in ${scopeReading(sel)}`;
  const sideP = flat.find((p) => p.prop === 'side');
  const label = ELEMENTS[sel.element].label;
  let noun = label;
  if (sideP) noun = `${sideP.value === 'concave' ? 'inside' : 'outside'} ${label}`;
  const typeP = flat.find((p) => p.prop === 'type' && p.op === '=');
  if (typeP) noun = `${typeP.value} ${noun}`;
  const roleP = flat.find((p) => p.prop === 'role' && p.op === '=');
  if (roleP) noun = `${noun} on ${roleP.value} paths`;
  const clauses = [];
  for (const p of flat) {
    if (p === sideP || p === typeP || p === roleP) continue;
    if (p.tag) { clauses.push(`tagged ${vocab.get(p.tag).prefLabel}`); continue; }
    if (p.prop === 'faces' && p.op === '=') { clauses.push(p.value === 'counter' ? 'on the side of the stroke that faces a counter' : 'on the side of the stroke that faces the outside'); continue; }
    if (p.prop === 'turnAngle' && typeof p.value === 'number') {
      const words = { '>=': 'or more', '>': 'more than', '<=': 'or less', '<': 'less than', '=': 'exactly', '!=': 'other than' }[p.op];
      const opening = { '>=': '<=', '>': '<', '<=': '>=', '<': '>', '=': '=', '!=': '!=' }[p.op];
      const ow = { '<=': 'or less', '<': 'less than', '>=': 'or more', '>': 'more than', '=': 'exactly', '!=': 'other than' }[opening];
      const turn = p.op === '>' || p.op === '<' || p.op === '!=' || p.op === '=' ? `${words} ${fmt(p.value)}°` : `${fmt(p.value)}° ${words}`;
      const open = opening === '>' || opening === '<' || opening === '!=' || opening === '=' ? `${ow} ${fmt(180 - p.value)}°` : `${fmt(180 - p.value)}° ${ow}`;
      clauses.push(`where the outline turns ${turn} (an opening of ${open})`);
      continue;
    }
    if (p.prop === 'cornerAngle' && typeof p.value === 'number') {
      const w = { '>=': 'or more', '<=': 'or less', '>': '', '<': '', '=': '', '!=': '' }[p.op];
      const lead = { '>': 'more than ', '<': 'less than ', '=': 'exactly ', '!=': 'other than ' }[p.op] ?? '';
      clauses.push(`with an opening of ${lead}${fmt(p.value)}°${w ? ' ' + w : ''}`);
      continue;
    }
    if (p.prop === 'isExtremum') { clauses.push(p.value ? 'at an extremum' : 'not at an extremum'); continue; }
    const c = vocab.get(p.prop);
    clauses.push(`with ${c?.prefLabel ?? p.prop} ${p.op} ${typeof p.value === 'number' ? fmt(p.value) : p.value}`);
  }
  for (const p of sel.not) clauses.push(`except ${readSelector({ ...sel, preds: [p], not: [] }).replace(/ in [^,]*, [^,]*$/, '')}`);
  return `${noun}${clauses.length ? ' ' + clauses.join(', ') : ''} in ${scopeReading(sel)}`;
}

/** "all glyphs, every master": where a selector looks. @param {any} sel */
function scopeReading(sel) {
  const g = sel.glyphs.all ? 'all glyphs' : sel.glyphs.current ? 'the current glyph' : sel.glyphs.names ? `glyphs ${sel.glyphs.names.join(', ')}` : `glyphs where ${Object.entries(sel.glyphs.filter).map(([k, v]) => `${k} is ${v}`).join(' and ')}`;
  const m = sel.masters.all ? 'every master' : sel.masters.current ? 'the current master' : `masters ${sel.masters.names.join(', ')}`;
  return `${g}, ${m}`;
}

/**
 * "smart components of _part.stem", "components except smart ones": a component selector's noun.
 * @param {{ prop: string, op: string, value: any }[]} preds @param {{ prop: string, op: string, value: any }[]} not
 */
function componentNoun(preds, not) {
  const smart = preds.some((p) => p.prop === 'smart') ? 'smart ' : '';
  const bases = preds.filter((p) => p.prop === 'base').map((p) => (p.op === '=' ? `of ${p.value}` : `not of ${p.value}`));
  const except = not.map((p) => (p.prop === 'smart' ? 'except smart ones' : `except those of ${p.value}`));
  return [`${smart}components`, ...bases, ...except].join(' ');
}

// ---------------------------------------------------------------- evaluation

function compare(actual, op, value, prop) {
  if (actual == null) return false;
  if (Array.isArray(actual)) return actual.some((a) => compare(a, op, value, prop));
  const a = actual;
  switch (op) {
    case '>=': return a >= value;
    case '<=': return a <= value;
    case '>': return a > value;
    case '<': return a < value;
    case '=': return typeof a === 'string' && typeof value === 'string' ? normalizeLabel(a) === normalizeLabel(value) : a === value;
    case '!=': return a !== value;
    default: return false;
  }
}

function enumerate(layer, element) {
  if (element === 'component') return (layer.components ?? []).map((/** @type {{ id: string }} */ c) => c.id);
  const m = measureLayer(layer);
  switch (element) {
    case 'node': return [...m.nodes.keys()];
    case 'handle': return [...m.handles.keys()];
    case 'point': return layer.paths.flatMap((p) => p.points.map((q) => q.id));
    case 'segment': return [...m.segments.keys()];
    case 'path': return [...m.paths.keys()];
    case 'corner': return [...m.nodes.values()].filter((n) => n.isCorner).map((n) => n.id);
    case 'extremum': return [...m.nodes.values()].filter((n) => n.isExtremum).map((n) => n.id);
    case 'inflection': {
      const out = [];
      for (const path of layer.paths) for (const seg of segmentsOf(path)) {
        if (seg.type === 'cubic' && cubicInflections(segmentCubic(path, seg)).length) out.push(segIdFor(path.points[seg.end].id));
      }
      return out;
    }
    default: return [];
  }
}

/**
 * Anatomy tags by id: tags stored on points, and the glyph's confirmed ending tags
 * (glyph.anatomy.endings, src/ops/anatomy.js) on both nodes and on the segment itself.
 */
function pointTags(layer, anatomy = null) {
  const tags = new Map();
  const put = (id, t) => { if (!tags.has(id)) tags.set(id, []); tags.get(id).push(...t); };
  for (const path of layer.paths) for (const p of path.points) if (p.tags?.length) put(p.id, p.tags);
  for (const e of anatomy?.endings ?? []) {
    const part = e.part ?? 'terminal';
    put(e.segment, [part]);
    for (const id of e.nodes ?? []) put(id, [part]);
  }
  return tags;
}

function testPred(layer, element, id, pred, tags, smartParts) {
  if (pred.all) return pred.all.every((p) => testPred(layer, element, id, p, tags, smartParts));
  if (element === 'component') {
    const c = (layer.components ?? []).find((/** @type {{ id: string }} */ x) => x.id === id);
    const actual = pred.prop === 'smart' ? smartParts.has(c.base) : c.base;
    return pred.op === '!=' ? actual !== pred.value : actual === pred.value;
  }
  if (pred.tag) {
    const t = tags.get(id) ?? [];
    return t.some((x) => vocab.isA(x, pred.tag));
  }
  const m = measures[pred.prop];
  if (!m.of.some((k) => KIND_OF[element].includes(k))) {
    throw new SelectorError(`${pred.prop} does not apply to ${ELEMENTS[element].label}.`, `${pred.prop} applies to: ${m.of.join(', ')}.`);
  }
  return compare(m.fn(layer, id), pred.op, pred.value, pred.prop);
}

/**
 * Run a parsed selector's element part over one layer. Returns local ids. anatomy: the glyph's tags (glyph.anatomy).
 * smartParts: the names of the font's smart glyphs (smartPartsOf), which component[smart] reads.
 * @param {any} sel @param {any} layer @param {any} [anatomy] @param {{ smartParts?: string[] | Set<string> }} [opts]
 */
export function selectInLayer(sel, layer, anatomy = null, { smartParts = [] } = {}) {
  const s = parseSelector(sel);
  const tags = pointTags(layer, anatomy);
  const smart = new Set(smartParts);
  return enumerate(layer, s.element).filter((id) =>
    s.preds.every((p) => testPred(layer, s.element, id, p, tags, smart)) && !s.not.some((p) => testPred(layer, s.element, id, p, tags, smart)));
}

/**
 * Tools that act on points, segments or corners (apply, measure) refuse a component selector or set,
 * naming the operations that do take components.
 * @param {{ element?: string } | null | undefined} sel @param {string} tool
 */
export function refuseComponents(sel, tool) {
  if (sel?.element !== 'component') return;
  throw new SelectorError(`${tool} works on points, segments and corners, not components.`,
    'Move a component with edit moveComponent, set a smart one\'s values with edit setComponentValues and remove one with deleteComponent; each takes an id or address from find.');
}

/**
 * The names of the glyphs a component[smart] predicate matches: those with glyph axes. Only a
 * component selector reads them, so other selectors get an empty list and send nothing to the workers.
 * @param {any} font @param {{ element: string }} sel @returns {string[]}
 */
export function smartPartsOf(font, sel) {
  return sel.element === 'component' ? Object.keys(font.glyphs).filter((n) => isSmart(font.glyphs[n])) : [];
}

/** Which glyph names a scope covers. */
export function scopeGlyphs(font, scope, ctx = {}) {
  const all = Object.keys(font.glyphs);
  if (scope.all) return all;
  if (scope.current) return ctx.glyph ? [ctx.glyph] : all.slice(0, 1);
  if (scope.names) {
    const missing = scope.names.filter((n) => !glyphNamed(font, n));
    if (missing.length === scope.names.length) throw new SelectorError(`No glyphs named ${missing.join(', ')} in this font.`);
    return scope.names.filter((n) => glyphNamed(font, n));
  }
  const cat = scope.filter.category;
  if (cat != null && !vocab.enumOf('glyphCategory').includes(cat)) {
    const subs = [...new Set(all.map((n) => font.glyphs[n].subCategory).filter(Boolean))].sort();
    const sub = subs.find((x) => x.toLowerCase() === String(cat).toLowerCase());
    if (!sub) {
      throw new SelectorError(`glyphs(category=${cat}): category is one of ${vocab.enumOf('glyphCategory').join(', ')}, and no glyph in this font has the subcategory ${cat} either.`,
        subs.length ? `Subcategories in this font: ${subs.join(', ')}, as in glyphs(category=${subs[0]}).` : 'No glyph in this font has a subcategory.');
    }
    scope = { ...scope, filter: { ...scope.filter, category: sub } };
  }
  // Each filter compiles once, not once per glyph: a regular expression or a range is built here.
  const tests = Object.entries(scope.filter).map(([k, v]) => glyphTest(k, v));
  return all.filter((name) => tests.every((t) => t(font.glyphs[name], name)));
}

/**
 * One glyph filter as a test of a glyph and its name.
 * @param {string} k @param {any} v @returns {(g: any, name: string) => boolean}
 */
function glyphTest(k, v) {
  if (k === 'case') {
    const c = vocab.resolve(v, { log: false, expect: 'case' });
    const want = c ? vocab.get(c).notation : v;
    return (g) => g.case === want;
  }
  if (k === 'name') { const t = nameTest(v); return (_g, name) => t(name); }
  if (k === 'unicode') { const [lo, hi] = unicodeRange(v); return (g) => (g.unicodes ?? []).some((/** @type {number} */ u) => u >= lo && u <= hi); }
  if (k === 'char') { const cp = v.codePointAt(0); return (g) => (g.unicodes ?? []).includes(cp); }
  if (k === 'category') {
    const c = vocab.resolve(v, { log: false, expect: 'glyphCategory' });
    const want = c ? vocab.get(c).notation : v;
    return (g) => g.category === want || g.subCategory === want;
  }
  return (g) => String(g[k] ?? '').toLowerCase() === String(v).toLowerCase();
}

export function scopeMasters(font, scope, ctx = {}) {
  if (scope.all) return font.masters.map((m) => m.id);
  if (scope.current) return [ctx.master ?? font.masters[0].id];
  return scope.names.map((n) => {
    const m = masterById(font, n);
    if (!m) throw new SelectorError(`No master named ${n}.`, `Masters: ${font.masters.map((x) => x.name).join(', ')}.`);
    return m.id;
  });
}

/**
 * Run a selector over a font. Returns a concise result: count, a per-glyph
 * breakdown, the parsed form, the plain-English reading and the matched addresses.
 */
export function find(font, selector, ctx = {}) {
  const sel = parseSelector(selector, selectorOptions(font));
  const glyphs = scopeGlyphs(font, sel.glyphs, ctx);
  const masters = scopeMasters(font, sel.masters, ctx);
  const entries = [];
  for (const g of glyphs) for (const mid of masters) {
    // The current master may be an intermediate layer in view ('m1~i1'); a glyph without one is read in the master.
    const hit = layerOrMaster(font.glyphs[g], mid);
    if (hit) entries.push({ glyph: g, master: hit.target, layer: hit.layer });
  }
  const smartParts = smartPartsOf(font, sel);
  return summarize(font, sel, entries.map((e) => ({ ...e, ids: selectInLayer(sel, e.layer, font.glyphs[e.glyph].anatomy, { smartParts }) })));
}

/** Build the result record from per-layer matches (shared with the worker path). */
export function summarize(font, sel, perLayer) {
  const ids = [];
  const byGlyph = {}, byMaster = {};
  const sets = /** @type {Record<string, any>} */ ({});
  let junctionCount = 0;
  for (const { glyph, master, ids: drawn, junctions = [], layer } of perLayer) {
    const mName = targetSpelling(font, master);
    const pathOf = layer ? idToPath(layer) : new Map();
    // A component has no path: its address is glyph/Master/c3, which every tool that takes an id reads as c3.
    for (const id of drawn) ids.push(sel.element === 'component' ? `${glyph}/${mName}/${id}` : `${glyph}/${mName}/${pathOf.get(id) ?? '?'}/${id}`);
    // A junction is a corner of the ink outline (the union of the paths), not a drawn node: its
    // address names the ink outline in place of a path.
    for (const id of junctions) ids.push(`${glyph}/${mName}/${INK_PATH}/${id}`);
    junctionCount += junctions.length;
    const local = [...drawn, ...junctions];
    if (local.length) byGlyph[glyph] = (Object.hasOwn(byGlyph, glyph) ? byGlyph[glyph] : 0) + local.length;
    byMaster[mName] = (Object.hasOwn(byMaster, mName) ? byMaster[mName] : 0) + local.length;
    if (!Object.hasOwn(sets, glyph)) sets[glyph] = [];
    sets[glyph].push(local.slice().sort().join(','));
  }
  const sameInAllMasters = Object.values(sets).every((s) => s.every((x) => x === s[0]));
  return {
    ...(junctionCount ? { junctions: junctionCount, junctionNote: 'Junctions (ids nx…, path "ink") are corners where paths overlap, on the ink outline: apply and cuts treat them; edit cannot move them, since no drawn node is there.' } : {}),
    selector: sel.source ?? null,
    parsed: { glyphs: sel.glyphs, masters: sel.masters, element: sel.element, preds: sel.preds, not: sel.not },
    reading: readSelector(sel),
    count: ids.length,
    glyphCount: Object.keys(byGlyph).length,
    byGlyph,
    byMaster,
    sameInAllMasters,
    ids,
  };
}

function idToPath(layer) {
  const m = new Map();
  for (const path of layer.paths) {
    m.set(path.id, path.id);
    for (const p of path.points) {
      m.set(p.id, path.id);
      if (p.kind === 'node') m.set(segIdFor(p.id), path.id);
    }
  }
  return m;
}
