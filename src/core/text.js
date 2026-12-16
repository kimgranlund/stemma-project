// Text to glyphs, for the Line and Proof scenes (docs/design/screen-layout.md).
//
// A character maps to the glyph that carries its code point, then to the glyph
// named for it (glyphNameFor). As in Glyphs' edit text, "/name" spells a glyph
// by name, ended by a space or the next slash; a space after a name is eaten.
// A character with no glyph comes back as { missing } so a proof can draw a
// box for it instead of dropping it.

import { glyphNameFor } from './unicode.js';
/** @import { Font } from './types.js' */

/**
 * One run of a text: a glyph, a space the font cannot draw, a missing character or a line break;
 * span is the UTF-16 range it came from (with spans: true).
 * @typedef {{ glyph?: string, space?: boolean, missing?: string, newline?: boolean, span?: [number, number] }} TextRun
 */

/**
 * A map from code point to glyph name, first glyph wins.
 * @param {{ glyphs: Font['glyphs'] }} font
 */
export function cmapOf(font) {
  /** @type {Map<number, string>} */
  const map = new Map();
  for (const [name, g] of Object.entries(font.glyphs)) {
    for (const cp of g.unicodes ?? []) if (!map.has(cp)) map.set(cp, name);
  }
  return map;
}

/**
 * The runs of a text: [{ glyph }] for a glyph in the font, [{ space: true }]
 * for a space the font cannot draw, [{ missing: 'K' }] for anything else.
 * With spans: true each run also carries span: [start, end], the UTF-16 range
 * of the text it came from (a contextual-alternates trace reports it).
 * @param {{ glyphs: Font['glyphs'] }} font
 * @param {string | null | undefined} text
 * @param {Map<number, string>} [cmap]
 * @param {{ spans?: boolean }} [options]
 * @returns {TextRun[]}
 */
export function textToGlyphs(font, text, cmap = cmapOf(font), { spans = false } = {}) {
  /** @type {TextRun[]} */
  const out = [];
  const s = String(text ?? '');
  /** @param {TextRun} run @param {number} start @param {number} end */
  const push = (run, start, end) => out.push(spans ? { ...run, span: [start, end] } : run);
  for (let i = 0; i < s.length;) {
    const start = i;
    if (s[i] === '/' && i + 1 < s.length && s[i + 1] !== '/' && s[i + 1] !== ' ') {
      let j = i + 1;
      while (j < s.length && s[j] !== '/' && s[j] !== ' ' && s[j] !== '\n') j++;
      const name = s.slice(i + 1, j);
      push(Object.hasOwn(font.glyphs, name) ? { glyph: name } : { missing: `/${name}` }, start, j);
      i = s[j] === ' ' ? j + 1 : j;
      continue;
    }
    if (s[i] === '/' && s[i + 1] === '/') { i++; } // "//" is a literal slash
    const cp = /** @type {number} */ (s.codePointAt(i));
    const ch = String.fromCodePoint(cp);
    i += ch.length;
    if (ch === '\n') { push({ newline: true }, start, i); continue; }
    const name = cmap.get(cp) ?? (Object.hasOwn(font.glyphs, glyphNameFor(cp)) ? glyphNameFor(cp) : null);
    if (name) push({ glyph: name }, start, i);
    else if (/\s/.test(ch)) push({ space: true }, start, i);
    else push({ missing: ch }, start, i);
  }
  return out;
}

/**
 * The glyph names a text spells, dropping what the font lacks: for the Line scene's text line.
 * @param {{ glyphs: Font['glyphs'] }} font
 * @param {string | null | undefined} text
 * @returns {string[]}
 */
export function namesForText(font, text) {
  return textToGlyphs(font, text).flatMap((r) => (r.glyph ? [r.glyph] : []));
}

/**
 * Which occurrence of a glyph a text line's index points at (issue #63): the glyph, which of
 * its occurrences it is (nth of `of`, counting from 1), and its left and right neighbours.
 * With the line's text, neighbours come from the text's runs, so a space, a line break or a
 * character the font lacks is a boundary (null), never a pair, and span is the literal input
 * range (a /name or a supplementary code point keeps its whole span). Without it, neighbours
 * are the adjacent names. Index counts from 0, as the canvas does. Null for an index past the end.
 * @param {{ glyphs: Font['glyphs'] }} font
 * @param {string[]} names    the glyphs in view, in order
 * @param {string | null} text  the text that spelled them, when it did
 * @param {number} index
 * When the text does not spell the glyph at that index (the glyph in view shown after the
 * line), neighbours are null and appended is true.
 * @returns {{ index: number, glyph: string, nth: number, of: number, left: string | null, right: string | null, span: number[] | null, appended?: boolean } | null}
 */
