// Text to glyphs, for the Line and Proof scenes (docs/design/screen-layout.md).
//
// A character maps to the glyph that carries its code point, then to the glyph
// named for it (glyphNameFor). As in Glyphs' edit text, "/name" spells a glyph
// by name, ended by a space or the next slash; a space after a name is eaten.
// A character with no glyph comes back as { missing } so a proof can draw a
// box for it instead of dropping it.

import { glyphNameFor } from './unicode.js';

/** A map from code point to glyph name, first glyph wins. */
export function cmapOf(font) {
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
 */
export function textToGlyphs(font, text, cmap = cmapOf(font), { spans = false } = {}) {
  const out = [];
  const s = String(text ?? '');
  const push = (run, start, end) => out.push(spans ? { ...run, span: [start, end] } : run);
  for (let i = 0; i < s.length;) {
    const start = i;
    if (s[i] === '/' && i + 1 < s.length && s[i + 1] !== '/' && s[i + 1] !== ' ') {
      let j = i + 1;
      while (j < s.length && s[j] !== '/' && s[j] !== ' ' && s[j] !== '\n') j++;
      const name = s.slice(i + 1, j);
      push(font.glyphs[name] ? { glyph: name } : { missing: `/${name}` }, start, j);
      i = s[j] === ' ' ? j + 1 : j;
      continue;
    }
    if (s[i] === '/' && s[i + 1] === '/') { i++; } // "//" is a literal slash
    const cp = s.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    i += ch.length;
    if (ch === '\n') { push({ newline: true }, start, i); continue; }
    const name = cmap.get(cp) ?? (font.glyphs[glyphNameFor(cp)] ? glyphNameFor(cp) : null);
    if (name) push({ glyph: name }, start, i);
    else if (/\s/.test(ch)) push({ space: true }, start, i);
    else push({ missing: ch }, start, i);
  }
  return out;
}

/** The glyph names a text spells, dropping what the font lacks: for the Line scene's text line. */
export function namesForText(font, text) {
  return textToGlyphs(font, text).filter((r) => r.glyph).map((r) => r.glyph);
}

/** A text that spells these glyph names: characters where they have one, /name otherwise. */
export function textForNames(font, names) {
  let out = '';
  for (const n of names ?? []) {
    const cp = font.glyphs[n]?.unicodes?.[0];
    if (cp != null && cp !== 0x2f) out += String.fromCodePoint(cp);
    else out += `/${n} `;
  }
  return out.replace(/ $/, '');
}

/**
 * The characters of a text as a proof sample counts them (issue #86): one per
 * code point, a "/name" spelling as one, "//" as one slash, newlines left out.
 * A sample's active occurrence is an index into this list.
 */
export function textCharacters(text) {
  const s = String(text ?? '');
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
    const ch = String.fromCodePoint(s.codePointAt(i));
    i += ch.length;
    if (ch !== '\n') out.push(ch);
  }
  return out;
}

/** The Proof's text when none is typed: the glyphs in view, then every glyph of the font. */
export function defaultProofText(font, inView) {
  return `${textForNames(font, inView)} ${textForNames(font, Object.keys(font.glyphs))}`.trim();
}