export function lineOccurrence(font, names, text, index) {
  const glyph = names[index];
  if (glyph === undefined) return null;
  const nth = names.slice(0, index + 1).filter((n) => n === glyph).length;
  const of = names.filter((n) => n === glyph).length;
  if (text) {
    const runs = textToGlyphs(font, text, cmapOf(font), { spans: true });
    const at = runs.map((r, i) => (r.glyph ? i : -1)).filter((i) => i >= 0)[index];
    if (at !== undefined && runs[at].glyph === glyph) {
      return { index, glyph, nth, of, left: runs[at - 1]?.glyph ?? null, right: runs[at + 1]?.glyph ?? null, span: runs[at].span ?? null };
    }
    // The text does not spell this glyph here (the glyph in view, shown after the line): no pair.
    return { index, glyph, nth, of, left: null, right: null, span: null, appended: true };
  }
  return { index, glyph, nth, of, left: names[index - 1] ?? null, right: names[index + 1] ?? null, span: null };
}

/**
 * A text that spells these glyph names: characters where they have one, /name otherwise.
 * @param {{ glyphs: Font['glyphs'] }} font
 * @param {string[] | null | undefined} names
 */
export function textForNames(font, names) {
  let out = '';
  for (const n of names ?? []) {
    const cp = Object.hasOwn(font.glyphs, n) ? font.glyphs[n].unicodes?.[0] : undefined;
    if (cp != null && cp !== 0x2f) out += String.fromCodePoint(cp);
    else out += `/${n} `;
  }
  return out.replace(/ $/, '');
}

/**
 * The characters of a text as a proof sample counts them (issue #86): one per
 * code point, a "/name" spelling as one, "//" as one slash, newlines left out.
 * A sample's active occurrence is an index into this list.
 * @param {string | null | undefined} text
 * @returns {string[]}
 */
export function textCharacters(text) {
  const s = String(text ?? '');
  /** @type {string[]} */
  const out = [];
  for (let i = 0; i < s.length;) {
    if (s[i] === '/' && i + 1 < s.length && s[i + 1] !== '/' && s[i + 1] !== ' ') {
      let j = i + 1;
      while (j < s.length && s[j] !== '/' && s[j] !== ' ' && s[j] !== '\n') j++;
      out.push(s.slice(i, j));
      i = s[j] === ' ' ? j + 1 : j;
      continue;
    }
    if (s[i] === '/' && s[i + 1] === '/') i++;
    const ch = String.fromCodePoint(/** @type {number} */ (s.codePointAt(i)));
    i += ch.length;
    if (ch !== '\n') out.push(ch);
  }
  return out;
}

/**
 * The Proof's text when none is typed: the glyphs in view, then every glyph of the font.
 * @param {{ glyphs: Font['glyphs'] }} font
 * @param {string[]} inView
 */
export function defaultProofText(font, inView) {
  return `${textForNames(font, inView)} ${textForNames(font, Object.keys(font.glyphs))}`.trim();
}

/** The formats copyNamesText writes, in the order Glyphs' Copy Glyph Names lists them, with a label each. */
export const COPY_NAME_FORMATS = /** @type {const} */ ([
  ['space', 'Space-separated'],
  ['lines', 'One per line'],
  ['comma', 'Comma-separated'],
  ['slash', 'Slashed (pastes into a text)'],
  ['python', 'Python list'],
  ['unicode', 'Unicode values, one per line'],
]);

/**
 * Glyph names as text to copy, as Glyphs' Copy Glyph Names writes them (Glyphs 4 Handbook,
 * https://handbook.glyphsapp.com/en/single-page/, Font View > Names & Unicode > Copy Glyph Names, read 16 December 2026):
 * space-separated; one per line; comma-separated with ", " after each name, the last too; slashed (/a/b, which
 * the Line and Proof text reads back); a Python list, each name in double quotes and followed by a comma, one per
 * line; or the Unicode values one glyph per line, in hex padded to at least four digits, several values of one
 * glyph joined by ", ", and a glyph with none written as "- # name". Returns { text, left }: left is how many
 * glyphs had no Unicode value.
 * @param {{ glyphs: Font['glyphs'] }} font
 * @param {string[]} names
 * @param {string} format
 */
export function copyNamesText(font, names, format) {
  const list = names.filter((n) => font.glyphs[n]);
  if (format === 'unicode') {
    const hexOf = (/** @type {number} */ u) => u.toString(16).toUpperCase().padStart(4, '0');
    const rows = list.map((n) => font.glyphs[n].unicodes ?? []);
    return { text: rows.map((us, i) => (us.length ? us.map(hexOf).join(', ') : `- # ${list[i]}`)).join('\n'), left: rows.filter((us) => !us.length).length };
  }
  /** @type {Record<string, (l: string[]) => string>} */
  const joins = { space: (l) => l.join(' '), lines: (l) => l.join('\n'), comma: (l) => l.map((n) => `${n}, `).join(''), slash: (l) => l.map((n) => `/${n}`).join(''),
    python: (l) => l.map((n) => `"${n.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}",`).join('\n') };
  const join = joins[format];
  if (!join) throw new Error(`copy names as ${format}: the formats are ${COPY_NAME_FORMATS.map(([k]) => k).join(', ')}`);
  return { text: join(list), left: 0 };
}
